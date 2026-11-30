// SPDX-License-Identifier: Apache-2.0

import { listConnectedDataSources, resolveDataSource } from '../utils/datasource';
import { readParam } from '../utils/params';
import {
  getStats,
  getTableDefinition,
  getViews,
  listCollections,
  type CollectionsDatabase,
  type StatsDatabase,
} from '../utils/stats';

export async function statistics(ctx, next) {
  const resolved = resolveDataSource(ctx);
  const statsTarget = (resolved.db ?? resolved.collectionManager ?? {}) as unknown as StatsDatabase &
    CollectionsDatabase;
  const mainDb = (ctx.app?.db ?? ctx.db) as CollectionsDatabase | undefined;
  const dataSources = await listConnectedDataSources(ctx);
  const collectionName = readParam<string>(ctx, 'collection')?.trim();
  const includeSystem = Boolean(readParam<unknown>(ctx, 'includeSystem', false));
  const exactParam = readParam<unknown>(ctx, 'exact', true);
  const exact = exactParam !== false && exactParam !== 'false';

  let views: unknown[] = [];
  if (resolved.isSql) {
    try {
      views = (await getViews(statsTarget)) ?? [];
    } catch {
      views = [];
    }
  }

  if (collectionName) {
    const exists =
      typeof statsTarget.getCollection === 'function' ? Boolean(statsTarget.getCollection(collectionName)) : false;
    if (!exists) {
      ctx.throw(400, `Collection "${collectionName}" does not exist`);
    }
    const stats = await getStats(statsTarget, collectionName, { exact });
    let tableDefinition: unknown = null;
    if (resolved.isSql) {
      try {
        tableDefinition = await getTableDefinition(statsTarget, stats.tableName, stats.schema);
      } catch {
        tableDefinition = null;
      }
    }

    ctx.body = {
      collection: stats,
      tableDefinition,
      views,
      dataSources,
      currentDataSource: resolved.key,
      isSql: resolved.isSql,
      capabilities: resolved.capabilities,
    };
  } else {
    const collections = await listCollections(statsTarget, {
      includeSystem,
      dataSourceKey: resolved.key,
      mainDb: mainDb ?? null,
    });
    ctx.body = {
      collections,
      views,
      dataSources,
      currentDataSource: resolved.key,
      isSql: resolved.isSql,
      capabilities: resolved.capabilities,
    };
  }

  await next();
}
