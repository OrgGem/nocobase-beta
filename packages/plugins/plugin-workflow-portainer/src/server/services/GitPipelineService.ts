/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model, Transaction } from '@nocobase/database';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  Instruction,
  JOB_STATUS,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import type Application from '@nocobase/server';
import {
  DEFAULT_BUILD_TIMEOUT_MS,
  DEFAULT_IMAGE_KEEP_COUNT,
  DEFAULT_IMAGE_MAX_AGE_DAYS,
  DEFAULT_POLL_INTERVAL_SEC,
  DEFAULT_PROTECTED_IMAGE_TAGS,
  DEFAULT_TIMEOUT_MS,
  GIT_PIPELINE_WORKFLOW_KEY,
  INSTRUCTION_TYPES,
  MAX_POLL_INTERVAL_SEC,
  MIN_POLL_INTERVAL_SEC,
  normalizeDeployCooldownBufferSec,
  PLUGIN_NAMESPACE,
  PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
  PORTAINER_GIT_PIPELINES_COLLECTION,
  SECRET_MASK,
} from '../../shared/constants';
import { isLikelySensitiveKey } from '../../shared/env';
import type {
  BuildWaitMode,
  GitPipelineTriggerSource,
  ID,
  PortainerBuiltServiceArtifact,
  PortainerContainerInspectSummary,
  PortainerContainerSummary,
  PortainerGitPipelineRecord,
  PortainerGitPipelineRunRecord,
  PortainerGitPipelineStageSummary,
  PortainerImageCleanupResult,
} from '../../shared/types';
import { redactLogText, resolvePortainerInstance, type PortainerLogFn } from '../instructions/helpers';
import { executePortainerRedeploy } from '../instructions/PortainerStackRedeployInstruction';
import { fetchRemoteBranchHead } from './GitBranchWatcher';
import { clampTimeoutMs, PortainerApiError, splitDockerImageRef, summarizeContainersHealth } from './PortainerClient';
import {
  clampImageKeepCount,
  clampImageMaxAgeDays,
  evaluateAndCleanupImages,
  extractComposeServiceImages,
  KNOWN_BUILDER_REPOS,
  parsePatternList,
  resolvePipelineImageScope,
} from './PortainerImageService';

const WORKFLOW_TIMEOUT_MS = 3_600_000;
const SCHEDULER_TICK_MS = 30_000;
const STARTUP_CATCHUP_DELAY_MS = 3_000;
const ERROR_RETRY_INTERVAL_MS = 60_000;
const ORPHANED_RUN_GRACE_MS = 60_000;
const STOP_DRAIN_TIMEOUT_MS = 3_000;

interface LockHandleLike {
  runExclusive<T>(fn: () => Promise<T>, ttl: number): Promise<T>;
}

interface LockManagerLike {
  tryAcquire?: (key: string, timeout?: number) => Promise<LockHandleLike>;
}

interface LoggerLike {
  info?: (msg: string, meta?: Record<string, unknown>) => unknown;
  warn?: (msg: string, meta?: Record<string, unknown>) => unknown;
  error?: (msg: string, meta?: Record<string, unknown>) => unknown;
}

function toTimestampMs(raw: unknown): number {
  if (raw instanceof Date) {
    return raw.getTime();
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : Number.NaN;
  }
  if (typeof raw === 'string' && raw.trim()) {
    return Date.parse(raw);
  }
  return Number.NaN;
}

function isLockContentionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const rec = error as { name?: unknown; message?: unknown };
  if (rec.name === 'LockAcquireError') {
    return true;
  }
  const msg = typeof rec.message === 'string' ? rec.message : '';
  return /lock\s+(is\s+locked|acquire\s+timed\s+out)/i.test(msg);
}

export async function assertDirectDeployAllowed(app: Application, pipelineId: number, transaction?: Transaction) {
  if (!app.db.getCollection('ciPipelines')) return;
  const gate = await app.db.getRepository('ciPipelines').findOne({
    filter: {
      portainerPipelineId: pipelineId,
      enabled: true,
      deployGateMode: { $in: ['gate_deploy', 'manual_on_diff_mismatch'] },
    },
    fields: ['id'],
    transaction,
  });
  if (gate) {
    throw new PortainerApiError(
      app.i18n.t('An active CI gate controls this pipeline. Keep runtime auto-deploy disabled.', {
        ns: PLUGIN_NAMESPACE,
      }),
      { code: 'CI_GATE_REQUIRED', status: 409 },
    );
  }
}

export function clampPollIntervalSec(raw?: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_POLL_INTERVAL_SEC;
  }
  return Math.min(MAX_POLL_INTERVAL_SEC, Math.max(MIN_POLL_INTERVAL_SEC, Math.trunc(num)));
}

export function sanitizeDockerTagBranch(branch: string): string {
  return (
    branch
      .trim()
      .replace(/^refs\/heads\//, '')
      .replace(/[^A-Za-z0-9_.-]+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 80) || 'branch'
  );
}

export function renderImageTagTemplate(
  template: string | null | undefined,
  vars: { sha: string; shortSha: string; branch: string; startedAt: Date },
): string {
  const raw = String(template ?? '').trim() || '{{shortSha}}';
  const branchSlug = sanitizeDockerTagBranch(vars.branch);
  // Server local time, so the container's TZ decides which day and hour end up in the tag.
  const at = vars.startedAt;
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  return raw
    .replace(/\{\{\s*date\s*\}\}/g, date)
    .replace(/\{\{\s*time\s*\}\}/g, time)
    .replace(/\{\{\s*shortSha\s*\}\}/g, vars.shortSha)
    .replace(/\{\{\s*sha\s*\}\}/g, vars.sha)
    .replace(/\{\{\s*branch\s*\}\}/g, branchSlug);
}

export function buildGitDynamicEnv(params: {
  injectGitEnv: boolean;
  imageTagEnvName?: string | null;
  imageTagTemplate?: string | null;
  commitSha: string;
  branch: string;
  startedAt: Date;
}): Record<string, string> {
  const shortSha = params.commitSha.slice(0, 7);
  const env: Record<string, string> = {};
  if (params.injectGitEnv) {
    env.GIT_COMMIT_SHA = params.commitSha;
    env.GIT_SHORT_SHA = shortSha;
    env.GIT_BRANCH = params.branch;
  }
  const tagName = String(params.imageTagEnvName ?? '').trim();
  if (tagName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tagName)) {
    env[tagName] = renderImageTagTemplate(params.imageTagTemplate, {
      sha: params.commitSha,
      shortSha,
      branch: params.branch,
      startedAt: params.startedAt,
    });
  }
  return env;
}

function normalizeGitComparableUrl(rawUrl?: string | null): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl.trim());
    return `${u.host.toLowerCase()}/${u.pathname
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '')
      .toLowerCase()}`;
  } catch {
    return rawUrl
      .trim()
      .replace(/\.git$/i, '')
      .toLowerCase();
  }
}

