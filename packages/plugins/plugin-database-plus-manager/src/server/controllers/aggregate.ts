// SPDX-License-Identifier: Apache-2.0

import { NoPermissionError } from '@nocobase/acl';
import { resolveDataSource } from '../utils/datasource';
import { readParam } from '../utils/params';

const ALLOWED_AGGREGATIONS = new Set(['count', 'sum', 'avg', 'min', 'max']);

interface NormalizedMeasure {
  field: string;
  aggregation: string;
  alias?: string;
  distinct?: boolean;
}

interface NormalizedDimension {
  field: string;
  alias?: string;
  format?: string;
}

interface NormalizedOrder {
  field: string;
  order?: 'ASC' | 'DESC';
}

interface AclResolverLike {
  resolveActionParams: (
    ctx: unknown,
    options: { resourceName: string; actionName: string; params: Record<string, unknown> },
  ) => Promise<{ mergedParams?: { fields?: unknown; filter?: Record<string, unknown> } }>;
}

interface QueryableRepository {
  query: (options: Record<string, unknown>) => Promise<unknown>;
}

interface CollectionModelLike {
  model?: { primaryKeyAttribute?: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeMeasures(input: unknown, defaultPk: string): NormalizedMeasure[] {
  if (!Array.isArray(input)) return [];
  const result: NormalizedMeasure[] = [];

  for (const item of input) {
    if (!isRecord(item)) continue;
    const rawField = typeof item.field === 'string' ? item.field.trim() : '';
    const aggregation = typeof item.aggregation === 'string' ? item.aggregation.trim().toLowerCase() : 'count';
    if (!rawField || !ALLOWED_AGGREGATIONS.has(aggregation)) continue;

    const field = rawField === '*' && aggregation === 'count' ? defaultPk : rawField;
    const aliasRaw = typeof item.alias === 'string' ? item.alias.trim() : '';
    const alias = aliasRaw || (rawField === '*' && aggregation === 'count' ? 'count' : undefined);

    result.push({
      field,
      aggregation,
      ...(alias ? { alias } : {}),
      ...(item.distinct ? { distinct: true } : {}),
    });
  }

  return result;
}

function normalizeDimensions(input: unknown): NormalizedDimension[] {
  if (!Array.isArray(input)) return [];
  const result: NormalizedDimension[] = [];

  for (const item of input) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) result.push({ field: trimmed });
      continue;
    }
    if (!isRecord(item)) continue;
    const field = typeof item.field === 'string' ? item.field.trim() : '';
    if (!field) continue;
    const alias = typeof item.alias === 'string' && item.alias.trim() ? item.alias.trim() : undefined;
    const format = typeof item.format === 'string' && item.format.trim() ? item.format.trim() : undefined;
    result.push({
      field,
      ...(alias ? { alias } : {}),
      ...(format ? { format } : {}),
    });
  }

  return result;
}

function normalizeOrders(input: unknown): NormalizedOrder[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const result: NormalizedOrder[] = [];

  for (const item of input) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('-')) {
        result.push({ field: trimmed.slice(1), order: 'DESC' });
      } else {
        result.push({ field: trimmed.replace(/^\+/, ''), order: 'ASC' });
      }
      continue;
    }
    if (!isRecord(item)) continue;
    const field = typeof item.field === 'string' ? item.field.trim() : '';
    if (!field) continue;
    const dir = typeof item.order === 'string' ? item.order.toUpperCase() : 'ASC';
    result.push({ field, order: dir === 'DESC' ? 'DESC' : 'ASC' });
  }

  return result.length ? result : undefined;
}

function rootFieldName(path: string): string {
  return path.split('.')[0] || path;
}

