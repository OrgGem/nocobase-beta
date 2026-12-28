/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type WorkflowPlugin from '@nocobase/plugin-workflow';
import type { DataSourceManager } from '@nocobase/data-source-manager';
import type { Collection, Filter } from '@nocobase/database';
import { isValidFilter } from '@nocobase/utils';
import type { Trigger, WorkflowModel, EventOptions } from '@nocobase/plugin-workflow';
import { QueryTypes } from 'sequelize';
import { DELETE_EVENTS, DELETE_MARKER } from '../../delete-sql';
import { identifier } from '../../notify-sql';
import { DEFAULT_SCHEMA, POSTGRES_TRIGGER } from '../../constants';
import { PostgresDataSource } from '../postgres-datasource';

type Change = {
  schema: string;
  table: string;
  operation: 'INSERT' | 'UPDATE' | 'DELETE';
  id?: string | number;
  target?: string;
  eventId?: string;
  changed?: string[];
};

export function isName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0') && Buffer.byteLength(value) <= 63;
}

// NOTIFY channels are database-wide. Never take a collection, workflow ID, filter or record from the sender.
export function parseChange(payload: string): Change | undefined {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return;
  }
  if (!value || typeof value !== 'object') return;
  const { schema, table, operation, id, eventId, changed, target } = value as Partial<Change>;
  if (!isName(schema) || !isName(table)) return;
  if (operation === 'DELETE') {
    if (!isName(target) || typeof eventId !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(eventId))
      return;
    return { schema, table, operation, eventId, target };
  }
  if (operation !== 'INSERT' && operation !== 'UPDATE') return;
  if (!isRecordKey(id)) return;
  if (changed !== undefined && (!Array.isArray(changed) || !changed.every(isName))) return;
  if (eventId !== undefined && (typeof eventId !== 'string' || !/^[\w-]{1,100}$/.test(eventId))) return;
  return { schema, table, operation, id, eventId, changed };
}

export function postgresTarget(manager: DataSourceManager, name: unknown) {
  if (typeof name !== 'string') return;
  const [key, collectionName, extra] = name.split(':');
  if (!key || key === 'main' || !collectionName || extra !== undefined) return;
  const source = manager.get(key);
  if (!(source instanceof PostgresDataSource)) return;
  const collection = source.collectionManager.getCollection(collectionName);
  if (
    !collection ||
    (collection.options.tableName || collection.name) === DELETE_EVENTS ||
    collection.options.hidden ||
    collection.options.sql ||
    collection.options.template === 'sql' ||
    typeof collection.filterTargetKey !== 'string'
  )
    return;
  if (!collection.getField(collection.filterTargetKey)) return;
  return { source, collection };
}

function isRecordKey(id: unknown): id is string | number {
  return typeof id === 'string' ? !!id && !id.includes('\0') : Number.isSafeInteger(id);
}

function matchesChangedFields(collection: Collection, change: Change, fields?: string[], sourceKey?: string) {
  if (change.operation === 'INSERT' || !fields?.length) return true;
  // Older triggers send only the record key. Do not treat missing change metadata as a match.
  if (!change.changed?.length) return false;
  return fields.some((name) => {
    const field = collection.getField(name);
    if (!field || ['linkTo', 'hasOne', 'hasMany', 'belongsToMany'].includes(field.options.type)) return false;
    const key = field.options.type === 'belongsTo' ? field.options.foreignKey : name;
    const column =
      key === collection.filterTargetKey && sourceKey ? sourceKey : collection.getField(key)?.columnName() || key;
    return change.changed.includes(column);
  });
}

async function loadRecord(
  collection: Collection,
  id: string | number,
  config: { condition?: Filter; appends?: string[] },
) {
  const { condition, appends = [] } = config;
  const paths = new Set(appends.flatMap((path) => [path.split('.')[0], path]));
  return collection.repository.findOne({
    filterByTk: String(id),
    ...(isValidFilter(condition) ? { filter: condition } : {}),
    appends: Array.from(paths),
  });
}

