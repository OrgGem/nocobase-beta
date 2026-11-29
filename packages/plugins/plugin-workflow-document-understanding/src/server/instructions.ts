// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import { Op } from 'sequelize';
import {
  EXECUTION_STATUS,
  getExecutionLockKey,
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type IJob,
  type Processor,
} from '@nocobase/plugin-workflow';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import type { Application } from '@nocobase/server';
import type { Database } from '@nocobase/database';
import type {
  CompletedDomainOutcome,
  DocumentUnderstandingDomainService,
  DomainExecutionOutcome,
} from './domain-types';
import { ensureHitlTasksForOperation } from './hitl-tasks';
import { assertSafeOperationWorkflow, assertSafePipelineWorkflow, type ID } from './provision';
import { WORKFLOW_OP_KEY, WORKFLOW_PIPE_KEY } from './templates';

const CHECKPOINTS_COLLECTION = 'doc_understanding_checkpoints';
const TERMINAL_STATES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT']);
export const STEP_LEASE_MS = 30_000;
const LEASE_RENEW_INTERVAL_MS = 10_000;

export type BackgroundWorkTracker = (
  key: string,
  work: (signal: AbortSignal) => Promise<void>,
  parentSignal?: AbortSignal,
) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPlain<T>(row: unknown): T {
  if (row && typeof row === 'object' && typeof (row as { toJSON?: () => T }).toJSON === 'function') {
    return (row as { toJSON: () => T }).toJSON();
  }
  return row as T;
}

export function resolveDomainService(app: Application): DocumentUnderstandingDomainService {
  const appWithSvc = app as Application & { documentUnderstandingService?: DocumentUnderstandingDomainService };
  const plugin = (app.pm?.get?.('plugin-document-understanding') || app.pm?.get?.('document-understanding')) as
    | { service?: DocumentUnderstandingDomainService }
    | undefined;
  const service = plugin?.service || appWithSvc.documentUnderstandingService;
  if (!service) {
    throw new Error('DU_DOMAIN_SERVICE_UNAVAILABLE');
  }
  return service;
}

export async function upsertCheckpoint(
  db: Database,
  params: {
    scopeType: string;
    scopeId: string;
    stepKey: string;
    executionId?: string | null;
    jobId?: string | null;
    status: string;
    ownerToken?: string | null;
    leaseExpiresAt?: Date | null;
    payload?: Record<string, unknown> | null;
  },
): Promise<void> {
  const repo = db.getRepository(CHECKPOINTS_COLLECTION);
  const existing = await repo.findOne({
    filter: {
      scopeType: params.scopeType,
      scopeId: params.scopeId,
      stepKey: params.stepKey,
    },
  });
  const values = {
    scopeType: params.scopeType,
    scopeId: params.scopeId,
    stepKey: params.stepKey,
    ...(params.executionId !== undefined ? { executionId: params.executionId } : {}),
    ...(params.jobId !== undefined ? { jobId: params.jobId } : {}),
    status: params.status,
    ...(params.ownerToken !== undefined ? { ownerToken: params.ownerToken } : {}),
    ...(params.leaseExpiresAt !== undefined ? { leaseExpiresAt: params.leaseExpiresAt } : {}),
    ...(params.payload !== undefined ? { payload: params.payload } : {}),
  };

  if (existing) {
    const plain = toPlain<{ id: number }>(existing);
    await repo.update({ filterByTk: plain.id, values });
    return;
  }

  try {
    await repo.create({ values });
  } catch {
    const retryRow = await repo.findOne({
      filter: {
        scopeType: params.scopeType,
        scopeId: params.scopeId,
        stepKey: params.stepKey,
      },
    });
    if (retryRow) {
      const plain = toPlain<{ id: number }>(retryRow);
      await repo.update({ filterByTk: plain.id, values });
    }
  }
}

