/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type ID = string | number;

export type TestSuiteKind = 'unit' | 'api' | 'e2e_ui';
export type TestRunnerMode = 'workflow_dispatch' | 'outbound_webhook' | 'playwright_portainer' | 'webhook_ingest';

export type TestReportFormat = 'auto' | 'native' | 'ctrf' | 'junit_xml' | 'playwright_json';

export type TestRunKind = 'test_suite' | 'schema_init' | 'schema_seed';
export type TestRunTriggerSource =
  | 'portainer_deploy'
  | 'manual'
  | 'rerun_failed'
  | 'webhook'
  | 'git_webhook'
  | 'git_mr'
  | 'ci_gate'
  | 'cluster_hot_reload';
export type TestRunStage =
  | 'queued'
  | 'preparing_schema'
  | 'running_e2e'
  | 'waiting_callback'
  | 'evaluating_diff'
  | 'completed';

export type TestRunVerdict = 'queued' | 'running' | 'passed' | 'diff_mismatch' | 'failed' | 'error' | 'canceled';
export type TestCaseResultStatus = 'passed' | 'diff_mismatch' | 'failed' | 'flaky' | 'skipped';

export type CIGateStatus = 'none' | 'pending_gate' | 'gate_passed' | 'waiting_manual_approval' | 'gate_blocked';

export interface AITriageSummary {
  classification: 'code_regression' | 'baseline_change' | 'flaky_or_infra' | 'unknown';
  confidence: number;
  rootCause: string;
  suggestedAction: string;
  suspectedFiles?: string[];
  agentLoopRunId?: number | null;
  analyzedAt: string;
}

export type TenantIsolationMode = 'postgres_schema' | 'postgres_database';

export interface DiffRulesConfig {
  expectedHttpStatus?: number | null;
  ignoreFields?: string[];
  numericTolerance?: number;
  unorderedArrays?: boolean;
}

export interface DiffMismatchItem {
  layer: 'output' | 'database' | 'ui';
  path: string;
  reason: 'missing' | 'unexpected' | 'type_mismatch' | 'value_mismatch' | 'row_count_mismatch';
  expected: unknown;
  actual: unknown;
}

export interface DiffEvaluationSummary {
  matched: boolean;
  mismatchCount: number;
  mismatches: DiffMismatchItem[];
  checkedLayers: Array<'output' | 'database' | 'ui'>;
}

export interface DbTableSeedSpec {
  table: string;
  truncateFirst?: boolean;
  rows: Array<Record<string, unknown>>;
}

export interface DbTableAssertionSpec {
  table: string;
  orderBy?: string;
  where?: Record<string, string | number | boolean | null>;
  expectedRows: Array<Record<string, unknown>>;
}

export interface E2EStepExecutionTrace {
  index: number;
  name: string;
  action: string;
  passed: boolean;
  durationMs: number;
  detail?: string;
  errorMessage?: string;
  screenshotUrl?: string;
}

export interface N8nExecutionReference {
  n8nInstanceId?: number | null;
  n8nWorkflowId?: string | null;
  n8nWorkflowName?: string | null;
  n8nExecutionId?: string | null;
}

export interface UiAssertion {
  path: string;
  passed: boolean;
  expected?: unknown;
  actual?: unknown;
}

export interface CaseArtifactBundle extends N8nExecutionReference {
  uiAssertions?: UiAssertion[];
  screenshots?: string[];
  traceUrl?: string | null;
  videoUrl?: string | null;
  consoleErrors?: string[];
  networkErrors?: string[];
  steps?: E2EStepExecutionTrace[];
  logs?: string[];
}

