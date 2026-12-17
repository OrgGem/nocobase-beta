/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Transaction } from 'sequelize';
import type { Model } from '@nocobase/database';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  getExecutionLockKey,
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import type Application from '@nocobase/server';
import {
  AUTO_DISCOVERED_SUITE_KEY,
  DEFAULT_E2E_TIMEOUT_MS,
  MANAGED_WORKFLOW_KEY,
  PORTAINER_PIPELINE_RUNS_COLLECTION,
  RECONCILE_INTERVAL_MS,
  RUNNER_WORKFLOW_KEY_PREFIX,
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_RESOURCE,
  TEST_RUN_COMPLETED_EVENT,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANTS_COLLECTION,
  WORKFLOW_STAGE_INSTRUCTIONS,
  WORKFLOW_TEMPLATE_MARKER,
  WORKFLOW_TEMPLATE_VERSION,
} from '../../shared/constants';
import { evaluateMultiLayerDiff, isPlainRecord } from '../../shared/diff';
import type {
  AITriageSummary,
  CaseArtifactBundle,
  CIGateStatus,
  DiffMismatchItem,
  ExpectedServiceImageArtifact,
  ExternalIngestCasePayload,
  ExternalIngestRunPayload,
  FrozenRunManifest,
  ID,
  IngestReceiptRecord,
  PreviousAttemptSummary,
  RunnerBackendLauncher,
  RunScopePreview,
  TestCaseRecord,
  TestCaseResultRecord,
  TestCaseResultStatus,
  TestDatasetRecord,
  TestReportFormat,
  TestRunKind,
  TestRunManifest,
  TestRunManifestCaseItem,
  TestRunnerGroupSpec,
  TestRunnerMode,
  TestRunRecord,
  TestRunSummaryMetrics,
  TestRunTriggerSource,
  TestRunVerdict,
  TestSuiteKind,
  TestSuiteRecord,
  TestTenantRecord,
  TestVerdictReasonCode,
} from '../../shared/types';
import { CallbackContractService, computePayloadSha256 } from './CallbackContractService';
import { approvalWriteOptions, baselineDigest } from './dataset-baseline';
import { E2ERunnerService, QaStackEnvironmentError } from './E2ERunnerService';
import { normalizeExternalIngestPayload, ReportParseError } from './ReportParserService';
import { TenantMetadataStoreService } from './TenantMetadataStoreService';
import { TenantSchemaService } from './TenantSchemaService';

interface LockHandleLike {
  runExclusive<T>(fn: () => Promise<T>, ttl: number): Promise<T>;
}

interface LockManagerLike {
  tryAcquire(key: string, timeout?: number): Promise<LockHandleLike | null>;
}

type StageRole = 'prepare' | 'dispatch' | 'evaluate' | 'legacy_all';

export class CallbackConflictError extends Error {
  public readonly status = 409;

  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'CallbackConflictError';
  }
}

export class BaselineApprovalError extends Error {
  public readonly status = 409;

  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'BaselineApprovalError';
  }
}

export function normalizeConnectorMode(raw?: string | null): TestRunnerMode {
  if (raw === 'outbound_webhook' || raw === 'playwright_portainer' || raw === 'webhook_ingest') {
    return raw;
  }
  return 'workflow_dispatch';
}

function sanitizeKeySegment(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function resolveRunIdFromContext(context: unknown): number | null {
  if (!context || typeof context !== 'object') return null;
  const data = (context as { data?: unknown }).data;
  if (typeof data === 'number' || typeof data === 'string') {
    const parsed = Number(data);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (data && typeof data === 'object') {
    const obj = data as { runId?: unknown; id?: unknown };
    if (obj.runId !== undefined) {
      const parsedRunId = Number(obj.runId);
      if (Number.isFinite(parsedRunId) && parsedRunId > 0) return parsedRunId;
    }
    if (obj.id !== undefined) {
      const parsedId = Number(obj.id);
      if (Number.isFinite(parsedId) && parsedId > 0) return parsedId;
    }
  }
  return null;
}

function resolveRunKindFromContext(context: unknown): TestRunKind | null {
  if (!context || typeof context !== 'object') return null;
  const data = (context as { data?: unknown }).data;
  if (data && typeof data === 'object' && 'runKind' in data) {
    const raw = (data as { runKind?: unknown }).runKind;
    if (raw === 'test_suite' || raw === 'schema_init' || raw === 'schema_seed') {
      return raw;
    }
  }
  return null;
}

interface EvaluatedCase {
  status: TestCaseResultStatus;
  durationMs: number;
  hasBaselineDiff?: boolean;
}

function hasUiEvidence(artifacts?: CaseArtifactBundle | null): boolean {
  return Boolean(
    artifacts?.uiAssertions?.some((assertion) => assertion.path.trim() && typeof assertion.passed === 'boolean') ||
      artifacts?.steps?.some(
        (step) => typeof step.passed === 'boolean' && ['navigate', 'click', 'fill', 'assert'].includes(step.action),
      ),
  );
}

export function summarizeCaseStatuses(
  statuses: EvaluatedCase[],
  startedAtMs: number,
  options?: {
    requiredCaseIds?: number[];
    executedNonSkippedCaseIds?: Set<number>;
    missingEvidenceCount?: number;
  },
): {
  summary: TestRunSummaryMetrics;
  verdict: TestRunVerdict;
  reasonCode: TestVerdictReasonCode;
} {
  let passed = 0;
  let diffMismatch = 0;
  let failed = 0;
  let flaky = 0;
  let flakyWithDiff = 0;
  let skipped = 0;
  for (const item of statuses) {
    if (item.status === 'passed') passed += 1;
    else if (item.status === 'diff_mismatch') diffMismatch += 1;
    else if (item.status === 'failed') failed += 1;
    else if (item.status === 'flaky') {
      flaky += 1;
      if (item.hasBaselineDiff) flakyWithDiff += 1;
    } else skipped += 1;
  }
  const total = statuses.length;
  const executed = Math.max(0, total - skipped);
  const passRate = executed > 0 ? Math.round(((passed + flaky - flakyWithDiff) / executed) * 1000) / 10 : null;
  const durationMs = Math.max(0, Date.now() - startedAtMs);

  let verdict: TestRunVerdict = 'passed';
  let reasonCode: TestVerdictReasonCode = 'ALL_REQUIRED_PASSED';

  if (total === 0) {
    verdict = 'error';
    reasonCode = 'EMPTY_RUN';
  } else if (executed === 0) {
    verdict = 'error';
    reasonCode = 'ALL_CASES_SKIPPED';
  } else if ((options?.missingEvidenceCount ?? 0) > 0) {
    verdict = 'error';
    reasonCode = 'MISSING_LAYER_EVIDENCE';
  } else if (
    Array.isArray(options?.requiredCaseIds) &&
    options.requiredCaseIds.length > 0 &&
    options.executedNonSkippedCaseIds &&
    options.requiredCaseIds.some((reqId) => !options.executedNonSkippedCaseIds?.has(Number(reqId)))
  ) {
    verdict = 'error';
    reasonCode = 'MISSING_REQUIRED_CASES';
  } else if (failed > 0) {
    verdict = 'failed';
    reasonCode = 'ASSERTION_FAILED';
  } else if (diffMismatch > 0 || flakyWithDiff > 0) {
    verdict = 'diff_mismatch';
    reasonCode = flaky > 0 ? 'FLAKY_RECOVERED' : 'DIFF_MISMATCH_ONLY';
  } else if (flaky > 0) {
    verdict = 'passed';
    reasonCode = 'FLAKY_RECOVERED';
  } else if (Array.isArray(options?.requiredCaseIds) && options.requiredCaseIds.length === 0) {
    verdict = 'passed';
    reasonCode = 'AUTO_DISCOVERED_ONLY';
  }

  return {
    summary: {
      total,
      passed,
      diffMismatch,
      failed,
      flaky,
      skipped,
      passRate,
      durationMs,
    },
    verdict,
    reasonCode,
  };
}

export class TestManagerStageInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: TestWorkflowService,
    private readonly role: StageRole,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor) {
    const runId = resolveRunIdFromContext(processor.execution.context);
    if (!runId) {
      return {
        status: JOB_STATUS.ERROR,
        result: { error: 'Missing testRuns id in workflow execution context' },
      };
    }

    const runKind = resolveRunKindFromContext(processor.execution.context);
    if (
      (this.role === 'dispatch' || this.role === 'evaluate') &&
      (runKind === 'schema_init' || runKind === 'schema_seed')
    ) {
      return {
        status: JOB_STATUS.RESOLVED,
        result: { runId, skippedForRunKind: runKind },
      };
    }

    const execMeta = {
      workflowId: Number(processor.execution.workflowId),
      executionId: Number(processor.execution.id),
    };

    if (processor.isInstructionSync(node)) {
      const syncOut = await this.service.executeStageSync(this.role, runId, execMeta);
      return {
        status: syncOut.failed ? JOB_STATUS.FAILED : JOB_STATUS.RESOLVED,
        result: syncOut.payload,
      };
    }

    const savedJob = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId: prevJob?.id ?? null,
      result: { runId, role: this.role, state: 'running' },
    }) as { id: number };

    const abort = processor.createBackgroundAbortHandle();
    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }

    const executeInBackground = async () => {
      try {
        await this.service.executeStageAsync(this.role, runId, {
          ...execMeta,
          jobId: Number(savedJob.id),
          signal: abort.signal,
        });
      } catch (error) {
        processor.logger?.error?.('[plugin-test-manager] Stage instruction failed', {
          runId,
          role: this.role,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        abort.dispose();
      }
    };

    const deferredTask = new Promise<void>((resolve) => {
      setImmediate(() => {
        executeInBackground()
          .then(() => resolve())
          .catch(() => resolve());
      });
    });
    this.service.trackBackgroundTask(deferredTask);
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}

export class TestManagerSubmitResultsInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: TestWorkflowService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor) {
    const rawConfig = isPlainRecord(node.config) ? node.config : {};
    const parsed = (
      typeof processor.getParsedValue === 'function' ? processor.getParsedValue(rawConfig, node.id) : rawConfig
    ) as Record<string, unknown>;

    const parsedRunId = parsed?.runId !== undefined && parsed?.runId !== '' ? Number(parsed.runId) : NaN;
    const runId =
      Number.isFinite(parsedRunId) && parsedRunId > 0
        ? parsedRunId
        : resolveRunIdFromContext(processor.execution.context);

    if (!runId) {
      return {
        status: JOB_STATUS.ERROR,
        result: { error: 'Cannot resolve Test Run ID for test-manager-submit-results node' },
      };
    }

    const context = processor.execution.context;
    const manifest = isPlainRecord(context) && isPlainRecord(context.data) ? context.data : {};
    const scope = {
      groupId:
        typeof manifest.groupId === 'string'
          ? manifest.groupId
          : typeof parsed.groupId === 'string'
            ? parsed.groupId.trim()
            : undefined,
      attempt: typeof manifest.attempt === 'number' ? manifest.attempt : undefined,
      reportId:
        typeof parsed.reportId === 'string' && parsed.reportId.trim()
          ? parsed.reportId.trim()
          : `workflow-${processor.execution.id}-${node.id}`,
      sequence: typeof parsed.sequence === 'number' ? parsed.sequence : 1,
    };
    const strict = isPlainRecord(manifest.frozenManifest) && manifest.frozenManifest.requireScopedToken === true;
    let cases: ExternalIngestCasePayload[] = [];
    let rawCasesInput = parsed?.cases;
    if (typeof rawCasesInput === 'string' && rawCasesInput.trim()) {
      try {
        rawCasesInput = JSON.parse(rawCasesInput) as unknown;
      } catch {
        return {
          status: JOB_STATUS.ERROR,
          result: { error: 'Invalid JSON in cases configuration of test-manager-submit-results' },
        };
      }
    }

    const hasExplicitReport =
      parsed?.report !== undefined || (typeof parsed?.xml === 'string' && parsed.xml.trim().length > 0);

    if (Array.isArray(rawCasesInput) && rawCasesInput.length > 0) {
      cases = rawCasesInput
        .filter((item): item is Record<string, unknown> => isPlainRecord(item) && typeof item.caseCode === 'string')
        .map((item) => ({
          caseCode: String(item.caseCode),
          caseTitle: item.caseTitle ? String(item.caseTitle) : undefined,
          status:
            item.status === 'failed' || item.status === 'flaky' || item.status === 'skipped'
              ? item.status
              : strict && item.status !== 'passed'
                ? 'failed'
                : 'passed',
          durationMs: typeof item.durationMs === 'number' ? item.durationMs : 0,
          actualOutput: item.actualOutput,
          artifacts: isPlainRecord(item.artifacts) ? (item.artifacts as CaseArtifactBundle) : undefined,
          errorMessage: item.errorMessage ? String(item.errorMessage) : undefined,
          stackTrace: item.stackTrace ? String(item.stackTrace) : undefined,
        }));
    } else if (typeof parsed?.caseCode === 'string' && parsed.caseCode.trim()) {
      let resolvedActual = parsed.actualOutput;
      if (typeof resolvedActual === 'string' && resolvedActual.trim()) {
        try {
          resolvedActual = JSON.parse(resolvedActual) as unknown;
        } catch {
          // Keep literal string output when not JSON
        }
      } else if (resolvedActual === undefined || resolvedActual === '') {
        resolvedActual = prevJob?.result ?? null;
      }
      const statusVal =
        parsed.status === 'failed' || parsed.status === 'flaky' || parsed.status === 'skipped'
          ? parsed.status
          : strict && parsed.status !== 'passed'
            ? 'failed'
            : 'passed';
      cases = [
        {
          caseCode: parsed.caseCode.trim(),
          status: statusVal,
          durationMs: typeof parsed.durationMs === 'number' ? itemDuration(parsed.durationMs) : 0,
          actualOutput: resolvedActual,
          errorMessage: parsed.errorMessage ? String(parsed.errorMessage) : undefined,
        },
      ];
    } else if (!hasExplicitReport) {
      // Never synthesize passed results from an unconfigured starter runner node.
      const forbiddenMsg =
        'SYNTHETIC_RESULTS_FORBIDDEN: Runner workflow submit-results node has no real cases[], caseCode, report, or xml configured';
      await this.service.ingestExternalResults(
        {
          runId,
          ...scope,
          cases: [],
          finished: true,
          runnerError: forbiddenMsg,
        },
        { waitDownstream: false },
      );
      return {
        status: JOB_STATUS.FAILED,
        result: {
          runId,
          error: forbiddenMsg,
        },
      };
    }

    const finished = parsed?.finished !== false;
    const runnerError = parsed?.runnerError ? String(parsed.runnerError) : undefined;
    const reportFormat =
      typeof parsed?.format === 'string' &&
      (['auto', 'native', 'ctrf', 'junit_xml', 'playwright_json'] as string[]).includes(parsed.format)
        ? (parsed.format as TestReportFormat)
        : undefined;

    await this.service.ingestExternalResults(
      {
        runId,
        ...scope,
        ...(reportFormat ? { format: reportFormat } : {}),
        ...(parsed?.report !== undefined ? { report: parsed.report } : {}),
        ...(typeof parsed?.xml === 'string' ? { xml: parsed.xml } : {}),
        ...(typeof parsed?.suiteKey === 'string' ? { suiteKey: parsed.suiteKey } : {}),
        ...(typeof parsed?.autoDiscover === 'boolean' ? { autoDiscover: parsed.autoDiscover } : {}),
        ...(cases.length > 0 ? { cases } : {}),
        finished,
        groupFinished: finished,
        runnerError,
      },
      { waitDownstream: false },
    );

    return {
      status: JOB_STATUS.RESOLVED,
      result: {
        runId,
        submittedCases: cases.length,
        finished,
      },
    };
  }
}

