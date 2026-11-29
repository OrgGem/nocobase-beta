// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { basename } from 'path';
import mime from 'mime-types';
import { Op } from 'sequelize';
import type { Application } from '@nocobase/server';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  getExecutionLockKey,
  Instruction,
  isLockAcquireError,
  JOB_STATUS,
  type FlowNodeModel,
  type JobModel,
  type Processor,
} from '@nocobase/plugin-workflow';
import { parsePageRangeString, TERMINAL_OPERATION_STATES, type DocumentSelection } from '../contracts/du-contracts';
import type { DocumentUnderstandingService } from '../services/DocumentUnderstandingService';
import type { DuPrincipal } from '../services/DuAccessService';
import { resolveUploadFilePath } from '../services/PipelineExecutor';

const CHECKPOINTS_COLLECTION = 'doc_understanding_checkpoints';
const USER_WF_SCOPE = 'user_workflow_node';
const SUBMIT_LEASE_MS = 30_000;

export interface DocumentUnderstandingNodeConfig {
  mode?: 'business_action' | 'pipeline';
  businessId?: 'document-core' | 'lc-checker' | 'example-review';
  action?: string;
  variant?: string;
  pipelineId?: number;
  files?: unknown;
  pages?: string;
  inputJson?: Record<string, unknown> | string;
  ignoreFail?: boolean;
}