function sameGitRepository(urlA?: string | null, urlB?: string | null): boolean {
  const a = normalizeGitComparableUrl(urlA);
  const b = normalizeGitComparableUrl(urlB);
  return Boolean(a && b && a === b);
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PortainerApiError('Pipeline execution aborted', { code: 'ECONNABORTED' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new PortainerApiError('Pipeline execution aborted', { code: 'ECONNABORTED' }));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RolloutResult {
  instanceId: number;
  endpointId?: number | null;
  stackName?: string | null;
  containers: PortainerContainerSummary[];
  healthy: boolean;
  runningCount: number;
  totalCount: number;
  composeProject?: boolean;
  containerInspectionError?: string;
}

type RolloutErrorCode = 'UNHEALTHY_RUNTIME_STACK' | 'BUILD_CONTAINER_FAILED';

function rolloutError(message: string, code: RolloutErrorCode): PortainerApiError {
  return new PortainerApiError(message, { code, status: 502 });
}

/** A redeploy that cannot be inspected, or left a Compose stack empty, proves nothing. */
function assertRolloutInspected(rollout: RolloutResult, label: string, code: RolloutErrorCode): void {
  if (rollout.containerInspectionError) {
    throw rolloutError(
      `${label} stack "${rollout.stackName}" could not be inspected: ${rollout.containerInspectionError}`,
      code,
    );
  }
  if (rollout.composeProject && rollout.containers.length === 0) {
    throw rolloutError(`${label} stack "${rollout.stackName}" has no containers after redeploy`, code);
  }
}

/** Watches a settled stack over a short window so crash loops and pending health checks cannot pass on one sample. */
export async function verifySettledStack(params: {
  app: Application;
  rollout: RolloutResult;
  label: string;
  errorCode: RolloutErrorCode;
  allowCleanExit?: boolean;
  signal: AbortSignal;
  stabilityMs: number;
  pollIntervalMs: number;
  deadlineMs: number;
}): Promise<void> {
  const { rollout, label, errorCode, allowCleanExit = false, signal } = params;
  assertRolloutInspected(rollout, label, errorCode);
  // Swarm and Kubernetes stacks expose no compose-labelled containers to watch.
  if (rollout.containers.length === 0) return;
  const stack = `${label} stack "${rollout.stackName}"`;
  if (!allowCleanExit && !rollout.healthy) {
    throw rolloutError(
      `${stack} settled with unhealthy or stopped containers (${rollout.runningCount}/${rollout.totalCount} running)`,
      errorCode,
    );
  }

  const instance = await resolvePortainerInstance(params.app, rollout.instanceId);
  const endpointId = Number(rollout.endpointId);

  const filterActiveRunning = async (
    containers: PortainerContainerSummary[],
    phase: 'initial' | 'poll',
  ): Promise<PortainerContainerSummary[]> => {
    if (!allowCleanExit) {
      if (!summarizeContainersHealth(containers).healthy) {
        throw rolloutError(`${stack} became unhealthy or stopped right after the redeploy`, errorCode);
      }
      return containers;
    }
    if (containers.length === 0) {
      throw rolloutError(`${stack} lost all containers right after the redeploy`, errorCode);
    }
    const running: PortainerContainerSummary[] = [];
    for (const container of containers) {
      if (container.state === 'running' && container.healthy) {
        running.push(container);
        continue;
      }
      if (container.state === 'exited') {
        const inspected = await instance.client.inspectContainer(endpointId, container.id, signal);
        if (inspected.exitCode === 0 && !inspected.oomKilled) continue;
      }
      throw rolloutError(
        phase === 'initial'
          ? `${stack} settled with failed container "${container.name}" (${container.status || container.state})`
          : `${stack} failed container "${container.name}" right after the redeploy (${
              container.status || container.state
            })`,
        errorCode,
      );
    }
    return running;
  };

  let running = await filterActiveRunning(rollout.containers, 'initial');
  if (running.length === 0) return;

  const readStartTimes = async (containers: PortainerContainerSummary[]) => {
    const inspected = await Promise.all(
      containers.map((c) => instance.client.inspectContainer(endpointId, c.id, signal)),
    );
    return new Map(inspected.map((c) => [c.id, c.startedAt ?? '']));
  };

  const initialStartTimes = await readStartTimes(running);
  const stableAfterMs = Date.now() + params.stabilityMs;
  for (;;) {
    const starting = running.some((c) => /health: starting/i.test(c.status));
    if (!starting && Date.now() >= stableAfterMs) break;
    if (starting && Date.now() >= params.deadlineMs) {
      throw rolloutError(`${stack} health check did not pass before the timeout`, errorCode);
    }
    await sleepWithAbort(params.pollIntervalMs, signal);
    const listed = await instance.client.listStackContainers(endpointId, String(rollout.stackName ?? ''), signal);
    running = await filterActiveRunning(listed, 'poll');
    if (running.length === 0) return;
  }

  const finalStartTimes = await readStartTimes(running);
  const restarted =
    (!allowCleanExit && finalStartTimes.size !== initialStartTimes.size) ||
    Array.from(finalStartTimes.entries()).some(([id, startedAt]) => initialStartTimes.get(id) !== startedAt);
  if (restarted) {
    throw rolloutError(`${stack} restarted containers right after the redeploy`, errorCode);
  }
}

export async function waitForBuildStackExitZero(params: {
  app: Application;
  instanceId?: ID | null;
  endpointId: number;
  stackId: number;
  stackName: string;
  redeployStartedAtMs: number;
  timeoutMs: number;
  pollIntervalMs?: number;
  clockSkewToleranceMs?: number;
  signal?: AbortSignal;
  appendLog?: PortainerLogFn;
  onSuccessLogs?: (logTail: string) => void;
}): Promise<PortainerContainerInspectSummary[]> {
  const instance = await resolvePortainerInstance(params.app, params.instanceId ?? null);
  const pollInterval = Math.max(50, params.pollIntervalMs ?? 1500);
  const envSkewMs = Number(process.env.PORTAINER_BUILD_CLOCK_SKEW_MS);
  const skewMs = Math.max(
    0,
    Number.isFinite(params.clockSkewToleranceMs)
      ? Number(params.clockSkewToleranceMs)
      : Number.isFinite(envSkewMs)
        ? envSkewMs
        : 0,
  );
  const freshnessCutoffMs = params.redeployStartedAtMs - skewMs;
  const deadline = params.redeployStartedAtMs + clampTimeoutMs(params.timeoutMs, DEFAULT_BUILD_TIMEOUT_MS);
  const emptyGraceDeadline = Math.min(deadline, Date.now() + 10_000);
  let restartedStaleExited = false;
  let staleBuilderIds: Set<string> | undefined;
  let lastLoggedStates = '';

  for (;;) {
    if (params.signal?.aborted) {
      throw new PortainerApiError('Build container wait aborted', { code: 'ECONNABORTED' });
    }
    const listed = await instance.client.listStackContainers(params.endpointId, params.stackName, params.signal);
    if (listed.length === 0) {
      if (Date.now() < emptyGraceDeadline) {
        await sleepWithAbort(pollInterval, params.signal);
        continue;
      }
      throw new PortainerApiError(
        `Build stack "${params.stackName}" (#${params.stackId}) has no containers to verify exit status`,
        { code: 'NO_BUILD_CONTAINERS', status: 502 },
      );
    }

    const inspected = await Promise.all(
      listed.map((c) => instance.client.inspectContainer(params.endpointId, c.id, params.signal)),
    );

    const stateSnapshot = inspected.map((c) => `${c.name || c.id}:${c.state}`).join(', ');
    if (stateSnapshot && stateSnapshot !== lastLoggedStates) {
      lastLoggedStates = stateSnapshot;
      params.appendLog?.('BUILD_PROGRESS', `Builder container state(s): ${stateSnapshot}`);
    }

    const anyActive = inspected.some(
      (c) => c.running || ['created', 'running', 'restarting', 'paused', 'removing'].includes(c.state),
    );

    // Stack settlement does not guarantee that Docker has published the new exit state yet.
    const allFresh = inspected.every((c) => {
      const finished = Date.parse(c.finishedAt ?? '');
      return finished >= freshnessCutoffMs && (!c.startedAt || Date.parse(c.startedAt) >= freshnessCutoffMs);
    });
    const allStale =
      !anyActive &&
      inspected.every(
        (c) =>
          c.state === 'exited' &&
          c.finishedAt &&
          !c.finishedAt.startsWith('0001-') &&
          Date.parse(c.finishedAt) < freshnessCutoffMs &&
          (!c.startedAt || Date.parse(c.startedAt) < freshnessCutoffMs),
      );
    const deadContainer = !anyActive ? inspected.find((c) => c.state === 'dead') : undefined;
    if (deadContainer) {
      const logTail = await instance.client
        .getContainerLogs(params.endpointId, deadContainer.id, 80, params.signal)
        .catch(() => '');
      const cleanTail = redactLogText(logTail.trim()).slice(-2000);
      throw new PortainerApiError(
        `Build container "${deadContainer.name || deadContainer.id}" failed (state=dead, exitCode=${
          deadContainer.exitCode ?? 'unknown'
        })${cleanTail ? `:\n${cleanTail}` : ''}`,
        { code: 'BUILD_CONTAINER_FAILED', status: 502 },
      );
    }

    // Confirm the same exited builders on a second poll before issuing any start.
    const sameBuilders =
      staleBuilderIds?.size === inspected.length && inspected.every((c) => staleBuilderIds.has(c.id));
    staleBuilderIds = allStale ? new Set(inspected.map((c) => c.id)) : undefined;
    if (allStale && sameBuilders && !restartedStaleExited && Date.now() < deadline) {
      const stack = await instance.client.getRawStack(params.stackId, params.signal);
      const status = Number(stack.Status);
      if (status === 1) {
        // Portainer keeps one-shot stacks Active after their containers exit and rejects startStack with 409.
        params.appendLog?.('BUILD_RESTART', `Starting exited builders in active stack "${params.stackName}"`);
        await Promise.all(inspected.map((c) => instance.client.startContainer(params.endpointId, c.id, params.signal)));
        restartedStaleExited = true;
        continue;
      }
      if (status === 2) {
        params.appendLog?.('BUILD_RESTART', `Restarting previously exited builder stack "${params.stackName}"`);
        const started = await instance.client.startStack(params.stackId, params.endpointId, params.signal);
        await instance.client.waitForStackSettlement(params.stackId, started, {
          timeoutMs: params.timeoutMs,
          pollIntervalMs: pollInterval,
          signal: params.signal,
        });
        restartedStaleExited = true;
        continue;
      }
      if (status === 4) {
        throw new PortainerApiError(`Portainer Stack #${params.stackId} entered error status`, {
          code: 'DEPLOYMENT_FAILED',
          status: 502,
        });
      }
    }

    if (!anyActive && allFresh) {
      const failed = inspected.find((c) => c.state !== 'exited' || c.exitCode !== 0 || c.oomKilled);
      if (failed) {
        const logTail = await instance.client
          .getContainerLogs(params.endpointId, failed.id, 80, params.signal)
          .catch(() => '');
        const cleanTail = redactLogText(logTail.trim()).slice(-2000);
        const reason = failed.oomKilled
          ? 'OOMKilled'
          : `state=${failed.state}, exitCode=${failed.exitCode ?? 'unknown'}`;
        throw new PortainerApiError(
          `Build container "${failed.name || failed.id}" failed (${reason})${cleanTail ? `:\n${cleanTail}` : ''}`,
          { code: 'BUILD_CONTAINER_FAILED', status: 502 },
        );
      }
      if (params.onSuccessLogs && inspected[0]) {
        const successTail = await instance.client
          .getContainerLogs(params.endpointId, inspected[0].id, 80, params.signal)
          .catch(() => '');
        const cleanSuccess = redactLogText(successTail.trim()).slice(-3000);
        if (cleanSuccess) {
          params.onSuccessLogs(cleanSuccess);
        }
      }
      return inspected;
    }

    if (Date.now() >= deadline) {
      throw new PortainerApiError(
        `Timed out waiting for build stack "${params.stackName}" containers to exit with code 0`,
        { code: 'BUILD_TIMEOUT', status: 504 },
      );
    }

    await sleepWithAbort(pollInterval, params.signal);
  }
}

export function serializePipelineRow(
  row: Model,
  repoMap?: Map<string, { name: string; repoUrl: string }>,
): PortainerGitPipelineRecord {
  const repoId = Number(row.get('gitRepositoryId'));
  const repoMeta = repoMap?.get(String(repoId));
  return {
    id: Number(row.get('id')),
    name: String(row.get('name') ?? ''),
    enabled: row.get('enabled') !== false,
    gitRepositoryId: repoId,
    gitRepositoryName: repoMeta?.name ?? null,
    gitRepositoryUrl: repoMeta?.repoUrl ?? null,
    branch: String(row.get('branch') ?? 'main'),
    pollIntervalSec: clampPollIntervalSec(row.get('pollIntervalSec')),
    lastKnownSha: (row.get('lastKnownSha') as string | null) ?? null,
    lastCheckedAt: row.get('lastCheckedAt') ? new Date(String(row.get('lastCheckedAt'))).toISOString() : null,
    lastCheckError: (row.get('lastCheckError') as string | null) ?? null,
    injectGitEnv: row.get('injectGitEnv') !== false,
    imageTagEnvName: (row.get('imageTagEnvName') as string | null) ?? null,
    imageTagTemplate: (row.get('imageTagTemplate') as string | null) ?? '{{shortSha}}',
    buildInstanceId: row.get('buildInstanceId') != null ? Number(row.get('buildInstanceId')) : null,
    buildEndpointId: row.get('buildEndpointId') != null ? Number(row.get('buildEndpointId')) : null,
    buildStackId: Number(row.get('buildStackId')),
    buildStackName: (row.get('buildStackName') as string | null) ?? null,
    buildGitReference: (row.get('buildGitReference') as string | null) ?? null,
    buildRepullImage: row.get('buildRepullImage') !== false,
    buildPrune: Boolean(row.get('buildPrune')),
    buildWaitMode: row.get('buildWaitMode') === 'container_exit_zero' ? 'container_exit_zero' : 'settlement',
    buildEnvText: (row.get('buildEnvText') as string | null) ?? null,
    buildTimeoutMs: clampTimeoutMs(
      Number(row.get('buildTimeoutMs') ?? DEFAULT_BUILD_TIMEOUT_MS),
      DEFAULT_BUILD_TIMEOUT_MS,
    ),
    deployEnabled: Boolean(row.get('deployEnabled')),
    deployInstanceId: row.get('deployInstanceId') != null ? Number(row.get('deployInstanceId')) : null,
    deployEndpointId: row.get('deployEndpointId') != null ? Number(row.get('deployEndpointId')) : null,
    deployStackId: row.get('deployStackId') != null ? Number(row.get('deployStackId')) : null,
    deployStackName: (row.get('deployStackName') as string | null) ?? null,
    deployGitReference: (row.get('deployGitReference') as string | null) ?? null,
    deployRepullImage: row.get('deployRepullImage') !== false,
    deployPrune: Boolean(row.get('deployPrune')),
    deployEnvText: (row.get('deployEnvText') as string | null) ?? null,
    deployWaitCooldown: row.get('deployWaitCooldown') !== false,
    deployCooldownBufferSec: normalizeDeployCooldownBufferSec(row.get('deployCooldownBufferSec')),
    deployTimeoutMs: clampTimeoutMs(Number(row.get('deployTimeoutMs') ?? DEFAULT_TIMEOUT_MS), DEFAULT_TIMEOUT_MS),
    imageRepoFilter: (row.get('imageRepoFilter') as string | null) ?? null,
    imageCleanupEnabled: Boolean(row.get('imageCleanupEnabled')),
    imageKeepCount: clampImageKeepCount(row.get('imageKeepCount'), DEFAULT_IMAGE_KEEP_COUNT),
    imageMaxAgeDays: clampImageMaxAgeDays(row.get('imageMaxAgeDays'), DEFAULT_IMAGE_MAX_AGE_DAYS),
    imageProtectedTags: (row.get('imageProtectedTags') as string | null) ?? DEFAULT_PROTECTED_IMAGE_TAGS,
    imagePruneDangling: row.get('imagePruneDangling') !== false,
    imagePruneBuildCache: Boolean(row.get('imagePruneBuildCache')),
    lastRunId: row.get('lastRunId') != null ? Number(row.get('lastRunId')) : null,
    lastRunState: (row.get('lastRunState') as PortainerGitPipelineRecord['lastRunState']) ?? null,
    lastRunAt: row.get('lastRunAt') ? new Date(String(row.get('lastRunAt'))).toISOString() : null,
    createdAt: row.get('createdAt') ? new Date(String(row.get('createdAt'))).toISOString() : undefined,
    updatedAt: row.get('updatedAt') ? new Date(String(row.get('updatedAt'))).toISOString() : undefined,
  };
}

export function serializePipelineRunRow(row: Model): PortainerGitPipelineRunRecord {
  const rawEnv = row.get('appliedEnv') as Record<string, string> | null | undefined;
  let maskedEnv: Record<string, string> | null = null;
  if (rawEnv && typeof rawEnv === 'object') {
    maskedEnv = {};
    for (const [k, v] of Object.entries(rawEnv)) {
      maskedEnv[k] = isLikelySensitiveKey(k) ? SECRET_MASK : String(v ?? '');
    }
  }
  const rawLogs = row.get('logs');
  return {
    id: Number(row.get('id')),
    pipelineId: Number(row.get('pipelineId')),
    gitRepositoryId: Number(row.get('gitRepositoryId')),
    branch: String(row.get('branch') ?? ''),
    commitSha: String(row.get('commitSha') ?? ''),
    previousSha: (row.get('previousSha') as string | null) ?? null,
    commitMessage: (row.get('commitMessage') as string | null) ?? null,
    triggeredBy: row.get('triggeredBy') === 'manual' ? 'manual' : 'schedule',
    workflowId: row.get('workflowId') != null ? Number(row.get('workflowId')) : null,
    executionId: row.get('executionId') != null ? Number(row.get('executionId')) : null,
    state: (row.get('state') as PortainerGitPipelineRunRecord['state']) ?? 'queued',
    currentStage: (row.get('currentStage') as PortainerGitPipelineRunRecord['currentStage']) ?? 'queued',
    deployEnabled: Boolean(row.get('deployEnabled')),
    appliedEnv: maskedEnv,
    buildResult: (row.get('buildResult') as PortainerGitPipelineStageSummary | null) ?? null,
    deployResult: (row.get('deployResult') as PortainerGitPipelineRunRecord['deployResult']) ?? null,
    cleanupResult: (row.get('cleanupResult') as PortainerGitPipelineRunRecord['cleanupResult']) ?? null,
    logs: typeof rawLogs === 'string' && rawLogs ? redactLogText(rawLogs) : null,
    errorMessage: (row.get('errorMessage') as string | null) ?? null,
    startedAt: row.get('startedAt') ? new Date(String(row.get('startedAt'))).toISOString() : null,
    finishedAt: row.get('finishedAt') ? new Date(String(row.get('finishedAt'))).toISOString() : null,
    durationMs: row.get('durationMs') != null ? Number(row.get('durationMs')) : null,
    createdAt: row.get('createdAt') ? new Date(String(row.get('createdAt'))).toISOString() : undefined,
  };
}

export class PortainerGitPipelineInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly service: GitPipelineService,
  ) {
    super(workflow);
  }

  private async buildPipelineFailureResult(runId: ID, error: unknown, startedAt: Date) {
    const finishedAt = new Date();
    const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
    const message = error instanceof Error ? error.message : String(error);
    const errorCode = error instanceof PortainerApiError ? error.code ?? 'PIPELINE_ERROR' : 'PIPELINE_ERROR';
    const httpStatus = error instanceof PortainerApiError ? error.status ?? null : null;
    const runRow = await this.workflow.db
      .getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION)
      ?.findOne({ filterByTk: Number(runId) })
      .catch(() => null);
    const serialized = runRow ? serializePipelineRunRow(runRow) : null;
    const failedStage = serialized?.buildResult ? 'deploy' : 'build';

    return {
      ...(serialized ?? { id: Number(runId), state: 'failed' }),
      error: message,
      errorMessage: serialized?.errorMessage ?? message,
      errorCode,
      httpStatus,
      failedStage,
      _input: serialized
        ? {
            runId: serialized.id,
            pipelineId: serialized.pipelineId,
            gitRepositoryId: serialized.gitRepositoryId,
            branch: serialized.branch,
            commitSha: serialized.commitSha,
            triggeredBy: serialized.triggeredBy,
            deployEnabled: serialized.deployEnabled,
          }
        : { runId: Number(runId) },
      _meta: {
        phase: 'failed',
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs,
      },
      _error: {
        code: errorCode,
        stage: failedStage,
        message: redactLogText(message),
        httpStatus,
      },
    };
  }

  async run(node: FlowNodeModel, prevJob: JobModel | null, processor: Processor, options?: { signal?: AbortSignal }) {
    const startedAt = new Date();
    const context = processor.execution.context as { data?: { id?: ID } } | undefined;
    const runId = context?.data?.id;
    if (runId == null) {
      const msg = 'Pipeline run ID is missing in workflow context';
      return {
        status: JOB_STATUS.ERROR,
        result: {
          error: msg,
          _error: { code: 'MISSING_RUN_ID', stage: 'resolve_input', message: msg },
        },
        log: `${startedAt.toISOString()} [ERROR] ${msg}`,
      };
    }

    const logs: string[] = [`${startedAt.toISOString()} [START] Claiming Portainer Git pipeline run #${runId}`];
    const appendLog: PortainerLogFn = (stage, message) => {
      logs.push(`${new Date().toISOString()} [${stage}] ${redactLogText(message)}`);
    };

    if (processor.isInstructionSync(node)) {
      try {
        const result = await this.service.executeRun(
          runId,
          processor.execution.id,
          processor.execution.workflowId,
          options?.signal,
          appendLog,
        );
        return { status: JOB_STATUS.RESOLVED, result, log: logs.join('\n') };
      } catch (error) {
        appendLog('ERROR', error instanceof Error ? error.message : String(error));
        return {
          status: JOB_STATUS.FAILED,
          result: await this.buildPipelineFailureResult(runId, error, startedAt),
          log: logs.join('\n'),
        };
      }
    }

    const savedJob = processor.saveJob({
      status: JOB_STATUS.PENDING,
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId: prevJob?.id ?? null,
      result: {
        _input: { runId: Number(runId), executionId: processor.execution.id },
        _meta: { phase: 'running', startedAt: startedAt.toISOString() },
      },
      log: logs.join('\n'),
    });
    const abort = processor.createBackgroundAbortHandle();
    try {
      await processor.exit();
    } catch (error) {
      abort.dispose();
      throw error;
    }

    const settle = async () => {
      let status: number = JOB_STATUS.RESOLVED;
      let result: unknown;
      try {
        result = await this.service.executeRun(
          runId,
          processor.execution.id,
          processor.execution.workflowId,
          abort.signal,
          appendLog,
        );
      } catch (error) {
        appendLog('ERROR', error instanceof Error ? error.message : String(error));
        status = abort.signal.aborted ? JOB_STATUS.ABORTED : JOB_STATUS.FAILED;
        result = await this.buildPipelineFailureResult(runId, error, startedAt);
      } finally {
        abort.dispose();
      }

      if (this.service.isStopping()) {
        return;
      }
      const job = (await this.workflow.db.getRepository('jobs').findOne({
        filterByTk: savedJob.id,
      })) as JobModel | null;
      if (!job) return;
      const execution = await job.getExecution();
      const expired = await this.workflow.abortExecutionIfExpired(execution);
      if (expired) return;
      await execution.reload();
      if (execution.status !== EXECUTION_STATUS.STARTED) return;

      const [updatedCount] = await this.workflow.db.getRepository('jobs').update({
        filter: { id: savedJob.id, status: JOB_STATUS.PENDING },
        values: { status, result, log: logs.join('\n') },
      });
      if (updatedCount) {
        const refreshed = (await this.workflow.db.getRepository('jobs').findOne({
          filterByTk: savedJob.id,
        })) as JobModel | null;
        if (refreshed && !this.service.isStopping()) {
          await this.workflow.resume(refreshed);
        }
      }
    };

    settle().catch((error) => {
      processor.logger.error('[plugin-workflow-portainer] git pipeline async job settle failed', { runId, error });
    });
  }

  async resume(_node: FlowNodeModel, job: JobModel) {
    return job;
  }
}

