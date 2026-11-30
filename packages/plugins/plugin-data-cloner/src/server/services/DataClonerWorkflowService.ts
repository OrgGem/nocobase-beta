// SPDX-License-Identifier: Apache-2.0

import type { Model } from '@nocobase/database';
import { Application } from '@nocobase/server';
import WorkflowPlugin, {
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import {
  CloneEngineService,
  type CloneExecutionSummary,
  type CloneTaskRecord,
  type CloneTaskTableRecord,
} from './CloneEngineService';
import { DataClonerValidationError } from './SchemaValidatorService';

export const DATA_CLONER_WORKFLOW_KEY = 'data-cloner';
export const DATA_CLONER_INSTRUCTION_KEY = 'data-cloner-sync';
const WORKFLOW_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const RECONCILE_INTERVAL_MS = 30_000;

type ID = string | number;

export interface CloneTaskRunRecord {
  id: number;
  task_id: number;
  workflow_id?: number | null;
  workflow_key?: string | null;
  execution_id?: number | null;
  chunk_size?: number;
  state: string;
  createdAt?: string | Date;
}

type LockResource = {
  runExclusive: <T>(fn: () => Promise<T>, ttl: number) => Promise<T>;
  acquire: (ttl: number) => Promise<() => void | Promise<void>>;
};

type AppWithLock = Application & {
  lockManager?: {
    tryAcquire?: (key: string, timeout?: number) => Promise<LockResource>;
  };
};

function nowIso(): string {
  return new Date().toISOString();
}

class DataClonerSyncInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: DataClonerWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, _input: unknown, processor: Processor) {
    const startedAt = Date.now();
    const startedAtIso = nowIso();
    const context = processor.execution.context as { data?: { id?: ID } | ID };
    const rawData = context?.data;
    const runId = typeof rawData === 'object' && rawData !== null ? rawData.id : rawData;
    if (runId == null) {
      const reason = 'Missing clone_task_runs id in workflow context';
      return {
        status: JOB_STATUS.ERROR,
        result: {
          reason,
          error: reason,
          _input: { runId: null },
          _meta: { startedAt: startedAtIso, completedAt: nowIso(), durationMs: 0 },
          _error: { code: 'CLONE_RUN_MISSING', stage: 'resolve_input', message: reason },
        },
        log: `[${startedAtIso}] [ERROR] ${reason}`,
      };
    }