interface UserWorkflowNodeCheckpointPayload {
  workflowId: number | string;
  nodeId: number | string;
  config: DocumentUnderstandingNodeConfig;
  ignoreFail: boolean;
  targetKind?: 'operation' | 'pipeline';
  operationId?: string;
  pipelineJobId?: number;
  tenantId?: string;
  artifactIds?: string[];
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPlain<T>(row: unknown): T {
  if (row && typeof row === 'object' && typeof (row as { toJSON?: () => T }).toJSON === 'function') {
    return (row as { toJSON: () => T }).toJSON();
  }
  return row as T;
}

function collectFileUrlStrings(rawFiles: unknown): string[] {
  if (!rawFiles) return [];
  if (typeof rawFiles === 'string') {
    return rawFiles
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(rawFiles)) {
    const urls: string[] = [];
    for (const item of rawFiles) {
      urls.push(...collectFileUrlStrings(item));
    }
    return urls;
  }
  if (isRecord(rawFiles)) {
    if (typeof rawFiles.url === 'string') return [rawFiles.url];
    if (typeof rawFiles.filename === 'string') return [`uploads/${rawFiles.filename}`];
  }
  return [];
}

function applyVariantToInput(action: string, variant: string | undefined, target: Record<string, unknown>): void {
  if (!variant || !variant.trim()) return;
  const v = variant.trim();
  if (action === 'ingest' || action === 'compare') {
    if (target.mode === undefined) target.mode = v;
  } else if (action === 'extract') {
    if (target.type === undefined) target.type = v;
  } else if (action === 'analyze' || action === 'generate') {
    if (target.task === undefined) target.task = v;
  } else if (action === 'transform') {
    if (target.variant === undefined) target.variant = v;
  }
}

function parseConfigInputJson(rawInputJson: DocumentUnderstandingNodeConfig['inputJson']): Record<string, unknown> {
  if (typeof rawInputJson === 'string' && rawInputJson.trim()) {
    const parsed: unknown = JSON.parse(rawInputJson);
    return isRecord(parsed) ? { ...parsed } : {};
  }
  if (isRecord(rawInputJson)) {
    return { ...rawInputJson };
  }
  return {};
}

function getWorkflowPlugin(app: Application): WorkflowPlugin | undefined {
  return (app.pm?.get?.('workflow') || app.pm?.get?.('@nocobase/plugin-workflow')) as WorkflowPlugin | undefined;
}

function resolveDuService(
  app: Application,
  explicit?: DocumentUnderstandingService,
): DocumentUnderstandingService | undefined {
  if (explicit) return explicit;
  const appWithService = app as Application & { documentUnderstandingService?: DocumentUnderstandingService };
  const pluginInstance = (app.pm?.get?.('plugin-document-understanding') || app.pm?.get?.('document-understanding')) as
    | { service?: DocumentUnderstandingService }
    | undefined;
  return pluginInstance?.service || appWithService.documentUnderstandingService;
}

function formatOperationSuccessResult(
  operationId: string,
  opRecord: {
    outputPayload?: Record<string, unknown> | null;
    usage?: unknown;
  },
): Record<string, unknown> {
  const payload = opRecord.outputPayload || {};
  return {
    operationId,
    state: 'SUCCEEDED',
    data: payload.data ?? payload,
    markdown: payload.markdown ?? null,
    text: payload.text ?? null,
    report: payload.report ?? null,
    verdict: payload.verdict ?? null,
    discrepancies: payload.discrepancies ?? null,
    usage: opRecord.usage ?? null,
  };
}

function formatPipelineSuccessResult(
  pipelineJobId: number,
  job: { operationId?: string | null; finalResult?: unknown; usage?: unknown },
): Record<string, unknown> {
  const finalObj = isRecord(job.finalResult) ? job.finalResult : { data: job.finalResult };
  return {
    jobId: pipelineJobId,
    operationId: job.operationId ?? null,
    state: 'SUCCEEDED',
    ...finalObj,
    usage: job.usage ?? finalObj.usage ?? null,
  };
}

async function upsertUserWorkflowNodeCheckpoint(
  app: Application,
  params: {
    jobId: string;
    executionId: string;
    status: 'submitting' | 'waiting' | 'completed' | 'failed' | 'cancelled';
    leaseExpiresAt?: Date | null;
    payload: UserWorkflowNodeCheckpointPayload;
  },
): Promise<void> {
  const repo = app.db.getRepository(CHECKPOINTS_COLLECTION);
  const existing = await repo.findOne({
    filter: { scopeType: USER_WF_SCOPE, scopeId: params.jobId, stepKey: 'node' },
  });
  const values = {
    scopeType: USER_WF_SCOPE,
    scopeId: params.jobId,
    stepKey: 'node',
    executionId: params.executionId,
    jobId: params.jobId,
    status: params.status,
    leaseExpiresAt: params.leaseExpiresAt ?? null,
    payload: params.payload,
  };
  if (existing) {
    const plain = toPlain<{ id: number }>(existing);
    await repo.update({ filterByTk: plain.id, values });
    return;
  }
  await repo.create({ values });
}

async function settlePendingUserWorkflowJob(params: {
  workflow: WorkflowPlugin;
  jobId: string;
  executionId: string;
  status: number;
  result: Record<string, unknown>;
  ignoreFail: boolean;
}): Promise<void> {
  const { workflow, jobId, executionId, status, result, ignoreFail } = params;
  const effectiveStatus =
    ignoreFail && (status === JOB_STATUS.ERROR || status === JOB_STATUS.FAILED) ? JOB_STATUS.RESOLVED : status;

  const doSettle = async (): Promise<boolean> => {
    const job = await workflow.db.getRepository('jobs').findOne({ filterByTk: jobId });
    if (!job || job.status !== JOB_STATUS.PENDING) return false;
    let execution = await job.getExecution();
    if (!execution) return false;
    const expired = await workflow.abortExecutionIfExpired(execution);
    if (expired) return false;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      execution = await job.getExecution();
      if (!execution) return false;
      if (execution.status === EXECUTION_STATUS.QUEUEING) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        continue;
      }
      if (execution.status !== EXECUTION_STATUS.STARTED) return false;
      break;
    }
    if (!execution || execution.status !== EXECUTION_STATUS.STARTED) return false;

