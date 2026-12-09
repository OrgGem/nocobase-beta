// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'crypto';
import { existsSync, realpathSync, readFileSync, statSync } from 'fs';
import { basename, resolve, sep } from 'path';
import type { Database } from '@nocobase/database';
import mime from 'mime-types';
import {
  isDuWorkflowType,
  resolveDuWorkflowType,
  TERMINAL_OPERATION_STATES,
  type DuWorkflowType,
} from '../contracts/du-contracts';
import { ExternalApiClient, FileInput } from './ExternalApiClient';
import type { DuPrincipal } from './DuAccessService';
import type { OperationOrchestrator } from './OperationOrchestrator';
import {
  EndpointDef,
  JobRunSource,
  JobState,
  JobTimelineEvent,
  PipelineDef,
  PipelineStepDef,
  PipelineStepDomainOutcome,
  WorkflowQueueAdapter,
} from '../types';

import Ajv from 'ajv';
import { FlowDefinitionService } from './FlowDefinitionService';

const JOBS_COLLECTION = 'doc_understanding_jobs';
const PIPELINES_COLLECTION = 'doc_understanding_pipelines';
const CHECKPOINTS_COLLECTION = 'doc_understanding_checkpoints';
const DEFAULT_JOB_LEASE_MS = 10 * 60 * 1000;

interface LoggerLike {
  error: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
}

interface FileReferenceInput {
  buffer?: Buffer;
  url?: string;
  fieldName?: string;
}

interface PipelineInputCheckpoint {
  principal: DuPrincipal;
  input: Record<string, unknown>;
  artifactIds: string[];
  userId?: number;
  definition?: PipelineDef;
  submittedInput?: Record<string, unknown>;
}

const UPLOAD_ROOTS = [resolve(process.cwd(), 'storage', 'uploads')];

const isInsidePath = (basePath: string, targetPath: string) =>
  targetPath === basePath || targetPath.startsWith(`${basePath}${sep}`);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPlain<T>(row: unknown): T {
  if (row && typeof row === 'object' && typeof (row as { toJSON?: () => T }).toJSON === 'function') {
    return (row as { toJSON: () => T }).toJSON();
  }
  return row as T;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Pipeline step execution aborted'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function extractTaskId(responseData: unknown, endpoint: EndpointDef): string | null {
  const extractPath = endpoint.taskIdExtractPath?.trim();
  if (extractPath && isRecord(responseData)) {
    const raw = extractPath.split('.').reduce<unknown>((acc, k) => (isRecord(acc) ? acc[k] : undefined), responseData);
    if (raw != null) {
      const regex = endpoint.taskIdExtractRegex?.trim();
      if (regex) {
        try {
          const m = String(raw).match(new RegExp(regex));
          if (m?.[1]) return m[1];
        } catch {
          /* invalid regex, fall through */
        }
      }
      return String(raw);
    }
  }

  const idField = endpoint.pollTaskIdField || 'task_id';
  if (isRecord(responseData)) {
    const fieldVal = idField.split('.').reduce<unknown>((acc, k) => (isRecord(acc) ? acc[k] : undefined), responseData);
    if (fieldVal != null) return String(fieldVal);
    if (typeof responseData.operationId === 'string') return responseData.operationId;
  }

  if (typeof responseData === 'string') return responseData;
  if (typeof responseData === 'number') return String(responseData);

  return null;
}

