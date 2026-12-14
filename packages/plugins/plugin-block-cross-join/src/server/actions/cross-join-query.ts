// SPDX-License-Identifier: Apache-2.0

import { Context } from '@nocobase/actions';
import { outputColumns } from '../../shared/columns';
import { NoPermissionError } from '@nocobase/acl';

interface JoinConfig {
  dataSource: string;
  collection: string;
  joinType: 'left' | 'inner';
  leftField: string;
  rightField: string;
}

interface ColumnConfig {
  source: number; // 0 = primary, 1 = join[0], ...
  field: string;
  alias?: string;
  jsonExpand?: string[];
}

interface CrossJoinConfig {
  primarySource: {
    dataSource: string;
    collection: string;
    filter?: Record<string, unknown>;
  };
  joins: JoinConfig[];
  columns: ColumnConfig[];
  defaultSort?: string[];
}

function toPlainObject(row: Record<string, unknown>): Record<string, unknown> {
  if (row && typeof row.toJSON === 'function') {
    return row.toJSON();
  }
  return row;
}

function buildJoinMap(rows: Record<string, unknown>[], keyField: string): Map<string, Record<string, unknown>[]> {
  const map = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const key = String(row[keyField] ?? '');
    const matches = map.get(key) || [];
    matches.push(row);
    map.set(key, matches);
  }
  return map;
}

function prefixRow(row: Record<string, unknown>, prefix: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    result[`${prefix}.${k}`] = v;
  }
  return result;
}

function applyJoin(
  leftRows: Record<string, unknown>[],
  rightRows: Record<string, unknown>[],
  joinConfig: JoinConfig,
  joinIndex: number,
): Record<string, unknown>[] {
  const rightMap = buildJoinMap(rightRows, joinConfig.rightField);
  const rightPrefix = `join${joinIndex}`;
  const result: Record<string, unknown>[] = [];

  for (const leftRow of leftRows) {
    const key = String(leftRow[`primary.${joinConfig.leftField}`] ?? leftRow[joinConfig.leftField] ?? '');
    const matches = rightMap.get(key);

    if (matches && matches.length > 0) {
      for (const match of matches) {
        result.push({ ...leftRow, ...prefixRow(match, rightPrefix) });
      }
    } else if (joinConfig.joinType === 'left') {
      result.push({ ...leftRow });
    }
    // inner join: skip rows with no match
  }

  return result;
}

function applyColumnMapping(rows: Record<string, unknown>[], columns: ColumnConfig[]): Record<string, unknown>[] {
  const outputs = outputColumns(columns);
  return rows.map((row) => {
    const parsed = new Map<string, unknown>();
    return Object.fromEntries(
      outputs.map(({ key, input, jsonKey }) => {
        const value = row[input];
        if (jsonKey === undefined) return [key, value ?? null];
        if (!parsed.has(input)) {
          try {
            parsed.set(input, typeof value === 'string' ? JSON.parse(value) : value);
          } catch {
            parsed.set(input, null);
          }
        }
        const obj = parsed.get(input);
        const expanded =
          obj && typeof obj === 'object' && !Array.isArray(obj) && Object.prototype.hasOwnProperty.call(obj, jsonKey)
            ? (obj as Record<string, unknown>)[jsonKey]
            : null;
        return [key, expanded ?? null];
      }),
    );
  });
}

type Row = Record<string, unknown>;
interface BatchCollection {
  filterTargetKey?: string | string[] | null;
  model?: { primaryKeyAttributes?: string[] };
  fields?: { has?(name: string): boolean };
  getField?(name: string): unknown;
}
interface BatchRepository {
  collection?: BatchCollection;
  find(options: Record<string, unknown>): Promise<Row[]>;
}

const MAX_PAGE_SIZE = 500;
const DEFAULT_MAX_SCAN_ROWS = 100_000;
const DEFAULT_MAX_JOIN_ROWS = 100_000;