export class GitPipelineService {
  private timer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private tickPromise: Promise<void> | null = null;
  private stopping = false;
  private startedAtMs = 0;
  private startupCatchUpPending = false;
  private activeControllers = new Set<AbortController>();
  private activeRuns = new Set<Promise<unknown>>();
  private containerPollIntervalMs?: number;
  private deployStabilityMs = 10_000;
  private cancelPollIntervalMs = 2_000;
  private startupDelayMs?: number;

  constructor(
    private readonly app: Application,
    private readonly workflow?: WorkflowPlugin,
    options?: { containerPollIntervalMs?: number; startupDelayMs?: number },
  ) {
    this.containerPollIntervalMs = options?.containerPollIntervalMs;
    this.startupDelayMs = options?.startupDelayMs;
  }

  private getLogger(): LoggerLike | undefined {
    const appWithLog = this.app as unknown as { logger?: LoggerLike; log?: LoggerLike };
    return appWithLog.logger ?? appWithLog.log;
  }

  private async runWithSchedulerLock(key: string, ttlMs: number, fn: () => Promise<void>): Promise<boolean> {
    const lockManager = (this.app as unknown as { lockManager?: LockManagerLike }).lockManager;
    if (!lockManager || typeof lockManager.tryAcquire !== 'function') {
      await fn();
      return true;
    }

    let lock: LockHandleLike;
    try {
      lock = await lockManager.tryAcquire(key, 0);
    } catch (error) {
      if (!isLockContentionError(error)) {
        this.getLogger()?.warn?.('[plugin-workflow-portainer] Failed to acquire scheduler lock', {
          lockKey: key,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return false;
    }
    if (!lock) {
      return false;
    }
    await lock.runExclusive(fn, ttlMs);
    return true;
  }

  private scheduleTick(): void {
    if (this.stopping || this.tickPromise) {
      return;
    }
    this.tickPromise = this.tick()
      .catch((error) => {
        this.getLogger()?.error?.('[plugin-workflow-portainer] git pipeline tick failed', { error });
      })
      .finally(() => {
        this.tickPromise = null;
      });
  }

  isStopping(): boolean {
    return this.stopping;
  }

  async start(): Promise<void> {
    this.stopping = false;
    if (!this.timer) {
      this.startedAtMs = Date.now();
      this.startupCatchUpPending = true;
    }
    await this.provisionWorkflow().catch((error) => {
      this.getLogger()?.error?.('[plugin-workflow-portainer] failed to provision git pipeline workflow', { error });
    });
    if (this.stopping) {
      return;
    }
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.scheduleTick();
      }, SCHEDULER_TICK_MS);
      this.timer.unref?.();

      const delayMs =
        typeof this.startupDelayMs === 'number' && Number.isFinite(this.startupDelayMs) && this.startupDelayMs >= 0
          ? this.startupDelayMs
          : STARTUP_CATCHUP_DELAY_MS;
      if (this.startupTimer) {
        clearTimeout(this.startupTimer);
      }
      this.startupTimer = setTimeout(() => {
        this.startupTimer = null;
        this.scheduleTick();
      }, delayMs);
      this.startupTimer.unref?.();

      this.getLogger()?.info?.(
        `[plugin-workflow-portainer] Git pipeline scheduler started (tick=${SCHEDULER_TICK_MS}ms, startupCatchUpDelay=${delayMs}ms)`,
      );
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.startupCatchUpPending = false;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
    if (this.tickPromise) {
      await this.tickPromise.catch(() => {});
    }
    if (this.activeRuns.size > 0) {
      let drainTimer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.allSettled([...this.activeRuns]),
          new Promise<void>((resolve) => {
            drainTimer = setTimeout(resolve, STOP_DRAIN_TIMEOUT_MS);
            drainTimer.unref?.();
          }),
        ]);
      } finally {
        if (drainTimer) {
          clearTimeout(drainTimer);
        }
      }
    }
  }

  async tick(): Promise<void> {
    if (this.stopping) return;
    if (this.workflow && typeof this.workflow.serving === 'function' && !this.workflow.serving()) {
      return;
    }
    await this.reconcileRuns();
    const forceBeforeMs = this.startupCatchUpPending ? this.startedAtMs : undefined;
    const completed = await this.pollDuePipelines(typeof forceBeforeMs === 'number' ? { forceBeforeMs } : undefined);
    if (completed && !this.stopping && typeof forceBeforeMs === 'number' && this.startedAtMs === forceBeforeMs) {
      this.startupCatchUpPending = false;
    }
  }

  async provisionWorkflow(): Promise<WorkflowModel | null> {
    if (!this.workflow || !this.app.db.getCollection('workflows')) {
      return null;
    }
    const lock = await this.app.lockManager.tryAcquire('portainer-git-pipeline:provision', 30_000);
    return lock.runExclusive(async () => {
      const repo = this.app.db.getRepository('workflows');
      const existing = (await repo.findOne({
        filter: { key: GIT_PIPELINE_WORKFLOW_KEY, enabled: true },
      })) as WorkflowModel | null;
      if (existing) {
        return existing;
      }
      const anyRevision = (await repo.findOne({
        filter: { key: GIT_PIPELINE_WORKFLOW_KEY },
      })) as WorkflowModel | null;
      if (anyRevision) {
        return anyRevision;
      }

      return this.app.db.sequelize.transaction(async (transaction) => {
        const flow = (await repo.create({
          values: {
            key: GIT_PIPELINE_WORKFLOW_KEY,
            title: 'Portainer Git Build & Deploy Pipeline',
            type: 'collection',
            sync: false,
            enabled: false,
            config: {
              collection: PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
              mode: 1,
              condition: { workflowKey: { $eq: GIT_PIPELINE_WORKFLOW_KEY } },
            },
            options: { timeout: WORKFLOW_TIMEOUT_MS },
          },
          transaction,
        })) as WorkflowModel;
        await flow.createNode(
          {
            type: INSTRUCTION_TYPES.gitPipeline,
            title: 'Run Portainer Build & Deploy',
            config: {},
          },
          { transaction },
        );
        await flow.update({ enabled: true }, { transaction });
        return flow;
      });
    }, 60_000);
  }

  async enqueueRun(params: {
    pipelineId: ID;
    commitSha: string;
    commitMessage?: string | null;
    triggeredBy: GitPipelineTriggerSource;
  }): Promise<PortainerGitPipelineRunRecord | null> {
    if (this.stopping) {
      throw new PortainerApiError('Portainer Git pipeline worker is stopping', {
        code: 'SERVICE_STOPPING',
        status: 503,
      });
    }
    const flow = await this.provisionWorkflow();
    if (!flow || !flow.get('enabled')) {
      throw new PortainerApiError('Portainer Git pipeline workflow is disabled or unavailable', {
        code: 'WORKFLOW_DISABLED',
        status: 503,
      });
    }

    return this.app.db.sequelize.transaction(async (transaction) => {
      const pipelinesRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION);
      const runsRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION);

      const pipeline = await pipelinesRepo.findOne({
        filterByTk: Number(params.pipelineId),
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!pipeline) {
        throw new PortainerApiError('Git deploy pipeline was not found', { code: 'NOT_FOUND', status: 404 });
      }

      const activeRun = await runsRepo.findOne({
        filter: {
          pipelineId: Number(pipeline.get('id')),
          state: { $in: ['queued', 'running'] },
        },
        transaction,
      });
      if (activeRun) {
        if (params.triggeredBy === 'manual') {
          throw new PortainerApiError('This pipeline already has an active run in progress', {
            code: 'RUN_IN_PROGRESS',
            status: 409,
          });
        }
        return null;
      }

      const previousSha = (pipeline.get('lastKnownSha') as string | null) ?? null;
      const now = new Date();
      const createdRun = await runsRepo.create({
        values: {
          pipelineId: Number(pipeline.get('id')),
          gitRepositoryId: Number(pipeline.get('gitRepositoryId')),
          branch: String(pipeline.get('branch') ?? 'main'),
          commitSha: params.commitSha,
          previousSha,
          commitMessage: params.commitMessage ?? null,
          triggeredBy: params.triggeredBy,
          workflowId: flow.id,
          workflowKey: String(flow.key),
          state: 'queued',
          currentStage: 'queued',
          deployEnabled: Boolean(pipeline.get('deployEnabled')),
        },
        transaction,
      });

      await pipeline.update(
        {
          lastKnownSha: params.commitSha,
          lastCheckedAt: now,
          lastCheckError: null,
          lastRunId: createdRun.get('id'),
          lastRunState: 'queued',
          lastRunAt: now,
        },
        { transaction },
      );

      return serializePipelineRunRow(createdRun);
    });
  }

  async checkSinglePipeline(
    pipelineId: ID,
    signal?: AbortSignal,
  ): Promise<{
    pipeline: PortainerGitPipelineRecord;
    headSha: string;
    changed: boolean;
    initializedBaseline: boolean;
    triggeredRun: PortainerGitPipelineRunRecord | null;
  }> {
    const pipelinesRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION);
    const pipeline = await pipelinesRepo.findOne({ filterByTk: Number(pipelineId) });
    if (!pipeline) {
      throw new PortainerApiError('Git deploy pipeline was not found', { code: 'NOT_FOUND', status: 404 });
    }

    const repoId = Number(pipeline.get('gitRepositoryId'));
    const branch = String(pipeline.get('branch') ?? 'main');
    const now = new Date();

    let head: { sha: string; message?: string | null };
    try {
      head = await fetchRemoteBranchHead(this.app, repoId, branch, signal);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await pipeline.update({
        lastCheckedAt: now,
        lastCheckError: errMsg,
      });
      throw error;
    }

    const lastKnownSha = String(pipeline.get('lastKnownSha') ?? '').trim();
    if (!lastKnownSha) {
      await pipeline.update({
        lastKnownSha: head.sha,
        lastCheckedAt: now,
        lastCheckError: null,
      });
      return {
        pipeline: serializePipelineRow(pipeline),
        headSha: head.sha,
        changed: false,
        initializedBaseline: true,
        triggeredRun: null,
      };
    }

    if (lastKnownSha.toLowerCase() === head.sha.toLowerCase()) {
      await pipeline.update({
        lastCheckedAt: now,
        lastCheckError: null,
      });
      return {
        pipeline: serializePipelineRow(pipeline),
        headSha: head.sha,
        changed: false,
        initializedBaseline: false,
        triggeredRun: null,
      };
    }

    const run = await this.enqueueRun({
      pipelineId: Number(pipeline.get('id')),
      commitSha: head.sha,
      commitMessage: head.message ?? null,
      triggeredBy: 'schedule',
    });
    const reloaded = await pipelinesRepo.findOne({ filterByTk: Number(pipeline.get('id')) });
    return {
      pipeline: serializePipelineRow(reloaded ?? pipeline),
      headSha: head.sha,
      changed: true,
      initializedBaseline: false,
      triggeredRun: run,
    };
  }

  async runPipelineManually(pipelineId: ID, signal?: AbortSignal): Promise<PortainerGitPipelineRunRecord> {
    const pipelinesRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION);
    const pipeline = await pipelinesRepo.findOne({ filterByTk: Number(pipelineId) });
    if (!pipeline) {
      throw new PortainerApiError('Git deploy pipeline was not found', { code: 'NOT_FOUND', status: 404 });
    }
    const repoId = Number(pipeline.get('gitRepositoryId'));
    const branch = String(pipeline.get('branch') ?? 'main');
    const head = await fetchRemoteBranchHead(this.app, repoId, branch, signal);
    const run = await this.enqueueRun({
      pipelineId: Number(pipeline.get('id')),
      commitSha: head.sha,
      commitMessage: head.message ?? null,
      triggeredBy: 'manual',
    });
    if (!run) {
      throw new PortainerApiError('This pipeline already has an active run in progress', {
        code: 'RUN_IN_PROGRESS',
        status: 409,
      });
    }
    return run;
  }

  async pollDuePipelines(options?: { forceBeforeMs?: number }): Promise<boolean> {
    if (!this.app.db.getCollection(PORTAINER_GIT_PIPELINES_COLLECTION)) {
      return false;
    }
    let completed = false;
    let startupRetryNeeded = false;
    const acquired = await this.runWithSchedulerLock('portainer-git-pipeline:poll', 120_000, async () => {
      const rows = await this.app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).find({
        filter: { enabled: true },
        sort: ['id'],
      });
      const nowMs = Date.now();
      const forceBeforeMs = options?.forceBeforeMs;
      for (const row of rows) {
        if (this.stopping) return;
        const intervalMs = clampPollIntervalSec(row.get('pollIntervalSec')) * 1000;
        const lastCheckedMs = toTimestampMs(row.get('lastCheckedAt'));
        const hasValidLastChecked = Number.isFinite(lastCheckedMs) && lastCheckedMs > 0;
        const needsStartupCatchUp =
          typeof forceBeforeMs === 'number' && (!hasValidLastChecked || lastCheckedMs < forceBeforeMs);
        const hasLastCheckError = Boolean(String(row.get('lastCheckError') ?? '').trim());
        const effectiveIntervalMs = hasLastCheckError ? Math.min(intervalMs, ERROR_RETRY_INTERVAL_MS) : intervalMs;

        if (!needsStartupCatchUp && hasValidLastChecked && nowMs - lastCheckedMs < effectiveIntervalMs) {
          continue;
        }
        try {
          const checkRes = await this.checkSinglePipeline(Number(row.get('id')));
          if (checkRes.changed && checkRes.triggeredRun) {
            this.getLogger()?.info?.(
              `[plugin-workflow-portainer] Detected new commit ${checkRes.headSha.slice(0, 7)} on pipeline #${String(
                row.get('id'),
              )} (${String(row.get('branch') ?? 'main')})${
                needsStartupCatchUp ? ' during startup catch-up' : ''
              }; triggered run #${checkRes.triggeredRun.id}`,
            );
          }
        } catch (error) {
          if (needsStartupCatchUp && typeof forceBeforeMs === 'number') {
            const refreshed = await this.app.db
              .getRepository(PORTAINER_GIT_PIPELINES_COLLECTION)
              .findOne({ filterByTk: Number(row.get('id')) })
              .catch(() => null);
            const refreshedCheckedMs = toTimestampMs(refreshed?.get('lastCheckedAt'));
            if (!Number.isFinite(refreshedCheckedMs) || refreshedCheckedMs < forceBeforeMs) {
              startupRetryNeeded = true;
            }
          }
          this.getLogger()?.warn?.('[plugin-workflow-portainer] git branch poll failed', {
            pipelineId: row.get('id'),
            startupCatchUp: needsStartupCatchUp,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (!this.stopping) {
        completed = !startupRetryNeeded;
      }
    });
    return acquired && completed;
  }

  async executeRun(
    runId: ID,
    executionId: ID,
    workflowId: ID,
    externalSignal?: AbortSignal,
    appendLog?: PortainerLogFn,
  ): Promise<PortainerGitPipelineRunRecord> {
    const runPromise = this.executeRunInternal(runId, executionId, workflowId, externalSignal, appendLog);
    const tracked = runPromise.catch(() => undefined);
    this.activeRuns.add(tracked);
    try {
      return await runPromise;
    } finally {
      this.activeRuns.delete(tracked);
    }
  }

  private async executeRunInternal(
    runId: ID,
    executionId: ID,
    workflowId: ID,
    externalSignal?: AbortSignal,
    appendLog?: PortainerLogFn,
  ): Promise<PortainerGitPipelineRunRecord> {
    if (this.stopping) {
      throw new PortainerApiError('Portainer Git pipeline worker is stopping', { code: 'SERVICE_STOPPING' });
    }

    const runsRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION);
    const pipelinesRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION);

    const startedAt = new Date();
    const claimed = await this.app.db.sequelize.transaction(async (transaction) => {
      const run = await runsRepo.findOne({
        filterByTk: Number(runId),
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!run || String(run.get('workflowId')) !== String(workflowId) || run.get('state') !== 'queued') {
        return null;
      }
      await run.update(
        {
          state: 'running',
          currentStage: 'build',
          executionId,
          startedAt,
        },
        { transaction },
      );
      await pipelinesRepo.update({
        filter: { id: Number(run.get('pipelineId')) },
        values: { lastRunState: 'running', lastRunAt: startedAt },
        transaction,
      });
      return run;
    });

    if (!claimed) {
      throw new PortainerApiError('Pipeline run is already owned or bound to another workflow', {
        code: 'ALREADY_OWNED',
      });
    }

    const claimedRunId = Number(claimed.get('id'));
    const runLogLines: string[] = [
      `${startedAt.toISOString()} [START] Claimed pipeline run #${claimedRunId} (execution #${executionId})`,
    ];
    let flushChain: Promise<unknown> = Promise.resolve();
    const queueLogPersist = () => {
      const snapshot = runLogLines.join('\n').slice(-120_000);
      flushChain = flushChain
        .then(() =>
          runsRepo.update({
            filter: { id: claimedRunId, state: 'running' },
            values: { logs: snapshot },
          }),
        )
        .catch(() => {});
      return flushChain;
    };

    const emitLog: PortainerLogFn = (stage, message) => {
      const redacted = redactLogText(message);
      runLogLines.push(`${new Date().toISOString()} [${stage}] ${redacted}`);
      appendLog?.(stage, message);
      queueLogPersist();
    };

    const pipelineId = Number(claimed.get('pipelineId'));
    const pipeline = await pipelinesRepo.findOne({ filterByTk: pipelineId });
    if (!pipeline) {
      emitLog('ERROR', 'Pipeline configuration was deleted before execution');
      await flushChain;
      await this.finalizeRun(claimedRunId, pipelineId, executionId, {
        state: 'failed',
        currentStage: 'done',
        logs: runLogLines.join('\n').slice(-120_000),
        errorMessage: 'Pipeline configuration was deleted before execution',
        startedAt,
      });
      throw new PortainerApiError('Pipeline configuration was deleted before execution', { code: 'NOT_FOUND' });
    }

    let watchedRepoUrl: string | null = null;
    if (this.app.db.getCollection('gitRepositories')) {
      const repoRow = await this.app.db.getRepository('gitRepositories').findOne({
        filterByTk: Number(claimed.get('gitRepositoryId')),
      });
      watchedRepoUrl = repoRow ? String(repoRow.get('repoUrl') ?? '') : null;
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    if (externalSignal?.aborted) controller.abort();
    this.activeControllers.add(controller);

    const commitSha = String(claimed.get('commitSha') ?? '');
    const branch = String(claimed.get('branch') ?? 'main');
    const dynamicEnv = buildGitDynamicEnv({
      injectGitEnv: pipeline.get('injectGitEnv') !== false,
      imageTagEnvName: (pipeline.get('imageTagEnvName') as string | null) ?? null,
      imageTagTemplate: (pipeline.get('imageTagTemplate') as string | null) ?? '{{shortSha}}',
      commitSha,
      branch,
      startedAt,
    });

    let cancelCheckInFlight = false;
    const pollCancelled = async () => {
      if (cancelCheckInFlight || controller.signal.aborted) return;
      cancelCheckInFlight = true;
      try {
        await this.abortIfExecutionEnded(executionId, controller);
      } finally {
        cancelCheckInFlight = false;
      }
    };
    const assertNotAborted = async () => {
      await this.abortIfExecutionEnded(executionId, controller);
      if (controller.signal.aborted) {
        throw new PortainerApiError('Pipeline execution aborted', { code: 'ECONNABORTED' });
      }
    };
    // processor.exit() already left the running state, so a manual cancel never reaches externalSignal.
    const cancelWatch = setInterval(() => {
      pollCancelled();
    }, this.cancelPollIntervalMs);

    let buildSummary: PortainerGitPipelineStageSummary | null = null;
    let deploySummary: PortainerGitPipelineStageSummary | { skipped: true } | null = null;
    let cleanupSummary: Omit<PortainerImageCleanupResult, 'candidates'> | null = null;

    try {
      const buildInstanceId = pipeline.get('buildInstanceId') != null ? Number(pipeline.get('buildInstanceId')) : null;
      const buildStackId = Number(pipeline.get('buildStackId'));
      const buildTimeoutMs = clampTimeoutMs(
        Number(pipeline.get('buildTimeoutMs') ?? DEFAULT_BUILD_TIMEOUT_MS),
        DEFAULT_BUILD_TIMEOUT_MS,
      );
      const buildWaitMode: BuildWaitMode =
        pipeline.get('buildWaitMode') === 'container_exit_zero' ? 'container_exit_zero' : 'settlement';

      let effectiveBuildGitRef = String(pipeline.get('buildGitReference') ?? '').trim() || null;
      if (!effectiveBuildGitRef) {
        const buildInstance = await resolvePortainerInstance(this.app, buildInstanceId);
        const buildDetail = await buildInstance.client.getStackDetail(buildStackId, controller.signal);
        if (buildDetail.isGitStack && sameGitRepository(buildDetail.gitRepoUrl, watchedRepoUrl)) {
          effectiveBuildGitRef = `refs/heads/${branch}`;
        }
      }

      await assertNotAborted();
      const buildStartMs = Date.now();
      emitLog(
        'PIPELINE_BUILD',
        `Pipeline "${String(
          pipeline.get('name') ?? pipelineId,
        )}" Step 1 build stackId=${buildStackId} branch=${branch} sha=${commitSha.slice(
          0,
          12,
        )} waitMode=${buildWaitMode}`,
      );
      const buildExec = await executePortainerRedeploy(
        this.app,
        {
          instanceId: buildInstanceId,
          mode: 'stack',
          endpointId: pipeline.get('buildEndpointId') != null ? Number(pipeline.get('buildEndpointId')) : null,
          stackId: buildStackId,
          gitReference: effectiveBuildGitRef,
          repullImage: pipeline.get('buildRepullImage') !== false,
          prune: Boolean(pipeline.get('buildPrune')),
          envStrategy: 'merge',
          dynamicEnv,
          envText: (pipeline.get('buildEnvText') as string | null) ?? null,
          timeoutMs: buildTimeoutMs,
        },
        controller.signal,
        emitLog,
      );

      let exitStates: PortainerContainerInspectSummary[] | undefined;
      let buildLogTail: string | undefined;
      if (buildWaitMode === 'container_exit_zero') {
        emitLog(
          'WAIT_EXIT_ZERO',
          `Waiting for builder container(s) on stack "${buildExec.stackName}" to exit with code 0`,
        );
        exitStates = await waitForBuildStackExitZero({
          app: this.app,
          instanceId: buildExec.instanceId,
          endpointId: Number(buildExec.endpointId),
          stackId: Number(buildExec.stackId),
          stackName: String(buildExec.stackName ?? ''),
          redeployStartedAtMs: buildStartMs,
          timeoutMs: buildTimeoutMs,
          pollIntervalMs: this.containerPollIntervalMs,
          signal: controller.signal,
          appendLog: emitLog,
          onSuccessLogs: (tail) => {
            buildLogTail = tail;
            emitLog('BUILD_LOG', `Builder container output tail:\n${tail}`);
          },
        });
        emitLog('BUILD_EXITED', `All ${exitStates.length} builder container(s) exited with code 0`);
      }

      if (buildWaitMode === 'settlement') {
        await verifySettledStack({
          app: this.app,
          rollout: buildExec,
          label: 'Build',
          errorCode: 'BUILD_CONTAINER_FAILED',
          allowCleanExit: true,
          signal: controller.signal,
          stabilityMs: this.deployStabilityMs,
          pollIntervalMs: Math.max(50, this.containerPollIntervalMs ?? 1500),
          deadlineMs: buildStartMs + buildTimeoutMs,
        });
      }

      const provenance = await this.captureBuildArtifactProvenance({
        pipeline,
        buildRunId: claimedRunId,
        gitRepositoryId: Number(claimed.get('gitRepositoryId')),
        commitSha,
        dynamicEnv,
        buildInstanceId: buildExec.instanceId,
        buildEndpointId: Number(buildExec.endpointId),
        buildStackId: Number(buildExec.stackId),
        buildStackName: String(buildExec.stackName ?? ''),
        buildWaitMode,
        buildContainers: buildExec.containers,
        signal: controller.signal,
      });

      buildSummary = {
        stackId: Number(buildExec.stackId),
        stackName: String(buildExec.stackName ?? ''),
        endpointId: Number(buildExec.endpointId),
        instanceId: buildExec.instanceId,
        instanceName: buildExec.instanceName,
        stackType: buildExec.stackType === 'git' ? 'git' : 'compose',
        waitMode: buildWaitMode,
        healthy: true,
        runningCount: buildExec.runningCount,
        totalCount: buildExec.totalCount,
        durationMs: Math.max(0, Date.now() - buildStartMs),
        containers: buildExec.containers,
        ...provenance,
        dbBackwardCompatible: /^\s*CI_DB_BACKWARD_COMPATIBLE\s*=\s*true\s*$/im.test(
          String(pipeline.get('buildEnvText') ?? ''),
        ),
        ...(exitStates ? { exitStates } : {}),
        ...(buildLogTail ? { logTail: buildLogTail } : {}),
      };

      const hasDeploy = Boolean(pipeline.get('deployEnabled'));
      const hasCleanup = Boolean(pipeline.get('imageCleanupEnabled'));
      await flushChain;
      await runsRepo.update({
        filter: { id: claimedRunId, state: 'running' },
        values: {
          appliedEnv: dynamicEnv,
          buildResult: buildSummary,
          currentStage: hasDeploy ? 'deploy' : hasCleanup ? 'cleanup' : 'done',
          logs: runLogLines.join('\n').slice(-120_000),
        },
      });

      if (hasDeploy) {
        const deployStackIdRaw = pipeline.get('deployStackId');
        if (deployStackIdRaw == null || Number(deployStackIdRaw) <= 0) {
          throw new PortainerApiError('Runtime deploy stack ID is required when deployEnabled is true', {
            code: 'INVALID_PARAM',
            status: 400,
          });
        }
        const deployInstanceId =
          pipeline.get('deployInstanceId') != null ? Number(pipeline.get('deployInstanceId')) : buildInstanceId;
        const deployStackId = Number(deployStackIdRaw);
        const deployTimeoutMs = clampTimeoutMs(
          Number(pipeline.get('deployTimeoutMs') ?? DEFAULT_TIMEOUT_MS),
          DEFAULT_TIMEOUT_MS,
        );

        let effectiveDeployGitRef = String(pipeline.get('deployGitReference') ?? '').trim() || null;
        if (!effectiveDeployGitRef) {
          const deployInstance = await resolvePortainerInstance(this.app, deployInstanceId);
          const deployDetail = await deployInstance.client.getStackDetail(deployStackId, controller.signal);
          if (deployDetail.isGitStack && sameGitRepository(deployDetail.gitRepoUrl, watchedRepoUrl)) {
            effectiveDeployGitRef = `refs/heads/${branch}`;
          }
        }

        // A CI gate may have been linked while the build was running.
        await assertDirectDeployAllowed(this.app, pipelineId);
        await assertNotAborted();
        const deployStartMs = Date.now();
        emitLog(
          'PIPELINE_DEPLOY',
          `Step 2 runtime deploy stackId=${deployStackId} ref=${effectiveDeployGitRef ?? 'default'}`,
        );
        // One deadline covers all runtime writes, waits and health checks. The build has already completed.
        const deadlineMs = deployStartMs + deployTimeoutMs;
        const timeoutError = new PortainerApiError(
          this.app.i18n.t('Runtime deployment exceeded its timeout.', { ns: PLUGIN_NAMESPACE }),
          { code: 'ECONNABORTED', status: 504 },
        );
        const bufferSec = normalizeDeployCooldownBufferSec(pipeline.get('deployCooldownBufferSec'));
        let retries = 0;
        const waitForCooldown = async (retryAfterSec: number) => {
          const delayMs = (retryAfterSec + bufferSec) * 1000;
          if (Date.now() + delayMs >= deadlineMs) {
            emitLog(
              'DEPLOY_COOLDOWN',
              `Stack #${deployStackId} requires ${delayMs / 1000}s, beyond the remaining deploy timeout`,
            );
            throw new PortainerApiError(
              this.app.i18n.t('The Portainer cooldown exceeds the remaining deploy timeout.', { ns: PLUGIN_NAMESPACE }),
              { code: 'ECONNABORTED', status: 504 },
            );
          }
          emitLog(
            'DEPLOY_COOLDOWN',
            `Stack #${deployStackId} cooldown ${retryAfterSec}s + ${bufferSec}s buffer. Retrying runtime deployment only (retry #${++retries})`,
          );
          await sleepWithAbort(delayMs, controller.signal);
          // A manual cancellation or a newly linked CI gate must also stop a pending retry.
          await assertNotAborted();
          await assertDirectDeployAllowed(this.app, pipelineId);
          if (Date.now() >= deadlineMs) throw timeoutError;
        };

        let deployExec: Awaited<ReturnType<typeof executePortainerRedeploy>>;
        const timeout = setTimeout(() => controller.abort(timeoutError), deployTimeoutMs);
        try {
          deployExec = await executePortainerRedeploy(
            this.app,
            {
              instanceId: deployInstanceId,
              mode: 'stack',
              endpointId: pipeline.get('deployEndpointId') != null ? Number(pipeline.get('deployEndpointId')) : null,
              stackId: deployStackId,
              gitReference: effectiveDeployGitRef,
              repullImage: pipeline.get('deployRepullImage') !== false,
              prune: Boolean(pipeline.get('deployPrune')),
              envStrategy: 'merge',
              dynamicEnv,
              envText: (pipeline.get('deployEnvText') as string | null) ?? null,
              timeoutMs: deployTimeoutMs,
            },
            controller.signal,
            emitLog,
            pipeline.get('deployWaitCooldown') === false ? undefined : waitForCooldown,
          );

          await verifySettledStack({
            app: this.app,
            rollout: deployExec,
            label: 'Runtime deploy',
            errorCode: 'UNHEALTHY_RUNTIME_STACK',
            signal: controller.signal,
            stabilityMs: this.deployStabilityMs,
            pollIntervalMs: Math.max(50, this.containerPollIntervalMs ?? 1500),
            deadlineMs,
          });
          if (controller.signal.aborted) throw controller.signal.reason;
        } catch (error) {
          if (controller.signal.reason === timeoutError) throw timeoutError;
          throw error;
        } finally {
          clearTimeout(timeout);
        }

        deploySummary = {
          stackId: Number(deployExec.stackId),
          stackName: String(deployExec.stackName ?? ''),
          endpointId: Number(deployExec.endpointId),
          instanceId: deployExec.instanceId,
          instanceName: deployExec.instanceName,
          stackType: deployExec.stackType === 'git' ? 'git' : 'compose',
          healthy: deployExec.healthy,
          runningCount: deployExec.runningCount,
          totalCount: deployExec.totalCount,
          durationMs: Math.max(0, Date.now() - deployStartMs),
          containers: deployExec.containers,
        };
      } else {
        deploySummary = { skipped: true };
      }

      if (hasCleanup) {
        await assertNotAborted();
        await flushChain;
        await runsRepo.update({
          filter: { id: claimedRunId, state: 'running' },
          values: {
            deployResult: deploySummary,
            currentStage: 'cleanup',
            logs: runLogLines.join('\n').slice(-120_000),
          },
        });
        cleanupSummary = await this.runPostPipelineCleanup(pipeline, dynamicEnv, controller.signal, emitLog);
      }

      await assertNotAborted();
      emitLog('COMPLETED', `Pipeline run #${claimedRunId} completed successfully`);
      await flushChain;
      return await this.finalizeRun(claimedRunId, pipelineId, executionId, {
        state: 'succeeded',
        currentStage: 'done',
        appliedEnv: dynamicEnv,
        buildResult: buildSummary,
        deployResult: deploySummary,
        cleanupResult: cleanupSummary,
        logs: runLogLines.join('\n').slice(-120_000),
        errorMessage: null,
        startedAt,
      });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      emitLog('ERROR', errMsg);
      await flushChain;
      await this.finalizeRun(claimedRunId, pipelineId, executionId, {
        state: 'failed',
        currentStage: 'done',
        appliedEnv: dynamicEnv,
        buildResult: buildSummary,
        deployResult: deploySummary,
        cleanupResult: cleanupSummary,
        logs: runLogLines.join('\n').slice(-120_000),
        errorMessage: errMsg,
        startedAt,
      });
      throw error;
    } finally {
      clearInterval(cancelWatch);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      this.activeControllers.delete(controller);
    }
  }

  private async abortIfExecutionEnded(executionId: ID | null, controller: AbortController): Promise<void> {
    if (executionId == null || controller.signal.aborted) return;
    try {
      const execution = await this.app.db.getRepository('executions').findOne({ filterByTk: executionId });
      const status = execution?.get('status');
      if (!execution || (typeof status === 'number' && status !== EXECUTION_STATUS.STARTED)) {
        controller.abort();
      }
    } catch (error) {
      // A transient read failure is retried on the next tick.
      this.app.logger.warn('[portainer] could not check for pipeline cancellation', { executionId, error });
    }
  }

  private async captureBuildArtifactProvenance(params: {
    pipeline: Model;
    buildRunId: number;
    gitRepositoryId: number;
    commitSha: string;
    dynamicEnv: Record<string, string>;
    buildInstanceId: number;
    buildEndpointId: number;
    buildStackId: number;
    buildStackName: string;
    buildWaitMode: BuildWaitMode;
    buildContainers?: Array<{ service?: string; image?: string }>;
    signal: AbortSignal;
  }): Promise<
    Pick<
      PortainerGitPipelineStageSummary,
      | 'buildRunId'
      | 'gitRepositoryId'
      | 'commitSha'
      | 'resolvedImageTag'
      | 'imageTagEnvName'
      | 'dockerDaemonId'
      | 'dockerArchitecture'
      | 'dockerOs'
      | 'serviceArtifacts'
    >
  > {
    const rawTagEnvName = String(params.pipeline.get('imageTagEnvName') ?? '').trim();
    const effectiveTagEnvName =
      rawTagEnvName && params.dynamicEnv[rawTagEnvName]
        ? rawTagEnvName
        : params.dynamicEnv.GIT_SHORT_SHA
          ? 'GIT_SHORT_SHA'
          : rawTagEnvName || null;
    const resolvedImageTag =
      (rawTagEnvName && params.dynamicEnv[rawTagEnvName]) ||
      params.dynamicEnv.GIT_SHORT_SHA ||
      params.commitSha.slice(0, 7);

    let dockerDaemonId: string | null = null;
    let dockerArchitecture: string | null = null;
    let dockerOs: string | null = null;
    const serviceArtifacts: PortainerBuiltServiceArtifact[] = [];

    try {
      const buildInst = await resolvePortainerInstance(this.app, params.buildInstanceId);
      const daemonInfo = await buildInst.client.getDockerInfo(params.buildEndpointId, params.signal);
      if (daemonInfo) {
        dockerDaemonId = daemonInfo.id;
        dockerArchitecture = daemonInfo.architecture ?? null;
        dockerOs = daemonInfo.osType ?? null;
      }

      const candidateServices: Array<{ serviceName?: string; repository: string }> = [];
      const seenKeys = new Set<string>();
      const pushCandidate = (serviceName: string | undefined, repository: string) => {
        const cleanRepo = repository.trim();
        if (!cleanRepo || cleanRepo.includes('*')) return;
        if (params.buildWaitMode === 'container_exit_zero' && KNOWN_BUILDER_REPOS.has(cleanRepo.toLowerCase())) {
          return;
        }
        const key = `${serviceName ?? ''}::${cleanRepo}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          candidateServices.push({ ...(serviceName ? { serviceName } : {}), repository: cleanRepo });
        }
      };

      for (const explicitRepo of parsePatternList(params.pipeline.get('imageRepoFilter') as string | null)) {
        pushCandidate(undefined, explicitRepo);
      }

      const buildFile = await buildInst.client.getStackFile(params.buildStackId, params.signal).catch(() => '');
      for (const entry of extractComposeServiceImages(buildFile, params.buildStackName, params.dynamicEnv)) {
        pushCandidate(entry.serviceName, entry.repository);
      }

      const deployStackId =
        params.pipeline.get('deployStackId') != null ? Number(params.pipeline.get('deployStackId')) : null;
      if (deployStackId && deployStackId > 0) {
        const deployInstanceId =
          params.pipeline.get('deployInstanceId') != null
            ? Number(params.pipeline.get('deployInstanceId'))
            : params.buildInstanceId;
        const deployInst =
          deployInstanceId !== buildInst.id
            ? await resolvePortainerInstance(this.app, deployInstanceId).catch(() => null)
            : buildInst;
        if (deployInst) {
          const deployFile = await deployInst.client.getStackFile(deployStackId, params.signal).catch(() => '');
          const deployStackName = String(params.pipeline.get('deployStackName') ?? '').trim();
          for (const entry of extractComposeServiceImages(deployFile, deployStackName, params.dynamicEnv)) {
            pushCandidate(entry.serviceName, entry.repository);
          }
        }
      }

      if (params.buildWaitMode !== 'container_exit_zero' && Array.isArray(params.buildContainers)) {
        for (const c of params.buildContainers) {
          const { repository } = splitDockerImageRef(c.image || '');
          if (repository && !KNOWN_BUILDER_REPOS.has(repository.toLowerCase())) {
            pushCandidate(c.service, repository);
          }
        }
      }

      for (const candidate of candidateServices) {
        const imageRef = `${candidate.repository}:${resolvedImageTag}`;
        const inspected = await buildInst.client.inspectImage(params.buildEndpointId, imageRef, params.signal);
        if (!inspected?.id) continue;
        const repoDigest = inspected.repoDigests.find(
          (ref) => ref.startsWith(`${candidate.repository}@sha256:`) && /@sha256:[a-f0-9]{64}$/.test(ref),
        );
        let tag = resolvedImageTag;
        if (!repoDigest && dockerDaemonId && params.pipeline.get('deployEnabled') === false && candidate.serviceName) {
          const immutableTag = `ci-${params.buildRunId}`;
          const ref = `${candidate.repository}:${immutableTag}`;
          const existing = await buildInst.client.inspectImage(params.buildEndpointId, ref, params.signal);
          if (!existing) {
            await buildInst.client.tagImage(
              params.buildEndpointId,
              inspected.id,
              candidate.repository,
              immutableTag,
              params.signal,
            );
          }
          const pinned = existing ?? (await buildInst.client.inspectImage(params.buildEndpointId, ref, params.signal));
          if (pinned?.id !== inspected.id) throw new Error(`Conflicting local application image for ${ref}`);
          tag = immutableTag;
        }
        serviceArtifacts.push({
          ...(candidate.serviceName ? { serviceName: candidate.serviceName } : {}),
          imageRef: `${candidate.repository}:${tag}`,
          repository: candidate.repository,
          tag,
          imageConfigId: inspected?.id ?? null,
          repoDigest: repoDigest ?? null,
          architecture: inspected?.architecture ?? dockerArchitecture,
          os: inspected?.os ?? dockerOs,
        });
      }
    } catch (error) {
      // An incomplete receipt cannot identify every application service in a release.
      serviceArtifacts.length = 0;
      this.app.logger.warn('[plugin-workflow-portainer] Build artifact verification incomplete', {
        buildRunId: params.buildRunId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return {
      buildRunId: params.buildRunId,
      gitRepositoryId: params.gitRepositoryId,
      commitSha: params.commitSha,
      resolvedImageTag,
      imageTagEnvName: effectiveTagEnvName,
      dockerDaemonId,
      dockerArchitecture,
      dockerOs,
      serviceArtifacts,
    };
  }

  private async runPostPipelineCleanup(
    pipeline: Model,
    dynamicEnv: Record<string, string>,
    signal: AbortSignal,
    emitLog: PortainerLogFn,
  ): Promise<Omit<PortainerImageCleanupResult, 'candidates'> | null> {
    try {
      const scope = await resolvePipelineImageScope(this.app, pipeline, { signal });
      const tagVar = String(pipeline.get('imageTagEnvName') ?? 'IMAGE_TAG').trim();
      const extraProtected = [...scope.protectedRunTags];
      if (tagVar && dynamicEnv[tagVar]) {
        extraProtected.push(dynamicEnv[tagVar]);
      }
      if (dynamicEnv.GIT_SHORT_SHA) {
        extraProtected.push(dynamicEnv.GIT_SHORT_SHA);
      }

      const skipTaggedImages = scope.matchedRepositories.length === 0;
      if (skipTaggedImages) {
        emitLog(
          'IMAGE_CLEANUP',
          'No explicit or compose-detected image repository found for this pipeline; skipping tagged image deletion and running dangling/cache prune only.',
        );
      } else {
        emitLog(
          'IMAGE_CLEANUP',
          `Evaluating unused image retention for repositories [${scope.matchedRepositories.join(
            ', ',
          )}] (keep=${clampImageKeepCount(pipeline.get('imageKeepCount'))}, maxAgeDays=${clampImageMaxAgeDays(
            pipeline.get('imageMaxAgeDays'),
          )})`,
        );
      }

      const fullResult = await evaluateAndCleanupImages({
        client: scope.instance.client,
        instanceId: scope.instance.id,
        endpointId: scope.endpointId,
        repositoryPatterns: scope.matchedRepositories,
        skipTaggedImages,
        keepLatestCount: clampImageKeepCount(pipeline.get('imageKeepCount')),
        maxAgeDays: clampImageMaxAgeDays(pipeline.get('imageMaxAgeDays')),
        protectedTags: (pipeline.get('imageProtectedTags') as string | null) ?? DEFAULT_PROTECTED_IMAGE_TAGS,
        extraProtectedTags: extraProtected,
        extraProtectedImageIds: scope.protectedImageIds,
        removeDangling: pipeline.get('imagePruneDangling') !== false,
        pruneBuildCache: Boolean(pipeline.get('imagePruneBuildCache')),
        dryRun: false,
        signal,
      });

      const { candidates: _candidates, ...compact } = fullResult;
      emitLog(
        'IMAGE_CLEANUP',
        `Cleanup finished: deletedImages=${compact.deletedImagesCount}, untagged=${compact.untaggedCount}, danglingPruned=${compact.danglingPrunedCount}, freedBytes=${compact.totalReclaimedBytes}`,
      );
      return compact;
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      emitLog('WARN', `Post-pipeline image cleanup warning: ${msg}`);
      return null;
    }
  }

  private async finalizeRun(
    runId: number,
    pipelineId: number,
    executionId: ID | null,
    outcome: {
      state: 'succeeded' | 'failed';
      currentStage: 'done';
      appliedEnv?: Record<string, string>;
      buildResult?: PortainerGitPipelineStageSummary | null;
      deployResult?: PortainerGitPipelineStageSummary | { skipped: true } | null;
      cleanupResult?: Omit<PortainerImageCleanupResult, 'candidates'> | null;
      logs?: string | null;
      errorMessage: string | null;
      startedAt: Date;
    },
  ): Promise<PortainerGitPipelineRunRecord> {
    const finishedAt = new Date();
    const durationMs = Math.max(0, finishedAt.getTime() - outcome.startedAt.getTime());

    return this.app.db.sequelize.transaction(async (transaction) => {
      const runsRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION);
      const pipelinesRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION);

      const run = await runsRepo.findOne({
        filterByTk: runId,
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!run) {
        throw new PortainerApiError('Pipeline run record disappeared', { code: 'NOT_FOUND' });
      }
      const storedExecId = run.get('executionId');
      const execMatches =
        executionId === null
          ? storedExecId == null
          : storedExecId != null && String(storedExecId) === String(executionId);
      if (run.get('state') === 'running' && execMatches) {
        await run.update(
          {
            state: outcome.state,
            currentStage: outcome.currentStage,
            ...(outcome.appliedEnv ? { appliedEnv: outcome.appliedEnv } : {}),
            ...(typeof outcome.buildResult !== 'undefined' ? { buildResult: outcome.buildResult } : {}),
            ...(typeof outcome.deployResult !== 'undefined' ? { deployResult: outcome.deployResult } : {}),
            ...(typeof outcome.cleanupResult !== 'undefined' ? { cleanupResult: outcome.cleanupResult } : {}),
            ...(typeof outcome.logs === 'string' ? { logs: outcome.logs } : {}),
            errorMessage: outcome.errorMessage,
            finishedAt,
            durationMs,
          },
          { transaction },
        );
        await pipelinesRepo.update({
          filter: { id: pipelineId },
          values: {
            lastRunId: runId,
            lastRunState: outcome.state,
            lastRunAt: finishedAt,
          },
          transaction,
        });
      }
      return serializePipelineRunRow(run);
    });
  }

  async reconcileRuns(): Promise<void> {
    if (!this.workflow || !this.app.db.getCollection(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION)) {
      return;
    }
    await this.runWithSchedulerLock('portainer-git-pipeline:reconcile', 120_000, async () => {
      const runsRepo = this.app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION);
      const pendingRuns = await runsRepo.find({
        filter: { state: { $in: ['queued', 'running'] } },
        sort: ['id'],
        limit: 100,
      });

      for (const run of pendingRuns) {
        if (this.stopping) return;
        const state = String(run.get('state'));
        const createdAtMs = toTimestampMs(run.get('createdAt'));

        if (state === 'queued' && Number.isFinite(createdAtMs) && Date.now() - createdAtMs > ORPHANED_RUN_GRACE_MS) {
          const workflowId = run.get('workflowId');
          if (!workflowId) continue;
          const revision = (await this.app.db.getRepository('workflows').findOne({
            filterByTk: workflowId,
          })) as WorkflowModel | null;
          if (revision?.enabled) {
            await this.workflow.execute(
              revision,
              { data: run.get('id') },
              { force: true, eventKey: `portainer-git-pipeline:${run.get('id')}` },
            );
          }
        } else if (state === 'running') {
          const rawExecutionId = run.get('executionId');
          const startedAtMs = toTimestampMs(run.get('startedAt') ?? run.get('updatedAt') ?? run.get('createdAt'));
          const startedAtDate = Number.isFinite(startedAtMs) ? new Date(startedAtMs) : new Date();

          if (rawExecutionId == null) {
            if (Number.isFinite(startedAtMs) && Date.now() - startedAtMs > ORPHANED_RUN_GRACE_MS) {
              await this.finalizeRun(Number(run.get('id')), Number(run.get('pipelineId')), null, {
                state: 'failed',
                currentStage: 'done',
                errorMessage: 'Pipeline run was interrupted without an active workflow execution',
                startedAt: startedAtDate,
              });
            }
            continue;
          }

          const execution = await this.app.db.getRepository('executions').findOne({
            filterByTk: rawExecutionId,
          });
          if (!execution) {
            await this.finalizeRun(Number(run.get('id')), Number(run.get('pipelineId')), Number(rawExecutionId), {
              state: 'failed',
              currentStage: 'done',
              errorMessage: 'Workflow execution record was not found before pipeline completion',
              startedAt: startedAtDate,
            });
            continue;
          }

          const execStatus =
            typeof execution.get === 'function' ? execution.get('status') : (execution as { status?: unknown }).status;

          if (typeof execStatus === 'number' && execStatus !== EXECUTION_STATUS.STARTED) {
            await this.finalizeRun(Number(run.get('id')), Number(run.get('pipelineId')), Number(rawExecutionId), {
              state: 'failed',
              currentStage: 'done',
              errorMessage: 'Workflow execution ended unexpectedly before pipeline completion',
              startedAt: startedAtDate,
            });
            continue;
          }

          const pipeline = this.app.db.getCollection(PORTAINER_GIT_PIPELINES_COLLECTION)
            ? await this.app.db
                .getRepository(PORTAINER_GIT_PIPELINES_COLLECTION)
                .findOne({ filterByTk: Number(run.get('pipelineId')) })
            : null;
          const buildTimeoutMs = clampTimeoutMs(
            Number(pipeline?.get('buildTimeoutMs') ?? DEFAULT_BUILD_TIMEOUT_MS),
            DEFAULT_BUILD_TIMEOUT_MS,
          );
          const deployTimeoutMs = pipeline?.get('deployEnabled')
            ? clampTimeoutMs(Number(pipeline.get('deployTimeoutMs') ?? DEFAULT_TIMEOUT_MS), DEFAULT_TIMEOUT_MS)
            : 0;
          const maxRunDurationMs = Math.min(WORKFLOW_TIMEOUT_MS + 60_000, buildTimeoutMs + deployTimeoutMs + 120_000);

          if (Number.isFinite(startedAtMs) && Date.now() - startedAtMs > maxRunDurationMs) {
            await this.finalizeRun(Number(run.get('id')), Number(run.get('pipelineId')), Number(rawExecutionId), {
              state: 'failed',
              currentStage: 'done',
              errorMessage: 'Pipeline run exceeded maximum execution time after server restart or worker interruption',
              startedAt: startedAtDate,
            });
          }
        }
      }
    });
  }
}