async function runWithCheckpointHeartbeat<T>(
  db: Database,
  filter: { scopeType: string; scopeId: string; stepKey: string; status: string },
  fn: () => Promise<T>,
): Promise<T> {
  const renew = () => {
    db.getRepository(CHECKPOINTS_COLLECTION)
      .update({
        filter,
        values: { leaseExpiresAt: new Date(Date.now() + STEP_LEASE_MS) },
      })
      .catch(() => undefined);
  };
  const timer = setInterval(renew, LEASE_RENEW_INTERVAL_MS);
  timer.unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

export async function resumeSavedJob(workflow: WorkflowPlugin, jobId: ID, processor?: Processor): Promise<void> {
  const job = await workflow.db.getRepository('jobs').findOne({ filterByTk: jobId });
  if (!job) return;
  try {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const execution = await job.getExecution();
      if (!execution) return;
      if (execution.status === EXECUTION_STATUS.QUEUEING) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        continue;
      }
      if (execution.status !== EXECUTION_STATUS.STARTED) return;
      break;
    }
    const latestExec = await job.getExecution();
    if (!latestExec || latestExec.status !== EXECUTION_STATUS.STARTED) return;
    await workflow.resume(job);
  } catch (error) {
    processor?.logger.error('Document Understanding workflow checkpoint saved, but workflow.resume failed', {
      jobId: String(jobId),
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function settlePendingWorkflowJob(params: {
  workflow: WorkflowPlugin;
  jobId: ID;
  executionId?: ID | null;
  status: number;
  result: Record<string, unknown>;
  processor?: Processor;
}): Promise<boolean> {
  const { workflow, jobId, executionId, status, result, processor } = params;
  const resolvedExecId =
    executionId ??
    ((await workflow.db.getRepository('jobs').findOne({ filterByTk: jobId, fields: ['id', 'executionId'] }))?.get(
      'executionId',
    ) as ID | undefined);

  const performUpdate = async (): Promise<boolean> => {
    if (resolvedExecId != null) {
      for (let attempt = 0; attempt < 25; attempt += 1) {
        const execution = await workflow.db.getRepository('executions').findOne({ filterByTk: resolvedExecId });
        if (!execution) return false;
        if (execution.status === EXECUTION_STATUS.QUEUEING) {
          await new Promise((resolve) => setTimeout(resolve, 80));
          continue;
        }
        if (execution.status !== EXECUTION_STATUS.STARTED) return false;
        break;
      }
    }

    const [updatedCount] = await workflow.db.getCollection('jobs').model.update(
      { status, result },
      {
        where: {
          id: jobId,
          ...(resolvedExecId != null ? { executionId: resolvedExecId } : {}),
          status: JOB_STATUS.PENDING,
        },
      },
    );
    return updatedCount > 0;
  };

  let updated = false;
  if (resolvedExecId != null) {
    let acquired = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        const lock = await workflow.app.lockManager.tryAcquire(getExecutionLockKey(resolvedExecId), 60_000);
        updated = await lock.runExclusive(performUpdate, 60_000);
        acquired = true;
        break;
      } catch (error) {
        if (attempt < 39) {
          await new Promise((resolve) => setTimeout(resolve, 80));
          continue;
        }
        throw error;
      }
    }
    if (!acquired) return false;
  } else {
    updated = await performUpdate();
  }

  if (updated && status !== JOB_STATUS.ABORTED) {
    await resumeSavedJob(workflow, jobId, processor);
  }
  return updated;
}

function parseOperationTriggerContext(processor: Processor): { operationId: string; workflowRevisionId: string } {
  const ctx: unknown = processor.execution.context;
  if (!isRecord(ctx) || !isRecord(ctx.data) || typeof ctx.data.operationId !== 'string') {
    throw new Error('DU_WORKFLOW_CONTEXT_INVALID');
  }
  if (
    ctx.data.workflowKey !== WORKFLOW_OP_KEY ||
    String(ctx.data.workflowRevisionId) !== String(processor.execution.workflowId)
  ) {
    throw new Error('DU_WORKFLOW_REVISION_MISMATCH');
  }
  return {
    operationId: ctx.data.operationId,
    workflowRevisionId: String(ctx.data.workflowRevisionId),
  };
}

function parsePipelineTriggerContext(processor: Processor): { jobId: number; workflowRevisionId: string } {
  const ctx: unknown = processor.execution.context;
  if (!isRecord(ctx) || !isRecord(ctx.data) || (typeof ctx.data.id !== 'number' && typeof ctx.data.id !== 'string')) {
    throw new Error('DU_PIPELINE_CONTEXT_INVALID');
  }
  if (
    ctx.data.workflowKey !== WORKFLOW_PIPE_KEY ||
    String(ctx.data.workflowRevisionId) !== String(processor.execution.workflowId)
  ) {
    throw new Error('DU_PIPELINE_REVISION_MISMATCH');
  }
  const numericId = Number(ctx.data.id);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    throw new Error('DU_PIPELINE_JOB_ID_INVALID');
  }
  return {
    jobId: numericId,
    workflowRevisionId: String(ctx.data.workflowRevisionId),
  };
}

