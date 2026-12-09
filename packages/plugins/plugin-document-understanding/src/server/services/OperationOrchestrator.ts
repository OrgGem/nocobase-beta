// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'crypto';
import { DuAccessService, type DuPrincipal } from './DuAccessService';
import { EventEmitter } from 'events';
import { Agent as HttpAgent } from 'http';
import { Agent as HttpsAgent } from 'https';
import { callbackLookup, isBlockedCallbackHost } from './callback-egress';
import axios from 'axios';
import type { Application } from '@nocobase/server';
import { UniqueConstraintError, type Database } from '@nocobase/database';
import {
  createProblem,
  isDuWorkflowType,
  resolveDuWorkflowType,
  TERMINAL_OPERATION_STATES,
  type ArtifactEnvelopeItem,
  type CoverageOutcome,
  type DocumentInputCoverage,
  type DocumentInputPlan,
  type DocumentInputPlanItem,
  type DuOperationState,
  type DuWorkflowType,
  type OperationProgress,
  type OperationView,
  type PageSelectionSpec,
  type ProblemDetails,
  type ResultEnvelope,
  type SubmissionPayload,
  type UsageMetrics,
  type WaitState,
} from '../contracts/du-contracts';
import type {
  CompletedDomainOutcome,
  DomainExecutionOutcome,
  JobRunSource,
  JobTimelineEvent,
  PipelineDef,
  ServiceConfig,
  UsageSummaryView,
  WaitingInputDomainOutcome,
  WorkflowQueueAdapter,
} from '../types';
import { ArtifactStorageService, DuHttpError, type ArtifactRecord } from './ArtifactStorageService';
import { BuiltinBusinessEngine } from './BuiltinBusinessEngine';
import type { FileInput } from './ExternalApiClient';
import { ExternalDuReworkClient } from './ExternalDuReworkClient';
import type { ExecutionContext, PipelineExecutor } from './PipelineExecutor';
import { RunHistoryLedger } from './RunHistoryLedger';
import { settleUserWorkflowNodesForOperation } from '../workflow/DocumentUnderstandingInstruction';

const OPERATIONS_COLLECTION = 'doc_understanding_operations';
const ARTIFACTS_COLLECTION = 'doc_understanding_artifacts';
const CHECKPOINTS_COLLECTION = 'doc_understanding_checkpoints';
const MAX_INLINE_WEBHOOK_RESULT_BYTES = 256 * 1024; // 256 KiB per BRD Section 4.4
const DEFAULT_OPERATION_LEASE_MS = 10 * 60 * 1000;
const CROSS_NODE_POLL_MS = 250;

import { FlowDefinitionService } from './FlowDefinitionService';

export interface PrivateOperationSubmission extends SubmissionPayload {
  _definition?: PipelineDef;
  _flowRevisionId?: number | null;
  _submittedInput?: Record<string, unknown>;
  _principal?: DuPrincipal;
  _checkpoint?: Record<string, unknown>;
  _parentJobId?: number;
  _source?: JobRunSource;
  _urlPrefix?: string;
}

export interface OperationRecord {
  id?: number;
  operationId: string;
  tenantId: string;
  roleName?: string;
  authType?: string;
  credentialFingerprint?: string;
  businessId: string;
  businessVersion: string;
  action: string;
  variant?: string | null;
  state: DuOperationState;
  stateVersion: number;
  correlationId?: string | null;
  clientReference?: string | null;
  idempotencyKey?: string | null;
  requestFingerprint?: string | null;
  submission: Partial<PrivateOperationSubmission> & Record<string, unknown>;
  progress?: OperationProgress | null;
  waitState?: WaitState | null;
  documentInputPlan?: DocumentInputPlan | null;
  documentInputCoverage?: DocumentInputCoverage | null;
  resultEnvelope?: ResultEnvelope | null;
  outputPayload?: Record<string, unknown> | null;
  usage?: UsageMetrics | null;
  warnings?: string[] | null;
  errorProblem?: ProblemDetails | null;
  externalOperationId?: string | null;
  pipelineId?: number | null;
  workflowType?: DuWorkflowType | null;
  workflowKey?: string | null;
  workflowRevisionId?: string | null;
  executionId?: string | null;
  deadlineAt?: Date | string | null;
  completedAt?: Date | string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
  ownedBy?: string | null;
  leaseExpiresAt?: Date | string | null;
  createdById?: number | null;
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

function sha256String(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DuHttpError(createProblem(499, 'CANCELLED', 'Operation execution aborted')));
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

function assertSafeOutboundCallbackUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new DuHttpError(
      createProblem(422, 'INVALID_SCHEMA', 'Invalid callback.url', {
        errors: [{ pointer: '/callback/url', message: 'Must be a valid HTTP(S) URL' }],
      }),
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new DuHttpError(createProblem(422, 'INVALID_SCHEMA', 'callback.url must use https:// or http://'));
  }
  if (parsed.username || parsed.password) {
    throw new DuHttpError(createProblem(422, 'INVALID_SCHEMA', 'callback.url must not embed credentials'));
  }
  if (isBlockedCallbackHost(parsed.hostname)) {
    throw new DuHttpError(
      createProblem(422, 'INVALID_SCHEMA', 'callback.url target host is blocked by egress SSRF policy'),
    );
  }
  return parsed.toString();
}

function resolveBusinessVersion(businessId: string): string {
  if (businessId === 'document-core') return '2.0.0';
  if (businessId === 'lc-checker') return '1.2.0';
  if (businessId === 'example-review') return '1.0.0';
  throw new DuHttpError(createProblem(404, 'NOT_FOUND', `Business "${businessId}" is not registered`));
}

function resolveVariantFromInput(action: string, input: Record<string, unknown>): string | undefined {
  if (action === 'ingest' || action === 'compare') return typeof input.mode === 'string' ? input.mode : undefined;
  if (action === 'extract') return typeof input.type === 'string' ? input.type : undefined;
  if (action === 'analyze' || action === 'generate') return typeof input.task === 'string' ? input.task : undefined;
  if (action === 'transform') {
    return typeof input.variant === 'string'
      ? input.variant
      : typeof input.action === 'string'
        ? input.action
        : undefined;
  }
  return undefined;
}

export class OperationOrchestrator {
  public readonly access: DuAccessService;
  private readonly app: Application;
  private readonly db: Database;
  public readonly artifactStorage: ArtifactStorageService;
  public readonly builtinEngine: BuiltinBusinessEngine;
  public readonly historyLedger: RunHistoryLedger;
  private readonly getConfig: () => Promise<ServiceConfig>;
  private readonly getWorkflowAdapter: () => WorkflowQueueAdapter | undefined;
  private pipelineExecutor?: PipelineExecutor;
  private readonly nodeId: string;
  private readonly stateEvents = new EventEmitter();

  constructor(params: {
    app: Application;
    db: Database;
    artifactStorage: ArtifactStorageService;
    builtinEngine: BuiltinBusinessEngine;
    getConfig: () => Promise<ServiceConfig>;
    getWorkflowAdapter: () => WorkflowQueueAdapter | undefined;
    nodeId: string;
  }) {
    this.app = params.app;
    this.access = new DuAccessService(params.app);
    this.db = params.db;
    this.artifactStorage = params.artifactStorage;
    this.builtinEngine = params.builtinEngine;
    this.getConfig = params.getConfig;
    this.getWorkflowAdapter = params.getWorkflowAdapter;
    this.nodeId = params.nodeId;
    this.historyLedger = new RunHistoryLedger(params.db, params.nodeId, params.app?.logger);
    this.stateEvents.setMaxListeners(200);
  }

  setPipelineExecutor(executor: PipelineExecutor): void {
    this.pipelineExecutor = executor;
  }

  private requireWorkflowAdapter(correlationId?: string): WorkflowQueueAdapter {
    const adapter = this.getWorkflowAdapter();
    if (!adapter) {
      throw new DuHttpError(
        createProblem(
          503,
          'WORKFLOW_QUEUE_UNAVAILABLE',
          'NocoBase Workflow Queue plugin (plugin-workflow-document-understanding) is not active or provisioned',
          { correlationId },
        ),
      );
    }
    return adapter;
  }

  /* ─── Canonical Operation Submission & NocoBase Workflow Queue Dispatch ─── */

