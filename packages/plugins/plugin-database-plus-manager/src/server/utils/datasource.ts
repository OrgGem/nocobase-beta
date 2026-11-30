// SPDX-License-Identifier: Apache-2.0

import { readParam } from './params';

export interface DataSourceCapabilities {
  supportsSql: boolean;
  supportsIndexes: boolean;
  supportsKeyset: boolean;
  supportsAggregate: boolean;
}

export interface SqlDataSourceOption {
  key: string;
  displayName: string;
  dialect: string;
  type?: string;
  isSql?: boolean;
  status?: string;
  capabilities?: DataSourceCapabilities;
}

interface SequelizeLike {
  getDialect?: () => string;
  query: (...args: unknown[]) => Promise<unknown>;
  transaction: (...args: unknown[]) => Promise<{ rollback: () => Promise<void> }>;
  getQueryInterface: () => unknown;
}

export interface DatabaseLike {
  sequelize: SequelizeLike;
  options?: { tablePrefix?: string; schema?: string; rawTimezone?: string };
  collections?: Map<string, unknown>;
  hasCollection?: (name: string) => boolean;
  getCollection: (name: string) => unknown;
  getRepository: (name: string) => unknown;
  queryInterface?: unknown;
}

export interface CollectionManagerLike {
  db?: DatabaseLike;
  collections?: Map<string, unknown>;
  hasCollection?: (name: string) => boolean;
  getCollection?: (name: string) => unknown;
  getCollections?: () => unknown[];
  getRepository?: (name: string) => unknown;
}

export interface DataSourceEntryLike {
  name?: string;
  displayName?: string;
  options?: Record<string, unknown>;
  acl?: unknown;
  resourceManager?: {
    registerPreActionHandler?: (
      actionName: string,
      handler: (ctx: unknown, next: () => Promise<unknown>) => Promise<unknown>,
      options?: Record<string, unknown>,
    ) => void;
  };
  collectionManager?: CollectionManagerLike;
}

export interface ContextWithDataSources {
  db?: DatabaseLike;
  database?: DatabaseLike;
  dataSource?: DataSourceEntryLike;
  app?: {
    db?: DatabaseLike;
    acl?: unknown;
    pm?: {
      get?: (name: string) => unknown;
    };
    dataSourceManager?: {
      dataSources?: Map<string, DataSourceEntryLike>;
      get?: (key: string) => DataSourceEntryLike | undefined;
    };
  };
  get?: (header: string) => string | undefined;
  throw?: (status: number, message?: string) => never;
}

export interface ResolvedDataSource {
  key: string;
  displayName: string;
  type: string;
  dialect: string;
  isSql: boolean;
  db: DatabaseLike | null;
  collectionManager: CollectionManagerLike | null;
  acl: unknown;
  capabilities: DataSourceCapabilities;
}

function failBadRequest(ctx: ContextWithDataSources, message: string): never {
  if (typeof ctx.throw === 'function') {
    ctx.throw(400, message);
  }
  throw Object.assign(new Error(message), { status: 400 });
}

export function isSqlDatabase(candidate: unknown): candidate is DatabaseLike {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'sequelize' in candidate &&
    typeof (candidate as { sequelize?: unknown }).sequelize === 'object' &&
    (candidate as { sequelize?: unknown }).sequelize !== null
  );
}

export function getDialect(db: DatabaseLike): string {
  return typeof db.sequelize?.getDialect === 'function' ? db.sequelize.getDialect() : 'postgres';
}

function detectEntryType(key: string, entry?: DataSourceEntryLike, db?: DatabaseLike | null): string {
  if (key === 'main') return 'main';
  if (typeof entry?.options?.type === 'string' && entry.options.type) {
    return entry.options.type;
  }
  const ctorName = entry?.constructor?.name || '';
  if (/elasticsearch/i.test(ctorName)) return 'elasticsearch';
  if (/mssql/i.test(ctorName)) return 'mssql';
  if (/postgres/i.test(ctorName)) return 'postgres';
  if (/mysql/i.test(ctorName)) return 'mysql';
  if (/mariadb/i.test(ctorName)) return 'mariadb';
  if (db) return getDialect(db);
  return 'external';
}