export async function settleParentPipelineStepsForChildOperation(
  workflow: WorkflowPlugin,
  service: DocumentUnderstandingDomainService,
  childOperationId: string,
): Promise<void> {
  const cpRepo = workflow.db.getRepository(CHECKPOINTS_COLLECTION);
  const waitingRows = await cpRepo.find({
    filter: {
      scopeType: 'pipeline_job',
      status: 'waiting_child_op',
    },
  });

  if (waitingRows.length === 0) return;

  let opRecord;
  try {
    opRecord = await service.orchestrator.getOperationRecordOrThrow('*', childOperationId);
  } catch {
    return;
  }

  for (const row of waitingRows) {
    const cp = toPlain<{
      id: number;
      scopeId: string;
      stepKey: string;
      executionId?: string | null;
      jobId?: string | null;
      payload?: Record<string, unknown>;
    }>(row);

    if (!cp.payload || cp.payload.childOperationId !== childOperationId || !cp.jobId) continue;

    const parentJobId = Number(cp.scopeId);
    const outputAlias = typeof cp.payload.outputAlias === 'string' ? cp.payload.outputAlias : cp.stepKey;

    if (opRecord.state === 'WAITING_INPUT') {
      await workflow.db.getRepository('doc_understanding_jobs').update({
        filterByTk: parentJobId,
        values: {
          status: 'waiting_input',
          operationId: childOperationId,
          waitState: opRecord.waitState ?? null,
          usage: opRecord.usage ?? null,
          leaseExpiresAt: null,
        },
      });
      continue;
    }

    if (!TERMINAL_STATES.has(opRecord.state)) continue;

    if (opRecord.state === 'SUCCEEDED') {
      const responsePayload = {
        ...(opRecord.outputPayload || {}),
        usage: opRecord.usage,
        operationId: opRecord.operationId,
      };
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
      await workflow.db.getRepository('doc_understanding_jobs').update({
        filterByTk: parentJobId,
        values: {
          status: 'running',
          waitState: null,
          operationId: opRecord.operationId,
          usage: opRecord.usage ?? null,
          stepResults: { ...parentCtx.stepResults, [outputAlias]: responsePayload },
        },
      });
      await settlePendingWorkflowJob({
        workflow,
        jobId: cp.jobId,
        executionId: cp.executionId,
        status: JOB_STATUS.RESOLVED,
        result: { jobId: parentJobId, stepKey: cp.stepKey, childOperationId },
      });
    } else {
      const errMsg =
        opRecord.errorProblem?.detail ||
        opRecord.errorProblem?.title ||
        `Child operation ${childOperationId} ended as ${opRecord.state}`;
      await cpRepo.update({
        filterByTk: cp.id,
        values: {
          status: opRecord.state === 'CANCELLED' ? 'cancelled' : 'failed',
          leaseExpiresAt: null,
          payload: { ...cp.payload, error: errMsg },
        },
      });
      await service.pipelineExecutor.failPipelineJob(parentJobId, errMsg, opRecord.state === 'CANCELLED');
      await settlePendingWorkflowJob({
        workflow,
        jobId: cp.jobId,
        executionId: cp.executionId,
        status: opRecord.state === 'CANCELLED' ? JOB_STATUS.ABORTED : JOB_STATUS.ERROR,
        result: { jobId: parentJobId, stepKey: cp.stepKey, error: errMsg },
      });
    }
  }
}

