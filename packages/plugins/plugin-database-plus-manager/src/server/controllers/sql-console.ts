// SPDX-License-Identifier: Apache-2.0

import { QueryTypes } from 'sequelize';
import { getDialect, resolveDatabase } from '../utils/datasource';
import { readParam } from '../utils/params';
import { MAX_ROWS, assertSafeSelect, limitRows, normalizeSqlLimit } from '../utils/sql-safety';

export async function runSql(ctx, next) {
  const sql = readParam<string>(ctx, 'sql');
  const statement = assertSafeSelect(sql);
  const limit = normalizeSqlLimit(readParam(ctx, 'limit'), MAX_ROWS);
  const { key, db } = resolveDatabase(ctx);
  const dialect = getDialect(db);

  const transaction = await db.sequelize.transaction();
  try {
    if (dialect === 'postgres' || dialect === 'mysql' || dialect === 'mariadb') {
      await db.sequelize.query('SET TRANSACTION READ ONLY', { transaction });
    }
    const rows = await db.sequelize.query(limitRows(statement, limit, dialect), {
      type: QueryTypes.SELECT,
      transaction,
    });
    const all = Array.isArray(rows) ? rows : [];
    // Defensive cap for statements limitRows cannot rewrite; never return more than the limit.
    const list = all.slice(0, limit);
    ctx.body = {
      rows: list,
      rowCount: list.length,
      limit,
      truncated: all.length >= limit,
      dataSource: key,
    };
  } finally {
    await transaction.rollback();
  }

  await next();
}