function readPositiveLimit(envName: string, fallback: number): number {
  const parsed = Number(process.env[envName]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function resolveKeyFields(collection: BatchCollection | undefined): string[] {
  if (!collection) return ['id'];
  if (collection.filterTargetKey) {
    return Array.isArray(collection.filterTargetKey) ? [...collection.filterTargetKey] : [collection.filterTargetKey];
  }
  const primaryKeys = collection.model?.primaryKeyAttributes;
  if (Array.isArray(primaryKeys) && primaryKeys.length > 0) {
    return [...primaryKeys];
  }
  if (collection.getField?.('id') || collection.fields?.has?.('id')) {
    return ['id'];
  }
  return [];
}

function isFieldAllowed(field: string, options: Record<string, unknown>): boolean {
  const fields = Array.isArray(options.fields) ? (options.fields as string[]) : undefined;
  const except = Array.isArray(options.except) ? (options.except as string[]) : [];
  if (fields && !fields.includes(field)) return false;
  return !except.includes(field);
}

// Keep the original order and append a sortable unique key to break ties between pages without failing on ES `_id` or keyless views.
async function* batches(repo: BatchRepository, options: Record<string, unknown>, maxRows: number) {
  const order = options.sort;
  const sort: string[] = Array.isArray(order) ? [...order] : typeof order === 'string' ? [order] : [];
  const keyFields = resolveKeyFields(repo.collection);
  for (const field of keyFields) {
    // Elasticsearch rejects sorting on `_id` (fielddata disallowed), and ACL-excluded fields must not be forced into sort.
    if (field === '_id' || !isFieldAllowed(field, options)) continue;
    if (!sort.some((item) => item.replace(/^[+-]/, '') === field)) sort.push(field);
  }
  const limit = 1000;
  const pageStarts = new Set<string>();
  let scanned = 0;
  for (let offset = 0; ; offset += limit) {
    const findOptions = sort.length ? { ...options, sort, limit, offset } : { ...options, limit, offset };
    const rows = (await repo.find(findOptions)).map(toPlainObject);
    if (!rows.length) break;
    // A custom datasource may ignore offset. Abort if a page repeats instead of looping forever.
    const firstKey = keyFields.map((field) => rows[0][field]);
    const signature =
      firstKey.length && firstKey.every((value) => value != null)
        ? JSON.stringify(firstKey.map(String))
        : JSON.stringify(rows[0]);
    if (pageStarts.has(signature)) throw new Error('Cross Join datasource returned a repeated page');
    pageStarts.add(signature);
    scanned += rows.length;
    if (scanned > maxRows) {
      throw Object.assign(new Error(`Cross Join query exceeded maximum scan row limit (${maxRows})`), { status: 400 });
    }
    yield rows;
    if (rows.length < limit) break;
  }
}

export async function crossJoinQuery(ctx: Context, next: () => Promise<void>) {
  const { config, page = 1, pageSize = 20, sort } = ctx.action.params.values || ctx.action.params;

  if (!config?.primarySource) {
    ctx.throw(400, 'Missing primarySource in config');
  }

  const dsManager = ctx.app.dataSourceManager;
  const { primarySource, joins = [], columns = [] } = config as CrossJoinConfig;

  // 1. Get primary datasource and repository
  const primaryDS = dsManager.get(primarySource.dataSource);
  if (!primaryDS) {
    ctx.throw(400, `Datasource "${primarySource.dataSource}" not found`);
  }

  const primaryRepo = primaryDS.collectionManager.getRepository(primarySource.collection);
  if (!primaryRepo) {
    ctx.throw(400, `Collection "${primarySource.collection}" not found in datasource "${primarySource.dataSource}"`);
  }

  // Resolve every source before querying, including joins whose input might be empty.
  const sources = [primarySource, ...joins];
  const permissions = await Promise.all(
    sources.map(async (source, index) => {
      const dataSource = dsManager.get(source.dataSource);
      if (!dataSource?.acl) ctx.throw(403);
      const permissionContext = Object.create(ctx);
      Object.defineProperties(permissionContext, {
        dataSource: { value: dataSource },
        database: { value: dataSource.collectionManager.db },
      });
      const resolved = await dataSource.acl
        .resolveActionParams(permissionContext, {
          resourceName: source.collection,
          actionName: 'list',
          params: index === 0 ? { filter: primarySource.filter || {}, sort: sort || config.defaultSort } : {},
        })
        .catch((error: unknown) => {
          if (error instanceof NoPermissionError) ctx.throw(403);
          throw error;
        });
      const fields: string[] | undefined = resolved.parsedParams?.fields;
      const except: string[] = resolved.parsedParams?.except || [];
      const assertField = (field: string) => {
        const name = field.replace(/^[+-]/, '').split('.')[0];
        if ((fields && !fields.includes(name)) || except.includes(name)) ctx.throw(403);
      };
      columns.filter((column) => column.source === index).forEach((column) => assertField(column.field));
      if (index === 0) {
        joins.forEach((join) => assertField(join.leftField));
        const requestedSort = sort || config.defaultSort || [];
        (Array.isArray(requestedSort) ? requestedSort : [requestedSort]).forEach(assertField);
        const checkFilter = (filter: unknown) => {
          if (!filter || typeof filter !== 'object') return;
          for (const [key, value] of Object.entries(filter)) {
            if (key.startsWith('$') || Array.isArray(filter)) checkFilter(value);
            else assertField(key);
          }
        };
        checkFilter(primarySource.filter);
      } else {
        assertField(joins[index - 1].rightField);
      }
      return resolved.mergedParams;
    }),
  );

  const rawPage = Number(page);
  const rawPageSize = Number(pageSize);
  const safePage = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const safePageSize = Number.isFinite(rawPageSize)
    ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(rawPageSize)))
    : 20;
  const maxScanRows = readPositiveLimit('CROSS_JOIN_MAX_SCAN_ROWS', DEFAULT_MAX_SCAN_ROWS);
  const maxJoinRows = readPositiveLimit('CROSS_JOIN_MAX_JOIN_ROWS', DEFAULT_MAX_JOIN_ROWS);

  const hasInnerJoin = joins.some((j) => j.joinType === 'inner');
  const start = (safePage - 1) * safePageSize;
  const end = start + safePageSize;
  const paginatedRows: Row[] = [];
  let totalCount = 0;

  async function joinBatch(primaryRows: Row[]) {
    let joined = primaryRows.map((row) => prefixRow(row, 'primary'));
    for (const [index, join] of joins.entries()) {
      const ds = dsManager.get(join.dataSource);
      const repo = ds?.collectionManager.getRepository(join.collection);
      if (!repo) ctx.throw(400, `Collection "${join.collection}" not found in datasource "${join.dataSource}"`);
      const keys = [...new Set(joined.map((row) => row[`primary.${join.leftField}`]).filter((v) => v != null))];
      if (!keys.length) {
        if (join.joinType === 'inner') return [];
        continue;
      }
      const permission = permissions[index + 1];
      const filter = { $and: [permission.filter || {}, { [join.rightField]: { $in: keys.map(String) } }] };
      const right: Row[] = [];
      for await (const rows of batches(repo, { ...permission, context: ctx, filter }, maxJoinRows)) {
        for (const row of rows) right.push(row);
      }
      joined = applyJoin(joined, right, join, index);
      if (joined.length > maxJoinRows) {
        ctx.throw(400, `Cross Join query exceeded maximum joined row limit (${maxJoinRows})`);
      }
    }
    return joined;
  }

  if (hasInnerJoin) {
    // Count all matches, but retain only the requested window across primary batches.
    for await (const primary of batches(primaryRepo, { ...permissions[0], context: ctx }, maxScanRows)) {
      const joined = await joinBatch(primary);
      const from = Math.max(0, start - totalCount);
      const to = Math.min(joined.length, end - totalCount);
      for (let i = from; i < to; i++) paginatedRows.push(joined[i]);
      totalCount += joined.length;
    }
  } else {
    const [rows, count] = await Promise.all([
      primaryRepo.find({ ...permissions[0], context: ctx, limit: safePageSize, offset: start }),
      primaryRepo.count({ filter: permissions[0].filter, context: ctx }),
    ]);
    for (const row of await joinBatch(rows.map(toPlainObject))) paginatedRows.push(row);
    totalCount = Number(count);
  }

  // 6. Apply column mapping
  const finalRows = columns.length > 0 ? applyColumnMapping(paginatedRows, columns) : paginatedRows;

  ctx.body = {
    rows: finalRows,
    page: safePage,
    pageSize: safePageSize,
    count: totalCount,
  };

  await next();
}