export async function executeAndSettleOpStep(params: {
  workflow: WorkflowPlugin;
  service: DocumentUnderstandingDomainService;
  operationId: string;
  executionId: ID;
  jobId: ID;
  ownerToken: string;
  signal?: AbortSignal;
  processor?: Processor;
}): Promise<void> {
  const { workflow, service, operationId, executionId, jobId, ownerToken, signal, processor } = params;
  try {
    const outcome = await runWithCheckpointHeartbeat(
      workflow.db,
      { scopeType: 'operation', scopeId: operationId, stepKey: 'execute', status: 'running' },
      () => service.orchestrator.executeOperationDomain({ operationId, signal }),
    );

    await upsertCheckpoint(workflow.db, {
      scopeType: 'operation',
      scopeId: operationId,
      stepKey: 'execute',
      executionId: String(executionId),
      jobId: String(jobId),
      status: 'completed',
      ownerToken,
      leaseExpiresAt: null,
      payload: outcome as unknown as Record<string, unknown>,
    });

    await settlePendingWorkflowJob({
      workflow,
      jobId,
      executionId,
      status: JOB_STATUS.RESOLVED,
      result: {
        operationId,
        outcomeKind: outcome.kind,
        model: outcome.usage.model,
        inputTokens: outcome.usage.inputTokens,
        outputTokens: outcome.usage.outputTokens,
      },
      processor,
    });
  } catch (error: unknown) {
    const aborted = Boolean(signal?.aborted);
    const message = error instanceof Error ? error.message : String(error);
    await upsertCheckpoint(workflow.db, {
      scopeType: 'operation',
      scopeId: operationId,
      stepKey: 'execute',
      executionId: String(executionId),
      jobId: String(jobId),
      status: aborted ? 'cancelled' : 'failed',
      ownerToken,
      leaseExpiresAt: null,
      payload: { error: message },
    });
    if (aborted) {
      return;
    }
    await service.orchestrator.finalizeOperationFailed({ operationId, error });

    await settlePendingWorkflowJob({
      workflow,
      jobId,
      executionId,
      status: JOB_STATUS.ERROR,
      result: { operationId, error: message },
      processor,
    });
  }
}

export async function settleHitlResumeExecution(params: {
  workflow: WorkflowPlugin;
  service: DocumentUnderstandingDomainService;
  operationId: string;
  executionId?: string | null;
  hitlJobId: string;
  nodeId?: ID | null;
  workflowId?: ID | null;
  resumedInput: Record<string, unknown>;
  checkpointData?: Record<string, unknown>;
  resumedBy?: string | null;
  urlPrefix?: string;
  signal?: AbortSignal;
}): Promise<void> {
  const {
    workflow,
    service,
    operationId,
    executionId,
    hitlJobId,
    nodeId,
    workflowId,
    resumedInput,
    checkpointData,
    resumedBy,
    urlPrefix,
    signal,
  } = params;

  try {
    const outcome = await runWithCheckpointHeartbeat(
      workflow.db,
      { scopeType: 'operation', scopeId: operationId, stepKey: 'hitl', status: 'resuming' },
      () =>
        service.orchestrator.executeOperationDomain({
          operationId,
          resumedInput,
          checkpointData,
          signal,
        }),
    );

    await upsertCheckpoint(workflow.db, {
      scopeType: 'operation',
      scopeId: operationId,
      stepKey: 'execute',
      executionId: executionId ?? null,
      status: 'completed',
      leaseExpiresAt: null,
      payload: outcome as unknown as Record<string, unknown>,
    });

    if (outcome.kind === 'waiting_input') {
      await upsertCheckpoint(workflow.db, {
        scopeType: 'operation',
        scopeId: operationId,
        stepKey: 'hitl',
        executionId: executionId ?? null,
        jobId: hitlJobId,
        status: 'waiting_input',
        leaseExpiresAt: null,
        payload: {
          waitId: outcome.waitState.waitId,
          checkpointData: outcome.checkpointData,
          waitState: outcome.waitState,
          nodeId: nodeId ?? null,
          workflowId: workflowId ?? null,
        },
      });
      await service.orchestrator.markOperationWaitingInput({
        operationId,
        outcome,
        urlPrefix,
      });
      if (executionId && workflowId != null) {
        await ensureHitlTasksForOperation(workflow, {
          operationId,
          jobId: hitlJobId,
          nodeId: nodeId ?? null,
          executionId,
          workflowId,
          waitState: outcome.waitState,
        });
      }
      return;
    }

    await upsertCheckpoint(workflow.db, {
      scopeType: 'operation',
      scopeId: operationId,
      stepKey: 'hitl',
      executionId: executionId ?? null,
      jobId: hitlJobId,
      status: 'completed',
      leaseExpiresAt: null,
      payload: {
        resumedBy: resumedBy ?? null,
        resumedAt: new Date().toISOString(),
      },
    });

    await settlePendingWorkflowJob({
      workflow,
      jobId: hitlJobId,
      executionId,
      status: JOB_STATUS.RESOLVED,
      result: { operationId, hitlRequired: true, resumed: true },
    });
  } catch (error: unknown) {
    const aborted = Boolean(signal?.aborted);
    const message = error instanceof Error ? error.message : String(error);
    await upsertCheckpoint(workflow.db, {
      scopeType: 'operation',
      scopeId: operationId,
      stepKey: 'hitl',
      executionId: executionId ?? null,
      jobId: hitlJobId,
      status: aborted ? 'cancelled' : 'failed',
      leaseExpiresAt: null,
      payload: { error: message },
    });
    if (aborted) {
      return;
    }
    await service.orchestrator.finalizeOperationFailed({
      operationId,
      error,
      urlPrefix,
    });
    await settlePendingWorkflowJob({
      workflow,
      jobId: hitlJobId,
      executionId,
      status: JOB_STATUS.ERROR,
      result: { operationId, error: message },
    });
  }
}

