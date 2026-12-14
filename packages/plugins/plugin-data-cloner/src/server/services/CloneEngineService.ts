// SPDX-License-Identifier: Apache-2.0

import type { Transaction } from 'sequelize';
import type { Database, Model } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { resolveSequelizeDatabase, SchemaValidatorService } from './SchemaValidatorService';

export interface CloneTaskRecord {
  id: number;
  source_datasource_key: string;
  target_datasource_key: string;
  status?: string;
  chunk_size?: number;
  total_tables?: number;
  completed_tables?: number;
  workflow_id?: number | null;
  execution_id?: number | null;
  active_run_id?: number | null;
}

export interface CloneTaskTableRecord {
  id: number;
  task_id?: number;
  table_name: string;
  sort_column: string;
  last_sync_value?: string | number | null;
  status?: string;
  total_records?: number;
  cloned_records?: number;
  error_message?: string | null;
}

export interface CloneExecutionSummary {
  finalStatus: 'completed' | 'paused' | 'error';
  completedTables: number;
  totalTables: number;
}

type LockHandle = {
  runExclusive: <T>(fn: () => Promise<T>, ttl: number) => Promise<T>;
};

type AppWithLockManager = Application & {
  lockManager?: {
    tryAcquire?: (key: string, timeout?: number) => Promise<LockHandle>;
  };
};

const TASK_LOCK_TTL_MS = 6 * 60 * 60 * 1000;

function serializeCheckpoint(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

function isLockContentionError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object' && typeof (error as { constructor?: unknown }).constructor === 'function') {
    const ctorName = (error as { constructor?: { name?: string } }).constructor?.name;
    if (ctorName === 'LockAcquireError' || ctorName === 'LockAbortError') {
      return true;
    }
  }
  const msg = error instanceof Error ? error.message : String(error);
  return /lock (is locked|acquire timed out|acquire timeout)/i.test(msg);
}

export class CloneEngineService {
  private static activeTasks = new Set<number>();

  app: Application;
  concurrencyLimit = 1;

  constructor(app: Application) {
    this.app = app;
  }

  static isTaskActive(taskId: number): boolean {
    return CloneEngineService.activeTasks.has(Number(taskId));
  }

  getCache() {
    return this.app.cache;
  }

  /**
   * Update task status in both cache and DB
   */
  async updateTaskStatus(taskId: number, status: string, extraValues: Record<string, unknown> = {}) {
    await this.getCache().set(`CloneTask:${taskId}:status`, status);
    await this.app.db.getRepository('clone_tasks').update({
      filterByTk: taskId,
      values: { status, ...extraValues },
    });
  }

  /**
   * Check whether a pause/abort was requested via signal, cache, or persisted DB status (HA cross-node safe).
   */
  async isTaskPaused(taskId: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) {
      await this.getCache().set(`CloneTask:${taskId}:status`, 'paused');
      return true;
    }

    const cache = this.getCache();
    const cachedStatus = await cache.get(`CloneTask:${taskId}:status`);
    if (cachedStatus === 'paused') {
      return true;
    }

