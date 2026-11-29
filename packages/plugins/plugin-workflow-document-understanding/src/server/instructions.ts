// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import { Op } from 'sequelize';
import {
  EXECUTION_STATUS,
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
import { assertSafeOperationWorkflow, assertSafePipelineWorkflow, type ID } from './provision';
import { WORKFLOW_OP_KEY, WORKFLOW_PIPE_KEY } from './templates';

const CHECKPOINTS_COLLECTION = 'doc_understanding_checkpoints';
const TERMINAL_STATES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT']);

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

export async function resumeSavedJob(workflow: WorkflowPlugin, jobId: ID, processor?: Processor): Promise<void> {
  const job = await workflow.db.getRepository('jobs').findOne({ filterByTk: jobId });
  if (!job) return;
  try {
    const execution = await job.getExecution();
    if (!execution || execution.status !== EXECUTION_STATUS.STARTED) return;
    await workflow.resume(job);
  } catch (error) {
    processor?.logger.error('Document Understanding workflow checkpoint saved, but workflow.resume failed', {
      jobId: String(jobId),
      message: error instanceof Error ? error.message : String(error),
    });
  }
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
      const [updatedCount] = await workflow.db.getCollection('jobs').model.update(
        {
          status: JOB_STATUS.RESOLVED,
          result: { jobId: parentJobId, stepKey: cp.stepKey, childOperationId },
        },
        {
          where: { id: cp.jobId, status: JOB_STATUS.PENDING },
        },
      );
      if (updatedCount > 0) {
        await resumeSavedJob(workflow, cp.jobId);
      }
    } else {
      const errMsg =
        opRecord.errorProblem?.detail ||
        opRecord.errorProblem?.title ||
        `Child operation ${childOperationId} ended as ${opRecord.state}`;
      await cpRepo.update({
        filterByTk: cp.id,
        values: {
          status: opRecord.state === 'CANCELLED' ? 'cancelled' : 'failed',
          payload: { ...cp.payload, error: errMsg },
        },
      });
      await service.pipelineExecutor.failPipelineJob(parentJobId, errMsg, opRecord.state === 'CANCELLED');
      const [updatedCount] = await workflow.db.getCollection('jobs').model.update(
        {
          status: opRecord.state === 'CANCELLED' ? JOB_STATUS.ABORTED : JOB_STATUS.ERROR,
          result: { jobId: parentJobId, stepKey: cp.stepKey, error: errMsg },
        },
        {
          where: { id: cp.jobId, status: JOB_STATUS.PENDING },
        },
      );
      if (updatedCount > 0 && opRecord.state !== 'CANCELLED') {
        await resumeSavedJob(workflow, cp.jobId);
      }
    }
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
    });

    const abort = processor.createBackgroundAbortHandle();
    await processor.exit();

    const finish = async () => {
      try {
        const outcome = await service.orchestrator.executeOperationDomain({
          operationId,
          signal: abort.signal,
        });

        await upsertCheckpoint(this.workflow.db, {
          scopeType: 'operation',
          scopeId: operationId,
          stepKey: 'execute',
          executionId: String(processor.execution.id),
          jobId: String(job.id),
          status: 'completed',
          ownerToken,
          payload: outcome as unknown as Record<string, unknown>,
        });

        const [updatedCount] = await this.workflow.db.getCollection('jobs').model.update(
          {
            status: JOB_STATUS.RESOLVED,
            result: {
              operationId,
              outcomeKind: outcome.kind,
              model: outcome.usage.model,
              inputTokens: outcome.usage.inputTokens,
              outputTokens: outcome.usage.outputTokens,
            },
          },
          {
            where: {
              id: job.id,
              executionId: processor.execution.id,
              status: JOB_STATUS.PENDING,
            },
          },
        );
        if (updatedCount > 0) {
          await resumeSavedJob(this.workflow, job.id, processor);
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        await upsertCheckpoint(this.workflow.db, {
          scopeType: 'operation',
          scopeId: operationId,
          stepKey: 'execute',
          executionId: String(processor.execution.id),
          jobId: String(job.id),
          status: abort.signal.aborted ? 'cancelled' : 'failed',
          ownerToken,
          payload: { error: message },
        });
        await service.orchestrator.finalizeOperationFailed({ operationId, error });

        const [updatedCount] = await this.workflow.db.getCollection('jobs').model.update(
          {
            status: abort.signal.aborted ? JOB_STATUS.ABORTED : JOB_STATUS.ERROR,
            result: { operationId, error: message },
          },
          {
            where: {
              id: job.id,
              executionId: processor.execution.id,
              status: JOB_STATUS.PENDING,
            },
          },
        );
        if (updatedCount > 0 && !abort.signal.aborted) {
          await resumeSavedJob(this.workflow, job.id, processor);
        }
      } finally {
        abort.dispose();
      }
    };

    finish().catch((err: unknown) => {
      processor.logger.error('Document Understanding execute step failed unexpectedly', err);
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
      payload: {
        waitId: executeCp.payload.waitState.waitId,
        checkpointData: executeCp.payload.checkpointData,
      },
    });

    await service.orchestrator.markOperationWaitingInput({
      operationId,
      outcome: executeCp.payload,
    });

    await processor.exit();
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
    });

    const abort = processor.createBackgroundAbortHandle();
    await processor.exit();

    const finish = async () => {
      try {
        const outcome = await service.pipelineExecutor.executePipelineStepDomain({
          jobId,
          stepKey,
          signal: abort.signal,
        });

        if (outcome.kind === 'waiting_child_op') {
          await upsertCheckpoint(this.workflow.db, {
            scopeType: 'pipeline_job',
            scopeId: String(jobId),
            stepKey,
            executionId: String(processor.execution.id),
            jobId: String(job.id),
            status: 'waiting_child_op',
            ownerToken,
            payload: {
              outputAlias: outcome.outputAlias,
              childOperationId: outcome.childOperationId,
            },
          });
          await settleParentPipelineStepsForChildOperation(this.workflow, service, outcome.childOperationId);
          return;
        }

        if (outcome.kind === 'waiting_webhook') {
          await upsertCheckpoint(this.workflow.db, {
            scopeType: 'pipeline_job',
            scopeId: String(jobId),
            stepKey,
            executionId: String(processor.execution.id),
            jobId: String(job.id),
            status: 'waiting_webhook',
            ownerToken,
            payload: {
              outputAlias: outcome.outputAlias,
              taskId: outcome.taskId,
            },
          });
          return;
        }

        await upsertCheckpoint(this.workflow.db, {
          scopeType: 'pipeline_job',
          scopeId: String(jobId),
          stepKey,
          executionId: String(processor.execution.id),
          jobId: String(job.id),
          status: 'completed',
          ownerToken,
          payload: {
            outputAlias: outcome.outputAlias,
            skipped: outcome.kind === 'skipped',
            responsePayload: outcome.kind === 'completed' ? outcome.responsePayload : null,
          },
        });

        const [updatedCount] = await this.workflow.db.getCollection('jobs').model.update(
          {
            status: JOB_STATUS.RESOLVED,
            result: {
              jobId,
              stepKey,
              skipped: outcome.kind === 'skipped',
              ...(outcome.kind === 'completed' && outcome.operationId ? { operationId: outcome.operationId } : {}),
            },
          },
          {
            where: {
              id: job.id,
              executionId: processor.execution.id,
              status: JOB_STATUS.PENDING,
            },
          },
        );
        if (updatedCount > 0) {
          await resumeSavedJob(this.workflow, job.id, processor);
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        await upsertCheckpoint(this.workflow.db, {
          scopeType: 'pipeline_job',
          scopeId: String(jobId),
          stepKey,
          executionId: String(processor.execution.id),
          jobId: String(job.id),
          status: abort.signal.aborted ? 'cancelled' : 'failed',
          ownerToken,
          payload: { error: message },
        });
        await service.pipelineExecutor.failPipelineJob(jobId, message, abort.signal.aborted);

        const [updatedCount] = await this.workflow.db.getCollection('jobs').model.update(
          {
            status: abort.signal.aborted ? JOB_STATUS.ABORTED : JOB_STATUS.ERROR,
            result: { jobId, stepKey, error: message },
          },
          {
            where: {
              id: job.id,
              executionId: processor.execution.id,
              status: JOB_STATUS.PENDING,
            },
          },
        );
        if (updatedCount > 0 && !abort.signal.aborted) {
          await resumeSavedJob(this.workflow, job.id, processor);
        }
      } finally {
        abort.dispose();
      }
    };

    finish().catch((err: unknown) => {
      processor.logger.error('Document Understanding pipeline step failed unexpectedly', err);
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
