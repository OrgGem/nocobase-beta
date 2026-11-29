// SPDX-License-Identifier: Apache-2.0

import type { Context } from '@nocobase/actions';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  abortExecution,
  EXECUTION_REASON,
  EXECUTION_STATUS,
  getExecutionLockKey,
  JOB_STATUS,
} from '@nocobase/plugin-workflow';
import { Plugin } from '@nocobase/server';
import type {
  DocumentUnderstandingDomainService,
  DuOperationState,
  ManagedWorkflowRevisionInfo,
  WorkflowQueueAdapter,
  WorkflowQueueStatus,
} from './domain-types';
import { guardManagedDuWorkflowActions } from './guards';
import {
  DuOpExecuteInstruction,
  DuOpFinalizeInstruction,
  DuOpHitlInstruction,
  DuOpPrepareInstruction,
  DuPipeFinalizeInstruction,
  DuPipePrepareInstruction,
  DuPipeStepInstruction,
  resolveDomainService,
  resumeSavedJob,
  settleParentPipelineStepsForChildOperation,
  upsertCheckpoint,
} from './instructions';
import { assertSafeOperationWorkflow, assertSafePipelineWorkflow, setupWorkflows } from './provision';
import { WORKFLOW_OP_KEY, WORKFLOW_PIPE_KEY } from './templates';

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

