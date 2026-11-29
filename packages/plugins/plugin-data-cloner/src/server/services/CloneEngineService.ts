// SPDX-License-Identifier: Apache-2.0

import type { Transaction } from 'sequelize';
import { Database } from '@nocobase/database';
import { Application } from '@nocobase/server';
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

    const taskRepo = this.app.db.getRepository('clone_tasks') as {
      findById: (id: number) => Promise<CloneTaskRecord | null>;
    };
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
    const taskTablesRepo = this.app.db.getRepository('clone_task_tables') as {
      find: (opts: Record<string, unknown>) => Promise<CloneTaskTableRecord[]>;
      create?: (opts: { values: Record<string, unknown> }) => Promise<unknown>;
    };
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
    const taskRepo = this.app.db.getRepository('clone_tasks') as {
      findById: (id: number) => Promise<CloneTaskRecord | null>;
      update: (opts: Record<string, unknown>) => Promise<unknown>;
    };
    const taskTablesRepo = this.app.db.getRepository('clone_task_tables') as {
      find: (opts: Record<string, unknown>) => Promise<CloneTaskTableRecord[]>;
      update: (opts: Record<string, unknown>) => Promise<unknown>;
      count?: (opts: Record<string, unknown>) => Promise<number>;
    };

    const task = await taskRepo.findById(taskId);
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

      const pendingTables = await taskTablesRepo.find({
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

  private buildSelectQuery(
    dialect: string,
    quotedTable: string,
    quotedColumn: string,
    chunkSize: number,
    hasFilter: boolean,
  ): string {
    const filterSql = hasFilter ? `WHERE ${quotedColumn} > $1` : '';

    if (dialect === 'mssql') {
      return `SELECT TOP ${chunkSize} * FROM ${quotedTable} ${filterSql} ORDER BY ${quotedColumn} ASC`;
    }
    return `SELECT * FROM ${quotedTable} ${filterSql} ORDER BY ${quotedColumn} ASC LIMIT ${chunkSize}`;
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
    const qi = sourceDb.sequelize.getQueryInterface();
    const quotedTable = qi.quoteIdentifier(table_name);
    const quotedColumn = qi.quoteIdentifier(sort_column);
    const sourceDialect = sourceDb.sequelize.getDialect();

    const targetQi = targetDb.sequelize.getQueryInterface();
    const targetQuotedTable = targetQi.quoteIdentifier(table_name);
    const targetQuotedColumn = targetQi.quoteIdentifier(sort_column);
    const targetDialect =
      typeof targetDb.sequelize.getDialect === 'function' ? targetDb.sequelize.getDialect() : sourceDialect;

    let last_sync_value: unknown = (await cache.get(cacheKey)) ?? tableInfo.last_sync_value;
    if (tableInfo.status === 'running' || tableInfo.status === 'error') {
      last_sync_value = await this.recoverTargetCheckpoint(
        targetDb,
        targetQuotedTable,
        targetQuotedColumn,
        last_sync_value,
      );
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

      const hasCheckpoint = last_sync_value !== undefined && last_sync_value !== null && last_sync_value !== '';
      const lastSyncParams = hasCheckpoint ? [last_sync_value] : [];
      const query = this.buildSelectQuery(sourceDialect, quotedTable, quotedColumn, chunkSize, hasCheckpoint);

      const [rows] = (await sourceDb.sequelize.query(query, { bind: lastSyncParams })) as [
        Record<string, unknown>[],
        unknown,
      ];

      if (!rows || rows.length === 0) break;

      try {
        await this.insertChunk(targetDb, targetDialect, table_name, targetQuotedTable, hasIdentityColumn, rows);
      } catch (err) {
        this.app.logger.warn(`Bulk insert failed for table ${table_name}`, err);
        throw err;
      }

      last_sync_value = rows[rows.length - 1][sort_column];
      cloned_records += rows.length;
      const serializedCheckpoint = serializeCheckpoint(last_sync_value);

      await cache.set(cacheKey, last_sync_value);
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
