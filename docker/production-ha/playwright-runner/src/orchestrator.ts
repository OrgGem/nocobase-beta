/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NocoBaseRunnerClient } from './nocobase-client';
import { buildPlaywrightFilterFromManifest, mapPlaywrightJsonToIngestCases } from './report-mapper';
import type {
  ExternalIngestCasePayload,
  ExternalIngestRunPayload,
  PlaywrightJsonReport,
  RunnerConfig,
  TestRunManifest,
} from './types';

export interface PlaywrightProcessResult {
  exitCode: number;
  stdoutTail: string;
  stderrTail: string;
}

export type SpawnPlaywrightFn = (params: {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}) => Promise<PlaywrightProcessResult>;

export interface OrchestratorRunSummary {
  runId: number;
  groupId?: string;
  attempt: number;
  targetBaseUrl: string;
  playwrightArgs: string[];
  playwrightExitCode: number;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  flakyCases: number;
  skippedCases: number;
  callbackSubmitted: boolean;
  callbackStatus: number;
  processExitCode: number;
  runnerError?: string;
}

function resolvePlaywrightCliPath(projectRoot: string): string {
  const candidates = [
    path.join(projectRoot, 'node_modules', '@playwright', 'test', 'cli.js'),
    path.join(projectRoot, 'node_modules', 'playwright', 'cli.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return require.resolve('@playwright/test/cli');
}

export const defaultSpawnPlaywright: SpawnPlaywrightFn = ({ args, cwd, env }) =>
  new Promise<PlaywrightProcessResult>((resolve, reject) => {
    const cliPath = resolvePlaywrightCliPath(cwd);
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutTail = '';
    let stderrTail = '';

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      process.stdout.write(text);
      stdoutTail = `${stdoutTail}${text}`.slice(-8_000);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      process.stderr.write(text);
      stderrTail = `${stderrTail}${text}`.slice(-8_000);
    });

    child.on('error', (err) => {
      reject(err);
    });

    child.on('close', (code) => {
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        stdoutTail,
        stderrTail,
      });
    });
  });

