/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type TestSuiteKind = 'unit' | 'api' | 'e2e_ui';
export type TestRunnerMode = 'workflow_dispatch' | 'outbound_webhook' | 'playwright_portainer' | 'webhook_ingest';
export type TestReportFormat = 'native' | 'playwright_json';
export type RunnerWaitMode = 'callback' | 'container_exit_zero';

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

export interface CaseArtifactBundle {
  screenshots?: string[];
  traceUrl?: string | null;
  videoUrl?: string | null;
  consoleErrors?: string[];
  networkErrors?: string[];
  steps?: E2EStepExecutionTrace[];
  logs?: string[];
}

export interface TestRunManifestCaseItem {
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
  expectedHttpStatus?: number | null;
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
  errorMessage?: string;
  stackTrace?: string;
}

export interface ExternalIngestRunPayload {
  runId: number;
  callbackToken?: string;
  groupId?: string;
  attempt?: number;
  reportId?: string;
  sequence?: number;
  groupFinished?: boolean;
  format?: TestReportFormat;
  report?: unknown;
  suiteKey?: string;
  suiteKind?: TestSuiteKind;
  autoDiscover?: boolean;
  cases?: ExternalIngestCasePayload[];
  finished?: boolean;
  runnerError?: string;
}

export interface NocoBaseEvidencePayload {
  caseCode?: string;
  suiteKey?: string;
  suiteKind?: TestSuiteKind;
  actualOutput?: unknown;
  steps?: E2EStepExecutionTrace[];
  consoleErrors?: string[];
  networkErrors?: string[];
  logs?: string[];
}

export interface PlaywrightJsonAttachment {
  name?: string;
  contentType?: string;
  path?: string;
  body?: string;
}

export interface PlaywrightJsonError {
  message?: string;
  stack?: string;
}

export interface PlaywrightJsonResult {
  status?: string;
  duration?: number;
  error?: PlaywrightJsonError;
  errors?: PlaywrightJsonError[];
  stdout?: Array<{ text?: string; buffer?: string }>;
  stderr?: Array<{ text?: string; buffer?: string }>;
  attachments?: PlaywrightJsonAttachment[];
}

export interface PlaywrightJsonTest {
  projectName?: string;
  expectedStatus?: string;
  status?: string;
  results?: PlaywrightJsonResult[];
}

export interface PlaywrightJsonSpec {
  title?: string;
  ok?: boolean;
  file?: string;
  tags?: string[];
  tests?: PlaywrightJsonTest[];
}

export interface PlaywrightJsonSuite {
  title?: string;
  file?: string;
  suites?: PlaywrightJsonSuite[];
  specs?: PlaywrightJsonSpec[];
}

export interface PlaywrightJsonReport {
  suites?: PlaywrightJsonSuite[];
  errors?: PlaywrightJsonError[];
}

export interface RunnerConfig {
  projectRoot: string;
  runId: number;
  ciGateRunId: number | null;
  groupId?: string;
  attempt: number;
  tenantKey: string;
  pgSchema: string;
  gitCommitSha: string;
  gitBranch: string;
  targetBaseUrl: string;
  targetBaseUrlExplicit: boolean;
  nocobaseInternalUrl?: string;
  targetNocoBaseToken?: string;
  browserCdpUrl?: string;
  manifestUrl?: string;
  reportUrl?: string;
  reportToken?: string;
  reportFormat: TestReportFormat;
  waitMode: RunnerWaitMode;
  autoDiscover: boolean;
  selectiveManifestFilter: boolean;
  playwrightGrep?: string;
  playwrightProject?: string;
  playwrightWorkers: number;
  playwrightRetries: number;
  dryRun: boolean;
  extraPlaywrightArgs: string[];
}

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type HttpFetchFn = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<HttpResponseLike>;
