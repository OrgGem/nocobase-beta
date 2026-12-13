// SPDX-License-Identifier: Apache-2.0

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { Context } from '@nocobase/actions';
import type { Model, Transaction } from '@nocobase/database';
import { Op } from 'sequelize';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  abortExecution,
  EXECUTION_REASON,
  EXECUTION_STATUS,
  getExecutionLockKey,
  isLockAcquireError,
  JOB_STATUS,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import { Plugin } from '@nocobase/server';
import type {
  DocumentUnderstandingDomainService,
  DomainExecutionOutcome,
  DuOperationState,
  ManagedWorkflowRevisionInfo,
  WaitState,
  WorkflowDispatchResult,
  WorkflowQueueAdapter,
  WorkflowQueueStatus,
  WorkflowTypeRuntimeSummary,
} from './domain-types';
import { guardManagedDuWorkflowActions, isManagedDuWorkflowRecord } from './guards';
import {
  abortHitlTasksByExecution,
  collectHitlTaskStats,
  DU_HITL_TASK_TYPE,
  ensureHitlTasksForOperation,
  getMyHitlTaskDetail,
  HITL_TASKS_COLLECTION,
  listMyHitlTasks,
  settleHitlTasksForOperation,
  submitMyHitlTask,
} from './hitl-tasks';
import {
  DuOpExecuteInstruction,
  DuOpFinalizeInstruction,
  DuOpHitlInstruction,
  DuOpPrepareInstruction,
  DuPipeFinalizeInstruction,
  DuPipePrepareInstruction,
  DuPipeStepInstruction,
  executeAndSettleOpStep,
  executeAndSettlePipeStep,
  resolveDomainService,
  resumeSavedJob,
  settleHitlResumeExecution,
  settleParentPipelineStepsForChildOperation,
  settlePendingWorkflowJob,
  STEP_LEASE_MS,
  upsertCheckpoint,
  type BackgroundWorkTracker,
} from './instructions';
import {
  assertSafeOperationWorkflow,
  assertSafePipelineWorkflow,
  listWorkflowKeysForType,
  provisionDedicatedWorkflow as provisionDedicatedWorkflowInDb,
  setupWorkflows,
  type ID,
} from './provision';
import {
  DU_WORKFLOW_TYPE_IDS,
  DU_WORKFLOW_TYPE_SPECS,
  getDefaultWorkflowKeyForType,
  isDuWorkflowType,
  resolveEffectiveWorkflowTypeLimits,
  WORKFLOW_MARKER,
  WORKFLOW_OP_KEY,
  WORKFLOW_PIPE_KEY,
  type DuWorkflowType,
  type WorkflowTypeLimit,
} from './templates';

const CHECKPOINTS_COLLECTION = 'doc_understanding_checkpoints';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPlain<T>(row: unknown): T {
  if (row && typeof row === 'object' && typeof (row as { toJSON?: () => T }).toJSON === 'function') {
    return (row as { toJSON: () => T }).toJSON();
  }
  return row as T;
}