export async function executeAndSettlePipeStep(params: {
  workflow: WorkflowPlugin;
  service: DocumentUnderstandingDomainService;
  jobId: number;
  stepKey: string;
  executionId: ID;
  workflowJobId: ID;
  ownerToken: string;
  signal?: AbortSignal;
  processor?: Processor;
}): Promise<void> {
  const { workflow, service, jobId, stepKey, executionId, workflowJobId, ownerToken, signal, processor } = params;
  try {
    const outcome = await runWithCheckpointHeartbeat(
      workflow.db,
      { scopeType: 'pipeline_job', scopeId: String(jobId), stepKey, status: 'running' },
      () =>
        service.pipelineExecutor.executePipelineStepDomain({
          jobId,
          stepKey,
          signal,
        }),
    );

    if (outcome.kind === 'waiting_child_op') {
      await upsertCheckpoint(workflow.db, {
        scopeType: 'pipeline_job',
        scopeId: String(jobId),
        stepKey,
        executionId: String(executionId),
        jobId: String(workflowJobId),
        status: 'waiting_child_op',
        ownerToken,
        leaseExpiresAt: null,
        payload: {
          outputAlias: outcome.outputAlias,
          childOperationId: outcome.childOperationId,
        },
      });
      await settleParentPipelineStepsForChildOperation(workflow, service, outcome.childOperationId);
      return;
    }

    if (outcome.kind === 'waiting_webhook') {
      await upsertCheckpoint(workflow.db, {
        scopeType: 'pipeline_job',
        scopeId: String(jobId),
        stepKey,
        executionId: String(executionId),
        jobId: String(workflowJobId),
        status: 'waiting_webhook',
        ownerToken,
        leaseExpiresAt: null,
        payload: {
          outputAlias: outcome.outputAlias,
          taskId: outcome.taskId,
        },
      });
      return;
    }

    await upsertCheckpoint(workflow.db, {
      scopeType: 'pipeline_job',
      scopeId: String(jobId),
      stepKey,
      executionId: String(executionId),
      jobId: String(workflowJobId),
      status: 'completed',
      ownerToken,
      leaseExpiresAt: null,
      payload: {
        outputAlias: outcome.outputAlias,
        skipped: outcome.kind === 'skipped',
        responsePayload: outcome.kind === 'completed' ? outcome.responsePayload : null,
      },
    });

    await settlePendingWorkflowJob({
      workflow,
      jobId: workflowJobId,
      executionId,
      status: JOB_STATUS.RESOLVED,
      result: {
        jobId,
        stepKey,
        skipped: outcome.kind === 'skipped',
        ...(outcome.kind === 'completed' && outcome.operationId ? { operationId: outcome.operationId } : {}),
      },
      processor,
    });
  } catch (error: unknown) {
    const aborted = Boolean(signal?.aborted);
    const message = error instanceof Error ? error.message : String(error);
    await upsertCheckpoint(workflow.db, {
      scopeType: 'pipeline_job',
      scopeId: String(jobId),
      stepKey,
      executionId: String(executionId),
      jobId: String(workflowJobId),
      status: aborted ? 'cancelled' : 'failed',
      ownerToken,
      leaseExpiresAt: null,
      payload: { error: message },
    });
    await service.pipelineExecutor.failPipelineJob(jobId, message, aborted);
    if (aborted) {
      return;
    }

    await settlePendingWorkflowJob({
      workflow,
      jobId: workflowJobId,
      executionId,
      status: JOB_STATUS.ERROR,
      result: { jobId, stepKey, error: message },
      processor,
    });
  }
}

