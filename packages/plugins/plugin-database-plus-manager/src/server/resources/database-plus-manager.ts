// SPDX-License-Identifier: Apache-2.0

import { NoPermissionError } from '@nocobase/acl';
import type { Repository } from '@nocobase/database';
import { ResourceOptions } from '@nocobase/resourcer';
import { aggregate } from '../controllers/aggregate';
import { addIndex, listIndexes, removeIndex } from '../controllers/indexes';
import { logsActions } from '../controllers/logs';
import { runSql } from '../controllers/sql-console';
import { statistics } from '../controllers/statistics';
import { findKeysetPage, supportsKeysetPagination } from '../services/keyset-repository';
import { createCursor, parseCursor } from '../utils/cursor';
import { buildCollectionOverrideKey, getDialect, resolveDatabase } from '../utils/datasource';
import { buildSeekFilter } from '../utils/keyset';
import { hashFilter, normalizeSort } from '../utils/sort';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const DEFAULT_MODE = 'offset';

export type PaginationMode = 'offset' | 'keyset' | 'cursor';

export interface StoredPaginationSettings {
  paginationMode: PaginationMode;
  defaultLimit: number;
  collectionModes: Record<string, PaginationMode>;
}

const SETTINGS_CACHE_TTL_MS = 2000;
let cachedSettings: StoredPaginationSettings | null = null;
let cachedSettingsAt = 0;

export function resetPaginationSettingsCache() {
  cachedSettings = null;
  cachedSettingsAt = 0;
}

function isPaginationMode(value: unknown): value is PaginationMode {
  return value === 'offset' || value === 'keyset' || value === 'cursor';
}

function normalizeLimit(value: unknown, fallback = DEFAULT_LIMIT): number {
  const num = Number(value ?? fallback);
  if (!Number.isSafeInteger(num) || num < 1 || num > MAX_LIMIT) {
    throw Object.assign(new Error('Invalid limit'), { status: 400 });
  }
  return num;
}

function sanitizeCollectionModes(value: unknown): Record<string, PaginationMode> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, PaginationMode> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const trimmed = key.trim();
    if (trimmed && isPaginationMode(entry)) {
      result[trimmed] = entry;
    }
  }
  return result;
}

function modelValue(row: unknown, field: string): unknown {
  const clean = field.replace(/^[+-]/, '');
  if (typeof row === 'object' && row !== null) {
    if ('get' in row && typeof (row as { get?: unknown }).get === 'function') {
      return (row as { get: (k: string) => unknown }).get(clean);
    }
    if (clean in row) {
      return (row as Record<string, unknown>)[clean];
    }
  }
  return undefined;
}

function getSecret(ctx: { app?: { secret?: unknown } }): string {
  return String(ctx.app?.secret || process.env.APP_KEY || process.env.NC_APP_SECRET || 'database-plus-manager');
}

interface SettingsRowLike {
  get: (key: string) => unknown;
  update: (values: Record<string, unknown>) => Promise<unknown>;
}

interface SettingsRepoLike {
  findOne: () => Promise<SettingsRowLike | null>;
  create: (options: { values: Record<string, unknown> }) => Promise<SettingsRowLike>;
}

export async function loadStoredPaginationSettings(
  db:
    | {
        getRepository?: (name: string) => unknown;
      }
    | undefined,
): Promise<StoredPaginationSettings> {
  if (cachedSettings && Date.now() - cachedSettingsAt < SETTINGS_CACHE_TTL_MS) {
    return cachedSettings;
  }
  const fallback: StoredPaginationSettings = {
    paginationMode: DEFAULT_MODE,
    defaultLimit: DEFAULT_LIMIT,
    collectionModes: {},
  };
  if (!db || typeof db.getRepository !== 'function') return fallback;

  try {
    const repo = db.getRepository('databasePlusManagerSettings') as SettingsRepoLike | undefined;
    if (!repo || typeof repo.findOne !== 'function') return fallback;
    const row = await repo.findOne();
    if (!row) return fallback;
    const modeVal = row.get('paginationMode');
    const rawLimit = Number(row.get('defaultLimit'));
    const loaded: StoredPaginationSettings = {
      paginationMode: isPaginationMode(modeVal) ? modeVal : DEFAULT_MODE,
      defaultLimit: Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= MAX_LIMIT ? rawLimit : DEFAULT_LIMIT,
      collectionModes: sanitizeCollectionModes(row.get('collectionModes')),
    };
    cachedSettings = loaded;
    cachedSettingsAt = Date.now();
    return loaded;
  } catch {
    return fallback;
  }
}