function inferCapabilities(isSql: boolean, cm?: CollectionManagerLike | null): DataSourceCapabilities {
  if (isSql) {
    return {
      supportsSql: true,
      supportsIndexes: true,
      supportsKeyset: true,
      supportsAggregate: true,
    };
  }
  let supportsAggregate = false;
  try {
    const cols = typeof cm?.getCollections === 'function' ? cm.getCollections() : [];
    const first = cols[0] as { name?: string } | undefined;
    if (first?.name && typeof cm?.getRepository === 'function') {
      const repo = cm.getRepository(first.name) as { query?: unknown } | undefined;
      supportsAggregate = typeof repo?.query === 'function';
    }
  } catch {
    supportsAggregate = false;
  }
  return {
    supportsSql: false,
    supportsIndexes: false,
    supportsKeyset: false,
    supportsAggregate,
  };
}

function unwrapI18nTemplate(label: string): string {
  const match = label.trim().match(/^\{\{\s*t\(\s*['"](.+?)['"]\s*(?:,.*)?\)\s*\}\}$/);
  return match?.[1] ? match[1] : label;
}

async function readStoredDataSourceNames(
  mainDb?: DatabaseLike,
): Promise<Map<string, { displayName?: string; type?: string }>> {
  const map = new Map<string, { displayName?: string; type?: string }>();
  if (!mainDb || typeof mainDb.getRepository !== 'function') return map;
  try {
    const repo = mainDb.getRepository('dataSources') as
      | { find?: () => Promise<Array<{ get?: (name: string) => unknown } & Record<string, unknown>>> }
      | undefined;
    if (!repo || typeof repo.find !== 'function') return map;
    const rows = await repo.find();
    for (const row of rows) {
      const readField = (field: string) => (typeof row.get === 'function' ? row.get(field) : row[field]);
      const key = readField('key');
      if (typeof key === 'string' && key) {
        const displayName = readField('displayName');
        const type = readField('type');
        map.set(key, {
          displayName: typeof displayName === 'string' && displayName ? unwrapI18nTemplate(displayName) : undefined,
          type: typeof type === 'string' && type ? type : undefined,
        });
      }
    }
  } catch {
    // Ignore when dataSources metadata table is absent (unit/minimal test harnesses)
  }
  return map;
}

export function resolveDataSource(ctx: ContextWithDataSources, explicitKey?: string): ResolvedDataSource {
  const requested = explicitKey || readParam<string>(ctx, 'dataSource') || ctx.get?.('x-data-source') || 'main';
  const manager = ctx.app?.dataSourceManager;

  if (requested === 'main' || !manager?.get) {
    const mainEntry = manager?.get?.('main');
    const mainDbCandidate = mainEntry?.collectionManager?.db ?? ctx.app?.db ?? ctx.database ?? ctx.db;
    if (!mainDbCandidate || !isSqlDatabase(mainDbCandidate)) {
      const fallbackDb = ctx.database ?? ctx.db ?? ctx.app?.db;
      if (!fallbackDb) {
        failBadRequest(ctx, 'Main database is not available');
      }
      const sqlFlag = isSqlDatabase(fallbackDb);
      const dialect = sqlFlag ? getDialect(fallbackDb) : 'postgres';
      return {
        key: 'main',
        displayName: mainEntry?.displayName || 'Main',
        type: 'main',
        dialect,
        isSql: true,
        db: fallbackDb,
        collectionManager: mainEntry?.collectionManager ?? null,
        acl: mainEntry?.acl ?? ctx.dataSource?.acl ?? ctx.app?.acl,
        capabilities: inferCapabilities(true),
      };
    }

    const dialect = getDialect(mainDbCandidate);
    return {
      key: 'main',
      displayName: mainEntry?.displayName || 'Main',
      type: 'main',
      dialect,
      isSql: true,
      db: mainDbCandidate,
      collectionManager: mainEntry?.collectionManager ?? null,
      acl: mainEntry?.acl ?? ctx.dataSource?.acl ?? ctx.app?.acl,
      capabilities: inferCapabilities(true),
    };
  }

  const entry = manager.get(requested);
  if (!entry) {
    failBadRequest(ctx, `Data source "${requested}" does not exist`);
  }

  const dbCandidate = entry.collectionManager?.db;
  const sqlFlag = isSqlDatabase(dbCandidate);
  const db = sqlFlag ? dbCandidate : null;
  const type = detectEntryType(requested, entry, db);
  const dialect = db ? getDialect(db) : type;

  return {
    key: requested,
    displayName: entry.displayName || requested,
    type,
    dialect,
    isSql: sqlFlag,
    db,
    collectionManager: entry.collectionManager ?? null,
    acl: entry.acl ?? ctx.app?.acl,
    capabilities: inferCapabilities(sqlFlag, entry.collectionManager),
  };
}

export function resolveDatabase(ctx: ContextWithDataSources, explicitKey?: string) {
  const resolved = resolveDataSource(ctx, explicitKey);
  if (!resolved.isSql || !resolved.db) {
    failBadRequest(ctx, `Data source "${resolved.key}" does not support SQL operations`);
  }
  return {
    key: resolved.key,
    displayName: resolved.displayName,
    db: resolved.db,
    acl: resolved.acl,
  };
}

export async function listConnectedDataSources(ctx: ContextWithDataSources): Promise<SqlDataSourceOption[]> {
  const entries = ctx.app?.dataSourceManager?.dataSources;
  const mainDb = ctx.app?.db ?? ctx.db ?? ctx.database;
  const storedNames = await readStoredDataSourceNames(mainDb);
  const dsmPlugin = ctx.app?.pm?.get?.('data-source-manager') as
    | { dataSourceStatus?: Record<string, string | undefined> }
    | undefined;
  const result: SqlDataSourceOption[] = [];

  if (entries instanceof Map) {
    for (const [key, entry] of entries.entries()) {
      const dbCandidate = entry?.collectionManager?.db;
      const sqlFlag = isSqlDatabase(dbCandidate);
      const db = sqlFlag ? dbCandidate : null;
      const stored = storedNames.get(key);
      const type = stored?.type || detectEntryType(key, entry, db);
      const dialect = db ? getDialect(db) : type;
      const displayName = stored?.displayName || entry?.displayName || (key === 'main' ? 'Main' : key);
      const status = dsmPlugin?.dataSourceStatus?.[key] || 'loaded';

      result.push({
        key,
        displayName,
        dialect,
        type,
        isSql: sqlFlag,
        status,
        capabilities: inferCapabilities(sqlFlag, entry?.collectionManager),
      });
    }
  }

  if (!result.some((item) => item.key === 'main')) {
    const fallbackDb = ctx.database ?? ctx.db ?? ctx.app?.db;
    const sqlFlag = fallbackDb ? isSqlDatabase(fallbackDb) : true;
    result.unshift({
      key: 'main',
      displayName: storedNames.get('main')?.displayName || 'Main',
      dialect: fallbackDb && sqlFlag ? getDialect(fallbackDb) : 'postgres',
      type: 'main',
      isSql: true,
      status: 'loaded',
      capabilities: inferCapabilities(true),
    });
  }

  return result;
}

export function listSqlDataSources(ctx: ContextWithDataSources): SqlDataSourceOption[] {
  const entries = ctx.app?.dataSourceManager?.dataSources;
  const result: SqlDataSourceOption[] = [];

  if (entries instanceof Map) {
    for (const [key, entry] of entries.entries()) {
      const db = entry?.collectionManager?.db;
      if (isSqlDatabase(db)) {
        result.push({
          key,
          displayName: entry.displayName || (key === 'main' ? 'Main' : key),
          dialect: getDialect(db),
          type: detectEntryType(key, entry, db),
          isSql: true,
          capabilities: inferCapabilities(true),
        });
      }
    }
  }

  if (!result.some((item) => item.key === 'main')) {
    const fallbackDb = ctx.database ?? ctx.db;
    result.unshift({
      key: 'main',
      displayName: 'Main',
      dialect: fallbackDb ? getDialect(fallbackDb) : 'postgres',
      type: 'main',
      isSql: true,
      capabilities: inferCapabilities(true),
    });
  }

  return result;
}

export function buildCollectionOverrideKey(dataSourceKey: string | undefined, collectionName: string): string {
  const cleanCol = collectionName.trim();
  const cleanDs = (dataSourceKey || 'main').trim();
  if (!cleanDs || cleanDs === 'main') {
    return cleanCol;
  }
  return `${cleanDs}:${cleanCol}`;
}