    const numericRunId = Number(runId);
    const initialLog = `[${startedAtIso}] [START] data-cloner-sync queued (runId=${String(numericRunId)})`;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      result: {
        runId: numericRunId,
        _input: { runId: numericRunId },
        _meta: { startedAt: startedAtIso },
      },
      log: initialLog,
    });
    const abort = processor.createBackgroundAbortHandle();

    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }

    const finish = async () => {
      try {
        await this.service.processRun(
          numericRunId,
          Number(processor.execution.id),
          Number(processor.execution.workflowId),
          abort.signal,
          async (summary, error) => {
            if (error) {
              processor.logger.error('Data cloner workflow run failed', { runId: numericRunId, error });
            }
            const execution = await this.workflow.db
              .getRepository('executions')
              .findOne({ filterByTk: processor.execution.id });
            if (execution?.status !== 0) {
              return;
            }
            const completedAtIso = nowIso();
            const durationMs = Math.max(0, Date.now() - startedAt);
            const diagnostics = await this.service.collectRunDiagnostics(numericRunId);
            const failed = Boolean(error) || summary?.finalStatus === 'error';
            const firstTableError = diagnostics.failedTables[0]?.error;
            const errorMessage = error
              ? error instanceof Error
                ? error.message
                : String(error)
              : failed
                ? firstTableError || 'One or more tables failed during data cloning'
                : undefined;

            const logs: string[] = [
              initialLog,
              diagnostics.taskId != null
                ? `[${startedAtIso}] [TASK] taskId=${String(diagnostics.taskId)} source=${
                    diagnostics.sourceDataSource ?? 'unknown'
                  } -> target=${diagnostics.targetDataSource ?? 'unknown'} chunkSize=${String(
                    diagnostics.chunkSize ?? 'default',
                  )}`
                : null,
              ...diagnostics.tableLines,
              failed
                ? `[${completedAtIso}] [ERROR] (${durationMs}ms) ${errorMessage ?? 'Clone run failed'}`
                : `[${completedAtIso}] [RESOLVED] (${durationMs}ms) status=${
                    summary?.finalStatus ?? 'completed'
                  } tables=${String(summary?.completedTables ?? 0)}/${String(summary?.totalTables ?? 0)}`,
            ].filter((line): line is string => Boolean(line));

            await this.workflow.db.getRepository('jobs').update({
              filter: { id: job.id, status: JOB_STATUS.PENDING },
              values: {
                status: failed ? JOB_STATUS.ERROR : JOB_STATUS.RESOLVED,
                result: {
                  runId: numericRunId,
                  ...(diagnostics.taskId != null ? { taskId: diagnostics.taskId } : {}),
                  ...(diagnostics.sourceDataSource ? { sourceDataSource: diagnostics.sourceDataSource } : {}),
                  ...(diagnostics.targetDataSource ? { targetDataSource: diagnostics.targetDataSource } : {}),
                  status: summary?.finalStatus ?? 'error',
                  completedTables: summary?.completedTables ?? diagnostics.completedTables,
                  totalTables: summary?.totalTables ?? diagnostics.totalTables,
                  durationMs,
                  ...(diagnostics.failedTables.length > 0 ? { failedTables: diagnostics.failedTables } : {}),
                  ...(errorMessage ? { error: errorMessage } : {}),
                  _input: {
                    runId: numericRunId,
                    taskId: diagnostics.taskId,
                    sourceDataSource: diagnostics.sourceDataSource,
                    targetDataSource: diagnostics.targetDataSource,
                    chunkSize: diagnostics.chunkSize,
                  },
                  ...(failed
                    ? {
                        _error: {
                          code: 'DATA_CLONER_FAILED',
                          stage: 'sync_tables',
                          message: errorMessage ?? 'Clone run failed',
                          failedTableCount: diagnostics.failedTables.length,
                        },
                      }
                    : {
                        _outputSummary: {
                          status: summary?.finalStatus ?? 'completed',
                          completedTables: summary?.completedTables ?? diagnostics.completedTables,
                          totalTables: summary?.totalTables ?? diagnostics.totalTables,
                          clonedRecords: diagnostics.clonedRecords,
                        },
                      }),
                  _meta: {
                    startedAt: startedAtIso,
                    completedAt: completedAtIso,
                    durationMs,
                  },
                },
                log: logs.join('\n'),
              },
            });
            const savedJob = await this.workflow.db.getRepository('jobs').findOne({ filterByTk: job.id });
            if (savedJob && !this.service.isStopping()) {
              await this.workflow.resume(savedJob);
            }
          },
        );
      } finally {
        abort.dispose();
      }
    };

    finish().catch((error: unknown) => {
      processor.logger.error('Data cloner completion could not be recorded in workflow', { error });
    });
  }

  async resume(_node: FlowNodeModel, job: { status: number; result?: unknown }) {
    return job;
  }
}

export class DataClonerWorkflowService {
  private workflow?: WorkflowPlugin;
  private timer?: NodeJS.Timeout;
  private reconciling?: Promise<void>;
  private activeControllers = new Map<AbortController, Promise<void>>();
  private stopping = false;

  constructor(private readonly app: Application) {}

  isStopping(): boolean {
    return this.stopping;
  }

  isWorkflowAvailable(): boolean {
    return Boolean(this.workflow);
  }