    const [updatedCount] = await workflow.db.getCollection('jobs').model.update(
      {
        status: effectiveStatus,
        result,
      },
      {
        where: { id: jobId, status: JOB_STATUS.PENDING },
      },
    );
    return updatedCount > 0;
  };

  let updated = false;
  if (executionId) {
    let acquired = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        const lock = await workflow.app.lockManager.tryAcquire(getExecutionLockKey(executionId), 60_000);
        updated = await lock.runExclusive(doSettle, 60_000);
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
    if (!acquired) return;
  } else {
    updated = await doSettle();
  }

  if (updated && effectiveStatus !== JOB_STATUS.ABORTED) {
    const refreshed = await workflow.db.getRepository('jobs').findOne({ filterByTk: jobId });
    if (refreshed) {
      await workflow.resume(refreshed);
    }
  }
}

export async function settleUserWorkflowNodesForOperation(
  app: Application,
  explicitService: DocumentUnderstandingService | undefined,
  operationId: string,
): Promise<void> {
  if (!app.db.getCollection(CHECKPOINTS_COLLECTION)) return;
  const workflow = getWorkflowPlugin(app);
  const service = resolveDuService(app, explicitService);
  if (!workflow || !service) return;

  const waitingRows = await app.db.getRepository(CHECKPOINTS_COLLECTION).find({
    filter: { scopeType: USER_WF_SCOPE, status: 'waiting' },
  });
  if (!waitingRows.length) return;

  const matched = waitingRows
    .map((row) =>
      toPlain<{
        id: number;
        jobId?: string | null;
        executionId?: string | null;
        payload?: UserWorkflowNodeCheckpointPayload;
      }>(row),
    )
    .filter((cp) => cp.payload?.targetKind === 'operation' && cp.payload.operationId === operationId && cp.jobId);
  if (!matched.length) return;

  let opRecord;
  try {
    opRecord = await service.orchestrator.getOperationRecordOrThrow('*', operationId);
  } catch {
    return;
  }
  if (!TERMINAL_OPERATION_STATES.has(opRecord.state)) return;

  for (const cp of matched) {
    if (!cp.jobId || !cp.payload) continue;
    const isSuccess = opRecord.state === 'SUCCEEDED';
    const isCancelled = opRecord.state === 'CANCELLED';
    const cpStatus = isSuccess ? 'completed' : isCancelled ? 'cancelled' : 'failed';
    const errMsg =
      opRecord.errorProblem?.detail || opRecord.errorProblem?.title || `Operation ended in state ${opRecord.state}`;
    const jobResult = isSuccess
      ? formatOperationSuccessResult(operationId, opRecord)
      : { operationId, state: opRecord.state, error: errMsg };

    await app.db.getRepository(CHECKPOINTS_COLLECTION).update({
      filterByTk: cp.id,
      values: {
        status: cpStatus,
        leaseExpiresAt: null,
        payload: isSuccess ? cp.payload : { ...cp.payload, error: errMsg },
      },
    });

    await settlePendingUserWorkflowJob({
      workflow,
      jobId: cp.jobId,
      executionId: cp.executionId || '',
      status: isSuccess ? JOB_STATUS.RESOLVED : isCancelled ? JOB_STATUS.ABORTED : JOB_STATUS.ERROR,
      result: jobResult,
      ignoreFail: Boolean(cp.payload.ignoreFail),
    });
  }
}

