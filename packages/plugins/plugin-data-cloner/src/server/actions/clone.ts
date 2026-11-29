// SPDX-License-Identifier: Apache-2.0

import { Context, Next } from '@nocobase/actions';
import { CloneEngineService, CloneTaskRecord } from '../services/CloneEngineService';
import type PluginDataClonerServer from '../plugin';
import {
  DataClonerValidationError,
  resolveSequelizeDatabase,
  SchemaValidatorService,
} from '../services/SchemaValidatorService';

const DEFAULT_CHUNK_SIZE = 1000;
const MIN_CHUNK_SIZE = 1;
const MAX_CHUNK_SIZE = 50000;

function normalizeChunkSize(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_CHUNK_SIZE;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < MIN_CHUNK_SIZE || parsed > MAX_CHUNK_SIZE) {
    throw new DataClonerValidationError(
      `chunkSize must be an integer between ${MIN_CHUNK_SIZE} and ${MAX_CHUNK_SIZE}`,
      400,
    );
  }
  return parsed;
}

function getActionValues(ctx: Context): Record<string, unknown> {
  const values = ctx.action?.params?.values;
  if (values && typeof values === 'object') {
    return values as Record<string, unknown>;
  }
  return (ctx.action?.params ?? {}) as Record<string, unknown>;
}

function getClonerPlugin(ctx: Context): PluginDataClonerServer | undefined {
  return (ctx.app.pm.get('plugin-data-cloner') ?? ctx.app.pm.get('data-cloner')) as PluginDataClonerServer | undefined;
}

export async function validateAction(ctx: Context, next: Next) {
  const values = getActionValues(ctx);
  const source = typeof values.source === 'string' ? values.source.trim() : '';
  const target = typeof values.target === 'string' ? values.target.trim() : '';
  const selectedTables = Array.isArray(values.tables)
    ? values.tables.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : undefined;
  const sortColumns =
    values.sortColumns && typeof values.sortColumns === 'object' && !Array.isArray(values.sortColumns)
      ? (values.sortColumns as Record<string, string>)
      : undefined;

  if (!source || !target) {
    ctx.throw(400, 'Source and Target datasource are required');
  }
  if (source === target) {
    ctx.throw(400, 'Source and Target datasource must be different');
  }

  const validator = new SchemaValidatorService(ctx.app);
  try {
    ctx.body = await validator.validate(source, target, selectedTables, sortColumns);
  } catch (error) {
    if (error instanceof DataClonerValidationError) {
      ctx.throw(error.statusCode, error.message);
    }
    ctx.throw(500, error instanceof Error ? error.message : String(error));
  }

  await next();
}

export async function createTaskAction(ctx: Context, next: Next) {
  const values = getActionValues(ctx);
  const source = typeof values.source === 'string' ? values.source.trim() : '';
  const target = typeof values.target === 'string' ? values.target.trim() : '';
  const selectedTables = Array.isArray(values.tables)
    ? values.tables.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : undefined;
  const sortColumns =
    values.sortColumns && typeof values.sortColumns === 'object' && !Array.isArray(values.sortColumns)
      ? (values.sortColumns as Record<string, string>)
      : undefined;

  let chunkSize = DEFAULT_CHUNK_SIZE;
  try {
    chunkSize = normalizeChunkSize(values.chunkSize ?? values.chunk_size);
  } catch (error) {
    if (error instanceof DataClonerValidationError) {
      ctx.throw(error.statusCode, error.message);
    }
    throw error;
  }

  const validator = new SchemaValidatorService(ctx.app);
  let validationResult;
  try {
    validationResult = await validator.validate(source, target, selectedTables, sortColumns);
  } catch (error) {
    if (error instanceof DataClonerValidationError) {
      ctx.throw(error.statusCode, error.message);
    }
    ctx.throw(500, error instanceof Error ? error.message : String(error));
  }

  if (!validationResult.isValid) {
    ctx.throw(400, validationResult.errors.join('\n') || 'Schema validation failed');
  }

  const sourceDb = resolveSequelizeDatabase(ctx.app, source);
  const tableCounts = new Map<string, number>();
  for (const tableSpec of validationResult.tables) {
    const count = await validator.countTableRecords(sourceDb, tableSpec.tableName);
    tableCounts.set(tableSpec.tableName, count);
  }

  const createdTask = await ctx.app.db.sequelize.transaction(async (transaction) => {
    const task = (await ctx.app.db.getRepository('clone_tasks').create({
      values: {
        source_datasource_key: source,
        target_datasource_key: target,
        status: 'ready',
        chunk_size: chunkSize,
        total_tables: validationResult.tables.length,
        completed_tables: 0,
      },
      transaction,
    })) as unknown as CloneTaskRecord;

    const taskTablesRepo = ctx.app.db.getRepository('clone_task_tables');
    for (const tableSpec of validationResult.tables) {
      await taskTablesRepo.create({
        values: {
          task_id: task.id,
          table_name: tableSpec.tableName,
          sort_column: tableSpec.sortColumn,
          status: 'pending',
          total_records: tableCounts.get(tableSpec.tableName) ?? 0,
          cloned_records: 0,
        },
        transaction,
      });
    }

    return task;
  });

  ctx.body = createdTask;
  await next();
}

