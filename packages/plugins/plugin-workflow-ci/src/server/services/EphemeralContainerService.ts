/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type Application from '@nocobase/server';
import {
  DEFAULT_CI_TIMEOUT_MS,
  PORTAINER_INSTANCES_COLLECTION,
  PORTAINER_PIPELINES_COLLECTION,
} from '../../shared/constants';
import type {
  CiDeployOutcome,
  CiGateRunRecord,
  CiLastKnownGoodSnapshot,
  CiPipelineRecord,
  CiRollbackRecord,
  CiVerifiedAppImage,
} from '../../shared/types';
import type { HttpFetchLike } from './GitFeedbackService';

export interface EphemeralLaunchResult {
  launched: boolean;
  backend: 'portainer_ephemeral' | 'cluster_ephemeral';
  containerId?: string;
  containerName?: string;
  logs: string[];
}

export interface EphemeralContainerStatus {
  settled: boolean;
  exitCode?: number;
  logTail?: string;
  errorMessage?: string;
}

export interface BuildProvenanceInput {
  buildRunId: number;
  commitSha: string;
  resolvedImageTag: string;
  imageTagEnvName?: string | null;
  dockerDaemonId?: string | null;
  serviceArtifacts?: Array<{
    serviceName?: string;
    imageRef: string;
    repository: string;
    tag: string;
    imageConfigId?: string | null;
    repoDigest?: string | null;
    architecture?: string | null;
    os?: string | null;
  }>;
}

export interface PromoteStackResult {
  promoted: boolean;
  deployOutcome: CiDeployOutcome;
  stackId?: number;
  stackName?: string;
  endpointId?: number;
  instanceId?: number | null;
  detail: string;
  verifiedAppImages?: CiVerifiedAppImage[];
  previousGoodSnapshot?: CiLastKnownGoodSnapshot | null;
  updatedGoodSnapshot?: CiLastKnownGoodSnapshot | null;
  rollbackRecord?: CiRollbackRecord | null;
  haltPromotion?: boolean;
  haltReason?: string | null;
}

interface ClusterOrchestratorLike {
  name?: string;
  launchOneShotRunner?: (spec: {
    name: string;
    image: string;
    command?: string;
    envVars: Record<string, string>;
    networks?: string[];
    timeoutSeconds?: number;
    deadlineMs?: number;
    labels?: Record<string, string>;
  }) => Promise<{ runnerId: string; runnerName: string }>;
  inspectOneShotRunner?: (runnerId: string) => Promise<{
    settled: boolean;
    exitCode?: number | null;
    errorMessage?: string;
  }>;
  readOneShotLogs?: (runnerId: string, tail?: number) => Promise<string>;
  removeOneShotRunner?: (runnerId: string) => Promise<boolean>;
  scale?: (stack: Record<string, unknown>, replicas: number) => Promise<{ containersCreated?: string[] }>;
  getLogs?: (containerId: string, tail?: number) => Promise<string>;
  removeContainer?: (containerId: string) => Promise<void>;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function assertSafeHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported HTTP URL protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credentials in URL are not permitted');
  }
  return parsed;
}

function demuxDockerLogs(buf: Buffer): string {
  if (!buf || buf.length === 0) return '';
  const multiplexed =
    buf.length >= 8 && (buf[0] === 0 || buf[0] === 1 || buf[0] === 2) && buf[1] === 0 && buf[2] === 0 && buf[3] === 0;
  if (!multiplexed) return buf.toString('utf8');

  const chunks: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const frameLen = buf.readUInt32BE(offset + 4);
    offset += 8;
    if (offset + frameLen > buf.length) {
      chunks.push(buf.subarray(offset));
      break;
    }
    chunks.push(buf.subarray(offset, offset + frameLen));
    offset += frameLen;
  }
  return Buffer.concat(chunks).toString('utf8');
}