// A deleted key may already identify a different row. Only read a confirmed snapshot for the configured target.
// Rehydrate using the PostgreSQL composite type so bigint and decimal values never pass through JSON.parse as numbers.
async function loadDeletedRecord(collection: Collection, change: Change, sourceKey?: string) {
  const { schema, table, eventId } = change;
  const target = collection.options.tableName || collection.name;
  if (target !== change.target) return;
  const key = collection.getField(String(collection.filterTargetKey)).columnName();
  const store = identifier(schema) + '.' + DELETE_EVENTS;
  const [row] = await collection.model.sequelize.query<Record<string, unknown>>(
    `SELECT snapshot.* FROM ${store} e
       CROSS JOIN LATERAL pg_catalog.jsonb_populate_record(NULL::${identifier(schema)}.${identifier(
         target,
       )}, e.body) snapshot
     WHERE e.event_id = $1::uuid AND e.source_name = $2 AND e.source_key = $3
       AND e.target_name = $4 AND e.target_key = $5 AND e.confirmed
       AND e.created_at >= statement_timestamp() - interval '1 hour'
       AND pg_catalog.obj_description(e.tableoid, 'pg_class') = $6`,
    { bind: [eventId, table, sourceKey || key, target, key, DELETE_MARKER], type: QueryTypes.SELECT },
  );
  if (!row) return;
  const attributes = Object.entries(collection.model.rawAttributes)
    .filter(
      ([name, attribute]) => !collection.getField(name)?.options.hidden && Object.hasOwn(row, attribute.field || name),
    )
    .map(([name, attribute]) => [name, row[attribute.field || name]]);
  return collection.model.build(Object.fromEntries(attributes), { isNewRecord: false, raw: true });
}

export class PostgresNotifyTrigger implements Trigger {
  readonly sync = false;
  private readonly subscriptions = new WeakMap<PostgresDataSource, Set<number>>();

  constructor(
    public readonly workflow: WorkflowPlugin,
    private readonly t: (key: string) => string,
  ) {
    // External sources can arrive after enabled workflows, or be replaced when their settings change.
    workflow.app.dataSourceManager.afterAddDataSource((source) => {
      if (!(source instanceof PostgresDataSource)) return;
      for (const model of workflow.enabledCache.values()) {
        if (model.type === POSTGRES_TRIGGER && this.target(model.config?.collection)?.source === source) {
          this.on(model);
        }
      }
    });
  }

  private target(name: unknown) {
    return postgresTarget(this.workflow.app.dataSourceManager, name);
  }

  validateConfig(config: Record<string, unknown>): Record<string, string> | null {
    const target = this.target(config?.collection);
    if (!target) {
      return { collection: this.t('Select an external PostgreSQL table or view with a single record key') };
    }
    if (config.mode !== 1 && config.mode !== 2 && config.mode !== 3 && config.mode !== 4) {
      return { mode: this.t('Select a PostgreSQL event') };
    }
    const isView = target.collection.options.view || target.collection.options.template === 'view';
    if (isView && !config.sourceTable) {
      return { sourceTable: this.t('Specify the source table for this view') };
    }
    if (config.sourceTable != null && config.sourceTable !== '' && (!isView || !isName(config.sourceTable))) {
      return { sourceTable: this.t('Invalid PostgreSQL source table') };
    }
    if (config.sourceKey != null && config.sourceKey !== '' && (!isView || !isName(config.sourceKey))) {
      return { sourceKey: this.t('Invalid PostgreSQL source key') };
    }
    // The native validator checks changed, condition and appends, including the selected event mode.
    return this.workflow.triggers.get('collection')?.validateConfig(config) ?? null;
  }

  on(model: WorkflowModel) {
    if (this.validateConfig(model.config)) return;
    const { source } = this.target(model.config.collection);
    let ids = this.subscriptions.get(source);
    if (!ids) {
      ids = new Set();
      this.subscriptions.set(source, ids);
      source.listenForChanges((payload) => this.receive(source, payload));
    }
    ids.add(model.id);
  }