export async function runPlaywrightOrchestrator(
  config: RunnerConfig,
  deps?: {
    client?: NocoBaseRunnerClient;
    spawnPlaywright?: SpawnPlaywrightFn;
  },
): Promise<OrchestratorRunSummary> {
  const client = deps?.client ?? new NocoBaseRunnerClient();
  const spawnPlaywright = deps?.spawnPlaywright ?? defaultSpawnPlaywright;
  const runNonce = randomUUID().slice(0, 8);
  const scratchRoot = path.join(os.tmpdir(), 'nb-playwright-runs', `run-${config.runId || 'local'}-${runNonce}`);
  fs.mkdirSync(scratchRoot, { recursive: true });

  const jsonReportFile = path.join(scratchRoot, 'playwright-report.json');
  const manifestFile = path.join(scratchRoot, 'manifest.json');
  const artifactsDir = path.join(scratchRoot, 'artifacts');

  let manifest: TestRunManifest | null = null;
  let fatalError: string | undefined;

  try {
    if (config.manifestUrl) {
      console.log(`[nb-playwright-runner] Fetching run manifest from ${config.manifestUrl}`);
      try {
        manifest = await client.fetchRunManifest(config);
        if (manifest) {
          fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), 'utf8');
          console.log(
            `[nb-playwright-runner] Loaded manifest for run #${manifest.runId} (${manifest.cases.length} catalog case(s))`,
          );
        }
      } catch (error) {
        fatalError = error instanceof Error ? error.message : String(error);
        console.error(`[nb-playwright-runner] Manifest fetch error: ${fatalError}`);
      }
    }

    const effectiveTargetBaseUrl =
      !config.targetBaseUrlExplicit && manifest?.targetBaseUrl?.trim()
        ? manifest.targetBaseUrl.trim().replace(/\/+$/, '')
        : config.targetBaseUrl;

    const effectiveGroupId = config.groupId || manifest?.groupId || undefined;
    const effectiveAttempt = manifest?.attempt ? Math.max(1, manifest.attempt) : config.attempt;

    const selection = buildPlaywrightFilterFromManifest({
      manifest,
      explicitGrep: config.playwrightGrep,
      selectiveFilterEnabled: config.selectiveManifestFilter,
      projectRoot: config.projectRoot,
    });

    const pwArgs: string[] = ['test', ...selection.specFiles];
    pwArgs.push('--config', path.join(config.projectRoot, 'playwright.config.ts'));
    pwArgs.push('--output', artifactsDir);
    pwArgs.push('--workers', String(config.playwrightWorkers));
    pwArgs.push('--retries', String(config.playwrightRetries));

    if (config.playwrightProject) {
      pwArgs.push('--project', config.playwrightProject);
    }
    if (selection.grep) {
      pwArgs.push('--grep', selection.grep);
    }
    if (config.extraPlaywrightArgs.length > 0) {
      pwArgs.push(...config.extraPlaywrightArgs);
    }

    if (config.dryRun) {
      const plan = {
        runId: config.runId,
        groupId: effectiveGroupId,
        attempt: effectiveAttempt,
        targetBaseUrl: effectiveTargetBaseUrl,
        reportFormat: config.reportFormat,
        waitMode: config.waitMode,
        playwrightArgs: pwArgs,
        manifestCases: manifest?.cases.length ?? 0,
      };
      console.log(JSON.stringify(plan, null, 2));
      return {
        runId: config.runId,
        groupId: effectiveGroupId,
        attempt: effectiveAttempt,
        targetBaseUrl: effectiveTargetBaseUrl,
        playwrightArgs: pwArgs,
        playwrightExitCode: 0,
        totalCases: 0,
        passedCases: 0,
        failedCases: 0,
        flakyCases: 0,
        skippedCases: 0,
        callbackSubmitted: false,
        callbackStatus: 0,
        processExitCode: 0,
      };
    }

    let pwExec: PlaywrightProcessResult = { exitCode: 1, stdoutTail: '', stderrTail: '' };
    let parsedJsonReport: PlaywrightJsonReport | null = null;
    let mappedCases: ExternalIngestCasePayload[] = [];
    let runnerError = fatalError;

    if (!fatalError) {
      console.log(
        `[nb-playwright-runner] Executing Playwright against ${effectiveTargetBaseUrl} (schema=${config.pgSchema})`,
      );
      pwExec = await spawnPlaywright({
        args: pwArgs,
        cwd: config.projectRoot,
        env: {
          ...process.env,
          CI: 'true',
          TARGET_BASE_URL: effectiveTargetBaseUrl,
          PG_SCHEMA: config.pgSchema,
          TEST_TENANT_KEY: config.tenantKey,
          TEST_RUN_ID: String(config.runId || ''),
          NB_RUN_SCRATCH_DIR: scratchRoot,
          NB_MANIFEST_FILE: fs.existsSync(manifestFile) ? manifestFile : '',
          PLAYWRIGHT_JSON_OUTPUT_NAME: jsonReportFile,
          ...(config.targetNocoBaseToken ? { TARGET_NOCOBASE_TOKEN: config.targetNocoBaseToken } : {}),
          ...(config.browserCdpUrl ? { BROWSER_CDP_URL: config.browserCdpUrl } : {}),
        },
      });

      if (fs.existsSync(jsonReportFile)) {
        try {
          parsedJsonReport = JSON.parse(fs.readFileSync(jsonReportFile, 'utf8')) as PlaywrightJsonReport;
          const mapped = mapPlaywrightJsonToIngestCases(parsedJsonReport, {
            manifest,
            inlineEvidence: config.reportFormat === 'playwright_json',
          });
          mappedCases = mapped.cases;
          if (mapped.runnerError) {
            runnerError = mapped.runnerError;
          }
        } catch (parseErr) {
          runnerError = `Failed to parse Playwright JSON output: ${
            parseErr instanceof Error ? parseErr.message : String(parseErr)
          }`;
        }
      } else if (pwExec.exitCode !== 0) {
        runnerError = [
          `Playwright exited with code ${pwExec.exitCode} without generating JSON report.`,
          pwExec.stderrTail.trim() || pwExec.stdoutTail.trim(),
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, 2_000);
      }
    }

    const passedCases = mappedCases.filter((c) => c.status === 'passed').length;
    const failedCases = mappedCases.filter((c) => c.status === 'failed').length;
    const flakyCases = mappedCases.filter((c) => c.status === 'flaky').length;
    const skippedCases = mappedCases.filter((c) => c.status === 'skipped').length;

    let callbackSubmitted = false;
    let callbackStatus = 0;

    if (config.reportUrl && config.runId > 0) {
      const safeGroupSlug = (effectiveGroupId || 'default').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
      const reportId = `pw-run-${config.runId}-${safeGroupSlug}-a${effectiveAttempt}-${runNonce}`;

      const ingestPayload: ExternalIngestRunPayload =
        config.reportFormat === 'playwright_json' && parsedJsonReport && !runnerError
          ? {
              runId: config.runId,
              ...(effectiveGroupId ? { groupId: effectiveGroupId } : {}),
              attempt: effectiveAttempt,
              reportId,
              sequence: 1,
              format: 'playwright_json',
              autoDiscover: config.autoDiscover,
              report: parsedJsonReport,
              groupFinished: true,
              finished: true,
            }
          : {
              runId: config.runId,
              ...(effectiveGroupId ? { groupId: effectiveGroupId } : {}),
              attempt: effectiveAttempt,
              reportId,
              sequence: 1,
              format: 'native',
              autoDiscover: config.autoDiscover,
              cases: mappedCases,
              groupFinished: true,
              finished: true,
              ...(runnerError ? { runnerError } : {}),
            };

      try {
        console.log(
          `[nb-playwright-runner] Submitting ${mappedCases.length} case result(s) to ${config.reportUrl} (reportId=${reportId})`,
        );
        const submitRes = await client.submitRunReport(config, ingestPayload);
        callbackSubmitted = submitRes.submitted;
        callbackStatus = submitRes.status;
        console.log(`[nb-playwright-runner] Callback accepted with HTTP ${callbackStatus}`);
      } catch (submitErr) {
        const msg = submitErr instanceof Error ? submitErr.message : String(submitErr);
        console.error(`[nb-playwright-runner] Failed to deliver callback report: ${msg}`);
        runnerError = runnerError ? `${runnerError}; callback error: ${msg}` : msg;
      }
    }

    let processExitCode = 0;
    if (config.waitMode === 'callback' && config.reportUrl && config.runId > 0) {
      // When NocoBase received the structured case results over callback, exit 0 so CiGateWorkflowService
      // preserves case-level failed/diff_mismatch verdicts & flaky auto-retry instead of marking RUNNER_ERROR.
      processExitCode = callbackSubmitted && !fatalError ? 0 : 1;
    } else {
      processExitCode = pwExec.exitCode === 0 && !runnerError && failedCases === 0 ? 0 : 1;
    }

    return {
      runId: config.runId,
      groupId: effectiveGroupId,
      attempt: effectiveAttempt,
      targetBaseUrl: effectiveTargetBaseUrl,
      playwrightArgs: pwArgs,
      playwrightExitCode: pwExec.exitCode,
      totalCases: mappedCases.length,
      passedCases,
      failedCases,
      flakyCases,
      skippedCases,
      callbackSubmitted,
      callbackStatus,
      processExitCode,
      ...(runnerError ? { runnerError } : {}),
    };
  } finally {
    fs.rmSync(scratchRoot, { recursive: true, force: true });
  }
}