function validTaskId(value: unknown): value is ID {
  return (
    (typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  );
}

export class PluginWorkflowDocumentUnderstandingServer extends Plugin implements WorkflowQueueAdapter {
  private timer: NodeJS.Timeout | null = null;
  private reconciliation?: Promise<void>;
  private stopping = false;
  private activeWork = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  private admissionLockStore = new AsyncLocalStorage<Set<string>>();

  async beforeLoad() {
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });
  }

  private workflowPlugin(): WorkflowPlugin | undefined {
    return (this.app.pm?.get?.('workflow') || this.app.pm?.get?.('@nocobase/plugin-workflow')) as
      | WorkflowPlugin
      | undefined;
  }

  private tryGetDomainService(): DocumentUnderstandingDomainService | undefined {
    try {
      return resolveDomainService(this.app);
    } catch {
      return undefined;
    }
  }

  private domainCollectionsReady(): boolean {
    return [
      'workflows',
      'flow_nodes',
      'executions',
      'jobs',
      'doc_understanding_operations',
      'doc_understanding_jobs',
      'doc_understanding_checkpoints',
      HITL_TASKS_COLLECTION,
    ].every((name) => Boolean(this.db.getCollection(name)));
  }

  private trackBackgroundWork: BackgroundWorkTracker = (key, work, parentSignal) => {
    if (this.stopping || this.activeWork.has(key)) return;
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    if (parentSignal?.aborted) controller.abort();

    const promise = new Promise<void>((resolve) => {
      setImmediate(resolve);
    })
      .then(() => {
        if (controller.signal.aborted || this.stopping) return;
        return work(controller.signal);
      })
      .catch((err: unknown) => {
        this.app.logger.error(`Document Understanding background work "${key}" failed`, err);
      })
      .finally(() => {
        parentSignal?.removeEventListener('abort', onParentAbort);
        this.activeWork.delete(key);
      });

    this.activeWork.set(key, { controller, promise });
  };

  private abortActiveByPrefix(prefix: string): void {
    for (const [key, entry] of this.activeWork.entries()) {
      if (key === prefix || key.startsWith(prefix)) {
        entry.controller.abort();
      }
    }
  }

  private async getRevisionInfo(
    workflowKey: string,
    assertSafe: (app: typeof this.app, id: string | number) => Promise<boolean>,
  ): Promise<ManagedWorkflowRevisionInfo | null> {
    if (!this.domainCollectionsReady()) return null;
    const revisions = await this.db.getRepository('workflows').find({
      filter: { key: workflowKey, enabled: true },
      sort: ['-id'],
    });
    if (revisions.length !== 1) return null;
    const rev = revisions[0];
    const safe = await assertSafe(this.app, rev.id);
    return {
      id: rev.id,
      key: rev.key,
      enabled: Boolean(rev.enabled),
      safe,
    };
  }

  private async getEffectiveLimits(): Promise<Record<DuWorkflowType, WorkflowTypeLimit>> {
    try {
      const svc = this.tryGetDomainService();
      if (svc) {
        const cfg = await svc.getConfig();
        return resolveEffectiveWorkflowTypeLimits(cfg.workflowTypeLimits);
      }
      if (this.db.getCollection('doc_understanding_config')) {
        const row = await this.db.getRepository('doc_understanding_config').findOne();
        const plain = row ? toPlain<{ workflowTypeLimits?: unknown }>(row) : null;
        return resolveEffectiveWorkflowTypeLimits(plain?.workflowTypeLimits);
      }
    } catch {
      // Fall back to canonical defaults
    }
    return resolveEffectiveWorkflowTypeLimits();
  }

  private async collectManagedWorkflowKeys(): Promise<{
    allKeys: string[];
    operationKeys: Set<string>;
    pipelineKeys: Set<string>;
  }> {
    const operationKeys = new Set<string>([WORKFLOW_OP_KEY]);
    const pipelineKeys = new Set<string>([WORKFLOW_PIPE_KEY]);
    if (!this.db.getCollection('workflows')) {
      return { allKeys: [WORKFLOW_OP_KEY, WORKFLOW_PIPE_KEY], operationKeys, pipelineKeys };
    }
    const rows = await this.db.getRepository('workflows').find({
      fields: ['id', 'key', 'options'],
      appends: [],
    });
    for (const row of rows) {
      if (!isManagedDuWorkflowRecord(row)) continue;
      const key = String(row.key || '');
      if (!key) continue;
      const options: unknown = row.options;
      const marker = isRecord(options) ? options[WORKFLOW_MARKER] : null;
      if (key === WORKFLOW_PIPE_KEY || (isRecord(marker) && marker.kind === 'pipeline')) {
        pipelineKeys.add(key);
      } else {
        operationKeys.add(key);
      }
    }
    return {
      allKeys: Array.from(new Set([...operationKeys, ...pipelineKeys])),
      operationKeys,
      pipelineKeys,
    };
  }

  private async countRuntimeByWorkflowType(
    workflowType: DuWorkflowType,
    pipelineKeys?: Set<string>,
  ): Promise<{ activeRuns: number; queuedRuns: number }> {
    if (!this.domainCollectionsReady()) return { activeRuns: 0, queuedRuns: 0 };
    const pipeKeySet = pipelineKeys ?? (await this.collectManagedWorkflowKeys()).pipelineKeys;

    const [opRows, jobRows] = await Promise.all([
      this.db.getRepository('doc_understanding_operations').find({
        filter: {
          workflowType,
          state: { $in: ['ACCEPTED', 'QUEUED', 'RUNNING'] },
        },
        fields: ['id', 'state', 'executionId', 'submission'],
      }),
      this.db.getRepository('doc_understanding_jobs').find({
        filter: {
          workflowType,
          status: { $in: ['queued', 'pending', 'running', 'polling'] },
        },
        fields: ['id', 'status', 'executionId', 'workflowKey'],
      }),
    ]);

    let activeRuns = 0;
    let queuedRuns = 0;

    for (const row of opRows) {
      const plain = toPlain<{ state?: string; executionId?: string | null; submission?: Record<string, unknown> }>(row);
      if (plain.submission && plain.submission._parentJobId != null) continue;
      if (
        plain.state === 'ACCEPTED' ||
        plain.state === 'RUNNING' ||
        (plain.state === 'QUEUED' && plain.executionId != null)
      ) {
        activeRuns += 1;
      } else if (plain.state === 'QUEUED' && plain.executionId == null) {
        queuedRuns += 1;
      }
    }

    for (const row of jobRows) {
      const plain = toPlain<{ status?: string; executionId?: string | null; workflowKey?: string | null }>(row);
      if (!plain.workflowKey || !pipeKeySet.has(plain.workflowKey)) continue;
      if (plain.status === 'pending' || plain.status === 'running' || plain.status === 'polling') {
        activeRuns += 1;
      } else if (plain.status === 'queued' && plain.executionId == null) {
        queuedRuns += 1;
      }
    }

    return { activeRuns, queuedRuns };
  }

  async runWithAdmissionLock<T>(workflowType: DuWorkflowType, fn: () => Promise<T>): Promise<T> {
    const held = this.admissionLockStore.getStore();
    if (held?.has(workflowType)) {
      return fn();
    }
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        const lock = await this.app.lockManager.tryAcquire(`du-admission:${workflowType}`, 30_000);
        return await lock.runExclusive(() => {
          const nextHeld = new Set(held || []);
          nextHeld.add(workflowType);
          return this.admissionLockStore.run(nextHeld, fn);
        }, 30_000);
      } catch (err) {
        if (isLockAcquireError(err) && attempt < 49) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          continue;
        }
        throw err;
      }
    }
    throw new Error(`Failed to acquire admission lock for workflow type "${workflowType}"`);
  }

  /* ─── WorkflowQueueAdapter Implementation ───────────────────────── */

  async getStatus(): Promise<WorkflowQueueStatus> {
    const wf = this.workflowPlugin();
    if (!wf || !this.domainCollectionsReady()) {
      return {
        available: false,
        pluginEnabled: true,
        operationWorkflow: null,
        pipelineWorkflow: null,
        typeWorkflows: [],
      };
    }
    const [operationWorkflow, pipelineWorkflow, limits, managedSets] = await Promise.all([
      this.getRevisionInfo(WORKFLOW_OP_KEY, assertSafeOperationWorkflow),
      this.getRevisionInfo(WORKFLOW_PIPE_KEY, assertSafePipelineWorkflow),
      this.getEffectiveLimits(),
      this.collectManagedWorkflowKeys(),
    ]);
    const available = Boolean(
      operationWorkflow?.enabled && operationWorkflow.safe && pipelineWorkflow?.enabled && pipelineWorkflow.safe,
    );

    const typeWorkflows: WorkflowTypeRuntimeSummary[] = await Promise.all(
      DU_WORKFLOW_TYPE_SPECS.map(async (spec) => {
        const assertFn = spec.kind === 'pipeline' ? assertSafePipelineWorkflow : assertSafeOperationWorkflow;
        const [rev, workflowKeys, counts] = await Promise.all([
          this.getRevisionInfo(spec.defaultWorkflowKey, assertFn),
          listWorkflowKeysForType(this.app, spec.workflowType),
          this.countRuntimeByWorkflowType(spec.workflowType, managedSets.pipelineKeys),
        ]);
        const limit = limits[spec.workflowType];
        return {
          workflowType: spec.workflowType,
          kind: spec.kind,
          title: spec.title,
          defaultWorkflowKey: spec.defaultWorkflowKey,
          workflowId: rev?.id ?? null,
          enabled: Boolean(rev?.enabled),
          safe: Boolean(rev?.safe),
          workflowCount: workflowKeys.length,
          workflowKeys,
          activeRuns: counts.activeRuns,
          queuedRuns: counts.queuedRuns,
          maxConcurrency: limit.maxConcurrency,
          maxWorkflows: limit.maxWorkflows,
        };
      }),
    );

    return {
      available,
      pluginEnabled: true,
      operationWorkflow,
      pipelineWorkflow,
      typeWorkflows,
    };
  }

  async setup(): Promise<WorkflowQueueStatus> {
    const wf = this.workflowPlugin();
    if (!wf || !this.domainCollectionsReady()) {
      throw new Error('Workflow plugin or Document Understanding collections are not ready');
    }
    await setupWorkflows(this.app, wf);
    return this.getStatus();
  }

  async prepareOperationDispatch(options?: {
    workflowType?: DuWorkflowType;
    workflowKey?: string | null;
    bypassConcurrencyGate?: boolean;
  }): Promise<WorkflowDispatchResult> {
    const workflowType: DuWorkflowType = isDuWorkflowType(options?.workflowType)
      ? options.workflowType
      : 'custom-pipeline';
    const defaultKey =
      workflowType === 'custom-pipeline' ? WORKFLOW_OP_KEY : getDefaultWorkflowKeyForType(workflowType);
    const requestedKey = options?.workflowKey?.trim() || defaultKey;

    let opRev = await this.getRevisionInfo(requestedKey, assertSafeOperationWorkflow);
    if ((!opRev || !opRev.safe || !opRev.enabled) && requestedKey !== defaultKey) {
      opRev = await this.getRevisionInfo(defaultKey, assertSafeOperationWorkflow);
    }
    if (!opRev || !opRev.safe || !opRev.enabled) {
      await this.setup();
      opRev =
        (await this.getRevisionInfo(requestedKey, assertSafeOperationWorkflow)) ||
        (await this.getRevisionInfo(defaultKey, assertSafeOperationWorkflow)) ||
        (await this.getRevisionInfo(WORKFLOW_OP_KEY, assertSafeOperationWorkflow));
    }
    if (!opRev || !opRev.safe || !opRev.enabled) {
      throw new Error('Managed Document Understanding operation workflow is not available');
    }

    const limits = await this.getEffectiveLimits();
    const maxConcurrency = limits[workflowType].maxConcurrency;
    if (options?.bypassConcurrencyGate) {
      return {
        workflowKey: opRev.key,
        workflowRevisionId: String(opRev.id),
        workflowType,
        queuedForSlot: false,
        maxConcurrency,
      };
    }

    const { activeRuns } = await this.countRuntimeByWorkflowType(workflowType);
    return {
      workflowKey: opRev.key,
      workflowRevisionId: String(opRev.id),
      workflowType,
      queuedForSlot: activeRuns >= maxConcurrency,
      activeCount: activeRuns,
      maxConcurrency,
    };
  }

  async preparePipelineDispatch(options?: {
    workflowType?: DuWorkflowType;
    workflowKey?: string | null;
    bypassConcurrencyGate?: boolean;
  }): Promise<WorkflowDispatchResult> {
    const workflowType: DuWorkflowType = isDuWorkflowType(options?.workflowType)
      ? options.workflowType
      : 'custom-pipeline';
    const requestedKey = options?.workflowKey?.trim() || WORKFLOW_PIPE_KEY;

    let pipeRev = await this.getRevisionInfo(requestedKey, assertSafePipelineWorkflow);
    if ((!pipeRev || !pipeRev.safe || !pipeRev.enabled) && requestedKey !== WORKFLOW_PIPE_KEY) {
      pipeRev = await this.getRevisionInfo(WORKFLOW_PIPE_KEY, assertSafePipelineWorkflow);
    }
    if (!pipeRev || !pipeRev.safe || !pipeRev.enabled) {
      await this.setup();
      pipeRev =
        (await this.getRevisionInfo(requestedKey, assertSafePipelineWorkflow)) ||
        (await this.getRevisionInfo(WORKFLOW_PIPE_KEY, assertSafePipelineWorkflow));
    }
    if (!pipeRev || !pipeRev.safe || !pipeRev.enabled) {
      throw new Error('Managed Document Understanding pipeline workflow is not available');
    }

    const limits = await this.getEffectiveLimits();
    const maxConcurrency = limits[workflowType].maxConcurrency;
    if (options?.bypassConcurrencyGate) {
      return {
        workflowKey: pipeRev.key,
        workflowRevisionId: String(pipeRev.id),
        workflowType,
        queuedForSlot: false,
        maxConcurrency,
      };
    }

    const { activeRuns } = await this.countRuntimeByWorkflowType(workflowType);
    return {
      workflowKey: pipeRev.key,
      workflowRevisionId: String(pipeRev.id),
      workflowType,
      queuedForSlot: activeRuns >= maxConcurrency,
      activeCount: activeRuns,
      maxConcurrency,
    };
  }

  async dispatchOperationExecution(params: {
    workflowRevisionId: string;
    rowId: number | string;
    operationId: string;
  }): Promise<void> {
    const workflow = this.workflowPlugin();
    if (!workflow) return;
    const wfRev = (await this.db
      .getRepository('workflows')
      .findOne({ filterByTk: params.workflowRevisionId })) as WorkflowModel | null;
    if (wfRev?.enabled) {
      await workflow
        .execute(wfRev, { data: params.rowId }, { force: true, eventKey: `du-op:${params.operationId}` })
        .catch((err: unknown) => {
          this.app.logger.warn(`Failed to dispatch DU operation workflow for ${params.operationId}:`, err);
        });
    }
  }

  async dispatchPipelineExecution(params: { workflowRevisionId: string; jobId: number }): Promise<void> {
    const workflow = this.workflowPlugin();
    if (!workflow) return;
    const wfRev = (await this.db
      .getRepository('workflows')
      .findOne({ filterByTk: params.workflowRevisionId })) as WorkflowModel | null;
    if (wfRev?.enabled) {
      await workflow
        .execute(wfRev, { data: params.jobId }, { force: true, eventKey: `du-pipe:${params.jobId}` })
        .catch((err: unknown) => {
          this.app.logger.warn(`Failed to dispatch DU pipeline workflow for job #${params.jobId}:`, err);
        });
    }
  }

  async provisionDedicatedWorkflow(params: {
    workflowType: DuWorkflowType;
    kind: 'operation' | 'pipeline';
    workflowKey?: string;
    title: string;
  }): Promise<{ workflowId: ID; workflowKey: string; workflowType: DuWorkflowType }> {
    const wf = this.workflowPlugin();
    if (!wf || !this.domainCollectionsReady()) {
      throw new Error('Workflow plugin or Document Understanding collections are not ready');
    }
    await setupWorkflows(this.app, wf);
    const limits = await this.getEffectiveLimits();
    return provisionDedicatedWorkflowInDb(this.app, {
      workflowType: params.workflowType,
      kind: params.kind,
      workflowKey: params.workflowKey,
      title: params.title,
      maxWorkflows: limits[params.workflowType].maxWorkflows,
    });
  }

  async drainConcurrencyQueue(workflowType?: DuWorkflowType): Promise<number> {
    if (this.stopping || !this.domainCollectionsReady()) return 0;
    const workflow = this.workflowPlugin();
    if (!workflow) return 0;

    // Fast path: skip lock acquisition & metadata queries when no concurrency-gated items are waiting.
    const fastFilter = workflowType ? { workflowType } : {};
    const [waitingOpCount, waitingJobCount] = await Promise.all([
      this.db.getRepository('doc_understanding_operations').count({
        filter: { ...fastFilter, state: 'QUEUED', executionId: null },
      }),
      this.db.getRepository('doc_understanding_jobs').count({
        filter: { ...fastFilter, status: 'queued', executionId: null },
      }),
    ]);
    if (waitingOpCount === 0 && waitingJobCount === 0) {
      return 0;
    }

    const targetTypes: readonly DuWorkflowType[] = workflowType ? [workflowType] : DU_WORKFLOW_TYPE_IDS;
    const limits = await this.getEffectiveLimits();
    const managedSets = await this.collectManagedWorkflowKeys();
    let promotedTotal = 0;

    for (const wfType of targetTypes) {
      if (this.stopping) break;
      const maxConcurrency = limits[wfType].maxConcurrency;

      const promotedForType = await this.runWithAdmissionLock(wfType, async () => {
        const { activeRuns } = await this.countRuntimeByWorkflowType(wfType, managedSets.pipelineKeys);
        let availableSlots = Math.max(0, maxConcurrency - activeRuns);
        let promoted = 0;

        while (availableSlots > 0) {
          const [queuedOpRows, queuedPipeRows] = await Promise.all([
            this.db.getRepository('doc_understanding_operations').find({
              filter: {
                workflowType: wfType,
                state: 'QUEUED',
                executionId: null,
              },
              sort: ['id'],
              limit: 5,
            }),
            this.db.getRepository('doc_understanding_jobs').find({
              filter: {
                workflowType: wfType,
                status: 'queued',
                executionId: null,
              },
              sort: ['id'],
              limit: 5,
            }),
          ]);

          const nextOp = queuedOpRows
            .map((r) =>
              toPlain<{
                id: ID;
                operationId: string;
                workflowRevisionId?: string | null;
                createdAt?: Date | string;
                submission?: Record<string, unknown>;
              }>(r),
            )
            .find((r) => !r.submission || r.submission._parentJobId == null);

          const nextPipe = queuedPipeRows
            .map((r) =>
              toPlain<{
                id: number;
                workflowKey?: string | null;
                workflowRevisionId?: string | null;
                createdAt?: Date | string;
                timeline?: Array<Record<string, unknown>> | null;
              }>(r),
            )
            .find((r) => Boolean(r.workflowKey && managedSets.pipelineKeys.has(r.workflowKey)));

          if (!nextOp && !nextPipe) break;

          const opTime = nextOp?.createdAt ? new Date(nextOp.createdAt).getTime() : Number.POSITIVE_INFINITY;
          const pipeTime = nextPipe?.createdAt ? new Date(nextPipe.createdAt).getTime() : Number.POSITIVE_INFINITY;

          if (nextOp && opTime <= pipeTime) {
            const [updated] = await this.db.getCollection('doc_understanding_operations').model.update(
              {
                state: 'ACCEPTED',
                progress: { percent: 5, message: 'ACCEPTED' },
                leaseExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
              },
              {
                where: { id: nextOp.id, state: 'QUEUED', executionId: null },
              },
            );
            if (!updated) continue;

            const mirrorJob = await this.db.getRepository('doc_understanding_jobs').findOne({
              filter: { operationId: nextOp.operationId },
              sort: ['-id'],
            });
            if (mirrorJob) {
              const mirrorPlain = toPlain<{ id: number; timeline?: Array<Record<string, unknown>> | null }>(mirrorJob);
              const existingTl = Array.isArray(mirrorPlain.timeline) ? mirrorPlain.timeline : [];
              await this.db.getRepository('doc_understanding_jobs').update({
                filterByTk: mirrorPlain.id,
                values: {
                  status: 'pending',
                  leaseExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
                  timeline: [
                    ...existingTl,
                    {
                      at: new Date().toISOString(),
                      stage: 'workflow_queue',
                      status: 'info',
                      message: `Concurrency slot freed for "${wfType}" — dispatched to NocoBase Workflow`,
                    },
                  ],
                },
              });
            }

            if (nextOp.workflowRevisionId) {
              const wfRev = (await this.db
                .getRepository('workflows')
                .findOne({ filterByTk: nextOp.workflowRevisionId })) as WorkflowModel | null;
              if (wfRev?.enabled) {
                await workflow
                  .execute(wfRev, { data: nextOp.id }, { force: true, eventKey: `du-op:${nextOp.operationId}` })
                  .catch(() => undefined);
              }
            }
            availableSlots -= 1;
            promoted += 1;
          } else if (nextPipe) {
            const existingTl = Array.isArray(nextPipe.timeline) ? nextPipe.timeline : [];
            const [updated] = await this.db.getCollection('doc_understanding_jobs').model.update(
              {
                status: 'pending',
                leaseExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
                timeline: [
                  ...existingTl,
                  {
                    at: new Date().toISOString(),
                    stage: 'workflow_queue',
                    status: 'info',
                    message: `Concurrency slot freed for "${wfType}" — dispatched to NocoBase Workflow`,
                  },
                ],
              },
              {
                where: { id: nextPipe.id, status: 'queued', executionId: null },
              },
            );
            if (!updated) continue;

            if (nextPipe.workflowRevisionId) {
              const wfRev = (await this.db
                .getRepository('workflows')
                .findOne({ filterByTk: nextPipe.workflowRevisionId })) as WorkflowModel | null;
              if (wfRev?.enabled) {
                await workflow
                  .execute(wfRev, { data: nextPipe.id }, { force: true, eventKey: `du-pipe:${nextPipe.id}` })
                  .catch(() => undefined);
              }
            }
            availableSlots -= 1;
            promoted += 1;
          }
        }
        return promoted;
      });

      promotedTotal += promotedForType;
    }

    return promotedTotal;
  }

  private async abortExecutionById(executionId?: string | null): Promise<void> {
    if (!executionId) return;
    const workflow = this.workflowPlugin();
    if (!workflow) return;
    const execution = await this.db.getRepository('executions').findOne({ filterByTk: executionId });
    if (!execution || ![EXECUTION_STATUS.QUEUEING, EXECUTION_STATUS.STARTED].includes(execution.status)) {
      return;
    }
    const lock = await this.app.lockManager.tryAcquire(getExecutionLockKey(executionId), 60_000);
    await lock.runExclusive(
      () => abortExecution(workflow, execution, { reason: EXECUTION_REASON.MANUAL_CANCEL }),
      60_000,
    );
  }

  async cancelOperationExecution(operationId: string, executionId?: string | null): Promise<void> {
    await this.abortExecutionById(executionId);
    this.abortActiveByPrefix(`op:${operationId}`);
    this.abortActiveByPrefix(`hitl:${operationId}`);
    const workflow = this.workflowPlugin();
    if (workflow) {
      await settleHitlTasksForOperation(workflow, {
        operationId,
        executionId: executionId ?? undefined,
        status: JOB_STATUS.ABORTED,
      }).catch(() => undefined);
    }
  }

  async cancelPipelineExecution(jobId: number, executionId?: string | null): Promise<void> {
    await this.abortExecutionById(executionId);
    this.abortActiveByPrefix(`pipe:${jobId}:`);
  }

  async resumeOperationHitl(params: {
    operationId: string;
    executionId?: string | null;
    resumedInput: Record<string, unknown>;
    resumedBy?: string;
    urlPrefix?: string;
  }): Promise<void> {
    const workflow = this.workflowPlugin();
    const service = this.tryGetDomainService();
    if (!workflow || !service) {
      throw new Error('Workflow queue or Document Understanding service is unavailable');
    }

    const hitlCpRow = await this.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
      filter: { scopeType: 'operation', scopeId: params.operationId, stepKey: 'hitl' },
    });
    if (!hitlCpRow) {
      throw new Error(`HITL checkpoint missing for operation ${params.operationId}`);
    }
    const hitlCp = toPlain<{
      jobId?: string | null;
      executionId?: string | null;
      payload?: {
        waitId?: string;
        checkpointData?: Record<string, unknown>;
        nodeId?: ID | null;
        workflowId?: ID | null;
      };
    }>(hitlCpRow);

    const hitlJobId = hitlCp.jobId;
    const executionId = params.executionId || hitlCp.executionId;
    if (!hitlJobId) {
      throw new Error(`Pending workflow job ID missing for HITL operation ${params.operationId}`);
    }

    const taskStatus = params.resumedInput.approved === false ? JOB_STATUS.REJECTED : JOB_STATUS.RESOLVED;
    await settleHitlTasksForOperation(workflow, {
      operationId: params.operationId,
      jobId: hitlJobId,
      status: taskStatus,
      result: params.resumedInput,
    });

    // Persist the reviewer decision and a renewable lease before launching post-HITL domain execution,
    // so a process restart mid-synthesis is recovered by `reconcile()` without losing the decision.
    await upsertCheckpoint(this.db, {
      scopeType: 'operation',
      scopeId: params.operationId,
      stepKey: 'hitl',
      executionId: executionId ?? null,
      jobId: hitlJobId,
      status: 'resuming',
      leaseExpiresAt: new Date(Date.now() + STEP_LEASE_MS),
      payload: {
        ...hitlCp.payload,
        resumedInput: params.resumedInput,
        resumedBy: params.resumedBy ?? null,
        resumedAt: new Date().toISOString(),
        urlPrefix: params.urlPrefix ?? null,
      },
    });

    this.trackBackgroundWork(`hitl:${params.operationId}`, (signal) =>
      settleHitlResumeExecution({
        workflow,
        service,
        operationId: params.operationId,
        executionId,
        hitlJobId,
        nodeId: hitlCp.payload?.nodeId ?? null,
        workflowId: hitlCp.payload?.workflowId ?? null,
        resumedInput: params.resumedInput,
        checkpointData: hitlCp.payload?.checkpointData,
        resumedBy: params.resumedBy ?? null,
        urlPrefix: params.urlPrefix,
        signal,
      }),
    );
  }

  async onOperationSettled(params: {
    operationId: string;
    parentJobId?: number;
    state: DuOperationState;
    workflowType?: DuWorkflowType | null;
  }): Promise<void> {
    const workflow = this.workflowPlugin();
    if (workflow && ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(params.state)) {
      const terminalTaskStatus =
        params.state === 'SUCCEEDED'
          ? JOB_STATUS.RESOLVED
          : params.state === 'CANCELLED'
            ? JOB_STATUS.ABORTED
            : JOB_STATUS.ERROR;
      await settleHitlTasksForOperation(workflow, {
        operationId: params.operationId,
        status: terminalTaskStatus,
      }).catch(() => undefined);
    }

    if (!params.parentJobId) {
      const targetType = isDuWorkflowType(params.workflowType) ? params.workflowType : undefined;
      setImmediate(() => {
        this.drainConcurrencyQueue(targetType).catch(() => undefined);
      });
      return;
    }

    const service = this.tryGetDomainService();
    if (!workflow || !service) return;
    await settleParentPipelineStepsForChildOperation(workflow, service, params.operationId);
  }

  async onPipelineJobSettled(params: { jobId: number; workflowType?: DuWorkflowType | null }): Promise<void> {
    const targetType = isDuWorkflowType(params.workflowType) ? params.workflowType : undefined;
    setImmediate(() => {
      this.drainConcurrencyQueue(targetType).catch(() => undefined);
    });
  }

  async resumeExternalWebhook(params: { taskId: string; payload: Record<string, unknown> }): Promise<boolean> {
    const workflow = this.workflowPlugin();
    const service = this.tryGetDomainService();
    if (!workflow || !service) return false;

    const cpRepo = this.db.getRepository(CHECKPOINTS_COLLECTION);
    let matchedRow: unknown = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const waitingRows = await cpRepo.find({
        filter: { scopeType: 'pipeline_job', status: 'waiting_webhook' },
      });
      matchedRow = waitingRows.find((r) => {
        const plain = toPlain<{ payload?: Record<string, unknown>; jobId?: string | null }>(r);
        return Boolean(plain.payload && plain.payload.taskId === params.taskId && plain.jobId);
      });
      if (matchedRow) break;

      // If `PipelineExecutor` just updated `status = 'polling'` milliseconds before `upsertCheckpoint` committed,
      // wait briefly instead of rejecting an immediate webhook callback.
      const pollingJobs = await this.db.getRepository('doc_understanding_jobs').find({
        filter: { status: 'polling' },
        fields: ['id', 'externalTaskIds'],
      });
      const hasInFlightPollingJob = pollingJobs.some((j) => {
        const ext = toPlain<{ externalTaskIds?: Record<string, string> }>(j).externalTaskIds;
        return Boolean(ext && Object.values(ext).includes(params.taskId));
      });
      if (!hasInFlightPollingJob || attempt === 11) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    if (matchedRow) {
      const cp = toPlain<{
        id: number;
        scopeId: string;
        stepKey: string;
        executionId?: string | null;
        jobId?: string | null;
        payload?: Record<string, unknown>;
      }>(matchedRow);

      if (!cp.payload || cp.payload.taskId !== params.taskId || !cp.jobId) return false;

      const parentJobId = Number(cp.scopeId);
      const outputAlias = typeof cp.payload.outputAlias === 'string' ? cp.payload.outputAlias : cp.stepKey;

      if (params.payload.state === 'WAITING_INPUT' && isRecord(params.payload.wait)) {
        await this.db.getRepository('doc_understanding_jobs').update({
          filterByTk: parentJobId,
          values: { status: 'waiting_input', waitState: params.payload.wait, leaseExpiresAt: null },
        });
        return true;
      }

      const responsePayload = params.payload.result ?? params.payload;
      await cpRepo.update({
        filterByTk: cp.id,
        values: {
          status: 'completed',
          leaseExpiresAt: null,
          payload: {
            outputAlias,
            skipped: false,
            responsePayload,
          },
        },
      });

      const parentCtx = await service.pipelineExecutor.loadPipelineContext(parentJobId);
      await this.db.getRepository('doc_understanding_jobs').update({
        filterByTk: parentJobId,
        values: {
          status: 'running',
          waitState: null,
          stepResults: { ...parentCtx.stepResults, [outputAlias]: responsePayload },
        },
      });

      await settlePendingWorkflowJob({
        workflow,
        jobId: cp.jobId,
        executionId: cp.executionId,
        status: JOB_STATUS.RESOLVED,
        result: { jobId: parentJobId, stepKey: cp.stepKey, taskId: params.taskId },
      });
      return true;
    }

    return false;
  }

  /* ─── Bounded Cluster-Locked Reconciler ────────────────────────── */

  private async reconcile(): Promise<void> {
    if (!this.domainCollectionsReady()) return;
    const service = this.tryGetDomainService();
    const workflow = this.workflowPlugin();
    if (!service || !workflow) return;

    service.registerWorkflowAdapter(this);

    const lock = await this.app.lockManager
      .tryAcquire('workflow-document-understanding:reconcile', 30_000)
      .catch((err: unknown) => {
        if (isLockAcquireError(err)) return null;
        throw err;
      });
    if (!lock) return;

    try {
      await lock.runExclusive(async () => {
        await this.reconcileExclusive(workflow, service);
      }, 60_000);
    } catch (err) {
      if (!isLockAcquireError(err)) {
        this.app.logger.warn('Document Understanding workflow reconciler warning:', err);
      }
    }
  }

  private async reconcileExclusive(
    workflow: WorkflowPlugin,
    service: DocumentUnderstandingDomainService,
  ): Promise<void> {
    const now = Date.now();
    const dispatchCutoff = new Date(now - 20_000);
    const managedSets = await this.collectManagedWorkflowKeys();
    const opKeyList = Array.from(managedSets.operationKeys);
    const pipeKeyList = Array.from(managedSets.pipelineKeys);

    // 0. Drain any waiting concurrency-gated items when slots are open.
    await this.drainConcurrencyQueue().catch(() => undefined);

    // 1. Re-enqueue executions stuck in QUEUEING.
    const stuckQueued = await this.db.getRepository('executions').find({
      filter: {
        key: { $in: managedSets.allKeys },
        status: null,
        dispatched: { $ne: true },
        createdAt: { $lt: dispatchCutoff },
      },
      limit: 20,
    });
    for (const exec of stuckQueued) {
      await workflow.start(exec as never).catch(() => undefined);
    }

    // 2. Re-dispatch orphaned trigger rows (`executionId: null`) whose CollectionTrigger missed firing.
    const orphanOps = await this.db.getRepository('doc_understanding_operations').find({
      filter: {
        workflowKey: { $in: opKeyList },
        state: 'ACCEPTED',
        executionId: null,
        createdAt: { $lt: dispatchCutoff },
      },
      limit: 20,
    });
    for (const opRow of orphanOps) {
      const op = toPlain<{ id: ID; operationId: string; workflowRevisionId?: string | null }>(opRow);
      if (!op.workflowRevisionId) continue;
      const wfRev = (await this.db
        .getRepository('workflows')
        .findOne({ filterByTk: op.workflowRevisionId })) as WorkflowModel | null;
      if (wfRev?.enabled) {
        await workflow
          .execute(wfRev, { data: op.id }, { force: true, eventKey: `du-op:${op.operationId}` })
          .catch(() => undefined);
      }
    }

    const orphanPipeJobs = await this.db.getRepository('doc_understanding_jobs').find({
      filter: {
        workflowKey: { $in: pipeKeyList },
        status: 'pending',
        executionId: null,
        createdAt: { $lt: dispatchCutoff },
      },
      limit: 20,
    });
    for (const jobRow of orphanPipeJobs) {
      const pipeJob = toPlain<{ id: number; workflowRevisionId?: string | null }>(jobRow);
      if (!pipeJob.workflowRevisionId) continue;
      const wfRev = (await this.db
        .getRepository('workflows')
        .findOne({ filterByTk: pipeJob.workflowRevisionId })) as WorkflowModel | null;
      if (wfRev?.enabled) {
        await workflow
          .execute(wfRev, { data: pipeJob.id }, { force: true, eventKey: `du-pipe:${pipeJob.id}` })
          .catch(() => undefined);
      }
    }

    // 3. Enforce execution timeouts & sync unexpectedly terminated executions back to domain records.
    const activeOps = await this.db.getRepository('doc_understanding_operations').find({
      filter: {
        state: { $in: ['ACCEPTED', 'QUEUED', 'RUNNING', 'WAITING_INPUT'] },
        executionId: { $ne: null },
      },
      limit: 50,
    });

    for (const opRow of activeOps) {
      const op = toPlain<{
        operationId: string;
        state: string;
        executionId?: string | null;
        waitState?: WaitState | null;
      }>(opRow);
      if (!op.executionId) continue;
      const exec = await this.db.getRepository('executions').findOne({ filterByTk: op.executionId });
      if (!exec) continue;

      if (exec.status === EXECUTION_STATUS.STARTED) {
        await workflow.abortExecutionIfExpired(exec as never).catch(() => false);
        await exec.reload();
      }

      if (exec.status === EXECUTION_STATUS.CANCELED || exec.status === EXECUTION_STATUS.ABORTED) {
        await abortHitlTasksByExecution(workflow, op.executionId).catch(() => undefined);
        await service.orchestrator.cancelOperation('*', op.operationId).catch(() => undefined);
        continue;
      }
      if (exec.status != null && exec.status < 0) {
        await abortHitlTasksByExecution(workflow, op.executionId).catch(() => undefined);
        await service.orchestrator.finalizeOperationFailed({
          operationId: op.operationId,
          error: new Error(`Workflow execution #${op.executionId} terminated with status ${String(exec.status)}`),
        });
        continue;
      }

      // If `resumeOperation` updated `op.state = 'QUEUED'` with `resumedInput` right before a crash,
      // promote a still-waiting `hitl` checkpoint into `'resuming'` so step 4 finishes it.
      if (op.state === 'QUEUED' && op.waitState?.resumedInput && isRecord(op.waitState.resumedInput)) {
        const hitlCpRow = await this.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
          filter: { scopeType: 'operation', scopeId: op.operationId, stepKey: 'hitl', status: 'waiting_input' },
        });
        if (hitlCpRow) {
          const hitlCp = toPlain<{ id: number; jobId?: string | null; payload?: Record<string, unknown> }>(hitlCpRow);
          if (hitlCp.jobId) {
            const taskStatus = op.waitState.resumedInput.approved === false ? JOB_STATUS.REJECTED : JOB_STATUS.RESOLVED;
            await settleHitlTasksForOperation(workflow, {
              operationId: op.operationId,
              jobId: hitlCp.jobId,
              status: taskStatus,
              result: op.waitState.resumedInput,
            });
            await this.db.getRepository(CHECKPOINTS_COLLECTION).update({
              filterByTk: hitlCp.id,
              values: {
                status: 'resuming',
                leaseExpiresAt: new Date(0),
                payload: {
                  ...(hitlCp.payload || {}),
                  resumedInput: op.waitState.resumedInput,
                  resumedBy: op.waitState.resumedBy ?? null,
                  resumedAt: op.waitState.resumedAt ?? new Date().toISOString(),
                },
              },
            });
          }
        }
      }

      // Ensure Task Center HITL todo rows exist for WAITING_INPUT operations.
      if (op.state === 'WAITING_INPUT' && op.waitState && exec.status === EXECUTION_STATUS.STARTED) {
        const hitlCpRow = await this.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
          filter: { scopeType: 'operation', scopeId: op.operationId, stepKey: 'hitl', status: 'waiting_input' },
        });
        if (hitlCpRow) {
          const hitlCp = toPlain<{ jobId?: string | null; payload?: { nodeId?: ID | null } }>(hitlCpRow);
          if (hitlCp.jobId) {
            await ensureHitlTasksForOperation(workflow, {
              operationId: op.operationId,
              jobId: hitlCp.jobId,
              nodeId: hitlCp.payload?.nodeId ?? null,
              executionId: op.executionId,
              workflowId: exec.workflowId,
              waitState: op.waitState,
            }).catch(() => undefined);
          }
        }
      }
    }

    const activeJobs = await this.db.getRepository('doc_understanding_jobs').find({
      filter: {
        workflowKey: { $in: pipeKeyList },
        status: { $in: ['pending', 'running', 'polling', 'waiting_input'] },
        executionId: { $ne: null },
      },
      limit: 50,
    });

    for (const jobRow of activeJobs) {
      const j = toPlain<{ id: number; executionId?: string | null }>(jobRow);
      if (!j.executionId) continue;
      const exec = await this.db.getRepository('executions').findOne({ filterByTk: j.executionId });
      if (!exec) continue;

      if (exec.status === EXECUTION_STATUS.STARTED) {
        await workflow.abortExecutionIfExpired(exec as never).catch(() => false);
        await exec.reload();
      }

      if (exec.status === EXECUTION_STATUS.CANCELED || exec.status === EXECUTION_STATUS.ABORTED) {
        await service.pipelineExecutor.failPipelineJob(j.id, 'Workflow execution cancelled', true);
      } else if (exec.status != null && exec.status < 0) {
        await service.pipelineExecutor.failPipelineJob(
          j.id,
          `Workflow execution #${j.executionId} terminated with status ${String(exec.status)}`,
          false,
        );
      }
    }

    // 4. Recover crashed in-flight steps (`running` / `resuming` with expired lease) and un-resumed settled checkpoints.
    await this.reconcileStepCheckpoints(workflow, service, now);
  }

  private async reconcileStepCheckpoints(
    workflow: WorkflowPlugin,
    service: DocumentUnderstandingDomainService,
    now: number,
  ): Promise<void> {
    const expiredDate = new Date(now);
    const legacyCutoff = new Date(now - 60_000);
    const settleGraceCutoff = new Date(now - 10_000);

    // 4a. Checkpoints that already finished (`completed` / `failed`) right before a crash, leaving `jobs` PENDING.
    const settledCps = await this.db.getRepository(CHECKPOINTS_COLLECTION).find({
      filter: {
        scopeType: { $in: ['operation', 'pipeline_job'] },
        status: { $in: ['completed', 'failed'] },
        jobId: { $ne: null },
        updatedAt: { $lt: settleGraceCutoff },
      },
      sort: ['-id'],
      limit: 40,
    });

    for (const cpRow of settledCps) {
      const cp = toPlain<{
        scopeType: string;
        scopeId: string;
        stepKey: string;
        executionId?: string | null;
        jobId?: string | null;
        status: string;
        payload?: Record<string, unknown>;
      }>(cpRow);
      if (!cp.jobId || !cp.executionId) continue;

      const job = await this.db.getRepository('jobs').findOne({ filterByTk: cp.jobId });
      if (!job) continue;
      const exec = await this.db.getRepository('executions').findOne({ filterByTk: cp.executionId });
      if (!exec || exec.status !== EXECUTION_STATUS.STARTED) continue;

      if (job.status === JOB_STATUS.RESOLVED || job.status === JOB_STATUS.ERROR) {
        const updatedAtRaw = job.get('updatedAt') as Date | string | undefined;
        const updatedAtMs = updatedAtRaw ? new Date(updatedAtRaw).getTime() : 0;
        if (updatedAtMs > 0 && Date.now() - updatedAtMs < 15_000) continue;
        const downstreamCount = await this.db.getCollection('jobs').model.count({
          where: {
            executionId: cp.executionId,
            id: { [Op.gt]: job.id },
          },
        });
        if (downstreamCount === 0) {
          await resumeSavedJob(workflow, cp.jobId);
        }
        continue;
      }

      if (job.status !== JOB_STATUS.PENDING) continue;

      const targetStatus = cp.status === 'completed' ? JOB_STATUS.RESOLVED : JOB_STATUS.ERROR;
      await settlePendingWorkflowJob({
        workflow,
        jobId: cp.jobId,
        executionId: cp.executionId,
        status: targetStatus,
        result:
          cp.status === 'completed'
            ? {
                recoveredFromCheckpoint: true,
                ...(cp.scopeType === 'operation'
                  ? {
                      operationId: cp.scopeId,
                      outcomeKind: (cp.payload as DomainExecutionOutcome | undefined)?.kind,
                    }
                  : { jobId: Number(cp.scopeId), stepKey: cp.stepKey }),
              }
            : { error: String(cp.payload?.error || 'Step failed before crash') },
      });
    }

    // 4b. Crashed in-RAM steps (`running` or `resuming`) whose lease expired.
    const staleInFlight = await this.db.getCollection(CHECKPOINTS_COLLECTION).model.findAll({
      where: {
        scopeType: { [Op.in]: ['operation', 'pipeline_job'] },
        status: { [Op.in]: ['running', 'resuming'] },
        jobId: { [Op.ne]: null },
        [Op.or]: [
          { leaseExpiresAt: { [Op.lt]: expiredDate } },
          { leaseExpiresAt: null, updatedAt: { [Op.lt]: legacyCutoff } },
        ],
      },
      limit: 20,
    });

    for (const cpRow of staleInFlight) {
      const cp = toPlain<{
        id: number;
        scopeType: string;
        scopeId: string;
        stepKey: string;
        executionId?: string | null;
        jobId?: string | null;
        status: string;
        payload?: Record<string, unknown>;
      }>(cpRow);
      if (!cp.jobId || !cp.executionId) continue;

      const workKey =
        cp.scopeType === 'operation' && cp.stepKey === 'execute'
          ? `op:${cp.scopeId}`
          : cp.scopeType === 'operation' && cp.stepKey === 'hitl'
            ? `hitl:${cp.scopeId}`
            : cp.scopeType === 'pipeline_job'
              ? `pipe:${cp.scopeId}:${cp.stepKey}`
              : null;
      if (!workKey || this.activeWork.has(workKey)) continue;

      const job = await this.db.getRepository('jobs').findOne({ filterByTk: cp.jobId });
      const exec = await this.db.getRepository('executions').findOne({ filterByTk: cp.executionId });
      if (!job || job.status !== JOB_STATUS.PENDING || !exec || exec.status !== EXECUTION_STATUS.STARTED) {
        await this.db.getRepository(CHECKPOINTS_COLLECTION).update({
          filterByTk: cp.id,
          values: { status: 'cancelled', leaseExpiresAt: null },
        });
        continue;
      }

      const nextOwnerToken = randomUUID();
      const [claimed] = await this.db.getCollection(CHECKPOINTS_COLLECTION).model.update(
        {
          ownerToken: nextOwnerToken,
          leaseExpiresAt: new Date(Date.now() + STEP_LEASE_MS),
        },
        {
          where: {
            id: cp.id,
            status: cp.status,
            [Op.or]: [{ leaseExpiresAt: { [Op.lt]: expiredDate } }, { leaseExpiresAt: null }],
          },
        },
      );
      if (!claimed) continue;

      if (cp.scopeType === 'operation' && cp.stepKey === 'execute') {
        this.trackBackgroundWork(workKey, (signal) =>
          executeAndSettleOpStep({
            workflow,
            service,
            operationId: cp.scopeId,
            executionId: cp.executionId as string,
            jobId: cp.jobId as string,
            ownerToken: nextOwnerToken,
            signal,
          }),
        );
      } else if (cp.scopeType === 'operation' && cp.stepKey === 'hitl' && cp.status === 'resuming') {
        const resumedInput = isRecord(cp.payload?.resumedInput) ? cp.payload.resumedInput : { approved: true };
        const checkpointData = isRecord(cp.payload?.checkpointData) ? cp.payload.checkpointData : undefined;
        this.trackBackgroundWork(workKey, (signal) =>
          settleHitlResumeExecution({
            workflow,
            service,
            operationId: cp.scopeId,
            executionId: cp.executionId,
            hitlJobId: cp.jobId as string,
            nodeId: (cp.payload?.nodeId as ID | null | undefined) ?? job.nodeId,
            workflowId: (cp.payload?.workflowId as ID | null | undefined) ?? exec.workflowId,
            resumedInput,
            checkpointData,
            resumedBy: typeof cp.payload?.resumedBy === 'string' ? cp.payload.resumedBy : null,
            urlPrefix: typeof cp.payload?.urlPrefix === 'string' ? cp.payload.urlPrefix : undefined,
            signal,
          }),
        );
      } else if (cp.scopeType === 'pipeline_job') {
        this.trackBackgroundWork(workKey, (signal) =>
          executeAndSettlePipeStep({
            workflow,
            service,
            jobId: Number(cp.scopeId),
            stepKey: cp.stepKey,
            executionId: cp.executionId as string,
            workflowJobId: cp.jobId as string,
            ownerToken: nextOwnerToken,
            signal,
          }),
        );
      }
    }
  }

  /* ─── Execution Status Hook for HITL Task Counters ─────────────── */

  private onExecutionAfterUpdate = async (
    execution: Model,
    options?: { transaction?: Transaction & { afterCommit?: (fn: () => void) => void } },
  ) => {
    const status = Number(execution.get('status'));
    if (!Number.isFinite(status) || status === EXECUTION_STATUS.STARTED) return;
    const workflow = this.workflowPlugin();
    if (!workflow) return;
    const executionId = execution.get('id') as ID | undefined;
    if (executionId == null) return;

    const runAbort = () => {
      abortHitlTasksByExecution(workflow, executionId).catch(() => undefined);
    };
    if (options?.transaction?.afterCommit) {
      options.transaction.afterCommit(runAbort);
    } else {
      runAbort();
    }
  };

  /* ─── Plugin Lifecycle ─────────────────────────────────────────── */

  async load() {
    const workflow = this.workflowPlugin();
    if (workflow?.registerInstruction) {
      workflow.registerInstruction('du-managed-op-prepare', new DuOpPrepareInstruction(workflow));
      workflow.registerInstruction(
        'du-managed-op-execute',
        new DuOpExecuteInstruction(workflow, this.trackBackgroundWork),
      );
      workflow.registerInstruction('du-managed-op-hitl', new DuOpHitlInstruction(workflow));
      workflow.registerInstruction('du-managed-op-finalize', new DuOpFinalizeInstruction(workflow));
      workflow.registerInstruction('du-managed-pipe-prepare', new DuPipePrepareInstruction(workflow));
      workflow.registerInstruction(
        'du-managed-pipe-step',
        new DuPipeStepInstruction(workflow, this.trackBackgroundWork),
      );
      workflow.registerInstruction('du-managed-pipe-finalize', new DuPipeFinalizeInstruction(workflow));
    }
    if (workflow?.registerTaskStatsProvider) {
      workflow.registerTaskStatsProvider(DU_HITL_TASK_TYPE, {
        collectTaskStats: (options) => collectHitlTaskStats(this.app, options),
      });
    }

    const domainService = this.tryGetDomainService();
    domainService?.registerWorkflowAdapter(this);

    this.app.resourceManager.use((ctx, next) => guardManagedDuWorkflowActions(ctx as Context, next));

    this.app.resourceManager.define({
      name: 'workflowDocumentUnderstanding',
      actions: {
        status: async (ctx, next) => {
          ctx.body = await this.getStatus();
          await next();
        },
        setup: async (ctx, next) => {
          ctx.body = await this.setup();
          await next();
        },
        tasks: async (ctx, next) => {
          const status = typeof ctx.action?.params?.status === 'string' ? ctx.action.params.status : undefined;
          const workflowKey =
            typeof ctx.action?.params?.workflowKey === 'string' ? ctx.action.params.workflowKey : undefined;
          const allRows = await listMyHitlTasks(ctx as Context, { status, workflowKey });
          const page = Math.max(1, Number(ctx.action?.params?.page) || 1);
          const pageSize = Math.min(200, Math.max(1, Number(ctx.action?.params?.pageSize) || 20));
          const start = (page - 1) * pageSize;
          ctx.body = {
            rows: allRows.slice(start, start + pageSize),
            count: allRows.length,
            page,
            pageSize,
            totalPage: Math.ceil(allRows.length / pageSize),
          };
          await next();
        },
        task: async (ctx, next) => {
          const id = ctx.action?.params?.filterByTk;
          if (!validTaskId(id)) {
            ctx.throw(400, ctx.t('Approval task is unavailable', { ns: 'plugin-workflow-document-understanding' }));
          }
          const detail = await getMyHitlTaskDetail(ctx as Context, id, { includeCompleted: true });
          if (!detail) {
            ctx.throw(404, ctx.t('Approval task is unavailable', { ns: 'plugin-workflow-document-understanding' }));
          }
          ctx.body = detail;
          await next();
        },
        submitTask: async (ctx, next) => {
          const id = ctx.action?.params?.filterByTk;
          if (!validTaskId(id)) {
            ctx.throw(400, ctx.t('Approval task is unavailable', { ns: 'plugin-workflow-document-understanding' }));
          }
          const service = this.tryGetDomainService();
          if (!service) {
            ctx.throw(503, 'Document Understanding service is unavailable');
          }
          await service.ensureInitialized();
          const rawValues: unknown = ctx.action?.params?.values ?? ctx.request?.body;
          ctx.body = await submitMyHitlTask(ctx as Context, service, id, rawValues);
          ctx.status = 202;
          await next();
        },
      },
    });

    this.app.acl.allow('workflowDocumentUnderstanding', ['tasks', 'task', 'submitTask'], 'loggedIn');
    this.app.acl.registerSnippet({
      name: `pm.${this.name}`,
      actions: ['workflowDocumentUnderstanding:status', 'workflowDocumentUnderstanding:setup'],
    });

    this.db.on('executions.afterUpdate', this.onExecutionAfterUpdate);
    this.app.on('afterStart', this.start);
    (this.stop as { _reinitializable?: boolean })._reinitializable = true;
    this.app.prependListener('beforeStop', this.stop);
    this.app.on('beforeDestroy', this.dispose);
  }

  private tick = () => {
    if (this.stopping || this.reconciliation || !this.workflowPlugin()?.serving()) return;
    this.reconciliation = this.reconcile().finally(() => {
      this.reconciliation = undefined;
    });
    return this.reconciliation;
  };

  private start = async () => {
    this.stopping = false;
    if (this.db.inDialect('sqlite')) {
      await this.db.sequelize.query('PRAGMA busy_timeout = 15000;').catch(() => undefined);
    }
    const domainService = this.tryGetDomainService();
    domainService?.registerWorkflowAdapter(this);

    if (this.workflowPlugin() && this.domainCollectionsReady()) {
      try {
        await this.setup();
      } catch (err) {
        this.app.logger.warn('Document Understanding managed workflow auto-provision warning:', err);
      }
    }

    await this.tick();
    if (!this.stopping && !this.timer) {
      this.timer = setInterval(this.tick, 30_000);
      this.timer.unref?.();
    }
  };

  private stop = async () => {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const entry of this.activeWork.values()) {
      entry.controller.abort();
    }
    await Promise.allSettled(Array.from(this.activeWork.values()).map((entry) => entry.promise));
    await this.reconciliation;
  };

  private dispose = async () => {
    this.db.off('executions.afterUpdate', this.onExecutionAfterUpdate);
    this.app.off('afterStart', this.start);
    this.app.off('beforeStop', this.stop);
    this.app.off('beforeDestroy', this.dispose);
    this.tryGetDomainService()?.registerWorkflowAdapter(undefined);
    await this.stop();
  };

  async afterEnable() {
    await this.start();
  }

  async beforeDisable() {
    await this.dispose();
  }
}

export default PluginWorkflowDocumentUnderstandingServer;
