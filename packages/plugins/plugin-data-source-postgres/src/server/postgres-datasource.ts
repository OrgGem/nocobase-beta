/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { Database, DatabaseOptions } from '@nocobase/database';
import {
  CollectionOptions,
  DatabaseIntrospector,
  LoadedCollections,
  LoadTablesOptions,
  SequelizeDataSource,
} from '@nocobase/data-source-manager';
import { QueryTypes } from 'sequelize';
import { DELETE_EVENTS } from '../delete-sql';
import { NAMESPACE } from '../constants';
import { isPostgresPhysicalArrayRawType, PostgresCollectionManager } from './postgres-collection-manager';
import { PostgresValidationError } from './utils/validation-error';
import { PostgresListener } from './workflow/listener';

interface PostgresOptions {
  name?: string;
  host?: string;
  port?: string | number;
  database?: string;
  username?: string;
  password?: string;
  schema?: string;
  ssl?: boolean;
  sslCa?: string;
  autoDiscover?: boolean;
  addAllCollections?: boolean;
  selectedCollections?: string[];
  databaseInstance?: Database;
  collectionManager?: { database?: Database };
  logger?: DatabaseOptions['logger'];
  pool?: DatabaseOptions['pool'];
}

interface HostLoadQueue {
  active: number;
  waiters: Array<() => void>;
}

const hostLoadQueues = new Map<string, HostLoadQueue>();