/* ─── Managed Operation Workflow Instructions ─────────────────────── */

export class DuOpPrepareInstruction extends Instruction {
  async run(_node: FlowNodeModel, _prevJob: unknown, processor: Processor) {
    const { operationId } = parseOperationTriggerContext(processor);
    if (!(await assertSafeOperationWorkflow(this.workflow.app, processor.execution.workflowId))) {
      throw new Error('DU_WORKFLOW_GRAPH_UNSAFE');
    }

    const service = resolveDomainService(this.workflow.app);
    await service.ensureInitialized();

    const executionId = String(processor.execution.id);
    const [claimedCount] = await this.workflow.db.getCollection('doc_understanding_operations').model.update(
      { executionId },
      {
        where: {
          operationId,
          state: { [Op.notIn]: [...TERMINAL_STATES] },
          [Op.or]: [{ executionId: null }, { executionId }],
        },
      },
    );

    if (!claimedCount) {
      const existing = await this.workflow.db.getRepository('doc_understanding_operations').findOne({
        filter: { operationId },
      });
      const existingPlain = existing ? toPlain<{ state?: string; executionId?: string | null }>(existing) : null;
      if (
        !existingPlain ||
        TERMINAL_STATES.has(String(existingPlain.state || '')) ||
        String(existingPlain.executionId || '') !== executionId
      ) {
        await processor.exit();
        return;
      }
    }

    await service.orchestrator.markOperationRunning(operationId, executionId);
    return {
      status: JOB_STATUS.RESOLVED,
      result: { operationId, executionId, stage: 'prepared' },
    };
  }
}

export class DuOpExecuteInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly trackWork?: BackgroundWorkTracker,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: unknown, processor: Processor) {
    const { operationId } = parseOperationTriggerContext(processor);
    const service = resolveDomainService(this.workflow.app);
    await service.ensureInitialized();

    const existingCp = await this.workflow.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
      filter: { scopeType: 'operation', scopeId: operationId, stepKey: 'execute' },
    });
    if (existingCp) {
      const plainCp = toPlain<{ status: string; payload?: DomainExecutionOutcome }>(existingCp);
      if (plainCp.status === 'completed' && plainCp.payload) {
        return {
          status: JOB_STATUS.RESOLVED,
          result: {
            operationId,
            outcomeKind: plainCp.payload.kind,
            reusedCheckpoint: true,
          },
        };
      }
    }

    const upstreamId =
      isRecord(prevJob) && (typeof prevJob.id === 'number' || typeof prevJob.id === 'string') ? prevJob.id : null;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId,
      result: { operationId, stage: 'executing' },
    });

    const ownerToken = randomUUID();
    await upsertCheckpoint(this.workflow.db, {
      scopeType: 'operation',
      scopeId: operationId,
      stepKey: 'execute',
      executionId: String(processor.execution.id),
      jobId: String(job.id),
      status: 'running',
      ownerToken,
      leaseExpiresAt: new Date(Date.now() + STEP_LEASE_MS),
    });

    const abort = processor.createBackgroundAbortHandle();
    await processor.exit();

    const runStep = async (signal: AbortSignal) => {
      try {
        await executeAndSettleOpStep({
          workflow: this.workflow,
          service,
          operationId,
          executionId: processor.execution.id,
          jobId: job.id,
          ownerToken,
          signal,
          processor,
        });
      } finally {
        abort.dispose();
      }
    };

    if (this.trackWork) {
      this.trackWork(`op:${operationId}`, runStep, abort.signal);
    } else {
      runStep(abort.signal).catch((err: unknown) => {
        processor.logger.error('Document Understanding execute step failed unexpectedly', err);
      });
    }
  }

  async resume(_node: FlowNodeModel, job: IJob, processor: Processor): Promise<IJob | void> {
    if (job.status === JOB_STATUS.PENDING) {
      await processor.exit();
      return;
    }
    return job;
  }
}