export async function settleUserWorkflowNodesForPipelineJob(
  app: Application,
  explicitService: DocumentUnderstandingService | undefined,
  pipelineJobId: number,
): Promise<void> {
  if (!app.db.getCollection(CHECKPOINTS_COLLECTION)) return;
  const workflow = getWorkflowPlugin(app);
  const service = resolveDuService(app, explicitService);
  if (!workflow || !service) return;

  const waitingRows = await app.db.getRepository(CHECKPOINTS_COLLECTION).find({
    filter: { scopeType: USER_WF_SCOPE, status: 'waiting' },
  });
  if (!waitingRows.length) return;

  const matched = waitingRows
    .map((row) =>
      toPlain<{
        id: number;
        jobId?: string | null;
        executionId?: string | null;
        payload?: UserWorkflowNodeCheckpointPayload;
      }>(row),
    )
    .filter(
      (cp) => cp.payload?.targetKind === 'pipeline' && Number(cp.payload.pipelineJobId) === pipelineJobId && cp.jobId,
    );
  if (!matched.length) return;

  let pipeJob;
  try {
    pipeJob = await service.getJobStatus(pipelineJobId);
  } catch {
    return;
  }
  if (!['completed', 'failed', 'cancelled', 'timeout'].includes(pipeJob.status)) return;

  for (const cp of matched) {
    if (!cp.jobId || !cp.payload) continue;
    const isSuccess = pipeJob.status === 'completed';
    const isCancelled = pipeJob.status === 'cancelled';
    const cpStatus = isSuccess ? 'completed' : isCancelled ? 'cancelled' : 'failed';
    const errMsg = pipeJob.error || `Document pipeline job #${pipelineJobId} ended with status ${pipeJob.status}`;
    const jobResult = isSuccess
      ? formatPipelineSuccessResult(pipelineJobId, pipeJob)
      : { jobId: pipelineJobId, state: pipeJob.status.toUpperCase(), error: errMsg };

    await app.db.getRepository(CHECKPOINTS_COLLECTION).update({
      filterByTk: cp.id,
      values: {
        status: cpStatus,
        leaseExpiresAt: null,
        payload: isSuccess ? cp.payload : { ...cp.payload, error: errMsg },
      },
    });

    await settlePendingUserWorkflowJob({
      workflow,
      jobId: cp.jobId,
      executionId: cp.executionId || '',
      status: isSuccess ? JOB_STATUS.RESOLVED : isCancelled ? JOB_STATUS.ABORTED : JOB_STATUS.ERROR,
      result: jobResult,
      ignoreFail: Boolean(cp.payload.ignoreFail),
    });
  }
}

export async function cancelUserWorkflowNodesByExecution(
  app: Application,
  explicitService: DocumentUnderstandingService | undefined,
  executionId: string | number,
): Promise<void> {
  if (!app.db.getCollection(CHECKPOINTS_COLLECTION)) return;
  const service = resolveDuService(app, explicitService);
  if (!service) return;

  const activeRows = await app.db.getRepository(CHECKPOINTS_COLLECTION).find({
    filter: {
      scopeType: USER_WF_SCOPE,
      executionId: String(executionId),
      status: { $in: ['submitting', 'waiting'] },
    },
  });
  if (!activeRows.length) return;

  await service.ensureInitialized();
  for (const row of activeRows) {
    const cp = toPlain<{ id: number; payload?: UserWorkflowNodeCheckpointPayload }>(row);
    await app.db.getRepository(CHECKPOINTS_COLLECTION).update({
      filterByTk: cp.id,
      values: { status: 'cancelled', leaseExpiresAt: null },
    });
    if (cp.payload?.targetKind === 'operation' && cp.payload.operationId) {
      await service.orchestrator
        .cancelOperation(cp.payload.tenantId || '*', cp.payload.operationId)
        .catch(() => undefined);
    } else if (cp.payload?.targetKind === 'pipeline' && cp.payload.pipelineJobId) {
      await service.cancelJob(Number(cp.payload.pipelineJobId)).catch(() => undefined);
    }
  }
}

