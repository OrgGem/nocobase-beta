// SPDX-License-Identifier: Apache-2.0

import type { Model, Transaction } from '@nocobase/database';
import WorkflowPlugin, {
  EXECUTION_STATUS,
  getExecutionLockKey,
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import type { Application } from '@nocobase/server';
import { uid } from '@nocobase/utils';
import {
  BUILD_UI_TEMPLATE_INSTRUCTION_KEY,
  BUILD_UI_TEMPLATE_RUNS_COLLECTION,
  BUILD_UI_TEMPLATE_SPACES_COLLECTION,
  BUILD_UI_TEMPLATE_WORKFLOW_KEY,
  PLUGIN_NAMESPACE,
} from '../../shared/constants';
import {
  BUILD_TEMPLATE_HEARTBEAT_INTERVAL_MS,
  BUILD_TEMPLATE_QUEUE_TIMEOUT_MS,
  BUILD_TEMPLATE_STALE_HEARTBEAT_MS,
  BuildStageError,
  BuildUiTemplateHttpError,
  executeBuild,
  StaleBuildRunError,
  type BuildExecutionOutcome,
} from '../actions/build';

const RECONCILE_INTERVAL_MS = 30_000;
const DEFAULT_DISPATCH_GRACE_MS = 60_000;
const ACTIVE_EXECUTION_PHASES = new Set(['running', 'preparing', 'generating', 'saving']);

type ID = string | number;

export interface BuildUiTemplateRunRecord {
  id: string;
  spaceId: string;
  workflowId?: number | null;
  workflowKey?: string | null;
  executionId?: number | null;
  jobId?: number | null;
  state: 'queued' | 'running' | 'completed' | 'failed' | 'canceled';
  templateUid?: string | null;
  error?: string | null;
  createdAt?: string | Date;
}

type LockHandle = {
  runExclusive: <T>(fn: () => Promise<T>, ttl: number) => Promise<T>;
};

type AppWithLock = Application & {
  lockManager?: {
    tryAcquire?: (key: string, timeout?: number) => Promise<LockHandle>;
    runExclusive?: <T>(key: string, fn: () => Promise<T>, ttl?: number) => Promise<T>;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPlainRun(model: Model | BuildUiTemplateRunRecord): BuildUiTemplateRunRecord {
  if ('toJSON' in model && typeof model.toJSON === 'function') {
    return model.toJSON() as BuildUiTemplateRunRecord;
  }
  return model as BuildUiTemplateRunRecord;
}

function extractRunIdFromExecution(node: FlowNodeModel, processor: Processor): string | null {
  const configuredRunId = node.config && isRecord(node.config) ? node.config.runId : undefined;
  if (configuredRunId !== undefined && configuredRunId !== null && String(configuredRunId).trim()) {
    const parsed = processor.getParsedValue(configuredRunId, node.id);
    if (typeof parsed === 'string' && parsed.trim()) {
      return parsed.trim();
    }
    if (typeof parsed === 'number') {
      return String(parsed);
    }
  }

  const context = processor.execution?.context as unknown;
  if (!isRecord(context)) {
    return null;
  }
  const rawData = context.data;
  if (typeof rawData === 'string' && rawData.trim()) {
    return rawData.trim();
  }
  if (typeof rawData === 'number') {
    return String(rawData);
  }
  if (isRecord(rawData) && (typeof rawData.id === 'string' || typeof rawData.id === 'number')) {
    return String(rawData.id);
  }
  return null;
}

function formatBuildFailureResult(runId: string, error: unknown, startedAt: Date) {
  const finishedAt = new Date();
  const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error instanceof BuildStageError
      ? error.code
      : error instanceof StaleBuildRunError
        ? 'STALE_BUILD_RUN'
        : 'BUILD_EXECUTION_ERROR';
  const stage = error instanceof BuildStageError ? error.stage : 'executing';
  const details = error instanceof BuildStageError ? error.details : undefined;
  const spaceId = details && typeof details.spaceId === 'string' ? details.spaceId : undefined;
  return {
    runId,
    ...(spaceId ? { spaceId } : {}),
    error: message,
    ...(details ? { _input: details } : {}),
    _meta: {
      phase: 'failed',
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
    },
    _error: {
      code,
      stage,
      message,
      ...(details ? { details } : {}),
    },
  };
}

class BuildUiTemplateInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: BuildUiTemplateWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor, options?: { signal?: AbortSignal }) {
    const startedAt = new Date();
    const runId = extractRunIdFromExecution(node, processor);
    if (!runId) {
      const msg = 'Missing aiBuildUiTemplateRuns id in workflow execution context';
      return {
        status: JOB_STATUS.ERROR,
        result: {
          error: msg,
          _meta: {
            phase: 'failed',
            startedAt: startedAt.toISOString(),
            finishedAt: startedAt.toISOString(),
            durationMs: 0,
          },
          _error: { code: 'MISSING_RUN_ID', stage: 'resolve_input', message: msg },
        },
        log: `${startedAt.toISOString()} [ERROR:resolve_input] ${msg}`,
      };
    }

    const executionId = Number(processor.execution.id);
    const workflowId = Number(processor.execution.workflowId);
    const logs: string[] = [`${startedAt.toISOString()} [START] Claiming UI template build runId=${runId}`];

    if (processor.isInstructionSync(node)) {
      try {
        const outcome = await this.service.processRun(
          runId,
          executionId,
          workflowId,
          null,
          options?.signal,
          (stage, message) => {
            logs.push(`${new Date().toISOString()} [${stage}] ${message}`);
          },
        );
        return {
          status: JOB_STATUS.RESOLVED,
          result: outcome,
          log: logs.join('\n'),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logs.push(`${new Date().toISOString()} [ERROR] ${message}`);
        return {
          status: JOB_STATUS.ERROR,
          result: formatBuildFailureResult(runId, error, startedAt),
          log: logs.join('\n'),
        };
      }
    }

    const upstreamId = prevJob && typeof prevJob === 'object' && 'id' in prevJob ? prevJob.id ?? null : null;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId,
      result: {
        runId,
        _input: { runId, executionId, workflowId },
        _meta: { phase: 'queued', startedAt: startedAt.toISOString() },
      },
      log: logs.join('\n'),
    });
    const abort = processor.createBackgroundAbortHandle();

    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }

    const appendJobLog = async (stage: string, message: string) => {
      logs.push(`${new Date().toISOString()} [${stage}] ${message}`);
      await this.workflow.db
        .getCollection('jobs')
        .model.update({ log: logs.join('\n') }, { where: { id: job.id, executionId, status: JOB_STATUS.PENDING } })
        .catch(() => undefined);
    };

    const finish = async () => {
      try {
        const outcome = await this.service.processRun(
          runId,
          executionId,
          workflowId,
          Number(job.id),
          abort.signal,
          appendJobLog,
        );
        await this.service.settleWorkflowJob(executionId, job.id, {
          status: JOB_STATUS.RESOLVED,
          result: outcome,
          log: logs.join('\n'),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logs.push(`${new Date().toISOString()} [ERROR] ${message}`);
        processor.logger.error('Build UI Template workflow step failed', { runId, error: message });
        await this.service.settleWorkflowJob(executionId, job.id, {
          status: abort.signal.aborted ? JOB_STATUS.ABORTED : JOB_STATUS.ERROR,
          result: formatBuildFailureResult(runId, error, startedAt),
          log: logs.join('\n'),
        });
      } finally {
        abort.dispose();
      }
    };

    finish().catch((error: unknown) => {
      processor.logger.error('Build UI Template workflow completion could not be recorded', { error });
    });
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}

export class BuildUiTemplateWorkflowService {
  private workflow?: WorkflowPlugin;
  private timer?: ReturnType<typeof setInterval>;
  private reconciling?: Promise<void>;
  private readonly activeControllers = new Map<AbortController, Promise<unknown>>();
  private readonly workerId: string;
  private stopping = false;

  constructor(private readonly app: Application) {
    this.workerId = `${app.name || 'app'}:${process.pid}:${uid()}`;
  }

  isStopping(): boolean {
    return this.stopping;
  }

  private async runWithLock<T>(key: string, timeoutMs: number, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const lockManager = (this.app as AppWithLock).lockManager;
    if (lockManager?.tryAcquire) {
      const lock = await lockManager.tryAcquire(key, timeoutMs);
      return lock.runExclusive(fn, ttlMs);
    }
    if (lockManager?.runExclusive) {
      return lockManager.runExclusive(key, fn, ttlMs);
    }
    return fn();
  }

  registerInstruction(): void {
    const workflowPlugin = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowPlugin
      | undefined;
    if (!workflowPlugin || typeof workflowPlugin.registerInstruction !== 'function') {
      return;
    }
    this.workflow = workflowPlugin;
    workflowPlugin.registerInstruction(
      BUILD_UI_TEMPLATE_INSTRUCTION_KEY,
      new BuildUiTemplateInstruction(workflowPlugin, this),
    );
  }

  async startLifecycle(): Promise<void> {
    if (!this.workflow) {
      this.registerInstruction();
    }
    if (!this.workflow) {
      return;
    }
    this.stopping = false;
    await this.provisionWorkflow();
    await this.recoverLegacySpacesWithoutRun();

    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.reconciling) {
          this.reconciling = this.reconcile()
            .catch((error: unknown) => {
              this.app.logger?.error?.('[plugin-build-ui-template] Workflow reconciliation failed', error);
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
    if (!this.workflow) {
      return null;
    }

    const createOrEnsure = async (): Promise<WorkflowModel> => {
      const repo = this.app.db.getRepository('workflows');
      const existingCurrent = (await repo.findOne({
        filter: { key: BUILD_UI_TEMPLATE_WORKFLOW_KEY, current: true },
        sort: ['-id'],
      })) as WorkflowModel | null;
      if (existingCurrent) {
        return existingCurrent;
      }

      const anyExisting = (await repo.findOne({
        filter: { key: BUILD_UI_TEMPLATE_WORKFLOW_KEY },
        sort: ['-id'],
      })) as WorkflowModel | null;
      if (anyExisting) {
        return anyExisting;
      }

      return this.app.db.sequelize.transaction(async (transaction) => {
        const title = String(this.app.i18n?.t?.('Build UI Template', { ns: PLUGIN_NAMESPACE }) || 'Build UI Template');
        const nodeTitle = String(
          this.app.i18n?.t?.('Generate UI Template', { ns: PLUGIN_NAMESPACE }) || 'Generate UI Template',
        );
        const flow = (await repo.create({
          values: {
            key: BUILD_UI_TEMPLATE_WORKFLOW_KEY,
            title,
            type: 'collection',
            sync: false,
            current: true,
            enabled: false,
            config: {
              collection: BUILD_UI_TEMPLATE_RUNS_COLLECTION,
              mode: 1,
              appends: [],
              condition: {
                workflowKey: { $eq: BUILD_UI_TEMPLATE_WORKFLOW_KEY },
              },
            },
            options: {
              timeout: BUILD_TEMPLATE_QUEUE_TIMEOUT_MS,
            },
          },
          transaction,
        })) as WorkflowModel;

        await flow.createNode(
          {
            type: BUILD_UI_TEMPLATE_INSTRUCTION_KEY,
            key: 'build_ui_template_generate',
            title: nodeTitle,
            config: {},
          },
          { transaction },
        );

        await flow.update({ enabled: true, current: true }, { transaction });
        return flow;
      });
    };

    return this.runWithLock('build-ui-template:provision', 30_000, 60_000, createOrEnsure);
  }

  async enqueueRun(
    spaceId: string,
    options?: { queuedLog?: string },
  ): Promise<{ spaceId: string; runId: string; workflowId: number }> {
    if (this.stopping) {
      throw new BuildUiTemplateHttpError('Managed Build UI Template workflow is unavailable or disabled', 503);
    }

    if (!this.workflow) {
      this.registerInstruction();
    }
    if (!this.workflow) {
      throw new BuildUiTemplateHttpError('Managed Build UI Template workflow is unavailable or disabled', 503);
    }

    await this.provisionWorkflow();
    const activeFlow = (await this.app.db.getRepository('workflows').findOne({
      filter: { key: BUILD_UI_TEMPLATE_WORKFLOW_KEY, current: true, enabled: true },
      sort: ['-id'],
    })) as WorkflowModel | null;

    if (!activeFlow) {
      throw new BuildUiTemplateHttpError('Managed Build UI Template workflow is unavailable or disabled', 503);
    }

    const isSqlite = this.app.db.sequelize.getDialect() === 'sqlite';
    const queuedLog =
      options?.queuedLog ||
      String(
        this.app.i18n?.t?.('Build requested, queuing job...', { ns: PLUGIN_NAMESPACE }) ||
          'Build requested, queuing job...',
      );

    return this.runWithLock(`build-ui-template:enqueue:${spaceId}`, 10_000, 30_000, () =>
      this.app.db.sequelize.transaction(async (transaction) => {
        const spaceRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
        const space = await spaceRepo.findOne({
          filterByTk: spaceId,
          transaction,
          ...(isSqlite ? {} : { lock: transaction.LOCK.UPDATE }),
        });

        if (!space) {
          throw new BuildUiTemplateHttpError('Space not found', 404);
        }

        if (space.get('status') === 'building') {
          throw new BuildUiTemplateHttpError('A build is already in progress for this space', 409);
        }

        const runsRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
        const existingActiveRun = await runsRepo.findOne({
          filter: {
            spaceId,
            state: { $in: ['queued', 'running'] },
          },
          transaction,
        });
        if (existingActiveRun) {
          throw new BuildUiTemplateHttpError('A build is already in progress for this space', 409);
        }

        const runId = uid();
        const now = new Date();

        await runsRepo.create({
          values: {
            id: runId,
            spaceId,
            workflowId: activeFlow.id,
            workflowKey: BUILD_UI_TEMPLATE_WORKFLOW_KEY,
            state: 'queued',
          },
          transaction,
        });

        await space.update(
          {
            status: 'building',
            buildPhase: 'queued',
            buildRunId: runId,
            workflowId: activeFlow.id,
            executionId: null,
            buildQueuedAt: now,
            buildStartedAt: null,
            buildHeartbeatAt: null,
            buildWorkerId: null,
            buildLog: queuedLog,
          },
          { transaction },
        );

        return {
          spaceId,
          runId,
          workflowId: Number(activeFlow.id),
        };
      }),
    );
  }

  async processRun(
    runId: string,
    executionId: number,
    workflowId: number,
    jobId: number | null,
    signal?: AbortSignal,
    onLog?: (stage: string, message: string) => Promise<void> | void,
  ): Promise<BuildExecutionOutcome> {
    if (this.stopping) {
      throw new Error('Build UI Template worker is stopping');
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
    }
    const timeoutTimer = setTimeout(onAbort, BUILD_TEMPLATE_QUEUE_TIMEOUT_MS);

    const work = this.executeClaimedRun(runId, executionId, workflowId, jobId, controller.signal, onLog);
    this.activeControllers.set(controller, work);
    try {
      return await work;
    } finally {
      clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', onAbort);
      this.activeControllers.delete(controller);
    }
  }

  private async executeClaimedRun(
    runId: string,
    executionId: number,
    workflowId: number,
    jobId: number | null,
    signal: AbortSignal,
    onLog?: (stage: string, message: string) => Promise<void> | void,
  ): Promise<BuildExecutionOutcome> {
    const isSqlite = this.app.db.sequelize.getDialect() === 'sqlite';
    const runsRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
    const spaceRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);

    const claimed = await this.app.db.sequelize.transaction(async (transaction) => {
      const runModel = await runsRepo.findOne({
        filterByTk: runId,
        transaction,
        ...(isSqlite ? {} : { lock: transaction.LOCK.UPDATE }),
      });

      if (!runModel) {
        return null;
      }

      const run = toPlainRun(runModel);
      if (run.workflowId != null && Number(run.workflowId) !== Number(workflowId)) {
        return null;
      }

      if (run.state === 'completed' && run.templateUid) {
        return {
          alreadyCompleted: true as const,
          spaceId: run.spaceId,
          templateUid: run.templateUid,
        };
      }

      if (run.state !== 'queued') {
        return null;
      }

      const now = new Date();
      await runModel.update(
        {
          state: 'running',
          executionId,
          ...(jobId != null ? { jobId } : {}),
        },
        { transaction },
      );

      await spaceRepo.model.update(
        {
          buildPhase: 'running',
          buildStartedAt: now,
          buildHeartbeatAt: now,
          buildWorkerId: this.workerId,
          workflowId,
          executionId,
        },
        {
          where: {
            id: run.spaceId,
            status: 'building',
            buildRunId: runId,
          },
          transaction,
        },
      );

      return {
        alreadyCompleted: false as const,
        spaceId: run.spaceId,
      };
    });

    if (!claimed) {
      throw new Error(`Build UI Template run ${runId} is already owned or not bound to workflow ${workflowId}`);
    }

    if (claimed.alreadyCompleted) {
      return {
        spaceId: claimed.spaceId,
        runId,
        templateUid: claimed.templateUid,
        targetUid: '',
      };
    }

    const heartbeatTimer = setInterval(() => {
      spaceRepo
        .update({
          filter: { id: claimed.spaceId, buildRunId: runId, status: 'building' },
          values: { buildHeartbeatAt: new Date() },
        })
        .catch(() => undefined);
    }, BUILD_TEMPLATE_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    try {
      await onLog?.('CLAIMED', `Worker ${this.workerId} claimed runId=${runId} spaceId=${claimed.spaceId}`);
      return await executeBuild(
        this.app,
        {
          spaceId: claimed.spaceId,
          runId,
          workerId: this.workerId,
          onLog,
        },
        signal,
      );
    } catch (error) {
      if (error instanceof StaleBuildRunError) {
        await this.markRunTerminal(runId, executionId, 'canceled', error.message);
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      const aborted = signal.aborted;
      await this.markRunTerminal(runId, executionId, aborted ? 'canceled' : 'failed', message);
      await spaceRepo
        .update({
          filter: { id: claimed.spaceId, buildRunId: runId, status: 'building' },
          values: {
            status: 'error',
            buildPhase: 'error',
            buildLog: aborted ? `Generation canceled: ${message}` : `Generation failed: ${message}`,
          },
        })
        .catch(() => undefined);
      throw error;
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  private async markRunTerminal(
    runId: string,
    executionId: number | null,
    nextState: 'failed' | 'canceled',
    errorMessage: string,
  ): Promise<void> {
    const runsCollection = this.app.db.getCollection(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
    if (!runsCollection) {
      return;
    }
    await runsCollection.model.update(
      {
        state: nextState,
        error: errorMessage,
      },
      {
        where: {
          id: runId,
          ...(executionId != null ? { executionId } : {}),
          state: ['queued', 'running'],
        },
      },
    );
  }

  async settleWorkflowJob(
    executionId: ID,
    jobId: ID,
    done: { status: number; result: unknown; log?: string },
  ): Promise<void> {
    if (!this.workflow || this.stopping) {
      return;
    }
    const workflow = this.workflow;
    await this.runWithLock(getExecutionLockKey(executionId), 10_000, 30_000, async () => {
      const execution = await workflow.db.getRepository('executions').findOne({ filterByTk: executionId });
      if (!execution) {
        return;
      }
      if (await workflow.abortExecutionIfExpired(execution)) {
        return;
      }
      if (execution.status !== EXECUTION_STATUS.STARTED) {
        return;
      }
      const [updatedCount] = await workflow.db.getCollection('jobs').model.update(
        {
          status: done.status,
          result: done.result,
          ...(done.log !== undefined ? { log: done.log } : {}),
        },
        {
          where: {
            id: jobId,
            executionId,
            status: JOB_STATUS.PENDING,
          },
        },
      );
      if (updatedCount > 0 && !this.stopping) {
        const savedJob = (await workflow.db.getRepository('jobs').findOne({ filterByTk: jobId })) as JobModel | null;
        if (savedJob) {
          await workflow.resume(savedJob);
        }
      }
    });
  }

  async recoverLegacySpacesWithoutRun(): Promise<void> {
    if (!this.workflow || !this.workflow.serving()) {
      return;
    }
    const spaceRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
    const runsRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
    if (!spaceRepo || !runsRepo) {
      return;
    }

    const staleCutoff = new Date(Date.now() - BUILD_TEMPLATE_STALE_HEARTBEAT_MS);
    const buildingSpaces: Model[] = await spaceRepo.find({
      filter: {
        status: 'building',
      },
    });

    for (const space of buildingSpaces) {
      const spaceId = String(space.get('id'));
      const buildRunId = typeof space.get('buildRunId') === 'string' ? String(space.get('buildRunId')) : '';
      const phase = String(space.get('buildPhase') || '');
      const heartbeatRaw = space.get('buildHeartbeatAt') as Date | string | null | undefined;
      const heartbeatAt = heartbeatRaw ? new Date(heartbeatRaw) : null;

      if (ACTIVE_EXECUTION_PHASES.has(phase) && heartbeatAt && heartbeatAt >= staleCutoff) {
        continue;
      }

      if (buildRunId) {
        const existingRun = await runsRepo.findById(buildRunId);
        if (existingRun) {
          continue;
        }
      }

      const startedRaw = space.get('buildStartedAt') as Date | string | null | undefined;
      const startedAt = startedRaw ? new Date(startedRaw) : null;
      if (startedAt && Date.now() - startedAt.getTime() > BUILD_TEMPLATE_QUEUE_TIMEOUT_MS) {
        await spaceRepo.update({
          filter: { id: spaceId, status: 'building', ...(buildRunId ? { buildRunId } : {}) },
          values: {
            status: 'error',
            buildPhase: 'error',
            buildLog: 'Generation timed out after worker stopped responding.',
          },
        });
        continue;
      }

      try {
        await spaceRepo.update({
          filter: { id: spaceId, status: 'building', ...(buildRunId ? { buildRunId } : {}) },
          values: { status: 'draft', buildPhase: 'idle' },
        });
        await this.enqueueRun(spaceId, {
          queuedLog: 'Worker restarted, re-queuing build job...',
        });
      } catch (error) {
        this.app.logger?.warn?.(`[plugin-build-ui-template] Skipped legacy recovery for space ${spaceId}`, error);
      }
    }
  }

  async reconcile(options?: { dispatchGraceMs?: number }): Promise<void> {
    if (this.stopping || !this.workflow || !this.workflow.serving()) {
      return;
    }

    const workflow = this.workflow;
    const dispatchGraceMs = options?.dispatchGraceMs ?? DEFAULT_DISPATCH_GRACE_MS;

    await this.runWithLock('build-ui-template:reconcile', 15_000, 60_000, async () => {
      await workflow.recover();
      await this.recoverLegacySpacesWithoutRun();

      const runsRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_RUNS_COLLECTION);
      const spaceRepo = this.app.db.getRepository(BUILD_UI_TEMPLATE_SPACES_COLLECTION);
      if (!runsRepo || !spaceRepo) {
        return;
      }

      const candidateRuns: Model[] = await runsRepo.find({
        sort: ['createdAt'],
        limit: 100,
      });

      const staleCutoff = new Date(Date.now() - BUILD_TEMPLATE_STALE_HEARTBEAT_MS);

      for (const runModel of candidateRuns) {
        if (this.stopping) {
          return;
        }
        const run = toPlainRun(runModel);

        if (run.state === 'queued') {
          const createdMs = run.createdAt ? new Date(run.createdAt).getTime() : 0;
          if (Date.now() - createdMs >= dispatchGraceMs && run.workflowId != null) {
            const revision = (await this.app.db.getRepository('workflows').findOne({
              filterByTk: run.workflowId,
            })) as WorkflowModel | null;
            if (revision?.enabled) {
              await workflow.execute(
                revision,
                { data: run.id },
                { force: true, eventKey: `build-ui-template-run:${run.id}` },
              );
            }
          }
          continue;
        }

        if (run.state === 'running') {
          if (run.executionId != null) {
            const execution = await this.app.db.getRepository('executions').findOne({
              filterByTk: run.executionId,
            });
            if (execution && typeof execution.status === 'number' && execution.status !== EXECUTION_STATUS.STARTED) {
              await this.markRunTerminal(run.id, Number(run.executionId), 'canceled', 'Workflow execution terminated');
              await spaceRepo.update({
                filter: { id: run.spaceId, buildRunId: run.id, status: 'building' },
                values: {
                  status: 'error',
                  buildPhase: 'error',
                  buildLog: 'Workflow execution stopped before template generation completed.',
                },
              });
              continue;
            }
          }

          const space = await spaceRepo.findById(run.spaceId);
          if (!space || space.get('status') !== 'building' || String(space.get('buildRunId') || '') !== run.id) {
            await this.markRunTerminal(run.id, run.executionId ?? null, 'canceled', 'Superseded or missing space');
            continue;
          }

          const heartbeatRaw = space.get('buildHeartbeatAt') as Date | string | null | undefined;
          const heartbeatAt = heartbeatRaw ? new Date(heartbeatRaw) : null;
          if (heartbeatAt && heartbeatAt >= staleCutoff) {
            continue;
          }

          const startedRaw = space.get('buildStartedAt') as Date | string | null | undefined;
          const startedAt = startedRaw ? new Date(startedRaw) : null;
          const timedOut = Boolean(startedAt && Date.now() - startedAt.getTime() > BUILD_TEMPLATE_QUEUE_TIMEOUT_MS);
          const reason = timedOut
            ? 'Generation timed out after worker stopped responding.'
            : 'Worker stopped responding before build finished.';

          await this.markRunTerminal(run.id, run.executionId ?? null, 'failed', reason);
          if (run.executionId != null && run.jobId != null) {
            await this.settleWorkflowJob(run.executionId, run.jobId, {
              status: JOB_STATUS.ERROR,
              result: { runId: run.id, error: reason },
            });
          }

          if (timedOut) {
            await spaceRepo.update({
              filter: { id: run.spaceId, buildRunId: run.id, status: 'building' },
              values: {
                status: 'error',
                buildPhase: 'error',
                buildLog: reason,
              },
            });
          } else {
            await spaceRepo.update({
              filter: { id: run.spaceId, buildRunId: run.id, status: 'building' },
              values: { status: 'draft', buildPhase: 'idle' },
            });
            await this.enqueueRun(run.spaceId, {
              queuedLog: 'Worker restarted, re-queuing build job...',
            });
          }
          continue;
        }

        if (run.executionId != null && run.jobId != null) {
          const execution = await this.app.db.getRepository('executions').findOne({
            filterByTk: run.executionId,
          });
          if (execution?.status !== EXECUTION_STATUS.STARTED) {
            continue;
          }
          const job = await this.app.db.getRepository('jobs').findOne({
            filterByTk: run.jobId,
          });
          if (job?.status === JOB_STATUS.PENDING) {
            await this.settleWorkflowJob(run.executionId, run.jobId, {
              status: run.state === 'completed' ? JOB_STATUS.RESOLVED : JOB_STATUS.ERROR,
              result:
                run.state === 'completed'
                  ? { spaceId: run.spaceId, runId: run.id, templateUid: run.templateUid }
                  : { runId: run.id, error: run.error || 'Build UI Template run failed' },
            });
          }
        }
      }
    });
  }
}
