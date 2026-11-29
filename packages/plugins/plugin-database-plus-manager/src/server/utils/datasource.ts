// SPDX-License-Identifier: Apache-2.0

import { readParam } from './params';

export interface SqlDataSourceOption {
  key: string;
  displayName: string;
  dialect: string;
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

interface DataSourceEntryLike {
  displayName?: string;
  acl?: unknown;
  collectionManager?: {
    db?: DatabaseLike;
  };
}

interface ContextWithDataSources {
  db?: DatabaseLike;
  database?: DatabaseLike;
  dataSource?: DataSourceEntryLike;
  app?: {
    acl?: unknown;
    dataSourceManager?: {
      dataSources?: Map<string, DataSourceEntryLike>;
      get?: (key: string) => DataSourceEntryLike | undefined;
    };
  };
  get?: (header: string) => string | undefined;
  throw?: (status: number, message?: string) => never;
}

function failBadRequest(ctx: ContextWithDataSources, message: string): never {
  if (typeof ctx.throw === 'function') {
    ctx.throw(400, message);
  }
  throw Object.assign(new Error(message), { status: 400 });
}

function isSqlDatabase(candidate: unknown): candidate is DatabaseLike {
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

export function resolveDatabase(ctx: ContextWithDataSources, explicitKey?: string) {
  const requested = explicitKey || readParam<string>(ctx, 'dataSource') || ctx.get?.('x-data-source') || 'main';
  const manager = ctx.app?.dataSourceManager;

  if (requested === 'main' || !manager?.get) {
    const mainEntry = manager?.get?.('main');
    const mainDb = mainEntry?.collectionManager?.db ?? ctx.database ?? ctx.db;
    if (!mainDb) {
      failBadRequest(ctx, 'Main database is not available');
    }
    return {
      key: 'main',
      displayName: mainEntry?.displayName || 'Main',
      db: mainDb,
      acl: mainEntry?.acl ?? ctx.dataSource?.acl ?? ctx.app?.acl,
    };
  }

  const entry = manager.get(requested);
  if (!entry) {
    failBadRequest(ctx, `Data source "${requested}" does not exist`);
  }
  const db = entry.collectionManager?.db;
  if (!isSqlDatabase(db)) {
    failBadRequest(ctx, `Data source "${requested}" does not support SQL operations`);
  }
  return {
    key: requested,
    displayName: entry.displayName || requested,
    db,
    acl: entry.acl ?? ctx.app?.acl,
  };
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
    });
  }

  return result;
}
