// SPDX-License-Identifier: Apache-2.0

import { listSqlDataSources, resolveDatabase } from '../utils/datasource';
import { readParam } from '../utils/params';
import { getStats, getTableDefinition, getViews, listCollections, type StatsDatabase } from '../utils/stats';

export async function statistics(ctx, next) {
  const { key, db } = resolveDatabase(ctx);
  const statsDb = db as unknown as StatsDatabase;
  const dataSources = listSqlDataSources(ctx);
  const collectionName = readParam<string>(ctx, 'collection')?.trim();
  const includeSystem = Boolean(readParam<unknown>(ctx, 'includeSystem', false));
  const exactParam = readParam<unknown>(ctx, 'exact', true);
  const exact = exactParam !== false && exactParam !== 'false';

  let views: unknown[] = [];
  try {
    views = (await getViews(statsDb)) ?? [];
  } catch {
    views = [];
  }

  if (collectionName) {
    if (!db.getCollection(collectionName)) {
      ctx.throw(400, `Collection "${collectionName}" does not exist`);
    }
    const stats = await getStats(statsDb, collectionName, { exact });
    let tableDefinition: unknown = null;
    try {
      tableDefinition = await getTableDefinition(statsDb, stats.tableName);
    } catch {
      tableDefinition = null;
    }

    ctx.body = {
      collection: stats,
      tableDefinition,
      views,
      dataSources,
      currentDataSource: key,
    };
  } else {
    const collections = await listCollections(db, { includeSystem });
    ctx.body = {
      collections,
      views,
      dataSources,
      currentDataSource: key,
    };
  }

  await next();
}
