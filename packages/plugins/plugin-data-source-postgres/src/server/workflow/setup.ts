/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import { QueryTypes } from 'sequelize';
import { DEFAULT_SCHEMA } from '../../constants';
import { DELETE_EVENTS, postgresDeleteSql } from '../../delete-sql';
import { POSTGRES_NOTIFY_MARKER, postgresNotifySql } from '../../notify-sql';
import { PostgresValidationError } from '../utils/validation-error';
import { isName, postgresTarget } from './trigger';

interface NotificationObjects {
  has_function: boolean;
  owned_function: boolean;
  has_trigger: boolean;
  matching_trigger: boolean;
}

// tgargs stores each argument as a zero-terminated string in the server encoding.
// tgtype 21 denotes an AFTER INSERT OR UPDATE row trigger (ROW | INSERT | UPDATE).
const inspectObjects = `
  SELECT p.oid IS NOT NULL AS has_function,
         p.prorettype = 'trigger'::regtype AND obj_description(p.oid, 'pg_proc') = $4 AS owned_function,
         t.oid IS NOT NULL AS has_trigger,
         t.tgfoid = p.oid AND obj_description(t.oid, 'pg_trigger') = $4
           AND t.tgenabled IN ('O', 'A') AND t.tgtype = 21 AND t.tgqual IS NULL AND t.tgnargs = 1
           AND t.tgargs = convert_to($3, getdatabaseencoding()) || decode('00', 'hex') AS matching_trigger
    FROM pg_namespace n
    JOIN pg_class c ON c.relnamespace = n.oid AND c.relkind IN ('r', 'p')
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_proc p ON p.pronamespace = n.oid AND p.proname = 'nocobase_notify_change' AND p.pronargs = 0
    LEFT JOIN pg_trigger t ON t.tgrelid = c.oid AND t.tgname = 'nocobase_notify_change'
   WHERE n.nspname::text = $1 AND c.relname::text = $2 AND a.attname::text = $3`;

export async function setupPostgresNotifications(ctx: Context, next: Next) {
  if (!Array.isArray(ctx.state?.currentRoles) || !ctx.state.currentRoles.includes('root')) {
    throw new PostgresValidationError('Only root can set up PostgreSQL notifications', {}, 403);
  }
  if (ctx.method !== 'POST') throw new PostgresValidationError('Notification setup requires a POST request', {}, 405);

  const { collection: name, sourceTable, sourceKey, mode } = ctx.action.params.values || {};
  const target = postgresTarget(ctx.app.dataSourceManager, name);
  if (!target || typeof target.collection.filterTargetKey !== 'string') {
    throw new PostgresValidationError('Select an external PostgreSQL table or view with a single record key');
  }
  const { source, collection } = target;
  const db = source.collectionManager.db;
  const schema = db.options.schema || DEFAULT_SCHEMA;
  const isView = collection.options.view || collection.options.template === 'view';
  const table = isView ? sourceTable : collection.options.tableName || collection.name;
  const targetKey = collection.getField(target.collection.filterTargetKey).columnName();
  const key = isView && sourceKey != null && sourceKey !== '' ? sourceKey : targetKey;
  const view = isView ? collection.options.tableName || collection.name : undefined;
  if (mode != null && ![1, 2, 3, 4].includes(mode)) {
    throw new PostgresValidationError('Select a PostgreSQL event');
  }
  if (table === DELETE_EVENTS || (isView && (!isName(view) || !isName(targetKey) || table === view))) {
    throw new PostgresValidationError('Invalid PostgreSQL source table');
  }
  if (!isName(schema) || !isName(table) || !isName(key) || (!isView && (sourceTable != null || sourceKey != null))) {
    throw new PostgresValidationError('Invalid PostgreSQL source table');
  }

  try {
    const created = await db.sequelize.transaction(async (transaction) => {
      // One shared function per schema. Serialize concurrent setup requests, including requests on different replicas.
      await db.sequelize.query("SET LOCAL lock_timeout = '2s'; SET LOCAL search_path = pg_catalog", { transaction });
      await db.sequelize.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', {
        bind: [POSTGRES_NOTIFY_MARKER, schema],
        transaction,
      });
      const [objects] = await db.sequelize.query<NotificationObjects>(inspectObjects, {
        bind: [schema, table, key, POSTGRES_NOTIFY_MARKER],
        type: QueryTypes.SELECT,
        transaction,
      });
      if (!objects) {
        throw new PostgresValidationError('The source table or key column was not found in the PostgreSQL schema');
      }
      if (mode === 4) {
        const columns = collection
          .getFields()
          .filter((field) => !field.options.hidden && collection.model.rawAttributes[field.name])
          .map((field) => field.columnName());
        await db.sequelize.query(postgresDeleteSql(schema, table, key, columns, view, targetKey), { transaction });
        const [result] = await db.sequelize.query<{ created: boolean }>(
          "SELECT current_setting('nocobase.delete_setup_created')::boolean AS created",
          { transaction, type: QueryTypes.SELECT },
        );
        return result.created;
      }
      if ((objects.has_function && !objects.owned_function) || (objects.has_trigger && !objects.matching_trigger)) {
        throw new PostgresValidationError(
          'A different PostgreSQL function or trigger already exists. Review the setup SQL with your database administrator.',
          {},
          409,
        );
      }
      if (objects.has_trigger) return false;
      // CREATE only. If another owner concurrently creates the same name, roll back instead of overwriting it.
      const sql = postgresNotifySql(schema, table, key, objects.has_function ? 'triggerOnly' : 'create');
      await db.sequelize.query(sql, { transaction });
      return true;
    });
    ctx.body = { schema, table, key, created };
  } catch (error) {
    if (error instanceof PostgresValidationError) throw error;
    const code = (error as { original?: { code?: string } }).original?.code;
    if (mode === 4 && code === 'NB401') {
      throw new PostgresValidationError(
        'DELETE setup requires full SELECT access. For row-level security, use a view with the intended visibility.',
      );
    }
    if (mode === 4 && code === '42710') {
      throw new PostgresValidationError(
        'A different PostgreSQL delete event table, function or trigger already exists.',
        {},
        409,
      );
    }
    throw new PostgresValidationError(
      'Could not set up PostgreSQL notifications. Check database permissions and try again.',
    );
  }
  await next();
}