async function submitAndBindUserWorkflowNode(params: {
  workflow: WorkflowPlugin;
  service: DocumentUnderstandingService;
  jobId: string;
  executionId: string;
  payload: UserWorkflowNodeCheckpointPayload;
}): Promise<void> {
  const { workflow, service, jobId, executionId, payload } = params;
  const { config, workflowId, ignoreFail } = payload;

  try {
    await service.ensureInitialized();
    const principal = await service.workflowPrincipal(workflowId);
    const parsedInput = parseConfigInputJson(config.inputJson);
    const fileUrls = collectFileUrlStrings(config.files);

    if (config.mode === 'pipeline') {
      const pipelineId = Number(config.pipelineId);
      if (!Number.isSafeInteger(pipelineId) || pipelineId <= 0) {
        throw new Error('Workflow node in pipeline mode requires a valid pipelineId');
      }
      if (config.pages && !parsedInput.pages) {
        parsedInput.pages = config.pages;
      }
      const fileRefs = fileUrls.map((url) => ({
        url,
        fieldName: 'file',
        buffer: undefined as unknown as Buffer,
        filename: '',
        mimeType: '',
      }));

      const { jobId: pipelineJobId } = await service.executePipeline(pipelineId, parsedInput, fileRefs, undefined, {
        source: 'workflow',
        principal,
      });

      const nextPayload: UserWorkflowNodeCheckpointPayload = {
        ...payload,
        targetKind: 'pipeline',
        pipelineJobId,
        tenantId: principal.tenantId,
      };

      await upsertUserWorkflowNodeCheckpoint(workflow.app, {
        jobId,
        executionId,
        status: 'waiting',
        leaseExpiresAt: null,
        payload: nextPayload,
      });

      await workflow.db.getCollection('jobs').model.update(
        {
          result: {
            stage: 'waiting_pipeline',
            mode: 'pipeline',
            jobId: pipelineJobId,
            tenantId: principal.tenantId,
            ignoreFail,
          },
        },
        { where: { id: jobId, status: JOB_STATUS.PENDING } },
      );

      await settleUserWorkflowNodesForPipelineJob(workflow.app, service, pipelineJobId);
      return;
    }

    const businessId = config.businessId || 'document-core';
    const action = config.action || 'extract';
    service.access.require(principal, 'submit');
    service.access.assertBusiness(principal, businessId, action);
    if (fileUrls.length) service.access.require(principal, 'upload');
    applyVariantToInput(action, config.variant, parsedInput);

    const artifactIds = Array.isArray(payload.artifactIds) ? [...payload.artifactIds] : [];
    if (!artifactIds.length && fileUrls.length > 0) {
      for (const rawUrl of fileUrls) {
        const localPath = resolveUploadFilePath(rawUrl);
        if (!localPath) continue;
        const bytes = readFileSync(localPath);
        const fileName = basename(localPath);
        const mimeType = String(mime.lookup(localPath) || 'application/octet-stream');
        const created = await service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
          tenantId: principal.tenantId,
          userId: principal.userId,
          fileName,
          mimeType,
          buffer: bytes,
        });
        artifactIds.push(created.artifactId);
      }

      if (artifactIds.length > 0) {
        await upsertUserWorkflowNodeCheckpoint(workflow.app, {
          jobId,
          executionId,
          status: 'submitting',
          leaseExpiresAt: new Date(Date.now() + SUBMIT_LEASE_MS),
          payload: { ...payload, artifactIds },
        });
      }
    }

    let documentSelection: DocumentSelection | undefined;
    if (config.pages && config.pages.trim() && artifactIds.length > 0) {
      const ranges = parsePageRangeString(config.pages, 500);
      if (ranges.length > 0) {
        documentSelection = {
          kind: 'requestSelection',
          schemaVersion: 1,
          mode: 'combined',
          artifactIds,
          pageSelections: artifactIds.map((artifactId) => ({
            artifactId,
            selection: { kind: 'ranges', ranges },
          })),
        };
      }
    }

    const submitted = await service.orchestrator.submitOperation({
      principal,
      businessId,
      action,
      idempotencyKey: `wf-node-job-${jobId}`,
      submission: {
        input: parsedInput,
        artifacts: artifactIds.map((artifactId) => ({ artifactId, role: 'input' })),
        documentSelection,
      },
      source: 'workflow',
      ingressPath: 'workflow:document-understanding',
    });

    const nextPayload: UserWorkflowNodeCheckpointPayload = {
      ...payload,
      artifactIds,
      targetKind: 'operation',
      operationId: submitted.operationId,
      tenantId: principal.tenantId,
    };

    await upsertUserWorkflowNodeCheckpoint(workflow.app, {
      jobId,
      executionId,
      status: 'waiting',
      leaseExpiresAt: null,
      payload: nextPayload,
    });

    await workflow.db.getCollection('jobs').model.update(
      {
        result: {
          stage: 'waiting_operation',
          mode: 'business_action',
          operationId: submitted.operationId,
          tenantId: principal.tenantId,
          ignoreFail,
        },
      },
      { where: { id: jobId, status: JOB_STATUS.PENDING } },
    );

    await settleUserWorkflowNodesForOperation(workflow.app, service, submitted.operationId);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await upsertUserWorkflowNodeCheckpoint(workflow.app, {
      jobId,
      executionId,
      status: 'failed',
      leaseExpiresAt: null,
      payload: { ...payload, error: message },
    });
    await settlePendingUserWorkflowJob({
      workflow,
      jobId,
      executionId,
      status: JOB_STATUS.ERROR,
      result: { error: message },
      ignoreFail,
    });
  }
}