function itemDuration(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

export class TestWorkflowService {
  readonly baselineDigest = baselineDigest;
  private timer: NodeJS.Timeout | null = null;
  private reconciling: Promise<void> | null = null;
  private stopping = false;
  private activeTasks = new Set<Promise<unknown>>();
  private readonly runnerLaunchers = new Map<string, RunnerBackendLauncher>();

  public readonly metadataStore: TenantMetadataStoreService;
  public readonly callbackContract: CallbackContractService;

  constructor(
    private readonly app: Application,
    private readonly workflow: WorkflowPlugin | undefined,
    public readonly tenantSchemaService: TenantSchemaService,
    public readonly e2eRunnerService: E2ERunnerService,
    metadataStore?: TenantMetadataStoreService,
  ) {
    this.metadataStore = metadataStore ?? new TenantMetadataStoreService(app, tenantSchemaService);
    this.callbackContract = new CallbackContractService();
    this.tenantSchemaService.attachMetadataStore(this.metadataStore);
  }

  registerRunnerLauncher(backendName: string, launcher: RunnerBackendLauncher): void {
    this.runnerLaunchers.set(backendName.trim(), launcher);
  }

  unregisterRunnerLauncher(backendName: string): void {
    this.runnerLaunchers.delete(backendName.trim());
  }

  trackBackgroundTask(promise: Promise<unknown>): void {
    const tracked = promise
      .catch(() => undefined)
      .finally(() => {
        this.activeTasks.delete(tracked);
      });
    this.activeTasks.add(tracked);
  }

  private async runWithLock<T>(
    lockKey: string,
    ttlMs: number,
    work: () => Promise<T>,
    timeoutMs = 15_000,
  ): Promise<T | undefined> {
    const lockManager = (this.app as unknown as { lockManager?: LockManagerLike }).lockManager;
    if (!lockManager?.tryAcquire) {
      return work();
    }
    let handle: LockHandleLike | null = null;
    try {
      handle = await lockManager.tryAcquire(lockKey, timeoutMs);
    } catch {
      return undefined;
    }
    if (!handle) {
      return undefined;
    }
    return handle.runExclusive(work, ttlMs);
  }

  async decryptTenantCallbackToken(raw: unknown): Promise<string> {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    const encryptor = (this.app as unknown as { aesEncryptor?: { decrypt(v: string): Promise<string> | string } })
      .aesEncryptor;
    if (!encryptor) return raw.trim();
    try {
      return await encryptor.decrypt(raw.trim());
    } catch {
      return raw.trim();
    }
  }

  async mintScopedCallbackToken(params: {
    tenant: TestTenantRecord;
    runId: number;
    groupId?: string;
    attempt?: number;
    ttlMs?: number;
  }): Promise<string> {
    const rawSecret = await this.decryptTenantCallbackToken(params.tenant.callbackToken);
    return this.callbackContract.issueScopedRunToken({
      tenantCallbackSecret: rawSecret,
      tenantId: params.tenant.id,
      runId: params.runId,
      groupId: params.groupId,
      attempt: params.attempt,
      ttlMs: params.ttlMs,
    });
  }

  async verifyCallbackTokenForRun(params: {
    providedToken: string;
    tenant: TestTenantRecord;
    run: TestRunRecord;
    expectedGroupId?: string | null;
    expectedAttempt?: number | null;
  }): Promise<{ valid: boolean; mode: string; reason?: string; claimsGroupId?: string; claimsAttempt?: number }> {
    const rawSecret = await this.decryptTenantCallbackToken(params.tenant.callbackToken);
    const requireScoped = Boolean(params.run.frozenManifest?.requireScopedToken);
    const res = this.callbackContract.verifyRunCallbackToken({
      providedToken: params.providedToken,
      tenantCallbackSecret: rawSecret,
      expectedTenantId: params.tenant.id,
      expectedRunId: params.run.id,
      expectedGroupId: params.expectedGroupId,
      expectedAttempt: params.expectedAttempt,
      requireScopedToken: requireScoped,
    });
    return {
      valid: res.valid,
      mode: res.mode,
      reason: res.reason,
      claimsGroupId: res.claims?.groupId,
      claimsAttempt: res.claims?.attempt,
    };
  }

  async provisionManagedWorkflow(): Promise<WorkflowModel | null> {
    if (!this.workflow) return null;

    const provisioned = await this.runWithLock(
      'test-manager:provision',
      60_000,
      async () => {
        const wfRepo = this.app.db.getRepository('workflows');
        const revisions = (await wfRepo.find({
          filter: { key: MANAGED_WORKFLOW_KEY },
          sort: ['-id'],
        })) as WorkflowModel[];

        const activeRev = revisions.find((r) => Boolean(r.get('enabled')));
        if (activeRev) {
          const opts = activeRev.get('options');
          const marker = isPlainRecord(opts) ? opts[WORKFLOW_TEMPLATE_MARKER] : null;
          if (isPlainRecord(marker) && marker.templateVersion === WORKFLOW_TEMPLATE_VERSION) {
            return activeRev;
          }
          const inFlightCount = await this.app.db.getRepository(TEST_RUNS_COLLECTION).count({
            filter: {
              workflowId: Number(activeRev.get('id')),
              stage: { $ne: 'completed' },
            },
          });
          if (inFlightCount > 0) {
            return activeRev;
          }
        } else if (revisions.length > 0) {
          const latestOpts = revisions[0].get('options');
          const latestMarker = isPlainRecord(latestOpts) ? latestOpts[WORKFLOW_TEMPLATE_MARKER] : null;
          if (isPlainRecord(latestMarker) && latestMarker.templateVersion === WORKFLOW_TEMPLATE_VERSION) {
            return revisions[0];
          }
        }

        return this.app.db.sequelize.transaction(async (transaction) => {
          for (const old of revisions) {
            if (old.get('enabled')) {
              await old.update({ enabled: false }, { transaction });
            }
          }

          const created = (await wfRepo.create({
            values: {
              key: MANAGED_WORKFLOW_KEY,
              current: true,
              title: 'Test Manager Governance & Connector Pipeline',
              type: 'collection',
              sync: false,
              enabled: false,
              config: {
                collection: TEST_RUNS_COLLECTION,
                mode: 1,
                condition: { workflowKey: { $eq: MANAGED_WORKFLOW_KEY } },
              },
              options: {
                timeout: DEFAULT_E2E_TIMEOUT_MS * 2,
                [WORKFLOW_TEMPLATE_MARKER]: {
                  managed: true,
                  templateVersion: WORKFLOW_TEMPLATE_VERSION,
                },
              },
            },
            transaction,
          })) as WorkflowModel;

          const nodeDefs = [
            {
              type: WORKFLOW_STAGE_INSTRUCTIONS.prepareEnv,
              title: '1. Prepare Tenant Postgres Schema & Seed Fixtures',
              config: {},
            },
            {
              type: WORKFLOW_STAGE_INSTRUCTIONS.dispatchCases,
              title: '2. Dispatch Run to Runner Workflow / Webhook / Portainer',
              config: {},
            },
            {
              type: WORKFLOW_STAGE_INSTRUCTIONS.evaluateDiff,
              title: '3. Evaluate Output & PostgreSQL State Diff',
              config: {},
            },
          ];

          let previousNode: Awaited<ReturnType<WorkflowModel['createNode']>> | null = null;
          for (const def of nodeDefs) {
            const node = await created.createNode(
              {
                ...def,
                upstreamId: previousNode?.id ?? null,
              },
              { transaction },
            );
            if (previousNode) {
              await previousNode.update({ downstreamId: node.id }, { transaction });
            }
            previousNode = node;
          }

          await created.update({ enabled: true }, { transaction });
          return created;
        });
      },
      30_000,
    );

    if (provisioned) return provisioned;
    return (await this.app.db.getRepository('workflows').findOne({
      filter: { key: MANAGED_WORKFLOW_KEY, enabled: true },
    })) as WorkflowModel | null;
  }

  async initRunnerWorkflow(params: { tenantId: number; suiteId?: number | null }): Promise<{
    workflowId: number;
    workflowKey: string;
    title: string;
    enabled: boolean;
    created: boolean;
  }> {
    if (!this.workflow) {
      const err = new Error('NocoBase Workflow plugin (@nocobase/plugin-workflow) is required') as Error & {
        status?: number;
      };
      err.status = 503;
      throw err;
    }

    const tenantModel = (await this.app.db
      .getRepository(TEST_TENANTS_COLLECTION)
      .findOne({ filterByTk: params.tenantId })) as Model | null;
    if (!tenantModel) {
      const err = new Error(`Test tenant #${params.tenantId} not found`) as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    const tenant = tenantModel.toJSON() as TestTenantRecord;

    let suiteModel: Model | null = null;
    let suite: TestSuiteRecord | null = null;
    if (params.suiteId) {
      const suiteRepo = await this.metadataStore.getRepo(tenant, TEST_SUITES_COLLECTION);
      suiteModel = (await suiteRepo.findOne({
        filter: { id: params.suiteId, tenantId: tenant.id },
      })) as Model | null;
      if (!suiteModel) {
        const err = new Error(`Test suite #${params.suiteId} not found for tenant "${tenant.key}"`) as Error & {
          status?: number;
        };
        err.status = 404;
        throw err;
      }
      suite = suiteModel.toJSON() as TestSuiteRecord;
    }

    const configuredKey = (suite ? suite.executionWorkflowKey : tenant.executionWorkflowKey)?.trim();
    const defaultKey = suite
      ? `${RUNNER_WORKFLOW_KEY_PREFIX}${sanitizeKeySegment(tenant.key)}-${sanitizeKeySegment(suite.key)}`
      : `${RUNNER_WORKFLOW_KEY_PREFIX}${sanitizeKeySegment(tenant.key)}`;
    const targetKey = configuredKey || defaultKey;

    const wfRepo = this.app.db.getRepository('workflows');
    const existingList = (await wfRepo.find({
      filter: { key: targetKey },
      sort: ['-id'],
    })) as WorkflowModel[];
    const existingActive = existingList.find((w) => Boolean(w.get('enabled'))) ?? existingList[0] ?? null;

    if (existingActive) {
      if (suiteModel && suite?.executionWorkflowKey !== targetKey) {
        await suiteModel.update({ executionWorkflowKey: targetKey, runnerMode: 'workflow_dispatch' });
      } else if (!suiteModel && tenant.executionWorkflowKey !== targetKey) {
        await tenantModel.update({ executionWorkflowKey: targetKey });
      }
      return {
        workflowId: Number(existingActive.get('id')),
        workflowKey: targetKey,
        title: String(existingActive.get('title') || targetKey),
        enabled: Boolean(existingActive.get('enabled')),
        created: false,
      };
    }

    const wfTitle = suite
      ? `Test Runner: ${tenant.name} / ${suite.name}`
      : `Test Runner: ${tenant.name} (${tenant.key})`;

    const createdFlow = await this.app.db.sequelize.transaction(async (transaction) => {
      const flow = (await wfRepo.create({
        values: {
          key: targetKey,
          current: true,
          title: wfTitle,
          type: 'collection',
          sync: false,
          enabled: false,
          config: {
            collection: TEST_RUNS_COLLECTION,
            mode: 1,
            condition: { workflowKey: { $eq: targetKey } },
          },
          options: {
            timeout: DEFAULT_E2E_TIMEOUT_MS,
            testManagerRunner: {
              tenantId: tenant.id,
              tenantKey: tenant.key,
              suiteId: suite?.id ?? null,
            },
          },
        },
        transaction,
      })) as WorkflowModel;

      await flow.createNode(
        {
          type: WORKFLOW_STAGE_INSTRUCTIONS.submitResults,
          title: 'Submit Test Results to Test Manager (Configure Real Report / Cases)',
          config: {
            runId: '{{$context.data.runId}}',
            finished: true,
          },
          upstreamId: null,
        },
        { transaction },
      );

      await flow.update({ enabled: true }, { transaction });

      if (!suiteModel) {
        await tenantModel.update({ executionWorkflowKey: targetKey }, { transaction });
      }
      return flow;
    });

    if (suiteModel) {
      await suiteModel.update({ executionWorkflowKey: targetKey, runnerMode: 'workflow_dispatch' });
    }

    return {
      workflowId: Number(createdFlow.get('id')),
      workflowKey: targetKey,
      title: wfTitle,
      enabled: true,
      created: true,
    };
  }

  async start(): Promise<void> {
    this.stopping = false;
    await this.runWithLock(
      'test-manager:external-store-bootstrap',
      60_000,
      async () => {
        await this.metadataStore.syncAllInitializedTenants();
      },
      10_000,
    );
    await this.provisionManagedWorkflow();
    if (!this.timer && this.workflow) {
      this.timer = setInterval(() => {
        if (!this.reconciling) {
          this.reconciling = this.reconcile()
            .catch((error) => {
              this.app.logger?.warn?.('[plugin-test-manager] Reconcile error', {
                error: error instanceof Error ? error.message : String(error),
              });
            })
            .finally(() => {
              this.reconciling = null;
            });
        }
      }, RECONCILE_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.reconciling) {
      await this.reconciling.catch(() => undefined);
    }
    if (this.activeTasks.size > 0) {
      await Promise.allSettled([...this.activeTasks]);
    }
    await this.metadataStore.closeAll();
  }

  private async ensureExternalRunMaterialized(
    outboxModel: Model,
    tenant: TestTenantRecord,
    options?: { allowDeferOutboxClear?: boolean },
  ): Promise<Model> {
    const runId = Number(outboxModel.get('id'));
    let extRunsRepo: Awaited<ReturnType<TenantMetadataStoreService['getRepo']>>;
    try {
      extRunsRepo = await this.metadataStore.getRepo(tenant, TEST_RUNS_COLLECTION);
    } catch (error) {
      const unavailableErr = new Error(
        `TENANT_STORE_UNAVAILABLE: External metadata store for tenant "${tenant.key}" is unreachable (${
          error instanceof Error ? error.message : String(error)
        })`,
      ) as Error & { reasonCode?: TestVerdictReasonCode };
      unavailableErr.reasonCode = 'TENANT_STORE_UNAVAILABLE';
      throw unavailableErr;
    }

    let extRunModel: Model | null = null;
    try {
      extRunModel = (await extRunsRepo.findOne({ filterByTk: runId })) as Model | null;
    } catch (error) {
      const unavailableErr = new Error(
        `TENANT_STORE_UNAVAILABLE: Failed querying external testRuns #${runId} (${
          error instanceof Error ? error.message : String(error)
        })`,
      ) as Error & { reasonCode?: TestVerdictReasonCode };
      unavailableErr.reasonCode = 'TENANT_STORE_UNAVAILABLE';
      throw unavailableErr;
    }

    const assertRunIdentity = (model: Model) => {
      const spec = outboxModel.get('pendingRunSpec');
      if (
        Number(model.get('tenantId')) !== Number(tenant.id) ||
        (isPlainRecord(spec) &&
          ['gitCommitSha', 'portainerPipelineRunId', 'runKind', 'ephemeralSchemaName'].some(
            (field) => String(spec[field] ?? '') !== String(model.get(field) ?? ''),
          ))
      ) {
        throw new Error(`TENANT_STORE_UNAVAILABLE: Conflicting external history for run #${runId}`);
      }
    };
    if (extRunModel) {
      assertRunIdentity(extRunModel);
      if (
        !options?.allowDeferOutboxClear &&
        (!outboxModel.get('materializedAt') || outboxModel.get('pendingRunSpec') != null)
      ) {
        await outboxModel.update({
          materializedAt: new Date().toISOString(),
          pendingRunSpec: null,
        });
      }
      return extRunModel;
    }

    const pendingSpec = outboxModel.get('pendingRunSpec');
    if (!isPlainRecord(pendingSpec)) {
      const unavailableErr = new Error(
        `TENANT_STORE_UNAVAILABLE: External testRuns #${runId} is missing and outbox pendingRunSpec is empty`,
      ) as Error & { reasonCode?: TestVerdictReasonCode };
      unavailableErr.reasonCode = 'TENANT_STORE_UNAVAILABLE';
      throw unavailableErr;
    }

    try {
      extRunModel = (await extRunsRepo.create({
        values: {
          id: runId,
          ...pendingSpec,
        },
      })) as Model;
    } catch (createErr) {
      extRunModel = (await extRunsRepo.findOne({ filterByTk: runId }).catch(() => null)) as Model | null;
      if (!extRunModel) {
        const unavailableErr = new Error(
          `TENANT_STORE_UNAVAILABLE: Could not materialize testRuns #${runId} into external store (${
            createErr instanceof Error ? createErr.message : String(createErr)
          })`,
        ) as Error & { reasonCode?: TestVerdictReasonCode };
        unavailableErr.reasonCode = 'TENANT_STORE_UNAVAILABLE';
        throw unavailableErr;
      }
    }

    assertRunIdentity(extRunModel);
    const extDb = await this.metadataStore.getTenantDb(tenant);
    await this.metadataStore.bumpPostgresIdSequence(extDb, tenant.postgresSchema, TEST_RUNS_COLLECTION);
    if (!options?.allowDeferOutboxClear) {
      await outboxModel.update({
        materializedAt: new Date().toISOString(),
        pendingRunSpec: null,
      });
    }
    return extRunModel;
  }

  async enqueueRun(params: {
    tenantId: number;
    runKind?: TestRunKind;
    suiteId?: number | null;
    onlyCaseIds?: number[] | null;
    triggerSource: TestRunTriggerSource;
    triggeredByUser?: string | null;
    pipelineId?: number | null;
    gitRepositoryId?: number | null;
    gitBranch?: string | null;
    gitTargetBranch?: string | null;
    gitBaseSha?: string | null;
    gitCommitSha?: string | null;
    gitCommitMessage?: string | null;
    mrIid?: number | null;
    portainerPipelineId?: number | null;
    portainerPipelineRunId?: number | null;
    buildRunId?: number | null;
    resolvedImageTag?: string | null;
    imageTagEnvName?: string | null;
    expectedServiceImages?: ExpectedServiceImageArtifact[] | null;
    qaStackBinding?: {
      instanceId?: number | null;
      endpointId: number;
      stackId: number;
      appServices?: string[] | null;
    } | null;
    requireScopedToken?: boolean;
    externalLauncherBackend?: string | null;
    externalLauncherContext?: Record<string, unknown> | null;
    retryAttempt?: number;
    parentRunId?: number | null;
    ciGateStatus?: CIGateStatus | null;
    cancelSuperseded?: boolean;
  }): Promise<TestRunRecord> {
    if (this.stopping) {
      const err = new Error('Test Manager service is shutting down') as Error & { status?: number };
      err.status = 503;
      throw err;
    }
    if (!this.workflow) {
      const err = new Error(
        'NocoBase Workflow plugin (@nocobase/plugin-workflow) is required for Test Manager queue',
      ) as Error & {
        status?: number;
      };
      err.status = 503;
      throw err;
    }

    const flow = await this.provisionManagedWorkflow();
    if (!flow || !flow.get('enabled')) {
      const err = new Error('Managed workflow "test-manager-execution-pipeline" is disabled') as Error & {
        status?: number;
      };
      err.status = 503;
      throw err;
    }

    const runKind = params.runKind ?? 'test_suite';
    let supersededRunIds: number[] = [];

    const tenantPreModel = (await this.app.db
      .getRepository(TEST_TENANTS_COLLECTION)
      .findOne({ filterByTk: params.tenantId })) as Model | null;
    if (!tenantPreModel) {
      const err = new Error(`Test tenant #${params.tenantId} not found`) as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    const tenantSnapshot = tenantPreModel.toJSON() as TestTenantRecord;
    const effectiveBranch = params.gitBranch ?? tenantSnapshot.gitBranch ?? null;

    if (
      runKind === 'test_suite' &&
      params.cancelSuperseded !== false &&
      tenantSnapshot.cancelSupersededRuns !== false &&
      !params.parentRunId &&
      (params.mrIid || params.triggerSource === 'git_webhook' || params.triggerSource === 'git_mr')
    ) {
      const supersedeFilter: Record<string, unknown> = {
        tenantId: tenantSnapshot.id,
        runKind: 'test_suite',
        stage: { $ne: 'completed' },
        verdict: { $in: ['queued', 'running'] },
        ...(params.mrIid ? { mrIid: params.mrIid } : { gitBranch: effectiveBranch }),
      };
      try {
        const runsRepoForSupersede = await this.metadataStore.getRepo(tenantSnapshot, TEST_RUNS_COLLECTION);
        const staleRuns = (await runsRepoForSupersede.find({ filter: supersedeFilter })) as Model[];
        supersededRunIds = staleRuns.map((r) => Number(r.get('id'))).filter((n) => Number.isFinite(n) && n > 0);
      } catch {
        supersededRunIds = [];
      }
    }

    const useExtStore = this.metadataStore.usesExternalStore(tenantSnapshot);

    if (supersededRunIds.length > 0) {
      for (const staleId of supersededRunIds) {
        await this.cancelRun(
          staleId,
          `Canceled: superseded by newer commit${params.gitCommitSha ? ` (${params.gitCommitSha.slice(0, 7)})` : ''}`,
        ).catch(() => undefined);
      }
      // Allow any resumed/canceled workflow job writes to finish before creating the new run's CollectionTrigger
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }

    const { outboxModel, tenantInTx, initialFullRecord } = await this.app.db.sequelize.transaction(
      async (transaction) => {
        const tenantModel = (await this.app.db
          .getRepository(TEST_TENANTS_COLLECTION)
          .findOne({ filterByTk: params.tenantId, transaction })) as Model | null;
        if (!tenantModel) {
          const err = new Error(`Test tenant #${params.tenantId} not found`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        const tenant = tenantModel.toJSON() as TestTenantRecord;

        const preDispatchContext: Record<string, unknown> = {
          ...(params.pipelineId != null ? { pipelineId: params.pipelineId } : {}),
          ...(params.buildRunId != null ? { buildRunId: params.buildRunId } : {}),
          ...(params.resolvedImageTag ? { resolvedImageTag: params.resolvedImageTag } : {}),
          ...(params.imageTagEnvName ? { imageTagEnvName: params.imageTagEnvName } : {}),
          ...(params.expectedServiceImages ? { expectedServiceImages: params.expectedServiceImages } : {}),
          ...(params.qaStackBinding ? { qaStackBinding: params.qaStackBinding } : {}),
          ...(params.requireScopedToken !== undefined ? { requireScopedToken: params.requireScopedToken } : {}),
          ...(params.externalLauncherBackend ? { externalLauncherBackend: params.externalLauncherBackend } : {}),
          ...(params.externalLauncherContext ? { externalLauncherContext: params.externalLauncherContext } : {}),
        };

        const fullValues = {
          tenantId: tenant.id,
          runKind,
          suiteId: params.suiteId ?? null,
          onlyCaseIds: params.onlyCaseIds ?? null,
          triggerSource: params.triggerSource,
          triggeredByUser: params.triggeredByUser ?? null,
          gitRepositoryId: params.gitRepositoryId ?? tenant.gitRepositoryId ?? null,
          gitBranch: effectiveBranch,
          gitTargetBranch: params.gitTargetBranch ?? null,
          gitBaseSha: params.gitBaseSha ?? null,
          gitCommitSha: params.gitCommitSha ?? null,
          gitCommitMessage: params.gitCommitMessage ?? null,
          mrIid: params.mrIid ?? null,
          portainerPipelineId: params.portainerPipelineId ?? tenant.portainerPipelineId ?? null,
          portainerPipelineRunId: params.portainerPipelineRunId ?? params.buildRunId ?? null,
          retryAttempt: params.retryAttempt ?? 0,
          parentRunId: params.parentRunId ?? null,
          ciGateStatus: params.ciGateStatus ?? 'none',
          workflowId: Number(flow.get('id')),
          workflowKey: String(flow.get('key')),
          stage: 'queued' as const,
          verdict: 'queued' as const,
          ...(Object.keys(preDispatchContext).length > 0 ? { environmentSnapshot: preDispatchContext } : {}),
        };

        if (useExtStore) {
          // Allocate runId and durably persist pendingRunSpec in main DB transaction so crash between 2 DBs is 100% recoverable!
          const createdOutbox = (await this.app.db.getRepository(TEST_RUNS_COLLECTION).create({
            values: {
              tenantId: tenant.id,
              runKind,
              workflowId: Number(flow.get('id')),
              workflowKey: String(flow.get('key')),
              stage: 'queued',
              verdict: 'queued',
              materializedAt: null,
              pendingRunSpec: fullValues,
            },
            transaction,
          })) as Model;

          const runId = Number(createdOutbox.get('id'));
          const ephSchema =
            runKind === 'test_suite' && tenant.ephemeralSchemaPerRun
              ? this.tenantSchemaService.deriveEphemeralSchemaName(tenant.key, runId)
              : null;

          const specWithSchema = {
            ...fullValues,
            ephemeralSchemaName: ephSchema,
          };
          await createdOutbox.update({ pendingRunSpec: specWithSchema }, { transaction });

          return {
            outboxModel: createdOutbox,
            tenantInTx: tenant,
            initialFullRecord: {
              id: runId,
              ...specWithSchema,
            } as TestRunRecord,
          };
        }

        const createdModel = (await this.app.db.getRepository(TEST_RUNS_COLLECTION).create({
          values: {
            ...fullValues,
            materializedAt: new Date().toISOString(),
          },
          transaction,
        })) as Model;

        if (runKind === 'test_suite' && tenant.ephemeralSchemaPerRun) {
          const ephSchema = this.tenantSchemaService.deriveEphemeralSchemaName(
            tenant.key,
            Number(createdModel.get('id')),
          );
          await createdModel.update({ ephemeralSchemaName: ephSchema }, { transaction });
        }

        return {
          outboxModel: createdModel,
          tenantInTx: tenant,
          initialFullRecord: createdModel.toJSON() as TestRunRecord,
        };
      },
    );

    let finalRecord = initialFullRecord;
    if (useExtStore) {
      try {
        const extModel = await this.ensureExternalRunMaterialized(outboxModel, tenantInTx, {
          allowDeferOutboxClear: true,
        });
        finalRecord = extModel.toJSON() as TestRunRecord;
      } catch (error) {
        // Keep outbox pendingRunSpec intact so Step 1 (prepareEnv) or reconcile() recovers or fails closed cleanly
        this.app.logger?.warn?.('[plugin-test-manager] Deferred external testRuns materialization to workflow worker', {
          runId: initialFullRecord.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return finalRecord;
  }

  async enqueueAndAwaitBriefly(
    params: {
      tenantId: number;
      runKind: 'schema_init' | 'schema_seed';
      triggeredByUser?: string | null;
    },
    maxWaitMs = 15_000,
  ): Promise<Record<string, unknown>> {
    const queuedRun = await this.enqueueRun({
      tenantId: params.tenantId,
      runKind: params.runKind,
      triggerSource: 'manual',
      triggeredByUser: params.triggeredByUser ?? null,
    });

    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline && !this.stopping) {
      const current = await this.getRunById(queuedRun.id);
      if (current && current.stage === 'completed') {
        if (current.executionId) {
          const execModel = await this.app.db.getRepository('executions').findOne({ filterByTk: current.executionId });
          const execStatus = execModel?.get('status');
          if (execStatus === EXECUTION_STATUS.STARTED || execStatus === null) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 40);
            });
            continue;
          }
        }
        if (current.verdict === 'error' || current.verdict === 'failed') {
          const err = new Error(current.errorMessage || `${params.runKind} workflow execution failed`) as Error & {
            status?: number;
          };
          err.status = 500;
          throw err;
        }
        return {
          queued: true,
          completed: true,
          runId: current.id,
          executionId: current.executionId,
          ...(isPlainRecord(current.environmentSnapshot) ? current.environmentSnapshot : {}),
        };
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 80);
      });
    }

    return {
      queued: true,
      completed: false,
      runId: queuedRun.id,
      stage: 'running',
    };
  }

  async handlePortainerPipelineRunAfterSave(model: Model): Promise<void> {
    const state = String(model.get('state') || '');
    if (state !== 'succeeded') return;
    const pipelineId = Number(model.get('pipelineId'));
    const pipelineRunId = Number(model.get('id'));
    if (!Number.isFinite(pipelineId) || !Number.isFinite(pipelineRunId)) return;

    const deployment = model.get('deployResult');
    if (model.get('deployEnabled') === false || (isPlainRecord(deployment) && deployment.skipped === true)) {
      // A single-stack settlement may itself be the deploy. An exited builder or a CI-managed pipeline is build-only.
      const build = model.get('buildResult');
      if (
        !isPlainRecord(deployment) ||
        deployment.skipped !== true ||
        !isPlainRecord(build) ||
        build.waitMode !== 'settlement'
      )
        return;
      if (this.app.db.getCollection('ciPipelines')) {
        const gate = await this.app.db.getRepository('ciPipelines').findOne({
          filter: {
            portainerPipelineId: pipelineId,
            enabled: true,
            deployGateMode: { $in: ['gate_deploy', 'manual_on_diff_mismatch'] },
          },
          fields: ['id'],
        });
        if (gate) return;
      }
    }

    const branch = String(model.get('branch') || '').trim();
    const commitSha = String(model.get('commitSha') || '').trim();
    const commitMessage = model.get('commitMessage') ? String(model.get('commitMessage')) : null;

    const tenants = (await this.app.db.getRepository(TEST_TENANTS_COLLECTION).find({
      filter: {
        enabled: true,
        autoRunOnDeploy: true,
        portainerPipelineId: pipelineId,
      },
    })) as Model[];

    for (const tenantModel of tenants) {
      const tenant = tenantModel.toJSON() as TestTenantRecord;
      if (tenant.gitBranch && branch && tenant.gitBranch.trim() !== branch) {
        continue;
      }
      const runsRepo = await this.metadataStore.getRepo(tenant, TEST_RUNS_COLLECTION);
      const existingRun = await runsRepo.findOne({
        filter: {
          tenantId: tenant.id,
          portainerPipelineRunId: pipelineRunId,
        },
      });
      if (existingRun) {
        continue;
      }
      await this.enqueueRun({
        tenantId: tenant.id,
        runKind: 'test_suite',
        triggerSource: 'portainer_deploy',
        gitBranch: branch || tenant.gitBranch || null,
        gitCommitSha: commitSha || null,
        gitCommitMessage: commitMessage,
        portainerPipelineId: pipelineId,
        portainerPipelineRunId: pipelineRunId,
      });
    }
  }

  private async settleJobExclusively(
    jobId: number | null | undefined,
    targetStatus: number,
    resultPayload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.workflow || !jobId || this.stopping) return;
    const jobRepo = this.workflow.app.db.getRepository('jobs');
    const initialJob = (await jobRepo.findOne({ filterByTk: jobId })) as JobModel | null;
    if (!initialJob || initialJob.status !== JOB_STATUS.PENDING) return;

    const execution = await initialJob.getExecution();
    if (!execution) return;

    const lockKey = getExecutionLockKey(execution.id);
    await this.runWithLock(
      lockKey,
      30_000,
      async () => {
        const job = (await jobRepo.findOne({ filterByTk: jobId })) as JobModel | null;
        if (!job || job.status !== JOB_STATUS.PENDING) return;

        const freshExec = await job.getExecution();
        if (!freshExec) return;
        if (typeof this.workflow?.abortExecutionIfExpired === 'function') {
          const expired = await this.workflow.abortExecutionIfExpired(freshExec);
          if (expired) return;
        }
        if (freshExec.status !== EXECUTION_STATUS.STARTED) return;

        const [updatedCount] = await jobRepo.update({
          filter: { id: jobId, status: JOB_STATUS.PENDING },
          values: {
            status: targetStatus,
            result: resultPayload,
          },
        });
        if (!updatedCount) return;

        const refreshedJob = (await jobRepo.findOne({ filterByTk: jobId })) as JobModel | null;
        if (refreshedJob && !this.stopping) {
          await this.workflow?.resume(refreshedJob);
        }
      },
      15_000,
    );
  }

  private async updateRunRecord(
    ctx: { runModel: Model; outboxModel: Model },
    values: Record<string, unknown>,
  ): Promise<void> {
    await ctx.runModel.update(values);
    if (ctx.outboxModel !== ctx.runModel) {
      const outboxPatch: Record<string, unknown> = {};
      for (const k of [
        'workflowId',
        'workflowKey',
        'executionId',
        'pendingJobId',
        'stage',
        'verdict',
        'verdictReasonCode',
        'cleanupPending',
      ]) {
        if (k in values) {
          outboxPatch[k] = values[k];
        }
      }
      if (Object.keys(outboxPatch).length > 0) {
        await ctx.outboxModel.update(outboxPatch);
      }
    }
  }

  private async loadRunAndTenant(runId: number): Promise<{
    runModel: Model;
    outboxModel: Model;
    run: TestRunRecord;
    tenant: TestTenantRecord;
  }> {
    const outboxModel = (await this.app.db
      .getRepository(TEST_RUNS_COLLECTION)
      .findOne({ filterByTk: runId })) as Model | null;
    if (!outboxModel) {
      throw new Error(`Test run #${runId} not found`);
    }
    const tenantId = Number(outboxModel.get('tenantId'));
    const tenantModel = (await this.app.db
      .getRepository(TEST_TENANTS_COLLECTION)
      .findOne({ filterByTk: tenantId })) as Model | null;
    if (!tenantModel) {
      throw new Error(`Tenant #${tenantId} no longer exists`);
    }
    const tenant = tenantModel.toJSON() as TestTenantRecord;

    if (this.metadataStore.usesExternalStore(tenant)) {
      const extRunModel = await this.ensureExternalRunMaterialized(outboxModel, tenant);
      return {
        runModel: extRunModel,
        outboxModel,
        run: extRunModel.toJSON() as TestRunRecord,
        tenant,
      };
    }

    return {
      runModel: outboxModel,
      outboxModel,
      run: outboxModel.toJSON() as TestRunRecord,
      tenant,
    };
  }

  async getRunById(runId: number): Promise<TestRunRecord | null> {
    try {
      const { run } = await this.loadRunAndTenant(runId);
      return run;
    } catch {
      return null;
    }
  }

  async listCaseResultsForRun(
    runId: number,
    extraFilter: Record<string, unknown> = {},
  ): Promise<TestCaseResultRecord[]> {
    const ctx = await this.loadRunAndTenant(runId).catch(() => null);
    if (!ctx) return [];
    const repo = await this.metadataStore.getRepo(ctx.tenant, TEST_CASE_RESULTS_COLLECTION);
    const rows = (await repo.find({
      filter: { ...extraFilter, runId: ctx.run.id },
      sort: ['id'],
    })) as Model[];
    return rows.map((m) => m.toJSON() as TestCaseResultRecord);
  }

  async updateRunFields(runId: number, values: Record<string, unknown>): Promise<TestRunRecord | null> {
    const ctx = await this.loadRunAndTenant(runId).catch(() => null);
    if (!ctx) return null;
    await this.updateRunRecord(ctx, values);
    return ctx.runModel.toJSON() as TestRunRecord;
  }

  async previewRunScope(
    tenant: TestTenantRecord,
    options: { suiteId?: number | null; onlyCaseIds?: number[] | null; smokeOnly?: boolean },
  ): Promise<RunScopePreview & { caseIds: number[] }> {
    const { cases, suiteMap, datasetMap } = await this.resolveActiveCatalogForRun(
      { ...options, triggerSource: 'manual' },
      tenant,
    );
    const counts = new Map<number, number>();
    for (const item of cases) counts.set(item.suiteId, (counts.get(item.suiteId) ?? 0) + 1);
    const suites = [...suiteMap.values()]
      .filter((suite) => counts.has(suite.id))
      .sort((a, b) => a.id - b.id)
      .map(({ id, key, name, runnerMode }) => ({ id, key, name, runnerMode, caseCount: counts.get(id) ?? 0 }));
    const caseIds = cases.map((item) => item.id);
    const scopeDigest = computePayloadSha256({
      tenantId: tenant.id,
      suites,
      caseIds,
      catalog: this.catalogDigest(cases, datasetMap),
    });
    return { suiteCount: suites.length, caseCount: caseIds.length, suites, scopeDigest, caseIds };
  }

  private async resolveActiveCatalogForRun(
    run: Pick<TestRunRecord, 'suiteId' | 'onlyCaseIds' | 'triggerSource' | 'frozenManifest'> & { smokeOnly?: boolean },
    tenant: TestTenantRecord,
  ) {
    const suiteRepo = await this.metadataStore.getRepo(tenant, TEST_SUITES_COLLECTION);
    const caseRepo = await this.metadataStore.getRepo(tenant, TEST_CASES_COLLECTION);
    const dsRepo = await this.metadataStore.getRepo(tenant, TEST_DATASETS_COLLECTION);

    const suiteFilter: Record<string, unknown> = { tenantId: tenant.id, enabled: true };
    if (run.suiteId) {
      suiteFilter.id = run.suiteId;
    }
    const suiteModels = (await suiteRepo.find({ filter: suiteFilter })) as Model[];
    let suites = suiteModels.map((m) => m.toJSON() as TestSuiteRecord);

    if (
      run.triggerSource === 'portainer_deploy' &&
      !run.suiteId &&
      Array.isArray(tenant.autoRunSuiteTags) &&
      tenant.autoRunSuiteTags.length > 0
    ) {
      const tagSet = new Set(tenant.autoRunSuiteTags);
      suites = suites.filter((s) => Array.isArray(s.tags) && s.tags.some((tag) => tagSet.has(tag)));
    }
    if (run.smokeOnly || run.triggerSource === 'cluster_hot_reload') {
      suites = suites.filter(
        (suite) => Array.isArray(suite.tags) && suite.tags.some((tag) => tag.trim().toLowerCase() === 'smoke'),
      );
      if (run.triggerSource === 'cluster_hot_reload' && !suites.length) {
        throw new Error('Hot reload requires an enabled suite tagged smoke');
      }
    }
    const suiteMap = new Map<number, TestSuiteRecord>(suites.map((s) => [s.id, s]));

    const suiteIds = [...suiteMap.keys()];
    const caseFilter: Record<string, unknown> = {
      tenantId: tenant.id,
      enabled: true,
      ...(suiteIds.length > 0 ? { suiteId: { $in: suiteIds } } : { id: -1 }),
    };
    if (suiteIds.length && Array.isArray(run.onlyCaseIds) && run.onlyCaseIds.length > 0) {
      caseFilter.id = { $in: run.onlyCaseIds };
    }
    const caseModels = (await caseRepo.find({
      filter: caseFilter,
      sort: ['sortOrder', 'id'],
    })) as Model[];
    const cases = caseModels.map((m) => m.toJSON() as TestCaseRecord);

    const datasetIds = [...new Set(cases.map((c) => c.datasetId).filter((id): id is number => typeof id === 'number'))];
    const datasetModels =
      datasetIds.length > 0
        ? ((await dsRepo.find({
            filter: { id: { $in: datasetIds } },
          })) as Model[])
        : [];
    const datasetMap = new Map<number, TestDatasetRecord>(
      datasetModels.map((m) => {
        const ds = m.toJSON() as TestDatasetRecord;
        return [ds.id, ds];
      }),
    );

    if (
      run.frozenManifest?.catalogDigest &&
      run.frozenManifest.catalogDigest !== this.catalogDigest(cases, datasetMap)
    ) {
      throw new Error('The required test cases or baseline changed after preparation. Start a new run.');
    }
    return { suiteMap, cases, datasetMap };
  }

  private catalogDigest(cases: TestCaseRecord[], datasets: Map<number, TestDatasetRecord>): string {
    return computePayloadSha256(
      cases
        .filter((item) => !item.autoDiscovered)
        .map((item) => {
          const dataset = item.datasetId ? datasets.get(item.datasetId) : null;
          return {
            id: item.id,
            code: item.code,
            suiteId: item.suiteId,
            requiredLayers: item.requiredLayers,
            runnerMode: item.runnerMode,
            datasetId: item.datasetId,
            input: dataset?.inputPayload,
            version: dataset?.baselineVersion,
            output: dataset?.expectedOutput,
            database: dataset?.expectedDbState,
            rules: dataset?.diffRules,
          };
        }),
    );
  }

  private computeRunnerGroupsForManifest(params: {
    run: TestRunRecord;
    tenant: TestTenantRecord;
    suiteMap: Map<number, TestSuiteRecord>;
    cases: TestCaseRecord[];
    externalLauncherBackend?: string | null;
  }): TestRunnerGroupSpec[] {
    if (params.externalLauncherBackend) {
      const reqCases = params.cases.filter((c) => !c.autoDiscovered);
      return [
        {
          groupId: `launcher:${params.externalLauncherBackend}`,
          mode: 'external_launcher',
          suiteIds: [...new Set(params.cases.map((c) => c.suiteId))],
          suiteKeys: [...new Set(params.cases.map((c) => params.suiteMap.get(c.suiteId)?.key || 'default'))],
          requiredCaseIds: reqCases.map((c) => c.id),
          requiredCaseCodes: reqCases.map((c) => c.code),
        },
      ];
    }

    const requiredOnlyCases = params.cases.filter((c) => !c.autoDiscovered);
    const groupSourceCases = requiredOnlyCases.length > 0 ? requiredOnlyCases : params.cases;

    const groups = new Map<string, TestRunnerGroupSpec>();
    for (const c of groupSourceCases) {
      const suite = params.suiteMap.get(c.suiteId);
      if (!suite) continue;
      const mode = normalizeConnectorMode(c.runnerMode || suite.runnerMode);
      let groupId = `ingest:${suite.key}`;
      if (mode === 'playwright_portainer') {
        groupId = 'portainer:playwright';
      } else if (mode === 'outbound_webhook') {
        const hook = (suite.runnerWebhookUrl || params.tenant.runnerWebhookUrl || 'default').trim();
        groupId = `webhook:${sanitizeKeySegment(hook)}`;
      } else if (mode === 'workflow_dispatch') {
        const wfKey =
          (suite.executionWorkflowKey || params.tenant.executionWorkflowKey || '').trim() ||
          `${RUNNER_WORKFLOW_KEY_PREFIX}${sanitizeKeySegment(params.tenant.key)}`;
        groupId = `workflow:${wfKey}`;
      }

      let grp = groups.get(groupId);
      if (!grp) {
        grp = {
          groupId,
          mode,
          suiteIds: [],
          suiteKeys: [],
          requiredCaseIds: [],
          requiredCaseCodes: [],
        };
        groups.set(groupId, grp);
      }
      if (!grp.suiteIds.includes(suite.id)) grp.suiteIds.push(suite.id);
      if (!grp.suiteKeys.includes(suite.key)) grp.suiteKeys.push(suite.key);
      if (!c.autoDiscovered) {
        grp.requiredCaseIds.push(c.id);
        grp.requiredCaseCodes.push(c.code);
      }
    }

    if (groups.size === 0) {
      groups.set('ingest:auto-discovery', {
        groupId: 'ingest:auto-discovery',
        mode: 'webhook_ingest',
        suiteIds: [],
        suiteKeys: [],
        requiredCaseIds: [],
        requiredCaseCodes: [],
      });
    }

    return [...groups.values()];
  }

  private buildFrozenManifest(params: {
    run: TestRunRecord;
    tenant: TestTenantRecord;
    suiteMap: Map<number, TestSuiteRecord>;
    cases: TestCaseRecord[];
    datasetMap: Map<number, TestDatasetRecord>;
  }): FrozenRunManifest {
    const snap = isPlainRecord(params.run.environmentSnapshot) ? params.run.environmentSnapshot : {};
    const externalLauncherBackend =
      typeof snap.externalLauncherBackend === 'string' && snap.externalLauncherBackend.trim()
        ? snap.externalLauncherBackend.trim()
        : null;

    const requiredCases = params.cases.filter((c) => !c.autoDiscovered);
    const datasetBaselineVersions: Record<string, number> = {};
    const datasetBaselineDigests: Record<string, string> = {};
    for (const [dsId, ds] of params.datasetMap.entries()) {
      datasetBaselineVersions[String(dsId)] = Number(ds.baselineVersion ?? 1);
      datasetBaselineDigests[String(dsId)] = baselineDigest(ds);
    }

    const explicitQa = isPlainRecord(snap.qaStackBinding)
      ? (snap.qaStackBinding as FrozenRunManifest['qaStackBinding'])
      : params.tenant.qaEndpointId && params.tenant.qaStackId
        ? {
            instanceId: params.tenant.qaInstanceId ?? null,
            endpointId: Number(params.tenant.qaEndpointId),
            stackId: Number(params.tenant.qaStackId),
            appServices: params.tenant.qaAppServices ?? null,
          }
        : null;

    return {
      version: 2,
      tenantId: params.tenant.id,
      tenantKey: params.tenant.key,
      pipelineId: typeof snap.pipelineId === 'number' ? snap.pipelineId : null,
      gitRepositoryId: params.run.gitRepositoryId ?? params.tenant.gitRepositoryId ?? null,
      gitBranch: params.run.gitBranch ?? params.tenant.gitBranch ?? null,
      gitCommitSha: params.run.gitCommitSha ?? null,
      buildRunId: typeof snap.buildRunId === 'number' ? snap.buildRunId : params.run.portainerPipelineRunId ?? null,
      expectedServiceImages: Array.isArray(snap.expectedServiceImages)
        ? (snap.expectedServiceImages as ExpectedServiceImageArtifact[])
        : null,
      qaStackBinding: explicitQa,
      requiredCaseIds: requiredCases.map((c) => c.id),
      requiredCaseCodes: requiredCases.map((c) => c.code),
      runnerGroups: this.computeRunnerGroupsForManifest({
        run: params.run,
        tenant: params.tenant,
        suiteMap: params.suiteMap,
        cases: params.cases,
        externalLauncherBackend,
      }),
      datasetBaselineVersions,
      datasetBaselineDigests,
      catalogDigest: this.catalogDigest(params.cases, params.datasetMap),
      requireScopedToken: Boolean(snap.requireScopedToken),
      externalLauncherBackend,
      externalLauncherContext: isPlainRecord(snap.externalLauncherContext) ? snap.externalLauncherContext : null,
      frozenAt: new Date().toISOString(),
    };
  }

  buildRunManifestFromCatalog(params: {
    run: TestRunRecord;
    tenant: TestTenantRecord;
    suiteMap: Map<number, TestSuiteRecord>;
    cases: TestCaseRecord[];
    datasetMap: Map<number, TestDatasetRecord>;
    callbackBaseUrl?: string;
    groupId?: string;
    scopedCallbackToken?: string;
  }): TestRunManifest {
    const base = (params.callbackBaseUrl || process.env.APP_PUBLIC_URL || 'http://localhost:13000').replace(/\/+$/, '');
    const callbackUrl = `${base}/api/${TEST_MANAGER_RESOURCE}:ingestResults`;
    const manifestUrl = `${base}/api/${TEST_MANAGER_RESOURCE}:getRunManifest?runId=${params.run.id}${
      params.groupId ? `&groupId=${encodeURIComponent(params.groupId)}` : ''
    }`;

    const items: TestRunManifestCaseItem[] = [];
    for (const c of params.cases) {
      const suite = params.suiteMap.get(c.suiteId);
      if (!suite) continue;
      const ds = c.datasetId ? params.datasetMap.get(c.datasetId) : undefined;
      items.push({
        caseId: c.id,
        caseCode: c.code,
        title: c.title,
        suiteId: suite.id,
        suiteKey: suite.key,
        suiteKind: suite.kind,
        runnerMode: normalizeConnectorMode(c.runnerMode || suite.runnerMode),
        autoDiscovered: Boolean(c.autoDiscovered),
        requiredLayers: c.requiredLayers ?? null,
        endpointPath: c.endpointPath ?? null,
        httpMethod: c.httpMethod ?? 'POST',
        playwrightGrep: c.playwrightGrep ?? null,
        gitFilePath: suite.gitFilePath ?? null,
        datasetId: ds?.id ?? null,
        inputPayload: ds?.inputPayload ?? null,
        expectedHttpStatus: ds?.diffRules?.expectedHttpStatus ?? null,
      });
    }

    const attempt = Math.max(1, Number(params.run.retryAttempt ?? 0) + 1);
    return {
      version: 2,
      runId: params.run.id,
      tenantId: params.tenant.id,
      tenantKey: params.tenant.key,
      ...(params.groupId ? { groupId: params.groupId } : {}),
      attempt,
      targetBaseUrl: params.tenant.targetBaseUrl ?? null,
      postgresSchema: params.run.ephemeralSchemaName || params.tenant.postgresSchema,
      dataSourceKey: params.tenant.dataSourceKey ?? null,
      gitBranch: params.run.gitBranch ?? params.tenant.gitBranch ?? null,
      gitCommitSha: params.run.gitCommitSha ?? null,
      buildRunId: params.run.frozenManifest?.buildRunId ?? params.run.portainerPipelineRunId ?? null,
      callbackUrl,
      manifestUrl,
      ...(params.scopedCallbackToken ? { scopedCallbackToken: params.scopedCallbackToken } : {}),
      cases: items,
      frozenManifest: params.run.frozenManifest ?? null,
    };
  }

  async getRunManifest(runId: number, callbackBaseUrl?: string, groupId?: string): Promise<TestRunManifest> {
    const { run, tenant } = await this.loadRunAndTenant(runId);
    const { suiteMap, cases, datasetMap } = await this.resolveActiveCatalogForRun(run, tenant);
    const filteredCases =
      groupId && run.frozenManifest
        ? (() => {
            const matchedGrp = run.frozenManifest.runnerGroups.find((g) => g.groupId === groupId);
            if (!matchedGrp) throw new CallbackConflictError('CALLBACK_UNKNOWN_GROUP', 'Unknown manifest group');
            if (matchedGrp.requiredCaseIds.length)
              return cases.filter((c) => matchedGrp.requiredCaseIds.includes(c.id));
            if (matchedGrp.suiteIds.length === 0) return cases;
            return cases.filter((c) => matchedGrp.suiteIds.includes(c.suiteId));
          })()
        : cases;

    return this.buildRunManifestFromCatalog({
      run,
      tenant,
      suiteMap,
      cases: filteredCases,
      datasetMap,
      callbackBaseUrl,
      groupId,
    });
  }

  private async runPrepareStage(
    runId: number,
    meta: { workflowId?: number; executionId?: number; signal?: AbortSignal },
  ): Promise<Record<string, unknown>> {
    const startedAtMs = Date.now();
    const runCtx = await this.loadRunAndTenant(runId);
    const { run, tenant } = runCtx;
    const kind: TestRunKind = run.runKind || 'test_suite';

    await this.updateRunRecord(runCtx, {
      workflowId: meta.workflowId ?? run.workflowId ?? null,
      executionId: meta.executionId ?? run.executionId ?? null,
      stage: 'preparing_schema',
      verdict: 'running',
      startedAt: run.startedAt || new Date().toISOString(),
      errorMessage: null,
    });

    if (kind === 'schema_init') {
      const initResult = await this.tenantSchemaService.initTenantSchema(tenant.id);
      const refreshedCtx = await this.loadRunAndTenant(runId);
      await this.updateRunRecord(refreshedCtx, {
        stage: 'completed',
        verdict: 'passed',
        verdictReasonCode: 'ALL_REQUIRED_PASSED',
        environmentSnapshot: initResult,
        finishedAt: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - startedAtMs),
      });
      return { runId, runKind: kind, ...initResult };
    }

    if (kind === 'schema_seed') {
      const dsRepo = await this.metadataStore.getRepo(tenant, TEST_DATASETS_COLLECTION);
      const datasets = (
        (await dsRepo.find({
          filter: { tenantId: tenant.id },
        })) as Model[]
      ).map((m) => m.toJSON() as TestDatasetRecord);
      const seedResult = await this.tenantSchemaService.seedTenantDatasets(tenant, datasets);
      await this.updateRunRecord(runCtx, {
        stage: 'completed',
        verdict: 'passed',
        verdictReasonCode: 'ALL_REQUIRED_PASSED',
        environmentSnapshot: seedResult,
        finishedAt: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - startedAtMs),
      });
      return { runId, runKind: kind, ...seedResult };
    }

    // Freeze manifest BEFORE dispatching or mutating QA environment
    const { suiteMap, cases, datasetMap } = await this.resolveActiveCatalogForRun(run, tenant);
    const frozenManifest = run.frozenManifest ?? this.buildFrozenManifest({ run, tenant, suiteMap, cases, datasetMap });

    if (frozenManifest.requireScopedToken && frozenManifest.buildRunId && !run.ephemeralSchemaName) {
      throw new Error('The release candidate requires an isolated per-run schema');
    }
    let qaLockWaitMs = 0;
    const qaBinding = frozenManifest.qaStackBinding;
    await this.updateRunRecord(runCtx, { frozenManifest });
    if (qaBinding && qaBinding.endpointId > 0 && qaBinding.stackId > 0) {
      const lease = await this.e2eRunnerService.acquireQaStackLease({
        runId: run.id,
        instanceId: qaBinding.instanceId,
        endpointId: qaBinding.endpointId,
        stackId: qaBinding.stackId,
        signal: meta.signal,
      });
      qaLockWaitMs = lease.waitMs;
    }

    try {
      let ephemeralInit: { schema: string; ddlApplied: boolean } | null = null;
      if (run.ephemeralSchemaName) {
        ephemeralInit = await this.tenantSchemaService.initEphemeralSchemaForRun(tenant, run.ephemeralSchemaName);
      }

      let seedSummary = { tablesSeeded: 0, rowsInserted: 0 };
      if ((run.ephemeralSchemaName || tenant.schemaInitialized) && datasetMap.size > 0) {
        seedSummary = await this.tenantSchemaService.seedTenantDatasets(
          tenant,
          [...datasetMap.values()],
          run.ephemeralSchemaName || null,
        );
      }

      const prevSnap = isPlainRecord(run.environmentSnapshot) ? run.environmentSnapshot : {};
      let qaVerification: Record<string, unknown> | null = null;
      if (qaBinding && qaBinding.endpointId > 0 && qaBinding.stackId > 0) {
        const qaRes = await this.e2eRunnerService.configureAndVerifyQaStack({
          run,
          tenant,
          instanceId: qaBinding.instanceId,
          endpointId: qaBinding.endpointId,
          stackId: qaBinding.stackId,
          appServices: qaBinding.appServices,
          targetSchema: run.ephemeralSchemaName || tenant.postgresSchema,
          resolvedImageTag: typeof prevSnap.resolvedImageTag === 'string' ? prevSnap.resolvedImageTag : null,
          imageTagEnvName: typeof prevSnap.imageTagEnvName === 'string' ? prevSnap.imageTagEnvName : null,
          expectedServiceImages: frozenManifest.expectedServiceImages ?? null,
          qaLockWaitMs,
          signal: meta.signal,
        });
        qaVerification = {
          stackId: qaRes.stackId,
          stackName: qaRes.stackName,
          endpointId: qaRes.endpointId,
          dockerDaemonId: qaRes.dockerDaemonId ?? null,
          qaLockWaitMs: qaRes.qaLockWaitMs,
          verifiedContainers: qaRes.verifiedContainers,
          logs: qaRes.logs,
        };
      }

      await this.updateRunRecord(runCtx, {
        frozenManifest,
        environmentSnapshot: {
          ...prevSnap,
          ephemeralSchemaActive: Boolean(run.ephemeralSchemaName),
          qaLockWaitMs,
          ...(qaVerification ? { qaVerification } : {}),
        },
      });

      return {
        runId,
        runKind: 'test_suite',
        requiredCases: frozenManifest.requiredCaseIds.length,
        qaLockWaitMs,
        ...(ephemeralInit
          ? { ephemeralSchema: ephemeralInit.schema, ephemeralDdlApplied: ephemeralInit.ddlApplied }
          : {}),
        ...seedSummary,
      };
    } catch (error) {
      if (qaBinding) await this.e2eRunnerService.releaseQaStackLease(run.id);
      throw error;
    }
  }

  private async runDispatchStage(
    runId: number,
    meta: { jobId?: number; signal?: AbortSignal; callbackBaseUrl?: string },
  ): Promise<{ waitingExternal: boolean; payload: Record<string, unknown> }> {
    const runCtx = await this.loadRunAndTenant(runId);
    const { run, tenant } = runCtx;
    const kind: TestRunKind = run.runKind || 'test_suite';
    if (kind !== 'test_suite') {
      return { waitingExternal: false, payload: { runId, skippedForRunKind: kind } };
    }

    const { suiteMap, cases, datasetMap } = await this.resolveActiveCatalogForRun(run, tenant);
    const frozenManifest = run.frozenManifest ?? this.buildFrozenManifest({ run, tenant, suiteMap, cases, datasetMap });
    const prevSnap = isPlainRecord(run.environmentSnapshot) ? run.environmentSnapshot : {};
    const attempt = Math.max(1, Number(run.retryAttempt ?? 0) + 1);

    if (frozenManifest.qaStackBinding) await this.e2eRunnerService.renewQaStackLease(run.id);

    // 1. If a RunnerBackendLauncher (e.g. portainer_ephemeral / cluster_ephemeral from plugin-workflow-ci) is bound,
    // launch the runner ONLY NOW (after prepareEnv + QA stack readiness/image check have succeeded!)
    if (frozenManifest.externalLauncherBackend) {
      const launcher = this.runnerLaunchers.get(frozenManifest.externalLauncherBackend);
      if (!launcher) {
        throw new Error(
          `Runner backend launcher "${frozenManifest.externalLauncherBackend}" is not registered with Test Manager`,
        );
      }
      const groupId = frozenManifest.runnerGroups[0]?.groupId || `launcher:${frozenManifest.externalLauncherBackend}`;
      const scopedToken = await this.mintScopedCallbackToken({
        tenant,
        runId: run.id,
        groupId,
        attempt,
      });
      const manifest = this.buildRunManifestFromCatalog({
        run: { ...run, frozenManifest },
        tenant,
        suiteMap,
        cases,
        datasetMap,
        callbackBaseUrl: meta.callbackBaseUrl,
        groupId,
        scopedCallbackToken: scopedToken,
      });

      await this.updateRunRecord(runCtx, {
        frozenManifest,
        stage: 'waiting_callback',
        pendingJobId: meta.jobId ?? null,
        environmentSnapshot: {
          ...prevSnap,
          waitingMode: 'external_launcher_callback',
          manifestCaseCount: manifest.cases.length,
          manifestUrl: manifest.manifestUrl,
          expectedGroupIds: frozenManifest.runnerGroups.map((g) => g.groupId),
        },
      });

      const launchRes = await launcher.launch({
        run: { ...run, frozenManifest },
        tenant,
        manifest,
        groupId,
        attempt,
        scopedCallbackToken: scopedToken,
        launcherContext: frozenManifest.externalLauncherContext,
        signal: meta.signal,
      });

      const freshAfterLaunch = await this.loadRunAndTenant(run.id).catch(() => null);
      if (freshAfterLaunch) {
        if (freshAfterLaunch.run.stage === 'completed') {
          if (launchRes.resourceId && typeof launcher.cleanup === 'function') {
            await launcher
              .cleanup({
                run: freshAfterLaunch.run,
                resourceId: launchRes.resourceId,
                cleanupContext: launchRes.cleanupContext,
              })
              .catch(() => false);
          }
        } else {
          await this.updateRunRecord(freshAfterLaunch, {
            environmentSnapshot: {
              ...(isPlainRecord(freshAfterLaunch.run.environmentSnapshot)
                ? freshAfterLaunch.run.environmentSnapshot
                : {}),
              launchedRunnerBackend: frozenManifest.externalLauncherBackend,
              launchedResourceId: launchRes.resourceId ?? null,
              launcherCleanupContext: launchRes.cleanupContext ?? null,
              logs: launchRes.logs,
            },
          });
        }
      }

      return {
        waitingExternal: true,
        payload: {
          runId,
          dispatchedCases: manifest.cases.length,
          launchedResourceId: launchRes.resourceId ?? null,
          logs: launchRes.logs,
        },
      };
    }

    // 2. Zero-catalog handling
    if (cases.length === 0) {
      const externalCiTrigger =
        run.triggerSource === 'git_webhook' ||
        run.triggerSource === 'git_mr' ||
        run.triggerSource === 'ci_gate' ||
        run.triggerSource === 'webhook';
      if (externalCiTrigger && tenant.autoDiscoverCases !== false) {
        const emptyManifest = this.buildRunManifestFromCatalog({
          run: { ...run, frozenManifest },
          tenant,
          suiteMap,
          cases: [],
          datasetMap,
          callbackBaseUrl: meta.callbackBaseUrl,
          groupId: 'ingest:auto-discovery',
        });
        await this.updateRunRecord(runCtx, {
          frozenManifest,
          stage: 'waiting_callback',
          pendingJobId: meta.jobId ?? null,
          environmentSnapshot: {
            ...prevSnap,
            waitingMode: 'auto_discover_ingest',
            manifestCaseCount: 0,
            manifestUrl: emptyManifest.manifestUrl,
            expectedGroupIds: ['ingest:auto-discovery'],
          },
        });
        return {
          waitingExternal: true,
          payload: { runId, dispatchedCases: 0, awaitingAutoDiscoveryIngest: true },
        };
      }
      await this.updateRunRecord(runCtx, { frozenManifest, pendingJobId: null });
      return { waitingExternal: false, payload: { runId, dispatchedCases: 0 } };
    }

    const fullManifest = this.buildRunManifestFromCatalog({
      run: { ...run, frozenManifest },
      tenant,
      suiteMap,
      cases,
      datasetMap,
      callbackBaseUrl: meta.callbackBaseUrl,
    });

    await this.updateRunRecord(runCtx, {
      frozenManifest,
      stage: 'waiting_callback',
      pendingJobId: meta.jobId ?? null,
      environmentSnapshot: {
        ...prevSnap,
        waitingMode: 'connector_callback',
        manifestCaseCount: fullManifest.cases.length,
        manifestUrl: fullManifest.manifestUrl,
        expectedGroupIds: frozenManifest.runnerGroups.map((g) => g.groupId),
      },
    });

    const legacyDecryptedToken = await this.decryptTenantCallbackToken(tenant.callbackToken);
    const dispatchLogs: string[] = [];

    const workflowGroups = new Map<
      string,
      { groupId: string; suiteId: number | null; items: TestRunManifestCaseItem[] }
    >();
    const webhookGroups = new Map<string, { groupId: string; items: TestRunManifestCaseItem[] }>();
    const portainerItems: TestRunManifestCaseItem[] = [];
    let passiveIngestCount = 0;

    for (const item of fullManifest.cases) {
      const suite = suiteMap.get(item.suiteId);
      const mode = item.runnerMode;

      if (mode === 'playwright_portainer') {
        portainerItems.push(item);
        continue;
      }
      if (mode === 'webhook_ingest') {
        passiveIngestCount += 1;
        continue;
      }
      if (mode === 'outbound_webhook') {
        const hookUrl = (suite?.runnerWebhookUrl || tenant.runnerWebhookUrl || '').trim();
        if (!hookUrl) {
          throw new Error(
            `Outbound Runner Webhook URL is required for suite "${
              suite?.key || item.suiteKey
            }" (mode=outbound_webhook)`,
          );
        }
        const groupId = `webhook:${sanitizeKeySegment(hookUrl)}`;
        const existingHook = webhookGroups.get(hookUrl);
        if (existingHook) {
          existingHook.items.push(item);
        } else {
          webhookGroups.set(hookUrl, { groupId, items: [item] });
        }
        continue;
      }

      let wfKey = (suite?.executionWorkflowKey || tenant.executionWorkflowKey || '').trim();
      if (!wfKey) {
        const initialized = await this.initRunnerWorkflow({
          tenantId: tenant.id,
          suiteId: suite?.id ?? null,
        });
        wfKey = initialized.workflowKey;
      }
      const groupId = `workflow:${wfKey}`;
      const existingGroup = workflowGroups.get(wfKey);
      if (existingGroup) {
        existingGroup.items.push(item);
      } else {
        workflowGroups.set(wfKey, { groupId, suiteId: suite?.id ?? null, items: [item] });
      }
    }

    let waitingForContainerExit = false;
    let stackName: string | null = null;
    let dispatchedN8nExecution: Record<string, unknown> | null = null;

    if (portainerItems.length > 0) {
      const groupId = 'portainer:playwright';
      const scopedToken = await this.mintScopedCallbackToken({ tenant, runId: run.id, groupId, attempt });
      const effectiveToken = frozenManifest.requireScopedToken ? scopedToken : legacyDecryptedToken || scopedToken;
      const greps = portainerItems.map((c) => c.playwrightGrep || c.caseCode).filter((g): g is string => Boolean(g));
      const dispatchRes = await this.e2eRunnerService.dispatchPlaywrightOnPortainer({
        tenant,
        run,
        playwrightGreps: greps,
        callbackUrl: fullManifest.callbackUrl,
        manifestUrl: `${fullManifest.manifestUrl}&groupId=${encodeURIComponent(groupId)}`,
        decryptedCallbackToken: effectiveToken,
        signal: meta.signal,
      });
      dispatchLogs.push(...dispatchRes.logs);
      if (dispatchRes.waitingForContainerExit && dispatchRes.stackName) {
        waitingForContainerExit = true;
        stackName = dispatchRes.stackName;
      }
    }

    for (const [hookUrl, hookGrp] of webhookGroups.entries()) {
      const scopedToken = await this.mintScopedCallbackToken({
        tenant,
        runId: run.id,
        groupId: hookGrp.groupId,
        attempt,
      });
      const effectiveToken = frozenManifest.requireScopedToken ? scopedToken : legacyDecryptedToken || scopedToken;
      const scopedManifest: TestRunManifest = {
        ...fullManifest,
        groupId: hookGrp.groupId,
        scopedCallbackToken: scopedToken,
        cases: hookGrp.items,
      };
      const hookRes = await this.e2eRunnerService.dispatchOutboundWebhook({
        webhookUrl: hookUrl,
        manifest: scopedManifest,
        decryptedCallbackToken: effectiveToken,
        eventType: run.parentRunId ? 'test_manager.run_retry_requested' : 'test_manager.run_dispatched',
        signal: meta.signal,
      });
      dispatchLogs.push(...hookRes.logs);
      if (hookRes.n8nExecution) {
        dispatchedN8nExecution = { ...hookRes.n8nExecution };
      }
    }

    for (const [wfKey, group] of workflowGroups.entries()) {
      if (!this.workflow) {
        throw new Error('NocoBase Workflow plugin is not available to dispatch runner workflow');
      }
      const targetFlow = (await this.app.db.getRepository('workflows').findOne({
        filter: { key: wfKey, enabled: true },
        sort: ['-id'],
      })) as WorkflowModel | null;
      if (!targetFlow) {
        throw new Error(`Configured Runner Workflow "${wfKey}" is missing or disabled`);
      }
      const scopedToken = await this.mintScopedCallbackToken({
        tenant,
        runId: run.id,
        groupId: group.groupId,
        attempt,
      });
      const scopedManifest: TestRunManifest = {
        ...fullManifest,
        groupId: group.groupId,
        scopedCallbackToken: scopedToken,
        cases: group.items,
      };
      await this.workflow.trigger(
        targetFlow,
        { data: scopedManifest },
        { eventKey: `test-manager:runner:${run.id}:${wfKey}` },
      );
      dispatchLogs.push(
        `Triggered NocoBase Runner Workflow "${wfKey}" (#${String(targetFlow.get('id'))}) with ${
          group.items.length
        } case(s)`,
      );
    }

    if (passiveIngestCount > 0) {
      dispatchLogs.push(`Awaiting external ingest callback for ${passiveIngestCount} case(s)`);
    }

    const freshCtx = await this.loadRunAndTenant(run.id).catch(() => null);
    if (freshCtx && freshCtx.run.stage === 'waiting_callback') {
      await this.updateRunRecord(freshCtx, {
        environmentSnapshot: {
          ...(isPlainRecord(freshCtx.run.environmentSnapshot) ? freshCtx.run.environmentSnapshot : {}),
          ...(dispatchedN8nExecution ? { n8nExecution: dispatchedN8nExecution } : {}),
          waitingMode: waitingForContainerExit ? 'portainer_container_exit' : 'connector_callback',
          stackName,
          dispatchedPlaywrightCaseIds: portainerItems.map((c) => c.caseId),
          dispatchedWorkflowKeys: [...workflowGroups.keys()],
          dispatchedWebhooks: [...webhookGroups.keys()],
          manifestUrl: fullManifest.manifestUrl,
          logs: dispatchLogs,
        },
      });
    } else if (freshCtx && dispatchedN8nExecution) {
      const existingSnap = isPlainRecord(freshCtx.run.environmentSnapshot) ? freshCtx.run.environmentSnapshot : {};
      if (!isPlainRecord(existingSnap.n8nExecution)) {
        await this.updateRunRecord(freshCtx, {
          environmentSnapshot: {
            ...existingSnap,
            n8nExecution: dispatchedN8nExecution,
          },
        });
      }
    }

    if (waitingForContainerExit && stackName) {
      const quickProbe = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 1_500);
        t.unref?.();
      }).then(() => this.trySettlePortainerContainerExitRun(run.id));
      this.trackBackgroundTask(quickProbe);
    }

    return {
      waitingExternal: true,
      payload: {
        runId,
        dispatchedCases: fullManifest.cases.length,
        logs: dispatchLogs,
      },
    };
  }

  private async emitRunCompleted(run: TestRunRecord, tenant: TestTenantRecord): Promise<void> {
    const emitter = this.app as unknown as {
      emitAsync?: (event: string, ...args: unknown[]) => Promise<void>;
      emit?: (event: string, ...args: unknown[]) => void;
    };
    if (typeof emitter.emitAsync === 'function') {
      await emitter.emitAsync(TEST_RUN_COMPLETED_EVENT, run, tenant).catch(() => undefined);
    } else if (typeof emitter.emit === 'function') {
      emitter.emit(TEST_RUN_COMPLETED_EVENT, run, tenant);
    }
  }

  private async emitCompletedById(runId: number | null | undefined): Promise<void> {
    if (!runId || this.stopping) return;
    try {
      const { run, tenant } = await this.loadRunAndTenant(runId);
      await this.emitRunCompleted(run, tenant);
    } catch {
      // Ignore if run or tenant was deleted during teardown
    }
  }

  private async cleanupRunResources(runCtx: {
    runModel: Model;
    outboxModel: Model;
    run: TestRunRecord;
    tenant: TestTenantRecord;
  }): Promise<{ containerCleaned: boolean; schemaCleaned: boolean; collectedLogs: string[] }> {
    const { run, tenant } = runCtx;
    const snap = isPlainRecord(run.environmentSnapshot) ? { ...run.environmentSnapshot } : {};
    const collectedLogs: string[] = [];

    let containerCleaned = true;
    const launchedBackend = typeof snap.launchedRunnerBackend === 'string' ? snap.launchedRunnerBackend : '';
    const launchedResourceId = typeof snap.launchedResourceId === 'string' ? snap.launchedResourceId : '';

    if (launchedBackend && launchedResourceId) {
      const launcher = this.runnerLaunchers.get(launchedBackend);
      containerCleaned = false;
      if (launcher) {
        if (typeof launcher.collectEvidence === 'function') {
          const ev = await launcher
            .collectEvidence({
              run,
              resourceId: launchedResourceId,
              cleanupContext: isPlainRecord(snap.launcherCleanupContext) ? snap.launcherCleanupContext : null,
            })
            .catch(() => ({ logs: [] }));
          if (Array.isArray(ev.logs) && ev.logs.length > 0) {
            collectedLogs.push(...ev.logs);
          }
        }
        if (typeof launcher.cleanup === 'function') {
          containerCleaned = await launcher
            .cleanup({
              run,
              resourceId: launchedResourceId,
              cleanupContext: isPlainRecord(snap.launcherCleanupContext) ? snap.launcherCleanupContext : null,
            })
            .catch(() => false);
        }
      }
      if (containerCleaned) {
        delete snap.pendingRunnerCleanup;
        snap.cleanedRunnerResourceId = launchedResourceId;
        snap.launchedResourceId = null;
      } else {
        snap.pendingRunnerCleanup = {
          backend: launchedBackend,
          resourceId: launchedResourceId,
          cleanupContext: snap.launcherCleanupContext ?? null,
        };
      }
    }

    let schemaCleaned = true;
    if (run.ephemeralSchemaName && snap.ephemeralSchemaCleaned !== true) {
      schemaCleaned = await this.tenantSchemaService
        .dropEphemeralSchema(tenant, run.ephemeralSchemaName)
        .catch(() => false);
      if (schemaCleaned) {
        delete snap.pendingSchemaCleanup;
        snap.ephemeralSchemaCleaned = true;
        snap.ephemeralSchemaActive = false;
      } else {
        snap.pendingSchemaCleanup = run.ephemeralSchemaName;
      }
    }

    if (collectedLogs.length > 0) {
      const prevLogs = Array.isArray(snap.runnerEvidenceLogs) ? (snap.runnerEvidenceLogs as string[]) : [];
      snap.runnerEvidenceLogs = [...prevLogs, ...collectedLogs].slice(-200);
    }

    await this.updateRunRecord(runCtx, {
      environmentSnapshot: snap,
      cleanupPending: !containerCleaned || !schemaCleaned,
    });
    if (run.frozenManifest?.qaStackBinding) await this.e2eRunnerService.releaseQaStackLease(run.id);
    return { containerCleaned, schemaCleaned, collectedLogs };
  }

  private async reconcileFlakyRetryOutcome(retryRun: TestRunRecord): Promise<number | null> {
    if (!retryRun.parentRunId) return null;
    const parentCtx = await this.loadRunAndTenant(Number(retryRun.parentRunId)).catch(() => null);
    if (!parentCtx) return null;
    const { run: parentRun, tenant } = parentCtx;

    const resultRepo = await this.metadataStore.getRepo(tenant, TEST_CASE_RESULTS_COLLECTION);
    const retryResults = ((await resultRepo.find({ filter: { runId: Number(retryRun.id) } })) as Model[]).map(
      (m) => m.toJSON() as TestCaseResultRecord,
    );
    const passedCaseIds = new Set<number>();
    const passedCaseCodes = new Set<string>();
    for (const r of retryResults) {
      if (
        (r.status === 'passed' || r.status === 'flaky') &&
        r.diffReport?.matched !== false &&
        retryRun.verdict !== 'error'
      ) {
        if (Number(r.caseId) > 0) passedCaseIds.add(Number(r.caseId));
        if (r.caseCode) passedCaseCodes.add(r.caseCode);
      }
    }

    if (passedCaseIds.size > 0 || passedCaseCodes.size > 0) {
      const parentResultModels = (await resultRepo.find({
        filter: { runId: Number(parentRun.id) },
        sort: ['id'],
      })) as Model[];

      const updatedStatuses: EvaluatedCase[] = [];
      const executedCaseIds = new Set<number>();
      for (const pm of parentResultModels) {
        const prec = pm.toJSON() as TestCaseResultRecord;
        if (prec.status !== 'skipped' && Number(prec.caseId) > 0) {
          executedCaseIds.add(Number(prec.caseId));
        }
        const recovered =
          prec.status === 'failed' && (passedCaseIds.has(Number(prec.caseId)) || passedCaseCodes.has(prec.caseCode));
        if (recovered) {
          const priorHistory: PreviousAttemptSummary[] = Array.isArray(prec.previousAttempts)
            ? [...prec.previousAttempts]
            : [];
          priorHistory.push({
            attempt: Math.max(1, Number(prec.attempt || 1)),
            runId: parentRun.id,
            status: 'failed',
            durationMs: Number(prec.durationMs || 0),
            errorMessage: prec.errorMessage ?? null,
            stackTrace: prec.stackTrace ?? null,
          });
          await pm.update({
            status: 'flaky',
            previousAttempts: priorHistory,
          });
          updatedStatuses.push({ status: 'flaky', durationMs: Number(prec.durationMs || 0) });
        } else {
          updatedStatuses.push({
            status: prec.status,
            durationMs: Number(prec.durationMs || 0),
            hasBaselineDiff: prec.diffReport?.matched === false,
          });
        }
      }

      const startedAtMs = parentRun.startedAt ? new Date(parentRun.startedAt).getTime() : Date.now();
      const { summary, verdict, reasonCode } = summarizeCaseStatuses(updatedStatuses, startedAtMs, {
        requiredCaseIds: parentRun.frozenManifest?.requiredCaseIds,
        executedNonSkippedCaseIds: executedCaseIds,
      });
      await this.updateRunRecord(parentCtx, {
        verdict: parentRun.errorMessage ? 'error' : verdict,
        verdictReasonCode: parentRun.errorMessage ? parentRun.verdictReasonCode ?? 'RUNNER_ERROR' : reasonCode,
        summaryMetrics: summary,
      });
    }

    const parentSnapshot = isPlainRecord(parentRun.environmentSnapshot) ? parentRun.environmentSnapshot : {};
    await this.updateRunRecord(parentCtx, {
      environmentSnapshot: { ...parentSnapshot, flakyRetryPending: false, flakyRetryRunId: retryRun.id },
    });
    if (parentRun.parentRunId) {
      return this.reconcileFlakyRetryOutcome(parentCtx.runModel.toJSON() as TestRunRecord);
    }
    return Number(parentRun.id);
  }

  private async runEvaluateDiffStage(runId: number): Promise<Record<string, unknown>> {
    const runCtx = await this.loadRunAndTenant(runId);
    const { runModel, run, tenant } = runCtx;
    const kind: TestRunKind = run.runKind || 'test_suite';
    if (kind !== 'test_suite') {
      return { runId, skippedForRunKind: kind };
    }

    if (run.frozenManifest?.qaStackBinding) await this.e2eRunnerService.renewQaStackLease(run.id);
    await this.updateRunRecord(runCtx, { stage: 'evaluating_diff', pendingJobId: null });

    if (run.frozenManifest?.catalogDigest) await this.resolveActiveCatalogForRun(run, tenant);
    const dsRepo = await this.metadataStore.getRepo(tenant, TEST_DATASETS_COLLECTION);
    const caseRepo = await this.metadataStore.getRepo(tenant, TEST_CASES_COLLECTION);
    const datasetModels = (await dsRepo.find({
      filter: { tenantId: tenant.id },
    })) as Model[];
    const datasetById = new Map<number, TestDatasetRecord>(
      datasetModels.map((m) => {
        const d = m.toJSON() as TestDatasetRecord;
        return [d.id, d];
      }),
    );

    const caseModels = (await caseRepo.find({
      filter: { tenantId: tenant.id },
    })) as Model[];
    const caseById = new Map<number, TestCaseRecord>(
      caseModels.map((m) => {
        const c = m.toJSON() as TestCaseRecord;
        return [c.id, c];
      }),
    );

    const resultRepo = await this.metadataStore.getRepo(tenant, TEST_CASE_RESULTS_COLLECTION);
    const resultModels = (await resultRepo.find({
      filter: { runId: run.id },
      sort: ['id'],
    })) as Model[];

    const finalStatuses: EvaluatedCase[] = [];
    const failedCaseIds: number[] = [];
    const executedNonSkippedCaseIds = new Set<number>();
    let missingEvidenceCount = 0;

    const effectiveSchema = run.ephemeralSchemaName || tenant.postgresSchema;
    const canCaptureDb = Boolean(run.ephemeralSchemaName || tenant.schemaInitialized);

    try {
      for (const rModel of resultModels) {
        const rec = rModel.toJSON() as TestCaseResultRecord;
        const caseSpec = rec.caseId > 0 ? caseById.get(rec.caseId) : undefined;
        const dataset = rec.datasetId ? datasetById.get(rec.datasetId) : undefined;
        const existingUiMismatches: DiffMismatchItem[] = (rec.diffReport?.mismatches ?? []).filter(
          (m) => m.layer === 'ui',
        );

        for (const assertion of rec.artifacts?.uiAssertions ?? []) {
          if (!assertion.passed)
            existingUiMismatches.push({
              layer: 'ui',
              path: assertion.path,
              reason: 'value_mismatch',
              expected: assertion.expected ?? true,
              actual: assertion.actual ?? false,
            });
        }
        for (const step of rec.artifacts?.steps ?? []) {
          if (step.passed === false)
            existingUiMismatches.push({
              layer: 'ui',
              path: step.name,
              reason: 'value_mismatch',
              expected: true,
              actual: step.errorMessage ?? false,
            });
        }
        let actualDbState: Record<string, Array<Record<string, unknown>>> | null = rec.actualDbState ?? null;
        if (
          !actualDbState &&
          canCaptureDb &&
          Array.isArray(dataset?.expectedDbState) &&
          dataset.expectedDbState.length > 0
        ) {
          actualDbState = await this.tenantSchemaService.captureActualDbState(
            tenant,
            dataset.expectedDbState,
            effectiveSchema,
          );
        }

        // Verify required evidence layers when case did not hard-fail before producing output
        const requiredLayers = new Set<'output' | 'database' | 'ui'>(caseSpec?.requiredLayers ?? []);
        if (dataset?.expectedOutput != null) requiredLayers.add('output');
        if (Array.isArray(dataset?.expectedDbState) && dataset.expectedDbState.length > 0) {
          requiredLayers.add('database');
        }

        if (rec.status === 'skipped') {
          finalStatuses.push({ status: 'skipped', durationMs: rec.durationMs || 0 });
          continue;
        }

        const missingLayers =
          rec.status === 'failed'
            ? []
            : [...requiredLayers].filter((layer) => {
                if (layer === 'output') return rec.actualOutput == null;
                if (layer === 'database') return !actualDbState;
                return !hasUiEvidence(rec.artifacts);
              });
        if (missingLayers.length) missingEvidenceCount += 1;

        const diffReport = evaluateMultiLayerDiff({
          expectedOutput: dataset?.expectedOutput,
          actualOutput: rec.actualOutput,
          expectedDbState: dataset?.expectedDbState,
          actualDbState,
          uiMismatches: existingUiMismatches,
          diffRules: dataset?.diffRules,
        });

        // Preserve retry history independently of the baseline comparison. An approval must never mask a flaky run.
        let finalStatus: TestCaseResultStatus;
        if (rec.status === 'failed' || existingUiMismatches.length || missingLayers.length) {
          finalStatus = 'failed';
        } else if (rec.status === 'flaky') {
          finalStatus = 'flaky';
        } else {
          finalStatus = diffReport.matched ? 'passed' : 'diff_mismatch';
        }

        await rModel.update({
          status: finalStatus,
          ...(missingLayers.length ? { errorMessage: 'MISSING_LAYER_EVIDENCE: ' + missingLayers.join(', ') } : {}),
          actualDbState,
          diffReport,
        });
        if (rec.caseId > 0) {
          executedNonSkippedCaseIds.add(rec.caseId);
        }
        if (finalStatus === 'failed' && rec.caseId > 0) {
          failedCaseIds.push(rec.caseId);
        }
        finalStatuses.push({
          status: finalStatus,
          durationMs: rec.durationMs || 0,
          hasBaselineDiff: !diffReport.matched,
        });
      }
    } finally {
      // Collect evidence logs first, then clean up runner + ephemeral schema, then release QA stack lease!
      await this.cleanupRunResources(runCtx);
    }

    const refreshedCtx = await this.loadRunAndTenant(run.id);
    const latestRun = refreshedCtx.run;
    const requiredCaseIds = latestRun.frozenManifest?.requiredCaseIds ?? [];

    const startedAtMs = latestRun.startedAt ? new Date(latestRun.startedAt).getTime() : Date.now();
    const { summary, verdict, reasonCode } = summarizeCaseStatuses(finalStatuses, startedAtMs, {
      requiredCaseIds,
      executedNonSkippedCaseIds,
      missingEvidenceCount,
    });

    let finalVerdict: TestRunVerdict = verdict;
    let finalReasonCode: TestVerdictReasonCode = reasonCode;
    let effectiveErrorMessage: string | null = latestRun.errorMessage ?? null;

    if (latestRun.errorMessage) {
      finalVerdict = 'error';
      if (latestRun.errorMessage.includes('SYNTHETIC_RESULTS_FORBIDDEN')) {
        finalReasonCode = 'SYNTHETIC_RESULTS_FORBIDDEN';
      } else if (latestRun.errorMessage.includes('REPORT_PARSE_ERROR')) {
        finalReasonCode = 'REPORT_PARSE_ERROR';
      } else {
        finalReasonCode = latestRun.verdictReasonCode ?? 'RUNNER_ERROR';
      }
    } else if (finalVerdict === 'error' && !effectiveErrorMessage) {
      if (finalReasonCode === 'EMPTY_RUN') {
        effectiveErrorMessage = 'EMPTY_RUN: Test run completed with zero executed test cases';
      } else if (finalReasonCode === 'ALL_CASES_SKIPPED') {
        effectiveErrorMessage = 'ALL_CASES_SKIPPED: Every test case in the report was skipped';
      } else if (finalReasonCode === 'MISSING_REQUIRED_CASES') {
        const missingIds = requiredCaseIds.filter((id) => !executedNonSkippedCaseIds.has(id));
        effectiveErrorMessage = `MISSING_REQUIRED_CASES: Missing or skipped ${
          missingIds.length
        } required test case(s) [${missingIds.join(', ')}]`;
      } else if (finalReasonCode === 'MISSING_LAYER_EVIDENCE') {
        effectiveErrorMessage = `MISSING_LAYER_EVIDENCE: ${missingEvidenceCount} case(s) omitted required API, DB or UI evidence`;
      }
    }

    const maxFlakyRetries = Math.max(0, Number(tenant.flakyAutoRetryCount ?? 0));
    let scheduleFlakyRetryCaseIds: number[] | null = null;
    let retryUnsupportedReason: string | null = null;

    if (
      finalVerdict === 'failed' &&
      summary.diffMismatch === 0 &&
      Number(latestRun.retryAttempt ?? 0) < maxFlakyRetries &&
      failedCaseIds.length > 0
    ) {
      const suiteRepo = await this.metadataStore.getRepo(tenant, TEST_SUITES_COLLECTION);
      const failedCaseModels = [...new Set(failedCaseIds)]
        .map((id) => caseById.get(id))
        .filter((c): c is TestCaseRecord => Boolean(c));
      const suiteIds = [...new Set(failedCaseModels.map((c) => c.suiteId))];
      const suiteModels =
        suiteIds.length > 0
          ? ((await suiteRepo.find({
              filter: { id: { $in: suiteIds } },
            })) as Model[])
          : [];
      const suiteModeById = new Map<number, TestRunnerMode>(
        suiteModels.map((s) => [Number(s.get('id')), normalizeConnectorMode(String(s.get('runnerMode') || ''))]),
      );

      if (latestRun.frozenManifest?.externalLauncherBackend) {
        scheduleFlakyRetryCaseIds = failedCaseModels.map((c) => Number(c.id));
      } else {
        const passiveFailed = failedCaseModels.filter(
          (c) => normalizeConnectorMode(c.runnerMode || suiteModeById.get(c.suiteId)) === 'webhook_ingest',
        );
        const dispatchableCaseIds = failedCaseModels
          .filter((c) => normalizeConnectorMode(c.runnerMode || suiteModeById.get(c.suiteId)) !== 'webhook_ingest')
          .map((c) => Number(c.id));

        if (passiveFailed.length > 0 && !tenant.runnerWebhookUrl) {
          retryUnsupportedReason =
            'External passive CI cases failed without an outbound retry webhook; manual CI re-run required';
        } else if (dispatchableCaseIds.length > 0) {
          scheduleFlakyRetryCaseIds = dispatchableCaseIds;
        }
      }
    }

    const nextSnap: Record<string, unknown> = {
      ...(isPlainRecord(latestRun.environmentSnapshot) ? latestRun.environmentSnapshot : {}),
      ...(scheduleFlakyRetryCaseIds ? { flakyRetryPending: true } : {}),
      ...(retryUnsupportedReason ? { retryUnsupported: true, retryUnsupportedReason } : {}),
    };

    await this.updateRunRecord(refreshedCtx, {
      stage: 'completed',
      verdict: finalVerdict,
      verdictReasonCode: finalReasonCode,
      errorMessage: effectiveErrorMessage,
      summaryMetrics: summary,
      pendingJobId: null,
      environmentSnapshot: nextSnap,
      finishedAt: new Date().toISOString(),
      durationMs: summary.durationMs,
    });

    const completedRun = refreshedCtx.runModel.toJSON() as TestRunRecord;

    if (completedRun.parentRunId && !scheduleFlakyRetryCaseIds) {
      const parentRunId = await this.reconcileFlakyRetryOutcome(completedRun);
      return {
        runId,
        verdict: finalVerdict,
        verdictReasonCode: finalReasonCode,
        summary,
        ...(parentRunId ? { notifyCompletedRunId: parentRunId } : {}),
      };
    }

    if (scheduleFlakyRetryCaseIds) {
      return {
        runId,
        verdict: finalVerdict,
        verdictReasonCode: finalReasonCode,
        summary,
        scheduleFlakyRetryCaseIds,
      };
    }

    return {
      runId,
      verdict: finalVerdict,
      verdictReasonCode: finalReasonCode,
      summary,
      notifyCompletedRunId: completedRun.id,
    };
  }

  private async enqueueScheduledFlakyRetry(parentRunId: number, caseIds: number[]): Promise<void> {
    const parentCtx = await this.loadRunAndTenant(parentRunId);
    const { run, tenant } = parentCtx;
    const snapshot = isPlainRecord(run.environmentSnapshot) ? run.environmentSnapshot : {};
    await this.enqueueRun({
      tenantId: tenant.id,
      suiteId: run.suiteId ?? null,
      onlyCaseIds: caseIds,
      triggerSource: 'rerun_failed',
      triggeredByUser: 'flaky-guard',
      pipelineId: run.frozenManifest?.pipelineId ?? null,
      gitRepositoryId: run.gitRepositoryId ?? null,
      gitBranch: run.gitBranch ?? null,
      gitTargetBranch: run.gitTargetBranch ?? null,
      gitBaseSha: run.gitBaseSha ?? null,
      gitCommitSha: run.gitCommitSha ?? null,
      mrIid: run.mrIid ?? null,
      buildRunId: run.frozenManifest?.buildRunId ?? null,
      resolvedImageTag: typeof snapshot.resolvedImageTag === 'string' ? snapshot.resolvedImageTag : null,
      imageTagEnvName: typeof snapshot.imageTagEnvName === 'string' ? snapshot.imageTagEnvName : null,
      expectedServiceImages: run.frozenManifest?.expectedServiceImages ?? null,
      qaStackBinding: run.frozenManifest?.qaStackBinding ?? null,
      requireScopedToken: run.frozenManifest?.requireScopedToken,
      externalLauncherBackend: run.frozenManifest?.externalLauncherBackend ?? null,
      externalLauncherContext: run.frozenManifest?.externalLauncherContext ?? null,
      retryAttempt: Number(run.retryAttempt ?? 0) + 1,
      parentRunId: run.id,
      cancelSuperseded: false,
    });
  }

  private async finalizePostEvalOutcome(runId: number, payload: Record<string, unknown>): Promise<void> {
    if (Array.isArray(payload.scheduleFlakyRetryCaseIds) && payload.scheduleFlakyRetryCaseIds.length > 0) {
      await this.enqueueScheduledFlakyRetry(runId, payload.scheduleFlakyRetryCaseIds as number[]);
      return;
    }
    if (typeof payload.notifyCompletedRunId === 'number') {
      await this.emitCompletedById(payload.notifyCompletedRunId);
    }
  }

  async executeStageSync(
    role: StageRole,
    runId: number,
    meta: { workflowId?: number; executionId?: number },
  ): Promise<{ failed: boolean; payload: Record<string, unknown> }> {
    try {
      if (role === 'prepare') {
        return { failed: false, payload: await this.runPrepareStage(runId, meta) };
      }
      if (role === 'dispatch') {
        const res = await this.runDispatchStage(runId, {});
        return { failed: false, payload: res.payload };
      }
      if (role === 'evaluate') {
        const payload = await this.runEvaluateDiffStage(runId);
        await this.finalizePostEvalOutcome(runId, payload);
        return { failed: false, payload };
      }
      await this.runPrepareStage(runId, meta);
      const disp = await this.runDispatchStage(runId, {});
      if (disp.waitingExternal) {
        return { failed: false, payload: disp.payload };
      }
      const evalPayload = await this.runEvaluateDiffStage(runId);
      await this.finalizePostEvalOutcome(runId, evalPayload);
      return { failed: false, payload: evalPayload };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const code = this.extractReasonCodeFromError(error);
      await this.markRunFailed(runId, msg, { reasonCode: code });
      return { failed: true, payload: { runId, error: msg, verdictReasonCode: code } };
    }
  }

  async executeStageAsync(
    role: StageRole,
    runId: number,
    meta: { workflowId?: number; executionId?: number; jobId: number; signal?: AbortSignal },
  ): Promise<void> {
    try {
      if (role === 'prepare') {
        const payload = await this.runPrepareStage(runId, meta);
        await this.settleJobExclusively(meta.jobId, JOB_STATUS.RESOLVED, payload);
        return;
      }
      if (role === 'dispatch') {
        const res = await this.runDispatchStage(runId, { jobId: meta.jobId, signal: meta.signal });
        if (!res.waitingExternal) {
          await this.settleJobExclusively(meta.jobId, JOB_STATUS.RESOLVED, res.payload);
        }
        return;
      }
      if (role === 'evaluate') {
        const payload = await this.runEvaluateDiffStage(runId);
        await this.settleJobExclusively(meta.jobId, JOB_STATUS.RESOLVED, payload);
        await this.finalizePostEvalOutcome(runId, payload);
        return;
      }
      await this.runPrepareStage(runId, meta);
      const disp = await this.runDispatchStage(runId, { jobId: meta.jobId, signal: meta.signal });
      if (!disp.waitingExternal) {
        const evalPayload = await this.runEvaluateDiffStage(runId);
        await this.settleJobExclusively(meta.jobId, JOB_STATUS.RESOLVED, evalPayload);
        await this.finalizePostEvalOutcome(runId, evalPayload);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const code = this.extractReasonCodeFromError(error);
      await this.markRunFailed(runId, msg, { skipEmit: true, reasonCode: code });
      await this.settleJobExclusively(meta.jobId, JOB_STATUS.FAILED, { runId, error: msg, verdictReasonCode: code });
      await this.notifyFailedRun(runId);
    }
  }

  private async notifyFailedRun(runId: number) {
    const run = await this.getRunById(runId);
    const rootId = run?.parentRunId ? await this.reconcileFlakyRetryOutcome(run) : null;
    await this.emitCompletedById(rootId ?? runId);
  }

  private extractReasonCodeFromError(error: unknown): TestVerdictReasonCode {
    if (error instanceof QaStackEnvironmentError) {
      return error.reasonCode;
    }
    if (error instanceof ReportParseError) {
      return 'REPORT_PARSE_ERROR';
    }
    if (error && typeof error === 'object' && 'reasonCode' in error) {
      const rc = (error as { reasonCode?: unknown }).reasonCode;
      if (typeof rc === 'string') return rc as TestVerdictReasonCode;
    }
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('TENANT_STORE_UNAVAILABLE')) return 'TENANT_STORE_UNAVAILABLE';
    if (msg.includes('QA_IMAGE_MISMATCH')) return 'QA_IMAGE_MISMATCH';
    if (msg.includes('QA_STACK_UNHEALTHY')) return 'QA_STACK_UNHEALTHY';
    return 'RUNNER_ERROR';
  }

  private async markRunFailed(
    runId: number,
    errorMessage: string,
    options: { skipEmit?: boolean; reasonCode?: TestVerdictReasonCode } = {},
  ): Promise<void> {
    const runCtx = await this.loadRunAndTenant(runId).catch(() => null);
    if (!runCtx) return;

    await this.cleanupRunResources(runCtx).catch(() => undefined);

    const refreshed = await this.loadRunAndTenant(runId).catch(() => runCtx);
    const { run } = refreshed;

    const startedAt = run.startedAt ? new Date(run.startedAt).getTime() : Date.now();
    await this.updateRunRecord(refreshed, {
      stage: 'completed',
      verdict: 'error',
      verdictReasonCode: options.reasonCode ?? 'RUNNER_ERROR',
      errorMessage,
      pendingJobId: null,
      finishedAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt),
    });

    if (!options.skipEmit) {
      await this.notifyFailedRun(runId);
    }
  }

  async cancelRun(runId: number, reason = 'Canceled by user or superseded commit'): Promise<TestRunRecord | null> {
    const runCtx = await this.loadRunAndTenant(runId).catch(() => null);
    if (!runCtx) return null;
    if (runCtx.run.stage === 'completed') {
      const snapshot = runCtx.run.environmentSnapshot;
      if (isPlainRecord(snapshot) && snapshot.flakyRetryPending) {
        const repo = await this.metadataStore.getRepo(runCtx.tenant, TEST_RUNS_COLLECTION);
        const child = await repo.findOne({
          filter: { tenantId: runCtx.tenant.id, parentRunId: runId, triggeredByUser: 'flaky-guard' },
          sort: ['-id'],
        });
        if (child) await this.cancelRun(Number(child.get('id')), reason);
      }
      return runCtx.run;
    }

    await this.cleanupRunResources(runCtx).catch(() => undefined);
    const refreshed = await this.loadRunAndTenant(runId).catch(() => runCtx);
    const { runModel, run, tenant } = refreshed;

    const staleJobId = run.pendingJobId;
    const startedAt = run.startedAt ? new Date(run.startedAt).getTime() : Date.now();
    await this.updateRunRecord(refreshed, {
      stage: 'completed',
      verdict: 'canceled',
      verdictReasonCode: 'CANCELED',
      errorMessage: reason,
      pendingJobId: null,
      finishedAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedAt),
    });

    if (staleJobId) {
      await this.settleJobExclusively(staleJobId, JOB_STATUS.CANCELED, {
        runId: run.id,
        canceledReason: reason,
      });
    }

    const updated = runModel.toJSON() as TestRunRecord;
    if (run.parentRunId) await this.notifyFailedRun(runId);
    else await this.emitRunCompleted(updated, tenant);
    return updated;
  }

  async saveAiTriageSummary(runId: number, summary: AITriageSummary): Promise<TestRunRecord> {
    const runCtx = await this.loadRunAndTenant(runId);
    await this.updateRunRecord(runCtx, { aiTriageSummary: summary });
    return runCtx.runModel.toJSON() as TestRunRecord;
  }

  computeRunDiffHash(results: TestCaseResultRecord[]): string {
    const mismatches = results
      .filter((r) => r.status === 'diff_mismatch')
      .map((r) => ({
        caseId: r.caseId,
        caseCode: r.caseCode,
        datasetId: r.datasetId ?? null,
        diffReport: r.diffReport ?? null,
      }));
    return computePayloadSha256(mismatches);
  }

  private assertBaselineCurrent(dataset: TestDatasetRecord, run: TestRunRecord): void {
    const id = String(dataset.id);
    if (
      Number(dataset.baselineVersion ?? 1) !== Number(run.frozenManifest?.datasetBaselineVersions?.[id]) ||
      baselineDigest(dataset) !== run.frozenManifest?.datasetBaselineDigests?.[id]
    ) {
      throw new BaselineApprovalError(
        'BASELINE_VERSION_STALE',
        `Baseline for dataset #${id} no longer matches run #${run.id}. Start a new run.`,
      );
    }
  }

  async acceptSingleCaseBaseline(params: {
    tenant: TestTenantRecord;
    resultId: number;
    approvedBy: string;
    approvedByUserId?: number | null;
  }): Promise<TestDatasetRecord> {
    const resRepo = await this.metadataStore.getRepo(params.tenant, TEST_CASE_RESULTS_COLLECTION);
    const resultModel = (await resRepo.findOne({ filterByTk: params.resultId })) as Model | null;
    if (!resultModel) {
      const err = new Error('Case result not found') as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    const result = resultModel.toJSON() as TestCaseResultRecord;
    if (result.status !== 'diff_mismatch') {
      throw new BaselineApprovalError(
        'BASELINE_NOT_PURE_DIFF',
        `Cannot accept baseline from case "${result.caseCode}" with status "${result.status}"; only pure diff_mismatch is eligible`,
      );
    }
    if (!result.datasetId) {
      const err = new Error('This test case has no linked dataset baseline to update') as Error & { status?: number };
      err.status = 400;
      throw err;
    }

    const parentRun = await this.getRunById(result.runId);
    if (
      !parentRun ||
      Number(parentRun.tenantId) !== Number(params.tenant.id) ||
      parentRun.frozenManifest?.pipelineId ||
      parentRun.verdict !== 'diff_mismatch' ||
      parentRun.summaryMetrics?.flaky
    ) {
      throw new BaselineApprovalError('BASELINE_RUN_NOT_ELIGIBLE', 'Use the assigned CI approval for a gated run');
    }
    const db = await this.metadataStore.getTenantDb(params.tenant);
    return db.sequelize.transaction(async (transaction) => {
      const dsModel = await db.getModel(TEST_DATASETS_COLLECTION).findOne({
        where: { tenantId: params.tenant.id, id: result.datasetId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!dsModel) {
        const err = new Error('Linked dataset not found') as Error & { status?: number };
        err.status = 404;
        throw err;
      }
      const ds = dsModel.toJSON() as TestDatasetRecord;

      this.assertBaselineCurrent(ds, parentRun);

      const updatedDbSpecs =
        Array.isArray(ds.expectedDbState) && isPlainRecord(result.actualDbState)
          ? ds.expectedDbState.map((spec) => ({
              ...spec,
              expectedRows: Array.isArray(result.actualDbState?.[spec.table])
                ? result.actualDbState[spec.table]
                : spec.expectedRows,
            }))
          : ds.expectedDbState;

      const newExpectedOutput =
        result.actualOutput !== null && result.actualOutput !== undefined ? result.actualOutput : ds.expectedOutput;
      const nextVersion = Number(ds.baselineVersion || 1) + 1;
      const nowIso = new Date().toISOString();
      const diffHash = computePayloadSha256(result.diffReport ?? {});

      const revRepo = await this.metadataStore.getRepo(params.tenant, TEST_DATASET_REVISIONS_COLLECTION);
      await revRepo.create({
        transaction,
        values: {
          tenantId: params.tenant.id,
          datasetId: ds.id,
          baselineVersion: nextVersion,
          runId: result.runId,
          resultId: result.id,
          gitCommitSha: parentRun?.gitCommitSha ?? null,
          originalDiffHash: diffHash,
          previousExpectedOutput: ds.expectedOutput ?? null,
          newExpectedOutput: newExpectedOutput ?? null,
          previousExpectedDbState: ds.expectedDbState ?? null,
          newExpectedDbState: updatedDbSpecs ?? null,
          approvedBy: params.approvedBy,
          approvedByUserId: params.approvedByUserId ?? null,
          approvedAt: nowIso,
        },
      });

      await dsModel.update(
        {
          expectedOutput: newExpectedOutput,
          expectedDbState: updatedDbSpecs,
          baselineVersion: nextVersion,
          lastApprovedBy: params.approvedBy,
          lastApprovedAt: nowIso,
        },
        approvalWriteOptions(transaction),
      );

      return dsModel.toJSON() as TestDatasetRecord;
    });
  }

  async approveAllRunBaselines(
    runId: number,
    approvedBy: string,
    options?: {
      approvedByUserId?: number | null;
      expectedCommitSha?: string | null;
      gateRunId?: number;
    },
  ): Promise<{
    updatedDatasets: number;
    approvedBaselineVersions: Record<string, number>;
    originalDiffHash: string;
    run: TestRunRecord;
  }> {
    const runCtx = await this.loadRunAndTenant(runId);
    const { runModel, run, tenant } = runCtx;

    if (run.frozenManifest?.pipelineId && !options?.gateRunId) {
      throw new BaselineApprovalError('BASELINE_GATE_REQUIRED', 'Use the assigned CI approval for this run');
    }
    if (run.stage !== 'completed' || run.verdict !== 'diff_mismatch') {
      throw new BaselineApprovalError(
        'BASELINE_NOT_PURE_DIFF',
        `Baseline approval requires completed run with verdict="diff_mismatch", got stage="${run.stage}" verdict="${
          run.verdict
        }" (${String(run.verdictReasonCode || '')})`,
      );
    }
    if (
      options?.expectedCommitSha &&
      run.gitCommitSha &&
      options.expectedCommitSha.trim() !== run.gitCommitSha.trim()
    ) {
      throw new BaselineApprovalError(
        'BASELINE_SHA_MISMATCH',
        `Run #${run.id} commitSha "${run.gitCommitSha}" does not match expected "${options.expectedCommitSha}"`,
      );
    }
    if ((run.summaryMetrics?.flaky ?? 0) > 0) {
      throw new BaselineApprovalError(
        'BASELINE_FLAKY_RUN_REJECTED',
        `Run #${run.id} contains flaky retries; a clean full run on the same build is required`,
      );
    }

    const resultRepo = await this.metadataStore.getRepo(tenant, TEST_CASE_RESULTS_COLLECTION);
    const revRepo = await this.metadataStore.getRepo(tenant, TEST_DATASET_REVISIONS_COLLECTION);

    const resultModels = (await resultRepo.find({
      filter: { runId: run.id },
      sort: ['id'],
    })) as Model[];
    const allResults = resultModels.map((m) => m.toJSON() as TestCaseResultRecord);

    if (allResults.some((r) => r.status === 'failed')) {
      throw new BaselineApprovalError(
        'BASELINE_HAS_HARD_FAILURE',
        `Run #${run.id} has failed test assertions and cannot be approved as a baseline update`,
      );
    }

    const mismatchResults = allResults.filter((r) => r.status === 'diff_mismatch' && Boolean(r.datasetId));
    if (mismatchResults.length === 0) {
      throw new BaselineApprovalError(
        'BASELINE_EMPTY_DIFF',
        `Run #${run.id} has no dataset-backed diff_mismatch results to approve`,
      );
    }

    const db = await this.metadataStore.getTenantDb(tenant);
    return db.sequelize.transaction(async (transaction) => {
      const frozenVersions = run.frozenManifest?.datasetBaselineVersions ?? {};
      const lockedDatasets = new Map<number, Model>();
      const changes = new Map<number, TestCaseResultRecord>();
      for (const item of mismatchResults) {
        const id = Number(item.datasetId);
        const existing = changes.get(id);
        if (
          existing &&
          computePayloadSha256([existing.actualOutput, existing.actualDbState]) !==
            computePayloadSha256([item.actualOutput, item.actualDbState])
        ) {
          throw new BaselineApprovalError('BASELINE_CONFLICT', `Dataset #${id} has inconsistent proposed values`);
        }
        changes.set(id, item);
      }
      // A stable row-lock order keeps concurrent approvals from deadlocking across shared datasets.
      const datasetIds = new Set([...changes.keys(), ...Object.keys(frozenVersions).map(Number)]);
      for (const id of [...datasetIds].sort((left, right) => left - right)) {
        const dataset = await db.getModel(TEST_DATASETS_COLLECTION).findOne({
          where: { id, tenantId: tenant.id },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!dataset) throw new BaselineApprovalError('BASELINE_DATASET_MISSING', `Missing dataset #${id}`);
        this.assertBaselineCurrent(dataset.toJSON() as TestDatasetRecord, run);
        if (changes.has(id)) lockedDatasets.set(id, dataset);
      }

      const originalDiffHash = this.computeRunDiffHash(allResults);
      const approvedBaselineVersions: Record<string, number> = {};
      const approvedBaselineDigests: Record<string, string> = {};
      const nowIso = new Date().toISOString();
      let updatedDatasets = 0;

      for (const [id, dsModel] of lockedDatasets) {
        const rec = changes.get(id);
        if (!rec) throw new BaselineApprovalError('BASELINE_CONFLICT', `Missing change for dataset #${id}`);
        const ds = dsModel.toJSON() as TestDatasetRecord;
        const updatedDbSpecs =
          Array.isArray(ds.expectedDbState) && isPlainRecord(rec.actualDbState)
            ? ds.expectedDbState.map((spec) => ({
                ...spec,
                expectedRows: Array.isArray(rec.actualDbState?.[spec.table])
                  ? rec.actualDbState[spec.table]
                  : spec.expectedRows,
              }))
            : ds.expectedDbState;
        const newExpectedOutput =
          rec.actualOutput !== null && rec.actualOutput !== undefined ? rec.actualOutput : ds.expectedOutput;
        const nextVersion = Number(ds.baselineVersion || 1) + 1;

        await revRepo.create({
          transaction,
          values: {
            tenantId: tenant.id,
            datasetId: ds.id,
            baselineVersion: nextVersion,
            runId: run.id,
            resultId: rec.id,
            gitCommitSha: run.gitCommitSha ?? null,
            originalDiffHash,
            previousExpectedOutput: ds.expectedOutput ?? null,
            newExpectedOutput: newExpectedOutput ?? null,
            previousExpectedDbState: ds.expectedDbState ?? null,
            newExpectedDbState: updatedDbSpecs ?? null,
            approvedBy,
            approvedByUserId: options?.approvedByUserId ?? null,
            approvedAt: nowIso,
          },
        });

        await dsModel.update(
          {
            expectedOutput: newExpectedOutput,
            expectedDbState: updatedDbSpecs,
            baselineVersion: nextVersion,
            lastApprovedBy: approvedBy,
            lastApprovedAt: nowIso,
          },
          approvalWriteOptions(transaction),
        );
        approvedBaselineVersions[String(ds.id)] = nextVersion;
        approvedBaselineDigests[String(ds.id)] = baselineDigest(dsModel.toJSON() as TestDatasetRecord);
        updatedDatasets += 1;
      }

      // Keep testRuns.verdict = 'diff_mismatch' immutable as historical test evidence, while recording approval metadata separately!
      const snap = isPlainRecord(run.environmentSnapshot) ? { ...run.environmentSnapshot } : {};
      snap.baselineApproval = {
        state: 'approved',
        gateRunId: options?.gateRunId ?? null,
        approvedBy,
        approvedByUserId: options?.approvedByUserId ?? null,
        approvedAt: nowIso,
        updatedDatasets,
        approvedBaselineVersions,
        approvedBaselineDigests,
        originalDiffHash,
      };

      await runModel.update({ environmentSnapshot: snap }, { transaction });

      const refreshed = runModel.toJSON() as TestRunRecord;
      return {
        updatedDatasets,
        approvedBaselineVersions,
        originalDiffHash,
        run: refreshed,
      };
    });
  }

  private async ensureAutoDiscoveredCase(params: {
    tenant: TestTenantRecord;
    incoming: ExternalIngestCasePayload;
    transaction: Transaction;
    suiteByKey: Map<string, TestSuiteRecord>;
    suiteById: Map<number, TestSuiteRecord>;
    caseByCode: Map<string, TestCaseRecord>;
  }): Promise<{ matchedCase: TestCaseRecord; suite: TestSuiteRecord }> {
    const suiteRepo = await this.metadataStore.getRepo(params.tenant, TEST_SUITES_COLLECTION);
    const caseRepo = await this.metadataStore.getRepo(params.tenant, TEST_CASES_COLLECTION);
    const rawSuiteKey = sanitizeKeySegment(params.incoming.suiteKey || '') || AUTO_DISCOVERED_SUITE_KEY;
    let suite = params.suiteByKey.get(rawSuiteKey);
    if (!suite) {
      const suiteKind: TestSuiteKind = params.incoming.suiteKind || 'unit';
      const createdSuite = (await suiteRepo.create({
        transaction: params.transaction,
        values: {
          tenantId: params.tenant.id,
          key: rawSuiteKey,
          name:
            params.incoming.suiteName ||
            (rawSuiteKey === AUTO_DISCOVERED_SUITE_KEY ? 'CI Auto-Discovered Suite' : rawSuiteKey),
          kind: suiteKind,
          runnerMode: 'webhook_ingest',
          gitFilePath: params.incoming.filePath ?? null,
          tags: ['ci-auto'],
          enabled: true,
        },
      })) as Model;
      suite = createdSuite.toJSON() as TestSuiteRecord;
      params.suiteByKey.set(suite.key, suite);
      params.suiteById.set(suite.id, suite);
    }

    const createdCase = (await caseRepo.create({
      transaction: params.transaction,
      values: {
        tenantId: params.tenant.id,
        suiteId: suite.id,
        code: params.incoming.caseCode.slice(0, 180),
        title: (params.incoming.caseTitle || params.incoming.caseCode).slice(0, 240),
        runnerMode: 'webhook_ingest',
        autoDiscovered: true,
        enabled: true,
        sortOrder: params.caseByCode.size + 1,
      },
    })) as Model;
    const matchedCase = createdCase.toJSON() as TestCaseRecord;
    params.caseByCode.set(matchedCase.code, matchedCase);
    return { matchedCase, suite };
  }

  async ingestExternalResults(
    payload: ExternalIngestRunPayload,
    options: { waitDownstream?: boolean } = {},
  ): Promise<TestRunRecord> {
    const waitDownstream = options.waitDownstream !== false;
    const result = await this.runWithLock(`test-manager:ingest:${payload.runId}`, 60_000, () =>
      this.acceptReport(payload, waitDownstream),
    );
    if (!result) throw new CallbackConflictError('CALLBACK_BUSY', 'A different report is being processed. Retry.');
    return result;
  }

  private async acceptReport(payload: ExternalIngestRunPayload, waitDownstream: boolean): Promise<TestRunRecord> {
    const { tenant } = await this.loadRunAndTenant(payload.runId);
    const db = await this.metadataStore.getTenantDb(tenant);

    const normalized = normalizeExternalIngestPayload(payload);
    const effectiveRunnerError = payload.runnerError || normalized.runnerError;
    const outcome = await db.sequelize.transaction(async (transaction) => {
      const runModel = await db.getModel(TEST_RUNS_COLLECTION).findByPk(payload.runId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!runModel || Number(runModel.get('tenantId')) !== Number(tenant.id)) throw new Error('Run is unavailable');
      const run = runModel.toJSON() as TestRunRecord;
      const attempt = Math.max(1, Number(payload.attempt ?? Number(run.retryAttempt ?? 0) + 1));
      const effectiveGroupId = (payload.groupId || run.frozenManifest?.runnerGroups[0]?.groupId || 'default').trim();
      const groupFinished = (payload.groupFinished ?? payload.finished) !== false;
      const strict = run.frozenManifest?.requireScopedToken === true;
      const group = run.frozenManifest?.runnerGroups.find((item) => item.groupId === effectiveGroupId);
      if (
        strict &&
        (!group ||
          attempt !== Number(run.retryAttempt ?? 0) + 1 ||
          !payload.reportId?.trim() ||
          !Number.isSafeInteger(payload.sequence) ||
          typeof (payload.groupFinished ?? payload.finished) !== 'boolean')
      ) {
        throw new CallbackConflictError(
          'CALLBACK_INVALID_ENVELOPE',
          'Expected a scoped group, attempt, report ID, sequence and completion flag',
        );
      }
      const payloadSha256 = computePayloadSha256({
        sequence: payload.sequence,
        format: normalized.format,
        cases: normalized.cases,
        runnerError: effectiveRunnerError ?? null,
        groupFinished,
      });

      const existingReceipts: IngestReceiptRecord[] = Array.isArray(run.ingestReceipts) ? [...run.ingestReceipts] : [];

      // 1. Check idempotent replay BEFORE checking closed state so retried HTTP requests get 200 OK
      if (payload.reportId && payload.reportId.trim()) {
        const cleanReportId = payload.reportId.trim();
        const matchedReceipt = existingReceipts.find(
          (r) => r.groupId === effectiveGroupId && r.attempt === attempt && r.reportId === cleanReportId,
        );
        if (matchedReceipt) {
          if (matchedReceipt.payloadSha256 === payloadSha256) {
            return { run, allGroupsFinished: false };
          }
          throw new CallbackConflictError(
            'CALLBACK_REPORT_CONFLICT',
            `Conflicting payload submitted for reportId="${cleanReportId}" on run #${run.id} group="${effectiveGroupId}"`,
          );
        }
      }

      // 2. Reject late reports after run has already closed
      if (run.stage === 'completed' || run.verdict === 'canceled') {
        throw new CallbackConflictError(
          'CALLBACK_RUN_ALREADY_CLOSED',
          `Test run #${run.id} is already closed (stage="${run.stage}", verdict="${run.verdict}")`,
        );
      }

      // 3. Reject reports for a group that already closed or out-of-order sequence
      const groupReceipts = existingReceipts.filter((r) => r.groupId === effectiveGroupId && r.attempt === attempt);
      if (groupReceipts.some((r) => r.groupFinished)) {
        throw new CallbackConflictError(
          'CALLBACK_GROUP_ALREADY_FINISHED',
          `Runner group "${effectiveGroupId}" on run #${run.id} already sent its final report`,
        );
      }
      const maxPrevSeq = groupReceipts.reduce((acc, r) => Math.max(acc, Number(r.sequence || 0)), 0);
      const nextSequence =
        payload.sequence !== undefined && payload.sequence !== null ? Number(payload.sequence) : maxPrevSeq + 1;
      if (
        !Number.isSafeInteger(nextSequence) ||
        (strict ? nextSequence !== maxPrevSeq + 1 : nextSequence <= maxPrevSeq)
      ) {
        throw new CallbackConflictError(
          'CALLBACK_SEQUENCE_REGRESSION',
          `Callback sequence ${String(payload.sequence)} does not follow ${maxPrevSeq} for group "${effectiveGroupId}"`,
        );
      }

      if (strict && run.stage !== 'waiting_callback') {
        throw new CallbackConflictError('CALLBACK_RUN_NOT_READY', 'Run is not waiting for callbacks');
      }
      const allowAutoDiscover = Boolean(payload.autoDiscover ?? tenant.autoDiscoverCases);
      const caseRepo = await this.metadataStore.getRepo(tenant, TEST_CASES_COLLECTION);
      const suiteRepo = await this.metadataStore.getRepo(tenant, TEST_SUITES_COLLECTION);
      const resultRepo = await this.metadataStore.getRepo(tenant, TEST_CASE_RESULTS_COLLECTION);

      const caseModels = (await caseRepo.find({
        transaction,
        filter: { tenantId: tenant.id },
      })) as Model[];
      const caseByCode = new Map<string, TestCaseRecord>();
      for (const m of caseModels) {
        const c = m.toJSON() as TestCaseRecord;
        caseByCode.set(c.code, c);
      }

      const suiteModels = (await suiteRepo.find({
        transaction,
        filter: { tenantId: tenant.id },
      })) as Model[];
      const suiteById = new Map<number, TestSuiteRecord>();
      const suiteByKey = new Map<string, TestSuiteRecord>();
      for (const m of suiteModels) {
        const s = m.toJSON() as TestSuiteRecord;
        suiteById.set(s.id, s);
        suiteByKey.set(s.key, s);
      }

      for (const incoming of normalized.cases) {
        if (
          !incoming?.caseCode?.trim() ||
          (strict && !['passed', 'failed', 'skipped', 'flaky'].includes(String(incoming.status)))
        ) {
          throw new ReportParseError('A gated case must include a code and explicit outcome');
        }
        const uiAssertions = incoming.uiAssertions ?? incoming.artifacts?.uiAssertions;
        if (
          uiAssertions != null &&
          (!Array.isArray(uiAssertions) ||
            uiAssertions.some((a) => typeof a?.path !== 'string' || typeof a?.passed !== 'boolean'))
        )
          throw new ReportParseError('Invalid UI assertions');
        let matchedCase = caseByCode.get(incoming.caseCode);
        if (strict && matchedCase && !matchedCase.autoDiscovered && !group?.requiredCaseIds.includes(matchedCase.id)) {
          throw new CallbackConflictError('CALLBACK_CASE_OUTSIDE_GROUP', 'Case is outside the assigned group');
        }
        let suite = matchedCase ? suiteById.get(matchedCase.suiteId) : undefined;

        if (!matchedCase && allowAutoDiscover) {
          const discovered = await this.ensureAutoDiscoveredCase({
            tenant,
            incoming,
            transaction,
            suiteByKey,
            suiteById,
            caseByCode,
          });
          matchedCase = discovered.matchedCase;
          suite = discovered.suite;
        } else if (!suite) {
          suite = suiteModels[0]?.toJSON() as TestSuiteRecord | undefined;
        }

        const topN8nRef =
          payload.n8nExecutionId || payload.n8nWorkflowId
            ? {
                ...(typeof payload.n8nInstanceId === 'number' ? { n8nInstanceId: payload.n8nInstanceId } : {}),
                ...(payload.n8nWorkflowId ? { n8nWorkflowId: String(payload.n8nWorkflowId) } : {}),
                ...(payload.n8nWorkflowName ? { n8nWorkflowName: String(payload.n8nWorkflowName) } : {}),
                ...(payload.n8nExecutionId ? { n8nExecutionId: String(payload.n8nExecutionId) } : {}),
              }
            : null;
        const artifacts: CaseArtifactBundle | null =
          incoming.artifacts || topN8nRef || uiAssertions
            ? {
                ...(topN8nRef ?? {}),
                ...(incoming.artifacts ?? {}),
                ...(uiAssertions ? { uiAssertions } : {}),
              }
            : null;
        await resultRepo.create({
          transaction,
          values: {
            runId: run.id,
            tenantId: tenant.id,
            suiteId: suite?.id ?? matchedCase?.suiteId ?? 0,
            caseId: matchedCase?.id ?? 0,
            datasetId: matchedCase?.datasetId ?? null,
            caseCode: incoming.caseCode,
            caseTitle: incoming.caseTitle || matchedCase?.title || incoming.caseCode,
            suiteKind: incoming.suiteKind ?? suite?.kind ?? 'api',
            groupId: effectiveGroupId,
            attempt,
            reportId: payload.reportId?.trim() || null,
            status: incoming.status ?? 'passed',
            durationMs: incoming.durationMs ?? 0,
            actualOutput: incoming.actualOutput ?? null,
            artifacts,
            errorMessage: incoming.errorMessage ?? null,
            stackTrace: incoming.stackTrace ?? null,
          },
        });
      }

      const newReceipt: IngestReceiptRecord = {
        reportId: payload.reportId?.trim() || `auto-${effectiveGroupId}-${nextSequence}`,
        groupId: effectiveGroupId,
        attempt,
        sequence: nextSequence,
        payloadSha256,
        caseCount: normalized.cases.length,
        groupFinished,
        receivedAt: new Date().toISOString(),
      };
      const updatedReceipts = [...existingReceipts, newReceipt];

      const firstCaseN8n = normalized.cases.find((c) => c.artifacts?.n8nExecutionId || c.artifacts?.n8nWorkflowId)
        ?.artifacts;
      const ingestedN8nRef =
        payload.n8nExecutionId || payload.n8nWorkflowId || firstCaseN8n
          ? {
              ...(typeof (payload.n8nInstanceId ?? firstCaseN8n?.n8nInstanceId) === 'number'
                ? { n8nInstanceId: Number(payload.n8nInstanceId ?? firstCaseN8n?.n8nInstanceId) }
                : {}),
              ...(payload.n8nWorkflowId || firstCaseN8n?.n8nWorkflowId
                ? { n8nWorkflowId: String(payload.n8nWorkflowId || firstCaseN8n?.n8nWorkflowId) }
                : {}),
              ...(payload.n8nWorkflowName || firstCaseN8n?.n8nWorkflowName
                ? { n8nWorkflowName: String(payload.n8nWorkflowName || firstCaseN8n?.n8nWorkflowName) }
                : {}),
              ...(payload.n8nExecutionId || firstCaseN8n?.n8nExecutionId
                ? { n8nExecutionId: String(payload.n8nExecutionId || firstCaseN8n?.n8nExecutionId) }
                : {}),
            }
          : null;

      await runModel.update(
        {
          reportFormat: normalized.format,
          ingestReceipts: updatedReceipts,
          ...(ingestedN8nRef
            ? {
                environmentSnapshot: {
                  ...(isPlainRecord(run.environmentSnapshot) ? run.environmentSnapshot : {}),
                  n8nExecution: ingestedN8nRef,
                },
              }
            : {}),
          ...(effectiveRunnerError ? { errorMessage: effectiveRunnerError } : {}),
        },
        { transaction },
      );

      // Determine whether ALL expected runnerGroups have finished!
      const expectedGroups = run.frozenManifest?.runnerGroups ?? [];
      let allGroupsFinished = false;
      if (strict) {
        allGroupsFinished =
          expectedGroups.length > 0 &&
          expectedGroups.every((item) =>
            updatedReceipts.some(
              (receipt) => receipt.groupId === item.groupId && receipt.attempt === attempt && receipt.groupFinished,
            ),
          );
      } else if (!groupFinished) {
        allGroupsFinished = false;
      } else if (expectedGroups.length <= 1 || (!payload.groupId && payload.finished === true)) {
        // If caller explicitly scoped groupId, require every group in frozenManifest to have finished!
        // If legacy unscoped payload sent finished:true without groupId, check whether all requiredCaseCodes are now covered (or runnerError occurred).
        if (payload.groupId && expectedGroups.length > 1) {
          const finishedGroupSet = new Set(
            updatedReceipts.filter((r) => r.attempt === attempt && r.groupFinished).map((r) => r.groupId),
          );
          allGroupsFinished = expectedGroups.every((g) => finishedGroupSet.has(g.groupId));
        } else if (expectedGroups.length > 1 && !effectiveRunnerError) {
          const allRunResults = (await resultRepo.find({ transaction, filter: { runId: run.id } })) as Model[];
          const reportedCodes = new Set(allRunResults.map((r) => String(r.get('caseCode') || '')));
          const finishedGroupSet = new Set(
            updatedReceipts.filter((r) => r.attempt === attempt && r.groupFinished).map((r) => r.groupId),
          );
          allGroupsFinished = expectedGroups.every(
            (g) =>
              finishedGroupSet.has(g.groupId) ||
              (g.requiredCaseCodes.length > 0 && g.requiredCaseCodes.every((code) => reportedCodes.has(code))),
          );
        } else {
          allGroupsFinished = true;
        }
      } else {
        const finishedGroupSet = new Set(
          updatedReceipts.filter((r) => r.attempt === attempt && r.groupFinished).map((r) => r.groupId),
        );
        allGroupsFinished = expectedGroups.every((g) => finishedGroupSet.has(g.groupId));
      }

      return { run, allGroupsFinished };
    });
    const { run, allGroupsFinished } = outcome;
    if (allGroupsFinished || this.hasCompleteScopedReport(run)) {
      await this.resumeReportedRun(
        run.id,
        waitDownstream,
        normalized.format,
        normalized.cases.length,
        effectiveRunnerError,
      );
    }
    return (await this.getRunById(run.id)) ?? run;
  }

  private hasCompleteScopedReport(run: TestRunRecord) {
    const groups = run.frozenManifest?.runnerGroups;
    return (
      run.stage === 'waiting_callback' &&
      run.frozenManifest?.requireScopedToken &&
      groups?.length &&
      groups.every(
        (group) =>
          run.ingestReceipts?.some(
            (receipt) =>
              receipt.groupId === group.groupId &&
              receipt.attempt === Number(run.retryAttempt ?? 0) + 1 &&
              receipt.groupFinished,
          ),
      )
    );
  }

  private async resumeReportedRun(
    runId: number,
    waitDownstream: boolean,
    format?: string | null,
    caseCount = 0,
    effectiveRunnerError?: string | null,
  ) {
    const freshCtx = await this.loadRunAndTenant(runId);
    const { run } = freshCtx;
    if (run.stage !== 'waiting_callback') return;
    const pendingJobId = freshCtx.run.pendingJobId;
    if (pendingJobId && this.workflow) {
      const jobModel = (await this.workflow.app.db
        .getRepository('jobs')
        .findOne({ filterByTk: pendingJobId })) as JobModel | null;
      const nodeModel = jobModel?.nodeId
        ? await this.workflow.app.db.getRepository('flow_nodes').findOne({ filterByTk: jobModel.nodeId })
        : null;
      const hasDownstreamEvaluate = Boolean(nodeModel?.get('downstreamId'));

      if (!hasDownstreamEvaluate) {
        const inlineEval = await this.runEvaluateDiffStage(run.id);
        await this.settleJobExclusively(pendingJobId, effectiveRunnerError ? JOB_STATUS.FAILED : JOB_STATUS.RESOLVED, {
          runId: run.id,
          reportFormat: format,
          ingestedCases: caseCount,
        });
        await this.finalizePostEvalOutcome(run.id, inlineEval);
      } else {
        // Resolve dispatch node so evaluateDiff node runs next and records structured verdict/reasonCode!
        await this.settleJobExclusively(pendingJobId, JOB_STATUS.RESOLVED, {
          runId: run.id,
          reportFormat: format,
          ingestedCases: caseCount,
          ...(effectiveRunnerError ? { runnerError: effectiveRunnerError } : {}),
        });
      }

      if (hasDownstreamEvaluate && waitDownstream) {
        const waitDeadline = Date.now() + 5_000;
        while (Date.now() < waitDeadline && !this.stopping) {
          const check = await this.getRunById(run.id);
          if (check?.stage === 'completed') {
            const execId = check.executionId;
            if (!execId) break;
            const execRow = await this.app.db.getRepository('executions').findOne({ filterByTk: execId });
            const execSt = execRow?.get('status');
            if (execSt !== EXECUTION_STATUS.STARTED && execSt !== null) break;
          }
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 60);
          });
        }
      }
    } else {
      const inlineEval = await this.runEvaluateDiffStage(run.id);
      await this.finalizePostEvalOutcome(run.id, inlineEval);
    }
  }

  private async trySettlePortainerContainerExitRun(runId: number): Promise<void> {
    if (this.stopping) return;
    const runCtx = await this.loadRunAndTenant(runId);
    const { run, tenant } = runCtx;
    if (run.stage !== 'waiting_callback' || !isPlainRecord(run.environmentSnapshot)) return;
    if (run.environmentSnapshot.waitingMode !== 'portainer_container_exit') return;

    const stackName = String(run.environmentSnapshot.stackName || '');
    const check = await this.e2eRunnerService.checkPortainerPlaywrightExit({
      tenant,
      stackName,
    });
    if (!check.settled) return;
    if (run.frozenManifest?.requireScopedToken) {
      await this.markRunFailed(run.id, 'SYNTHETIC_RESULTS_FORBIDDEN: A gated run requires individual test reports', {
        reasonCode: 'SYNTHETIC_RESULTS_FORBIDDEN',
      });
      await this.settleJobExclusively(run.pendingJobId, JOB_STATUS.FAILED, { runId: run.id });
      return;
    }

    const caseRepo = await this.metadataStore.getRepo(tenant, TEST_CASES_COLLECTION);
    const resultRepo = await this.metadataStore.getRepo(tenant, TEST_CASE_RESULTS_COLLECTION);
    const caseIds = Array.isArray(run.environmentSnapshot.dispatchedPlaywrightCaseIds)
      ? run.environmentSnapshot.dispatchedPlaywrightCaseIds.map(Number).filter((n) => Number.isFinite(n))
      : [];
    const pwCases =
      caseIds.length > 0
        ? (
            (await caseRepo.find({
              filter: { id: { $in: caseIds } },
            })) as Model[]
          ).map((m) => m.toJSON() as TestCaseRecord)
        : [];

    for (const pwCase of pwCases) {
      await resultRepo.create({
        values: {
          runId: run.id,
          tenantId: tenant.id,
          suiteId: pwCase.suiteId,
          caseId: pwCase.id,
          datasetId: pwCase.datasetId ?? null,
          caseCode: pwCase.code,
          caseTitle: pwCase.title,
          suiteKind: 'e2e_ui',
          groupId: 'portainer:playwright',
          attempt: Math.max(1, Number(run.retryAttempt ?? 0) + 1),
          status: check.allZero ? 'passed' : 'failed',
          durationMs: 0,
          errorMessage: check.errorMessage ?? null,
        },
      });
    }

    const pendingJobId = run.pendingJobId;
    await this.updateRunRecord(runCtx, { pendingJobId: null });
    await this.settleJobExclusively(pendingJobId, JOB_STATUS.RESOLVED, {
      runId: run.id,
      containerAllZero: check.allZero,
    });
  }

  async reconcile(): Promise<void> {
    if (this.stopping || !this.workflow || this.workflow.serving?.() === false) {
      return;
    }
    await this.runWithLock(
      'test-manager:reconcile',
      25_000,
      async () => {
        if (typeof this.workflow?.recover === 'function') {
          await this.workflow.recover();
        }

        const wfRepo = this.app.db.getRepository('workflows');
        const flow = (await wfRepo.findOne({
          filter: { key: MANAGED_WORKFLOW_KEY, enabled: true },
        })) as WorkflowModel | null;
        if (!flow) return;

        // 1. Recover unmaterialized 2-DB outbox rows after worker restart
        const unmaterialized = (await this.app.db.getRepository(TEST_RUNS_COLLECTION).find({
          filter: {
            materializedAt: null,
            pendingRunSpec: { $ne: null },
          },
          sort: ['updatedAt'],
          limit: 25,
        })) as Model[];

        for (const outbox of unmaterialized) {
          if (outbox.get('pendingRunSpec') == null) continue;
          const tenantId = Number(outbox.get('tenantId'));
          const tm = (await this.app.db
            .getRepository(TEST_TENANTS_COLLECTION)
            .findOne({ filterByTk: tenantId })) as Model | null;
          if (!tm) continue;
          const tenant = tm.toJSON() as TestTenantRecord;
          if (this.metadataStore.usesExternalStore(tenant)) {
            await this.ensureExternalRunMaterialized(outbox, tenant).catch(() => undefined);
          }
        }

        const cleanupQueue = await this.app.db.getRepository(TEST_RUNS_COLLECTION).find({
          filter: { stage: 'completed', cleanupPending: true },
          sort: ['updatedAt'],
          limit: 20,
        });
        for (const row of cleanupQueue) {
          const ctx = await this.loadRunAndTenant(Number(row.get('id'))).catch(() => null);
          if (ctx) await this.cleanupRunResources(ctx);
        }

        const cutoffIso = new Date(Date.now() - 45_000).toISOString();
        const unstarted = (await this.app.db.getRepository(TEST_RUNS_COLLECTION).find({
          filter: {
            verdict: 'queued',
            executionId: null,
            createdAt: { $lt: cutoffIso },
          },
          limit: 20,
        })) as Model[];

        for (const row of unstarted) {
          const id = row.get('id') as ID;
          await this.workflow?.execute(
            flow,
            { data: row.toJSON() },
            { force: true, eventKey: `test-manager:reconcile:${String(id)}` },
          );
        }

        const activeRuns = (await this.app.db.getRepository(TEST_RUNS_COLLECTION).find({
          filter: {
            stage: { $in: ['preparing_schema', 'running_e2e', 'waiting_callback', 'evaluating_diff'] },
          },
          fields: ['id'],
        })) as Model[];

        const nowMs = Date.now();
        for (const row of activeRuns) {
          if (this.stopping) return;
          const runId = Number(row.get('id'));
          const fullCtx = await this.loadRunAndTenant(runId).catch(() => null);
          if (!fullCtx) continue;
          const { run } = fullCtx;
          if (run.stage === 'completed') {
            await fullCtx.outboxModel.update({
              stage: run.stage,
              verdict: run.verdict,
              pendingJobId: null,
              verdictReasonCode: run.verdictReasonCode,
              cleanupPending: run.cleanupPending,
            });
            continue;
          }
          if (run.frozenManifest?.qaStackBinding && run.stage !== 'evaluating_diff') {
            try {
              await this.e2eRunnerService.renewQaStackLease(runId);
            } catch (error) {
              // During prepare the run may still be queued for its first lease.
              if (run.stage !== 'preparing_schema' && error instanceof QaStackEnvironmentError) {
                await this.markRunFailed(runId, error.message, { reasonCode: error.reasonCode });
                await this.settleJobExclusively(run.pendingJobId, JOB_STATUS.FAILED, { runId, error: error.message });
                continue;
              }
            }
          }

          if (this.hasCompleteScopedReport(run)) {
            await this.runWithLock(`test-manager:ingest:${runId}`, 0, () =>
              this.resumeReportedRun(
                runId,
                false,
                run.reportFormat,
                run.ingestReceipts?.reduce((sum, receipt) => sum + receipt.caseCount, 0),
                run.errorMessage,
              ),
            );
            continue;
          }

          if (
            run.stage === 'waiting_callback' &&
            isPlainRecord(run.environmentSnapshot) &&
            run.environmentSnapshot.waitingMode === 'portainer_container_exit'
          ) {
            await this.trySettlePortainerContainerExitRun(run.id).catch(() => undefined);
          }

          if (run.executionId) {
            const execModel = await this.app.db.getRepository('executions').findOne({ filterByTk: run.executionId });
            const execStatus = execModel?.get('status');
            if (typeof execStatus === 'number' && execStatus !== EXECUTION_STATUS.STARTED) {
              await this.markRunFailed(run.id, `Workflow execution terminated with status ${String(execStatus)}`, {
                reasonCode: 'RUNNER_ERROR',
              });
              continue;
            }
          }

          const startedMs = run.startedAt
            ? new Date(run.startedAt).getTime()
            : run.createdAt
              ? new Date(run.createdAt).getTime()
              : nowMs;
          if (nowMs - startedMs > DEFAULT_E2E_TIMEOUT_MS) {
            const staleJobId = run.pendingJobId;
            await this.markRunFailed(
              run.id,
              `RUNNER_TIMEOUT: Test run exceeded timeout (${DEFAULT_E2E_TIMEOUT_MS}ms)`,
              {
                reasonCode: 'RUNNER_TIMEOUT',
              },
            );
            await this.settleJobExclusively(staleJobId, JOB_STATUS.FAILED, {
              runId: run.id,
              error: 'Test run timed out',
            });
          }
        }
      },
      0,
    );
  }

  hasPortainerRunsCollection(): boolean {
    try {
      return Boolean(this.app.db.getCollection(PORTAINER_PIPELINE_RUNS_COLLECTION));
    } catch {
      return false;
    }
  }
}