export class DuOpHitlInstruction extends Instruction {
  async run(node: FlowNodeModel, prevJob: unknown, processor: Processor) {
    const { operationId } = parseOperationTriggerContext(processor);
    const service = resolveDomainService(this.workflow.app);
    await service.ensureInitialized();

    const executeCpRow = await this.workflow.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
      filter: { scopeType: 'operation', scopeId: operationId, stepKey: 'execute' },
    });
    const executeCp = executeCpRow ? toPlain<{ payload?: DomainExecutionOutcome }>(executeCpRow) : null;
    if (!executeCp?.payload) {
      throw new Error('DU_EXECUTE_CHECKPOINT_MISSING');
    }

    if (executeCp.payload.kind !== 'waiting_input') {
      return {
        status: JOB_STATUS.RESOLVED,
        result: { operationId, hitlRequired: false },
      };
    }

    const hitlCpRow = await this.workflow.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
      filter: { scopeType: 'operation', scopeId: operationId, stepKey: 'hitl' },
    });
    const hitlCp = hitlCpRow ? toPlain<{ status: string }>(hitlCpRow) : null;
    if (hitlCp?.status === 'completed') {
      return {
        status: JOB_STATUS.RESOLVED,
        result: { operationId, hitlRequired: true, resumed: true },
      };
    }

    const upstreamId =
      isRecord(prevJob) && (typeof prevJob.id === 'number' || typeof prevJob.id === 'string') ? prevJob.id : null;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId,
      result: { operationId, hitlRequired: true, waitId: executeCp.payload.waitState.waitId },
    });

    await upsertCheckpoint(this.workflow.db, {
      scopeType: 'operation',
      scopeId: operationId,
      stepKey: 'hitl',
      executionId: String(processor.execution.id),
      jobId: String(job.id),
      status: 'waiting_input',
      leaseExpiresAt: null,
      payload: {
        waitId: executeCp.payload.waitState.waitId,
        checkpointData: executeCp.payload.checkpointData,
        waitState: executeCp.payload.waitState,
        nodeId: node.id,
        workflowId: processor.execution.workflowId,
      },
    });

    await processor.exit();

    // Create Task Center todo rows and badge counters before transitioning `state = WAITING_INPUT`,
    // so callers waking on `WAITING_INPUT` immediately observe both the pending job and Task Center tasks.
    await ensureHitlTasksForOperation(this.workflow, {
      operationId,
      jobId: job.id,
      nodeId: node.id,
      executionId: processor.execution.id,
      workflowId: processor.execution.workflowId,
      waitState: executeCp.payload.waitState,
    });

    await service.orchestrator.markOperationWaitingInput({
      operationId,
      outcome: executeCp.payload,
    });
  }

  async resume(_node: FlowNodeModel, job: IJob, processor: Processor): Promise<IJob | void> {
    if (job.status === JOB_STATUS.PENDING) {
      await processor.exit();
      return;
    }
    return job;
  }
}

export class DuOpFinalizeInstruction extends Instruction {
  async run(_node: FlowNodeModel, _prevJob: unknown, processor: Processor) {
    const { operationId } = parseOperationTriggerContext(processor);
    const service = resolveDomainService(this.workflow.app);
    await service.ensureInitialized();

    const executeCpRow = await this.workflow.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
      filter: { scopeType: 'operation', scopeId: operationId, stepKey: 'execute' },
    });
    const executeCp = executeCpRow ? toPlain<{ payload?: DomainExecutionOutcome }>(executeCpRow) : null;

    if (!executeCp?.payload || executeCp.payload.kind !== 'completed') {
      const err = new Error('Operation execution checkpoint is incomplete before finalize');
      await service.orchestrator.finalizeOperationFailed({ operationId, error: err });
      return {
        status: JOB_STATUS.ERROR,
        result: { operationId, error: err.message },
      };
    }

    try {
      await service.orchestrator.finalizeOperationCompleted({
        operationId,
        outcome: executeCp.payload as CompletedDomainOutcome,
      });
      return {
        status: JOB_STATUS.RESOLVED,
        result: { operationId, state: 'SUCCEEDED' },
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await service.orchestrator.finalizeOperationFailed({ operationId, error });
      return {
        status: JOB_STATUS.ERROR,
        result: { operationId, error: message },
      };
    }
  }
}

/* ─── Managed Pipeline Workflow Instructions ──────────────────────── */