export interface TestTenantRecord {
  id: number;
  key: string;
  name: string;
  description?: string | null;
  enabled: boolean;
  isolationMode: TenantIsolationMode;
  sourceConnectionKey?: string | null;
  dataSourceKey?: string | null;
  postgresDatabase?: string | null;
  postgresSchema: string;
  ddlSql?: string | null;
  schemaInitialized: boolean;
  externalStoreVerified?: boolean;
  lastSchemaSyncAt?: string | null;
  gitRepositoryId?: number | null;
  gitBranch?: string | null;
  portainerPipelineId?: number | null;
  autoRunOnDeploy: boolean;
  autoRunSuiteTags?: string[] | null;
  ephemeralSchemaPerRun?: boolean;
  autoDiscoverCases?: boolean;
  cancelSupersededRuns?: boolean;
  flakyAutoRetryCount?: number;
  targetBaseUrl?: string | null;
  executionWorkflowKey?: string | null;
  runnerWebhookUrl?: string | null;
  playwrightPortainerInstanceId?: number | null;
  playwrightEndpointId?: number | null;
  playwrightStackId?: number | null;
  playwrightWaitMode?: 'callback' | 'container_exit_zero';
  qaInstanceId?: number | null;
  qaEndpointId?: number | null;
  qaStackId?: number | null;
  qaAppServices?: string[] | null;
  callbackToken?: string | null;
  allowedRoles?: string[] | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface TestSuiteRecord {
  id: number;
  tenantId: number;
  key: string;
  name: string;
  kind: TestSuiteKind;
  runnerMode: TestRunnerMode;
  executionWorkflowKey?: string | null;
  runnerWebhookUrl?: string | null;
  gitFilePath?: string | null;
  tags?: string[] | null;
  enabled: boolean;
  description?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface TestDatasetRecord {
  id: number;
  tenantId: number;
  name: string;
  description?: string | null;
  seedTables?: DbTableSeedSpec[] | null;
  seedSql?: string | null;
  inputPayload?: Record<string, unknown> | null;
  expectedOutput?: unknown;
  expectedDbState?: DbTableAssertionSpec[] | null;
  diffRules?: DiffRulesConfig | null;
  baselineVersion?: number;
  lastApprovedBy?: string | null;
  lastApprovedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface TestCaseRecord {
  id: number;
  tenantId: number;
  suiteId: number;
  datasetId?: number | null;
  code: string;
  title: string;
  runnerMode?: TestRunnerMode | null;
  endpointPath?: string | null;
  httpMethod?: string | null;
  playwrightGrep?: string | null;
  requiredLayers?: Array<'output' | 'database' | 'ui'> | null;
  autoDiscovered?: boolean;
  tags?: string[] | null;
  enabled: boolean;
  sortOrder?: number;
  createdAt?: string;
  updatedAt?: string;
}

export type TestVerdictReasonCode =
  | 'ALL_REQUIRED_PASSED'
  | 'AUTO_DISCOVERED_ONLY'
  | 'FLAKY_RECOVERED'
  | 'DIFF_MISMATCH_ONLY'
  | 'ASSERTION_FAILED'
  | 'EMPTY_RUN'
  | 'ALL_CASES_SKIPPED'
  | 'MISSING_REQUIRED_CASES'
  | 'MISSING_LAYER_EVIDENCE'
  | 'SYNTHETIC_RESULTS_FORBIDDEN'
  | 'REPORT_PARSE_ERROR'
  | 'TENANT_STORE_UNAVAILABLE'
  | 'QA_STACK_UNHEALTHY'
  | 'QA_IMAGE_MISMATCH'
  | 'RUNNER_ERROR'
  | 'RUNNER_TIMEOUT'
  | 'CANCELED';

export interface ExpectedServiceImageArtifact {
  serviceName: string;
  imageRef: string;
  imageConfigId?: string | null;
  repoDigest?: string | null;
  dockerDaemonId?: string | null;
  architecture?: string | null;
  os?: string | null;
}

export interface TestRunnerGroupSpec {
  groupId: string;
  mode: TestRunnerMode | 'external_launcher';
  suiteIds: number[];
  suiteKeys: string[];
  requiredCaseIds: number[];
  requiredCaseCodes: string[];
}

export interface FrozenRunManifest {
  version: 2;
  tenantId: number;
  tenantKey: string;
  pipelineId?: number | null;
  gitRepositoryId?: number | null;
  gitBranch?: string | null;
  gitCommitSha?: string | null;
  buildRunId?: number | null;
  expectedServiceImages?: ExpectedServiceImageArtifact[] | null;
  qaStackBinding?: {
    instanceId?: number | null;
    endpointId: number;
    stackId: number;
    appServices?: string[] | null;
  } | null;
  requiredCaseIds: number[];
  requiredCaseCodes: string[];
  runnerGroups: TestRunnerGroupSpec[];
  catalogDigest?: string;
  datasetBaselineVersions: Record<string, number>;
  datasetBaselineDigests?: Record<string, string>;
  requireScopedToken?: boolean;
  externalLauncherBackend?: string | null;
  externalLauncherContext?: Record<string, unknown> | null;
  frozenAt: string;
}

export interface IngestReceiptRecord {
  reportId: string;
  groupId: string;
  attempt: number;
  sequence: number;
  payloadSha256: string;
  caseCount: number;
  groupFinished: boolean;
  receivedAt: string;
}

export interface PreviousAttemptSummary {
  attempt: number;
  runId: number;
  status: TestCaseResultStatus;
  durationMs: number;
  errorMessage?: string | null;
  stackTrace?: string | null;
}

export interface TestRunManifestCaseItem {
  expectedHttpStatus?: number | null;
  caseId: number;
  caseCode: string;
  title: string;
  suiteId: number;
  suiteKey: string;
  suiteKind: TestSuiteKind;
  runnerMode: TestRunnerMode;
  autoDiscovered?: boolean;
  requiredLayers?: Array<'output' | 'database' | 'ui'> | null;
  endpointPath?: string | null;
  httpMethod?: string | null;
  playwrightGrep?: string | null;
  gitFilePath?: string | null;
  datasetId?: number | null;
  inputPayload?: Record<string, unknown> | null;
}

export interface TestRunManifest {
  version?: 2;
  runId: number;
  tenantId: number;
  tenantKey: string;
  groupId?: string;
  attempt?: number;
  targetBaseUrl?: string | null;
  postgresSchema: string;
  dataSourceKey?: string | null;
  gitBranch?: string | null;
  gitCommitSha?: string | null;
  buildRunId?: number | null;
  callbackUrl: string;
  manifestUrl: string;
  scopedCallbackToken?: string;
  cases: TestRunManifestCaseItem[];
  frozenManifest?: FrozenRunManifest | null;
}

export interface TestRunSummaryMetrics {
  total: number;
  passed: number;
  diffMismatch: number;
  failed: number;
  flaky: number;
  skipped: number;
  passRate: number | null;
  durationMs: number;
}

export interface TestRunRecord {
  cleanupPending?: boolean;
  id: number;
  tenantId: number;
  runKind?: TestRunKind;
  suiteId?: number | null;
  triggerSource: TestRunTriggerSource;
  triggeredByUser?: string | null;
  gitRepositoryId?: number | null;
  gitBranch?: string | null;
  gitTargetBranch?: string | null;
  gitBaseSha?: string | null;
  gitCommitSha?: string | null;
  gitCommitMessage?: string | null;
  mrIid?: number | null;
  portainerPipelineId?: number | null;
  portainerPipelineRunId?: number | null;
  ephemeralSchemaName?: string | null;
  retryAttempt?: number;
  parentRunId?: number | null;
  reportFormat?: Exclude<TestReportFormat, 'auto'> | null;
  ciGateStatus?: CIGateStatus | null;
  aiTriageSummary?: AITriageSummary | null;
  workflowKey?: string | null;
  workflowId?: number | null;
  executionId?: number | null;
  pendingJobId?: number | null;
  stage: TestRunStage;
  verdict: TestRunVerdict;
  verdictReasonCode?: TestVerdictReasonCode | null;
  materializedAt?: string | null;
  pendingRunSpec?: Record<string, unknown> | null;
  frozenManifest?: FrozenRunManifest | null;
  ingestReceipts?: IngestReceiptRecord[] | null;
  onlyCaseIds?: number[] | null;
  summaryMetrics?: TestRunSummaryMetrics | null;
  environmentSnapshot?: Record<string, unknown> | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  durationMs?: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface TestCaseResultRecord {
  id: number;
  runId: number;
  tenantId: number;
  suiteId: number;
  caseId: number;
  datasetId?: number | null;
  caseCode: string;
  caseTitle: string;
  suiteKind: TestSuiteKind;
  groupId?: string | null;
  attempt?: number;
  reportId?: string | null;
  status: TestCaseResultStatus;
  durationMs: number;
  actualOutput?: unknown;
  actualDbState?: Record<string, Array<Record<string, unknown>>> | null;
  diffReport?: DiffEvaluationSummary | null;
  artifacts?: CaseArtifactBundle | null;
  previousAttempts?: PreviousAttemptSummary[] | null;
  errorMessage?: string | null;
  stackTrace?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface SavedPostgresSourceSummary {
  key: string;
  displayName: string;
  host: string;
  port: number;
  database: string;
  schema: string;
  username: string;
  ssl: boolean;
}

export interface PipelineMonitorPayload {
  tenant: TestTenantRecord | null;
  latestPortainerRun: {
    id: number;
    pipelineId: number;
    branch: string;
    commitSha: string;
    commitMessage?: string | null;
    state: string;
    currentStage: string;
    durationMs?: number | null;
    finishedAt?: string | null;
    healthy?: boolean;
  } | null;
  latestTestRun: TestRunRecord | null;
  recentRuns: TestRunRecord[];
}

export interface RunScopePreview {
  suiteCount: number;
  caseCount: number;
  suites: Array<Pick<TestSuiteRecord, 'id' | 'key' | 'name' | 'runnerMode'> & { caseCount: number }>;
  scopeDigest: string;
}

export interface ReportOverviewPayload {
  tenant: TestTenantRecord | null;
  kpis: {
    latestPassRate: number | null;
    passRateDelta: number | null;
    totalCasesExecuted: number;
    diffMismatchCount: number;
    flakyCount: number;
    p95DurationMs: number;
    lastRunAt: string | null;
  };
  commitTrend: Array<{
    runId: number;
    shortSha: string;
    branch: string;
    verdict: TestRunVerdict;
    passed: number;
    diffMismatch: number;
    failed: number;
    flaky: number;
    skipped: number;
    durationMs: number;
    createdAt: string;
  }>;
  suiteBreakdown: Array<{
    suiteId: number;
    suiteKey: string;
    suiteName: string;
    kind: TestSuiteKind;
    runnerMode: TestRunnerMode;
    lastStatus: TestRunVerdict | 'never' | 'skipped' | 'flaky';
    totalCases: number;
    passedCases: number;
    flakyCases: number;
    skippedCases: number;
    failedCases: number;
    diffMismatchCases: number;
  }>;
}

export interface ExternalIngestCasePayload {
  caseCode: string;
  caseTitle?: string;
  suiteKey?: string;
  suiteName?: string;
  suiteKind?: TestSuiteKind;
  filePath?: string;
  status?: 'passed' | 'failed' | 'flaky' | 'skipped';
  durationMs?: number;
  actualOutput?: unknown;
  artifacts?: CaseArtifactBundle;
  uiAssertions?: UiAssertion[];
  errorMessage?: string;
  stackTrace?: string;
}

export interface ExternalIngestRunPayload extends N8nExecutionReference {
  runId: number;
  callbackToken?: string;
  groupId?: string;
  attempt?: number;
  reportId?: string;
  sequence?: number;
  groupFinished?: boolean;
  format?: TestReportFormat;
  report?: unknown;
  xml?: string;
  suiteKey?: string;
  suiteKind?: TestSuiteKind;
  autoDiscover?: boolean;
  cases?: ExternalIngestCasePayload[];
  finished?: boolean;
  runnerError?: string;
}

export interface RunnerBackendLaunchRequest {
  run: TestRunRecord;
  tenant: TestTenantRecord;
  manifest: TestRunManifest;
  groupId: string;
  attempt: number;
  scopedCallbackToken: string;
  launcherContext?: Record<string, unknown> | null;
  signal?: AbortSignal;
}

export interface RunnerBackendLaunchResponse {
  launched: boolean;
  resourceId?: string | null;
  logs: string[];
  cleanupContext?: Record<string, unknown> | null;
}

export interface RunnerBackendLauncher {
  launch(request: RunnerBackendLaunchRequest): Promise<RunnerBackendLaunchResponse>;
  collectEvidence?(params: {
    run: TestRunRecord;
    resourceId: string;
    cleanupContext?: Record<string, unknown> | null;
  }): Promise<{ logs?: string[]; exitCode?: number; settled?: boolean; errorMessage?: string }>;
  cleanup?(params: {
    run: TestRunRecord;
    resourceId: string;
    cleanupContext?: Record<string, unknown> | null;
  }): Promise<boolean>;
}

export interface TestBlockCommonProps {
  tenantKey?: string;
  branchFilter?: string;
  autoRefreshSec?: number;
}