  off(model: WorkflowModel) {
    // The collection itself may already have been removed.
    const key = model.config?.collection;
    if (typeof key !== 'string') return;
    const source = this.workflow.app.dataSourceManager.get(key.split(':')[0]);
    if (!(source instanceof PostgresDataSource)) return;
    const ids = this.subscriptions.get(source);
    if (ids?.delete(model.id) && !ids.size) {
      this.subscriptions.delete(source);
      source.stopListening();
    }
  }

  validateEvent(model: WorkflowModel, context?: unknown, options: EventOptions = {}) {
    const active = model.enabled && this.workflow.enabledCache.get(model.id) === model;
    return (options.manually === true || active) && !this.validateConfig(model.config);
  }

  validateContext(values: { data?: unknown }) {
    return values?.data == null ? { data: this.t('Select a record or enter its key') } : null;
  }

  // The standard workflow tester can submit either a record or its key, including for a disabled draft.
  async execute(model: WorkflowModel, values: { data?: unknown; operation?: string }, options: EventOptions = {}) {
    const config = model.config;
    const errors = this.validateConfig(config);
    if (errors) throw new Error(Object.values(errors)[0]);
    const { collection, source } = this.target(config.collection);
    const input = values?.data;
    const id =
      input && typeof input === 'object'
        ? (input as Record<string, unknown>)[String(collection.filterTargetKey)]
        : input;
    if (!isRecordKey(id)) throw new Error(this.t('Select a record or enter its key'));
    const record = await loadRecord(collection, id, config.mode === 4 ? {} : config);
    if (!record || this.target(config.collection)?.collection !== collection) return null;
    const operation =
      config.mode === 4
        ? 'DELETE'
        : config.mode === 2 || (config.mode === 3 && values.operation === 'UPDATE')
          ? 'UPDATE'
          : 'INSERT';
    return this.workflow.trigger(
      model,
      {
        data: record.toJSON(),
        operation,
        table: config.sourceTable || collection.options.tableName || collection.name,
        schema: source.collectionManager.db.options.schema || DEFAULT_SCHEMA,
      },
      { ...options, transaction: this.workflow.useDataSourceTransaction(source.name, options.transaction) },
    );
  }

  private async receive(source: PostgresDataSource, payload: string) {
    const change = parseChange(payload);
    if (!change || change.schema !== (source.collectionManager.db.options.schema || DEFAULT_SCHEMA)) return;
    const ids = this.subscriptions.get(source);
    if (!ids) return;
    const { operation, table, schema, id, eventId } = change;
    const mode = operation === 'DELETE' ? 4 : operation === 'INSERT' ? 1 : 2;
    for (const workflowId of Array.from(ids)) {
      const model = this.workflow.enabledCache.get(workflowId);
      if (!model?.enabled || model.type !== POSTGRES_TRIGGER || !(model.config?.mode & mode)) continue;
      const target = this.target(model.config.collection);
      if (target?.source !== source) continue;
      const { collection } = target;
      const config = model.config;
      if (table !== (config.sourceTable || collection.options.tableName || collection.name)) continue;
      try {
        if (!matchesChangedFields(collection, change, config.changed, config.sourceKey)) continue;
        const record =
          operation === 'DELETE'
            ? await loadDeletedRecord(collection, change, config.sourceKey)
            : await loadRecord(collection, id, config);
        if (!record || !ids.has(workflowId) || model.config !== config || !this.validateEvent(model)) continue;
        if (this.target(config.collection)?.collection !== collection) continue;
        await this.workflow.trigger(
          model,
          { data: record.toJSON(), operation, table, schema },
          eventId ? { eventKey: `postgres:${workflowId}:${eventId}` } : {},
        );
      } catch (error) {
        this.workflow.getLogger(workflowId).error('Failed to process PostgreSQL change', { error });
      }
    }
  }
}