export async function reconcileUserWorkflowNodes(
  app: Application,
  explicitService?: DocumentUnderstandingService,
): Promise<void> {
  if (
    !app.db.getCollection(CHECKPOINTS_COLLECTION) ||
    !app.db.getCollection('executions') ||
    !app.db.getCollection('jobs')
  ) {
    return;
  }
  const workflow = getWorkflowPlugin(app);
  const service = resolveDuService(app, explicitService);
  if (!workflow || !service || !workflow.serving()) return;

  const lock = await app.lockManager
    .tryAcquire('document-understanding:user-wf-reconcile', 30_000)
    .catch((err: unknown) => {
      if (isLockAcquireError(err)) return null;
      throw err;
    });
  if (!lock) return;

  await lock.runExclusive(async () => {
    await service.ensureInitialized();
    const now = new Date();
    const rows = await app.db.getRepository(CHECKPOINTS_COLLECTION).find({
      filter: {
        scopeType: USER_WF_SCOPE,
        status: { $in: ['submitting', 'waiting'] },
      },
      limit: 50,
    });

    for (const row of rows) {
      const cp = toPlain<{
        id: number;
        jobId?: string | null;
        executionId?: string | null;
        status: string;
        leaseExpiresAt?: Date | string | null;
        payload?: UserWorkflowNodeCheckpointPayload;
      }>(row);
      if (!cp.jobId || !cp.executionId || !cp.payload) continue;

      const exec = await app.db.getRepository('executions').findOne({ filterByTk: cp.executionId });
      if (exec && exec.status === EXECUTION_STATUS.STARTED) {
        await workflow.abortExecutionIfExpired(exec as never).catch(() => false);
        await exec.reload();
      }

      if (!exec || exec.status === EXECUTION_STATUS.CANCELED || exec.status === EXECUTION_STATUS.ABORTED) {
        await cancelUserWorkflowNodesByExecution(app, service, cp.executionId);
        continue;
      }
      if (exec.status !== EXECUTION_STATUS.STARTED) {
        await app.db.getRepository(CHECKPOINTS_COLLECTION).update({
          filterByTk: cp.id,
          values: { status: 'cancelled', leaseExpiresAt: null },
        });
        continue;
      }

      const job = await app.db.getRepository('jobs').findOne({ filterByTk: cp.jobId });
      if (!job || job.status !== JOB_STATUS.PENDING) {
        await app.db.getRepository(CHECKPOINTS_COLLECTION).update({
          filterByTk: cp.id,
          values: { status: 'completed', leaseExpiresAt: null },
        });
        continue;
      }

      if (cp.status === 'submitting') {
        const leaseExpired = !cp.leaseExpiresAt || new Date(cp.leaseExpiresAt).getTime() < now.getTime();
        if (!leaseExpired) continue;

        const [claimed] = await app.db.getCollection(CHECKPOINTS_COLLECTION).model.update(
          { leaseExpiresAt: new Date(Date.now() + SUBMIT_LEASE_MS) },
          {
            where: {
              id: cp.id,
              status: 'submitting',
              [Op.or]: [{ leaseExpiresAt: { [Op.lt]: now } }, { leaseExpiresAt: null }],
            },
          },
        );
        if (claimed > 0) {
          await submitAndBindUserWorkflowNode({
            workflow,
            service,
            jobId: cp.jobId,
            executionId: cp.executionId,
            payload: cp.payload,
          });
        }
        continue;
      }

      if (cp.payload.targetKind === 'operation' && cp.payload.operationId) {
        await settleUserWorkflowNodesForOperation(app, service, cp.payload.operationId);
      } else if (cp.payload.targetKind === 'pipeline' && cp.payload.pipelineJobId) {
        await settleUserWorkflowNodesForPipelineJob(app, service, Number(cp.payload.pipelineJobId));
      }
    }
  }, 60_000);
}