export function resolveUploadFilePath(urlOrPath: string): string | null {
  if (!urlOrPath || urlOrPath.includes('\0')) return null;

  let pathname = urlOrPath.replace(/\\/g, '/').split(/[?#]/)[0];
  try {
    if (pathname.startsWith('http://') || pathname.startsWith('https://')) {
      pathname = new URL(pathname).pathname;
    }
  } catch {
    return null;
  }

  pathname = decodeURIComponent(pathname).replace(/^\/+/, '');
  const uploadsIndex = pathname.indexOf('uploads/');
  if (pathname.startsWith('storage/uploads/')) {
    pathname = pathname.slice('storage/uploads/'.length);
  } else if (pathname.startsWith('uploads/')) {
    pathname = pathname.slice('uploads/'.length);
  } else if (uploadsIndex >= 0) {
    pathname = pathname.slice(uploadsIndex + 'uploads/'.length);
  } else {
    return null;
  }

  const parts = pathname.split('/').filter(Boolean);
  if (parts.some((part) => part === '..' || part.includes('\0'))) return null;

  for (const root of UPLOAD_ROOTS) {
    const candidate = resolve(root, ...parts);
    const realRoot = existsSync(root) ? realpathSync(root) : root;
    if (!existsSync(candidate)) continue;
    const realCandidate = realpathSync(candidate);
    if (isInsidePath(realRoot, realCandidate) && statSync(realCandidate).isFile()) {
      return realCandidate;
    }
  }

  return null;
}

export interface ExecutionContext {
  principal?: DuPrincipal;
  input: Record<string, unknown>;
  files: FileInput[];
  artifactIds: string[];
  stepResults: Record<string, unknown>;
  jobId: number;
  userId?: number;
}

export class PipelineExecutor {
  private readonly db: Database;
  private readonly apiClient: ExternalApiClient;
  private readonly logger: LoggerLike;
  private readonly nodeId: string;
  private readonly orchestrator?: OperationOrchestrator;
  private readonly getWorkflowAdapter: () => WorkflowQueueAdapter | undefined;
  private readonly onJobSettled?: (jobId: number) => Promise<void>;

  constructor(
    db: Database,
    apiClient: ExternalApiClient,
    logger: LoggerLike,
    nodeId = '',
    orchestrator?: OperationOrchestrator,
    getWorkflowAdapter: () => WorkflowQueueAdapter | undefined = () => undefined,
    onJobSettled?: (jobId: number) => Promise<void>,
  ) {
    this.db = db;
    this.apiClient = apiClient;
    this.logger = logger;
    this.nodeId = nodeId;
    this.orchestrator = orchestrator;
    this.getWorkflowAdapter = getWorkflowAdapter;
    this.onJobSettled = onJobSettled;
  }

  private requireWorkflowAdapter(): WorkflowQueueAdapter {
    const adapter = this.getWorkflowAdapter();
    if (!adapter) {
      throw new Error(
        'NocoBase Workflow Queue plugin (plugin-workflow-document-understanding) is not active or provisioned',
      );
    }
    return adapter;
  }

  async resolveFile(urlOrPath: string, fieldName = 'file', principal?: DuPrincipal): Promise<FileInput | null> {
    if (!urlOrPath || typeof urlOrPath !== 'string') return null;

    let localPath: string | null;
    try {
      localPath = resolveUploadFilePath(urlOrPath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn?.(`Failed to resolve file input: ${message}`);
      return null;
    }
    if (!localPath) return null;
    if (!this.orchestrator) throw new Error('OperationOrchestrator is not attached');
    if (!principal) return this.orchestrator.access.fail(401, 'DU authentication is required.');
    this.orchestrator.access.require(principal, 'upload');
    const row = await this.db.getRepository('doc_understanding_artifacts').findOne({
      filter: { tenantId: principal.tenantId, storagePath: localPath, state: 'READY' },
    });
    if (!row) this.orchestrator.access.fail(404, 'DU resource not found.');
    const artifact = toPlain<{ artifactId: string }>(row);
    await this.orchestrator.access.assertArtifact(principal, artifact.artifactId);
    return {
      fieldName,
      buffer: readFileSync(localPath),
      filename: basename(localPath),
      mimeType: String(mime.lookup(localPath) || 'application/octet-stream'),
    };
  }

  async appendJobTimeline(jobId: number, events: JobTimelineEvent[]): Promise<void> {
    try {
      const jobsRepo = this.db.getRepository(JOBS_COLLECTION);
      const row = await jobsRepo.findOne({ filterByTk: jobId });
      if (!row) return;
      const plain = toPlain<JobState>(row);
      const existing = Array.isArray(plain.timeline) ? plain.timeline : [];
      await jobsRepo.update({
        filterByTk: jobId,
        values: { timeline: [...existing, ...events] },
      });
    } catch {
      // Non-fatal timeline update
    }
  }

  inferPipelineWorkflowType(pipeline: PipelineDef): DuWorkflowType {
    if (isDuWorkflowType(pipeline.workflowType)) {
      return pipeline.workflowType;
    }
    const sortedSteps = [...(pipeline.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);
    if (sortedSteps.length === 1 && sortedSteps[0]?.endpoint?.actionName) {
      return resolveDuWorkflowType(sortedSteps[0].endpoint.businessId, sortedSteps[0].endpoint.actionName);
    }
    return 'custom-pipeline';
  }

  async execute(
    pipelineId: number,
    input: Record<string, unknown>,
    files: FileInput[] = [],
    userId?: number,
    options?: {
      source?: JobRunSource;
      principal?: DuPrincipal;
      testRevisionId?: number;
      expectedRevisionId?: number;
      idempotencyKey?: string;
      submissionKey?: string;
      submissionHash?: string;
      submittedInput?: Record<string, unknown>;
    },
  ): Promise<JobState> {
    const principal = options?.principal;
    if (!principal) throw new Error('DU authentication is required.');
    this.orchestrator?.access.require(principal, 'executePipeline');
    if (!principal.allowedPipelineIds.includes(pipelineId))
      throw new Error('The DU role does not permit this pipeline.');
    userId = principal.userId;
    if (files.length) this.orchestrator?.access.require(principal, 'upload');
    const jobsRepo = this.db.getRepository(JOBS_COLLECTION);

    const pipelineRow = await this.db.getRepository(PIPELINES_COLLECTION).findOne({
      filter: { id: pipelineId },
      appends: ['steps', 'steps.endpoint'],
    });
    let pipeline = pipelineRow ? toPlain<PipelineDef>(pipelineRow) : null;

    if (!pipeline) throw new Error(`Pipeline ${pipelineId} not found`);
    if (!pipeline.enabled && !options?.testRevisionId) throw new Error(`Pipeline ${pipelineId} is disabled`);
    const definitions = new FlowDefinitionService(this.db);
    const revision = options?.testRevisionId ? await definitions.revision(options.testRevisionId) : null;
    if (revision && revision.pipelineId !== pipelineId) throw new Error('Flow revision does not match pipeline');
    if (
      !revision &&
      options?.expectedRevisionId !== undefined &&
      Number(pipeline.activeRevisionId || 0) !== options.expectedRevisionId
    ) {
      this.orchestrator?.access.fail(409, 'Flow changed. Reload before submitting.');
    }
    const revisionId = revision?.id || pipeline.activeRevisionId || undefined;
    pipeline = revision
      ? await definitions.withCredentials(revision.definition)
      : await definitions.executionDefinition(pipeline);

    // Legacy pipeline schemas were advisory. Strict admission applies to tested, versioned flows.
    if (revisionId && pipeline.inputSchema) {
      const validator = new Ajv({ allErrors: true, strictKeywords: false }).compile(pipeline.inputSchema);
      if (!validator(input)) this.orchestrator?.access.fail(422, 'Input does not match the flow schema.');
    }
    const adapter = this.requireWorkflowAdapter();
    const workflowType = this.inferPipelineWorkflowType(pipeline);

    const resolvedFiles: FileInput[] = [];
    const tryAddFile = async (urlOrPath: string, fieldName = 'file') => {
      const resolved = await this.resolveFile(urlOrPath, fieldName, principal);
      if (resolved) {
        resolvedFiles.push(resolved);
      }
    };

    if (Array.isArray(files)) {
      for (const f of files) {
        if (f && typeof f === 'object') {
          const fileRef = f as FileReferenceInput;
          if (fileRef.buffer) {
            resolvedFiles.push(f);
          } else if (fileRef.url) {
            await tryAddFile(fileRef.url, fileRef.fieldName || 'file');
          }
        }
      }
    }

    const urlFields = ['file_url', 'file_urls', 'document_url', 'file', 'files'];
    for (const key of urlFields) {
      const val = input[key];
      if (!val) continue;

      if (typeof val === 'string') {
        if (
          val.startsWith('http://') ||
          val.startsWith('https://') ||
          val.startsWith('/') ||
          val.startsWith('storage/') ||
          val.startsWith('uploads/')
        ) {
          await tryAddFile(val, 'file');
        } else if (val.includes(',')) {
          const urls = val.split(',').map((s) => s.trim());
          for (const u of urls) {
            if (
              u.startsWith('http://') ||
              u.startsWith('https://') ||
              u.startsWith('/') ||
              u.startsWith('storage/') ||
              u.startsWith('uploads/')
            ) {
              await tryAddFile(u, 'file');
            }
          }
        }
      } else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string') {
            if (
              item.startsWith('http://') ||
              item.startsWith('https://') ||
              item.startsWith('/') ||
              item.startsWith('storage/') ||
              item.startsWith('uploads/')
            ) {
              await tryAddFile(item, 'file');
            }
          } else if (isRecord(item) && typeof item.url === 'string') {
            await tryAddFile(item.url, 'file');
          }
        }
      } else if (isRecord(val) && typeof val.url === 'string') {
        await tryAddFile(val.url, 'file');
      }
    }

    const artifactIds: string[] = [];
    if (Array.isArray(input.artifactIds)) {
      for (const id of input.artifactIds) {
        if (typeof id === 'string' && id.trim()) {
          await this.orchestrator?.access.assertArtifact(principal, id.trim());
          artifactIds.push(id.trim());
        }
      }
    }
    if (this.orchestrator && resolvedFiles.length > 0) {
      this.orchestrator.access.require(principal, 'upload');
      for (const file of resolvedFiles) {
        const created = await this.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
          tenantId: principal.tenantId,
          fileName: file.filename,
          mimeType: file.mimeType,
          buffer: file.buffer,
          userId,
        });
        artifactIds.push(created.artifactId);
      }
    }

    const correlationId = crypto.randomUUID();
    const source: JobRunSource = options?.source || 'pipeline';
    const startedAt = new Date();
    const nowIso = startedAt.toISOString();

    // Store private pipeline input snapshot BEFORE creating the trigger row so `executions.context.data` stays minimal.
    await this.db.getRepository(CHECKPOINTS_COLLECTION).create({
      values: {
        scopeType: 'pipeline_input',
        scopeId: correlationId,
        stepKey: 'input',
        status: 'completed',
        payload: {
          principal,
          input,
          artifactIds,
          userId,
          definition: pipeline,
          submittedInput: options?.submittedInput,
        } satisfies PipelineInputCheckpoint,
      },
    });

    const createJobUnderGate = async (): Promise<{ job: JobState; workflowRevisionId: string }> => {
      const dispatch = await adapter.preparePipelineDispatch({
        workflowType,
        workflowKey: pipeline.workflowKey,
      });

      const initialTimeline: JobTimelineEvent[] = [
        {
          at: nowIso,
          stage: 'ingress',
          status: 'info',
          message: `Started pipeline "${pipeline.name}" via ${source}`,
          meta: {
            pipelineId,
            source,
            tenantId: principal.tenantId,
            roleName: principal.roleName,
            authType: principal.kind,
            credentialFingerprint: principal.credentialFingerprint,
            userId,
            correlationId,
          },
        },
        {
          at: nowIso,
          stage: 'workflow_queue',
          status: dispatch.queuedForSlot ? 'warning' : 'info',
          message: dispatch.queuedForSlot
            ? `Queued waiting for "${dispatch.workflowType}" concurrency slot (${dispatch.activeCount ?? 0}/${
                dispatch.maxConcurrency ?? 1
              } active) -> ${dispatch.workflowKey}`
            : `Enqueued on NocoBase Workflow Queue (${dispatch.workflowKey} #${dispatch.workflowRevisionId})`,
          meta: {
            workflowType: dispatch.workflowType,
            workflowKey: dispatch.workflowKey,
            workflowRevisionId: dispatch.workflowRevisionId,
            queuedForSlot: Boolean(dispatch.queuedForSlot),
          },
        },
      ];

      if (resolvedFiles.length > 0) {
        initialTimeline.push({
          at: nowIso,
          stage: 'input_artifacts',
          status: 'info',
          message: `Prepared ${resolvedFiles.length} input file(s) for pipeline`,
          meta: {
            files: resolvedFiles.map((f) => ({
              fileName: f.filename,
              mimeType: f.mimeType,
              sizeBytes: f.buffer?.length ?? 0,
            })),
          },
        });
      }

      const jobRow = await jobsRepo.create({
        values: {
          pipelineId,
          submissionKey: options?.submissionKey,
          submissionHash: options?.submissionHash,
          flowRevisionId: revisionId,
          runMode: options?.testRevisionId ? 'test' : 'production',
          source,
          tenantId: principal.tenantId,
          roleName: principal.roleName,
          authType: principal.kind,
          credentialFingerprint: principal.credentialFingerprint ?? null,
          correlationId,
          workflowType: dispatch.workflowType,
          workflowKey: dispatch.workflowKey,
          workflowRevisionId: dispatch.workflowRevisionId,
          status: dispatch.queuedForSlot ? 'queued' : 'pending',
          input: {
            inputKeys: Object.keys(input),
            fileCount: resolvedFiles.length,
          },
          currentStep: 1,
          stepResults: {},
          externalTaskIds: {},
          timeline: initialTimeline,
          startedAt,
          createdById: userId,
          ownedBy: this.nodeId,
          leaseExpiresAt: dispatch.queuedForSlot ? null : new Date(Date.now() + DEFAULT_JOB_LEASE_MS),
        },
      });

      return { job: toPlain<JobState>(jobRow), workflowRevisionId: dispatch.workflowRevisionId };
    };

    const { job, workflowRevisionId } = adapter.runWithAdmissionLock
      ? await adapter.runWithAdmissionLock(workflowType, createJobUnderGate)
      : await createJobUnderGate();

    if (job.status === 'pending' && adapter.dispatchPipelineExecution) {
      await adapter.dispatchPipelineExecution({
        workflowRevisionId,
        jobId: job.id,
      });
    }

    return job;
  }

  /* â”€â”€â”€ Domain Pipeline Methods Called by `plugin-workflow-document-understanding` â”€â”€â”€ */

  async getJobDefinition(job: JobState): Promise<PipelineDef | null> {
    const checkpoint =
      job.correlationId &&
      (await this.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
        filter: { scopeType: 'pipeline_input', scopeId: job.correlationId, stepKey: 'input' },
      }));
    const payload = checkpoint ? toPlain<{ payload?: PipelineInputCheckpoint }>(checkpoint).payload : undefined;
    if (payload?.definition) return payload.definition;
    const row = await this.db.getRepository(PIPELINES_COLLECTION).findOne({
      filterByTk: job.pipelineId,
      appends: ['steps', 'steps.endpoint'],
    });
    return row ? toPlain<PipelineDef>(row) : null;
  }

  async preparePipelineJob(jobId: number, executionId: string): Promise<{ stepKeys: string[]; pipelineName: string }> {
    const jobsRepo = this.db.getRepository(JOBS_COLLECTION);

    const jobRow = await jobsRepo.findOne({ filterByTk: jobId });
    if (!jobRow) throw new Error(`Pipeline job #${jobId} not found`);
    const job = toPlain<JobState>(jobRow);

    const pipeline = await this.getJobDefinition(job);
    if (!pipeline) throw new Error(`Pipeline ${String(job.pipelineId)} not found`);

    const sortedSteps = [...(pipeline.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);
    const stepKeys = sortedSteps.map((s) => String(s.stepOrder));

    await jobsRepo.update({
      filterByTk: jobId,
      values: {
        status: 'running',
        executionId,
        ownedBy: this.nodeId,
        leaseExpiresAt: new Date(Date.now() + DEFAULT_JOB_LEASE_MS),
      },
    });
    await this.appendJobTimeline(jobId, [
      {
        at: new Date().toISOString(),
        stage: 'workflow_queue',
        status: 'info',
        message: `Claimed by NocoBase Workflow execution #${executionId} (${stepKeys.length} step(s))`,
        meta: { executionId, stepKeys },
      },
    ]);

    return { stepKeys, pipelineName: pipeline.name };
  }

  async loadPipelineContext(jobId: number): Promise<ExecutionContext> {
    const jobRow = await this.db.getRepository(JOBS_COLLECTION).findOne({ filterByTk: jobId });
    if (!jobRow) throw new Error(`Pipeline job #${jobId} not found`);
    const job = toPlain<JobState>(jobRow);

    let fullInput: Record<string, unknown> = isRecord(job.input) ? job.input : {};
    let artifactIds: string[] = [];
    let userId: number | undefined;
    let principal: DuPrincipal | undefined;

    if (job.correlationId) {
      const inputCpRow = await this.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
        filter: { scopeType: 'pipeline_input', scopeId: job.correlationId, stepKey: 'input' },
      });
      if (inputCpRow) {
        const plainCp = toPlain<{ payload?: unknown }>(inputCpRow);
        if (isRecord(plainCp.payload)) {
          if (isRecord(plainCp.payload.principal)) principal = plainCp.payload.principal as unknown as DuPrincipal;
          if (isRecord(plainCp.payload.input)) fullInput = plainCp.payload.input;
          if (Array.isArray(plainCp.payload.artifactIds)) {
            artifactIds = plainCp.payload.artifactIds.filter((id): id is string => typeof id === 'string');
          }
          if (typeof plainCp.payload.userId === 'number') {
            userId = plainCp.payload.userId;
          }
        }
      }
    }

    const files: FileInput[] = [];
    if (this.orchestrator && artifactIds.length > 0) {
      for (const artifactId of artifactIds) {
        try {
          const art = await this.orchestrator.artifactStorage.getArtifactOrThrow(job.tenantId || '', artifactId);
          const buffer = this.orchestrator.artifactStorage.readArtifactBuffer(art);
          files.push({
            fieldName: 'file',
            buffer,
            filename: art.fileName,
            mimeType: art.mimeType,
          });
        } catch {
          // Non-fatal if an external artifact was already cleaned up
        }
      }
    }

    const stepResults: Record<string, unknown> = isRecord(job.stepResults) ? { ...job.stepResults } : {};
    const stepCheckpoints = await this.db.getRepository(CHECKPOINTS_COLLECTION).find({
      filter: { scopeType: 'pipeline_job', scopeId: String(jobId), status: 'completed' },
      sort: ['id'],
    });
    for (const cpRow of stepCheckpoints) {
      const cp = toPlain<{ payload?: unknown }>(cpRow);
      if (isRecord(cp.payload) && typeof cp.payload.outputAlias === 'string' && cp.payload.skipped !== true) {
        stepResults[cp.payload.outputAlias] = cp.payload.responsePayload;
      }
    }

    return {
      input: fullInput,
      files,
      artifactIds,
      stepResults,
      jobId,
      userId,
      principal,
    };
  }

  isCanonicalEndpoint(endpoint: EndpointDef): boolean {
    if (!this.orchestrator) return false;
    return (
      endpoint.protocolMode !== 'legacy_rest' &&
      (endpoint.protocolMode === 'builtin_du' ||
        endpoint.protocolMode === 'du_rework_v1' ||
        Boolean(endpoint.businessId && endpoint.actionName))
    );
  }

  async executeCustomRestStepDirect(params: {
    step: PipelineStepDef;
    mappedBody: Record<string, unknown>;
    files: FileInput[];
    signal?: AbortSignal;
  }): Promise<unknown> {
    const { step, mappedBody, files, signal } = params;
    const fileFieldName = step.endpoint.fileFieldName || 'file';
    const mappedFiles = files.map((f) => ({
      ...f,
      fieldName: fileFieldName,
    }));

    const result = await this.apiClient.call({
      endpoint: step.endpoint,
      body: mappedBody,
      files: mappedFiles,
      signal,
    });

    const isAsyncAccepted =
      step.endpoint.executionMode === 'polling' ||
      result.status === 202 ||
      (isRecord(result.data) && result.data.done === false);

    if (isAsyncAccepted) {
      const taskId = extractTaskId(result.data, step.endpoint);
      if (taskId) {
        return this.pollCustomRestEndpoint(step.endpoint, taskId, signal);
      }
      if (step.endpoint.executionMode === 'polling') {
        throw new Error('Polling taskId not found in response');
      }
    }

    return result.data;
  }

  private async pollCustomRestEndpoint(endpoint: EndpointDef, taskId: string, signal?: AbortSignal): Promise<unknown> {
    const intervalMs = Math.max(250, endpoint.pollInterval || 2_000);
    const timeoutMs = endpoint.pollTimeout || 120_000;
    const statusField = endpoint.pollStatusField || 'status';
    const completedVal = endpoint.pollCompletedValue || 'completed';
    const resultSubpath = (endpoint.pollResultSubpath || `/tasks/${taskId}`)
      .replace('{taskId}', taskId)
      .replace('{operationId}', taskId);

    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (signal?.aborted) {
        throw new Error('Pipeline step execution aborted');
      }
      const res = await this.apiClient.get(resultSubpath, endpoint.customHeaders, signal);
      const status = this.getNestedValue(res, statusField);
      const isDoneBoolean = isRecord(res) && res.done === true && status === undefined;

      if (status === completedVal || isDoneBoolean) {
        if (isRecord(res) && isRecord(res.error)) {
          const detail = res.error.detail || res.error.title || res.error.message || JSON.stringify(res.error);
          throw new Error(`Remote operation failed: ${String(detail)}`);
        }
        return endpoint.pollResultField ? this.getNestedValue(res, endpoint.pollResultField) : res;
      }

      const normStatus = typeof status === 'string' ? status.toLowerCase() : '';
      if (['failed', 'error', 'cancelled', 'timed_out', 'timeout'].includes(normStatus)) {
        const errObj = isRecord(res) ? res.error : undefined;
        const msg =
          isRecord(errObj) && (errObj.detail || errObj.title || errObj.message)
            ? String(errObj.detail || errObj.title || errObj.message)
            : typeof errObj === 'string'
              ? errObj
              : `Remote task ended in status ${String(status)}`;
        throw new Error(msg);
      }

      await sleepWithSignal(intervalMs, signal);
    }

    throw new Error(`Polling timeout exceeded (${timeoutMs} ms) for task ${taskId}`);
  }

  async executePipelineStepDomain(params: {
    jobId: number;
    stepKey: string;
    signal?: AbortSignal;
  }): Promise<PipelineStepDomainOutcome> {
    const jobsRepo = this.db.getRepository(JOBS_COLLECTION);

    const jobRow = await jobsRepo.findOne({ filterByTk: params.jobId });
    if (!jobRow) throw new Error(`Pipeline job #${params.jobId} not found`);
    const job = toPlain<JobState>(jobRow);

    const pipeline = await this.getJobDefinition(job);
    if (!pipeline) throw new Error(`Pipeline ${String(job.pipelineId)} not found`);

    const step = (pipeline.steps || []).find((s) => String(s.stepOrder) === String(params.stepKey));
    if (!step) {
      throw new Error(`Pipeline step "${params.stepKey}" not found in pipeline "${pipeline.name}"`);
    }

    const outputAlias = step.outputAlias || String(step.stepOrder);
    const context = await this.loadPipelineContext(params.jobId);

    await jobsRepo.update({
      filterByTk: params.jobId,
      values: {
        status: 'running',
        currentStep: step.stepOrder,
        leaseExpiresAt: new Date(Date.now() + DEFAULT_JOB_LEASE_MS),
      },
    });

    if (!this.evaluateCondition(step.condition, context)) {
      await this.appendJobTimeline(params.jobId, [
        {
          at: new Date().toISOString(),
          stage: 'pipeline_step',
          status: 'info',
          message: `Step ${step.stepOrder} "${step.name}" skipped by condition`,
        },
      ]);
      return { kind: 'skipped', stepKey: params.stepKey, outputAlias };
    }

    if (!step.endpoint?.enabled) {
      throw new Error(`Endpoint for step ${step.name} is disabled`);
    }

    const mappedBody =
      step.inputMapping && Object.keys(step.inputMapping).length > 0
        ? this.resolveMapping(step.inputMapping, context)
        : context.input;

    let retries = step.onError === 'retry' ? step.retryCount || 0 : 0;
    let lastError: Error | null = null;

    while (retries >= 0) {
      if (params.signal?.aborted) {
        throw new Error('Pipeline step execution aborted');
      }
      try {
        if (this.isCanonicalEndpoint(step.endpoint) && this.orchestrator) {
          return await this.executeCanonicalStepDomain(
            job,
            pipeline,
            step,
            outputAlias,
            mappedBody,
            context,
            params.signal,
          );
        }

        const fileFieldName = step.endpoint.fileFieldName || 'file';
        const mappedFiles = context.files.map((f) => ({
          ...f,
          fieldName: fileFieldName,
        }));

        const result = await this.apiClient.call({
          endpoint: step.endpoint,
          body: mappedBody,
          files: mappedFiles,
          signal: params.signal,
        });

        if (step.endpoint.executionMode === 'webhook') {
          const taskId = extractTaskId(result.data, step.endpoint);
          if (!taskId) throw new Error('Webhook taskId not found in response');
          const externalTaskIds = { ...(job.externalTaskIds || {}), [String(step.stepOrder)]: taskId };
          await jobsRepo.update({
            filterByTk: params.jobId,
            values: { status: 'polling', externalTaskIds, leaseExpiresAt: null },
          });
          return { kind: 'waiting_webhook', stepKey: params.stepKey, outputAlias, taskId };
        }

        const isAsyncAccepted =
          step.endpoint.executionMode === 'polling' ||
          result.status === 202 ||
          (isRecord(result.data) && result.data.done === false);

        if (isAsyncAccepted) {
          const taskId = extractTaskId(result.data, step.endpoint);
          if (taskId) {
            const externalTaskIds = { ...(job.externalTaskIds || {}), [String(step.stepOrder)]: taskId };
            await jobsRepo.update({
              filterByTk: params.jobId,
              values: {
                status: 'polling',
                externalTaskIds,
                leaseExpiresAt: new Date(Date.now() + DEFAULT_JOB_LEASE_MS),
              },
            });
            const polledPayload = await this.pollCustomRestEndpoint(step.endpoint, taskId, params.signal);
            await jobsRepo.update({
              filterByTk: params.jobId,
              values: {
                status: 'running',
                stepResults: { ...context.stepResults, [outputAlias]: polledPayload },
              },
            });
            return {
              kind: 'completed',
              stepKey: params.stepKey,
              outputAlias,
              responsePayload: polledPayload,
            };
          }
          if (step.endpoint.executionMode === 'polling') {
            throw new Error('Polling taskId not found in response');
          }
        }

        await jobsRepo.update({
          filterByTk: params.jobId,
          values: {
            stepResults: { ...context.stepResults, [outputAlias]: result.data },
          },
        });
        return {
          kind: 'completed',
          stepKey: params.stepKey,
          outputAlias,
          responsePayload: result.data,
        };
      } catch (err: unknown) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (params.signal?.aborted) throw lastError;
        retries -= 1;
      }
    }

    if (step.onError === 'skip') {
      await this.appendJobTimeline(params.jobId, [
        {
          at: new Date().toISOString(),
          stage: 'pipeline_step',
          status: 'warning',
          message: `Step ${step.stepOrder} "${step.name}" skipped after error: ${lastError?.message || 'unknown'}`,
        },
      ]);
      return { kind: 'skipped', stepKey: params.stepKey, outputAlias };
    }

    throw lastError || new Error(`Step ${step.name} failed`);
  }

  private async executeCanonicalStepDomain(
    job: JobState,
    pipeline: PipelineDef,
    step: PipelineStepDef,
    outputAlias: string,
    mappedBody: Record<string, unknown>,
    context: ExecutionContext,
    signal?: AbortSignal,
  ): Promise<PipelineStepDomainOutcome> {
    if (!this.orchestrator) {
      throw new Error('OperationOrchestrator is not attached');
    }
    if (!context.principal) this.orchestrator.access.fail(403, 'The job has no DU authorization snapshot.');
    const endpoint = step.endpoint;
    const businessId = endpoint.businessId || 'document-core';
    const action = endpoint.actionName || 'ingest';
    const stepInput: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(mappedBody || {})) {
      if (v !== undefined) stepInput[k] = v;
    }
    if (endpoint.discriminatorField && endpoint.discriminatorValue) {
      stepInput[endpoint.discriminatorField] = endpoint.discriminatorValue;
    }

    const submitted = await this.orchestrator.submitOperation({
      principal: context.principal,
      businessId,
      action,
      submission: {
        input: stepInput,
        artifacts: context.artifactIds.map((artifactId) => ({ artifactId, role: 'input' })),
        documentSelection: isRecord(context.input.documentSelection)
          ? (context.input.documentSelection as never)
          : undefined,
      },
      waitCompletionMs: Math.min(endpoint.pollTimeout || 30_000, 15_000),
      source: job.source || 'pipeline',
      parentJobId: job.id,
      stepLabel: `Step ${step.stepOrder}: ${step.name}`,
      preferredWorkflowKey: pipeline.workflowKey ?? undefined,
    });

    if (signal?.aborted) {
      await this.orchestrator.cancelOperation(context.principal.tenantId, submitted.operationId).catch(() => undefined);
      throw new Error('Pipeline step execution aborted');
    }

    const opRecord = await this.orchestrator.getOperationRecordOrThrow(
      context.principal.tenantId,
      submitted.operationId,
    );
    const jobsRepo = this.db.getRepository(JOBS_COLLECTION);

    if (opRecord.state === 'WAITING_INPUT' || !TERMINAL_OPERATION_STATES.has(opRecord.state)) {
      const externalTaskIds = { ...(job.externalTaskIds || {}), [String(step.stepOrder)]: opRecord.operationId };
      await jobsRepo.update({
        filterByTk: job.id,
        values: {
          status: opRecord.state === 'WAITING_INPUT' ? 'waiting_input' : 'running',
          operationId: opRecord.operationId,
          waitState: opRecord.waitState ?? null,
          usage: opRecord.usage ?? null,
          externalTaskIds,
          leaseExpiresAt: null,
        },
      });
      return {
        kind: 'waiting_child_op',
        stepKey: String(step.stepOrder),
        outputAlias,
        childOperationId: opRecord.operationId,
      };
    }

    if (opRecord.state !== 'SUCCEEDED') {
      throw new Error(
        opRecord.errorProblem?.detail || opRecord.errorProblem?.title || `Operation ended in state ${opRecord.state}`,
      );
    }

    const responsePayload = {
      ...(opRecord.outputPayload || {}),
      usage: opRecord.usage,
      operationId: opRecord.operationId,
    };

    await jobsRepo.update({
      filterByTk: job.id,
      values: {
        operationId: opRecord.operationId,
        usage: opRecord.usage ?? null,
        stepResults: { ...context.stepResults, [outputAlias]: responsePayload },
      },
    });

    return {
      kind: 'completed',
      stepKey: String(step.stepOrder),
      outputAlias,
      operationId: opRecord.operationId,
      responsePayload,
    };
  }

  async finalizePipelineJob(jobId: number): Promise<Record<string, unknown>> {
    const jobsRepo = this.db.getRepository(JOBS_COLLECTION);
    const jobRow = await jobsRepo.findOne({ filterByTk: jobId });
    if (!jobRow) throw new Error(`Pipeline job #${jobId} not found`);
    const job = toPlain<JobState>(jobRow);

    const pipeline = await this.getJobDefinition(job);
    if (!pipeline) throw new Error(`Pipeline ${String(job.pipelineId)} not found`);

    const context = await this.loadPipelineContext(jobId);

    let finalResult: unknown = context.stepResults;
    if (pipeline.outputMapping && Object.keys(pipeline.outputMapping).length > 0) {
      const mapped = this.resolveMapping(pipeline.outputMapping, context);
      const compact = Object.fromEntries(Object.entries(mapped).filter(([, v]) => v !== undefined));
      finalResult = Object.keys(compact).length > 0 ? compact : context.stepResults;
    }

    const completedAt = new Date();
    await this.appendJobTimeline(jobId, [
      {
        at: completedAt.toISOString(),
        stage: 'output_and_webhook',
        status: 'success',
        message: `Pipeline "${pipeline.name}" completed all steps via NocoBase Workflow Queue`,
      },
    ]);

    await jobsRepo.update({
      filterByTk: jobId,
      values: {
        status: 'completed',
        input: context.input,
        stepResults: context.stepResults,
        finalResult,
        waitState: null,
        completedAt,
        leaseExpiresAt: null,
      },
    });

    await this.getWorkflowAdapter()
      ?.onPipelineJobSettled?.({ jobId, workflowType: job.workflowType })
      .catch(() => undefined);
    await this.onJobSettled?.(jobId).catch(() => undefined);

    return {
      jobId,
      status: 'completed',
      stepCount: Object.keys(context.stepResults).length,
    };
  }

  async failPipelineJob(jobId: number, errorMessage: string, cancelled = false): Promise<void> {
    const jobsRepo = this.db.getRepository(JOBS_COLLECTION);
    const row = await jobsRepo.findOne({ filterByTk: jobId });
    if (!row) return;
    const current = toPlain<JobState>(row);
    if (['completed', 'failed', 'cancelled', 'timeout'].includes(current.status)) return;

    const endedAt = new Date();
    await this.appendJobTimeline(jobId, [
      {
        at: endedAt.toISOString(),
        stage: 'output_and_webhook',
        status: cancelled ? 'warning' : 'error',
        message: cancelled ? 'Pipeline cancelled via NocoBase Workflow Queue' : errorMessage,
      },
    ]);

    await jobsRepo.update({
      filterByTk: jobId,
      values: {
        status: cancelled ? 'cancelled' : 'failed',
        ...(cancelled ? {} : { error: errorMessage }),
        completedAt: endedAt,
        leaseExpiresAt: null,
      },
    });

    await this.getWorkflowAdapter()
      ?.onPipelineJobSettled?.({ jobId, workflowType: current.workflowType })
      .catch(() => undefined);
    await this.onJobSettled?.(jobId).catch(() => undefined);
  }

  resolveMapping(mapping: Record<string, unknown>, context: ExecutionContext): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(mapping)) {
      if (typeof value === 'string') {
        if (value.startsWith('$input.')) {
          result[key] = this.getNestedValue(context.input, value.replace('$input.', ''));
        } else if (value.startsWith('$step[')) {
          const match = value.match(/^\$step\[(.*?)\]\.(?:response\.)?(.*)$/);
          if (match) {
            const stepKey = match[1];
            const path = match[2];
            const stepResult = context.stepResults[stepKey];
            result[key] =
              path === 'response' &&
              (!isRecord(stepResult) || !Object.prototype.hasOwnProperty.call(stepResult, 'response'))
                ? stepResult
                : path
                  ? this.getNestedValue(stepResult, path)
                  : stepResult;
          } else {
            result[key] = value;
          }
        } else if (value === '$files') {
          // Handled via context.files
        } else {
          result[key] = value;
        }
      } else {
        result[key] = value;
      }
    }
    return result;
  }

  evaluateCondition(condition: unknown, context: ExecutionContext): boolean {
    if (!condition || !isRecord(condition)) return true;

    const resolveValue = (v: unknown): unknown => {
      if (typeof v === 'string' && v.startsWith('$step[')) {
        const match = v.match(/^\$step\[(.*?)\]\.(?:response\.)?(.*)$/);
        if (match) return this.getNestedValue(context.stepResults[match[1]], match[2]);
      }
      return v;
    };

    const fieldVal = resolveValue(condition.field);
    const val = resolveValue(condition.value);

    switch (condition.op) {
      case 'eq':
        return fieldVal === val;
      case 'neq':
        return fieldVal !== val;
      case 'gt':
        return Number(fieldVal) > Number(val);
      case 'lt':
        return Number(fieldVal) < Number(val);
      case 'exists':
        return fieldVal !== undefined && fieldVal !== null;
      default:
        return true;
    }
  }

  private getNestedValue(obj: unknown, path: string): unknown {
    if (!obj || !path) return obj;
    return path.split('.').reduce<unknown>((acc, part) => (isRecord(acc) ? acc[part] : undefined), obj);
  }
}
