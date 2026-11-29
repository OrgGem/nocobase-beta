// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import type { Database, Transaction } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  getExecutionLockKey,
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type TaskStatsRow,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import { hasRepositoryAccess } from '../repository-access';
import {
  cleanupSubtreeRunRef,
  loadSubtreeConfigAndRepository,
  prepareSubtreeGitStage,
  publishSubtreeGitStage,
  recordToConfig,
  requiresSubtreeApproval,
  SUBTREE_EXECUTION_MODE,
  type RecordLike,
  type SubtreePolicy,
  type SubtreeRelationship,
} from '../actions/subtree';
import { redactError } from '../utils/redact';

export const GIT_SUBTREE_WORKFLOW_KEY = 'git-subtree-sync';
export const GIT_SUBTREE_APPROVAL_WORKFLOW_KEY = 'git-subtree-sync-approval';
export const GIT_SUBTREE_PREPARE_INSTRUCTION = 'git-subtree-prepare';
export const GIT_SUBTREE_PUBLISH_INSTRUCTION = 'git-subtree-publish';
export const GIT_SUBTREE_APPROVAL_TASK_TYPE = 'git-subtree-approval';

const MANUAL_TASK_TYPE = 'manual';
const WORKFLOW_SYNC_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const WORKFLOW_APPROVAL_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
const RECONCILE_INTERVAL_MS = 30_000;
const DISPATCH_GRACE_MS = 15_000;
const STEP_STALE_MS = 35 * 60 * 1000;

type ID = number | string;
export type SubtreeApprovalDecision = 'approve' | 'reject' | null;

export interface SubtreeApprovalRecord {
  id: ID;
  runId: ID;
  configId: ID;
  configName: string;
  repositoryId: ID;
  repositoryName: string;
  sourceBranch: string;
  sourcePrefixes: string[];
  targetBranch: string;
  policy: SubtreePolicy;
  push: boolean;
  relationship: SubtreeRelationship | string;
  sourceSha: string;
  splitSha: string;
  targetBeforeSha: string | null;
  candidateAfterSha: string;
  runStatus: string;
  executionId: ID;
  title: string;
  status: number;
  pending: boolean;
  decision: SubtreeApprovalDecision;
}

interface PrepareStageOutcome {
  runId: ID;
  configId: ID;
  configName: string;
  repositoryId: ID;
  repositoryName: string;
  sourceBranch: string;
  sourcePrefixes: string[];
  targetBranch: string;
  policy: SubtreePolicy;
  push: boolean;
  relationship: SubtreeRelationship;
  sourceSha: string;
  splitSha: string;
  targetBeforeSha: string | null;
  candidateAfterSha: string;
  approvalRequired: boolean;
  approverIds: Array<number | string>;
  taskTitle: string;
}

interface PublishStageOutcome {
  runId: ID;
  configId: ID;
  targetBranch: string;
  policy: SubtreePolicy;
  push: boolean;
  splitSha: string;
  targetBeforeSha: string | null;
  targetAfterSha: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getField<T>(record: RecordLike | Record<string, unknown>, key: string): T {
  if (typeof (record as RecordLike).get === 'function') {
    return (record as RecordLike).get(key) as T;
  }
  return (record as Record<string, unknown>)[key] as T;
}

function extractRunIdFromProcessor(node: FlowNodeModel, processor: Processor): ID | null {
  if (isRecord(node.config) && node.config.runId != null && String(node.config.runId).trim()) {
    const parsed = processor.getParsedValue(node.config.runId, node.id);
    if (typeof parsed === 'number' || (typeof parsed === 'string' && parsed.trim())) {
      return parsed;
    }
  }
  const context = processor.execution.context as { data?: unknown } | undefined;
  const rawData = context?.data;
  if (isRecord(rawData) && (typeof rawData.id === 'number' || (typeof rawData.id === 'string' && rawData.id.trim()))) {
    return rawData.id;
  }
  if (typeof rawData === 'number' || (typeof rawData === 'string' && rawData.trim())) {
    return rawData;
  }
  return null;
}

function isManagedSubtreeWorkflow(
  workflow: { key?: unknown; options?: unknown; config?: unknown } | null | undefined,
): boolean {
  if (!workflow) return false;
  if (workflow.key === GIT_SUBTREE_WORKFLOW_KEY || workflow.key === GIT_SUBTREE_APPROVAL_WORKFLOW_KEY) {
    return true;
  }
  if (isRecord(workflow.options) && isRecord(workflow.options.gitSubtree)) {
    return true;
  }
  if (isRecord(workflow.config)) {
    const collection = workflow.config.collection;
    return collection === 'gitSubtreeRuns' || collection === 'main:gitSubtreeRuns';
  }
  return false;
}

function inferApprovalDecision(taskResult: unknown, runStatus: string): SubtreeApprovalDecision {
  if (isRecord(taskResult) && (taskResult._ === 'approve' || taskResult._ === 'reject')) {
    return taskResult._;
  }
  if (runStatus === 'rejected') return 'reject';
  if (['publishing', 'success'].includes(runStatus)) return 'approve';
  return null;
}

function typeFilterIncludes(filter: unknown, targetType: string): boolean {
  if (!isRecord(filter)) return true;
  if ('type' in filter) {
    const raw = filter.type;
    if (typeof raw === 'string') return raw === targetType;
    if (Array.isArray(raw)) return raw.includes(targetType);
    if (isRecord(raw) && Array.isArray(raw.$in)) return raw.$in.includes(targetType);
  }
  if (Array.isArray(filter.$and)) {
    return filter.$and.every((branch) => typeFilterIncludes(branch, targetType));
  }
  return true;
}

export class GitSubtreePrepareInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: GitSubtreeWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor, options?: { signal?: AbortSignal }) {
    const runId = extractRunIdFromProcessor(node, processor);
    if (runId == null) {
      return { status: JOB_STATUS.ERROR, result: { error: 'Missing gitSubtreeRuns id in workflow context' } };
    }

    if (processor.isInstructionSync(node)) {
      try {
        const result = await this.service.executePrepare(
          runId,
          processor.execution.id,
          processor.execution.workflowId,
          null,
          options?.signal,
        );
        return { status: JOB_STATUS.RESOLVED, result };
      } catch (error) {
        return { status: JOB_STATUS.ERROR, result: { runId, error: redactError(error).message } };
      }
    }

    const upstreamId = prevJob && typeof prevJob === 'object' && 'id' in prevJob ? prevJob.id ?? null : null;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId,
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
        let done: { status: number; result: unknown };
        try {
          const outcome = await this.service.executePrepare(
            runId,
            processor.execution.id,
            processor.execution.workflowId,
            job.id,
            abort.signal,
          );
          done = { status: JOB_STATUS.RESOLVED, result: outcome };
        } catch (error) {
          if (abort.signal.aborted) return;
          const safeMessage = redactError(error).message;
          processor.logger.error('Git subtree prepare failed', { runId, error: safeMessage });
          done = { status: JOB_STATUS.ERROR, result: { runId, error: safeMessage } };
        }
        if (abort.signal.aborted) return;
        await this.service.settleWorkflowJob(processor.execution.id, job.id, done);
      } finally {
        abort.dispose();
      }
    };

    this.service.trackTask(finish()).catch((error: unknown) => {
      processor.logger.error('Git subtree prepare completion could not be recorded', {
        runId,
        error: redactError(error).message,
      });
    });
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}