    const taskRepo = this.app.db.getRepository('clone_tasks');
    const persistedTask = await taskRepo.findById(taskId);
    if (persistedTask?.status === 'paused') {
      await cache.set(`CloneTask:${taskId}:status`, 'paused');
      return true;
    }
    return false;
  }

  /**
   * Ensure legacy or directly-created tasks have child rows in clone_task_tables before syncing.
   */
  private async ensureTaskTablesInitialized(task: CloneTaskRecord, taskId: number): Promise<void> {
    const taskTablesRepo = this.app.db.getRepository('clone_task_tables');
    if (typeof taskTablesRepo.create !== 'function') {
      return;
    }

    const existingAll = await taskTablesRepo.find({ filter: { task_id: taskId } });
    if (existingAll.length > 0) {
      return;
    }

    const validator = new SchemaValidatorService(this.app);
    const validation = await validator.validate(task.source_datasource_key, task.target_datasource_key);
    if (!validation.isValid) {
      throw new Error(`Schema validation failed: ${validation.errors.join('; ')}`);
    }

    const sourceDb = resolveSequelizeDatabase(this.app, task.source_datasource_key);
    for (const tableSpec of validation.tables) {
      const totalRecords = await validator.countTableRecords(sourceDb, tableSpec.tableName);
      await taskTablesRepo.create({
        values: {
          task_id: taskId,
          table_name: tableSpec.tableName,
          sort_column: tableSpec.sortColumn,
          status: 'pending',
          total_records: totalRecords,
          cloned_records: 0,
        },
      });
    }

    await this.app.db.getRepository('clone_tasks').update({
      filterByTk: taskId,
      values: { total_tables: validation.tables.length, completed_tables: 0 },
    });
  }

  /**
   * Run clone process standalone (used in unit tests or when @nocobase/plugin-workflow is unavailable).
   */
  async startTask(taskId: number, options: { chunkSize?: number; signal?: AbortSignal } = {}) {
    const numericTaskId = Number(taskId);
    if (CloneEngineService.activeTasks.has(numericTaskId)) {
      return;
    }

    const lockManager = (this.app as AppWithLockManager).lockManager;
    CloneEngineService.activeTasks.add(numericTaskId);
    try {
      if (lockManager?.tryAcquire) {
        const lock = await lockManager.tryAcquire(`data-cloner:task:${numericTaskId}`, 0);
        await lock.runExclusive(() => this.executeTask(numericTaskId, options), TASK_LOCK_TTL_MS);
      } else {
        await this.executeTask(numericTaskId, options);
      }
    } catch (error) {
      if (isLockContentionError(error)) {
        this.app.logger.info?.(`Task ${numericTaskId} is already running on another instance; skipping.`);
        return;
      }
      throw error;
    } finally {
      CloneEngineService.activeTasks.delete(numericTaskId);
    }
  }

  /**
   * Execute a clone task within a synchronized NocoBase Workflow job.
   */
  async runTaskSynchronized(
    taskId: number,
    options: { chunkSize?: number; signal?: AbortSignal; executionId?: number; workflowId?: number } = {},
  ): Promise<CloneExecutionSummary> {
    const numericTaskId = Number(taskId);
    CloneEngineService.activeTasks.add(numericTaskId);
    try {
      return await this.executeTask(numericTaskId, options);
    } finally {
      CloneEngineService.activeTasks.delete(numericTaskId);
    }
  }

  private async executeTask(
    taskId: number,
    options: { chunkSize?: number; signal?: AbortSignal; executionId?: number; workflowId?: number } = {},
  ): Promise<CloneExecutionSummary> {
    const taskRepo = this.app.db.getRepository('clone_tasks');
    const taskTablesRepo = this.app.db.getRepository('clone_task_tables');

    const task = (await taskRepo.findById(taskId)) as (Model & CloneTaskRecord) | null;
    if (!task) {
      throw new Error(`Task ${taskId} not found`);
    }

    const chunkSize = options.chunkSize || task.chunk_size || 1000;
    const runningMeta: Record<string, unknown> = {};
    if (options.executionId !== undefined) runningMeta.execution_id = options.executionId;
    if (options.workflowId !== undefined) runningMeta.workflow_id = options.workflowId;
    await this.updateTaskStatus(taskId, 'running', runningMeta);

    try {
      await this.ensureTaskTablesInitialized(task, taskId);

      const pendingTables: CloneTaskTableRecord[] = await taskTablesRepo.find({
        filter: {
          task_id: taskId,
          status: { $in: ['pending', 'running', 'paused', 'error'] },
        },
        sort: ['id'],
      });

      let hasErrors = false;
      let completedDelta = 0;

      const runWorker = async (iterator: IterableIterator<CloneTaskTableRecord>) => {
        for (const table of iterator) {
          if (await this.isTaskPaused(taskId, options.signal)) break;

          try {
            await this.syncTable(task, table, taskId, chunkSize, options.signal);

            if (!(await this.isTaskPaused(taskId, options.signal))) {
              await taskTablesRepo.update({
                filterByTk: table.id,
                values: { status: 'completed', error_message: null },
              });
              completedDelta += 1;
              if (typeof taskTablesRepo.count === 'function') {
                const completedTotal = await taskTablesRepo.count({
                  filter: { task_id: taskId, status: 'completed' },
                });
                await taskRepo.update({
                  filterByTk: taskId,
                  values: { completed_tables: completedTotal },
                });
              }
            }
          } catch (error) {
            hasErrors = true;
            this.app.logger.error(`Sync table ${table.table_name} failed:`, error);
            await taskTablesRepo.update({
              filterByTk: table.id,
              values: { status: 'error', error_message: error instanceof Error ? error.message : String(error) },
            });
          }
        }
      };

      const workerCount = Math.max(1, Math.min(this.concurrencyLimit, pendingTables.length || 1));
      const iterator = pendingTables[Symbol.iterator]();
      const workers = new Array(workerCount).fill(iterator).map(runWorker);

      const results = await Promise.allSettled(workers);
      hasErrors ||= results.some((result) => result.status === 'rejected');

      const paused = await this.isTaskPaused(taskId, options.signal);
      let completedTables = Number(task.completed_tables || 0) + completedDelta;
      if (typeof taskTablesRepo.count === 'function') {
        completedTables = await taskTablesRepo.count({
          filter: { task_id: taskId, status: 'completed' },
        });
      }

      if (paused) {
        await taskTablesRepo.update({
          filter: { task_id: taskId, status: 'running' },
          values: { status: 'paused' },
        });
        await this.updateTaskStatus(taskId, 'paused', {
          completed_tables: completedTables,
          active_run_id: null,
        });
        return {
          finalStatus: 'paused',
          completedTables,
          totalTables: Number(task.total_tables || pendingTables.length),
        };
      }

      const finalStatus: 'completed' | 'error' = hasErrors ? 'error' : 'completed';
      await this.updateTaskStatus(taskId, finalStatus, {
        completed_tables: completedTables,
        active_run_id: null,
      });
      return {
        finalStatus,
        completedTables,
        totalTables: Number(task.total_tables || pendingTables.length),
      };
    } catch (error) {
      this.app.logger.error(`Task ${taskId} failed with unhandled error:`, error);
      await this.updateTaskStatus(taskId, 'error', { active_run_id: null });
      throw error;
    }
  }

  async pauseTask(taskId: number) {
    await this.updateTaskStatus(Number(taskId), 'paused', { active_run_id: null });
  }

  private limitedSelect(dialect: string, limit: number, query: string): string {
    return dialect === 'mssql' ? `SELECT TOP ${limit} ${query}` : `SELECT ${query} LIMIT ${limit}`;
  }

  private checkpointError(table: string) {
    return new Error(
      String(
        this.app.i18n.t('Invalid clone checkpoint for {{table}}. Check the sort key and start a new task.', {
          ns: 'plugin-data-cloner',
          table,
        }),
      ),
    );
  }

  private readCheckpoint(value: unknown, keys: string[], table: string): unknown[] {
    if (value == null || value === '') return [];
    if (keys.length === 1) return [value];
    // A legacy scalar cannot tell us which rows with the same leading key were copied.
    if (typeof value !== 'string') throw this.checkpointError(table);
    let tuple: unknown;
    try {
      tuple = JSON.parse(value);
    } catch {
      throw this.checkpointError(table);
    }
    if (
      !Array.isArray(tuple) ||
      tuple.length !== keys.length ||
      tuple.some((part) => !['string', 'number', 'boolean'].includes(typeof part))
    ) {
      throw this.checkpointError(table);
    }
    return tuple;
  }

  private async detectTargetIdentityColumn(targetDb: Database, tableName: string): Promise<boolean> {
    const targetQi = targetDb.sequelize.getQueryInterface() as {
      describeTable?: (name: string) => Promise<Record<string, { autoIncrement?: boolean }>>;
    };
    if (typeof targetQi.describeTable !== 'function') {
      return true;
    }
    try {
      const desc = await targetQi.describeTable(tableName);
      return Object.values(desc).some((col) => Boolean(col.autoIncrement));
    } catch {
      return true;
    }
  }

  private async recoverTargetCheckpoint(
    targetDb: Database,
    targetQuotedTable: string,
    targetQuotedColumn: string,
    currentCheckpoint: unknown,
  ): Promise<unknown> {
    try {
      const result = (await targetDb.sequelize.query(
        `SELECT MAX(${targetQuotedColumn}) AS "max_sync_value" FROM ${targetQuotedTable}`,
      )) as [Array<Record<string, unknown>>, unknown] | undefined;
      const maxRow = result?.[0]?.[0];
      const maxVal = maxRow ? maxRow.max_sync_value ?? maxRow.MAX_SYNC_VALUE : undefined;
      if (maxVal === undefined || maxVal === null) {
        return currentCheckpoint;
      }
      if (currentCheckpoint === undefined || currentCheckpoint === null) {
        return maxVal;
      }
      const numMax = Number(maxVal);
      const numCur = Number(currentCheckpoint);
      if (!Number.isNaN(numMax) && !Number.isNaN(numCur)) {
        return numMax > numCur ? maxVal : currentCheckpoint;
      }
      return serializeCheckpoint(maxVal) > serializeCheckpoint(currentCheckpoint) ? maxVal : currentCheckpoint;
    } catch {
      return currentCheckpoint;
    }
  }

  private async insertChunk(
    targetDb: Database,
    targetDialect: string,
    tableName: string,
    targetQuotedTable: string,
    hasIdentityColumn: boolean,
    rows: Record<string, unknown>[],
  ): Promise<void> {
    const targetQi = targetDb.sequelize.getQueryInterface();
    const useIdentityInsert = targetDialect === 'mssql' && hasIdentityColumn;

    const performInsert = async (transaction?: Transaction) => {
      const txOptions = transaction ? { transaction } : undefined;
      if (useIdentityInsert) {
        await targetDb.sequelize.query(`SET IDENTITY_INSERT ${targetQuotedTable} ON`, txOptions).catch(() => null);
      }
      try {
        await targetQi.bulkInsert(tableName, rows, txOptions);
      } finally {
        if (useIdentityInsert) {
          await targetDb.sequelize.query(`SET IDENTITY_INSERT ${targetQuotedTable} OFF`, txOptions).catch(() => null);
        }
      }
    };

    if (typeof targetDb.sequelize.transaction === 'function') {
      await targetDb.sequelize.transaction(async (transaction) => {
        await performInsert(transaction);
      });
    } else {
      await performInsert();
    }
  }

  private async prepareCursor(sourceDb: Database, tableName: string, sortColumn: string) {
    const qi = sourceDb.sequelize.getQueryInterface();
    const quotedTable = qi.quoteIdentifier(tableName);
    const sourceDialect = sourceDb.sequelize.getDialect();
    const description = (await qi.describeTable(tableName)) as Record<
      string,
      { primaryKey?: boolean; allowNull?: boolean }
    >;
    const primaryKeys = Object.keys(description).filter((name) => description[name].primaryKey);
    // Preserve the configured sort order, then break ties using the entire primary key.
    const keys = [sortColumn, ...primaryKeys.filter((name) => name !== sortColumn)];
    const columns = keys.map((key) => qi.quoteIdentifier(key));
    const order = columns.map((column) => `${column} ASC`).join(', ');
    const after = columns
      .map((column, index) => {
        const greater = `${column} > $${index + 1}`;
        if (!index) return greater;
        const equal = columns.slice(0, index).map((key, i) => `${key} = $${i + 1}`);
        return `(${equal.join(' AND ')} AND ${greater})`;
      })
      .join(' OR ');

    // A keyless table can only be paged by a unique, non-null column. NULL also breaks keyset comparisons.
    if (!primaryKeys.length || (!primaryKeys.includes(sortColumn) && description[sortColumn]?.allowNull !== false)) {
      const column = columns[0];
      const check = primaryKeys.length
        ? `WHERE ${column} IS NULL`
        : `GROUP BY ${column} HAVING COUNT(*) > 1 OR ${column} IS NULL`;
      const [invalid] = await sourceDb.sequelize.query(
        this.limitedSelect(sourceDialect, 1, `${column} FROM ${quotedTable} ${check}`),
      );
      if (invalid.length) {
        throw new Error(
          String(
            this.app.i18n.t('The sort key of {{table}} must be unique and non-null.', {
              ns: 'plugin-data-cloner',
              table: tableName,
            }),
          ),
        );
      }
    }

    return { sourceDialect, quotedTable, keys, order, after };
  }

  private async syncTable(
    task: CloneTaskRecord,
    tableInfo: CloneTaskTableRecord,
    taskId: number,
    chunkSize: number,
    signal?: AbortSignal,
  ) {
    const sourceDb = resolveSequelizeDatabase(this.app, task.source_datasource_key);
    const targetDb = resolveSequelizeDatabase(this.app, task.target_datasource_key);
    const cache = this.getCache();
    const cacheKey = `CloneTaskTable:${tableInfo.id}:last_sync_value`;
    const tableRepo = this.app.db.getRepository('clone_task_tables');

    const { sort_column, table_name } = tableInfo;
    const { sourceDialect, quotedTable, keys, order, after } = await this.prepareCursor(
      sourceDb,
      table_name,
      sort_column,
    );

    const targetQi = targetDb.sequelize.getQueryInterface();
    const targetQuotedTable = targetQi.quoteIdentifier(table_name);
    const targetColumns = keys.map((key) => targetQi.quoteIdentifier(key));
    const targetDialect =
      typeof targetDb.sequelize.getDialect === 'function' ? targetDb.sequelize.getDialect() : sourceDialect;

    const saved = (await cache.get(cacheKey)) ?? tableInfo.last_sync_value;
    let cursor = this.readCheckpoint(saved, keys, table_name);
    if (tableInfo.status === 'running' || tableInfo.status === 'error') {
      if (keys.length === 1) {
        const recovered = await this.recoverTargetCheckpoint(targetDb, targetQuotedTable, targetColumns[0], saved);
        cursor = this.readCheckpoint(recovered, keys, table_name);
      } else {
        // MAX on each column independently can produce a tuple that never existed.
        const descSuffix = targetDialect === 'postgres' ? 'DESC NULLS LAST' : 'DESC';
        const descending = targetColumns.map((column) => `${column} ${descSuffix}`).join(', ');
        const query = this.limitedSelect(
          targetDialect,
          1,
          `${targetColumns.join(', ')} FROM ${targetQuotedTable} ORDER BY ${descending}`,
        );
        const [rows] = await targetDb.sequelize.query(query);
        const last = rows[0] as Record<string, unknown> | undefined;
        if (last) {
          const recoveredTuple = keys.map((key) => last[key]);
          if (recoveredTuple.every((part) => part != null)) {
            cursor = recoveredTuple;
          }
        }
      }
    }

    await tableRepo.update({
      filterByTk: tableInfo.id,
      values: { status: 'running' },
    });

    const hasIdentityColumn =
      targetDialect === 'mssql' ? await this.detectTargetIdentityColumn(targetDb, table_name) : false;
    let cloned_records = tableInfo.cloned_records || 0;

    for (;;) {
      if (await this.isTaskPaused(taskId, signal)) break;

      const where = cursor.length ? ` WHERE ${after}` : '';
      const query = this.limitedSelect(sourceDialect, chunkSize, `* FROM ${quotedTable}${where} ORDER BY ${order}`);
      const [rows] = (await sourceDb.sequelize.query(query, { bind: cursor })) as [Record<string, unknown>[], unknown];

      if (!rows || rows.length === 0) break;

      const last = rows[rows.length - 1];
      cursor = keys.map((key) => last[key]);
      if (cursor.some((value) => value == null || (typeof value === 'object' && !(value instanceof Date)))) {
        throw this.checkpointError(table_name);
      }
      const checkpoint =
        keys.length === 1
          ? cursor[0]
          : JSON.stringify(cursor, (_, value) => (typeof value === 'bigint' ? String(value) : value));
      const serializedCheckpoint = serializeCheckpoint(checkpoint);
      // The existing last_sync_value field is VARCHAR(255). Never commit an unresumable chunk.
      if (serializedCheckpoint.length > 255) throw this.checkpointError(table_name);

      try {
        await this.insertChunk(targetDb, targetDialect, table_name, targetQuotedTable, hasIdentityColumn, rows);
      } catch (err) {
        this.app.logger.warn(`Bulk insert failed for table ${table_name}`, err);
        throw err;
      }

      cloned_records += rows.length;
      const cacheCheckpoint = typeof checkpoint === 'bigint' ? String(checkpoint) : checkpoint;
      await cache.set(cacheKey, cacheCheckpoint);
      await tableRepo.update({
        filterByTk: tableInfo.id,
        values: {
          last_sync_value: serializedCheckpoint,
          cloned_records,
        },
      });
    }
  }
}