  async submitOperation(params: {
    principal: DuPrincipal;
    businessId: string;
    action: string;
    submission: SubmissionPayload;
    idempotencyKey?: string;
    correlationId?: string;
    urlPrefix?: string;
    waitCompletionMs?: number;
    source?: JobRunSource;
    ingressPath?: string;
    parentJobId?: number;
    stepLabel?: string;
    preferredWorkflowKey?: string;
  }): Promise<{
    httpStatus: 200 | 202;
    operationId: string;
    state: DuOperationState;
    stateVersion: number;
    replayed: boolean;
    correlationId: string;
    links: { self: string; result: string };
  }> {
    const { principal, businessId, action, submission, idempotencyKey, urlPrefix = '/api/du/v1' } = params;
    const businessVersion = resolveBusinessVersion(businessId);
    this.access.require(principal, 'submit');
    this.access.assertBusiness(principal, businessId, action);

    if (!isRecord(submission) || !isRecord(submission.input)) {
      throw new DuHttpError(
        createProblem(422, 'INVALID_SCHEMA', 'Request body must include an "input" object', {
          errors: [{ pointer: '/input', message: 'Expected object' }],
        }),
      );
    }

    if (submission.callback?.url) {
      assertSafeOutboundCallbackUrl(submission.callback.url);
    }

    const effectiveInput = this.access.applyDefaults(principal, submission.input);
    const correlationId = (params.correlationId || crypto.randomUUID()).trim();
    const fingerprint = sha256String(
      JSON.stringify({
        businessId,
        action,
        input: effectiveInput,
        artifacts: submission.artifacts || [],
        documentSelection: submission.documentSelection || null,
        sourceUrl: submission.sourceUrl || null,
      }),
    );

    const opsRepo = this.db.getRepository(OPERATIONS_COLLECTION);
    const replayExisting = async () => {
      if (!idempotencyKey?.trim()) return undefined;
      const existingRow = await opsRepo.findOne({
        filter: { tenantId: principal.tenantId, idempotencyKey: idempotencyKey.trim() },
      });
      if (existingRow) {
        const existing = toPlain<OperationRecord>(existingRow);
        this.access.assertBusiness(principal, existing.businessId, existing.action);
        if (existing.requestFingerprint && existing.requestFingerprint !== fingerprint) {
          throw new DuHttpError(
            createProblem(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Idempotency-Key was already used with a different request payload',
              { correlationId },
            ),
          );
        }
        return {
          httpStatus: 200 as const,
          operationId: existing.operationId,
          state: existing.state,
          stateVersion: existing.stateVersion,
          replayed: true as const,
          correlationId: existing.correlationId || correlationId,
          links: {
            self: `${urlPrefix}/operations/${existing.operationId}`,
            result: `${urlPrefix}/operations/${existing.operationId}/result`,
          },
        };
      }
    };
    const replay = await replayExisting();
    if (replay) return replay;

    const config = await this.getConfig();
    const maxFiles = config.maxFilesPerRequest ?? 20;
    const maxBytes = config.maxFileSizeBytes ?? 10 * 1024 * 1024;
    const artifactRefs = Array.isArray(submission.artifacts) ? submission.artifacts : [];

    if (artifactRefs.length > maxFiles) {
      throw new DuHttpError(
        createProblem(422, 'INVALID_SCHEMA', `Too many input artifacts (${artifactRefs.length} > max ${maxFiles})`, {
          correlationId,
        }),
      );
    }

    const resolvedArtifacts: ArtifactRecord[] = [];
    for (const ref of artifactRefs) {
      if (!ref || typeof ref.artifactId !== 'string') {
        throw new DuHttpError(
          createProblem(422, 'INVALID_SCHEMA', 'Each artifact reference must specify artifactId', { correlationId }),
        );
      }
      await this.access.assertArtifact(principal, ref.artifactId);
      const record = await this.artifactStorage.getArtifactOrThrow(principal.tenantId, ref.artifactId);
      if (record.state !== 'READY') {
        throw new DuHttpError(
          createProblem(409, 'STATE_CONFLICT', `Artifact ${ref.artifactId} is not READY (state=${record.state})`, {
            correlationId,
          }),
        );
      }
      if (record.sizeBytes > maxBytes) {
        throw new DuHttpError(
          createProblem(
            413,
            'PAYLOAD_TOO_LARGE',
            `Artifact ${ref.artifactId} (${record.sizeBytes} bytes) exceeds documentInput policy limit (${maxBytes} bytes)`,
            { correlationId },
          ),
        );
      }
      resolvedArtifacts.push(record);
    }

    const adapter = this.requireWorkflowAdapter(correlationId);
    const variant = resolveVariantFromInput(action, effectiveInput) ?? null;
    const matchedPipeline = params.parentJobId
      ? null
      : await this.historyLedger.resolveConfiguredPipeline(businessId, action, variant);

    if (matchedPipeline && !matchedPipeline.enabled) {
      throw new DuHttpError(
        createProblem(
          503,
          'PIPELINE_DISABLED',
          `Configured pipeline "${matchedPipeline.name}" for ${businessId}/${action} is disabled`,
          { correlationId },
        ),
      );
    }

    const workflowType: DuWorkflowType = isDuWorkflowType(matchedPipeline?.workflowType)
      ? matchedPipeline.workflowType
      : resolveDuWorkflowType(businessId, action);
    const preferredWorkflowKey = params.preferredWorkflowKey || matchedPipeline?.workflowKey || undefined;

    const documentInputPlan = this.buildDocumentInputPlan(resolvedArtifacts, submission);
    const operationId = crypto.randomUUID();
    const deadlineMs = config.pollTimeout || 300_000;
    const deadlineAt = new Date(Date.now() + deadlineMs);
    const runSource: JobRunSource =
      params.source || (principal.kind === 'nocobase_api_key' ? 'public_api' : 'admin_ui');

    const privateSubmission: PrivateOperationSubmission = {
      input: effectiveInput,
      _submittedInput: submission.input,
      _flowRevisionId: matchedPipeline?.activeRevisionId,
      _definition: matchedPipeline
        ? await new FlowDefinitionService(this.db).executionDefinition(matchedPipeline)
        : undefined,
      artifacts: submission.artifacts,
      documentSelection: submission.documentSelection,
      sourceUrl: submission.sourceUrl,
      callback: submission.callback,
      clientReference: submission.clientReference,
      _principal: principal,
      _parentJobId: params.parentJobId,
      _source: runSource,
      _urlPrefix: urlPrefix,
    };

    const admitAndCreateOperation = async (): Promise<{
      initialState: DuOperationState;
      workflowRevisionId: string;
      rowId: number | string;
    }> => {
      const dispatch = await adapter
        .prepareOperationDispatch({
          workflowType,
          workflowKey: preferredWorkflowKey,
          bypassConcurrencyGate: Boolean(params.parentJobId),
        })
        .catch((err: unknown) => {
          if (err instanceof DuHttpError) throw err;
          throw new DuHttpError(
            createProblem(
              503,
              'WORKFLOW_QUEUE_UNAVAILABLE',
              err instanceof Error ? err.message : 'Managed operation workflow is unavailable',
              { correlationId },
            ),
          );
        });

      const initialState: DuOperationState = dispatch.queuedForSlot ? 'QUEUED' : 'ACCEPTED';

      return this.db.sequelize.transaction(async (transaction) => {
        // Persist private submission checkpoint BEFORE creating the trigger row
        // so `executions.context.data` never stores sensitive document inputs/callbacks.
        await this.db.getRepository(CHECKPOINTS_COLLECTION).create({
          transaction,
          values: {
            scopeType: 'operation',
            scopeId: operationId,
            stepKey: 'input',
            status: 'completed',
            payload: privateSubmission,
          },
        });

        if (resolvedArtifacts.length > 0) {
          await this.db.getRepository(ARTIFACTS_COLLECTION).update({
            transaction,
            filter: {
              tenantId: principal.tenantId,
              artifactId: { $in: resolvedArtifacts.map((a) => a.artifactId) },
              operationId: null,
            },
            values: { operationId },
          });
        }

        const createdRow = await opsRepo.create({
          transaction,
          values: {
            operationId,
            tenantId: principal.tenantId,
            roleName: principal.roleName,
            authType: principal.kind,
            credentialFingerprint: principal.credentialFingerprint,
            businessId,
            businessVersion,
            action,
            variant,
            pipelineId: matchedPipeline?.id ?? null,
            workflowType: dispatch.workflowType,
            state: initialState,
            stateVersion: 1,
            correlationId,
            clientReference: submission.clientReference ?? null,
            idempotencyKey: idempotencyKey?.trim() || null,
            requestFingerprint: fingerprint,
            workflowKey: dispatch.workflowKey,
            workflowRevisionId: dispatch.workflowRevisionId,
            submission: {
              artifactCount: resolvedArtifacts.length,
              inputKeys: Object.keys(effectiveInput),
              hasCallback: Boolean(submission.callback?.url),
              ...(params.parentJobId ? { _parentJobId: params.parentJobId } : {}),
              _source: runSource,
            },
            progress: { percent: 0, message: initialState },
            documentInputPlan,
            deadlineAt,
            ownedBy: this.nodeId,
            leaseExpiresAt: dispatch.queuedForSlot ? null : new Date(Date.now() + DEFAULT_OPERATION_LEASE_MS),
            createdById: principal.userId ?? null,
          },
        });
        await this.historyLedger.recordOperationStart({
          transaction,
          operationId,
          principal,
          source: runSource,
          ingressPath: params.ingressPath,
          parentJobId: params.parentJobId,
          stepLabel: params.stepLabel,
          pipelineId: matchedPipeline?.id ?? null,
          flowRevisionId: matchedPipeline?.activeRevisionId,
          businessId,
          action,
          variant,
          engineMode: config.engineMode || 'builtin',
          correlationId,
          workflowType: dispatch.workflowType,
          workflowKey: dispatch.workflowKey,
          workflowRevisionId: dispatch.workflowRevisionId,
          queuedForSlot: dispatch.queuedForSlot,
          activeCount: dispatch.activeCount,
          maxConcurrency: dispatch.maxConcurrency,
          input: effectiveInput,
          artifacts: resolvedArtifacts,
        });

        const plainCreated = toPlain<{ id: number | string }>(createdRow);

        return {
          initialState,
          workflowRevisionId: dispatch.workflowRevisionId,
          rowId: plainCreated.id,
        };
      });
    };

    let admitted: Awaited<ReturnType<typeof admitAndCreateOperation>>;
    try {
      admitted = adapter.runWithAdmissionLock
        ? await adapter.runWithAdmissionLock(workflowType, admitAndCreateOperation)
        : await admitAndCreateOperation();
    } catch (error) {
      // The unique tenant/key index chooses the winner even across different workflow admission locks.
      if (error instanceof UniqueConstraintError) {
        const replay = await replayExisting();
        if (replay) return replay;
      }
      throw error;
    }
    const { initialState, workflowRevisionId, rowId } = admitted;

    if (initialState === 'ACCEPTED' && adapter.dispatchOperationExecution) {
      await adapter.dispatchOperationExecution({
        workflowRevisionId,
        rowId,
        operationId,
      });
    }

    if (params.waitCompletionMs && params.waitCompletionMs > 0) {
      await this.waitForOperation(
        principal.tenantId,
        operationId,
        Math.ceil(params.waitCompletionMs / 1000),
        urlPrefix,
      );
      const latest = await this.getOperationRecordOrThrow(principal.tenantId, operationId);
      return {
        httpStatus: 202,
        operationId,
        state: latest.state,
        stateVersion: latest.stateVersion,
        replayed: false,
        correlationId,
        links: {
          self: `${urlPrefix}/operations/${operationId}`,
          result: `${urlPrefix}/operations/${operationId}/result`,
        },
      };
    }

    return {
      httpStatus: 202,
      operationId,
      state: initialState,
      stateVersion: 1,
      replayed: false,
      correlationId,
      links: {
        self: `${urlPrefix}/operations/${operationId}`,
        result: `${urlPrefix}/operations/${operationId}/result`,
      },
    };
  }

