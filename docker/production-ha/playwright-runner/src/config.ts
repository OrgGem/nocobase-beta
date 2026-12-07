/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import path from 'node:path';
import type { RunnerConfig, RunnerWaitMode, TestReportFormat } from './types';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function rewriteDockerLoopbackUrl(rawUrl: string | undefined, internalOrigin?: string): string | undefined {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return undefined;
  }
  const cleanInternal = String(internalOrigin ?? '').trim().replace(/\/+$/, '');
  if (!cleanInternal) {
    return trimmed;
  }

  let parsedTarget: URL;
  let parsedInternal: URL;
  try {
    parsedTarget = new URL(trimmed);
    parsedInternal = new URL(cleanInternal);
  } catch {
    return trimmed;
  }

  if (!LOOPBACK_HOSTS.has(parsedTarget.hostname.toLowerCase())) {
    return trimmed;
  }

  parsedTarget.protocol = parsedInternal.protocol;
  parsedTarget.host = parsedInternal.host;
  return parsedTarget.toString();
}

function parseBooleanFlag(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return defaultValue;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function resolveRunnerConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  projectRoot: string = path.resolve(__dirname, '..'),
): RunnerConfig {
  let cliGrep: string | undefined;
  let cliProject: string | undefined;
  let cliTargetUrl: string | undefined;
  let cliFormat: TestReportFormat | undefined;
  let cliWaitMode: RunnerWaitMode | undefined;
  let dryRun = false;
  const extraPlaywrightArgs: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--grep' && argv[i + 1]) {
      cliGrep = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--grep=')) {
      cliGrep = arg.slice('--grep='.length);
    } else if (arg === '--project' && argv[i + 1]) {
      cliProject = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--project=')) {
      cliProject = arg.slice('--project='.length);
    } else if (arg === '--target-url' && argv[i + 1]) {
      cliTargetUrl = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--target-url=')) {
      cliTargetUrl = arg.slice('--target-url='.length);
    } else if (arg === '--report-format' && argv[i + 1]) {
      const val = argv[i + 1];
      if (val === 'native' || val === 'playwright_json') cliFormat = val;
      i += 1;
    } else if (arg === '--wait-mode' && argv[i + 1]) {
      const val = argv[i + 1];
      if (val === 'callback' || val === 'container_exit_zero') cliWaitMode = val;
      i += 1;
    } else {
      extraPlaywrightArgs.push(arg);
    }
  }

  const runId = parsePositiveInt(env.TEST_RUN_ID, 0);
  const ciGateRunIdRaw = parsePositiveInt(env.CI_GATE_RUN_ID, 0);
  const nocobaseInternalUrl = env.NOCOBASE_INTERNAL_URL?.trim().replace(/\/+$/, '') || undefined;

  const rawTargetUrl = (cliTargetUrl || env.TARGET_BASE_URL || '').trim();
  const targetBaseUrl = (rawTargetUrl || 'http://localhost:13000').replace(/\/+$/, '');

  const manifestUrl = rewriteDockerLoopbackUrl(env.NOCOBASE_MANIFEST_URL, nocobaseInternalUrl);
  const reportUrl = rewriteDockerLoopbackUrl(env.NOCOBASE_REPORT_URL, nocobaseInternalUrl);
  const reportToken = env.NOCOBASE_REPORT_TOKEN?.trim() || undefined;

  const envFormat = env.REPORT_FORMAT?.trim();
  const reportFormat: TestReportFormat =
    cliFormat ?? (envFormat === 'playwright_json' ? 'playwright_json' : 'native');

  const envWaitMode = env.WAIT_MODE?.trim();
  const defaultWaitMode: RunnerWaitMode = reportUrl && runId > 0 ? 'callback' : 'container_exit_zero';
  const waitMode: RunnerWaitMode =
    cliWaitMode ??
    (envWaitMode === 'callback' || envWaitMode === 'container_exit_zero' ? envWaitMode : defaultWaitMode);

  const playwrightGrep = (cliGrep ?? env.PLAYWRIGHT_GREP ?? '').trim() || undefined;
  const playwrightProject = (cliProject ?? env.PLAYWRIGHT_PROJECT ?? '').trim() || undefined;

  return {
    projectRoot,
    runId,
    ciGateRunId: ciGateRunIdRaw > 0 ? ciGateRunIdRaw : null,
    groupId: env.RUNNER_GROUP_ID?.trim() || undefined,
    attempt: Math.max(1, parsePositiveInt(env.RUNNER_ATTEMPT, 1)),
    tenantKey: env.TEST_TENANT_KEY?.trim() || 'default',
    pgSchema: env.PG_SCHEMA?.trim() || 'public',
    gitCommitSha: env.GIT_COMMIT_SHA?.trim() || 'local',
    gitBranch: env.GIT_BRANCH?.trim() || 'main',
    targetBaseUrl,
    targetBaseUrlExplicit: rawTargetUrl.length > 0,
    nocobaseInternalUrl,
    targetNocoBaseToken: env.TARGET_NOCOBASE_TOKEN?.trim() || undefined,
    browserCdpUrl: env.BROWSER_CDP_URL?.trim() || undefined,
    manifestUrl,
    reportUrl,
    reportToken,
    reportFormat,
    waitMode,
    autoDiscover: parseBooleanFlag(env.AUTO_DISCOVER_CASES, true),
    selectiveManifestFilter: parseBooleanFlag(env.SELECTIVE_MANIFEST_FILTER, true),
    playwrightGrep,
    playwrightProject,
    playwrightWorkers: Math.max(1, parsePositiveInt(env.PLAYWRIGHT_WORKERS, 2)),
    playwrightRetries: parsePositiveInt(env.PLAYWRIGHT_RETRIES, 0),
    dryRun,
    extraPlaywrightArgs,
  };
}