  async collectRunDiagnostics(runId: number): Promise<{
    taskId: number | null;
    sourceDataSource: string | null;
    targetDataSource: string | null;
    chunkSize: number | null;
    completedTables: number;
    totalTables: number;
    clonedRecords: number;
    failedTables: Array<{ tableName: string; clonedRecords: number; totalRecords: number; error: string }>;
    tableLines: string[];
  }> {
    const runModel = (await this.app.db.getRepository('clone_task_runs').findOne({
      filterByTk: runId,
    })) as (Model & CloneTaskRunRecord) | null;
    if (!runModel) {
      return {
        taskId: null,
        sourceDataSource: null,
        targetDataSource: null,
        chunkSize: null,
        completedTables: 0,
        totalTables: 0,
        clonedRecords: 0,
        failedTables: [],
        tableLines: [],
      };
    }
    const taskId = Number(runModel.get('task_id'));
    const chunkSize = Number(runModel.get('chunk_size')) || null;
    const taskModel = (await this.app.db.getRepository('clone_tasks').findOne({
      filterByTk: taskId,
    })) as (Model & CloneTaskRecord) | null;
    const tableModels = (await this.app.db.getRepository('clone_task_tables').find({
      filter: { task_id: taskId },
      sort: ['id'],
    })) as Array<Model & CloneTaskTableRecord>;

    let completedTables = 0;
    let clonedRecords = 0;
    const failedTables: Array<{ tableName: string; clonedRecords: number; totalRecords: number; error: string }> = [];
    const tableLines: string[] = [];

    for (const row of tableModels) {
      const tableName = String(row.get('table_name') ?? '');
      const status = String(row.get('status') ?? 'pending');
      const cloned = Number(row.get('cloned_records') ?? 0);
      const total = Number(row.get('total_records') ?? 0);
      const errorMsg = row.get('error_message') ? String(row.get('error_message')) : '';
      clonedRecords += cloned;
      if (status === 'completed') {
        completedTables += 1;
      }
      if (status === 'error' || errorMsg) {
        failedTables.push({
          tableName,
          clonedRecords: cloned,
          totalRecords: total,
          error: errorMsg || 'Table sync failed',
        });
      }
      tableLines.push(
        `[${nowIso()}] [TABLE] ${tableName}: status=${status} records=${String(cloned)}/${String(total)}${
          errorMsg ? ` error=${errorMsg}` : ''
        }`,
      );
    }

    return {
      taskId,
      sourceDataSource: taskModel ? String(taskModel.get('source_datasource_key') ?? '') || null : null,
      targetDataSource: taskModel ? String(taskModel.get('target_datasource_key') ?? '') || null : null,
      chunkSize,
      completedTables,
      totalTables: tableModels.length,
      clonedRecords,
      failedTables,
      tableLines,
    };
  }

  registerInstruction(): void {
    const workflowPlugin = this.app.pm.get('workflow') as WorkflowPlugin | undefined;
    if (!workflowPlugin || typeof workflowPlugin.registerInstruction !== 'function') {
      return;
    }
    this.workflow = workflowPlugin;
    workflowPlugin.registerInstruction(
      DATA_CLONER_INSTRUCTION_KEY,
      new DataClonerSyncInstruction(workflowPlugin, this),
    );
  }

