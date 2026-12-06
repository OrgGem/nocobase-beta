/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { timingSafeEqual } from 'node:crypto';
import type { Model } from '@nocobase/database';
import type Application from '@nocobase/server';
import { DEFAULT_WEBHOOK_DISPATCH_TIMEOUT_MS, PORTAINER_INSTANCES_COLLECTION } from '../../shared/constants';
import { isPlainRecord } from '../../shared/diff';
import type {
  ExpectedServiceImageArtifact,
  TestRunManifest,
  TestRunRecord,
  TestTenantRecord,
} from '../../shared/types';

export interface HttpFetchResponseLike {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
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
) => Promise<HttpFetchResponseLike>;

export interface OutboundWebhookDispatchResult {
  dispatched: boolean;
  status: number;
  logs: string[];
}

export interface PortainerPlaywrightDispatchResult {
  dispatched: boolean;
  waitingForCallback: boolean;
  waitingForContainerExit?: boolean;
  stackName?: string;
  logs: string[];
  errorMessage?: string;
}

export interface PortainerContainerExitCheckResult {
  settled: boolean;
  allZero: boolean;
  errorMessage?: string;
  logs?: string[];
}

export interface QaStackVerificationResult {
  stackId: number;
  stackName: string;
  endpointId: number;
  dockerDaemonId?: string | null;
  qaLockWaitMs: number;
  verifiedContainers: Array<{
    containerId: string;
    serviceName: string;
    image: string;
    imageConfigId: string;
    healthy: boolean;
  }>;
  logs: string[];
}

interface ActiveQaStackLease {
  leaseKey: string;
  ownerRunId: number;
  acquiredAtMs: number;
  expiresAtMs: number;
  heartbeatTimer: NodeJS.Timeout | null;
  waitQueue: Array<{
    runId: number;
    resolve: () => void;
    reject: (err: Error) => void;
  }>;
}

const DEFAULT_QA_LEASE_TTL_MS = 180_000;
const QA_LEASE_HEARTBEAT_MS = 45_000;
const BLOCKED_METADATA_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal']);