export class DocumentUnderstandingWorkflowInstruction extends Instruction {
  private getService(): DocumentUnderstandingService {
    const service = resolveDuService(this.workflow.app);
    if (!service) {
      throw new Error('Document Understanding service is not available');
    }
    return service;
  }

  private async executeSyncConfig(
    config: DocumentUnderstandingNodeConfig,
    principal: DuPrincipal,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const service = this.getService();
    await service.ensureInitialized();
    const parsedInput = parseConfigInputJson(config.inputJson);
    const fileUrls = collectFileUrlStrings(config.files);

    if (config.mode === 'pipeline') {
      const pipelineId = Number(config.pipelineId);
      if (!Number.isSafeInteger(pipelineId) || pipelineId <= 0) {
        throw new Error('Workflow node in pipeline mode requires a valid pipelineId');
      }
      if (config.pages && !parsedInput.pages) {
        parsedInput.pages = config.pages;
      }
      const fileRefs = fileUrls.map((url) => ({
        url,
        fieldName: 'file',
        buffer: undefined as unknown as Buffer,
        filename: '',
        mimeType: '',
      }));

      const { jobId } = await service.executePipeline(pipelineId, parsedInput, fileRefs, undefined, {
        source: 'workflow',
        principal,
      });
      const serviceConf = await service.getConfig();
      const deadline = Date.now() + (serviceConf.pollTimeout || 300_000);

      while (Date.now() < deadline) {
        if (signal?.aborted) {
          await service.cancelJob(jobId).catch(() => undefined);
          throw new Error('Workflow execution aborted');
        }
        const job = await service.getJobStatus(jobId);
        if (job.status === 'completed') {
          return formatPipelineSuccessResult(jobId, job);
        }
        if (['failed', 'cancelled', 'timeout'].includes(job.status)) {
          throw new Error(job.error || `Document pipeline job #${jobId} ended with status ${job.status}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error(`Document pipeline job #${jobId} timed out`);
    }

    const businessId = config.businessId || 'document-core';
    const action = config.action || 'extract';
    service.access.require(principal, 'submit');
    service.access.assertBusiness(principal, businessId, action);
    if (fileUrls.length) service.access.require(principal, 'upload');
    applyVariantToInput(action, config.variant, parsedInput);

    const artifactIds: string[] = [];
    for (const rawUrl of fileUrls) {
      const localPath = resolveUploadFilePath(rawUrl);
      if (!localPath) continue;
      const bytes = readFileSync(localPath);
      const fileName = basename(localPath);
      const mimeType = String(mime.lookup(localPath) || 'application/octet-stream');
      const created = await service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
        tenantId: principal.tenantId,
        userId: principal.userId,
        fileName,
        mimeType,
        buffer: bytes,
      });
      artifactIds.push(created.artifactId);
    }

    let documentSelection: DocumentSelection | undefined;
    if (config.pages && config.pages.trim() && artifactIds.length > 0) {
      const ranges = parsePageRangeString(config.pages, 500);
      if (ranges.length > 0) {
        documentSelection = {
          kind: 'requestSelection',
          schemaVersion: 1,
          mode: 'combined',
          artifactIds,
          pageSelections: artifactIds.map((artifactId) => ({
            artifactId,
            selection: { kind: 'ranges', ranges },
          })),
        };
      }
    }

    const submitted = await service.orchestrator.submitOperation({
      principal,
      businessId,
      action,
      submission: {
        input: parsedInput,
        artifacts: artifactIds.map((artifactId) => ({ artifactId, role: 'input' })),
        documentSelection,
      },
      source: 'workflow',
      ingressPath: 'workflow:document-understanding',
    });

    const serviceConf = await service.getConfig();
    const deadline = Date.now() + (serviceConf.pollTimeout || 300_000);

    while (Date.now() < deadline) {
      if (signal?.aborted) {
        await service.orchestrator.cancelOperation(principal.tenantId, submitted.operationId).catch(() => undefined);
        throw new Error('Workflow execution aborted');
      }
      const view = await service.orchestrator.waitForOperation(principal.tenantId, submitted.operationId, 5);
      if (view.state === 'SUCCEEDED') {
        const opRecord = await service.orchestrator.getOperationRecordOrThrow(
          principal.tenantId,
          submitted.operationId,
        );
        return formatOperationSuccessResult(submitted.operationId, opRecord);
      }
      if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(view.state)) {
        throw new Error(view.error?.detail || view.error?.title || `Operation ended in state ${view.state}`);
      }
      if (view.state === 'WAITING_INPUT') {
        throw new Error(
          `Operation ${submitted.operationId} entered WAITING_INPUT; use an asynchronous workflow for HITL approval`,
        );
      }
    }

    throw new Error(`Document Understanding operation ${submitted.operationId} timed out`);
  }