  async startLifecycle(): Promise<void> {
    if (!this.workflow) return;
    this.stopping = false;
    await this.provisionWorkflow();
    await this.recoverRunningTasksWithoutRun();

    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.reconciling) {
          this.reconciling = this.reconcile()
            .catch((error: unknown) => {
              this.app.logger.error('[data-cloner] Workflow reconciliation failed:', error);
            })
            .finally(() => {
              this.reconciling = undefined;
            });
        }
      }, RECONCILE_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  async stopLifecycle(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    for (const controller of this.activeControllers.keys()) {
      controller.abort();
    }
    await Promise.allSettled([...this.activeControllers.values()]);
    await this.reconciling;
  }

  async provisionWorkflow(): Promise<WorkflowModel | null> {
    if (!this.workflow) return null;

    const createOrEnsure = async (): Promise<WorkflowModel> => {
      const repo = this.app.db.getRepository('workflows');
      const existing = (await repo.findOne({
        filter: { key: DATA_CLONER_WORKFLOW_KEY },
        sort: ['-id'],
      })) as WorkflowModel | null;

      if (existing) {
        if (!existing.enabled) {
          await existing.update({ enabled: true });
        }
        return existing;
      }

      return this.app.db.sequelize.transaction(async (transaction) => {
        const flow = (await repo.create({
          values: {
            key: DATA_CLONER_WORKFLOW_KEY,
            title: String(this.app.i18n.t('Data Cloner Sync', { ns: 'plugin-data-cloner' })),
            type: 'collection',
            sync: false,
            enabled: false,
            config: {
              collection: 'clone_task_runs',
              mode: 1,
              condition: { workflow_key: { $eq: DATA_CLONER_WORKFLOW_KEY } },
            },
            options: {
              timeout: WORKFLOW_TIMEOUT_MS,
              dataClonerManaged: { managed: true, version: 1 },
            },
          },
          transaction,
        })) as WorkflowModel;

        await flow.createNode(
          {
            type: DATA_CLONER_INSTRUCTION_KEY,
            key: 'data_cloner_sync',
            title: String(this.app.i18n.t('Execute Data Clone Task', { ns: 'plugin-data-cloner' })),
            config: {},
          },
          { transaction },
        );

        await flow.update({ enabled: true }, { transaction });
        return flow;
      });
    };

    const lockManager = (this.app as AppWithLock).lockManager;
    if (lockManager?.tryAcquire) {
      const lock = await lockManager.tryAcquire('data-cloner:provision', 30_000);
      return lock.runExclusive(createOrEnsure, 60_000);
    }
    return createOrEnsure();
  }

  /**
   * Enqueue a clone task into the managed NocoBase Workflow queue (deduplicated & transaction-locked).
   */
  async enqueueRun(
    taskId: number,
    requestedChunkSize?: number,
  ): Promise<{ taskId: number; runId: number; workflowId: number }> {
    if (this.stopping) {
      throw new DataClonerValidationError('Data Cloner worker is stopping', 503);
    }

    const flow = await this.provisionWorkflow();
    if (!flow || !flow.enabled) {
      throw new DataClonerValidationError('Managed Data Cloner workflow is unavailable or disabled', 503);
    }

    const engine = new CloneEngineService(this.app);
    const isSqlite = this.app.db.sequelize.getDialect() === 'sqlite';

    const runEnqueueTransaction = () =>
      this.app.db.sequelize.transaction(async (transaction) => {
        const taskModel = (await this.app.db.getRepository('clone_tasks').findOne({
          filterByTk: taskId,
          transaction,
          ...(isSqlite ? {} : { lock: transaction.LOCK.UPDATE }),
        })) as (Model & CloneTaskRecord) | null;

        if (!taskModel) {
          throw new DataClonerValidationError('Task not found', 404);
        }

        const currentStatus = String(taskModel.get('status') ?? '');
        if (currentStatus === 'queued' || currentStatus === 'running') {
          throw new DataClonerValidationError('Task is already queued or running in workflow', 409);
        }

        const runsRepo = this.app.db.getRepository('clone_task_runs');
        const existingActiveRun = await runsRepo.findOne({
          filter: {
            task_id: taskId,
            state: { $in: ['queued', 'running'] },
          },
          transaction,
        });
        if (existingActiveRun) {
          throw new DataClonerValidationError('Task already has an active workflow run', 409);
        }

        const chunkSize = requestedChunkSize || Number(taskModel.get('chunk_size')) || 1000;
        const createdRun = (await runsRepo.create({
          values: {
            task_id: taskId,
            workflow_id: flow.id,
            workflow_key: DATA_CLONER_WORKFLOW_KEY,
            chunk_size: chunkSize,
            state: 'queued',
          },
          transaction,
        })) as unknown as CloneTaskRunRecord;

        await taskModel.update(
          {
            status: 'queued',
            chunk_size: chunkSize,
            workflow_id: flow.id,
            active_run_id: createdRun.id,
            execution_id: null,
          },
          { transaction },
        );

        return {
          taskId,
          runId: Number(createdRun.id),
          workflowId: Number(flow.id),
        };
      });

    const lockManager = (this.app as AppWithLock).lockManager;
    const queued = lockManager?.tryAcquire
      ? await (await lockManager.tryAcquire('data-cloner:enqueue', 10_000)).runExclusive(runEnqueueTransaction, 30_000)
      : await runEnqueueTransaction();

    await engine.getCache().set(`CloneTask:${taskId}:status`, 'queued');
    return queued;
  }

  /**
   * Pause a queued or running clone task synchronously across all HA nodes.
   */
  async pauseRun(taskId: number): Promise<void> {
    const engine = new CloneEngineService(this.app);
    await engine.getCache().set(`CloneTask:${taskId}:status`, 'paused');

    await this.app.db.sequelize.transaction(async (transaction) => {
      const taskModel = (await this.app.db.getRepository('clone_tasks').findOne({
        filterByTk: taskId,
        transaction,
        lock: transaction.LOCK.UPDATE,
      })) as (Model & CloneTaskRecord) | null;

      if (!taskModel) {
        throw new DataClonerValidationError('Task not found', 404);
      }

      await this.app.db.getRepository('clone_task_runs').update({
        filter: { task_id: taskId, state: 'queued' },
        values: { state: 'paused' },
        transaction,
      });

      await taskModel.update(
        {
          status: 'paused',
          active_run_id: null,
        },
        { transaction },
      );
    });
  }

  async processRun(
    runId: number,
    executionId: number,
    workflowId: number,
    signal?: AbortSignal,
    complete?: (summary?: CloneExecutionSummary, error?: unknown) => Promise<void>,
  ): Promise<void> {
    if (this.stopping) {
      throw new Error('Data Cloner worker is stopping');
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
    }
    const timeoutTimer = setTimeout(onAbort, WORKFLOW_TIMEOUT_MS);

    const work = this.executeClaimedRun(runId, executionId, workflowId, controller.signal).then(
      async (summary) => {
        await complete?.(summary);
      },
      async (error: unknown) => {
        if (complete) {
          await complete(undefined, error);
          return;
        }
        throw error;
      },
    );

    this.activeControllers.set(controller, work);
    try {
      await work;
    } finally {
      clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', onAbort);
      this.activeControllers.delete(controller);
    }
  }

  private async executeClaimedRun(
    runId: number,
    executionId: number,
    workflowId: number,
    signal: AbortSignal,
  ): Promise<CloneExecutionSummary> {
    const runsRepo = this.app.db.getRepository('clone_task_runs');
    const claimed = await this.app.db.sequelize.transaction(async (transaction) => {
      const runModel = (await runsRepo.findOne({
        filterByTk: runId,
        transaction,
        lock: transaction.LOCK.UPDATE,
      })) as (Model & CloneTaskRunRecord) | null;

      if (!runModel || Number(runModel.get('workflow_id')) !== Number(workflowId)) {
        return null;
      }

      const currentState = String(runModel.get('state') ?? '');
      if (currentState === 'paused') {
        return { pausedBeforeStart: true, taskId: Number(runModel.get('task_id')), chunkSize: 1000 };
      }
      if (currentState !== 'queued') {
        return null;
      }

      await runModel.update({ state: 'running', execution_id: executionId }, { transaction });
      await this.app.db.getRepository('clone_tasks').update({
        filterByTk: Number(runModel.get('task_id')),
        values: { execution_id: executionId, workflow_id: workflowId },
        transaction,
      });

      return {
        pausedBeforeStart: false,
        taskId: Number(runModel.get('task_id')),
        chunkSize: Number(runModel.get('chunk_size')) || 1000,
      };
    });

    if (!claimed) {
      throw new Error(`Clone run ${runId} is already owned or not bound to workflow ${workflowId}`);
    }

    if (claimed.pausedBeforeStart) {
      return { finalStatus: 'paused', completedTables: 0, totalTables: 0 };
    }

    const engine = new CloneEngineService(this.app);
    let releaseCapacityLock: (() => void | Promise<void>) | undefined;

    try {
      // Cluster-wide serialization: ensure only one Data Cloner workflow job executes at a time across HA nodes
      const lockManager = (this.app as AppWithLock).lockManager;
      if (lockManager?.tryAcquire) {
        while (!releaseCapacityLock) {
          if (await engine.isTaskPaused(claimed.taskId, signal)) {
            await this.settleRun(runId, executionId, 'paused');
            await engine.updateTaskStatus(claimed.taskId, 'paused', { active_run_id: null });
            return { finalStatus: 'paused', completedTables: 0, totalTables: 0 };
          }
          try {
            const lock = await lockManager.tryAcquire('data-cloner:capacity', 0);
            releaseCapacityLock = await lock.acquire(WORKFLOW_TIMEOUT_MS + 60_000);
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      }

      const summary = await engine.runTaskSynchronized(claimed.taskId, {
        chunkSize: claimed.chunkSize,
        signal,
        executionId,
        workflowId,
      });

      const runState =
        summary.finalStatus === 'completed' ? 'completed' : summary.finalStatus === 'paused' ? 'paused' : 'failed';
      await this.settleRun(runId, executionId, runState);
      return summary;
    } catch (error) {
      await this.settleRun(runId, executionId, 'failed');
      throw error;
    } finally {
      await releaseCapacityLock?.();
    }
  }

  private async settleRun(runId: number, executionId: number, nextState: 'completed' | 'paused' | 'failed') {
    await this.app.db.sequelize.transaction(async (transaction) => {
      const runModel = (await this.app.db.getRepository('clone_task_runs').findOne({
        filterByTk: runId,
        transaction,
        lock: transaction.LOCK.UPDATE,
      })) as (Model & CloneTaskRunRecord) | null;
      if (!runModel || Number(runModel.get('execution_id')) !== Number(executionId)) {
        return;
      }
      await runModel.update({ state: nextState }, { transaction });
    });
  }

  /**
   * Migrate any pre-workflow legacy task left in status='running' into a managed workflow run on startup.
   */
  private async recoverRunningTasksWithoutRun(): Promise<void> {
    const runningTasks = (await this.app.db.getRepository('clone_tasks').find({
      filter: { status: 'running', active_run_id: null },
    })) as unknown as CloneTaskRecord[];

    for (const task of runningTasks) {
      try {
        await this.app.db.getRepository('clone_tasks').update({
          filterByTk: task.id,
          values: { status: 'ready' },
        });
        await this.enqueueRun(task.id, task.chunk_size || 1000);
      } catch (error) {
        this.app.logger.warn?.(`[data-cloner] Skipped legacy task ${task.id} workflow recovery:`, error);
      }
    }
  }

  async reconcile(): Promise<void> {
    if (this.stopping || !this.workflow || !this.workflow.serving()) return;

    await this.workflow.recover();

    const activeRuns = (await this.app.db.getRepository('clone_task_runs').find({
      filter: { state: { $in: ['queued', 'running'] } },
      sort: ['id'],
      limit: 100,
    })) as unknown as CloneTaskRunRecord[];

    for (const run of activeRuns) {
      if (this.stopping) return;

      if (run.state === 'running' && run.execution_id) {
        const execution = await this.app.db.getRepository('executions').findOne({
          filterByTk: run.execution_id,
        });
        if (execution && typeof execution.status === 'number' && execution.status !== 0) {
          await this.settleRun(run.id, Number(run.execution_id), 'paused');
          await this.app.db.getRepository('clone_tasks').update({
            filter: { id: run.task_id, active_run_id: run.id },
            values: { status: 'paused', active_run_id: null },
          });
        }
      } else if (
        run.state === 'queued' &&
        run.createdAt &&
        Date.now() - new Date(run.createdAt).getTime() > 60_000 &&
        run.workflow_id
      ) {
        const revision = (await this.app.db.getRepository('workflows').findOne({
          filterByTk: run.workflow_id,
        })) as WorkflowModel | null;
        if (revision?.enabled) {
          await this.workflow.execute(
            revision,
            { data: run.id },
            { force: true, eventKey: `data-cloner-run:${run.id}` },
          );
        }
      }
    }
  }
}