function injectLocalPullPolicyInCompose(composeText: string, repositories: string[]): string {
  if (!composeText.trim() || repositories.length === 0) return composeText;
  const lines = composeText.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    out.push(line);
    const imgMatch = /^(\s*)image\s*:\s*(.+?)(?:\s+#.*)?$/.exec(line);
    if (!imgMatch) continue;
    const indent = imgMatch[1];
    const expr = imgMatch[2].trim().replace(/^['"]|['"]$/g, '');
    if (!repositories.some((repo) => expr.startsWith(`${repo}:`) || expr.startsWith(`${repo}@`) || expr === repo)) {
      continue;
    }
    const nextLine = lines[i + 1] ?? '';
    if (!/^\s*pull_policy\s*:/.test(nextLine)) {
      out.push(`${indent}pull_policy: never`);
    }
  }
  return out.join('\n');
}

function pinComposeImageDigests(composeText: string, digestByRepo: Map<string, string>): string {
  if (!composeText.trim() || digestByRepo.size === 0) return composeText;
  const lines = composeText.split(/\r?\n/);
  return lines
    .map((line) => {
      const imgMatch = /^(\s*image\s*:\s*)(.+?)(\s+#.*)?$/.exec(line);
      if (!imgMatch) return line;
      const rawExpr = imgMatch[2].trim().replace(/^['"]|['"]$/g, '');
      for (const [repo, digestRef] of digestByRepo.entries()) {
        if (rawExpr === repo || rawExpr.startsWith(`${repo}:`) || rawExpr.startsWith(`${repo}@`)) {
          return `${imgMatch[1]}${digestRef}${imgMatch[3] ?? ''}`;
        }
      }
      return line;
    })
    .join('\n');
}

export class EphemeralContainerService {
  private fetchImpl: HttpFetchLike = (url, init) => fetch(url, init);
  public rolloutPollIntervalMs = 1000;
  public rolloutMaxWaitMs = 30_000;

  constructor(private readonly app: Application) {}

  setHttpFetch(fn: HttpFetchLike): void {
    this.fetchImpl = fn;
  }

  private hasCollection(name: string): boolean {
    try {
      return Boolean(this.app.db.getCollection(name));
    } catch {
      return false;
    }
  }

  private async decryptSecret(raw: unknown): Promise<string> {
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

  async resolvePortainerAuth(instanceId?: number | null): Promise<{ baseUrl: string; apiKey: string } | null> {
    if (!this.hasCollection(PORTAINER_INSTANCES_COLLECTION)) return null;
    const repo = this.app.db.getRepository(PORTAINER_INSTANCES_COLLECTION);
    const record = (await repo.findOne({
      filter: instanceId ? { id: instanceId, enabled: true } : { isDefault: true, enabled: true },
    })) as Model | null;
    if (!record) return null;

    const baseUrl = assertSafeHttpUrl(String(record.get('baseUrl') || ''))
      .toString()
      .replace(/\/+$/, '');
    const apiKey = await this.decryptSecret(record.get('apiKey'));
    return { baseUrl, apiKey };
  }

  private buildRunnerEnvList(params: {
    pipeline: CiPipelineRecord;
    gateRun: CiGateRunRecord;
    testRunId: number;
    groupId?: string;
    attempt?: number;
    tenantKey: string;
    postgresSchema: string;
    targetBaseUrl?: string | null;
    manifestUrl: string;
    callbackUrl: string;
    callbackToken?: string;
  }): Record<string, string> {
    const customEnv = isPlainRecord(params.pipeline.runnerEnv) ? params.pipeline.runnerEnv : {};
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries(customEnv)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        merged[k] = String(v ?? '');
      }
    }
    merged.CI = 'true';
    merged.TEST_RUN_ID = String(params.testRunId);
    merged.CI_GATE_RUN_ID = String(params.gateRun.id);
    if (params.groupId) {
      merged.RUNNER_GROUP_ID = params.groupId;
    }
    if (params.attempt !== undefined) {
      merged.RUNNER_ATTEMPT = String(params.attempt);
    }
    merged.TEST_TENANT_KEY = params.tenantKey;
    merged.PG_SCHEMA = params.postgresSchema;
    merged.GIT_COMMIT_SHA = params.gateRun.commitSha;
    merged.GIT_SHORT_SHA = params.gateRun.commitSha.slice(0, 7);
    merged.GIT_BRANCH = params.gateRun.branch;
    if (params.gateRun.mrIid) {
      merged.GIT_MR_IID = String(params.gateRun.mrIid);
    }
    if (params.targetBaseUrl) {
      merged.TARGET_BASE_URL = params.targetBaseUrl;
    }
    merged.NOCOBASE_MANIFEST_URL = params.manifestUrl;
    merged.NOCOBASE_REPORT_URL = params.callbackUrl;
    if (params.callbackToken) {
      merged.NOCOBASE_REPORT_TOKEN = params.callbackToken;
    }
    return merged;
  }

  async launchOneShotContainer(params: {
    pipeline: CiPipelineRecord;
    gateRun: CiGateRunRecord;
    testRunId: number;
    groupId?: string;
    attempt?: number;
    tenantKey: string;
    postgresSchema: string;
    targetBaseUrl?: string | null;
    manifestUrl: string;
    callbackUrl: string;
    callbackToken?: string;
    signal?: AbortSignal;
  }): Promise<EphemeralLaunchResult> {
    const image = String(params.pipeline.runnerImage || '').trim();
    if (!image || !/^[\w./:@-]+$/.test(image) || image.startsWith('-')) {
      throw new Error('Valid runnerImage is required for ephemeral container CI runner');
    }

    const envMap = this.buildRunnerEnvList(params);
    const timeoutMs = Number(params.pipeline.runnerTimeoutMs || DEFAULT_CI_TIMEOUT_MS);
    const deadlineMs = Date.now() + timeoutMs + 30_000;
    const cleanGroupSuffix = params.groupId ? `-${params.groupId.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 24)}` : '';
    const attemptSuffix = params.attempt ? `-a${params.attempt}` : '';
    const containerName = `nb-ci-run-${params.gateRun.id}-${params.testRunId}${cleanGroupSuffix}${attemptSuffix}`;
    const cmdString = String(params.pipeline.runnerCommand || '').trim();

    if (params.pipeline.runnerBackend === 'cluster_ephemeral') {
      const clusterPlugin = (this.app.pm.get('plugin-cluster-manager') || this.app.pm.get('cluster-manager')) as
        | { orchestrator?: ClusterOrchestratorLike | null }
        | undefined;
      const orchestrator = clusterPlugin?.orchestrator;
      if (!orchestrator) {
        throw new Error('Cluster Manager orchestrator adapter is not active for cluster_ephemeral runner');
      }

      if (typeof orchestrator.launchOneShotRunner === 'function') {
        const res = await orchestrator.launchOneShotRunner({
          name: containerName,
          image,
          ...(cmdString ? { command: cmdString } : {}),
          envVars: envMap,
          networks: params.pipeline.runnerNetwork ? [params.pipeline.runnerNetwork] : [],
          timeoutSeconds: Math.max(10, Math.ceil(timeoutMs / 1000)),
          deadlineMs,
          labels: {
            'nocobase.workflow-ci': 'true',
            'nocobase.workflow-ci.gate-run': String(params.gateRun.id),
            'nocobase.workflow-ci.test-run': String(params.testRunId),
          },
        });
        return {
          launched: true,
          backend: 'cluster_ephemeral',
          containerId: res.runnerId,
          containerName: res.runnerName || containerName,
          logs: [`Launched isolated cluster one-shot runner "${res.runnerId}" using image "${image}"`],
        };
      }

      if (params.pipeline.deployGateMode !== 'none') {
        throw new Error(
          'Cluster orchestrator does not implement isolated launchOneShotRunner(); refusing unsafe worker scale() fallback on gated pipeline',
        );
      }

      if (!orchestrator.scale) {
        throw new Error('Cluster Manager orchestrator adapter does not support launchOneShotRunner');
      }
      const scaleRes = await orchestrator.scale(
        {
          name: containerName,
          adapter: orchestrator.name === 'kubernetes' ? 'kubernetes' : 'docker',
          image,
          ...(cmdString ? { command: cmdString } : {}),
          envVars: envMap,
          networks: params.pipeline.runnerNetwork ? [params.pipeline.runnerNetwork] : [],
          volumes: [],
          replicas: 0,
          desiredReplicas: 1,
          enabled: true,
          restartPolicy: 'no',
          dockerSecurityOpt: ['no-new-privileges:true'],
        },
        1,
      );
      const createdId = scaleRes.containersCreated?.[0] || containerName;
      return {
        launched: true,
        backend: 'cluster_ephemeral',
        containerId: createdId,
        containerName,
        logs: [`Launched cluster ephemeral CI container "${createdId}" using image "${image}"`],
      };
    }

    const endpointId = Number(params.pipeline.portainerEndpointId || 0);
    if (!Number.isFinite(endpointId) || endpointId <= 0) {
      throw new Error('portainerEndpointId is required for portainer_ephemeral CI runner');
    }
    const auth = await this.resolvePortainerAuth(params.pipeline.portainerInstanceId);
    if (!auth) {
      throw new Error('Active Portainer instance not found for ephemeral CI runner');
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(auth.apiKey ? { 'X-API-Key': auth.apiKey } : {}),
    };
    const envArray = Object.entries(envMap).map(([k, v]) => `${k}=${v}`);

    const createResp = await this.fetchImpl(
      `${auth.baseUrl}/api/endpoints/${endpointId}/docker/containers/create?name=${encodeURIComponent(containerName)}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          Image: image,
          ...(cmdString ? { Cmd: ['sh', '-lc', cmdString] } : {}),
          Env: envArray,
          Labels: {
            'nocobase.workflow-ci': 'true',
            'nocobase.workflow-ci.gate-run': String(params.gateRun.id),
            'nocobase.workflow-ci.test-run': String(params.testRunId),
            'nocobase.workflow-ci.deadline': String(deadlineMs),
          },
          HostConfig: {
            SecurityOpt: ['no-new-privileges:true'],
            ...(params.pipeline.runnerNetwork ? { NetworkMode: params.pipeline.runnerNetwork } : {}),
          },
        }),
        signal: params.signal,
      },
    );

    if (!createResp.ok) {
      throw new Error(`Portainer Docker create container failed with HTTP ${createResp.status}`);
    }
    const createdPayload = (await createResp.json()) as { Id?: string };
    const containerId = String(createdPayload.Id || containerName);

    const startResp = await this.fetchImpl(
      `${auth.baseUrl}/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/start`,
      {
        method: 'POST',
        headers,
        signal: params.signal,
      },
    );
    if (!startResp.ok && startResp.status !== 304) {
      await this.cleanupContainer(params.pipeline, containerId).catch(() => false);
      throw new Error(`Portainer Docker start container failed with HTTP ${startResp.status}`);
    }

    return {
      launched: true,
      backend: 'portainer_ephemeral',
      containerId,
      containerName,
      logs: [
        `Launched one-shot Portainer container "${containerName}" (${containerId.slice(
          0,
          12,
        )}) on endpoint #${endpointId}`,
      ],
    };
  }

  async inspectRunnerContainer(
    pipeline: CiPipelineRecord,
    containerId: string,
    signal?: AbortSignal,
  ): Promise<EphemeralContainerStatus> {
    if (!containerId) return { settled: false };
    if (pipeline.runnerBackend === 'cluster_ephemeral') {
      const clusterPlugin = (this.app.pm.get('plugin-cluster-manager') || this.app.pm.get('cluster-manager')) as
        | { orchestrator?: ClusterOrchestratorLike | null }
        | undefined;
      if (typeof clusterPlugin?.orchestrator?.inspectOneShotRunner === 'function') {
        const res = await clusterPlugin.orchestrator.inspectOneShotRunner(containerId);
        return {
          settled: res.settled,
          exitCode: typeof res.exitCode === 'number' ? res.exitCode : undefined,
          errorMessage: res.errorMessage,
        };
      }
      return { settled: false };
    }
    return this.inspectPortainerContainer(pipeline, containerId, signal);
  }

  async inspectPortainerContainer(
    pipeline: CiPipelineRecord,
    containerId: string,
    signal?: AbortSignal,
  ): Promise<EphemeralContainerStatus> {
    const endpointId = Number(pipeline.portainerEndpointId || 0);
    if (!endpointId || !containerId) return { settled: false };
    const auth = await this.resolvePortainerAuth(pipeline.portainerInstanceId);
    if (!auth) return { settled: false };

    const headers: Record<string, string> = {
      ...(auth.apiKey ? { 'X-API-Key': auth.apiKey } : {}),
    };

    const inspectResp = await this.fetchImpl(
      `${auth.baseUrl}/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/json`,
      { method: 'GET', headers, signal },
    );
    if (!inspectResp.ok) {
      return { settled: false };
    }
    const detail = (await inspectResp.json()) as {
      State?: { Running?: boolean; Status?: string; ExitCode?: number; Error?: string };
    };
    const state = detail.State;
    if (!state || state.Running || state.Status === 'created' || state.Status === 'restarting') {
      return { settled: false };
    }

    const exitCode = typeof state.ExitCode === 'number' ? state.ExitCode : 1;
    return {
      settled: true,
      exitCode,
      ...(exitCode !== 0
        ? { errorMessage: state.Error || `Ephemeral CI container exited with non-zero code ${exitCode}` }
        : {}),
    };
  }

  async readContainerLogs(pipeline: CiPipelineRecord, containerId?: string | null, tail = 200): Promise<string | null> {
    if (!containerId) return null;
    if (pipeline.runnerBackend === 'cluster_ephemeral') {
      const clusterPlugin = (this.app.pm.get('plugin-cluster-manager') || this.app.pm.get('cluster-manager')) as
        | { orchestrator?: ClusterOrchestratorLike | null }
        | undefined;
      if (typeof clusterPlugin?.orchestrator?.readOneShotLogs === 'function') {
        return await clusterPlugin.orchestrator.readOneShotLogs(containerId, tail).catch(() => null);
      }
      if (typeof clusterPlugin?.orchestrator?.getLogs === 'function') {
        return await clusterPlugin.orchestrator.getLogs(containerId, tail).catch(() => null);
      }
      return null;
    }

    const endpointId = Number(pipeline.portainerEndpointId || 0);
    if (!endpointId) return null;
    const auth = await this.resolvePortainerAuth(pipeline.portainerInstanceId);
    if (!auth) return null;

    try {
      const resp = await this.fetchImpl(
        `${auth.baseUrl}/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(
          containerId,
        )}/logs?stdout=1&stderr=1&tail=${Math.max(10, Math.min(1000, tail))}`,
        {
          method: 'GET',
          headers: auth.apiKey ? { 'X-API-Key': auth.apiKey } : {},
        },
      );
      if (!resp.ok) return null;
      const arrBuf = await resp.arrayBuffer();
      return demuxDockerLogs(Buffer.from(arrBuf)).trim() || null;
    } catch {
      return null;
    }
  }

  async cleanupContainer(pipeline: CiPipelineRecord, containerId?: string | null): Promise<boolean> {
    if (!containerId) return true;
    if (pipeline.runnerBackend === 'cluster_ephemeral') {
      const clusterPlugin = (this.app.pm.get('plugin-cluster-manager') || this.app.pm.get('cluster-manager')) as
        | { orchestrator?: ClusterOrchestratorLike | null }
        | undefined;
      if (typeof clusterPlugin?.orchestrator?.removeOneShotRunner === 'function') {
        return await clusterPlugin.orchestrator.removeOneShotRunner(containerId).catch(() => false);
      }
      if (typeof clusterPlugin?.orchestrator?.removeContainer === 'function') {
        try {
          await clusterPlugin.orchestrator.removeContainer(containerId);
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }

    const endpointId = Number(pipeline.portainerEndpointId || 0);
    if (!endpointId) return false;
    const auth = await this.resolvePortainerAuth(pipeline.portainerInstanceId);
    if (!auth) return false;

    try {
      const resp = await this.fetchImpl(
        `${auth.baseUrl}/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(
          containerId,
        )}?force=true&v=true`,
        {
          method: 'DELETE',
          headers: auth.apiKey ? { 'X-API-Key': auth.apiKey } : {},
        },
      );
      return resp.ok || resp.status === 404;
    } catch {
      return false;
    }
  }

  private async fetchEndpointDockerInfo(
    auth: { baseUrl: string; apiKey: string },
    endpointId: number,
    signal?: AbortSignal,
  ): Promise<{ id: string; architecture?: string; osType?: string } | null> {
    try {
      const resp = await this.fetchImpl(`${auth.baseUrl}/api/endpoints/${endpointId}/docker/info`, {
        method: 'GET',
        headers: auth.apiKey ? { 'X-API-Key': auth.apiKey } : {},
        signal,
      });
      if (!resp.ok) return null;
      const raw = (await resp.json()) as { ID?: string; Architecture?: string; OSType?: string };
      const id = String(raw?.ID ?? '').trim();
      if (!id) return null;
      return {
        id,
        architecture: raw?.Architecture,
        osType: raw?.OSType,
      };
    } catch {
      return null;
    }
  }

  private async listRuntimeStackContainers(params: {
    auth: { baseUrl: string; apiKey: string };
    endpointId: number;
    stackName: string;
    signal?: AbortSignal;
  }): Promise<
    Array<{
      id: string;
      name: string;
      serviceName?: string;
      image: string;
      imageId: string;
      state: string;
      status: string;
      healthy: boolean;
    }>
  > {
    const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${params.stackName}`] }));
    const resp = await this.fetchImpl(
      `${params.auth.baseUrl}/api/endpoints/${params.endpointId}/docker/containers/json?all=1&filters=${filters}`,
      {
        method: 'GET',
        headers: params.auth.apiKey ? { 'X-API-Key': params.auth.apiKey } : {},
        signal: params.signal,
      },
    );
    if (!resp.ok) {
      throw new Error(`Unable to inspect containers of stack "${params.stackName}" (HTTP ${resp.status})`);
    }
    const rawList = (await resp.json()) as Array<{
      Id?: string;
      Names?: string[];
      Image?: string;
      ImageID?: string;
      State?: string;
      Status?: string;
      Labels?: Record<string, string>;
    }>;
    if (!Array.isArray(rawList)) return [];

    return rawList.map((c) => {
      const state = String(c.State ?? '').toLowerCase();
      const status = String(c.Status ?? '');
      const unhealthyOrStarting =
        /\((?:unhealthy|health:\s*starting)\)/i.test(status) || state === 'restarting' || state === 'dead';
      const firstName = Array.isArray(c.Names) && c.Names[0] ? c.Names[0].replace(/^\/+/, '') : String(c.Id ?? '');
      return {
        id: String(c.Id ?? ''),
        name: firstName,
        serviceName: c.Labels?.['com.docker.compose.service'],
        image: String(c.Image ?? ''),
        imageId: String(c.ImageID ?? ''),
        state,
        status,
        healthy: state === 'running' && !unhealthyOrStarting,
      };
    });
  }

  private async waitAndVerifyStackHealthAndImages(params: {
    auth: { baseUrl: string; apiKey: string };
    endpointId: number;
    stackName: string;
    desiredReplicas: number;
    expectedImages: Array<{
      serviceName?: string;
      imageRef?: string;
      imageId?: string | null;
      repoDigest?: string | null;
      tag?: string | null;
    }>;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; verifiedAppImages: CiVerifiedAppImage[]; reason?: string }> {
    const deadline = Date.now() + this.rolloutMaxWaitMs;
    let lastReason = `Timed out waiting for stack "${params.stackName}" containers`;

    while (Date.now() <= deadline) {
      if (params.signal?.aborted) {
        return { ok: false, verifiedAppImages: [], reason: 'Rollout verification aborted' };
      }

      let containers: Awaited<ReturnType<EphemeralContainerService['listRuntimeStackContainers']>> = [];
      try {
        containers = await this.listRuntimeStackContainers({
          auth: params.auth,
          endpointId: params.endpointId,
          stackName: params.stackName,
          signal: params.signal,
        });
      } catch (error) {
        lastReason = error instanceof Error ? error.message : String(error);
        return { ok: false, verifiedAppImages: [], reason: lastReason };
      }

      if (containers.length < params.desiredReplicas) {
        lastReason = `Insufficient replicas on "${params.stackName}": found ${containers.length}/${params.desiredReplicas}`;
      } else if (containers.some((c) => !c.healthy)) {
        const bad = containers.filter((c) => !c.healthy).map((c) => `${c.name}(${c.state}:${c.status})`);
        lastReason = `Unhealthy or restarting container(s) on "${params.stackName}": ${bad.join(', ')}`;
      } else {
        let imageMismatch: string | null = null;
        for (const exp of params.expectedImages) {
          const matchingContainers = exp.serviceName
            ? containers.filter((c) => c.serviceName === exp.serviceName)
            : containers;
          if (matchingContainers.length === 0) {
            imageMismatch = `Expected service "${exp.serviceName || 'app'}" has 0 running containers`;
            break;
          }
          for (const mc of matchingContainers) {
            if (exp.imageId && mc.imageId && mc.imageId !== exp.imageId) {
              imageMismatch = `Container "${mc.name}" is running imageId "${mc.imageId}", expected "${exp.imageId}"`;
              break;
            }
            if (exp.repoDigest && mc.image.includes('@sha256:') && mc.image !== exp.repoDigest) {
              imageMismatch = `Container "${mc.name}" is running digest "${mc.image}", expected "${exp.repoDigest}"`;
              break;
            }
            if (!exp.imageId && exp.tag && !mc.image.endsWith(`:${exp.tag}`) && !mc.image.includes('@sha256:')) {
              imageMismatch = `Container "${mc.name}" is running image "${mc.image}", expected tag ":${exp.tag}"`;
              break;
            }
          }
          if (imageMismatch) break;
        }

        if (!imageMismatch) {
          return {
            ok: true,
            verifiedAppImages: containers.map((c) => ({
              containerId: c.id.slice(0, 12),
              containerName: c.name,
              ...(c.serviceName ? { serviceName: c.serviceName } : {}),
              imageRef: c.image,
              imageId: c.imageId,
              healthy: c.healthy,
            })),
          };
        }
        lastReason = imageMismatch;
      }

      if (Date.now() + this.rolloutPollIntervalMs > deadline) {
        break;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, this.rolloutPollIntervalMs);
      });
    }

    return { ok: false, verifiedAppImages: [], reason: lastReason };
  }

  private async verifySnapshotImagesExist(
    auth: { baseUrl: string; apiKey: string },
    endpointId: number,
    snapshot: CiLastKnownGoodSnapshot,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (snapshot.verifiedAppImages.length === 0) return false;
    try {
      const resp = await this.fetchImpl(`${auth.baseUrl}/api/endpoints/${endpointId}/docker/images/json`, {
        method: 'GET',
        headers: auth.apiKey ? { 'X-API-Key': auth.apiKey } : {},
        signal,
      });
      if (!resp.ok) {
        // If every image uses an immutable registry digest, Docker can pull it from registry during rollback
        return snapshot.verifiedAppImages.every((img) => img.imageRef.includes('@sha256:') || Boolean(img.repoDigest));
      }
      const images = (await resp.json()) as Array<{
        Id?: string;
        RepoTags?: string[] | null;
        RepoDigests?: string[] | null;
      }>;
      if (!Array.isArray(images)) return false;

      return snapshot.verifiedAppImages.every((reqImg) => {
        if (reqImg.imageRef.includes('@sha256:') || reqImg.repoDigest) return true;
        return images.some(
          (item) =>
            (reqImg.imageId && item.Id === reqImg.imageId) ||
            (Array.isArray(item.RepoTags) && item.RepoTags.includes(reqImg.imageRef)),
        );
      });
    } catch {
      return false;
    }
  }

  async promoteRuntimeDeployStack(params: {
    pipeline: CiPipelineRecord;
    gateRun: CiGateRunRecord;
    buildProvenance?: BuildProvenanceInput | null;
    signal?: AbortSignal;
  }): Promise<PromoteStackResult> {
    if (params.pipeline.promotionHalted) {
      return {
        promoted: false,
        deployOutcome: 'blocked',
        detail: `Production promotion is halted on pipeline "${params.pipeline.key}": ${
          params.pipeline.promotionHaltReason || 'Ops intervention required from previous failed rollout'
        }`,
      };
    }

    let instanceId = params.pipeline.deployInstanceId ?? params.pipeline.portainerInstanceId ?? null;
    let endpointId = params.pipeline.deployEndpointId ?? params.pipeline.portainerEndpointId ?? null;
    let stackId = params.pipeline.deployStackId ?? null;

    if (
      (!stackId || !endpointId) &&
      params.pipeline.portainerPipelineId &&
      this.hasCollection(PORTAINER_PIPELINES_COLLECTION)
    ) {
      const linked = (await this.app.db
        .getRepository(PORTAINER_PIPELINES_COLLECTION)
        .findOne({ filterByTk: params.pipeline.portainerPipelineId })) as Model | null;
      if (linked) {
        stackId = stackId ?? (linked.get('deployStackId') != null ? Number(linked.get('deployStackId')) : null);
        endpointId =
          endpointId ?? (linked.get('deployEndpointId') != null ? Number(linked.get('deployEndpointId')) : null);
        instanceId =
          instanceId ?? (linked.get('deployInstanceId') != null ? Number(linked.get('deployInstanceId')) : null);
      }
    }

    if (!stackId || !endpointId) {
      return {
        promoted: false,
        deployOutcome: 'blocked',
        detail:
          'Quality Gate blocked promotion: deployStackId and deployEndpointId are required when deploy gate is enabled',
      };
    }

    const auth = await this.resolvePortainerAuth(instanceId);
    if (!auth) {
      return {
        promoted: false,
        deployOutcome: 'failed',
        stackId,
        endpointId,
        instanceId,
        detail: 'Portainer instance unavailable for runtime stack promotion',
      };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(auth.apiKey ? { 'X-API-Key': auth.apiKey } : {}),
    };

    const prodDaemonInfo = await this.fetchEndpointDockerInfo(auth, endpointId, params.signal);
    const artifacts = params.buildProvenance?.serviceArtifacts ?? [];
    const hasAllRegistryDigests = artifacts.length > 0 && artifacts.every((a) => Boolean(a.repoDigest));
    const isSameEngineLocalMode = !hasAllRegistryDigests;

    if (isSameEngineLocalMode && params.buildProvenance?.dockerDaemonId) {
      if (!prodDaemonInfo?.id || prodDaemonInfo.id !== params.buildProvenance.dockerDaemonId) {
        return {
          promoted: false,
          deployOutcome: 'blocked',
          stackId,
          endpointId,
          instanceId,
          detail: `DOCKER_ENGINE_MISMATCH: Build ran on Docker Engine "${
            params.buildProvenance.dockerDaemonId
          }" without registry digests, but production endpoint #${endpointId} is "${prodDaemonInfo?.id || 'unknown'}"`,
        };
      }
    }

    const stackResp = await this.fetchImpl(`${auth.baseUrl}/api/stacks/${stackId}`, {
      method: 'GET',
      headers,
      signal: params.signal,
    });
    if (!stackResp.ok) {
      return {
        promoted: false,
        deployOutcome: 'failed',
        stackId,
        endpointId,
        instanceId,
        detail: `Failed to read Portainer runtime stack #${stackId} (HTTP ${stackResp.status})`,
      };
    }
    const stackDetail = (await stackResp.json()) as {
      Name?: string;
      Env?: Array<{ name?: string; value?: string }>;
    };
    const stackName = stackDetail.Name || String(stackId);

    const fileResp = await this.fetchImpl(`${auth.baseUrl}/api/stacks/${stackId}/file`, {
      method: 'GET',
      headers,
      signal: params.signal,
    });
    const filePayload = fileResp.ok
      ? ((await fileResp.json()) as { StackFileContent?: string })
      : { StackFileContent: '' };
    const currentComposeContent = filePayload.StackFileContent ?? '';

    const currentRunning = await this.listRuntimeStackContainers({
      auth,
      endpointId,
      stackName,
      signal: params.signal,
    }).catch(() => []);
    const healthyCurrent = currentRunning.filter((c) => c.healthy);

    const previousGoodSnapshot: CiLastKnownGoodSnapshot | null =
      healthyCurrent.length > 0 && currentComposeContent.trim()
        ? {
            capturedAt: new Date().toISOString(),
            stackId,
            stackName,
            endpointId,
            instanceId,
            stackFileContent: currentComposeContent,
            env: (stackDetail.Env ?? [])
              .filter((p): p is { name: string; value?: string } => Boolean(p?.name))
              .map((p) => ({ name: p.name, value: String(p.value ?? '') })),
            desiredReplicas: healthyCurrent.length,
            dockerDaemonId: prodDaemonInfo?.id ?? null,
            verifiedAppImages: healthyCurrent.map((c) => ({
              containerId: c.id.slice(0, 12),
              containerName: c.name,
              ...(c.serviceName ? { serviceName: c.serviceName } : {}),
              imageRef: c.image,
              imageId: c.imageId,
              healthy: true,
            })),
          }
        : params.pipeline.lastKnownGoodSnapshot ?? null;

    const desiredReplicas = Math.max(1, healthyCurrent.length || previousGoodSnapshot?.desiredReplicas || 1);
    const resolvedTag = params.buildProvenance?.resolvedImageTag || params.gateRun.commitSha.slice(0, 7);
    const tagEnvName = params.buildProvenance?.imageTagEnvName || 'VERIFIED_IMAGE_TAG';

    const envMap = new Map<string, string>();
    for (const pair of stackDetail.Env ?? []) {
      if (pair?.name) envMap.set(pair.name, String(pair.value ?? ''));
    }
    envMap.set('GIT_COMMIT_SHA', params.gateRun.commitSha);
    envMap.set('GIT_SHORT_SHA', resolvedTag);
    envMap.set('GIT_BRANCH', params.gateRun.branch);
    envMap.set('VERIFIED_IMAGE_TAG', resolvedTag);
    if (tagEnvName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tagEnvName)) {
      envMap.set(tagEnvName, resolvedTag);
    }

    let nextComposeContent = currentComposeContent;
    if (hasAllRegistryDigests) {
      const digestByRepo = new Map<string, string>();
      for (const art of artifacts) {
        if (art.repository && art.repoDigest) {
          digestByRepo.set(art.repository, art.repoDigest);
        }
      }
      nextComposeContent = pinComposeImageDigests(nextComposeContent, digestByRepo);
    } else if (artifacts.length > 0) {
      nextComposeContent = injectLocalPullPolicyInCompose(
        nextComposeContent,
        artifacts.map((a) => a.repository).filter(Boolean),
      );
    }

    let putErrorMsg: string | null = null;
    try {
      const putResp = await this.fetchImpl(`${auth.baseUrl}/api/stacks/${stackId}?endpointId=${endpointId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          StackFileContent: nextComposeContent,
          Env: [...envMap.entries()].map(([name, value]) => ({ name, value })),
          Prune: false,
          PullImage: hasAllRegistryDigests,
        }),
        signal: params.signal,
      });
      if (!putResp.ok) {
        putErrorMsg = `Portainer stack update HTTP ${putResp.status}`;
      }
    } catch (error) {
      // On connection reset/timeout during PUT, do NOT blindly retry — inspect actual container rollout state below!
      putErrorMsg = `Portainer PUT connection interrupted (${error instanceof Error ? error.message : String(error)})`;
    }

    const expectedImages =
      artifacts.length > 0
        ? artifacts.map((a) => ({
            serviceName: a.serviceName,
            imageRef: a.repoDigest || a.imageRef,
            imageId: a.imageConfigId ?? null,
            repoDigest: a.repoDigest ?? null,
            tag: a.tag || resolvedTag,
          }))
        : [{ tag: resolvedTag }];

    const verification = await this.waitAndVerifyStackHealthAndImages({
      auth,
      endpointId,
      stackName,
      desiredReplicas,
      expectedImages,
      signal: params.signal,
    });

    if (verification.ok) {
      const updatedGoodSnapshot: CiLastKnownGoodSnapshot = {
        capturedAt: new Date().toISOString(),
        stackId,
        stackName,
        endpointId,
        instanceId,
        stackFileContent: nextComposeContent,
        env: [...envMap.entries()].map(([name, value]) => ({ name, value })),
        desiredReplicas: verification.verifiedAppImages.length,
        verifiedImageTag: resolvedTag,
        dockerDaemonId: prodDaemonInfo?.id ?? null,
        verifiedAppImages: verification.verifiedAppImages,
      };
      return {
        promoted: true,
        deployOutcome: 'deployed',
        stackId,
        stackName,
        endpointId,
        instanceId,
        detail: `Promoted & verified ${verification.verifiedAppImages.length} healthy container(s) on stack "${stackName}" (tag=${resolvedTag})`,
        verifiedAppImages: verification.verifiedAppImages,
        previousGoodSnapshot,
        updatedGoodSnapshot,
      };
    }

    const failureReason = [putErrorMsg, verification.reason].filter(Boolean).join(' — ');
    const dbBackwardCompatible = params.pipeline.dbBackwardCompatible !== false;
    const hasRollbackSnapshot =
      Boolean(previousGoodSnapshot?.stackFileContent?.trim()) &&
      Boolean(previousGoodSnapshot && previousGoodSnapshot.verifiedAppImages.length > 0);
    const snapshotImagesAvailable =
      dbBackwardCompatible && previousGoodSnapshot
        ? await this.verifySnapshotImagesExist(auth, endpointId, previousGoodSnapshot, params.signal)
        : false;

    if (!dbBackwardCompatible || !hasRollbackSnapshot || !snapshotImagesAvailable || !previousGoodSnapshot) {
      const ineligibleReason = !dbBackwardCompatible
        ? 'dbBackwardCompatible is false (refusing automatic rollback over non-backward-compatible schema)'
        : !hasRollbackSnapshot
          ? 'No previous lastKnownGoodSnapshot recorded for this production stack'
          : 'Previous lastKnownGoodSnapshot image is no longer present on the Docker engine/registry';

      const rollbackRecord: CiRollbackRecord = {
        triggeredAt: new Date().toISOString(),
        reason: failureReason,
        eligible: false,
        dbBackwardCompatible,
        restoredFromCapturedAt: previousGoodSnapshot?.capturedAt ?? null,
        rollbackSucceeded: false,
        detail: `Rollout failed (${failureReason}); auto-rollback skipped: ${ineligibleReason}`,
      };
      return {
        promoted: false,
        deployOutcome: 'ops_intervention_required',
        stackId,
        stackName,
        endpointId,
        instanceId,
        detail: rollbackRecord.detail,
        previousGoodSnapshot,
        rollbackRecord,
        haltPromotion: true,
        haltReason: rollbackRecord.detail,
      };
    }

    // Execute automatic rollback to previousGoodSnapshot and re-verify health + image!
    const lkgHasDigests = previousGoodSnapshot.verifiedAppImages.every(
      (img) => img.imageRef.includes('@sha256:') || Boolean(img.repoDigest),
    );
    let rollbackPutOk = false;
    try {
      const rbResp = await this.fetchImpl(`${auth.baseUrl}/api/stacks/${stackId}?endpointId=${endpointId}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          StackFileContent: previousGoodSnapshot.stackFileContent,
          Env: previousGoodSnapshot.env,
          Prune: false,
          PullImage: lkgHasDigests,
        }),
        signal: params.signal,
      });
      rollbackPutOk = rbResp.ok;
    } catch {
      rollbackPutOk = false;
    }

    const rbVerify = rollbackPutOk
      ? await this.waitAndVerifyStackHealthAndImages({
          auth,
          endpointId,
          stackName,
          desiredReplicas: previousGoodSnapshot.desiredReplicas,
          expectedImages: previousGoodSnapshot.verifiedAppImages.map((img) => ({
            serviceName: img.serviceName,
            imageRef: img.imageRef,
            imageId: img.imageId || null,
            repoDigest: img.repoDigest ?? null,
          })),
          signal: params.signal,
        })
      : { ok: false, verifiedAppImages: [], reason: 'Rollback PUT request failed' };

    if (rbVerify.ok) {
      const verifiedAt = new Date().toISOString();
      const rollbackRecord: CiRollbackRecord = {
        triggeredAt: verifiedAt,
        reason: failureReason,
        eligible: true,
        dbBackwardCompatible,
        restoredFromCapturedAt: previousGoodSnapshot.capturedAt,
        rollbackSucceeded: true,
        rollbackVerifiedAt: verifiedAt,
        detail: `Rollout failed (${failureReason}); automatically rolled back "${stackName}" to lastKnownGood (${previousGoodSnapshot.capturedAt}) and verified ${rbVerify.verifiedAppImages.length} healthy replica(s)`,
      };
      return {
        promoted: false,
        deployOutcome: 'rolled_back',
        stackId,
        stackName,
        endpointId,
        instanceId,
        detail: rollbackRecord.detail,
        verifiedAppImages: rbVerify.verifiedAppImages,
        previousGoodSnapshot,
        rollbackRecord,
      };
    }

    const rollbackRecord: CiRollbackRecord = {
      triggeredAt: new Date().toISOString(),
      reason: failureReason,
      eligible: true,
      dbBackwardCompatible,
      restoredFromCapturedAt: previousGoodSnapshot.capturedAt,
      rollbackSucceeded: false,
      detail: `Rollout failed (${failureReason}) AND automatic rollback verification failed (${rbVerify.reason}); halting further promotions`,
    };
    return {
      promoted: false,
      deployOutcome: 'ops_intervention_required',
      stackId,
      stackName,
      endpointId,
      instanceId,
      detail: rollbackRecord.detail,
      previousGoodSnapshot,
      rollbackRecord,
      haltPromotion: true,
      haltReason: rollbackRecord.detail,
    };
  }
}