export class PluginWorkflowDocumentUnderstandingServer extends Plugin implements WorkflowQueueAdapter {
  private timer: NodeJS.Timeout | null = null;
  private reconciliation?: Promise<void>;
  private stopping = false;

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
    ].every((name) => Boolean(this.db.getCollection(name)));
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

  /* ─── WorkflowQueueAdapter Implementation ───────────────────────── */

  async getStatus(): Promise<WorkflowQueueStatus> {
    const wf = this.workflowPlugin();
    if (!wf || !this.domainCollectionsReady()) {
      return {
        available: false,
        pluginEnabled: true,
        operationWorkflow: null,
        pipelineWorkflow: null,
      };
    }
    const [operationWorkflow, pipelineWorkflow] = await Promise.all([
      this.getRevisionInfo(WORKFLOW_OP_KEY, assertSafeOperationWorkflow),
      this.getRevisionInfo(WORKFLOW_PIPE_KEY, assertSafePipelineWorkflow),
    ]);
    const available = Boolean(
      operationWorkflow?.enabled && operationWorkflow.safe && pipelineWorkflow?.enabled && pipelineWorkflow.safe,
    );
    return {
      available,
      pluginEnabled: true,
      operationWorkflow,
      pipelineWorkflow,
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

  async prepareOperationDispatch(): Promise<{ workflowKey: string; workflowRevisionId: string }> {
    let opRev = await this.getRevisionInfo(WORKFLOW_OP_KEY, assertSafeOperationWorkflow);
    if (!opRev || !opRev.safe || !opRev.enabled) {
      await this.setup();
      opRev = await this.getRevisionInfo(WORKFLOW_OP_KEY, assertSafeOperationWorkflow);
    }
    if (!opRev || !opRev.safe || !opRev.enabled) {
      throw new Error('Managed Document Understanding operation workflow is not available');
    }
    return {
      workflowKey: WORKFLOW_OP_KEY,
      workflowRevisionId: String(opRev.id),
    };
  }

  async preparePipelineDispatch(): Promise<{ workflowKey: string; workflowRevisionId: string }> {
    let pipeRev = await this.getRevisionInfo(WORKFLOW_PIPE_KEY, assertSafePipelineWorkflow);
    if (!pipeRev || !pipeRev.safe || !pipeRev.enabled) {
      await this.setup();
      pipeRev = await this.getRevisionInfo(WORKFLOW_PIPE_KEY, assertSafePipelineWorkflow);
    }
    if (!pipeRev || !pipeRev.safe || !pipeRev.enabled) {
      throw new Error('Managed Document Understanding pipeline workflow is not available');
    }
    return {
      workflowKey: WORKFLOW_PIPE_KEY,
      workflowRevisionId: String(pipeRev.id),
    };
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

  async cancelOperationExecution(_operationId: string, executionId?: string | null): Promise<void> {
    await this.abortExecutionById(executionId);
  }

  async cancelPipelineExecution(_jobId: number, executionId?: string | null): Promise<void> {
    await this.abortExecutionById(executionId);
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
      payload?: { checkpointData?: Record<string, unknown> };
    }>(hitlCpRow);

    const hitlJobId = hitlCp.jobId;
    const executionId = params.executionId || hitlCp.executionId;
    if (!hitlJobId) {
      throw new Error(`Pending workflow job ID missing for HITL operation ${params.operationId}`);
    }

    // Run resumed domain step and settle the waiting `du_op_hitl` job so `workflow.resume` advances to `du_op_finalize`.
    const settleResume = async () => {
      try {
        const outcome = await service.orchestrator.executeOperationDomain({
          operationId: params.operationId,
          resumedInput: params.resumedInput,
          checkpointData: hitlCp.payload?.checkpointData,
        });

        await upsertCheckpoint(this.db, {
          scopeType: 'operation',
          scopeId: params.operationId,
          stepKey: 'execute',
          executionId: executionId ?? null,
          status: 'completed',
          payload: outcome as unknown as Record<string, unknown>,
        });

        if (outcome.kind === 'waiting_input') {
          await upsertCheckpoint(this.db, {
            scopeType: 'operation',
            scopeId: params.operationId,
            stepKey: 'hitl',
            executionId: executionId ?? null,
            jobId: hitlJobId,
            status: 'waiting_input',
            payload: {
              waitId: outcome.waitState.waitId,
              checkpointData: outcome.checkpointData,
            },
          });
          await service.orchestrator.markOperationWaitingInput({
            operationId: params.operationId,
            outcome,
            urlPrefix: params.urlPrefix,
          });
          return;
        }

        await upsertCheckpoint(this.db, {
          scopeType: 'operation',
          scopeId: params.operationId,
          stepKey: 'hitl',
          executionId: executionId ?? null,
          jobId: hitlJobId,
          status: 'completed',
          payload: {
            resumedBy: params.resumedBy ?? null,
            resumedAt: new Date().toISOString(),
          },
        });

        const settleJobAndResume = async () => {
          const [updatedCount] = await this.db.getCollection('jobs').model.update(
            {
              status: JOB_STATUS.RESOLVED,
              result: { operationId: params.operationId, hitlRequired: true, resumed: true },
            },
            {
              where: { id: hitlJobId, status: JOB_STATUS.PENDING },
            },
          );
          if (updatedCount > 0) {
            await resumeSavedJob(workflow, hitlJobId);
          }
        };

        if (executionId) {
          const lock = await this.app.lockManager.tryAcquire(getExecutionLockKey(executionId), 60_000);
          await lock.runExclusive(settleJobAndResume, 60_000);
        } else {
          await settleJobAndResume();
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        await service.orchestrator.finalizeOperationFailed({
          operationId: params.operationId,
          error,
          urlPrefix: params.urlPrefix,
        });
        const [updatedCount] = await this.db.getCollection('jobs').model.update(
          {
            status: JOB_STATUS.ERROR,
            result: { operationId: params.operationId, error: message },
          },
          {
            where: { id: hitlJobId, status: JOB_STATUS.PENDING },
          },
        );
        if (updatedCount > 0) {
          await resumeSavedJob(workflow, hitlJobId);
        }
      }
    };

    settleResume().catch((err: unknown) => {
      this.app.logger.error(`Failed settling HITL resume for operation ${params.operationId}`, err);
    });
  }

  async onOperationSettled(params: {
    operationId: string;
    parentJobId?: number;
    state: DuOperationState;
  }): Promise<void> {
    if (!params.parentJobId) return;
    const workflow = this.workflowPlugin();
    const service = this.tryGetDomainService();
    if (!workflow || !service) return;
    await settleParentPipelineStepsForChildOperation(workflow, service, params.operationId);
  }

  async resumeExternalWebhook(params: { taskId: string; payload: Record<string, unknown> }): Promise<boolean> {
    const workflow = this.workflowPlugin();
    const service = this.tryGetDomainService();
    if (!workflow || !service) return false;

    const cpRepo = this.db.getRepository(CHECKPOINTS_COLLECTION);
    const waitingRows = await cpRepo.find({
      filter: { scopeType: 'pipeline_job', status: 'waiting_webhook' },
    });

    for (const row of waitingRows) {
      const cp = toPlain<{
        id: number;
        scopeId: string;
        stepKey: string;
        executionId?: string | null;
        jobId?: string | null;
        payload?: Record<string, unknown>;
      }>(row);

      if (!cp.payload || cp.payload.taskId !== params.taskId || !cp.jobId) continue;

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

      const [updatedCount] = await this.db.getCollection('jobs').model.update(
        {
          status: JOB_STATUS.RESOLVED,
          result: { jobId: parentJobId, stepKey: cp.stepKey, taskId: params.taskId },
        },
        {
          where: { id: cp.jobId, status: JOB_STATUS.PENDING },
        },
      );
      if (updatedCount > 0) {
        await resumeSavedJob(workflow, cp.jobId);
      }
      return true;
    }

    return false;
  }

  /* ─── Bounded Periodic Reconciler ──────────────────────────────── */

  private async reconcile(): Promise<void> {
    if (!this.domainCollectionsReady()) return;
    const service = this.tryGetDomainService();
    if (!service) return;

    try {
      service.registerWorkflowAdapter(this);
      const workflow = this.workflowPlugin();

      if (workflow) {
        const cutoff = new Date(Date.now() - 20_000);
        const stuckQueued = await this.db.getRepository('executions').find({
          filter: {
            key: { $in: [WORKFLOW_OP_KEY, WORKFLOW_PIPE_KEY] },
            status: null,
            dispatched: { $ne: true },
            createdAt: { $lt: cutoff },
          },
          limit: 20,
        });
        for (const exec of stuckQueued) {
          await workflow.start(exec as never).catch(() => undefined);
        }
      }

      // Sync any active operations whose workflow execution terminated unexpectedly (e.g., manual abort or timeout).
      const activeOps = await this.db.getRepository('doc_understanding_operations').find({
        filter: {
          state: { $in: ['ACCEPTED', 'QUEUED', 'RUNNING'] },
          executionId: { $ne: null },
        },
        limit: 50,
      });

      for (const opRow of activeOps) {
        const op = toPlain<{ operationId: string; executionId?: string | null }>(opRow);
        if (!op.executionId) continue;
        const exec = await this.db.getRepository('executions').findOne({ filterByTk: op.executionId });
        if (!exec) continue;
        if (exec.status === EXECUTION_STATUS.CANCELED || exec.status === EXECUTION_STATUS.ABORTED) {
          await service.orchestrator.cancelOperation('*', op.operationId).catch(() => undefined);
        } else if (exec.status != null && exec.status < 0) {
          await service.orchestrator.finalizeOperationFailed({
            operationId: op.operationId,
            error: new Error(`Workflow execution #${op.executionId} terminated with status ${String(exec.status)}`),
          });
        }
      }

      // Sync any active pipeline jobs whose workflow execution terminated unexpectedly.
      const activeJobs = await this.db.getRepository('doc_understanding_jobs').find({
        filter: {
          workflowKey: WORKFLOW_PIPE_KEY,
          status: { $in: ['pending', 'running', 'polling'] },
          executionId: { $ne: null },
        },
        limit: 50,
      });

      for (const jobRow of activeJobs) {
        const j = toPlain<{ id: number; executionId?: string | null }>(jobRow);
        if (!j.executionId) continue;
        const exec = await this.db.getRepository('executions').findOne({ filterByTk: j.executionId });
        if (!exec) continue;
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
    } catch (err) {
      this.app.logger.warn('Document Understanding workflow reconciler warning:', err);
    }
  }

  /* ─── Plugin Lifecycle ─────────────────────────────────────────── */

  async load() {
    const workflow = this.workflowPlugin();
    if (workflow?.registerInstruction) {
      workflow.registerInstruction('du-managed-op-prepare', new DuOpPrepareInstruction(workflow));
      workflow.registerInstruction('du-managed-op-execute', new DuOpExecuteInstruction(workflow));
      workflow.registerInstruction('du-managed-op-hitl', new DuOpHitlInstruction(workflow));
      workflow.registerInstruction('du-managed-op-finalize', new DuOpFinalizeInstruction(workflow));
      workflow.registerInstruction('du-managed-pipe-prepare', new DuPipePrepareInstruction(workflow));
      workflow.registerInstruction('du-managed-pipe-step', new DuPipeStepInstruction(workflow));
      workflow.registerInstruction('du-managed-pipe-finalize', new DuPipeFinalizeInstruction(workflow));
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
      },
    });

    this.app.acl.registerSnippet({
      name: `pm.${this.name}`,
      actions: ['workflowDocumentUnderstanding:*'],
    });

    this.app.on('afterStart', this.start);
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
    await this.reconciliation;
  };

  private dispose = async () => {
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