export class GitSubtreePublishInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: GitSubtreeWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor, options?: { signal?: AbortSignal }) {
    const runId = extractRunIdFromProcessor(node, processor);
    if (runId == null) {
      return { status: JOB_STATUS.ERROR, result: { error: 'Missing gitSubtreeRuns id in workflow context' } };
    }
    const approvalNodeKey =
      isRecord(node.config) && typeof node.config.approvalNodeKey === 'string' && node.config.approvalNodeKey.trim()
        ? node.config.approvalNodeKey.trim()
        : null;

    if (processor.isInstructionSync(node)) {
      try {
        const result = await this.service.executePublish(
          runId,
          processor.execution.id,
          processor.execution.workflowId,
          null,
          approvalNodeKey,
          options?.signal,
        );
        return { status: JOB_STATUS.RESOLVED, result };
      } catch (error) {
        return { status: JOB_STATUS.ERROR, result: { runId, error: redactError(error).message } };
      }
    }

    const upstreamId = prevJob && typeof prevJob === 'object' && 'id' in prevJob ? prevJob.id ?? null : null;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId,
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
        let done: { status: number; result: unknown };
        try {
          const outcome = await this.service.executePublish(
            runId,
            processor.execution.id,
            processor.execution.workflowId,
            job.id,
            approvalNodeKey,
            abort.signal,
          );
          done = { status: JOB_STATUS.RESOLVED, result: outcome };
        } catch (error) {
          if (abort.signal.aborted) return;
          const safeMessage = redactError(error).message;
          processor.logger.error('Git subtree publish failed', { runId, error: safeMessage });
          done = { status: JOB_STATUS.ERROR, result: { runId, error: safeMessage } };
        }
        if (abort.signal.aborted) return;
        await this.service.settleWorkflowJob(processor.execution.id, job.id, done);
      } finally {
        abort.dispose();
      }
    };

    this.service.trackTask(finish()).catch((error: unknown) => {
      processor.logger.error('Git subtree publish completion could not be recorded', {
        runId,
        error: redactError(error).message,
      });
    });
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}

export class GitSubtreeWorkflowService {
  private workflow?: WorkflowPlugin;
  private timer: NodeJS.Timeout | null = null;
  private reconciling: Promise<void> | null = null;
  private activeRuns = new Map<string, AbortController>();
  private pendingTasks = new Set<Promise<unknown>>();
  private stopping = false;

  constructor(private readonly app: Application) {}

  isAvailable(): boolean {
    return Boolean(this.workflow && !this.stopping);
  }

  trackTask<T>(task: Promise<T>): Promise<T> {
    this.pendingTasks.add(task);
    return task.finally(() => {
      this.pendingTasks.delete(task);
    });
  }

  private handleBeforeStop = async () => {
    await this.stop();
  };

  private async runWithLock<T>(key: string, acquireTimeoutMs: number, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const lockManager = this.app.lockManager as
      | {
          tryAcquire?: (
            lockKey: string,
            timeout: number,
          ) => Promise<{ runExclusive: <R>(work: () => Promise<R>, ttl: number) => Promise<R> }>;
          runExclusive?: <R>(lockKey: string, work: () => Promise<R>, ttl: number) => Promise<R>;
        }
      | undefined;
    if (typeof lockManager?.tryAcquire === 'function') {
      const lock = await lockManager.tryAcquire(key, acquireTimeoutMs);
      return lock.runExclusive(fn, ttlMs);
    }
    if (typeof lockManager?.runExclusive === 'function') {
      return lockManager.runExclusive(key, fn, ttlMs);
    }
    return fn();
  }

  private executionUpdated = async (
    execution: { id: ID; status?: number | null },
    options?: { transaction?: { afterCommit?: (fn: () => void) => void } },
  ) => {
    if (this.stopping) return;
    const status = execution.status;
    if (typeof status !== 'number' || status === 0) return;
    const handle = async () => {
      if (this.stopping) return;
      await this.onExecutionStatus(execution.id, status);
    };
    if (options?.transaction?.afterCommit) {
      options.transaction.afterCommit(() => {
        if (this.stopping) return;
        this.trackTask(handle()).catch(
          (error) => this.app.log?.error?.('Git subtree execution status update failed', error),
        );
      });
    } else {
      await this.trackTask(handle());
    }
  };

  register(): void {
    const workflowPlugin = this.app.pm.get('workflow') as WorkflowPlugin | undefined;
    if (!workflowPlugin || typeof workflowPlugin.registerInstruction !== 'function') {
      return;
    }
    this.workflow = workflowPlugin;
    workflowPlugin.registerInstruction(
      GIT_SUBTREE_PREPARE_INSTRUCTION,
      new GitSubtreePrepareInstruction(workflowPlugin, this),
    );
    workflowPlugin.registerInstruction(
      GIT_SUBTREE_PUBLISH_INSTRUCTION,
      new GitSubtreePublishInstruction(workflowPlugin, this),
    );
    if (typeof workflowPlugin.registerTaskStatsProvider === 'function') {
      workflowPlugin.registerTaskStatsProvider(GIT_SUBTREE_APPROVAL_TASK_TYPE, {
        collectTaskStats: (options) => this.collectApprovalTaskStats(options),
      });
    }
    this.app.resourceManager.use((ctx, next) => this.rewriteTaskStatsResponse(ctx as unknown as Context, next));
    this.app.db.on('executions.afterUpdate', this.executionUpdated);
    this.app.on('beforeStop', this.handleBeforeStop);
  }