function extractCollectionMeta(
  db: { getCollection?: (name: string) => unknown } | undefined,
  collectionName: string,
): { tieBreaker: string; nullableFields?: ReadonlySet<string> } {
  if (!db || typeof db.getCollection !== 'function') {
    return { tieBreaker: 'id' };
  }
  try {
    const col = db.getCollection(collectionName) as
      | {
          filterTargetKey?: string | string[];
          model?: {
            primaryKeyAttribute?: string;
            getAttributes?: () => Record<string, { allowNull?: boolean; primaryKey?: boolean }>;
          };
        }
      | undefined;
    const pk =
      col?.model?.primaryKeyAttribute ||
      (typeof col?.filterTargetKey === 'string' ? col.filterTargetKey : undefined) ||
      'id';
    if (typeof col?.model?.getAttributes === 'function') {
      const attrs = col.model.getAttributes();
      const nullable = new Set<string>();
      for (const [attrName, attrDef] of Object.entries(attrs)) {
        if (!attrDef?.primaryKey && attrDef?.allowNull !== false) {
          nullable.add(attrName);
        }
      }
      return { tieBreaker: pk, nullableFields: nullable };
    }
    return { tieBreaker: pk };
  } catch {
    return { tieBreaker: 'id' };
  }
}

function parseAfterValues(after: unknown, sort: string[]): unknown[] {
  if (Array.isArray(after)) {
    if (after.length !== sort.length) {
      throw Object.assign(new Error('Keyset "after" values length must match sort fields'), { status: 400 });
    }
    return after;
  }
  if (after && typeof after === 'object') {
    const record = after as Record<string, unknown>;
    return sort.map((field) => {
      const clean = field.replace(/^[+-]/, '');
      if (!(clean in record)) {
        throw Object.assign(new Error(`Missing keyset "after" value for sort field "${clean}"`), { status: 400 });
      }
      return record[clean];
    });
  }
  return [];
}

export async function cursorPaginationAction(ctx, next) {
  const standalone = ctx.action.resourceName === 'databasePlusManager';
  const rawParams = ctx.action.params || {};
  const mergedInput =
    rawParams.values && typeof rawParams.values === 'object' && !Array.isArray(rawParams.values)
      ? { ...rawParams, ...(rawParams.values as Record<string, unknown>) }
      : rawParams;
  const collection = standalone ? String(mergedInput.collection || '') : String(ctx.action.resourceName || '');
  let params = mergedInput;

  const resolvedDs = standalone && (params.dataSource || ctx.get?.('x-data-source')) ? resolveDatabase(ctx) : null;
  const targetDb = resolvedDs?.db ?? ctx.dataSource?.collectionManager?.db ?? ctx.db;

  if (standalone) {
    if (!collection || collection.includes('.')) ctx.throw(403);
    const acl = resolvedDs?.acl || ctx.dataSource?.acl || ctx.app?.acl;
    if (acl && typeof acl.resolveActionParams === 'function') {
      const resolved = await acl
        .resolveActionParams(ctx, {
          resourceName: collection,
          actionName: 'list',
          params,
        })
        .catch((error: unknown) => {
          if (error instanceof NoPermissionError) ctx.throw(403);
          throw error;
        });
      params = resolved.mergedParams;
    }
  }

  let requestedMode: PaginationMode;
  let fallbackLimit = DEFAULT_LIMIT;
  const effectiveDsKey =
    resolvedDs?.key ||
    (typeof ctx.dataSource?.name === 'string' && ctx.dataSource.name
      ? ctx.dataSource.name
      : ctx.get?.('x-data-source')) ||
    'main';
  if (isPaginationMode(params.paginationMode)) {
    requestedMode = params.paginationMode;
  } else {
    const settings = await loadStoredPaginationSettings(ctx.app?.db ?? ctx.db);
    fallbackLimit = settings.defaultLimit;
    const scopedKey = buildCollectionOverrideKey(effectiveDsKey, collection);
    const configured =
      settings.collectionModes[scopedKey] ?? settings.collectionModes[collection] ?? settings.paginationMode;
    requestedMode = configured === 'offset' && standalone ? 'cursor' : configured;
  }

  if (requestedMode === 'offset') {
    throw Object.assign(new Error('Use the built-in list action for offset pagination'), { status: 400 });
  }

  const limitValue = normalizeLimit(params.limit, fallbackLimit);
  const { tieBreaker, nullableFields } = extractCollectionMeta(targetDb, collection);
  const sort = normalizeSort(params.sort, tieBreaker);
  const filter = (params.filter ?? {}) as Record<string, unknown>;
  const secret = getSecret(ctx);

  let values: unknown[] = [];
  const token = params.cursor;
  if (token) {
    const payload = parseCursor(String(token), secret);
    if (
      payload.collection !== collection ||
      payload.sort.join(',') !== sort.join(',') ||
      payload.filterHash !== hashFilter(filter)
    ) {
      throw Object.assign(new Error('Cursor does not match this query'), { status: 400 });
    }
    values = payload.values;
  } else if (requestedMode === 'keyset' && params.after !== undefined && params.after !== null) {
    values = parseAfterValues(params.after, sort);
  }

  const repository = standalone
    ? (resolvedDs?.db ?? ctx.dataSource?.collectionManager ?? ctx.db).getRepository(collection)
    : ctx.getCurrentRepository();

  if (!supportsKeysetPagination(repository)) {
    ctx.throw(400, `Collection "${collection}" does not support cursor/keyset pagination`);
  }

  const seekOptions =
    nullableFields !== undefined
      ? {
          nullableFields,
          dialect: targetDb?.sequelize ? getDialect(targetDb) : undefined,
        }
      : undefined;

  const { rows: page, hasNext } = await findKeysetPage<unknown>(repository as Repository, {
    context: ctx,
    filter: buildSeekFilter(filter, sort, values, seekOptions),
    fields: params.fields,
    appends: params.appends,
    except: params.except,
    sort,
    limit: limitValue,
  });

  const last = page[page.length - 1];
  const lastValues = last ? sort.map((field) => modelValue(last, field) ?? null) : [];
  const seekValues =
    requestedMode === 'keyset' && last
      ? Object.fromEntries(sort.map((field, idx) => [field.replace(/^[+-]/, ''), lastValues[idx]]))
      : null;

  const nextCursor =
    hasNext && last
      ? createCursor(
          {
            v: 1,
            collection,
            sort,
            values: lastValues,
            filterHash: hashFilter(filter),
            exp: Date.now() + 15 * 60 * 1000,
          },
          secret,
        )
      : null;

  ctx.body = {
    rows: page,
    nextCursor,
    hasNext,
    limit: limitValue,
    sort,
    mode: requestedMode,
    ...(requestedMode === 'keyset' ? { seekValues } : {}),
  };
  await next();
}