export async function aggregate(ctx, next) {
  const collection = readParam<string>(ctx, 'collection')?.trim();
  if (!collection || collection.includes('.')) {
    ctx.throw(400, 'A valid collection name is required');
  }

  const resolvedDs = resolveDataSource(ctx);
  const collectionStore = resolvedDs.db ?? resolvedDs.collectionManager;
  if (
    !collectionStore ||
    typeof collectionStore.getCollection !== 'function' ||
    typeof collectionStore.getRepository !== 'function'
  ) {
    ctx.throw(400, `Data source "${resolvedDs.key}" does not support aggregate queries`);
  }
  const acl = resolvedDs.acl;
  const collectionDef = collectionStore.getCollection(collection) as CollectionModelLike | undefined;
  if (!collectionDef) {
    ctx.throw(400, `Collection "${collection}" does not exist`);
  }
  const repository = collectionStore.getRepository(collection) as QueryableRepository | undefined;
  if (!repository || typeof repository.query !== 'function') {
    ctx.throw(400, `Collection "${collection}" does not support aggregate queries`);
  }

  const defaultPk = collectionDef.model?.primaryKeyAttribute || 'id';
  const measures = normalizeMeasures(readParam(ctx, 'measures'), defaultPk);
  const dimensions = normalizeDimensions(readParam(ctx, 'dimensions'));

  if (!measures.length && !dimensions.length) {
    ctx.throw(400, 'Aggregate requires at least one valid measure or dimension');
  }

  const orders = normalizeOrders(readParam(ctx, 'orders'));
  const rawFilter = readParam(ctx, 'filter');
  let mergedFilter: Record<string, unknown> | undefined = isRecord(rawFilter) ? rawFilter : undefined;

  const hasRoles = Boolean(
    (Array.isArray(ctx.state?.currentRoles) && ctx.state.currentRoles.length > 0) || ctx.state?.currentRole,
  );
  const aclResolver = acl as AclResolverLike | undefined;

  if (hasRoles && aclResolver && typeof aclResolver.resolveActionParams === 'function') {
    let resolved: { mergedParams?: { fields?: unknown; filter?: Record<string, unknown> } } | undefined;
    try {
      resolved = await aclResolver.resolveActionParams(ctx, {
        resourceName: collection,
        actionName: 'list',
        params: {},
      });
    } catch (err: unknown) {
      if (!(err instanceof NoPermissionError)) throw err;
      try {
        resolved = await aclResolver.resolveActionParams(ctx, {
          resourceName: collection,
          actionName: 'view',
          params: {},
        });
      } catch (viewErr: unknown) {
        if (viewErr instanceof NoPermissionError) ctx.throw(403, 'Forbidden');
        throw viewErr;
      }
    }

    const allowedFields = Array.isArray(resolved?.mergedParams?.fields)
      ? new Set(resolved.mergedParams.fields.map(String))
      : null;

    if (allowedFields) {
      const aliases = new Set<string>();
      for (const m of measures) {
        if (m.alias) aliases.add(m.alias);
        const root = rootFieldName(m.field);
        if (!allowedFields.has(root)) {
          ctx.throw(403, `No permission for field "${root}"`);
        }
      }
      for (const d of dimensions) {
        if (d.alias) aliases.add(d.alias);
        const root = rootFieldName(d.field);
        if (!allowedFields.has(root)) {
          ctx.throw(403, `No permission for field "${root}"`);
        }
      }
      for (const o of orders ?? []) {
        if (aliases.has(o.field)) continue;
        const root = rootFieldName(o.field);
        if (!allowedFields.has(root)) {
          ctx.throw(403, `No permission for field "${root}"`);
        }
      }
    }

    const aclFilter = resolved?.mergedParams?.filter;
    if (isRecord(aclFilter) && Object.keys(aclFilter).length > 0) {
      mergedFilter =
        mergedFilter && Object.keys(mergedFilter).length > 0 ? { $and: [mergedFilter, aclFilter] } : aclFilter;
    }
  }

  const query: Record<string, unknown> = { context: ctx };
  if (measures.length) query.measures = measures;
  if (dimensions.length) query.dimensions = dimensions;
  if (orders) query.orders = orders;
  if (mergedFilter && Object.keys(mergedFilter).length > 0) query.filter = mergedFilter;
  const rawHaving = readParam(ctx, 'having');
  if (isRecord(rawHaving) && Object.keys(rawHaving).length > 0) query.having = rawHaving;

  const rawLimit = readParam(ctx, 'limit');
  if (rawLimit !== undefined && rawLimit !== null && rawLimit !== '') {
    const parsedLimit = Number(rawLimit);
    if (Number.isFinite(parsedLimit) && parsedLimit >= 1) {
      query.limit = Math.min(1000, Math.trunc(parsedLimit));
    }
  }
  const rawOffset = readParam(ctx, 'offset');
  if (rawOffset !== undefined && rawOffset !== null && rawOffset !== '') {
    const parsedOffset = Number(rawOffset);
    if (Number.isFinite(parsedOffset) && parsedOffset >= 0) {
      query.offset = Math.trunc(parsedOffset);
    }
  }

  const rawTimezone = readParam<string>(ctx, 'timezone');
  query.timezone = (typeof rawTimezone === 'string' && rawTimezone) || ctx.get?.('x-timezone');

  ctx.body = await repository.query(query);
  await next();
}
