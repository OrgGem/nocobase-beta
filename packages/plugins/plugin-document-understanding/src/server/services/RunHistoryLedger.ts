// SPDX-License-Identifier: Apache-2.0

import type { Database, Transaction } from '@nocobase/database';
import {
  DU_BUSINESS_CATALOG,
  resolveDuWorkflowType,
  type DuOperationState,
  type DuWorkflowType,
  type ProblemDetails,
} from '../contracts/du-contracts';
import type { EngineMode, JobRunSource, JobState, JobStatus, JobTimelineEvent, PipelineDef } from '../types';
import type { ArtifactRecord } from './ArtifactStorageService';
import type { OperationRecord } from './OperationOrchestrator';
import type { DuPrincipal } from './DuAccessService';

const JOBS_COLLECTION = 'doc_understanding_jobs';
const PIPELINES_COLLECTION = 'doc_understanding_pipelines';
const OPERATIONS_COLLECTION = 'doc_understanding_operations';
const DEFAULT_JOB_LEASE_MS = 10 * 60 * 1000;

interface LoggerLike {
  warn?: (...args: unknown[]) => void;
}

function toPlain<T>(row: unknown): T {
  if (row && typeof row === 'object' && typeof (row as { toJSON?: () => T }).toJSON === 'function') {
    return (row as { toJSON: () => T }).toJSON();
  }
  return row as T;
}

function resolveEffectiveVariant(action?: string | null, variant?: string | null): string | null {
  if (variant && variant.trim()) return variant.trim();
  switch (action) {
    case 'ingest':
      return 'parse';
    case 'extract':
      return 'invoice';
    case 'analyze':
      return 'classify';
    case 'transform':
      return 'convert';
    case 'generate':
      return 'summary';
    case 'compare':
      return 'diff';
    default:
      return null;
  }
}

function mapOperationStateToJobStatus(state: DuOperationState, executionId?: string | null): JobStatus {
  switch (state) {
    case 'QUEUED':
      return executionId ? 'running' : 'queued';
    case 'PENDING_INGESTION':
    case 'ACCEPTED':
      return 'pending';
    case 'RUNNING':
    case 'WAITING_CHILDREN':
    case 'RETRY_PENDING':
    case 'CANCEL_REQUESTED':
      return 'running';
    case 'WAITING_INPUT':
      return 'waiting_input';
    case 'SUCCEEDED':
      return 'completed';
    case 'CANCELLED':
      return 'cancelled';
    case 'TIMED_OUT':
      return 'timeout';
    case 'FAILED':
    default:
      return 'failed';
  }
}

export class RunHistoryLedger {
  private readonly db: Database;
  private readonly nodeId: string;
  private readonly logger?: LoggerLike;

  constructor(db: Database, nodeId: string, logger?: LoggerLike) {
    this.db = db;
    this.nodeId = nodeId;
    this.logger = logger;
  }