const resource: ResourceOptions = {
  name: 'databasePlusManager',
  actions: {
    async getSettings(ctx, next) {
      const repo = ctx.db.getRepository('databasePlusManagerSettings') as SettingsRepoLike;
      let row = await repo.findOne();
      if (!row) {
        row = await repo.create({
          values: { paginationMode: DEFAULT_MODE, defaultLimit: DEFAULT_LIMIT, collectionModes: {} },
        });
      }
      const modeVal = row.get('paginationMode');
      const rawLimit = Number(row.get('defaultLimit'));
      const settings: StoredPaginationSettings = {
        paginationMode: isPaginationMode(modeVal) ? modeVal : DEFAULT_MODE,
        defaultLimit:
          Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= MAX_LIMIT ? rawLimit : DEFAULT_LIMIT,
        collectionModes: sanitizeCollectionModes(row.get('collectionModes')),
      };
      cachedSettings = settings;
      cachedSettingsAt = Date.now();
      ctx.body = settings;
      await next();
    },
    async saveSettings(ctx, next) {
      const source = (ctx.action?.params?.values ?? ctx.request?.body ?? ctx.action?.params ?? {}) as Record<
        string,
        unknown
      >;
      const rawMode = source.paginationMode;
      if (rawMode !== undefined && !isPaginationMode(rawMode)) {
        throw Object.assign(new Error('Invalid pagination mode'), { status: 400 });
      }
      const paginationMode: PaginationMode = isPaginationMode(rawMode) ? rawMode : DEFAULT_MODE;
      const defaultLimit =
        source.defaultLimit !== undefined ? normalizeLimit(source.defaultLimit, DEFAULT_LIMIT) : DEFAULT_LIMIT;
      const collectionModes =
        source.collectionModes !== undefined ? sanitizeCollectionModes(source.collectionModes) : {};

      const repo = ctx.db.getRepository('databasePlusManagerSettings') as SettingsRepoLike;
      const existing = await repo.findOne();
      const nextValues: StoredPaginationSettings = {
        paginationMode,
        defaultLimit:
          source.defaultLimit !== undefined ? defaultLimit : Number(existing?.get('defaultLimit')) || DEFAULT_LIMIT,
        collectionModes:
          source.collectionModes !== undefined
            ? collectionModes
            : sanitizeCollectionModes(existing?.get('collectionModes')),
      };

      if (existing) {
        await existing.update(nextValues as unknown as Record<string, unknown>);
      } else {
        await repo.create({ values: nextValues as unknown as Record<string, unknown> });
      }
      cachedSettings = nextValues;
      cachedSettingsAt = Date.now();
      ctx.body = nextValues;
      await next();
    },
    cursor: cursorPaginationAction,
    statistics,
    listIndexes,
    addIndex,
    removeIndex,
    runSql,
    aggregate,
    ...logsActions,
  },
};

export default resource;