function parsePositiveInt(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

function parseNonNegativeInt(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

async function withHostLoadSlot<T>(hostKey: string, task: () => Promise<T>): Promise<T> {
  const maxConcurrency = parsePositiveInt(process.env.POSTGRES_DS_LOAD_CONCURRENCY, 1, 16);
  const existing = hostLoadQueues.get(hostKey);
  const state: HostLoadQueue = existing || { active: 0, waiters: [] };
  if (!existing) {
    hostLoadQueues.set(hostKey, state);
  }
  if (state.active >= maxConcurrency) {
    await new Promise<void>((resolve) => {
      state.waiters.push(resolve);
    });
  }
  state.active += 1;
  try {
    return await task();
  } finally {
    state.active -= 1;
    const next = state.waiters.shift();
    if (next) {
      next();
    } else if (state.active === 0) {
      hostLoadQueues.delete(hostKey);
    }
  }
}

export function isTooManyConnectionsError(error: unknown): boolean {
  const queue: unknown[] = [error];
  const visited = new Set<unknown>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    const rec = current as Record<string, unknown>;
    if (rec.code === '53300') return true;
    if (typeof rec.message === 'string' && /too many clients|remaining connection slots/i.test(rec.message)) {
      return true;
    }
    for (const key of ['parent', 'original', 'cause']) {
      if (rec[key]) queue.push(rec[key]);
    }
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function databaseOptions(options: PostgresOptions) {
  const parsedPort = Number(options.port || 5432);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new PostgresValidationError('Invalid PostgreSQL port');
  }
  const defaultPoolMax = parsePositiveInt(process.env.POSTGRES_DS_POOL_MAX, 5, 100);
  const defaultPoolIdle = parsePositiveInt(process.env.POSTGRES_DS_POOL_IDLE_MS, 10_000, 300_000);
  return {
    dialect: 'postgres',
    host: options.host,
    port: parsedPort,
    database: options.database,
    username: options.username,
    password: options.password,
    schema: options.schema || 'public',
    logger: options.logger,
    logging: false,
    dialectOptions: {
      connectionTimeoutMillis: 10000,
      ssl: options.ssl ? { rejectUnauthorized: true, ...(options.sslCa ? { ca: options.sslCa } : {}) } : false,
    },
    pool: { max: defaultPoolMax, min: 0, idle: defaultPoolIdle, evict: 5000, acquire: 15000, ...(options.pool || {}) },
  } satisfies DatabaseOptions;
}

function selectedTables(names: unknown): string[] {
  return Array.isArray(names)
    ? [...new Set(names.filter((name): name is string => typeof name === 'string' && name.length > 0))]
    : [];
}

export class PostgresDataSource extends SequelizeDataSource {
  declare collectionManager: PostgresCollectionManager;
  private notifications?: PostgresListener;
  private isLoaded = false;
  private isClosed = false;
  private reusedDatabase: boolean;

  constructor(options: PostgresOptions) {
    super(options);
    this.reusedDatabase =
      options.databaseInstance instanceof Database || options.collectionManager?.database instanceof Database;
  }

  createCollectionManager(options: PostgresOptions = {}): PostgresCollectionManager {
    const existing = options.databaseInstance || options.collectionManager?.database;
    const database = existing instanceof Database ? existing : new Database(databaseOptions(options));
    return new PostgresCollectionManager({
      ...options.collectionManager,
      database,
      collectionsFilter: (collection) =>
        collection.options.introspected || collection.options.dataCategory !== 'system',
    });
  }

  createDatabaseIntrospector(db: Database): DatabaseIntrospector {
    const introspector = super.createDatabaseIntrospector(db);
    const baseGetColumns = introspector.getTableColumnsInfo.bind(introspector);
    // The manager calls getTables directly for a temporary source when saving settings.
    introspector.getTables = async () => {
      try {
        return await this.collectionManager.discoverTables();
      } finally {
        if (!this.isLoaded && !this.reusedDatabase) await this.close();
      }
    };
    introspector.getTableColumnsInfo = async (tableInfo: { tableName: string; schema?: string }) => {
      const schema = tableInfo.schema || db.options.schema || 'public';
      try {
        return await baseGetColumns(tableInfo);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith('No description found for ')) {
          throw error;
        }
        const columns = await this.collectionManager.describeMaterializedView(schema, tableInfo.tableName);
        if (columns) return columns;
        if (await this.collectionManager.hasZeroUserColumns(schema, tableInfo.tableName)) return {};
        throw error;
      }
    };
    introspector.getTableConstraints = async (tableInfo: { tableName: string; schema?: string }) => {
      const schema = tableInfo.schema || db.options.schema || 'public';
      return this.collectionManager.getSingleColumnUniqueIndexes(schema, tableInfo.tableName);
    };
    return introspector;
  }

  static async testConnection(options: PostgresOptions = {}): Promise<boolean> {
    const database = new Database(databaseOptions(options));
    try {
      await database.sequelize.authenticate();
      return true;
    } finally {
      await database.close();
    }
  }

  private getHostLoadKey(): string {
    const settings = this.options as PostgresOptions;
    const dbOpts = this.collectionManager?.db?.options as { host?: string; port?: string | number } | undefined;
    const host = String(settings.host || dbOpts?.host || 'localhost')
      .trim()
      .toLowerCase();
    const port = Number(settings.port || dbOpts?.port || 5432);
    return `${host}:${Number.isFinite(port) ? port : 5432}`;
  }

  private async authenticateWithRetry(): Promise<void> {
    const maxRetries = parseNonNegativeInt(process.env.POSTGRES_DS_CONNECT_RETRIES, 3, 10);
    const baseDelayMs = parsePositiveInt(process.env.POSTGRES_DS_CONNECT_RETRY_DELAY_MS, 300, 10_000);
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        await this.collectionManager.db.sequelize.authenticate();
        return;
      } catch (error) {
        if (attempt >= maxRetries || !isTooManyConnectionsError(error)) {
          throw error;
        }
        const delayMs = baseDelayMs * 2 ** attempt;
        this.logger?.warn?.(
          `PostgreSQL server reported too many connections (53300) for "${this.name}"; retrying (${
            attempt + 1
          }/${maxRetries}) in ${delayMs}ms`,
        );
        await sleep(delayMs);
      }
    }
  }

  async load(options: { localData?: LoadedCollections } = {}): Promise<void> {
    // Serialize startup/reload introspection per target PostgreSQL host:port so concurrent `Promise.all` loads from data-source-manager do not burst connections against a shared Postgres server.
    return withHostLoadSlot(this.getHostLoadKey(), async () => {
      const localData = options.localData || {};
      this.isLoaded = true;
      try {
        await this.authenticateWithRetry();
        const settings = this.options as PostgresOptions;
        const loadAll = settings.addAllCollections ?? settings.autoDiscover !== false;
        const available = await this.introspector.getTables();
        const sqlCollections = Object.values(localData)
          .filter((collection) => typeof collection.sql === 'string' && collection.sql.trim())
          .map((collection) => ({
            ...collection,
            tableName: typeof collection.tableName === 'string' ? collection.tableName : collection.name,
            fields: collection.fields || [],
            introspected: true,
          }));
        const sqlNames = new Set(sqlCollections.map((collection) => collection.name));
        const requested = loadAll
          ? available
          : Array.isArray(settings.selectedCollections)
            ? selectedTables(settings.selectedCollections)
            : Object.values(localData).map((collection) =>
                typeof collection.tableName === 'string' ? collection.tableName : collection.name,
              );
        const existing = new Set(available);
        const names = requested.filter((name) => {
          if (sqlNames.has(name)) return false;
          if (existing.has(name)) return true;
          this.logger?.warn?.(`PostgreSQL table "${name}" is unavailable`);
          return false;
        });
        const collections = await this.prepareTables(names, localData);
        collections.push(...sqlCollections);
        this.collectionManager.replaceCollections(collections);

        const expected = new Set(collections.map((collection) => collection.name));
        for (const collection of this.collectionManager.getCollections()) {
          if (!expected.has(collection.name)) {
            this.collectionManager.removeCollection(collection.name);
          }
        }
      } catch (error) {
        this.isLoaded = false;
        if (!this.reusedDatabase) await this.close();
        throw error;
      }
    });
  }

  async readTables(): Promise<Array<{ name: string }>> {
    const tables = await this.introspector.getTables();
    return tables.map((name) => ({ name }));
  }

  async loadTables(ctx: Context, tables: string[] = [], options: LoadTablesOptions = {}): Promise<void> {
    const names = selectedTables(tables);
    const { actionName, resourceName, params } = ctx?.action || {};
    const values =
      params?.values && typeof params.values === 'object' && !Array.isArray(params.values)
        ? (params.values as Record<string, unknown>)
        : undefined;
    const isSettingsAction = resourceName === 'dataSources' && ['create', 'update'].includes(actionName);
    const isLoadTablesAction = resourceName === 'dataSources' && actionName === 'loadTables';
    const preserveSelection = Boolean(values?.__postgresPreserveSelection);
    if (values && '__postgresPreserveSelection' in values) {
      delete values.__postgresPreserveSelection;
    }
    if (isSettingsAction && values && Array.isArray(values.collections) && !preserveSelection) {
      const currentOptions =
        values.options && typeof values.options === 'object' && !Array.isArray(values.options)
          ? (values.options as Record<string, unknown>)
          : {};
      values.options = {
        ...currentOptions,
        addAllCollections: false,
        selectedCollections: names,
      };
    }
    try {
      let localData = options.localData;
      if (!localData && isLoadTablesAction && ctx?.db) {
        const record = (await ctx.db.getRepository('dataSources').findOne({
          filterByTk: this.name,
        })) as { loadLocalData?: () => Promise<LoadedCollections> } | null;
        if (record && typeof record.loadLocalData === 'function') {
          localData = await record.loadLocalData();
        }
      }
      const collections = await this.prepareTables(names, localData || {});
      this.collectionManager.replaceCollections(collections);
      if (isLoadTablesAction && ctx?.db) {
        const updatedSelection = await this.addSelectedTables(ctx, names, names);
        if (!updatedSelection && names.length) {
          const plugin = ctx.app?.pm?.get(NAMESPACE) || ctx.app?.pm?.get('data-source-postgres');
          if (plugin) {
            await plugin.sendSyncMessage({
              type: 'tablesLoaded',
              dataSourceKey: this.name,
              tableNames: names,
            });
          }
        }
      }
    } finally {
      if (!this.isLoaded && !this.reusedDatabase) await this.close();
    }
  }

  async prepareTables(tables: string[], localData: LoadedCollections = {}): Promise<CollectionOptions[]> {
    const tableNames = selectedTables(tables);
    if (
      tableNames.includes(DELETE_EVENTS) &&
      !(await this.collectionManager.discoverTables()).includes(DELETE_EVENTS)
    ) {
      tableNames.splice(tableNames.indexOf(DELETE_EVENTS), 1);
    }
    if (!tableNames.length) return [];
    const schema = this.collectionManager.db.options.schema || 'public';

    const identityRows = await this.collectionManager.db.sequelize.query<{ tableName: string; name: string }>(
      `SELECT table_name AS "tableName", column_name AS name FROM information_schema.columns
       WHERE table_schema = :schema AND table_name IN (:tableNames) AND is_identity = 'YES'`,
      { replacements: { schema, tableNames }, type: QueryTypes.SELECT },
    );
    const identityByTable = new Map<string, Set<string>>();
    for (const row of identityRows) {
      let cols = identityByTable.get(row.tableName);
      if (!cols) {
        cols = new Set<string>();
        identityByTable.set(row.tableName, cols);
      }
      cols.add(row.name);
    }

    const kindsByTable = await this.collectionManager.getTableKinds(tableNames);
    const collections = new Array<CollectionOptions>(tableNames.length);
    let nextIndex = 0;

    const runWorker = async () => {
      while (nextIndex < tableNames.length) {
        const index = nextIndex;
        nextIndex += 1;
        const tableName = tableNames[index];
        const kind = kindsByTable.get(tableName);
        const isView = kind === 'v' || kind === 'm';
        const saved = localData[tableName] || Object.values(localData).find((item) => item.tableName === tableName);
        const inferred = await this.introspector.getCollection({
          tableInfo: { tableName, schema },
          localOptions: { ...(isView ? { view: true } : {}), ...(saved || {}) },
        });
        inferred.name = saved?.name || inferred.name;
        inferred.tableName = tableName;
        inferred.schema = schema;
        const [merged] = this.mergeWithLoadedCollections(
          [inferred],
          saved ? { ...localData, [inferred.name]: saved } : localData,
        );
        const inferredByColumn = new Map<string, Record<string, unknown>>();
        const inferredByName = new Map<string, Record<string, unknown>>();
        for (const field of inferred.fields || []) {
          const record = field as unknown as Record<string, unknown>;
          const colKey = String(record.columnName || record.field || record.name || '');
          if (colKey && !inferredByColumn.has(colKey)) {
            inferredByColumn.set(colKey, record);
          }
          if (typeof record.name === 'string' && !inferredByName.has(record.name)) {
            inferredByName.set(record.name, record);
          }
        }
        for (const field of merged.fields || []) {
          const fieldRecord = field as unknown as Record<string, unknown>;
          const colKey = String(fieldRecord.columnName || fieldRecord.field || fieldRecord.name || '');
          const inferredField =
            (colKey ? inferredByColumn.get(colKey) : undefined) || inferredByName.get(String(field.name || ''));
          if (inferredField) {
            if (inferredField.rawType !== undefined) {
              fieldRecord.rawType = inferredField.rawType;
            }
            if (field.type === 'array' || field.type === 'set') {
              if (inferredField.dataType === 'array' || isPostgresPhysicalArrayRawType(inferredField.rawType)) {
                fieldRecord.dataType = 'array';
                if (
                  (typeof fieldRecord.elementType !== 'string' || !fieldRecord.elementType.trim()) &&
                  typeof inferredField.elementType === 'string'
                ) {
                  fieldRecord.elementType = inferredField.elementType;
                }
              } else {
                // Keep JSONB storage for legacy array fields backed by JSON/JSONB columns in PostgreSQL.
                fieldRecord.dataType = 'json';
              }
            }
          }
        }
        const identityNames = identityByTable.get(tableName);
        if (identityNames?.size) {
          for (const field of merged.fields || []) {
            if (identityNames.has(field.field || field.name)) field.autoIncrement = true;
          }
        }
        const primaryKeys = (merged.fields || []).filter((field) => field.primaryKey).map((field) => field.name);
        if (!saved?.filterTargetKey && primaryKeys.length) {
          merged.filterTargetKey = primaryKeys.length === 1 ? primaryKeys[0] : primaryKeys;
        }
        merged.introspected = true;
        merged.from = merged.from || 'dbsync';
        if (isView) {
          merged.view = true;
          merged.viewName = tableName;
          merged.template = 'view';
          merged.writableView = false;
        }
        collections[index] = merged;
      }
    };

    const defaultTableConcurrency = parsePositiveInt(process.env.POSTGRES_DS_INTROSPECT_CONCURRENCY, 2, 10);
    const concurrency = Math.min(defaultTableConcurrency, tableNames.length);
    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
    return collections;
  }

  async addSelectedTables(ctx: Context, names: string[], refreshTables?: string[]): Promise<boolean> {
    return this.updateSelectedTables(ctx, names, [], refreshTables);
  }

  async removeSelectedTables(ctx: Context, names: string[]): Promise<boolean> {
    return this.updateSelectedTables(ctx, [], names);
  }

  private async updateSelectedTables(
    ctx: Context,
    additions: string[],
    removals: string[],
    refreshTables?: string[],
  ): Promise<boolean> {
    if (!additions.length && !removals.length) return false;
    const repository = ctx.db.getRepository('dataSources');
    let updated: string[] | undefined;
    await ctx.db.sequelize.transaction(async (transaction) => {
      const source = await repository.findOne({ filterByTk: this.name, transaction, lock: transaction.LOCK.UPDATE });
      if (!source) throw new PostgresValidationError('Data source {{name}} does not exist', { name: this.name });
      const current = source.get('options') as PostgresOptions;
      if (current.addAllCollections ?? current.autoDiscover !== false) return;
      const existing =
        current.selectedCollections ||
        this.collectionManager.getCollections().map((collection) => {
          const table = collection.model.getTableName();
          return typeof table === 'string' ? table : table.tableName;
        });
      const removed = new Set(removals);
      const selected = selectedTables([...existing, ...additions]).filter((name) => !removed.has(name));
      if (
        Array.isArray(current.selectedCollections) &&
        selected.length === current.selectedCollections.length &&
        selected.every((name, index) => name === current.selectedCollections[index])
      )
        return;
      source.set('options', { ...current, addAllCollections: false, selectedCollections: selected });
      await source.save({ transaction, hooks: false });
      updated = selected;
    });
    if (!updated) return false;
    if (ctx.app.dataSourceManager.get(this.name) === this) {
      this.options = { ...this.options, addAllCollections: false, selectedCollections: updated };
    }
    const plugin = ctx.app.pm.get(NAMESPACE) || ctx.app.pm.get('data-source-postgres');
    if (plugin) {
      await plugin.sendSyncMessage({
        type: 'selectionChanged',
        dataSourceKey: this.name,
        ...(refreshTables?.length ? { refreshTables } : {}),
      });
    }
    return true;
  }

  listenForChanges(onPayload: (payload: string) => Promise<void>) {
    if (this.notifications || this.isClosed) return;
    const { host, port, database, username, password, dialectOptions } = databaseOptions(this.options);
    this.notifications = new PostgresListener(
      { host, port: Number(port), database, user: username, password, ssl: dialectOptions.ssl },
      onPayload,
      (error) => this.logger?.warn('PostgreSQL notification listener error', { dataSourceKey: this.name, error }),
    );
    this.notifications.start();
  }

  async stopListening() {
    const listener = this.notifications;
    this.notifications = undefined;
    await listener?.stop();
  }

  // The data source manager can replace a source while retaining its Sequelize pool.
  async cleanCache() {
    await this.stopListening();
    await super.cleanCache();
  }

  async close(): Promise<void> {
    if (this.isClosed) return;
    this.isClosed = true;
    await this.stopListening();
    await this.collectionManager.db.close();
  }
}