  async run(node: FlowNodeModel, prevJob: JobModel, processor: Processor, options?: { signal?: AbortSignal }) {
    const config = processor.getParsedValue(node.config, node.id) as DocumentUnderstandingNodeConfig;
    const sync = processor.isInstructionSync(node);

    if (sync) {
      try {
        const principal = await this.getService().workflowPrincipal(node.workflowId);
        const result = await this.executeSyncConfig(config, principal, options?.signal);
        return { status: JOB_STATUS.RESOLVED, result };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          status: config.ignoreFail ? JOB_STATUS.RESOLVED : JOB_STATUS.ERROR,
          result: { error: message },
        };
      }
    }

    const service = this.getService();
    const ignoreFail = Boolean(config.ignoreFail);
    const savedJob = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId: prevJob?.id ?? null,
      result: {
        stage: 'submitting',
        mode: config.mode === 'pipeline' ? 'pipeline' : 'business_action',
        ignoreFail,
      },
    });

    const jobId = String(savedJob.id);
    const executionId = String(processor.execution.id);
    const checkpointPayload: UserWorkflowNodeCheckpointPayload = {
      workflowId: node.workflowId,
      nodeId: node.id,
      config,
      ignoreFail,
    };

    await upsertUserWorkflowNodeCheckpoint(this.workflow.app, {
      jobId,
      executionId,
      status: 'submitting',
      leaseExpiresAt: new Date(Date.now() + SUBMIT_LEASE_MS),
      payload: checkpointPayload,
    });

    await processor.exit();

    setImmediate(() => {
      submitAndBindUserWorkflowNode({
        workflow: this.workflow,
        service,
        jobId,
        executionId,
        payload: checkpointPayload,
      }).catch((err: unknown) => {
        processor.logger.error(`Document Understanding workflow node (#${node.id}) dispatch failed`, err);
      });
    });

    return null;
  }

  async resume(node: FlowNodeModel, job: JobModel) {
    const config = (node.config || {}) as DocumentUnderstandingNodeConfig;
    if (config.ignoreFail && (job.status === JOB_STATUS.ERROR || job.status === JOB_STATUS.FAILED)) {
      job.set('status', JOB_STATUS.RESOLVED);
    }
    return job;
  }
}