  async start(): Promise<void> {
    if (!this.workflow) return;
    this.stopping = false;
    await this.provisionWorkflows().catch(
      (error) => this.app.log?.error?.('Git subtree workflow provisioning failed', error),
    );
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.reconciling) {
          this.reconciling = this.reconcile()
            .catch((error) => this.app.log?.error?.('Git subtree workflow reconciliation failed', error))
            .finally(() => {
              this.reconciling = null;
            });
        }
      }, RECONCILE_INTERVAL_MS);
      this.timer.unref?.();
    }
    await this.reconcile().catch((error) => this.app.log?.error?.('Git subtree initial reconciliation failed', error));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.app.off('beforeStop', this.handleBeforeStop);
    this.app.db.off('executions.afterUpdate', this.executionUpdated);
    for (const controller of this.activeRuns.values()) {
      controller.abort();
    }
    this.activeRuns.clear();
    if (this.reconciling) {
      await this.reconciling.catch(() => undefined);
    }
    while (this.pendingTasks.size > 0) {
      await Promise.allSettled([...this.pendingTasks]);
    }
  }

  async provisionWorkflows(): Promise<{ syncFlow: WorkflowModel | null; approvalFlow: WorkflowModel | null }> {
    if (!this.workflow || !this.app.db.getCollection('workflows')) {
      return { syncFlow: null, approvalFlow: null };
    }
    const supportsManual = Boolean(this.workflow.instructions?.get('manual'));

    return this.runWithLock('git-subtree:provision', 30_000, 60_000, async () => {
      const syncFlow = await this.ensureSingleWorkflow({
        key: GIT_SUBTREE_WORKFLOW_KEY,
        title: 'Git Subtree Sync',
        timeout: WORKFLOW_SYNC_TIMEOUT_MS,
        withApproval: false,
      });
      const approvalFlow = supportsManual
        ? await this.ensureSingleWorkflow({
            key: GIT_SUBTREE_APPROVAL_WORKFLOW_KEY,
            title: 'Git Subtree Sync (Approval Gate)',
            timeout: WORKFLOW_APPROVAL_TIMEOUT_MS,
            withApproval: true,
          })
        : null;
      return { syncFlow, approvalFlow };
    });
  }

  private async ensureSingleWorkflow(spec: {
    key: string;
    title: string;
    timeout: number;
    withApproval: boolean;
  }): Promise<WorkflowModel> {
    const repo = this.app.db.getRepository('workflows');
    const active = (await repo.findOne({
      filter: { key: spec.key, enabled: true },
      sort: ['-id'],
    })) as WorkflowModel | null;
    if (active) return active;

    const existing = (await repo.findOne({
      filter: { key: spec.key },
      sort: ['-id'],
    })) as WorkflowModel | null;
    if (existing) {
      await existing.update({ enabled: true });
      return existing;
    }

    return this.app.db.sequelize.transaction(async (transaction) => {
      const flow = (await repo.create({
        values: {
          key: spec.key,
          title: spec.title,
          type: 'collection',
          sync: false,
          enabled: false,
          config: {
            collection: 'gitSubtreeRuns',
            mode: 1,
            condition: { workflowKey: { $eq: spec.key } },
          },
          options: {
            timeout: spec.timeout,
            gitSubtree: {
              managed: true,
              approval: spec.withApproval,
              version: 1,
            },
          },
        },
        transaction,
      })) as WorkflowModel;

      const nodeDefs: Array<{ key: string; title: string; type: string; config: Record<string, unknown> }> = [
        {
          key: 'subtree_prepare',
          title: 'Prepare Git subtree split',
          type: GIT_SUBTREE_PREPARE_INSTRUCTION,
          config: {},
        },
      ];

      if (spec.withApproval) {
        nodeDefs.push({
          key: 'subtree_approval',
          title: '{{$jobsMapByNodeKey.subtree_prepare.taskTitle}}',
          type: 'manual',
          config: {
            mode: 0,
            title: '{{$jobsMapByNodeKey.subtree_prepare.taskTitle}}',
            assignees: ['{{$jobsMapByNodeKey.subtree_prepare.approverIds}}'],
            forms: {
              subtree: {
                type: 'custom',
                actions: [
                  { key: 'approve', status: 1 },
                  { key: 'reject', status: -5 },
                ],
              },
            },
          },
        });
      }

      nodeDefs.push({
        key: 'subtree_publish',
        title: 'Publish Git subtree target',
        type: GIT_SUBTREE_PUBLISH_INSTRUCTION,
        config: {
          approvalNodeKey: spec.withApproval ? 'subtree_approval' : null,
        },
      });

      let previous: Awaited<ReturnType<WorkflowModel['createNode']>> | null = null;
      for (const def of nodeDefs) {
        const next = await flow.createNode({ ...def, upstreamId: previous?.id ?? null }, { transaction });
        if (previous) {
          await previous.update({ downstreamId: next.id }, { transaction });
        }
        previous = next;
      }

      await flow.update({ enabled: true }, { transaction });
      return flow;
    });
  }

  private async resolveEligibleApprovers(
    approverIds: Array<number | string>,
    repositoryId: ID,
    policy: SubtreePolicy,
  ): Promise<Array<number | string>> {
    const valid: Array<number | string> = [];
    const requiredAction = policy === 'replace' ? 'subtreeReplace' : 'subtreeRun';
    for (const rawId of approverIds) {
      const user = await this.app.db.getRepository('users').findOne({ filterByTk: rawId, fields: ['id'] });
      if (!user) continue;
      const userId = getField<ID>(user, 'id');
      const roleMappings = await this.app.db.getRepository('rolesUsers').find({
        filter: { userId },
        fields: ['roleName'],
      });
      const roleNames = roleMappings
        .map((row: RecordLike) => getField<unknown>(row, 'roleName'))
        .filter((name): name is string => typeof name === 'string' && Boolean(name));
      if (!roleNames.length) continue;
      const canAccess = await hasRepositoryAccess({
        acl: this.app.acl,
        roles: roleNames,
        repositoryId,
        action: requiredAction,
      });
      if (canAccess && !valid.some((id) => String(id) === String(userId))) {
        valid.push(userId);
      }
    }
    return valid;
  }

  async enqueueRun(params: {
    configId: ID;
    policy: SubtreePolicy;
    push: boolean;
    expectedTargetSha?: string;
    triggeredById: ID | null;
  }): Promise<{
    runId: ID;
    status: string;
    executionMode: typeof SUBTREE_EXECUTION_MODE;
    approvalRequired: boolean;
    workflowKey: string;
  }> {
    if (!this.isAvailable()) {
      throw Object.assign(new Error('Git subtree workflow service is unavailable'), { status: 503 });
    }

    const { config } = await loadSubtreeConfigAndRepository(this.app.db, params.configId);
    const approvalRequired = requiresSubtreeApproval(config.approvalMode, params.policy);

    let resolvedApprovers: Array<number | string> = [];
    if (approvalRequired) {
      if (!config.approverIds.length) {
        throw Object.assign(new Error('At least one approver is required when subtree approval is enabled'), {
          status: 400,
        });
      }
      resolvedApprovers = await this.resolveEligibleApprovers(config.approverIds, config.repositoryId, params.policy);
      if (!resolvedApprovers.length) {
        throw Object.assign(new Error('No configured approver can access this repository'), { status: 400 });
      }
    }

    const { syncFlow, approvalFlow } = await this.provisionWorkflows();
    const selectedFlow = approvalRequired ? approvalFlow : syncFlow;
    if (!selectedFlow) {
      throw Object.assign(
        new Error(
          approvalRequired
            ? 'Manual workflow plugin is required for subtree approval gates'
            : 'Git subtree workflow is unavailable',
        ),
        { status: 503 },
      );
    }

    return this.runWithLock(`git-subtree:enqueue:${config.id}`, 15_000, 30_000, async () => {
      const runsRepo = this.app.db.getRepository('gitSubtreeRuns');
      const activeRun = await runsRepo.findOne({
        filter: {
          configId: config.id,
          status: { $in: ['queued', 'running', 'prepared', 'awaiting_approval', 'publishing'] },
        },
        sort: ['-id'],
      });
      if (activeRun) {
        return {
          runId: getField<ID>(activeRun, 'id'),
          status: getField<string>(activeRun, 'status'),
          executionMode: SUBTREE_EXECUTION_MODE,
          approvalRequired: Boolean(getField<boolean>(activeRun, 'approvalRequired')),
          workflowKey: String(getField<string>(activeRun, 'workflowKey') || selectedFlow.key),
        };
      }

      const created = await this.app.db.sequelize.transaction(async (transaction) => {
        const run = await runsRepo.create({
          values: {
            configId: config.id,
            policy: params.policy,
            executionMode: SUBTREE_EXECUTION_MODE,
            push: params.push,
            expectedTargetSha: params.expectedTargetSha || null,
            approvalRequired,
            approverIds: approvalRequired ? resolvedApprovers : null,
            workflowId: selectedFlow.id,
            workflowKey: selectedFlow.key,
            status: 'queued',
            startedAt: null,
            finishedAt: null,
            error: null,
            triggeredById: params.triggeredById,
          },
          transaction,
        });
        await this.app.db.getRepository('gitSubtreeConfigs').update({
          filterByTk: config.id,
          values: {
            lastStatus: 'queued',
            lastError: null,
          },
          transaction,
        });
        return run;
      });

      return {
        runId: getField<ID>(created, 'id'),
        status: 'queued',
        executionMode: SUBTREE_EXECUTION_MODE,
        approvalRequired,
        workflowKey: selectedFlow.key,
      };
    });
  }

  async executePrepare(
    runId: ID,
    executionId: ID,
    workflowId: ID,
    jobId: ID | null,
    signal?: AbortSignal,
  ): Promise<PrepareStageOutcome> {
    const runKey = `prepare:${runId}`;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) controller.abort();
    this.activeRuns.set(runKey, controller);

    try {
      const db = this.app.db;
      const isSqlite = db.sequelize.getDialect() === 'sqlite';
      const claimed = await db.sequelize.transaction(async (transaction) => {
        const runModel = await db.getCollection('gitSubtreeRuns').model.findOne({
          where: { id: runId },
          transaction,
          ...(isSqlite ? {} : { lock: transaction.LOCK.UPDATE }),
        });
        if (!runModel) return null;
        const storedWorkflowId = runModel.get('workflowId') as ID | null;
        if (storedWorkflowId != null && String(storedWorkflowId) !== String(workflowId)) {
          return null;
        }
        const status = String(runModel.get('status') || '');
        if (status === 'prepared' || status === 'awaiting_approval') {
          return { alreadyPrepared: true as const, runModel };
        }
        if (status !== 'queued') {
          return null;
        }
        const startedAt = new Date();
        await runModel.update(
          {
            status: 'running',
            startedAt,
            executionId,
            ...(jobId != null ? { prepareJobId: jobId } : {}),
          },
          { transaction },
        );
        await db.getRepository('gitSubtreeConfigs').update({
          filterByTk: runModel.get('configId') as ID,
          values: { lastStatus: 'running', lastError: null },
          transaction,
        });
        return { alreadyPrepared: false as const, runModel };
      });

      if (!claimed) {
        throw new Error(`Subtree run ${runId} is unavailable or already owned by another execution`);
      }

      const configId = claimed.runModel.get('configId') as ID;
      const { config, repo, account } = await loadSubtreeConfigAndRepository(db, configId);
      const repoName = String(repo.get('name') || config.repositoryId);
      const policy = claimed.runModel.get('policy') as SubtreePolicy;
      const push = claimed.runModel.get('push') !== false;
      const expectedTargetSha = (claimed.runModel.get('expectedTargetSha') as string | null) || undefined;
      const approvalRequired = Boolean(claimed.runModel.get('approvalRequired'));
      const rawApprovers = claimed.runModel.get('approverIds');
      const approverIds = Array.isArray(rawApprovers) ? (rawApprovers as Array<number | string>) : config.approverIds;
      const taskTitle = `Subtree ${policy}: ${repoName} (${config.sourceBranch} -> ${config.targetBranch})`;

      if (claimed.alreadyPrepared) {
        return {
          runId,
          configId: config.id,
          configName: config.name,
          repositoryId: config.repositoryId,
          repositoryName: repoName,
          sourceBranch: config.sourceBranch,
          sourcePrefixes: config.sourcePrefixes,
          targetBranch: config.targetBranch,
          policy,
          push,
          relationship: (claimed.runModel.get('relationship') as SubtreeRelationship) || 'fast-forward',
          sourceSha: String(claimed.runModel.get('sourceSha') || ''),
          splitSha: String(claimed.runModel.get('splitSha') || ''),
          targetBeforeSha: (claimed.runModel.get('targetBeforeSha') as string | null) ?? null,
          candidateAfterSha: String(claimed.runModel.get('candidateAfterSha') || ''),
          approvalRequired,
          approverIds,
          taskTitle,
        };
      }

      try {
        if (controller.signal.aborted) {
          throw new Error('Subtree preparation was aborted');
        }
        const { preview, candidateAfterSha } = await prepareSubtreeGitStage({
          app: this.app as unknown as Parameters<typeof prepareSubtreeGitStage>[0]['app'],
          config,
          repo,
          account,
          runId,
          policy,
          expectedTargetSha,
        });

        const nextStatus = approvalRequired ? 'awaiting_approval' : 'prepared';
        await db.sequelize.transaction(async (transaction) => {
          await db.getCollection('gitSubtreeRuns').model.update(
            {
              sourceSha: preview.sourceSha,
              splitSha: preview.splitSha,
              targetBeforeSha: preview.targetSha,
              candidateAfterSha,
              relationship: preview.relationship,
              status: nextStatus,
              error: null,
            },
            {
              where: { id: runId, executionId, status: 'running' },
              transaction,
            },
          );
          await db.getRepository('gitSubtreeConfigs').update({
            filterByTk: config.id,
            values: { lastStatus: nextStatus, lastError: null },
            transaction,
          });
        });

        return {
          runId,
          configId: config.id,
          configName: config.name,
          repositoryId: config.repositoryId,
          repositoryName: repoName,
          sourceBranch: config.sourceBranch,
          sourcePrefixes: config.sourcePrefixes,
          targetBranch: config.targetBranch,
          policy,
          push,
          relationship: preview.relationship,
          sourceSha: preview.sourceSha,
          splitSha: preview.splitSha,
          targetBeforeSha: preview.targetSha,
          candidateAfterSha,
          approvalRequired,
          approverIds,
          taskTitle,
        };
      } catch (error) {
        const safeError = redactError(error);
        const terminalStatus = /conflict/i.test(safeError.message) ? 'conflict' : 'failed';
        const finishedAt = new Date();
        await cleanupSubtreeRunRef({
          app: this.app as unknown as Parameters<typeof cleanupSubtreeRunRef>[0]['app'],
          repo,
          runId,
        });
        await db.getCollection('gitSubtreeRuns').model.update(
          {
            status: terminalStatus,
            finishedAt,
            error: safeError.message,
          },
          { where: { id: runId, status: ['running', 'queued'] } },
        );
        await db.getRepository('gitSubtreeConfigs').update({
          filterByTk: config.id,
          values: {
            lastRunAt: finishedAt,
            lastStatus: terminalStatus,
            lastError: safeError.message,
          },
        });
        throw error;
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.activeRuns.delete(runKey);
    }
  }

  private async verifyManualApproval(
    workflowId: ID,
    executionId: ID,
    approvalNodeKey: string,
    expectedCandidateSha: string,
    allowedApprovers: Array<number | string>,
    transaction: Transaction,
  ): Promise<ID> {
    const db = this.app.db;
    const manualNode = await db.getCollection('flow_nodes').model.findOne({
      where: { workflowId, key: approvalNodeKey, type: 'manual' },
      transaction,
    });
    if (!manualNode) {
      throw new Error('Subtree approval node is missing from workflow');
    }
    const manualNodeId = manualNode.get('id') as ID;
    const jobs = await db.getCollection('jobs').model.findAll({
      where: { executionId, nodeId: manualNodeId },
      transaction,
    });
    if (jobs.length !== 1 || Number(jobs[0].get('status')) !== JOB_STATUS.RESOLVED) {
      throw new Error('Subtree approval job has not been resolved');
    }
    const manualJobId = jobs[0].get('id') as ID;
    const tasks = await db.getCollection('workflowManualTasks').model.findAll({
      where: {
        executionId,
        workflowId,
        nodeId: manualNodeId,
        jobId: manualJobId,
        status: JOB_STATUS.RESOLVED,
      },
      transaction,
    });

    for (const task of tasks) {
      const taskUserId = task.get('userId') as ID;
      if (
        allowedApprovers.length > 0 &&
        !allowedApprovers.some((approverId) => String(approverId) === String(taskUserId))
      ) {
        continue;
      }
      const result = task.get('result');
      if (!isRecord(result) || result._ !== 'approve') continue;
      if (isRecord(result.subtree) && typeof result.subtree.candidateAfterSha === 'string') {
        if (result.subtree.candidateAfterSha !== expectedCandidateSha) {
          throw new Error('Approved subtree commit does not match the prepared commit');
        }
      }
      return taskUserId;
    }

    throw new Error('No authorized approver confirmed this subtree synchronization');
  }

  async executePublish(
    runId: ID,
    executionId: ID,
    workflowId: ID,
    jobId: ID | null,
    approvalNodeKey: string | null,
    signal?: AbortSignal,
  ): Promise<PublishStageOutcome> {
    const runKey = `publish:${runId}`;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) controller.abort();
    this.activeRuns.set(runKey, controller);

    try {
      const db = this.app.db;
      const isSqlite = db.sequelize.getDialect() === 'sqlite';

      const claimed = await db.sequelize.transaction(async (transaction) => {
        const runModel = await db.getCollection('gitSubtreeRuns').model.findOne({
          where: { id: runId },
          transaction,
          ...(isSqlite ? {} : { lock: transaction.LOCK.UPDATE }),
        });
        if (!runModel) return null;
        if (String(runModel.get('executionId')) !== String(executionId)) {
          return null;
        }
        const status = String(runModel.get('status') || '');
        if (status === 'success') {
          return { alreadyPublished: true as const, runModel };
        }
        if (status !== 'prepared' && status !== 'awaiting_approval') {
          return null;
        }

        const candidateAfterSha = String(runModel.get('candidateAfterSha') || '');
        if (!candidateAfterSha) {
          throw new Error('Subtree run has no prepared commit to publish');
        }

        const approvalRequired = Boolean(runModel.get('approvalRequired'));
        const effectiveApprovalKey = approvalNodeKey || (approvalRequired ? 'subtree_approval' : null);
        let approvedById: ID | null = null;
        if (effectiveApprovalKey) {
          const rawApprovers = runModel.get('approverIds');
          const allowedApprovers = Array.isArray(rawApprovers) ? (rawApprovers as Array<number | string>) : [];
          approvedById = await this.verifyManualApproval(
            workflowId,
            executionId,
            effectiveApprovalKey,
            candidateAfterSha,
            allowedApprovers,
            transaction,
          );
        }

        await runModel.update(
          {
            status: 'publishing',
            ...(jobId != null ? { publishJobId: jobId } : {}),
            ...(approvedById != null ? { approvedById, approvedAt: new Date() } : {}),
          },
          { transaction },
        );
        await db.getRepository('gitSubtreeConfigs').update({
          filterByTk: runModel.get('configId') as ID,
          values: { lastStatus: 'publishing', lastError: null },
          transaction,
        });
        return { alreadyPublished: false as const, runModel };
      });

      if (!claimed) {
        throw new Error(`Subtree run ${runId} is not ready for publication`);
      }

      const configId = claimed.runModel.get('configId') as ID;
      const { config, repo, account } = await loadSubtreeConfigAndRepository(db, configId);
      const policy = claimed.runModel.get('policy') as SubtreePolicy;
      const push = claimed.runModel.get('push') !== false;
      const splitSha = String(claimed.runModel.get('splitSha') || '');
      const targetBeforeSha = (claimed.runModel.get('targetBeforeSha') as string | null) ?? null;
      const candidateAfterSha = String(claimed.runModel.get('candidateAfterSha') || '');

      if (claimed.alreadyPublished) {
        return {
          runId,
          configId: config.id,
          targetBranch: config.targetBranch,
          policy,
          push,
          splitSha,
          targetBeforeSha,
          targetAfterSha: String(claimed.runModel.get('targetAfterSha') || candidateAfterSha),
        };
      }

      try {
        if (controller.signal.aborted) {
          throw new Error('Subtree publication was aborted');
        }
        const { targetAfterSha } = await publishSubtreeGitStage({
          app: this.app as unknown as Parameters<typeof publishSubtreeGitStage>[0]['app'],
          config,
          repo,
          account,
          runId,
          policy,
          push,
          targetBeforeSha,
          candidateAfterSha,
        });

        const finishedAt = new Date();
        await db.sequelize.transaction(async (transaction) => {
          await db.getCollection('gitSubtreeRuns').model.update(
            {
              targetAfterSha,
              status: 'success',
              finishedAt,
              output: `Updated ${config.targetBranch} using ${policy}${push ? ' (pushed)' : ' (local only)'}`,
              error: null,
            },
            {
              where: { id: runId, executionId, status: 'publishing' },
              transaction,
            },
          );
          await db.getRepository('gitSubtreeConfigs').update({
            filterByTk: config.id,
            values: {
              lastRunAt: finishedAt,
              lastSplitSha: splitSha,
              lastStatus: 'success',
              lastError: null,
            },
            transaction,
          });
        });

        return {
          runId,
          configId: config.id,
          targetBranch: config.targetBranch,
          policy,
          push,
          splitSha,
          targetBeforeSha,
          targetAfterSha,
        };
      } catch (error) {
        const safeError = redactError(error);
        const terminalStatus = /conflict|changed while awaiting/i.test(safeError.message) ? 'conflict' : 'failed';
        const finishedAt = new Date();
        await cleanupSubtreeRunRef({
          app: this.app as unknown as Parameters<typeof cleanupSubtreeRunRef>[0]['app'],
          repo,
          runId,
        });
        await db.getCollection('gitSubtreeRuns').model.update(
          {
            status: terminalStatus,
            finishedAt,
            error: safeError.message,
          },
          { where: { id: runId, executionId, status: 'publishing' } },
        );
        await db.getRepository('gitSubtreeConfigs').update({
          filterByTk: config.id,
          values: {
            lastRunAt: finishedAt,
            lastStatus: terminalStatus,
            lastError: safeError.message,
          },
        });
        throw error;
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.activeRuns.delete(runKey);
    }
  }

  async settleWorkflowJob(executionId: ID, jobId: ID, done: { status: number; result: unknown }): Promise<void> {
    if (!this.workflow || this.stopping) return;
    const workflow = this.workflow;
    await this.runWithLock(getExecutionLockKey(executionId), 15_000, 30_000, async () => {
      const execution = await workflow.db.getRepository('executions').findOne({ filterByTk: executionId });
      if (!execution) return;
      if (
        typeof workflow.abortExecutionIfExpired === 'function' &&
        (await workflow.abortExecutionIfExpired(execution))
      ) {
        return;
      }
      if (execution.status !== EXECUTION_STATUS.STARTED) return;
      const [updated] = await workflow.db
        .getCollection('jobs')
        .model.update(
          { status: done.status, result: done.result },
          { where: { id: jobId, executionId, status: JOB_STATUS.PENDING } },
        );
      if (updated !== 1) return;
      const savedJob = (await workflow.db.getRepository('jobs').findOne({ filterByTk: jobId })) as JobModel | null;
      if (savedJob && !this.stopping) {
        await workflow.resume(savedJob);
      }
    });
  }

  async onExecutionStatus(executionId: ID, status: number): Promise<void> {
    if (this.stopping || status === EXECUTION_STATUS.STARTED || status === EXECUTION_STATUS.RESOLVED) return;
    const db = this.app.db;
    if (!db.getCollection('gitSubtreeRuns')) return;
    const run = await db.getRepository('gitSubtreeRuns').findOne({ filter: { executionId } });
    if (!run) return;
    const runId = getField<ID>(run, 'id');
    const currentStatus = getField<string>(run, 'status');
    if (['success', 'conflict', 'rejected', 'canceled', 'failed'].includes(currentStatus)) {
      return;
    }

    const nextStatus =
      status === EXECUTION_STATUS.REJECTED
        ? 'rejected'
        : status === EXECUTION_STATUS.CANCELED || status === EXECUTION_STATUS.ABORTED
          ? 'canceled'
          : 'failed';
    const message =
      nextStatus === 'rejected'
        ? 'Subtree sync was rejected during approval'
        : nextStatus === 'canceled'
          ? 'Subtree sync was canceled'
          : 'Subtree workflow execution ended with an error';
    const finishedAt = new Date();
    const configId = getField<ID>(run, 'configId');

    const config = await db.getRepository('gitSubtreeConfigs').findOne({ filterByTk: configId });
    const repo = config
      ? await db.getRepository('gitRepositories').findOne({ filterByTk: getField<ID>(config, 'repositoryId') })
      : null;
    if (repo) {
      await cleanupSubtreeRunRef({
        app: this.app as unknown as Parameters<typeof cleanupSubtreeRunRef>[0]['app'],
        repo: repo as RecordLike,
        runId,
      });
    }

    const [changed] = await db.getCollection('gitSubtreeRuns').model.update(
      {
        status: nextStatus,
        finishedAt,
        error: message,
      },
      {
        where: {
          id: runId,
          status: ['queued', 'running', 'prepared', 'awaiting_approval', 'publishing'],
        },
      },
    );
    if (changed !== 1) return;

    await db.getRepository('gitSubtreeConfigs').update({
      filterByTk: configId,
      values: {
        lastRunAt: finishedAt,
        lastStatus: nextStatus,
        lastError: message,
      },
    });
  }

  async cancelRun(runId: ID, actorId: ID): Promise<void> {
    const db = this.app.db;
    const run = await db.getRepository('gitSubtreeRuns').findOne({ filterByTk: runId });
    if (!run) {
      throw Object.assign(new Error('Subtree run not found'), { status: 404 });
    }
    const status = getField<string>(run, 'status');
    if (!['queued', 'awaiting_approval'].includes(status)) {
      throw Object.assign(new Error('Only queued or awaiting-approval subtree runs can be canceled'), { status: 409 });
    }
    const executionId = getField<ID | null>(run, 'executionId');
    const configId = getField<ID>(run, 'configId');
    const finishedAt = new Date();
    const errorMessage = `Subtree sync canceled by user ${String(actorId)}`;

    const [updated] = await db.getCollection('gitSubtreeRuns').model.update(
      {
        status: 'canceled',
        finishedAt,
        error: errorMessage,
      },
      { where: { id: runId, status: ['queued', 'awaiting_approval'] } },
    );
    if (updated !== 1) {
      throw Object.assign(new Error('Subtree run state changed; refresh and retry'), { status: 409 });
    }

    await db.getRepository('gitSubtreeConfigs').update({
      filterByTk: configId,
      values: {
        lastRunAt: finishedAt,
        lastStatus: 'canceled',
        lastError: errorMessage,
      },
    });

    if (executionId != null && db.getCollection('executions')) {
      await db
        .getCollection('executions')
        .model.update(
          { status: EXECUTION_STATUS.CANCELED },
          { where: { id: executionId, status: [null, EXECUTION_STATUS.STARTED] } },
        );
      if (db.getCollection('workflowManualTasks')) {
        await db
          .getCollection('workflowManualTasks')
          .model.update({ status: JOB_STATUS.CANCELED }, { where: { executionId, status: JOB_STATUS.PENDING } });
      }
    }

    const config = await db.getRepository('gitSubtreeConfigs').findOne({ filterByTk: configId });
    const repo = config
      ? await db.getRepository('gitRepositories').findOne({ filterByTk: getField<ID>(config, 'repositoryId') })
      : null;
    if (repo) {
      await cleanupSubtreeRunRef({
        app: this.app as unknown as Parameters<typeof cleanupSubtreeRunRef>[0]['app'],
        repo: repo as RecordLike,
        runId,
      });
    }
  }

  async reconcile(): Promise<void> {
    if (!this.workflow || this.stopping) return;
    if (typeof this.workflow.serving === 'function' && !this.workflow.serving()) return;
    if (!this.app.db.getCollection('gitSubtreeRuns') || !this.app.db.getCollection('workflows')) return;

    await this.runWithLock('git-subtree:reconcile', 5_000, 60_000, async () => {
      const db = this.app.db;
      const workflow = this.workflow;
      if (!workflow) return;

      const activeRuns = await db.getRepository('gitSubtreeRuns').find({
        filter: {
          executionMode: SUBTREE_EXECUTION_MODE,
          status: { $in: ['queued', 'running', 'prepared', 'awaiting_approval', 'publishing'] },
        },
        sort: ['id'],
        limit: 100,
      });

      const now = Date.now();
      for (const run of activeRuns) {
        const runId = getField<ID>(run, 'id');
        const status = getField<string>(run, 'status');
        const executionId = getField<ID | null>(run, 'executionId');
        const workflowKey = getField<string | null>(run, 'workflowKey') || GIT_SUBTREE_WORKFLOW_KEY;
        const createdAt = getField<Date | string | null>(run, 'createdAt');
        const updatedAt = getField<Date | string | null>(run, 'updatedAt');
        const createdMs = createdAt ? new Date(createdAt).getTime() : now;
        const updatedMs = updatedAt ? new Date(updatedAt).getTime() : createdMs;

        // 1. Queued run whose collection trigger missed creating an execution
        if (status === 'queued' && executionId == null && now - createdMs >= DISPATCH_GRACE_MS) {
          const flow = (await db.getRepository('workflows').findOne({
            filter: { key: workflowKey, enabled: true },
            sort: ['-id'],
          })) as WorkflowModel | null;
          if (flow && typeof workflow.execute === 'function') {
            const plain =
              typeof (run as { toJSON?: () => unknown }).toJSON === 'function'
                ? (run as { toJSON: () => unknown }).toJSON()
                : { id: runId };
            await workflow
              .execute(flow, { data: plain }, { force: true, eventKey: `git-subtree:${String(runId)}` })
              .catch(() => undefined);
          }
          continue;
        }

        if (executionId != null && db.getCollection('executions')) {
          const execution = await db.getRepository('executions').findOne({ filterByTk: executionId });
          if (!execution) continue;
          const execStatus = getField<number | null>(execution, 'status');

          // 2. Execution stuck in QUEUEING
          if (execStatus === null && typeof workflow.start === 'function') {
            await workflow.start(execution as Parameters<WorkflowPlugin['start']>[0]).catch(() => undefined);
            continue;
          }

          // 3. Execution already reached terminal negative state while domain row missed afterUpdate
          if (typeof execStatus === 'number' && execStatus < 0) {
            await this.onExecutionStatus(executionId, execStatus);
            continue;
          }

          // 4. Orphaned PENDING prepare/publish job whose domain stage already finished before process exit
          if (execStatus === EXECUTION_STATUS.STARTED) {
            const prepareJobId = getField<ID | null>(run, 'prepareJobId');
            if ((status === 'prepared' || status === 'awaiting_approval') && prepareJobId != null) {
              const job = await db.getRepository('jobs').findOne({ filterByTk: prepareJobId });
              if (job && Number(getField<number>(job, 'status')) === JOB_STATUS.PENDING) {
                const outcome = await this.executePrepare(
                  runId,
                  executionId,
                  getField<ID>(execution, 'workflowId'),
                  prepareJobId,
                );
                await this.settleWorkflowJob(executionId, prepareJobId, {
                  status: JOB_STATUS.RESOLVED,
                  result: outcome,
                });
                continue;
              }
            }

            const publishJobId = getField<ID | null>(run, 'publishJobId');
            if (status === 'success' && publishJobId != null) {
              const job = await db.getRepository('jobs').findOne({ filterByTk: publishJobId });
              if (job && Number(getField<number>(job, 'status')) === JOB_STATUS.PENDING) {
                await this.settleWorkflowJob(executionId, publishJobId, {
                  status: JOB_STATUS.RESOLVED,
                  result: { runId },
                });
                continue;
              }
            }
          }
        }

        // 5. Worker crashed mid-step and step exceeded stale threshold
        if (
          (status === 'running' || status === 'publishing') &&
          !this.activeRuns.has(`prepare:${runId}`) &&
          !this.activeRuns.has(`publish:${runId}`) &&
          now - updatedMs >= STEP_STALE_MS
        ) {
          const finishedAt = new Date();
          const errorMessage = 'Subtree workflow worker stopped before completing step';
          await db
            .getCollection('gitSubtreeRuns')
            .model.update({ status: 'failed', finishedAt, error: errorMessage }, { where: { id: runId, status } });
          await db.getRepository('gitSubtreeConfigs').update({
            filterByTk: getField<ID>(run, 'configId'),
            values: { lastRunAt: finishedAt, lastStatus: 'failed', lastError: errorMessage },
          });
          const pendingJobId =
            status === 'running' ? getField<ID | null>(run, 'prepareJobId') : getField<ID | null>(run, 'publishJobId');
          if (executionId != null && pendingJobId != null) {
            await this.settleWorkflowJob(executionId, pendingJobId, {
              status: JOB_STATUS.ERROR,
              result: { runId, error: errorMessage },
            });
          }
        }
      }
    });
  }

  private async listManagedWorkflowRows(
    db: Database,
    options?: { workflowKeys?: string[]; transaction?: Transaction },
  ): Promise<Array<{ id: ID; key: string }>> {
    if (!db.getCollection('workflows')) return [];
    const workflows = await db.getRepository('workflows').find({
      ...(options?.workflowKeys?.length ? { filter: { key: options.workflowKeys } } : {}),
      fields: ['id', 'key', 'config', 'options'],
      transaction: options?.transaction,
    });
    return workflows
      .filter((item: RecordLike) => {
        const key = getField<unknown>(item, 'key');
        return (
          typeof key === 'string' &&
          Boolean(key) &&
          isManagedSubtreeWorkflow({
            key,
            config: getField<unknown>(item, 'config'),
            options: getField<unknown>(item, 'options'),
          })
        );
      })
      .map((item: RecordLike) => ({ id: getField<ID>(item, 'id'), key: String(getField<string>(item, 'key')) }));
  }

  async getApprovalDetail(
    ctx: Context,
    taskId: ID,
    options?: { includeCompleted?: boolean },
  ): Promise<SubtreeApprovalRecord | null> {
    const userId = ctx.state?.currentUser?.id as ID | undefined;
    if (userId == null || !ctx.db.getCollection('workflowManualTasks')) return null;

    const task = await ctx.db.getRepository('workflowManualTasks').findOne({ filterByTk: taskId });
    if (!task || String(getField<ID>(task, 'userId')) !== String(userId)) return null;

    const includeCompleted = options?.includeCompleted === true;
    const taskStatus = Number(getField<number>(task, 'status'));
    if (!includeCompleted && taskStatus !== JOB_STATUS.PENDING) return null;

    const executionId = getField<ID>(task, 'executionId');
    const run = await ctx.db.getRepository('gitSubtreeRuns').findOne({ filter: { executionId } });
    if (!run) return null;

    const configId = getField<ID>(run, 'configId');
    const configRecord = await ctx.db.getRepository('gitSubtreeConfigs').findOne({ filterByTk: configId });
    if (!configRecord) return null;
    const config = recordToConfig(configRecord as RecordLike);

    const roles = Array.isArray(ctx.state?.currentRoles)
      ? ctx.state.currentRoles.filter((role: unknown): role is string => typeof role === 'string')
      : [];
    const policy = getField<SubtreePolicy>(run, 'policy');
    const requiredAction = policy === 'replace' ? 'subtreeReplace' : 'subtreeRun';
    const canAccess = await hasRepositoryAccess({
      acl: ctx.app.acl,
      roles,
      repositoryId: config.repositoryId,
      action: requiredAction,
    });
    if (!canAccess) return null;

    const repo = await ctx.db.getRepository('gitRepositories').findOne({ filterByTk: config.repositoryId });
    const execution = await ctx.db.getRepository('executions').findOne({ filterByTk: executionId });
    if (!repo || !execution) return null;

    const runStatus = String(getField<string>(run, 'status') || '');
    const execStatus = Number(getField<number>(execution, 'status'));
    const isPending =
      taskStatus === JOB_STATUS.PENDING && execStatus === EXECUTION_STATUS.STARTED && runStatus === 'awaiting_approval';
    if (!includeCompleted && !isPending) return null;

    return {
      id: getField<ID>(task, 'id'),
      runId: getField<ID>(run, 'id'),
      configId: config.id,
      configName: config.name,
      repositoryId: config.repositoryId,
      repositoryName: String(getField<string>(repo, 'name') || config.repositoryId),
      sourceBranch: config.sourceBranch,
      sourcePrefixes: config.sourcePrefixes,
      targetBranch: config.targetBranch,
      policy,
      push: getField<boolean>(run, 'push') !== false,
      relationship: String(getField<string>(run, 'relationship') || ''),
      sourceSha: String(getField<string>(run, 'sourceSha') || ''),
      splitSha: String(getField<string>(run, 'splitSha') || ''),
      targetBeforeSha: (getField<string | null>(run, 'targetBeforeSha') as string | null) ?? null,
      candidateAfterSha: String(getField<string>(run, 'candidateAfterSha') || ''),
      runStatus,
      executionId,
      title: String(getField<string>(task, 'title') || `Subtree approval #${String(getField<ID>(run, 'id'))}`),
      status: isPending ? 0 : taskStatus !== 0 ? taskStatus : execStatus,
      pending: isPending,
      decision: isPending ? null : inferApprovalDecision(getField<unknown>(task, 'result'), runStatus),
    };
  }

  async listApprovals(
    ctx: Context,
    options?: { status?: string; workflowKey?: string; configId?: ID },
  ): Promise<SubtreeApprovalRecord[]> {
    const userId = ctx.state?.currentUser?.id as ID | undefined;
    if (userId == null || !ctx.db.getCollection('workflowManualTasks')) return [];

    const mode = options?.status === 'completed' ? 'completed' : options?.status === 'all' ? 'all' : 'pending';
    const workflowKey =
      typeof options?.workflowKey === 'string' && options.workflowKey.trim() ? options.workflowKey : '';

    const managed = await this.listManagedWorkflowRows(
      ctx.db,
      workflowKey ? { workflowKeys: [workflowKey] } : undefined,
    );
    if (!managed.length) return [];

    const tasks = await ctx.db.getRepository('workflowManualTasks').find({
      filter: {
        userId,
        workflowId: managed.map((item) => item.id),
        ...(mode === 'pending' ? { status: 0 } : {}),
      },
      sort: ['-id'],
      limit: 200,
    });

    const rows: SubtreeApprovalRecord[] = [];
    for (const task of tasks) {
      const detail = await this.getApprovalDetail(ctx, getField<ID>(task, 'id'), {
        includeCompleted: mode !== 'pending',
      });
      if (!detail) continue;
      if (mode === 'completed' && detail.pending) continue;
      if (options?.configId != null && String(detail.configId) !== String(options.configId)) continue;
      rows.push(detail);
    }
    return rows;
  }

  async collectApprovalTaskStats(options: {
    userIds?: number[];
    workflowKeys?: string[];
    transaction?: Transaction;
  }): Promise<TaskStatsRow[]> {
    const db = this.app.db;
    if (!db.getCollection('workflowManualTasks') || !db.getCollection('executions')) return [];
    const managedWorkflows = await this.listManagedWorkflowRows(db, {
      workflowKeys: options.workflowKeys,
      transaction: options.transaction,
    });
    if (!managedWorkflows.length) return [];

    const keyByWorkflowId = new Map<string, string>(managedWorkflows.map((item) => [String(item.id), item.key]));
    const tasks = await db.getRepository('workflowManualTasks').find({
      filter: {
        workflowId: managedWorkflows.map((item) => item.id),
        ...(options.userIds?.length ? { userId: options.userIds } : {}),
      },
      fields: ['id', 'userId', 'workflowId', 'executionId', 'status'],
      transaction: options.transaction,
    });
    if (!tasks.length) return [];

    const executionIds = Array.from(
      new Set(tasks.map((task: RecordLike) => getField<ID>(task, 'executionId')).filter((id) => id != null)),
    );
    const executions = executionIds.length
      ? await db.getRepository('executions').find({
          filter: { id: executionIds },
          fields: ['id', 'status'],
          transaction: options.transaction,
        })
      : [];
    const executionStatusById = new Map<string, number>(
      executions.map((execution: RecordLike) => [
        String(getField<ID>(execution, 'id')),
        Number(getField<number>(execution, 'status')),
      ]),
    );

    const statsMap = new Map<string, TaskStatsRow>();
    for (const task of tasks) {
      const userId = Number(getField<ID>(task, 'userId'));
      const workflowKey = keyByWorkflowId.get(String(getField<ID>(task, 'workflowId')));
      if (!Number.isFinite(userId) || userId <= 0 || !workflowKey) continue;
      const mapKey = `${userId}\0${workflowKey}`;
      const current = statsMap.get(mapKey) ?? {
        userId,
        workflowKey,
        type: GIT_SUBTREE_APPROVAL_TASK_TYPE,
        pending: 0,
        all: 0,
      };
      current.all += 1;
      if (
        Number(getField<number>(task, 'status')) === JOB_STATUS.PENDING &&
        executionStatusById.get(String(getField<ID>(task, 'executionId'))) === EXECUTION_STATUS.STARTED
      ) {
        current.pending += 1;
      }
      statsMap.set(mapKey, current);
    }
    return Array.from(statsMap.values());
  }

  private async rewriteTaskStatsResponse(ctx: Context, next: Next): Promise<void> {
    await next();
    const resource = ctx.action?.resourceName;
    const action = ctx.action?.actionName;
    if (action !== 'listMine' || (resource !== 'userWorkflowTasks' && resource !== 'userWorkflowTaskStats')) {
      return;
    }
    const userId = Number(ctx.state?.currentUser?.id);
    if (!Number.isFinite(userId) || userId <= 0 || !isRecord(ctx.body) || !Array.isArray(ctx.body.rows)) {
      return;
    }

    const managedWorkflows = await this.listManagedWorkflowRows(ctx.db);
    if (!managedWorkflows.length) return;
    const managedKeys = new Set(managedWorkflows.map((item) => item.key));

    if (resource === 'userWorkflowTaskStats') {
      const requestedType = ctx.action.params?.type;
      if (requestedType === MANUAL_TASK_TYPE) {
        ctx.body.rows = ctx.body.rows.filter(
          (row: unknown) => !isRecord(row) || typeof row.workflowKey !== 'string' || !managedKeys.has(row.workflowKey),
        );
        return;
      }
      if (requestedType === GIT_SUBTREE_APPROVAL_TASK_TYPE) {
        const approvalRows = (await this.collectApprovalTaskStats({ userIds: [userId] })).filter((row) => row.all > 0);
        if (!approvalRows.length) {
          ctx.body.rows = [];
          return;
        }
        const workflows = await ctx.db.getRepository('workflows').find({
          filter: { key: approvalRows.map((row) => row.workflowKey), current: true },
          fields: ['key', 'title'],
        });
        const titleByKey = new Map<string, string>(
          workflows.map((item: RecordLike) => [
            String(getField<string>(item, 'key')),
            String(getField<string>(item, 'title') ?? getField<string>(item, 'key')),
          ]),
        );
        ctx.body.rows = approvalRows.map((row) => ({
          workflowKey: row.workflowKey,
          title: titleByKey.get(row.workflowKey) ?? row.workflowKey,
          stats: { pending: row.pending, all: row.all },
        }));
      }
      return;
    }

    const approvalRows = await this.collectApprovalTaskStats({ userIds: [userId] });
    const totals = approvalRows.reduce((acc, row) => ({ pending: acc.pending + row.pending, all: acc.all + row.all }), {
      pending: 0,
      all: 0,
    });

    let manualOverlap = { pending: 0, all: 0 };
    if (ctx.db.getCollection('userWorkflowTaskStats')) {
      const overlapRows = await ctx.db.getRepository('userWorkflowTaskStats').find({
        filter: { userId, type: MANUAL_TASK_TYPE, workflowKey: Array.from(managedKeys) },
        fields: ['pending', 'all'],
      });
      manualOverlap = overlapRows.reduce(
        (acc: { pending: number; all: number }, row: RecordLike) => ({
          pending: acc.pending + (Number(getField<number>(row, 'pending')) || 0),
          all: acc.all + (Number(getField<number>(row, 'all')) || 0),
        }),
        { pending: 0, all: 0 },
      );
    }

    const nextRows = (ctx.body.rows as Array<Record<string, unknown>>)
      .map((row) => {
        const plain =
          typeof (row as { toJSON?: () => Record<string, unknown> }).toJSON === 'function'
            ? (row as { toJSON: () => Record<string, unknown> }).toJSON()
            : row;
        if (plain.type === GIT_SUBTREE_APPROVAL_TASK_TYPE) return null;
        if (plain.type === MANUAL_TASK_TYPE && isRecord(plain.stats)) {
          return {
            ...plain,
            stats: {
              ...plain.stats,
              pending: Math.max(0, (Number(plain.stats.pending) || 0) - manualOverlap.pending),
              all: Math.max(0, (Number(plain.stats.all) || 0) - manualOverlap.all),
            },
          };
        }
        return plain;
      })
      .filter((row): row is Record<string, unknown> => row !== null);

    if (typeFilterIncludes(ctx.action.params?.filter, GIT_SUBTREE_APPROVAL_TASK_TYPE)) {
      nextRows.push({
        userId,
        type: GIT_SUBTREE_APPROVAL_TASK_TYPE,
        stats: totals,
      });
    }
    ctx.body.rows = nextRows;
    ctx.body.count = nextRows.length;
  }
}