  private buildDocumentInputPlan(artifacts: ArtifactRecord[], submission: SubmissionPayload): DocumentInputPlan {
    const sel = submission.documentSelection;
    let selectedArtifacts = artifacts;
    if (sel?.artifactIds && sel.artifactIds.length > 0) {
      const allowedSet = new Set(sel.artifactIds);
      selectedArtifacts = artifacts.filter((a) => allowedSet.has(a.artifactId));
    }

    const items: DocumentInputPlanItem[] = selectedArtifacts.map((artifact) => {
      const explicitPageSel = sel?.pageSelections?.find((p) => p.artifactId === artifact.artifactId);
      const selection: PageSelectionSpec = explicitPageSel ? explicitPageSel.selection : { kind: 'all' };
      return {
        artifactId: artifact.artifactId,
        fileName: artifact.fileName,
        mimeType: artifact.mimeType,
        selection,
      };
    });

    return {
      kind: 'documentInputPlan',
      schemaVersion: 1,
      items,
    };
  }

  async getPrivateSubmission(operationId: string): Promise<PrivateOperationSubmission> {
    const cpRow = await this.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
      filter: { scopeType: 'operation', scopeId: operationId, stepKey: 'input' },
    });
    if (cpRow) {
      const plain = toPlain<{ payload?: unknown }>(cpRow);
      if (isRecord(plain.payload)) {
        return {
          input: isRecord(plain.payload.input) ? plain.payload.input : {},
          ...(plain.payload as Partial<PrivateOperationSubmission>),
        };
      }
    }
    const op = await this.getOperationRecordOrThrow('*', operationId);
    return {
      input: isRecord(op.submission?.input) ? op.submission.input : {},
      ...(op.submission as Partial<PrivateOperationSubmission>),
    };
  }

  private async syncJobForOperation(
    op: OperationRecord,
    privateSub: PrivateOperationSubmission,
    events: JobTimelineEvent[],
    standalonePatch: Record<string, unknown> = {},
  ): Promise<void> {
    const parentJobId = privateSub._parentJobId ?? op.submission?._parentJobId;
    if (parentJobId) {
      await this.historyLedger.appendTimelineByJobId(
        parentJobId,
        events,
        standalonePatch.warnings ? { warnings: standalonePatch.warnings } : {},
      );
      return;
    }
    await this.historyLedger.appendTimelineByOperationId(op.operationId, events, standalonePatch);
  }

  /* ─── Domain Execution Methods Called by `plugin-workflow-document-understanding` ─── */

  async markOperationRunning(operationId: string, executionId: string): Promise<void> {
    const op = await this.getOperationRecordOrThrow('*', operationId);
    if (TERMINAL_OPERATION_STATES.has(op.state)) return;
    const privateSub = await this.getPrivateSubmission(operationId);
    const nowIso = new Date().toISOString();

    await this.syncJobForOperation(
      op,
      privateSub,
      [
        {
          at: nowIso,
          stage: 'workflow_queue',
          status: 'info',
          message: `Claimed by NocoBase Workflow execution #${executionId}`,
          meta: { executionId, workflowRevisionId: op.workflowRevisionId },
        },
      ],
      {
        status: 'running',
        executionId,
        ownedBy: this.nodeId,
        leaseExpiresAt: new Date(Date.now() + DEFAULT_OPERATION_LEASE_MS),
      },
    );

    await this.transitionOperation(operationId, {
      state: 'RUNNING',
      executionId,
      progress: { percent: 10, message: 'RUNNING' },
      ownedBy: this.nodeId,
      leaseExpiresAt: new Date(Date.now() + DEFAULT_OPERATION_LEASE_MS),
    });
  }

  async executeOperationDomain(params: {
    operationId: string;
    resumedInput?: Record<string, unknown>;
    checkpointData?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<DomainExecutionOutcome> {
    const stepStartMs = Date.now();
    const op = await this.getOperationRecordOrThrow('*', params.operationId);
    const privateSub = await this.getPrivateSubmission(params.operationId);
    const config = await this.getConfig();
    const opsRepo = this.db.getRepository(OPERATIONS_COLLECTION);

    const artifacts = await Promise.all(
      (privateSub.artifacts || []).map((ref) => this.artifactStorage.getArtifactOrThrow(op.tenantId, ref.artifactId)),
    );

    const shouldUseExternalGateway =
      config.engineMode === 'du_rework' ||
      (config.engineMode === 'hybrid' &&
        !this.builtinEngine.resolveAiManager() &&
        Boolean(config.baseUrl) &&
        config.baseUrl !== 'http://localhost:8000');

    if (shouldUseExternalGateway) {
      return this.executeExternalDomainStep(op, privateSub, artifacts, config, stepStartMs, params);
    }

    if (op.pipelineId && !privateSub._parentJobId) {
      const pipelineRow = await this.db.getRepository('doc_understanding_pipelines').findOne({
        filter: { id: op.pipelineId },
        appends: ['steps', 'steps.endpoint'],
      });
      const matchedPipeline = privateSub._definition || (pipelineRow ? toPlain<PipelineDef>(pipelineRow) : null);
      if (!privateSub._definition && matchedPipeline && !matchedPipeline.enabled) {
        throw new DuHttpError(
          createProblem(503, 'PIPELINE_DISABLED', `Configured pipeline "${matchedPipeline.name}" is disabled`),
        );
      }
      if (matchedPipeline && Array.isArray(matchedPipeline.steps) && matchedPipeline.steps.length > 0) {
        return this.executeConfiguredPipelineForOperation({
          op,
          privateSub,
          pipeline: matchedPipeline,
          artifacts,
          config,
          stepStartMs,
          resumedInput: params.resumedInput,
          checkpointData: params.checkpointData,
          signal: params.signal,
        });
      }
    }

    const planItems = op.documentInputPlan?.items || [];
    const outcome = await this.builtinEngine.execute({
      operationId: params.operationId,
      tenantId: op.tenantId,
      businessId: op.businessId,
      action: op.action,
      input: privateSub.input,
      artifacts,
      planItems,
      config,
      resumedInput: params.resumedInput,
      checkpointData: params.checkpointData,
      principal: privateSub._principal,
      userId: op.createdById ?? undefined,
      signal: params.signal,
      onProgress: async (percent, message) => {
        await opsRepo.update({
          filter: { operationId: params.operationId },
          values: { progress: { percent, message } },
        });
      },
    });

    const durationMs = Math.max(0, Date.now() - stepStartMs);
    if (outcome.kind === 'waiting_input') {
      return {
        kind: 'waiting_input',
        waitState: outcome.waitState,
        checkpointData: outcome.checkpointData,
        usage: outcome.usage,
        durationMs,
      };
    }

    return {
      kind: 'completed',
      outputPayload: outcome.outputPayload,
      extraOutputArtifactIds: outcome.extraOutputArtifacts.map((a) => a.artifactId),
      coverageOutcomes: outcome.coverageOutcomes,
      usage: outcome.usage,
      warnings: outcome.warnings,
      durationMs,
    };
  }

  private async executeConfiguredPipelineForOperation(params: {
    op: OperationRecord;
    privateSub: PrivateOperationSubmission;
    pipeline: PipelineDef;
    artifacts: ArtifactRecord[];
    config: ServiceConfig;
    stepStartMs: number;
    resumedInput?: Record<string, unknown>;
    checkpointData?: Record<string, unknown>;
    signal?: AbortSignal;
  }): Promise<DomainExecutionOutcome> {
    const { op, privateSub, pipeline, artifacts, config, stepStartMs, resumedInput, checkpointData, signal } = params;
    const opsRepo = this.db.getRepository(OPERATIONS_COLLECTION);
    const planItems = op.documentInputPlan?.items || [];
    const sortedSteps = [...(pipeline.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);

    let cachedRestFiles: FileInput[] | null = null;
    const getRestFiles = (): FileInput[] => {
      if (!cachedRestFiles) {
        cachedRestFiles = artifacts.map((art) => ({
          fieldName: 'file',
          buffer: this.artifactStorage.readArtifactBuffer(art),
          filename: art.fileName,
          mimeType: art.mimeType,
        }));
      }
      return cachedRestFiles;
    };

    const execCtx: ExecutionContext = {
      principal: privateSub._principal,
      input: privateSub.input,
      files: [],
      artifactIds: artifacts.map((a) => a.artifactId),
      stepResults: {},
      jobId: 0,
      userId: op.createdById ?? undefined,
    };

    const accumulatedUsage: UsageMetrics = {
      inputTokens: 0,
      outputTokens: 0,
      costMicrousd: 0,
      costStatus: 'estimated',
      model: config.llmModel || 'builtin',
      provider: config.llmService || 'builtin',
      measurement: 'estimated',
    };
    const extraOutputArtifactIds: string[] = [];
    const coverageOutcomes: CoverageOutcome[] = [];
    const warnings: string[] = [];
    let lastPayload: Record<string, unknown> = {};

    for (let idx = 0; idx < sortedSteps.length; idx += 1) {
      const step = sortedSteps[idx];
      const outputAlias = step.outputAlias || String(step.stepOrder);

      if (
        this.pipelineExecutor &&
        step.condition &&
        !this.pipelineExecutor.evaluateCondition(step.condition, execCtx)
      ) {
        await this.syncJobForOperation(op, privateSub, [
          {
            at: new Date().toISOString(),
            stage: 'pipeline_step',
            status: 'info',
            message: `Pipeline "${pipeline.name}" step ${step.stepOrder} ("${step.name}") skipped by condition`,
          },
        ]);
        continue;
      }

      if (step.endpoint && !step.endpoint.enabled) {
        throw new DuHttpError(
          createProblem(
            503,
            'ENDPOINT_DISABLED',
            `Endpoint "${step.endpoint.name}" in pipeline "${pipeline.name}" is disabled`,
          ),
        );
      }

      const rawMapped =
        this.pipelineExecutor && step.inputMapping && Object.keys(step.inputMapping).length > 0
          ? this.pipelineExecutor.resolveMapping(step.inputMapping, execCtx)
          : {};
      const definedMapped = Object.fromEntries(Object.entries(rawMapped).filter(([, val]) => val !== undefined));
      const stepInput: Record<string, unknown> = {
        ...(idx === 0 ? privateSub.input : {}),
        ...definedMapped,
      };
      if (
        step.endpoint?.discriminatorField &&
        step.endpoint.discriminatorValue &&
        stepInput[step.endpoint.discriminatorField] === undefined
      ) {
        stepInput[step.endpoint.discriminatorField] = step.endpoint.discriminatorValue;
      }

      let retries = step.onError === 'retry' ? Math.max(0, step.retryCount || 0) : 0;
      let stepErr: unknown = null;
      let stepCompleted = false;

      while (retries >= 0) {
        if (signal?.aborted) {
          throw new DuHttpError(createProblem(499, 'CANCELLED', 'Operation execution aborted'));
        }
        try {
          const isCanonical =
            !step.endpoint || !this.pipelineExecutor || this.pipelineExecutor.isCanonicalEndpoint(step.endpoint);
          if (isCanonical) {
            const stepBusinessId = step.endpoint?.businessId || op.businessId;
            const stepAction = step.endpoint?.actionName || op.action;
            const isLastStep = idx === sortedSteps.length - 1;
            const outcome = await this.builtinEngine.execute({
              operationId: op.operationId,
              tenantId: op.tenantId,
              businessId: stepBusinessId,
              action: stepAction,
              input: stepInput,
              artifacts,
              planItems,
              config,
              resumedInput: isLastStep ? resumedInput : undefined,
              checkpointData: isLastStep ? checkpointData : undefined,
              principal: privateSub._principal,
              userId: op.createdById ?? undefined,
              signal,
              onProgress: async (percent, message) => {
                await opsRepo.update({
                  filter: { operationId: op.operationId },
                  values: { progress: { percent, message } },
                });
              },
            });

            accumulatedUsage.inputTokens += outcome.usage.inputTokens;
            accumulatedUsage.outputTokens += outcome.usage.outputTokens;
            accumulatedUsage.costMicrousd += outcome.usage.costMicrousd;
            accumulatedUsage.model = outcome.usage.model || accumulatedUsage.model;
            accumulatedUsage.provider = outcome.usage.provider || accumulatedUsage.provider;
            accumulatedUsage.costStatus = outcome.usage.costStatus;
            accumulatedUsage.measurement = outcome.usage.measurement;

            if (outcome.kind === 'waiting_input') {
              return {
                kind: 'waiting_input',
                waitState: outcome.waitState,
                checkpointData: outcome.checkpointData,
                usage: accumulatedUsage,
                durationMs: Math.max(0, Date.now() - stepStartMs),
              };
            }

            lastPayload = outcome.outputPayload;
            execCtx.stepResults[outputAlias] = { response: outcome.outputPayload, ...outcome.outputPayload };
            for (const extra of outcome.extraOutputArtifacts) {
              extraOutputArtifactIds.push(extra.artifactId);
            }
            if (outcome.coverageOutcomes.length > 0 && coverageOutcomes.length === 0) {
              coverageOutcomes.push(...outcome.coverageOutcomes);
            }
            warnings.push(...outcome.warnings);
          } else if (this.pipelineExecutor) {
            const restOut = await this.pipelineExecutor.executeCustomRestStepDirect({
              step,
              mappedBody: stepInput,
              files: getRestFiles(),
              signal,
            });
            lastPayload = isRecord(restOut) ? restOut : { result: restOut };
            execCtx.stepResults[outputAlias] = { response: restOut, ...(isRecord(restOut) ? restOut : {}) };
          }

          if (sortedSteps.length > 1) {
            await this.syncJobForOperation(op, privateSub, [
              {
                at: new Date().toISOString(),
                stage: 'pipeline_step',
                status: 'success',
                message: `Pipeline "${pipeline.name}" completed step ${step.stepOrder} ("${step.name}")`,
                meta: { stepOrder: step.stepOrder, outputAlias },
              },
            ]);
          }
          stepCompleted = true;
          break;
        } catch (err: unknown) {
          stepErr = err;
          if (signal?.aborted) throw err;
          retries -= 1;
        }
      }

      if (!stepCompleted) {
        if (step.onError === 'skip') {
          const warnMsg = `Step ${step.stepOrder} ("${step.name}") skipped after error: ${
            stepErr instanceof Error ? stepErr.message : String(stepErr)
          }`;
          warnings.push(warnMsg);
          await this.syncJobForOperation(op, privateSub, [
            {
              at: new Date().toISOString(),
              stage: 'pipeline_step',
              status: 'warning',
              message: warnMsg,
            },
          ]);
          continue;
        }
        throw stepErr || new Error(`Pipeline step "${step.name}" failed`);
      }
    }

    let finalPayload: Record<string, unknown> = { ...lastPayload };
    if (this.pipelineExecutor && pipeline.outputMapping && Object.keys(pipeline.outputMapping).length > 0) {
      const mapped = this.pipelineExecutor.resolveMapping(pipeline.outputMapping, execCtx);
      const compactMapped = Object.fromEntries(Object.entries(mapped).filter(([, val]) => val !== undefined));
      finalPayload = { ...finalPayload, ...compactMapped };
    }
    if (sortedSteps.length > 1) {
      finalPayload._pipelineSteps = Object.keys(execCtx.stepResults);
    }

    return {
      kind: 'completed',
      outputPayload: finalPayload,
      extraOutputArtifactIds,
      coverageOutcomes,
      usage: accumulatedUsage,
      warnings,
      durationMs: Math.max(0, Date.now() - stepStartMs),
    };
  }

  private async executeExternalDomainStep(
    op: OperationRecord,
    privateSub: PrivateOperationSubmission,
    artifacts: ArtifactRecord[],
    config: ServiceConfig,
    stepStartMs: number,
    params: {
      resumedInput?: Record<string, unknown>;
      signal?: AbortSignal;
    },
  ): Promise<DomainExecutionOutcome> {
    const client = new ExternalDuReworkClient(config, params.signal);
    let remoteOpId = op.externalOperationId || undefined;

    if (!remoteOpId) {
      const remoteRefs = [];
      for (const art of artifacts) {
        const buf = this.artifactStorage.readArtifactBuffer(art);
        const remoteArtId = await client.uploadArtifact(art, buf);
        remoteRefs.push({ artifactId: remoteArtId, role: art.role });
      }
      const submitted = await client.submitAction({
        businessId: op.businessId,
        action: op.action,
        input: privateSub.input,
        artifacts: remoteRefs,
        documentSelection: privateSub.documentSelection,
        sourceUrl: privateSub.sourceUrl,
        clientReference: op.clientReference ?? undefined,
        correlationId: op.correlationId ?? undefined,
        idempotencyKey: `proxy-${op.operationId}`,
      });
      remoteOpId = submitted.operationId;
      await this.db.getRepository(OPERATIONS_COLLECTION).update({
        filter: { operationId: op.operationId },
        values: { externalOperationId: remoteOpId },
      });
    } else if (params.resumedInput && op.waitState) {
      await client.resumeOperation(remoteOpId, {
        waitId: op.waitState.waitId,
        expectedStateVersion: op.stateVersion,
        input: params.resumedInput,
      });
    }

    const timeoutMs = config.pollTimeout || 300_000;
    const pollIntervalMs = config.pollInterval || 3_000;

    while (Date.now() - stepStartMs < timeoutMs) {
      if (params.signal?.aborted) {
        throw new DuHttpError(createProblem(499, 'CANCELLED', 'Operation execution aborted'));
      }
      const remoteView = await client.getOperation(remoteOpId);
      if (remoteView.state === 'WAITING_INPUT') {
        return {
          kind: 'waiting_input',
          waitState: remoteView.wait || { waitId: 'external-wait' },
          checkpointData: { remoteOperationId: remoteOpId },
          usage: remoteView.usage || {
            inputTokens: 0,
            outputTokens: 0,
            costMicrousd: 0,
            costStatus: 'final',
            model: 'external-du-rework',
            provider: config.baseUrl,
            measurement: 'measured',
          },
          durationMs: Math.max(0, Date.now() - stepStartMs),
          externalOperationId: remoteOpId,
        };
      }
      if (remoteView.state === 'SUCCEEDED') {
        const { envelope, outputPayload } = await client.fetchResultAndPayload(remoteOpId);
        return {
          kind: 'completed',
          outputPayload,
          extraOutputArtifactIds: [],
          coverageOutcomes: remoteView.documentInputCoverage?.outcomes || [],
          usage: envelope.usage,
          warnings: envelope.warnings || [],
          durationMs: Math.max(0, Date.now() - stepStartMs),
          externalOperationId: remoteOpId,
        };
      }
      if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(remoteView.state)) {
        const errProb =
          remoteView.error || createProblem(500, remoteView.state, `Remote operation ended as ${remoteView.state}`);
        throw new DuHttpError(errProb);
      }
      await sleepWithSignal(pollIntervalMs, params.signal);
    }

    throw new DuHttpError(createProblem(504, 'TIMED_OUT', 'External gateway polling timed out'));
  }

  async markOperationWaitingInput(params: {
    operationId: string;
    outcome: WaitingInputDomainOutcome;
    urlPrefix?: string;
  }): Promise<void> {
    const op = await this.getOperationRecordOrThrow('*', params.operationId);
    if (TERMINAL_OPERATION_STATES.has(op.state)) return;
    const privateSub = await this.getPrivateSubmission(params.operationId);
    const urlPrefix = params.urlPrefix || privateSub._urlPrefix || '/api/du/v1';
    const nowIso = new Date().toISOString();

    await this.syncJobForOperation(
      op,
      privateSub,
      [
        {
          at: nowIso,
          stage: 'ai_or_gateway_execution',
          status: 'success',
          message: `Executed via ${params.outcome.usage.provider || 'builtin'} / ${params.outcome.usage.model}`,
          durationMs: params.outcome.durationMs,
          meta: { usage: params.outcome.usage },
        },
        {
          at: nowIso,
          stage: 'human_in_the_loop',
          status: 'warning',
          message: params.outcome.waitState.prompt || `Waiting for human approval (${params.outcome.waitState.waitId})`,
          meta: { waitId: params.outcome.waitState.waitId },
        },
      ],
      {
        status: 'waiting_input',
        waitState: params.outcome.waitState,
        usage: params.outcome.usage,
        leaseExpiresAt: null,
      },
    );

    await this.transitionOperation(params.operationId, {
      state: 'WAITING_INPUT',
      progress: { percent: 50, message: 'WAITING_INPUT' },
      waitState: params.outcome.waitState,
      usage: params.outcome.usage,
      leaseExpiresAt: null,
    });

    await this.dispatchCallbackIfConfigured(params.operationId, privateSub, urlPrefix);
    await this.getWorkflowAdapter()?.onOperationSettled({
      operationId: params.operationId,
      parentJobId: privateSub._parentJobId,
      state: 'WAITING_INPUT',
      workflowType: op.workflowType,
    });
  }

  async finalizeOperationCompleted(params: {
    operationId: string;
    outcome: CompletedDomainOutcome;
    urlPrefix?: string;
  }): Promise<void> {
    const op = await this.getOperationRecordOrThrow('*', params.operationId);
    if (TERMINAL_OPERATION_STATES.has(op.state)) return;
    const privateSub = await this.getPrivateSubmission(params.operationId);
    const urlPrefix = params.urlPrefix || privateSub._urlPrefix || '/api/du/v1';
    const config = await this.getConfig();

    const inputArtifacts = await Promise.all(
      (privateSub.artifacts || []).map((ref) => this.artifactStorage.getArtifactOrThrow(op.tenantId, ref.artifactId)),
    );
    const extraOutputArtifacts = await Promise.all(
      (params.outcome.extraOutputArtifactIds || []).map((artifactId) =>
        this.artifactStorage.getArtifactOrThrow(op.tenantId, artifactId),
      ),
    );

    const outputArtifact = await this.artifactStorage.createJsonOutputArtifact({
      tenantId: op.tenantId,
      operationId: params.operationId,
      payload: params.outcome.outputPayload,
      userId: op.createdById ?? undefined,
    });

    const planDigest = `sha256:${sha256String(JSON.stringify(op.documentInputPlan || {}))}`;
    const coverageOutcomes = params.outcome.coverageOutcomes.map((item) => ({
      ...item,
      outputRefs: item.outputRefs.length > 0 ? item.outputRefs : [outputArtifact.artifactId],
    }));
    const coverageStatus = coverageOutcomes.some((c) => c.status === 'failed') ? 'failed' : 'complete';
    const documentInputCoverage: DocumentInputCoverage = {
      kind: 'coverageReport',
      schemaVersion: 1,
      planDigest,
      status: coverageStatus,
      outcomes: coverageOutcomes,
    };

    if (coverageStatus === 'failed') {
      throw new DuHttpError(
        createProblem(422, 'INCOMPLETE_DOCUMENT_COVERAGE', 'One or more selected document pages failed processing'),
      );
    }

    const envelopeArtifacts: ArtifactEnvelopeItem[] = [
      ...inputArtifacts.map((a) => ({
        artifactId: a.artifactId,
        role: a.role,
        fileName: a.fileName,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        hashSha256: a.hashSha256 || '',
        download: `${urlPrefix}/artifacts/${a.artifactId}/download`,
      })),
      {
        artifactId: outputArtifact.artifactId,
        role: 'output',
        fileName: outputArtifact.fileName,
        mimeType: outputArtifact.mimeType,
        sizeBytes: outputArtifact.sizeBytes,
        hashSha256: outputArtifact.hashSha256 || '',
        download: `${urlPrefix}/artifacts/${outputArtifact.artifactId}/download`,
      },
      ...extraOutputArtifacts.map((extra) => ({
        artifactId: extra.artifactId,
        role: 'output' as const,
        fileName: extra.fileName,
        mimeType: extra.mimeType,
        sizeBytes: extra.sizeBytes,
        hashSha256: extra.hashSha256 || '',
        download: `${urlPrefix}/artifacts/${extra.artifactId}/download`,
      })),
    ];

    const resultEnvelope: ResultEnvelope = {
      schemaVersion: '1',
      data: {
        resultRef: `artifact://${outputArtifact.artifactId}`,
      },
      artifacts: envelopeArtifacts,
      usage: params.outcome.usage,
      warnings: params.outcome.warnings,
    };

    const completedAt = new Date();
    const nowIso = completedAt.toISOString();
    const execEvents: JobTimelineEvent[] = [];

    if (params.outcome.coverageOutcomes.length > 0) {
      execEvents.push({
        at: nowIso,
        stage: 'document_parse',
        status: 'success',
        message: `Parsed ${params.outcome.coverageOutcomes.length} document(s)`,
        meta: {
          outcomes: params.outcome.coverageOutcomes.map((c) => ({
            artifactId: c.artifactId,
            pagesProcessed: c.pagesProcessed,
            status: c.status,
          })),
        },
      });
    }

    const warnList = params.outcome.warnings || [];
    execEvents.push({
      at: nowIso,
      stage: 'ai_or_gateway_execution',
      status: warnList.length > 0 ? 'warning' : 'success',
      message: params.outcome.externalOperationId
        ? `External gateway (${config.baseUrl}) completed remote operation ${params.outcome.externalOperationId}`
        : `Built-in engine executed via ${params.outcome.usage.provider || 'builtin'} / ${
            params.outcome.usage.model
          } (${params.outcome.usage.inputTokens} in, ${params.outcome.usage.outputTokens} out tokens)`,
      durationMs: params.outcome.durationMs,
      meta: {
        engineMode: config.engineMode || 'builtin',
        provider: params.outcome.usage.provider,
        model: params.outcome.usage.model,
        inputTokens: params.outcome.usage.inputTokens,
        outputTokens: params.outcome.usage.outputTokens,
        costMicrousd: params.outcome.usage.costMicrousd,
        ...(warnList.length > 0 ? { warnings: warnList } : {}),
      },
    });

    execEvents.push({
      at: nowIso,
      stage: 'output_and_webhook',
      status: 'success',
      message: `Completed with ${1 + extraOutputArtifacts.length} output artifact(s)`,
      durationMs: params.outcome.durationMs,
      meta: {
        outputArtifactIds: [outputArtifact.artifactId, ...extraOutputArtifacts.map((e) => e.artifactId)],
      },
    });

    await this.syncJobForOperation(op, privateSub, execEvents, {
      status: 'completed',
      stepResults: { [op.action]: params.outcome.outputPayload },
      finalResult: params.outcome.outputPayload,
      usage: params.outcome.usage,
      warnings: params.outcome.warnings,
      waitState: null,
      completedAt,
      leaseExpiresAt: null,
    });

    await this.transitionOperation(params.operationId, {
      state: 'SUCCEEDED',
      progress: { percent: 100, message: 'SUCCEEDED' },
      documentInputCoverage,
      resultEnvelope,
      outputPayload: params.outcome.outputPayload,
      usage: params.outcome.usage,
      warnings: params.outcome.warnings,
      waitState: null,
      completedAt,
      leaseExpiresAt: null,
    });

    await this.dispatchCallbackIfConfigured(params.operationId, privateSub, urlPrefix);
    await this.getWorkflowAdapter()?.onOperationSettled({
      operationId: params.operationId,
      parentJobId: privateSub._parentJobId,
      state: 'SUCCEEDED',
      workflowType: op.workflowType,
    });
    await settleUserWorkflowNodesForOperation(this.app, undefined, params.operationId).catch(() => undefined);
  }

  async finalizeOperationFailed(params: {
    operationId: string;
    error: unknown;
    durationMs?: number;
    urlPrefix?: string;
  }): Promise<void> {
    const op = await this.getOperationRecordOrThrow('*', params.operationId);
    if (TERMINAL_OPERATION_STATES.has(op.state)) return;
    const privateSub = await this.getPrivateSubmission(params.operationId);
    const urlPrefix = params.urlPrefix || privateSub._urlPrefix || '/api/du/v1';
    const endedAt = new Date();

    const problem =
      params.error instanceof DuHttpError
        ? params.error.problem
        : createProblem(
            500,
            'INTERNAL_ERROR',
            params.error instanceof Error ? params.error.message : String(params.error),
            {
              correlationId: op.correlationId ?? undefined,
            },
          );

    const isCancelled = op.state === 'CANCEL_REQUESTED' || problem.code === 'CANCELLED';
    const isTimedOut = problem.code === 'TIMED_OUT';
    const targetState: DuOperationState = isCancelled ? 'CANCELLED' : isTimedOut ? 'TIMED_OUT' : 'FAILED';
    const jobStatus = isCancelled ? 'cancelled' : isTimedOut ? 'timeout' : 'failed';

    await this.syncJobForOperation(
      op,
      privateSub,
      [
        {
          at: endedAt.toISOString(),
          stage: isCancelled ? 'output_and_webhook' : 'ai_or_gateway_execution',
          status: isCancelled ? 'warning' : 'error',
          message: isCancelled ? 'Operation cancelled' : `[${problem.status} ${problem.code}] ${problem.title}`,
          durationMs: params.durationMs,
          meta: isCancelled ? undefined : { status: problem.status, code: problem.code, detail: problem.detail },
        },
      ],
      {
        status: jobStatus,
        ...(isCancelled ? {} : { error: `[${problem.status} ${problem.code}] ${problem.title}` }),
        completedAt: endedAt,
        leaseExpiresAt: null,
      },
    );

    await this.transitionOperation(params.operationId, {
      state: targetState,
      progress: { percent: 100, message: isCancelled ? 'CANCELLED' : problem.title },
      ...(isCancelled ? {} : { errorProblem: problem }),
      completedAt: endedAt,
      leaseExpiresAt: null,
    });

    await this.dispatchCallbackIfConfigured(params.operationId, privateSub, urlPrefix);
    await this.getWorkflowAdapter()?.onOperationSettled({
      operationId: params.operationId,
      parentJobId: privateSub._parentJobId,
      state: targetState,
      workflowType: op.workflowType,
    });
    await settleUserWorkflowNodesForOperation(this.app, undefined, params.operationId).catch(() => undefined);
  }

  private async transitionOperation(operationId: string, patch: Partial<OperationRecord>): Promise<void> {
    const repo = this.db.getRepository(OPERATIONS_COLLECTION);
    const currentRow = await repo.findOne({ filter: { operationId } });
    if (!currentRow) return;
    const current = toPlain<OperationRecord>(currentRow);
    const nextVersion = (current.stateVersion || 1) + 1;

    await repo.update({
      filter: { operationId },
      values: {
        ...patch,
        stateVersion: nextVersion,
      },
    });

    this.stateEvents.emit(`op:${operationId}`, patch.state || current.state);
  }

  private async dispatchCallbackIfConfigured(
    operationId: string,
    privateSub: PrivateOperationSubmission,
    urlPrefix: string,
  ): Promise<void> {
    const callbackUrl = privateSub.callback?.url;
    if (!callbackUrl) return;
    const row = await this.db.getRepository(OPERATIONS_COLLECTION).findOne({ filter: { operationId } });
    if (!row) return;
    const op = toPlain<OperationRecord>(row);

    try {
      const safeUrl = assertSafeOutboundCallbackUrl(callbackUrl);
      const config = await this.getConfig();
      const deliveryId = crypto.randomUUID();
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const mode = privateSub.callback?.mode || 'notification_only';

      const payload: Record<string, unknown> = {
        deliveryId,
        operationId: op.operationId,
        state: op.state,
        stateVersion: op.stateVersion,
        businessId: op.businessId,
        action: op.action,
        correlationId: op.correlationId,
        clientReference: op.clientReference,
        ...(op.state === 'WAITING_INPUT' && op.waitState ? { wait: op.waitState } : {}),
        links: {
          self: `${urlPrefix}/operations/${op.operationId}`,
          result: `${urlPrefix}/operations/${op.operationId}/result`,
        },
      };

      if (mode === 'notification_with_result' && op.state === 'SUCCEEDED' && op.outputPayload) {
        const serializedResult = JSON.stringify(op.outputPayload);
        if (Buffer.byteLength(serializedResult, 'utf8') <= MAX_INLINE_WEBHOOK_RESULT_BYTES) {
          payload.result = op.outputPayload;
          payload.usage = op.usage;
        } else {
          payload.resultTruncatedToLink = true;
        }
      }

      const rawBody = JSON.stringify(payload);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-du-delivery-id': deliveryId,
        'x-du-timestamp': timestamp,
      };
      if (config.webhookSecret) {
        const hmac = crypto.createHmac('sha256', config.webhookSecret).update(`${timestamp}.${rawBody}`).digest('hex');
        headers['x-du-signature'] = `sha256=${hmac}`;
      }

      await axios.post(safeUrl, rawBody, {
        headers,
        timeout: 10_000,
        maxRedirects: 0,
        proxy: false,
        httpAgent: new HttpAgent({ lookup: callbackLookup }),
        httpsAgent: new HttpsAgent({ lookup: callbackLookup }),
      });
      await this.syncJobForOperation(op, privateSub, [
        {
          at: new Date().toISOString(),
          stage: 'output_and_webhook',
          status: 'success',
          message: `Outbound webhook delivered to ${safeUrl}`,
          meta: { deliveryId, mode },
        },
      ]);
    } catch (err) {
      this.app.logger?.warn?.(`Outbound webhook delivery failed for operation ${operationId}`, err);
      await this.syncJobForOperation(op, privateSub, [
        {
          at: new Date().toISOString(),
          stage: 'output_and_webhook',
          status: 'warning',
          message: `Outbound webhook delivery failed: ${err instanceof Error ? err.message : String(err)}`,
        },
      ]);
    }
  }

  /* ─── Query, Cross-Node Wait, Resume, Cancel, Result & Usage APIs ─── */

  async getOperationRecordOrThrow(tenantId: string, operationId: string): Promise<OperationRecord> {
    const filter = tenantId === '*' ? { operationId } : { tenantId, operationId };
    const row = await this.db.getRepository(OPERATIONS_COLLECTION).findOne({ filter });
    if (!row) {
      throw new DuHttpError(createProblem(404, 'NOT_FOUND', `Operation ${operationId} not found`));
    }
    return toPlain<OperationRecord>(row);
  }

  toOperationView(op: OperationRecord, urlPrefix = '/api/du/v1'): OperationView {
    return {
      id: op.operationId,
      name: `operations/${op.operationId}`,
      businessId: op.businessId,
      businessVersion: op.businessVersion,
      action: op.action,
      state: op.state,
      stateVersion: op.stateVersion,
      ...(op.correlationId ? { correlationId: op.correlationId } : {}),
      ...(op.clientReference ? { clientReference: op.clientReference } : {}),
      ...(typeof op.pipelineId === 'number' ? { pipelineId: op.pipelineId } : {}),
      ...(op.workflowType ? { workflowType: op.workflowType } : {}),
      ...(op.workflowKey ? { workflowKey: op.workflowKey } : {}),
      ...(op.workflowRevisionId ? { workflowRevisionId: op.workflowRevisionId } : {}),
      ...(op.executionId ? { executionId: op.executionId } : {}),
      createdAt: op.createdAt ? new Date(op.createdAt).toISOString() : new Date().toISOString(),
      updatedAt: op.updatedAt ? new Date(op.updatedAt).toISOString() : new Date().toISOString(),
      ...(op.deadlineAt ? { deadlineAt: new Date(op.deadlineAt).toISOString() } : {}),
      progress: op.progress || { percent: 0, message: op.state },
      ...(op.state === 'WAITING_INPUT' && op.waitState ? { wait: op.waitState } : {}),
      ...(op.documentInputCoverage ? { documentInputCoverage: op.documentInputCoverage } : {}),
      ...(op.usage ? { usage: op.usage } : {}),
      ...(op.warnings && op.warnings.length > 0 ? { warnings: op.warnings } : {}),
      ...(op.errorProblem ? { error: op.errorProblem } : {}),
      links: {
        self: `${urlPrefix}/operations/${op.operationId}`,
        result: `${urlPrefix}/operations/${op.operationId}/result`,
      },
    };
  }

  async waitForOperation(
    tenantId: string,
    operationId: string,
    waitSeconds = 0,
    urlPrefix = '/api/du/v1',
  ): Promise<OperationView> {
    const boundedSeconds = Math.max(0, Math.min(30, Number(waitSeconds) || 0));
    const initial = await this.getOperationRecordOrThrow(tenantId, operationId);
    if (boundedSeconds === 0 || TERMINAL_OPERATION_STATES.has(initial.state) || initial.state === 'WAITING_INPUT') {
      return this.toOperationView(initial, urlPrefix);
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const channel = `op:${operationId}`;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        clearInterval(pollTimer);
        this.stateEvents.removeListener(channel, onState);
        resolve();
      };

      const onState = (nextState: DuOperationState) => {
        if (TERMINAL_OPERATION_STATES.has(nextState) || nextState === 'WAITING_INPUT') {
          finish();
        }
      };

      const timeoutTimer = setTimeout(finish, boundedSeconds * 1000);
      const pollTimer = setInterval(async () => {
        try {
          const polled = await this.getOperationRecordOrThrow(tenantId, operationId);
          if (TERMINAL_OPERATION_STATES.has(polled.state) || polled.state === 'WAITING_INPUT') {
            finish();
          }
        } catch {
          finish();
        }
      }, CROSS_NODE_POLL_MS);
      pollTimer.unref?.();

      this.stateEvents.on(channel, onState);
    });

    const latest = await this.getOperationRecordOrThrow(tenantId, operationId);
    return this.toOperationView(latest, urlPrefix);
  }

  async listOperations(params: {
    tenantId: string;
    state?: string;
    businessId?: string;
    action?: string;
    from?: string;
    to?: string;
    limit?: number;
    cursor?: string;
    urlPrefix?: string;
    accessFilter?: Record<string, unknown>;
  }): Promise<{ items: OperationView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (params.tenantId !== '*') filter.tenantId = params.tenantId;
    if (params.state) filter.state = params.state;
    if (params.businessId) filter.businessId = params.businessId;
    if (params.action) filter.action = params.action;
    if (params.from || params.to) {
      const createdFilter: Record<string, unknown> = {};
      if (params.from) createdFilter.$gte = new Date(params.from);
      if (params.to) createdFilter.$lt = new Date(params.to);
      filter.createdAt = createdFilter;
    }
    if (params.cursor && Number.isFinite(Number(params.cursor))) {
      filter.id = { $lt: Number(params.cursor) };
    }

    const limit = Math.max(1, Math.min(100, Number(params.limit) || 20));
    const rows = await this.db.getRepository(OPERATIONS_COLLECTION).find({
      filter: params.accessFilter ? { $and: [filter, params.accessFilter] } : filter,
      sort: ['-id'],
      limit: limit + 1,
    });

    const plains = rows.map((r: unknown) => toPlain<OperationRecord>(r));
    const hasMore = plains.length > limit;
    const slice = hasMore ? plains.slice(0, limit) : plains;
    const lastId = slice.length > 0 ? slice[slice.length - 1].id : undefined;

    return {
      items: slice.map((op: OperationRecord) => this.toOperationView(op, params.urlPrefix || '/api/du/v1')),
      nextCursor: hasMore && lastId != null ? String(lastId) : null,
    };
  }

  async cancelOperation(
    tenantId: string,
    operationId: string,
  ): Promise<{
    httpStatus: 200 | 202;
    operationId: string;
    state: DuOperationState;
    stateVersion: number;
    replayed: boolean;
  }> {
    const op = await this.getOperationRecordOrThrow(tenantId, operationId);
    if (op.state === 'CANCELLED' || op.state === 'CANCEL_REQUESTED') {
      return {
        httpStatus: 200,
        operationId,
        state: op.state,
        stateVersion: op.stateVersion,
        replayed: true,
      };
    }
    if (TERMINAL_OPERATION_STATES.has(op.state)) {
      throw new DuHttpError(
        createProblem(409, 'STATE_CONFLICT', `Cannot cancel terminal operation in state ${op.state}`),
      );
    }

    if (op.externalOperationId) {
      const config = await this.getConfig();
      const ext = new ExternalDuReworkClient(config);
      ext.cancelOperation(op.externalOperationId).catch(() => undefined);
    }

    const privateSub = await this.getPrivateSubmission(operationId);
    const cancelNow = new Date();
    await this.syncJobForOperation(
      op,
      privateSub,
      [
        {
          at: cancelNow.toISOString(),
          stage: 'output_and_webhook',
          status: 'warning',
          message: 'Operation cancelled via NocoBase Workflow Queue',
        },
      ],
      { status: 'cancelled', completedAt: cancelNow, leaseExpiresAt: null },
    );

    await this.transitionOperation(operationId, {
      state: 'CANCELLED',
      progress: { percent: 100, message: 'CANCELLED' },
      completedAt: cancelNow,
      leaseExpiresAt: null,
    });

    const adapter = this.getWorkflowAdapter();
    if (adapter) {
      await adapter.cancelOperationExecution(operationId, op.executionId).catch(() => undefined);
      await adapter.onOperationSettled({
        operationId,
        parentJobId: privateSub._parentJobId,
        state: 'CANCELLED',
        workflowType: op.workflowType,
      });
    }
    await settleUserWorkflowNodesForOperation(this.app, undefined, operationId).catch(() => undefined);

    const updated = await this.getOperationRecordOrThrow(tenantId, operationId);
    return {
      httpStatus: 202,
      operationId,
      state: updated.state,
      stateVersion: updated.stateVersion,
      replayed: false,
    };
  }

  async resumeOperation(params: {
    tenantId: string;
    operationId: string;
    waitId?: string;
    expectedStateVersion?: number;
    input: Record<string, unknown>;
    resumedBy?: string;
    principal?: DuPrincipal;
    urlPrefix?: string;
  }): Promise<{
    httpStatus: 202;
    operationId: string;
    state: DuOperationState;
    stateVersion: number;
    replayed: false;
  }> {
    const op = await this.getOperationRecordOrThrow(params.tenantId, params.operationId);
    if (op.state !== 'WAITING_INPUT' || !op.waitState) {
      throw new DuHttpError(
        createProblem(
          409,
          'STATE_CONFLICT',
          `Operation ${params.operationId} is in state ${op.state}, expected WAITING_INPUT`,
        ),
      );
    }
    if (params.waitId && params.waitId !== op.waitState.waitId) {
      throw new DuHttpError(
        createProblem(
          409,
          'STATE_CONFLICT',
          `waitId mismatch (expected "${op.waitState.waitId}", got "${params.waitId}")`,
        ),
      );
    }
    if (params.expectedStateVersion !== undefined && Number(params.expectedStateVersion) !== Number(op.stateVersion)) {
      throw new DuHttpError(
        createProblem(
          409,
          'STATE_CONFLICT',
          `expectedStateVersion mismatch (expected ${op.stateVersion}, got ${params.expectedStateVersion})`,
        ),
      );
    }

    const adapter = this.requireWorkflowAdapter(op.correlationId ?? undefined);
    if (params.principal) {
      await this.access.assertOperation(params.principal, params.operationId, 'resume');
    }
    const enrichedInput = {
      ...(params.principal ? this.access.applyDefaults(params.principal, params.input) : params.input),
      ...(params.resumedBy && !params.input.approver ? { approver: params.resumedBy } : {}),
    };

    const privateSub = await this.getPrivateSubmission(params.operationId);
    const resumedAtIso = new Date().toISOString();
    await this.db.sequelize.transaction(async (transaction) => {
      const [updated] = await this.db.getModel(OPERATIONS_COLLECTION).update(
        {
          state: 'QUEUED',
          stateVersion: op.stateVersion + 1,
          progress: { percent: 60, message: 'RESUMED' },
          waitState: {
            ...op.waitState,
            resumedAt: resumedAtIso,
            resumedBy: params.resumedBy,
            resumedInput: enrichedInput,
          },
        },
        {
          where: { operationId: params.operationId, state: 'WAITING_INPUT', stateVersion: op.stateVersion },
          transaction,
        },
      );
      if (updated !== 1) {
        throw new DuHttpError(
          createProblem(
            409,
            'STATE_CONFLICT',
            this.app.i18n.t('The operation changed while submitting the decision. Reload and try again.', {
              ns: 'plugin-document-understanding',
            }),
          ),
        );
      }
      if (params.principal) {
        this.access.applyDefaults(params.principal, privateSub.input);
        if (privateSub._parentJobId) {
          await this.access.assertJob(params.principal, privateSub._parentJobId, 'resume');
          const parent = await this.db
            .getRepository('doc_understanding_jobs')
            .findOne({ filterByTk: privateSub._parentJobId, transaction });
          const checkpoint = await this.db.getRepository(CHECKPOINTS_COLLECTION).findOne({
            transaction,
            filter: { scopeType: 'pipeline_input', scopeId: parent.get('correlationId'), stepKey: 'input' },
          });
          const payload = checkpoint?.get('payload');
          if (!isRecord(payload)) this.access.fail(403, 'The job has no DU authorization snapshot.');
          this.access.applyDefaults(params.principal, isRecord(payload.input) ? payload.input : {});
          await this.db.getRepository(CHECKPOINTS_COLLECTION).update({
            transaction,
            filterByTk: checkpoint.get('id'),
            values: { payload: { ...payload, userId: params.principal.userId, principal: params.principal } },
          });
        }
        privateSub._principal = params.principal;
        await this.db.getRepository(CHECKPOINTS_COLLECTION).update({
          transaction,
          filter: { scopeType: 'operation', scopeId: params.operationId, stepKey: 'input' },
          values: { payload: privateSub },
        });
      }
    });
    this.stateEvents.emit(`op:${params.operationId}`, 'QUEUED');
    await this.syncJobForOperation(
      op,
      privateSub,
      [
        {
          at: resumedAtIso,
          stage: 'human_in_the_loop',
          status: 'info',
          message: `Resumed by ${params.resumedBy || 'reviewer'}`,
          meta: {
            input: enrichedInput,
            actor: params.principal
              ? {
                  userId: params.principal.userId,
                  roleName: params.principal.roleName,
                  authType: params.principal.kind,
                }
              : undefined,
          },
        },
      ],
      { status: 'running', leaseExpiresAt: new Date(Date.now() + DEFAULT_OPERATION_LEASE_MS) },
    );

    const refreshed = await this.getOperationRecordOrThrow(params.tenantId, params.operationId);

    await adapter.resumeOperationHitl({
      operationId: params.operationId,
      executionId: op.executionId,
      resumedInput: enrichedInput,
      resumedBy: params.resumedBy,
      urlPrefix: params.urlPrefix || privateSub._urlPrefix || '/api/du/v1',
    });

    return {
      httpStatus: 202,
      operationId: params.operationId,
      state: refreshed.state,
      stateVersion: refreshed.stateVersion,
      replayed: false,
    };
  }

  async getOperationResult(tenantId: string, operationId: string): Promise<ResultEnvelope> {
    const op = await this.getOperationRecordOrThrow(tenantId, operationId);
    if (op.state === 'TIMED_OUT') {
      throw new DuHttpError(createProblem(410, 'GONE', `Operation ${operationId} timed out`));
    }
    if (op.state !== 'SUCCEEDED' || !op.resultEnvelope) {
      throw new DuHttpError(
        createProblem(409, 'STATE_CONFLICT', `Operation ${operationId} result is not ready (state=${op.state})`),
      );
    }
    return op.resultEnvelope;
  }

  async listUsageEvents(params: {
    tenantId: string;
    accessFilter?: Record<string, unknown>;
    operationId?: string;
    provider?: string;
    model?: string;
    action?: string;
    limit?: number;
  }): Promise<{ items: Record<string, unknown>[] }> {
    const filter: Record<string, unknown> = { tenantId: params.tenantId, usage: { $ne: null } };
    if (params.operationId) filter.operationId = params.operationId;
    if (params.action) filter.action = params.action;
    if (params.provider) filter['usage.provider'] = params.provider;
    if (params.model) filter['usage.model'] = params.model;
    const limit = Number.isFinite(params.limit) ? Math.max(1, Math.min(200, Math.floor(params.limit))) : 50;
    const rows = await this.db.getRepository(OPERATIONS_COLLECTION).find({
      filter: { $and: [filter, params.accessFilter || {}] },
      sort: ['-id'],
      limit,
      fields: ['operationId', 'businessId', 'action', 'createdAt', 'usage'],
    });
    return { items: rows.map((row) => row.toJSON()) };
  }

  async getUsageSummary(params: {
    tenantId: string;
    from: string;
    to: string;
    accessFilter?: Record<string, unknown>;
  }): Promise<UsageSummaryView> {
    const fromDate = new Date(params.from);
    const toDate = new Date(params.to);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
      throw new DuHttpError(
        createProblem(422, 'INVALID_SCHEMA', 'Query parameters "from" and "to" must be valid ISO dates with from < to'),
      );
    }

    const filter: Record<string, unknown> = {
      createdAt: { $gte: fromDate, $lt: toDate },
    };
    if (params.tenantId !== '*') filter.tenantId = params.tenantId;

    const rows = await this.db
      .getRepository(OPERATIONS_COLLECTION)
      .find({ filter: params.accessFilter ? { $and: [filter, params.accessFilter] } : filter });
    const plains = rows.map((r: unknown) => toPlain<OperationRecord>(r));

    let totalInput = 0;
    let totalOutput = 0;
    let totalCost = 0;
    const grouped = new Map<
      string,
      {
        businessId: string;
        action: string;
        operations: number;
        inputTokens: number;
        outputTokens: number;
        costMicrousd: number;
      }
    >();

    for (const op of plains) {
      const u = op.usage;
      const inTok = u?.inputTokens || 0;
      const outTok = u?.outputTokens || 0;
      const cost = u?.costMicrousd || 0;
      totalInput += inTok;
      totalOutput += outTok;
      totalCost += cost;

      const key = `${op.businessId}:${op.action}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.operations += 1;
        existing.inputTokens += inTok;
        existing.outputTokens += outTok;
        existing.costMicrousd += cost;
      } else {
        grouped.set(key, {
          businessId: op.businessId,
          action: op.action,
          operations: 1,
          inputTokens: inTok,
          outputTokens: outTok,
          costMicrousd: cost,
        });
      }
    }

    return {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      totalOperations: plains.length,
      inputTokens: totalInput,
      outputTokens: totalOutput,
      costMicrousd: totalCost,
      byBusiness: Array.from(grouped.values()).sort((a, b) => b.operations - a.operations),
    };
  }
}