export async function startCloneAction(ctx: Context, next: Next) {
  const values = getActionValues(ctx);
  const rawTaskId = values.taskId;
  const taskId = Number(rawTaskId);

  if (!rawTaskId || !Number.isInteger(taskId) || taskId <= 0) {
    ctx.throw(400, 'Missing or invalid taskId');
  }

  let chunkSize: number | undefined;
  if (values.chunkSize !== undefined && values.chunkSize !== null && values.chunkSize !== '') {
    try {
      chunkSize = normalizeChunkSize(values.chunkSize);
    } catch (error) {
      if (error instanceof DataClonerValidationError) {
        ctx.throw(error.statusCode, error.message);
      }
      throw error;
    }
  }

  const plugin = getClonerPlugin(ctx);
  if (plugin?.workflowService.isWorkflowAvailable()) {
    try {
      const queued = await plugin.workflowService.enqueueRun(taskId, chunkSize);
      ctx.body = {
        message: 'Clone task queued in NocoBase Workflow',
        mode: 'workflow',
        taskId: queued.taskId,
        runId: queued.runId,
        workflowId: queued.workflowId,
      };
    } catch (error) {
      if (error instanceof DataClonerValidationError) {
        ctx.throw(error.statusCode, error.message);
      }
      ctx.throw(500, error instanceof Error ? error.message : String(error));
    }
    await next();
    return;
  }

  // Fallback when @nocobase/plugin-workflow is not enabled in standalone test servers
  const taskRepo = ctx.app.db.getRepository('clone_tasks');
  const task = (await taskRepo.findById(taskId)) as CloneTaskRecord | null;
  if (!task) {
    ctx.throw(404, 'Task not found');
  }
  if (CloneEngineService.isTaskActive(taskId) || task.status === 'running' || task.status === 'queued') {
    ctx.throw(409, 'Task is already running');
  }

  const [affectedCount] = (await taskRepo.update({
    filter: { id: taskId, status: { $ne: 'running' } },
    values: { status: 'running', ...(chunkSize ? { chunk_size: chunkSize } : {}) },
  })) as unknown as [number];

  if (typeof affectedCount === 'number' && affectedCount === 0) {
    ctx.throw(409, 'Task is already running');
  }

  const engine = new CloneEngineService(ctx.app);
  await engine.getCache().set(`CloneTask:${taskId}:status`, 'running');
  const effectiveChunkSize = chunkSize || task.chunk_size || DEFAULT_CHUNK_SIZE;
  engine.startTask(taskId, { chunkSize: effectiveChunkSize }).catch(async (err: unknown) => {
    ctx.app.logger.error(`Task ${taskId} failed:`, err);
    await engine.updateTaskStatus(taskId, 'error');
  });

  ctx.body = { message: 'Clone progress started in background', mode: 'standalone', taskId };
  await next();
}

export async function pauseCloneAction(ctx: Context, next: Next) {
  const values = getActionValues(ctx);
  const rawTaskId = values.taskId;
  const taskId = Number(rawTaskId);

  if (!rawTaskId || !Number.isInteger(taskId) || taskId <= 0) {
    ctx.throw(400, 'Missing or invalid taskId');
  }

  const plugin = getClonerPlugin(ctx);
  if (plugin?.workflowService.isWorkflowAvailable()) {
    try {
      await plugin.workflowService.pauseRun(taskId);
    } catch (error) {
      if (error instanceof DataClonerValidationError) {
        ctx.throw(error.statusCode, error.message);
      }
      ctx.throw(500, error instanceof Error ? error.message : String(error));
    }
    ctx.body = { message: 'Task paused', taskId };
    await next();
    return;
  }

  const task = await ctx.app.db.getRepository('clone_tasks').findById(taskId);
  if (!task) {
    ctx.throw(404, 'Task not found');
  }

  const engine = new CloneEngineService(ctx.app);
  await engine.pauseTask(taskId);

  ctx.body = { message: 'Task paused', taskId };
  await next();
}