export function assertSafeTargetUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}"; expected http: or https:`);
  }
  if (BLOCKED_METADATA_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Target host "${parsed.hostname}" is blocked by SSRF policy`);
  }
  return parsed;
}

export function verifyCallbackTokenConstantTime(
  expected: string | null | undefined,
  provided: string | undefined,
): boolean {
  const cleanExpected = String(expected ?? '').trim();
  const cleanProvided = String(provided ?? '').trim();
  if (!cleanExpected || !cleanProvided) {
    return false;
  }
  const left = Buffer.from(cleanExpected, 'utf8');
  const right = Buffer.from(cleanProvided, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

export class QaStackEnvironmentError extends Error {
  constructor(
    public readonly reasonCode: 'QA_STACK_UNHEALTHY' | 'QA_IMAGE_MISMATCH',
    message: string,
  ) {
    super(`${reasonCode}: ${message}`);
    this.name = 'QaStackEnvironmentError';
  }
}

export class E2ERunnerService {
  private fetchImpl: HttpFetchFn = (url, init) => fetch(url, init);
  private readonly qaLeases = new Map<string, ActiveQaStackLease>();
  private readonly runToLeaseKey = new Map<number, string>();

  constructor(private readonly app: Application) {}

  setHttpFetch(fn: HttpFetchFn): void {
    this.fetchImpl = fn;
  }

  private async decryptSecretIfNeeded(raw: unknown): Promise<string> {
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

  buildQaStackLeaseKey(instanceId: number | null | undefined, endpointId: number, stackId: number): string {
    return `qa-stack:${Number(instanceId || 0)}:${Number(endpointId)}:${Number(stackId)}`;
  }

  async acquireQaStackLease(params: {
    runId: number;
    instanceId?: number | null;
    endpointId: number;
    stackId: number;
    ttlMs?: number;
    maxWaitMs?: number;
    signal?: AbortSignal;
  }): Promise<{ leaseKey: string; waitMs: number }> {
    const leaseKey = this.buildQaStackLeaseKey(params.instanceId, params.endpointId, params.stackId);
    const ttlMs = Math.max(15_000, Number(params.ttlMs || DEFAULT_QA_LEASE_TTL_MS));
    const maxWaitMs = Math.max(2_000, Number(params.maxWaitMs || 300_000));
    const waitStartedAt = Date.now();

    const startHeartbeat = (lease: ActiveQaStackLease) => {
      if (lease.heartbeatTimer) {
        clearInterval(lease.heartbeatTimer);
      }
      lease.heartbeatTimer = setInterval(
        () => {
          if (this.qaLeases.get(lease.leaseKey)?.ownerRunId === lease.ownerRunId) {
            lease.expiresAtMs = Date.now() + ttlMs;
          }
        },
        Math.min(QA_LEASE_HEARTBEAT_MS, Math.floor(ttlMs / 2)),
      );
      lease.heartbeatTimer.unref?.();
    };

    const existing = this.qaLeases.get(leaseKey);
    if (!existing || existing.ownerRunId === params.runId || existing.expiresAtMs <= Date.now()) {
      const carryoverQueue = existing?.waitQueue ?? [];
      if (existing?.heartbeatTimer) {
        clearInterval(existing.heartbeatTimer);
      }
      const acquired: ActiveQaStackLease = {
        leaseKey,
        ownerRunId: params.runId,
        acquiredAtMs: Date.now(),
        expiresAtMs: Date.now() + ttlMs,
        heartbeatTimer: null,
        waitQueue: carryoverQueue,
      };
      startHeartbeat(acquired);
      this.qaLeases.set(leaseKey, acquired);
      this.runToLeaseKey.set(params.runId, leaseKey);
      return { leaseKey, waitMs: 0 };
    }

    await new Promise<void>((resolve, reject) => {
      const waiter = { runId: params.runId, resolve, reject };
      existing.waitQueue.push(waiter);

      const timer = setTimeout(() => {
        const idx = existing.waitQueue.indexOf(waiter);
        if (idx !== -1) existing.waitQueue.splice(idx, 1);
        reject(
          new QaStackEnvironmentError(
            'QA_STACK_UNHEALTHY',
            `Timed out after ${maxWaitMs}ms waiting for exclusive QA stack lease (${leaseKey}, held by run #${existing.ownerRunId})`,
          ),
        );
      }, maxWaitMs);
      timer.unref?.();

      const onAbort = () => {
        clearTimeout(timer);
        const idx = existing.waitQueue.indexOf(waiter);
        if (idx !== -1) existing.waitQueue.splice(idx, 1);
        reject(new Error('Aborted while waiting for QA stack lease'));
      };
      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      const origResolve = waiter.resolve;
      waiter.resolve = () => {
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onAbort);
        origResolve();
      };
    });

    const promoted = this.qaLeases.get(leaseKey);
    if (promoted && promoted.ownerRunId === params.runId) {
      promoted.acquiredAtMs = Date.now();
      promoted.expiresAtMs = Date.now() + ttlMs;
      startHeartbeat(promoted);
    }
    this.runToLeaseKey.set(params.runId, leaseKey);

    return {
      leaseKey,
      waitMs: Math.max(0, Date.now() - waitStartedAt),
    };
  }

  releaseQaStackLease(runId: number): boolean {
    const leaseKey = this.runToLeaseKey.get(runId);
    if (!leaseKey) return false;
    this.runToLeaseKey.delete(runId);

    const active = this.qaLeases.get(leaseKey);
    if (!active || active.ownerRunId !== runId) {
      return false;
    }

    if (active.heartbeatTimer) {
      clearInterval(active.heartbeatTimer);
      active.heartbeatTimer = null;
    }

    const nextWaiter = active.waitQueue.shift();
    if (nextWaiter) {
      active.ownerRunId = nextWaiter.runId;
      active.acquiredAtMs = Date.now();
      active.expiresAtMs = Date.now() + DEFAULT_QA_LEASE_TTL_MS;
      nextWaiter.resolve();
      return true;
    }

    this.qaLeases.delete(leaseKey);
    return true;
  }

  releaseAllQaStackLeases(): void {
    for (const lease of this.qaLeases.values()) {
      if (lease.heartbeatTimer) {
        clearInterval(lease.heartbeatTimer);
      }
      for (const waiter of lease.waitQueue) {
        waiter.reject(new Error('Test Manager service shutting down'));
      }
    }
    this.qaLeases.clear();
    this.runToLeaseKey.clear();
  }

  private async resolvePortainerConnection(instanceId?: number | null): Promise<{
    instanceId: number;
    baseUrl: string;
    headers: Record<string, string>;
  }> {
    let portainerCollectionExists = false;
    try {
      portainerCollectionExists = Boolean(this.app.db.getCollection(PORTAINER_INSTANCES_COLLECTION));
    } catch {
      portainerCollectionExists = false;
    }
    if (!portainerCollectionExists) {
      throw new QaStackEnvironmentError(
        'QA_STACK_UNHEALTHY',
        'Portainer instances collection is not available in this NocoBase instance',
      );
    }

    const instanceRepo = this.app.db.getRepository(PORTAINER_INSTANCES_COLLECTION);
    const instanceRecord = (await instanceRepo.findOne({
      filter: instanceId ? { id: instanceId, enabled: true } : { isDefault: true, enabled: true },
    })) as Model | null;
    if (!instanceRecord) {
      throw new QaStackEnvironmentError('QA_STACK_UNHEALTHY', 'Active Portainer instance not found for QA stack');
    }

    const baseUrl = assertSafeTargetUrl(String(instanceRecord.get('baseUrl') || ''))
      .toString()
      .replace(/\/+$/, '');
    const apiKey = await this.decryptSecretIfNeeded(instanceRecord.get('apiKey'));
    return {
      instanceId: Number(instanceRecord.get('id')),
      baseUrl,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { 'X-API-Key': apiKey } : {}),
      },
    };
  }

  async configureAndVerifyQaStack(params: {
    run: TestRunRecord;
    tenant: TestTenantRecord;
    instanceId?: number | null;
    endpointId: number;
    stackId: number;
    appServices?: string[] | null;
    targetSchema: string;
    resolvedImageTag?: string | null;
    imageTagEnvName?: string | null;
    expectedServiceImages?: ExpectedServiceImageArtifact[] | null;
    qaLockWaitMs?: number;
    readinessTimeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<QaStackVerificationResult> {
    const conn = await this.resolvePortainerConnection(params.instanceId ?? params.tenant.qaInstanceId);
    const endpointId = Number(params.endpointId);
    const stackId = Number(params.stackId);
    const logs: string[] = [];

    // 1. Inspect QA Docker Engine ID when local image mode or build artifacts exist
    let qaDaemonId: string | null = null;
    const infoResp = await this.fetchImpl(`${conn.baseUrl}/api/endpoints/${endpointId}/docker/info`, {
      method: 'GET',
      headers: conn.headers,
      signal: params.signal,
    });
    if (infoResp.ok) {
      const infoJson = JSON.parse(await infoResp.text()) as { ID?: string; Architecture?: string; OSType?: string };
      qaDaemonId = typeof infoJson.ID === 'string' ? infoJson.ID : null;
    }

    const expectedList = Array.isArray(params.expectedServiceImages) ? params.expectedServiceImages : [];
    const usesLocalEngineImage = expectedList.some((art) => !art.repoDigest && Boolean(art.dockerDaemonId));
    for (const expected of expectedList) {
      if (!expected.repoDigest && expected.dockerDaemonId) {
        if (!qaDaemonId || qaDaemonId !== expected.dockerDaemonId) {
          throw new QaStackEnvironmentError(
            'QA_IMAGE_MISMATCH',
            `Local image "${expected.imageRef}" requires same Docker Engine, but build daemon "${
              expected.dockerDaemonId
            }" != QA daemon "${String(qaDaemonId || 'unknown')}"`,
          );
        }
      }
    }

    // 2. Fetch QA Stack definition & compose file
    const stackResp = await this.fetchImpl(`${conn.baseUrl}/api/stacks/${stackId}`, {
      method: 'GET',
      headers: conn.headers,
      signal: params.signal,
    });
    if (!stackResp.ok) {
      throw new QaStackEnvironmentError(
        'QA_STACK_UNHEALTHY',
        `Failed to inspect QA Portainer stack #${stackId} (HTTP ${stackResp.status})`,
      );
    }
    const stackDetail = JSON.parse(await stackResp.text()) as {
      Name?: string;
      Env?: Array<{ name?: string; value?: string }>;
    };
    const stackName = String(stackDetail.Name || `stack-${stackId}`);

    const fileResp = await this.fetchImpl(`${conn.baseUrl}/api/stacks/${stackId}/file`, {
      method: 'GET',
      headers: conn.headers,
      signal: params.signal,
    });
    const filePayload = fileResp.ok
      ? (JSON.parse(await fileResp.text()) as { StackFileContent?: string })
      : { StackFileContent: '' };
    let composeContent = String(filePayload.StackFileContent || '');

    if (usesLocalEngineImage && composeContent && !composeContent.includes('pull_policy:')) {
      // Enforce pull_policy: never when testing same-engine local build artifacts
      composeContent = composeContent.replace(/^(\s*image:\s*.+)$/gm, '$1\n    pull_policy: never');
    }

    const envMap = new Map<string, string>();
    for (const pair of stackDetail.Env ?? []) {
      if (pair?.name) envMap.set(pair.name, String(pair.value ?? ''));
    }
    envMap.set('DB_SCHEMA', params.targetSchema);
    envMap.set('PG_SCHEMA', params.targetSchema);
    envMap.set('TEST_RUN_ID', String(params.run.id));
    if (params.run.gitCommitSha) {
      envMap.set('GIT_COMMIT_SHA', params.run.gitCommitSha);
    }
    if (params.run.gitBranch) {
      envMap.set('GIT_BRANCH', params.run.gitBranch);
    }
    if (params.resolvedImageTag) {
      const tagEnvKey = (params.imageTagEnvName || 'IMAGE_TAG').trim() || 'IMAGE_TAG';
      envMap.set(tagEnvKey, params.resolvedImageTag);
      envMap.set('VERIFIED_IMAGE_TAG', params.resolvedImageTag);
    }
    const digestArtifact = expectedList.find((a) => Boolean(a.repoDigest));
    if (digestArtifact?.repoDigest) {
      envMap.set('VERIFIED_IMAGE_DIGEST', digestArtifact.repoDigest);
    }

    const putResp = await this.fetchImpl(`${conn.baseUrl}/api/stacks/${stackId}?endpointId=${endpointId}`, {
      method: 'PUT',
      headers: conn.headers,
      body: JSON.stringify({
        StackFileContent: composeContent,
        Env: [...envMap.entries()].map(([name, value]) => ({ name, value })),
        Prune: false,
        PullImage: !usesLocalEngineImage,
      }),
      signal: params.signal,
    });
    if (!putResp.ok) {
      throw new QaStackEnvironmentError(
        'QA_STACK_UNHEALTHY',
        `Failed to update QA stack "${stackName}" (#${stackId}) to schema "${params.targetSchema}" (HTTP ${putResp.status})`,
      );
    }
    logs.push(
      `Configured QA stack "${stackName}" (#${stackId}) with schema "${params.targetSchema}" (PullImage=${String(
        !usesLocalEngineImage,
      )})`,
    );

    // 3. Poll readiness & verify running app container image identity (digest or config ID)
    const readinessTimeoutMs = Math.max(3_000, Number(params.readinessTimeoutMs || 90_000));
    const deadline = Date.now() + readinessTimeoutMs;
    const requiredServices = Array.isArray(params.appServices)
      ? params.appServices.map((s) => s.trim()).filter(Boolean)
      : [];

    const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${stackName}`] }));

    while (Date.now() <= deadline) {
      const listResp = await this.fetchImpl(
        `${conn.baseUrl}/api/endpoints/${endpointId}/docker/containers/json?all=1&filters=${filters}`,
        { method: 'GET', headers: conn.headers, signal: params.signal },
      );

      if (listResp.ok) {
        const rawContainers = JSON.parse(await listResp.text()) as Array<{
          Id?: string;
          Image?: string;
          ImageID?: string;
          State?: string;
          Status?: string;
          Labels?: Record<string, string>;
        }>;

        const targetContainers =
          requiredServices.length > 0
            ? rawContainers.filter((c) =>
                requiredServices.includes(String(c.Labels?.['com.docker.compose.service'] || '')),
              )
            : rawContainers;

        if (
          targetContainers.length > 0 &&
          (requiredServices.length === 0 ||
            requiredServices.every((svc) =>
              targetContainers.some((c) => c.Labels?.['com.docker.compose.service'] === svc),
            ))
        ) {
          const anyUnhealthy = targetContainers.some((c) => {
            const st = String(c.Status || '').toLowerCase();
            return c.State !== 'running' || st.includes('unhealthy');
          });
          const anyStarting = targetContainers.some((c) =>
            String(c.Status || '')
              .toLowerCase()
              .includes('health: starting'),
          );

          if (!anyUnhealthy && !anyStarting) {
            const verifiedContainers: QaStackVerificationResult['verifiedContainers'] = [];

            for (const cnt of targetContainers) {
              const serviceName = String(cnt.Labels?.['com.docker.compose.service'] || 'app');
              const imageConfigId = String(cnt.ImageID || '');
              const imageRef = String(cnt.Image || '');

              const expectedForSvc =
                expectedList.find((e) => e.serviceName === serviceName) ??
                (expectedList.length === 1 ? expectedList[0] : undefined);

              if (expectedForSvc) {
                if (expectedForSvc.imageConfigId && imageConfigId && expectedForSvc.imageConfigId !== imageConfigId) {
                  throw new QaStackEnvironmentError(
                    'QA_IMAGE_MISMATCH',
                    `QA service "${serviceName}" is running imageConfigId "${imageConfigId}", expected "${expectedForSvc.imageConfigId}"`,
                  );
                }

                if (expectedForSvc.repoDigest) {
                  const imgInspect = await this.fetchImpl(
                    `${conn.baseUrl}/api/endpoints/${endpointId}/docker/images/${encodeURIComponent(
                      imageConfigId || imageRef,
                    )}/json`,
                    { method: 'GET', headers: conn.headers, signal: params.signal },
                  );
                  if (!imgInspect.ok) {
                    throw new QaStackEnvironmentError(
                      'QA_IMAGE_MISMATCH',
                      `Could not inspect image "${imageConfigId || imageRef}" on QA endpoint #${endpointId}`,
                    );
                  }
                  const imgMeta = JSON.parse(await imgInspect.text()) as {
                    RepoDigests?: string[];
                    Architecture?: string;
                    Os?: string;
                  };
                  const digests = Array.isArray(imgMeta.RepoDigests) ? imgMeta.RepoDigests : [];
                  const expectedRepoDigest = expectedForSvc.repoDigest || '';
                  const digestMatched =
                    imageRef.includes(expectedRepoDigest) ||
                    digests.some((d) => d === expectedRepoDigest || d.endsWith(expectedRepoDigest));
                  if (!digestMatched) {
                    throw new QaStackEnvironmentError(
                      'QA_IMAGE_MISMATCH',
                      `QA service "${serviceName}" digest mismatch: expected "${
                        expectedForSvc.repoDigest
                      }", actual RepoDigests=[${digests.join(', ')}]`,
                    );
                  }
                  if (
                    expectedForSvc.architecture &&
                    imgMeta.Architecture &&
                    expectedForSvc.architecture !== imgMeta.Architecture
                  ) {
                    throw new QaStackEnvironmentError(
                      'QA_IMAGE_MISMATCH',
                      `QA service "${serviceName}" platform architecture mismatch: expected "${expectedForSvc.architecture}", got "${imgMeta.Architecture}"`,
                    );
                  }
                }
              }

              verifiedContainers.push({
                containerId: String(cnt.Id || ''),
                serviceName,
                image: imageRef,
                imageConfigId,
                healthy: true,
              });
            }

            logs.push(
              `Verified ${verifiedContainers.length} healthy QA app container(s) on stack "${stackName}" matching build artifacts`,
            );
            return {
              stackId,
              stackName,
              endpointId,
              dockerDaemonId: qaDaemonId,
              qaLockWaitMs: Number(params.qaLockWaitMs || 0),
              verifiedContainers,
              logs,
            };
          }
        }
      }

      if (Date.now() + 500 > deadline) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 400);
        t.unref?.();
      });
    }

    throw new QaStackEnvironmentError(
      'QA_STACK_UNHEALTHY',
      `QA stack "${stackName}" (#${stackId}) did not reach healthy running state within ${readinessTimeoutMs}ms`,
    );
  }

  async dispatchOutboundWebhook(params: {
    webhookUrl: string;
    manifest: TestRunManifest;
    decryptedCallbackToken?: string;
    eventType?: 'test_manager.run_dispatched' | 'test_manager.run_retry_requested';
    signal?: AbortSignal;
  }): Promise<OutboundWebhookDispatchResult> {
    const safeUrl = assertSafeTargetUrl(params.webhookUrl).toString();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(params.decryptedCallbackToken ? { 'x-test-callback-token': params.decryptedCallbackToken } : {}),
    };

    const timeoutSignal = AbortSignal.timeout(DEFAULT_WEBHOOK_DISPATCH_TIMEOUT_MS);
    const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;

    const resp = await this.fetchImpl(safeUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        event: params.eventType || 'test_manager.run_dispatched',
        manifest: params.manifest,
      }),
      signal,
    });

    if (!resp.ok) {
      throw new Error(`Outbound runner webhook "${safeUrl}" returned HTTP ${resp.status}`);
    }

    return {
      dispatched: true,
      status: resp.status,
      logs: [
        `Dispatched run #${params.manifest.runId} manifest (${params.manifest.cases.length} case(s)) to webhook ${safeUrl} -> HTTP ${resp.status}`,
      ],
    };
  }

  async dispatchPlaywrightOnPortainer(params: {
    tenant: TestTenantRecord;
    run: TestRunRecord;
    playwrightGreps: string[];
    callbackUrl: string;
    manifestUrl?: string;
    decryptedCallbackToken?: string;
    signal?: AbortSignal;
  }): Promise<PortainerPlaywrightDispatchResult> {
    const { tenant, run } = params;
    if (!tenant.playwrightEndpointId || !tenant.playwrightStackId) {
      return {
        dispatched: false,
        waitingForCallback: tenant.playwrightWaitMode !== 'container_exit_zero',
        logs: ['Portainer test runner stack not configured; awaiting external runner webhook ingest'],
      };
    }

    let portainerCollectionExists = false;
    try {
      portainerCollectionExists = Boolean(this.app.db.getCollection(PORTAINER_INSTANCES_COLLECTION));
    } catch {
      portainerCollectionExists = false;
    }
    if (!portainerCollectionExists) {
      return {
        dispatched: false,
        waitingForCallback: true,
        logs: ['plugin-workflow-portainer instances collection not installed; waiting for external callback'],
      };
    }

    const conn = await this.resolvePortainerConnection(tenant.playwrightPortainerInstanceId);
    const endpointId = Number(tenant.playwrightEndpointId);
    const stackId = Number(tenant.playwrightStackId);

    const stackResp = await this.fetchImpl(`${conn.baseUrl}/api/stacks/${stackId}`, {
      method: 'GET',
      headers: conn.headers,
      signal: params.signal,
    });
    if (!stackResp.ok) {
      throw new Error(`Failed to fetch Portainer test stack #${stackId} (HTTP ${stackResp.status})`);
    }
    const stackDetail = JSON.parse(await stackResp.text()) as {
      Name?: string;
      Env?: Array<{ name?: string; value?: string }>;
    };

    const fileResp = await this.fetchImpl(`${conn.baseUrl}/api/stacks/${stackId}/file`, {
      method: 'GET',
      headers: conn.headers,
      signal: params.signal,
    });
    const filePayload = fileResp.ok
      ? (JSON.parse(await fileResp.text()) as { StackFileContent?: string })
      : { StackFileContent: '' };

    const envMap = new Map<string, string>();
    for (const pair of stackDetail.Env ?? []) {
      if (pair?.name) envMap.set(pair.name, String(pair.value ?? ''));
    }
    envMap.set('TARGET_BASE_URL', String(tenant.targetBaseUrl ?? ''));
    envMap.set('TEST_TENANT_KEY', tenant.key);
    envMap.set('PG_SCHEMA', String(run.ephemeralSchemaName || tenant.postgresSchema || ''));
    envMap.set('TEST_RUN_ID', String(run.id));
    envMap.set('GIT_COMMIT_SHA', String(run.gitCommitSha ?? ''));
    envMap.set('GIT_BRANCH', String(run.gitBranch ?? ''));
    envMap.set('NOCOBASE_REPORT_URL', params.callbackUrl);
    if (params.manifestUrl) {
      envMap.set('NOCOBASE_MANIFEST_URL', params.manifestUrl);
    }
    if (params.decryptedCallbackToken) {
      envMap.set('NOCOBASE_REPORT_TOKEN', params.decryptedCallbackToken);
    }
    if (params.playwrightGreps.length > 0) {
      envMap.set('PLAYWRIGHT_GREP', params.playwrightGreps.join('|'));
    }

    const mergedEnv = [...envMap.entries()].map(([name, value]) => ({ name, value }));
    const redeployResp = await this.fetchImpl(`${conn.baseUrl}/api/stacks/${stackId}?endpointId=${endpointId}`, {
      method: 'PUT',
      headers: conn.headers,
      body: JSON.stringify({
        StackFileContent: filePayload.StackFileContent ?? '',
        Env: mergedEnv,
        Prune: false,
        PullImage: false,
      }),
      signal: params.signal,
    });

    if (!redeployResp.ok) {
      throw new Error(`Failed to redeploy Portainer test stack #${stackId} (HTTP ${redeployResp.status})`);
    }

    const stackName = String(stackDetail.Name || '');
    const logs = [`Dispatched Portainer test stack "${stackName || stackId}" (#${stackId}) for run #${run.id}`];

    if (tenant.playwrightWaitMode === 'container_exit_zero') {
      return {
        dispatched: true,
        waitingForCallback: true,
        waitingForContainerExit: true,
        stackName,
        logs,
      };
    }

    return {
      dispatched: true,
      waitingForCallback: true,
      waitingForContainerExit: false,
      stackName,
      logs,
    };
  }

  async checkPortainerPlaywrightExit(params: {
    tenant: TestTenantRecord;
    stackName: string;
    signal?: AbortSignal;
  }): Promise<PortainerContainerExitCheckResult> {
    const { tenant, stackName } = params;
    if (!tenant.playwrightEndpointId || !stackName) {
      return { settled: false, allZero: false };
    }
    let portainerCollectionExists = false;
    try {
      portainerCollectionExists = Boolean(this.app.db.getCollection(PORTAINER_INSTANCES_COLLECTION));
    } catch {
      portainerCollectionExists = false;
    }
    if (!portainerCollectionExists) {
      return { settled: false, allZero: false };
    }

    let conn: Awaited<ReturnType<E2ERunnerService['resolvePortainerConnection']>>;
    try {
      conn = await this.resolvePortainerConnection(tenant.playwrightPortainerInstanceId);
    } catch (error) {
      return {
        settled: true,
        allZero: false,
        errorMessage:
          error instanceof Error ? error.message : `Active Portainer instance not found for "${tenant.key}"`,
      };
    }

    const endpointId = Number(tenant.playwrightEndpointId);
    const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${stackName}`] }));
    const listResp = await this.fetchImpl(
      `${conn.baseUrl}/api/endpoints/${endpointId}/docker/containers/json?all=1&filters=${filters}`,
      { method: 'GET', headers: conn.headers, signal: params.signal },
    );
    if (!listResp.ok) {
      return { settled: false, allZero: false };
    }

    const containers = JSON.parse(await listResp.text()) as Array<{
      Id?: string;
      State?: string;
      Status?: string;
    }>;
    if (containers.length > 0 && containers.every((c) => c.State === 'exited')) {
      const allZero = containers.every((c) => /\(0\)/.test(String(c.Status ?? '')));
      return {
        settled: true,
        allZero,
        ...(allZero ? {} : { errorMessage: 'Test runner container exited with non-zero status' }),
      };
    }
    return { settled: false, allZero: false };
  }

  isPlainObject(value: unknown): value is Record<string, unknown> {
    return isPlainRecord(value);
  }
}