export class DuPipePrepareInstruction extends Instruction {
  async run(_node: FlowNodeModel, _prevJob: unknown, processor: Processor) {
    const { jobId } = parsePipelineTriggerContext(processor);
    if (!(await assertSafePipelineWorkflow(this.workflow.app, processor.execution.workflowId))) {
      throw new Error('DU_PIPELINE_WORKFLOW_UNSAFE');
    }

    const service = resolveDomainService(this.workflow.app);
    await service.ensureInitialized();

    const executionId = String(processor.execution.id);
    const [claimedCount] = await this.workflow.db.getCollection('doc_understanding_jobs').model.update(
      { executionId },
      {
        where: {
          id: jobId,
          status: { [Op.notIn]: ['completed', 'failed', 'cancelled', 'timeout'] },
          [Op.or]: [{ executionId: null }, { executionId }],
        },
      },
    );

    if (!claimedCount) {
      const existing = await this.workflow.db.getRepository('doc_understanding_jobs').findOne({
        filterByTk: jobId,
      });
      const existingPlain = existing ? toPlain<{ status?: string; executionId?: string | null }>(existing) : null;
      if (
        !existingPlain ||
        ['completed', 'failed', 'cancelled', 'timeout'].includes(String(existingPlain.status || '')) ||
        String(existingPlain.executionId || '') !== executionId
      ) {
        await processor.exit();
        return;
      }
    }

    const { stepKeys, pipelineName } = await service.pipelineExecutor.preparePipelineJob(jobId, executionId);
    return {
      status: JOB_STATUS.RESOLVED,
      result: {
        jobId,
        pipelineName,
        stepKeys,
      },
    };
  }
}

export class DuPipeStepInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly trackWork?: BackgroundWorkTracker,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: unknown, processor: Processor) {
    const { jobId } = parsePipelineTriggerContext(processor);
    const parsedStepKey = processor.getParsedValue(node.config.stepKey, node.id);
    const stepKey = String(parsedStepKey ?? '').trim();
    if (!stepKey) {
      throw new Error('DU_PIPELINE_STEP_KEY_MISSING');
    }

    const service = resolveDomainService(this.workflow.app);
    await service.ensureInitialized();

    const existingCpRow = await this.workflow.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
      filter: { scopeType: 'pipeline_job', scopeId: String(jobId), stepKey },
    });
    if (existingCpRow) {
      const existingCp = toPlain<{ status: string }>(existingCpRow);
      if (existingCp.status === 'completed') {
        return {
          status: JOB_STATUS.RESOLVED,
          result: { jobId, stepKey, reusedCheckpoint: true },
        };
      }
    }

    const upstreamId =
      isRecord(prevJob) && (typeof prevJob.id === 'number' || typeof prevJob.id === 'string') ? prevJob.id : null;
    const job = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId,
      result: { jobId, stepKey, stage: 'running' },
    });

    const ownerToken = randomUUID();
    await upsertCheckpoint(this.workflow.db, {
      scopeType: 'pipeline_job',
      scopeId: String(jobId),
      stepKey,
      executionId: String(processor.execution.id),
      jobId: String(job.id),
      status: 'running',
      ownerToken,
      leaseExpiresAt: new Date(Date.now() + STEP_LEASE_MS),
    });

    const abort = processor.createBackgroundAbortHandle();
    await processor.exit();

    const runStep = async (signal: AbortSignal) => {
      try {
        await executeAndSettlePipeStep({
          workflow: this.workflow,
          service,
          jobId,
          stepKey,
          executionId: processor.execution.id,
          workflowJobId: job.id,
          ownerToken,
          signal,
          processor,
        });
      } finally {
        abort.dispose();
      }
    };

    if (this.trackWork) {
      this.trackWork(`pipe:${jobId}:${stepKey}`, runStep, abort.signal);
    } else {
      runStep(abort.signal).catch((err: unknown) => {
        processor.logger.error('Document Understanding pipeline step failed unexpectedly', err);
      });
    }
  }

  async resume(_node: FlowNodeModel, job: IJob, processor: Processor): Promise<IJob | void> {
    if (job.status === JOB_STATUS.PENDING) {
      await processor.exit();
      return;
    }
    return job;
  }
}

export class DuPipeFinalizeInstruction extends Instruction {
  async run(_node: FlowNodeModel, _prevJob: unknown, processor: Processor) {
    const { jobId } = parsePipelineTriggerContext(processor);
    const service = resolveDomainService(this.workflow.app);
    await service.ensureInitialized();

    try {
      const summary = await service.pipelineExecutor.finalizePipelineJob(jobId);
      return {
        status: JOB_STATUS.RESOLVED,
        result: summary,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await service.pipelineExecutor.failPipelineJob(jobId, message, false);
      return {
        status: JOB_STATUS.ERROR,
        result: { jobId, error: message },
      };
    }
  }
}