  async resolveConfiguredPipeline(
    businessId?: string | null,
    action?: string | null,
    variant?: string | null,
  ): Promise<PipelineDef | null> {
    if (!businessId || !action) return null;
    try {
      const effectiveVariant = resolveEffectiveVariant(action, variant);
      const profile =
        DU_BUSINESS_CATALOG.find(
          (p) =>
            p.businessId === businessId &&
            p.action === action &&
            (!p.discriminatorValue || p.discriminatorValue === effectiveVariant),
        ) || DU_BUSINESS_CATALOG.find((p) => p.businessId === businessId && p.action === action);

      const repo = this.db.getRepository(PIPELINES_COLLECTION);
      if (profile) {
        const byName = await repo.findOne({
          filter: { name: profile.pipelineName },
          appends: ['steps', 'steps.endpoint'],
        });
        if (byName) {
          const plain = toPlain<PipelineDef>(byName);
          plain.steps = [...(plain.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);
          return plain;
        }
      }

      const allRows = await repo.find({ appends: ['steps', 'steps.endpoint'] });
      for (const row of allRows) {
        const plain = toPlain<PipelineDef>(row);
        const sortedSteps = [...(plain.steps || [])].sort((a, b) => a.stepOrder - b.stepOrder);
        const firstEp = sortedSteps[0]?.endpoint;
        if (
          firstEp &&
          firstEp.businessId === businessId &&
          firstEp.actionName === action &&
          (!firstEp.discriminatorValue || !effectiveVariant || firstEp.discriminatorValue === effectiveVariant)
        ) {
          plain.steps = sortedSteps;
          return plain;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async resolveCatalogPipelineId(
    businessId?: string | null,
    action?: string | null,
    variant?: string | null,
  ): Promise<number | null> {
    const pipeline = await this.resolveConfiguredPipeline(businessId, action, variant);
    return typeof pipeline?.id === 'number' ? pipeline.id : null;
  }

  async appendTimelineByJobId(
    jobId: number,
    events: JobTimelineEvent[],
    patch: Partial<Record<string, unknown>> = {},
    transaction?: Transaction,
  ): Promise<void> {
    try {
      const repo = this.db.getRepository(JOBS_COLLECTION);
      const row = await repo.findOne({ filterByTk: jobId, transaction });
      if (!row) return;
      const current = toPlain<JobState>(row);
      const existingTimeline = Array.isArray(current.timeline) ? current.timeline : [];
      const existingWarnings = Array.isArray(current.warnings) ? current.warnings : [];
      const incomingWarnings = Array.isArray(patch.warnings) ? (patch.warnings as string[]) : [];
      const mergedWarnings = Array.from(new Set([...existingWarnings, ...incomingWarnings]));

      await repo.update({
        filterByTk: jobId,
        transaction,
        values: {
          ...patch,
          ...(mergedWarnings.length > 0 ? { warnings: mergedWarnings } : {}),
          timeline: [...existingTimeline, ...events],
        },
      });
    } catch (err) {
      if (transaction) throw err;
      this.logger?.warn?.(`RunHistoryLedger: failed to append timeline for job #${jobId}`, err);
    }
  }

  async appendTimelineByOperationId(
    operationId: string,
    events: JobTimelineEvent[],
    patch: Partial<Record<string, unknown>> = {},
  ): Promise<void> {
    try {
      const repo = this.db.getRepository(JOBS_COLLECTION);
      const row = await repo.findOne({ filter: { operationId }, sort: ['-id'] });
      if (!row) return;
      const current = toPlain<JobState>(row);
      await this.appendTimelineByJobId(current.id, events, patch);
    } catch (err) {
      this.logger?.warn?.(`RunHistoryLedger: failed to append timeline for operation ${operationId}`, err);
    }
  }

  async recordOperationStart(params: {
    transaction?: Transaction;
    operationId: string;
    principal: DuPrincipal;
    source: JobRunSource;
    ingressPath?: string;
    parentJobId?: number;
    stepLabel?: string;
    pipelineId?: number | null;
    flowRevisionId?: number | null;
    businessId: string;
    action: string;
    variant?: string | null;
    engineMode?: EngineMode;
    correlationId: string;
    workflowType?: DuWorkflowType | null;
    workflowKey?: string;
    workflowRevisionId?: string;
    queuedForSlot?: boolean;
    activeCount?: number;
    maxConcurrency?: number;
    input: Record<string, unknown>;
    artifacts: ArtifactRecord[];
  }): Promise<number | null> {
    const nowIso = new Date().toISOString();
    try {
      if (params.parentJobId) {
        await this.appendTimelineByJobId(
          params.parentJobId,
          [
            {
              at: nowIso,
              stage: 'pipeline_step',
              status: 'info',
              message: `${params.stepLabel || `${params.businessId}/${params.action}`} -> Operation ${
                params.operationId
              }`,
              meta: {
                operationId: params.operationId,
                businessId: params.businessId,
                action: params.action,
                variant: params.variant ?? undefined,
                artifactCount: params.artifacts.length,
                workflowKey: params.workflowKey,
                workflowRevisionId: params.workflowRevisionId,
              },
            },
          ],
          {},
          params.transaction,
        );
        return params.parentJobId;
      }

      const pipelineId =
        params.pipelineId !== undefined
          ? params.pipelineId
          : await this.resolveCatalogPipelineId(params.businessId, params.action, params.variant);
      const effectiveWorkflowType = params.workflowType ?? resolveDuWorkflowType(params.businessId, params.action);
      const timeline: JobTimelineEvent[] = [
        {
          at: nowIso,
          stage: 'ingress',
          status: 'info',
          message: `Received ${params.source} request for ${params.businessId}/${params.action}${
            params.variant ? ` (${params.variant})` : ''
          }`,
          meta: {
            source: params.source,
            path: params.ingressPath,
            pipelineId: pipelineId ?? undefined,
            tenantId: params.principal.tenantId,
            roleName: params.principal.roleName,
            authType: params.principal.kind,
            credentialFingerprint: params.principal.credentialFingerprint,
            userId: params.principal.userId,
            correlationId: params.correlationId,
            engineMode: params.engineMode || 'builtin',
          },
        },
      ];

      if (params.workflowKey && params.workflowRevisionId) {
        timeline.push({
          at: nowIso,
          stage: 'workflow_queue',
          status: params.queuedForSlot ? 'warning' : 'info',
          message: params.queuedForSlot
            ? `Queued waiting for "${effectiveWorkflowType}" concurrency slot (${params.activeCount ?? 0}/${
                params.maxConcurrency ?? 1
              } active) -> ${params.workflowKey}`
            : `Enqueued on NocoBase Workflow Queue (${params.workflowKey} #${params.workflowRevisionId})`,
          meta: {
            workflowType: effectiveWorkflowType,
            workflowKey: params.workflowKey,
            workflowRevisionId: params.workflowRevisionId,
            queuedForSlot: Boolean(params.queuedForSlot),
          },
        });
      }

      if (params.artifacts.length > 0) {
        timeline.push({
          at: nowIso,
          stage: 'input_artifacts',
          status: 'info',
          message: `Attached ${params.artifacts.length} input artifact(s)`,
          meta: {
            files: params.artifacts.map((a) => ({
              artifactId: a.artifactId,
              fileName: a.fileName,
              mimeType: a.mimeType,
              sizeBytes: a.sizeBytes,
            })),
          },
        });
      }

      const created = await this.db.getRepository(JOBS_COLLECTION).create({
        transaction: params.transaction,
        values: {
          pipelineId,
          source: params.source,
          flowRevisionId: params.flowRevisionId,
          tenantId: params.principal.tenantId,
          roleName: params.principal.roleName,
          authType: params.principal.kind,
          credentialFingerprint: params.principal.credentialFingerprint ?? null,
          correlationId: params.correlationId,
          businessId: params.businessId,
          action: params.action,
          variant: params.variant ?? null,
          engineMode: params.engineMode || 'builtin',
          status: params.queuedForSlot ? 'queued' : 'pending',
          input: params.input,
          currentStep: 1,
          stepResults: {},
          externalTaskIds: {},
          operationId: params.operationId,
          workflowType: effectiveWorkflowType,
          workflowKey: params.workflowKey ?? null,
          workflowRevisionId: params.workflowRevisionId ?? null,
          timeline,
          startedAt: new Date(),
          createdById: params.principal.userId ?? null,
          ownedBy: this.nodeId,
          leaseExpiresAt: params.queuedForSlot ? null : new Date(Date.now() + DEFAULT_JOB_LEASE_MS),
        },
      });
      const plain = toPlain<{ id: number }>(created);
      return plain.id;
    } catch (err) {
      if (params.transaction) throw err;
      this.logger?.warn?.(`RunHistoryLedger: failed to record start for operation ${params.operationId}`, err);
      return null;
    }
  }

  async recordGatewayRejection(params: {
    principal: DuPrincipal;
    source: JobRunSource;
    method: string;
    path: string;
    correlationId: string;
    engineMode?: EngineMode;
    businessId?: string;
    action?: string;
    requestSummary?: Record<string, unknown>;
    problem: ProblemDetails;
  }): Promise<void> {
    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const pipelineId = await this.resolveCatalogPipelineId(params.businessId, params.action, null);
      const timeline: JobTimelineEvent[] = [
        {
          at: nowIso,
          stage: 'ingress',
          status: 'info',
          message: `Authenticated ${params.method} ${params.path}`,
          meta: {
            source: params.source,
            tenantId: params.principal.tenantId,
            roleName: params.principal.roleName,
            authType: params.principal.kind,
            credentialFingerprint: params.principal.credentialFingerprint,
            userId: params.principal.userId,
            correlationId: params.correlationId,
          },
        },
        {
          at: nowIso,
          stage: 'rejected_at_gateway',
          status: 'error',
          message: `[${params.problem.status} ${params.problem.code}] ${params.problem.title}`,
          meta: {
            status: params.problem.status,
            code: params.problem.code,
            detail: params.problem.detail,
            errors: params.problem.errors,
          },
        },
      ];

      await this.db.getRepository(JOBS_COLLECTION).create({
        values: {
          pipelineId,
          source: params.source,
          tenantId: params.principal.tenantId,
          roleName: params.principal.roleName,
          authType: params.principal.kind,
          credentialFingerprint: params.principal.credentialFingerprint ?? null,
          correlationId: params.correlationId,
          businessId: params.businessId ?? null,
          action: params.action ?? (params.path.includes('/uploads') ? 'upload' : 'gateway'),
          variant: null,
          engineMode: params.engineMode || 'builtin',
          status: 'failed',
          input: params.requestSummary || { method: params.method, path: params.path },
          currentStep: 0,
          stepResults: {},
          externalTaskIds: {},
          error: `[${params.problem.status} ${params.problem.code}] ${params.problem.title}`,
          timeline,
          startedAt: now,
          completedAt: now,
          createdById: params.principal.userId ?? null,
          ownedBy: this.nodeId,
          leaseExpiresAt: null,
        },
      });
    } catch (err) {
      this.logger?.warn?.('RunHistoryLedger: failed to record gateway rejection', err);
    }
  }

  async backfillMissingOperations(): Promise<number> {
    try {
      const opsRepo = this.db.getRepository(OPERATIONS_COLLECTION);
      const jobsRepo = this.db.getRepository(JOBS_COLLECTION);

      const [allOpsRows, allJobsRows] = await Promise.all([
        opsRepo.find({ sort: ['id'] }),
        jobsRepo.find({ fields: ['id', 'operationId', 'externalTaskIds'] }),
      ]);

      const coveredOpIds = new Set<string>();
      for (const jRow of allJobsRows) {
        const j = toPlain<{ operationId?: string | null; externalTaskIds?: Record<string, string> | null }>(jRow);
        if (j.operationId) coveredOpIds.add(j.operationId);
        if (j.externalTaskIds && typeof j.externalTaskIds === 'object') {
          for (const val of Object.values(j.externalTaskIds)) {
            if (typeof val === 'string') coveredOpIds.add(val);
          }
        }
      }

      let count = 0;
      for (const opRow of allOpsRows) {
        const op = toPlain<OperationRecord>(opRow);
        // Child operations belong to their pipeline even if the step failed before recording externalTaskIds.
        if (!op.operationId || op.submission?._parentJobId || coveredOpIds.has(op.operationId)) continue;

        const createdDate = op.createdAt ? new Date(op.createdAt) : new Date();
        const completedDate = op.completedAt ? new Date(op.completedAt) : null;
        const createdIso = createdDate.toISOString();
        const endIso = (completedDate || (op.updatedAt ? new Date(op.updatedAt) : createdDate)).toISOString();
        const durationMs = completedDate ? Math.max(0, completedDate.getTime() - createdDate.getTime()) : undefined;

        const timeline: JobTimelineEvent[] = [
          {
            at: createdIso,
            stage: 'ingress',
            status: 'info',
            message: `Operation ${op.businessId}/${op.action}${op.variant ? ` (${op.variant})` : ''} submitted`,
            meta: {
              tenantId: op.tenantId,
              roleName: op.roleName ?? undefined,
              authType: op.authType ?? undefined,
              credentialFingerprint: op.credentialFingerprint ?? undefined,
              correlationId: op.correlationId,
            },
          },
        ];

        if (op.executionId) {
          timeline.push({
            at: createdIso,
            stage: 'workflow_queue',
            status: 'info',
            message: `Executed on NocoBase Workflow execution #${op.executionId}`,
            meta: {
              workflowKey: op.workflowKey ?? undefined,
              workflowRevisionId: op.workflowRevisionId ?? undefined,
              executionId: op.executionId,
            },
          });
        }

        const subArtifacts = op.submission?.artifacts || [];
        if (subArtifacts.length > 0) {
          timeline.push({
            at: createdIso,
            stage: 'input_artifacts',
            status: 'info',
            message: `${subArtifacts.length} input artifact(s) referenced`,
            meta: { artifacts: subArtifacts },
          });
        }

        if (op.documentInputCoverage) {
          timeline.push({
            at: endIso,
            stage: 'document_parse',
            status: op.documentInputCoverage.status === 'complete' ? 'success' : 'error',
            message: `Processed ${op.documentInputCoverage.outcomes.length} document item(s) (${op.documentInputCoverage.status})`,
            meta: { outcomes: op.documentInputCoverage.outcomes },
          });
        }

        if (op.usage) {
          const warnList = Array.isArray(op.warnings) ? op.warnings : [];
          timeline.push({
            at: endIso,
            stage: 'ai_or_gateway_execution',
            status: warnList.length > 0 ? 'warning' : 'success',
            message: `Executed via ${op.usage.provider || 'builtin'} / ${op.usage.model} (${op.usage.inputTokens} in, ${
              op.usage.outputTokens
            } out tokens)`,
            durationMs,
            meta: { usage: op.usage, warnings: warnList.length > 0 ? warnList : undefined },
          });
        }

        if (op.waitState) {
          timeline.push({
            at: op.waitState.resumedAt || endIso,
            stage: 'human_in_the_loop',
            status: op.state === 'WAITING_INPUT' ? 'warning' : 'info',
            message: op.waitState.resumedAt
              ? `Resumed by ${op.waitState.resumedBy || 'reviewer'}`
              : op.waitState.prompt || 'Waiting for human review',
            meta: { waitState: op.waitState },
          });
        }

        if (op.state === 'SUCCEEDED' || op.errorProblem || op.state === 'CANCELLED' || op.state === 'TIMED_OUT') {
          timeline.push({
            at: endIso,
            stage: 'output_and_webhook',
            status: op.state === 'SUCCEEDED' ? 'success' : 'error',
            message:
              op.state === 'SUCCEEDED'
                ? 'Operation completed with output envelope'
                : op.errorProblem
                  ? `[${op.errorProblem.status} ${op.errorProblem.code}] ${op.errorProblem.title}`
                  : `Operation ended in state ${op.state}`,
            durationMs,
          });
        }

        const pipelineId =
          typeof op.pipelineId === 'number'
            ? op.pipelineId
            : await this.resolveCatalogPipelineId(op.businessId, op.action, op.variant);
        const status = mapOperationStateToJobStatus(op.state, op.executionId);
        const workflowType = op.workflowType ?? resolveDuWorkflowType(op.businessId, op.action);
        const rawSource = op.submission?._source;
        const source: JobRunSource =
          rawSource === 'public_api' ||
          rawSource === 'legacy_api' ||
          rawSource === 'admin_ui' ||
          rawSource === 'pipeline' ||
          rawSource === 'workflow' ||
          rawSource === 'ai_tool'
            ? rawSource
            : op.authType === 'nocobase_api_key'
              ? 'public_api'
              : op.authType === 'workflow'
                ? 'workflow'
                : op.authType === 'ai_tool'
                  ? 'ai_tool'
                  : 'admin_ui';

        await jobsRepo.create({
          values: {
            pipelineId,
            source,
            tenantId: op.tenantId,
            roleName: op.roleName ?? null,
            authType: op.authType ?? null,
            credentialFingerprint: op.credentialFingerprint ?? null,
            correlationId: op.correlationId ?? null,
            businessId: op.businessId,
            action: op.action,
            variant: op.variant ?? null,
            engineMode: op.externalOperationId ? 'du_rework' : 'builtin',
            status,
            input: op.submission?.input || {},
            currentStep: 1,
            stepResults: op.outputPayload ? { [op.action]: op.outputPayload } : {},
            finalResult: op.outputPayload ?? null,
            error: op.errorProblem
              ? `[${op.errorProblem.status} ${op.errorProblem.code}] ${op.errorProblem.title}`
              : null,
            warnings: Array.isArray(op.warnings) && op.warnings.length > 0 ? op.warnings : null,
            timeline,
            externalTaskIds: op.externalOperationId ? { '1': op.externalOperationId } : {},
            operationId: op.operationId,
            workflowType,
            workflowKey: op.workflowKey ?? null,
            workflowRevisionId: op.workflowRevisionId ?? null,
            executionId: op.executionId ?? null,
            waitState: op.waitState ?? null,
            usage: op.usage ?? null,
            startedAt: createdDate,
            completedAt: completedDate,
            createdAt: createdDate,
            updatedAt: op.updatedAt ? new Date(op.updatedAt) : createdDate,
            createdById: op.createdById ?? null,
            ownedBy: null,
            leaseExpiresAt: null,
          },
        });
        count += 1;
      }
      return count;
    } catch (err) {
      this.logger?.warn?.('RunHistoryLedger: backfillMissingOperations warning', err);
      return 0;
    }
  }
}
