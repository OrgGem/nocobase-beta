/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { PluginN8nServer } from '../plugin';
import { N8nApiClient, type N8nMetricsSnapshotData } from './N8nApiClient';
import { runWithDistributedLock } from './ha-lock';

interface N8nExecutionItem {
  id: string | number;
  workflowId?: string | number;
  workflowData?: { name?: string };
  status?: string;
  mode?: string;
  finished?: boolean;
  startedAt?: string;
  stoppedAt?: string;
}

interface NormalizedExecution {
  instanceId: number;
  executionId: string;
  workflowId: string;
  workflowName: string;
  status: string;
  mode: string;
  finished: boolean;
  startedAt: string | null;
  stoppedAt: string | null;
  durationMs: number;
}

interface PreviewHealthResult {
  status: 'healthy' | 'unhealthy' | 'unconfigured';
  latencyMs: number;
}

const SCHEDULER_TICK_MS = 15_000;
const WORKFLOW_SYNC_EVERY_N_INTERVALS = 5;
const WORKFLOW_SYNC_MIN_GAP_MS = 5 * 60_000;
const MAX_EXEC_PAGES_PER_SYNC = 5;
const EXEC_PAGE_SIZE = 100;
const HOURLY_RETENTION_DAYS = 90;
const DEFAULT_INTERVAL_SECONDS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_RECONCILE_PER_SYNC = 50;
const CUMULATIVE_METRICS = new Set([
  'cpu',
  'queueCompleted',
  'queueFailed',
  'workflowExecCount',
  'workflowExecFailedCount',
  'workflowExecDurationSum',
  'httpRequestsTotal',
  'httpErrorsTotal',
  'aiToolCallsTotal',
  'aiTokensTotal',
  'aiCostUsdTotal',
]);

function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('n8n API error 404');
}

function normalizeStatus(status: string): string {
  if (status === 'success' || status === 'running' || status === 'waiting') return status;
  return 'error';
}

function hourBucketOf(date: Date): Date {
  const d = new Date(date);
  d.setMinutes(0, 0, 0);
  return d;
}

function counterRate(current: number, previous: number | null, dtSec: number): number {
  if (previous == null || dtSec <= 0) return 0;
  const delta = current - previous;
  return delta > 0 ? delta / dtSec : 0;
}

function evaluateOperator(value: number, operator: string, threshold: number): boolean {
  switch (operator) {
    case '>':
      return value > threshold;
    case '<':
      return value < threshold;
    case '>=':
      return value >= threshold;
    case '<=':
      return value <= threshold;
    case '==':
      return value === threshold;
    default:
      return false;
  }
}

export interface PreviewProbeOptions {
  previewUrl?: string | null;
  previewInternalUrl?: string | null;
  internalUrl?: string | null;
}

function normalizePreviewBaseUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const clean = raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/workflows\/demo(?:\/diff)?$/, '');
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return clean;
  } catch {
    return null;
  }
}

export function resolvePreviewProbeCandidates(opts: PreviewProbeOptions): string[] {
  const candidates: string[] = [];
  const pushUnique = (url: string | null) => {
    if (url && !candidates.includes(url)) candidates.push(url);
  };

  const explicitInternal = normalizePreviewBaseUrl(opts.previewInternalUrl);
  const publicPreview = normalizePreviewBaseUrl(opts.previewUrl);
  const engineInternal = normalizePreviewBaseUrl(opts.internalUrl);

  pushUnique(explicitInternal);
  pushUnique(publicPreview);

  if (!explicitInternal && publicPreview && engineInternal) {
    try {
      const pub = new URL(publicPreview);
      const eng = new URL(engineInternal);
      const pubIsLoopback = pub.hostname === 'localhost' || pub.hostname === '127.0.0.1';
      const engIsLoopback = eng.hostname === 'localhost' || eng.hostname === '127.0.0.1';
      if (pubIsLoopback && !engIsLoopback) {
        pushUnique(`${eng.protocol}//${eng.hostname}-preview${eng.port ? `:${eng.port}` : ''}`);
      }
    } catch {
      // Ignore malformed URL during fallback derivation.
    }
  }

  return candidates;
}

export async function checkPreviewServerHealth(
  previewUrl: string | null | undefined,
  opts?: Omit<PreviewProbeOptions, 'previewUrl'>,
): Promise<PreviewHealthResult> {
  const candidates = resolvePreviewProbeCandidates({
    previewUrl,
    previewInternalUrl: opts?.previewInternalUrl,
    internalUrl: opts?.internalUrl,
  });
  if (candidates.length === 0) {
    return { status: 'unconfigured', latencyMs: 0 };
  }

  let lastLatencyMs = 0;
  for (const candidate of candidates) {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${candidate}/healthz`, { signal: controller.signal });
      lastLatencyMs = Date.now() - start;
      if (res.ok) {
        return { status: 'healthy', latencyMs: lastLatencyMs };
      }
    } catch {
      lastLatencyMs = Date.now() - start;
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: 'unhealthy', latencyMs: lastLatencyMs };
}

/**
 * Background collector: the only component that talks to the n8n API on a
 * schedule. All monitoring UI reads from the local collections it maintains:
 * n8nMetricsSnapshots, n8nExecutionHistory, n8nExecutionHourly, n8nWorkflowStats, n8nAlertEvents.
 */
export class N8nCollector {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private pendingOffsets = new Map<number, number>();

  constructor(private plugin: PluginN8nServer) {}

  start() {
    if (this.timer) return;
    this.timer = runWithDistributedLock(
      this.plugin.app,
      'n8n:collector',
      async () => {
        await this.runSchedulerTick();
      },
      SCHEDULER_TICK_MS,
    );
    this.plugin.db.on('n8nInstances.afterDestroy', this.onInstanceDestroyed);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.plugin.db.off('n8nInstances.afterDestroy', this.onInstanceDestroyed);
  }

  private get logger() {
    return this.plugin.app.logger;
  }

  private get db() {
    return this.plugin.db;
  }

  private onInstanceDestroyed = async (model: { get: (key: string) => unknown }) => {
    const id = Number(model.get('id'));
    if (!id) return;
    try {
      await this.db.getRepository('n8nMetricsSnapshots').destroy({ filter: { instanceId: id } });
      await this.db.getRepository('n8nExecutionHistory').destroy({ filter: { instanceId: id } });
      await this.db.getRepository('n8nExecutionHourly').destroy({ filter: { instanceId: id } });
      await this.db.getRepository('n8nWorkflowStats').destroy({ filter: { instanceId: id } });
      await this.db.getRepository('n8nAlertEvents').destroy({ filter: { instanceId: id } });
    } catch (err) {
      this.logger.warn(`[plugin-n8n] failed to clean up data for deleted instance ${id}: ${err}`);
    }
  };

  private async runSchedulerTick() {
    if (this.running) return;
    this.running = true;
    try {
      const repo = this.db.getRepository('n8nInstances');
      const instances = await repo.find({ filter: { enabled: true, collectEnabled: true } });
      const now = Date.now();

      for (const instance of instances) {
        const id = Number(instance.get('id'));
        const intervalSec = Number(instance.get('collectIntervalSeconds')) || DEFAULT_INTERVAL_SECONDS;
        const last = instance.get('lastCollectedAt') as string | Date | null;
        if (last && now - new Date(last).getTime() < intervalSec * 1000) continue;
        await this.requestCollect(id, intervalSec);
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Collect one instance, guarded by a distributed lock so that only one
   * container in an HA setup fetches from n8n at a time.
   */
  async requestCollect(instanceId: number, intervalSec = DEFAULT_INTERVAL_SECONDS): Promise<boolean> {
    const lockKey = `plugin-n8n:collect-lock:${instanceId}`;
    const locked = await this.plugin.app.cache.get(lockKey);
    if (locked) return false;
    await this.plugin.app.cache.set(lockKey, '1', Math.max(15_000, intervalSec * 500));

    try {
      await this.collectInstance(instanceId);
      return true;
    } catch (err) {
      this.logger.warn(`[plugin-n8n] collect failed for instance ${instanceId}: ${err}`);
      return false;
    }
  }

  private async collectInstance(instanceId: number) {
    const instanceRepo = this.db.getRepository('n8nInstances');
    const instance = await instanceRepo.findOne({ filter: { id: instanceId } });
    if (!instance) return;

    const baseUrl = (instance.get('internalUrl') || instance.get('baseUrl')) as string;
    const internalUrl = instance.get('internalUrl') as string | null | undefined;
    const apiKey = instance.get('apiKey') as string;
    const previewUrl = instance.get('previewUrl') as string | null | undefined;
    const previewInternalUrl = instance.get('previewInternalUrl') as string | null | undefined;
    if (!baseUrl || !apiKey) return;

    const client = new N8nApiClient(baseUrl, apiKey);
    const now = new Date();

    const [health, previewHealth] = await Promise.all([
      client.healthCheck(),
      checkPreviewServerHealth(previewUrl, { previewInternalUrl, internalUrl }),
    ]);

    let snapshot: Record<string, unknown> | null = null;
    let metricsMeta: Pick<N8nMetricsSnapshotData, 'n8nVersion' | 'nodeVersion' | 'instanceRole'> = {
      n8nVersion: null,
      nodeVersion: null,
      instanceRole: null,
    };

    if (instance.get('metricsEnabled')) {
      try {
        const collected = await this.collectMetrics(instanceId, client, health, previewHealth);
        snapshot = collected.values;
        metricsMeta = collected.meta;
      } catch (err) {
        // A missing or broken /metrics endpoint must not stop health, execution and workflow collection.
        this.logger.warn(`[plugin-n8n] metrics collection failed for instance ${instanceId}: ${err}`);
      }
    }
    if (!snapshot) {
      const fallbackValues: Record<string, unknown> = {
        instanceId,
        timestamp: now,
        healthStatus: health.status,
        healthLatency: health.latencyMs,
        previewStatus: previewHealth.status,
        previewLatency: previewHealth.latencyMs,
      };
      await this.db.getRepository('n8nMetricsSnapshots').create({ values: fallbackValues });
      snapshot = fallbackValues;
    }

    if (health.status === 'healthy') {
      await this.syncExecutions(instanceId, client);
      await this.maybeSyncWorkflows(instanceId, client, instance);
    }
    await this.checkWorkers(instanceId, instance);
    await this.prune(instanceId, Number(instance.get('retentionDays')) || 7);

    const instanceUpdate: Record<string, unknown> = {
      lastCollectedAt: now,
      lastHealthStatus: health.status,
      lastHealthLatency: health.latencyMs,
      lastPreviewStatus: previewHealth.status,
      lastPreviewLatency: previewHealth.latencyMs,
    };
    if (metricsMeta.n8nVersion) instanceUpdate.n8nVersion = metricsMeta.n8nVersion;
    if (metricsMeta.nodeVersion) instanceUpdate.nodeVersion = metricsMeta.nodeVersion;
    if (metricsMeta.instanceRole) instanceUpdate.instanceRole = metricsMeta.instanceRole;

    await instanceRepo.update({
      filter: { id: instanceId },
      values: instanceUpdate,
    });

    await this.evaluateAlerts(instanceId, snapshot);
  }

  private async collectMetrics(
    instanceId: number,
    client: N8nApiClient,
    health: { status: string; latencyMs: number },
    previewHealth: PreviewHealthResult,
  ): Promise<{
    values: Record<string, unknown>;
    meta: Pick<N8nMetricsSnapshotData, 'n8nVersion' | 'nodeVersion' | 'instanceRole'>;
  }> {
    const metrics = await client.getMetricsSnapshot();
    const snapRepo = this.db.getRepository('n8nMetricsSnapshots');
    const prev = await snapRepo.findOne({ filter: { instanceId }, sort: ['-timestamp'] });

    let cpuRate = 0;
    let queueThroughput = 0;
    let queueFailRate = 0;
    let workflowExecRate = 0;
    let workflowFailRate = 0;
    let httpRequestRate = 0;
    let httpErrorRate = 0;

    if (prev) {
      const dtSec = (metrics.timestamp - new Date(prev.get('timestamp') as Date).getTime()) / 1000;
      cpuRate = counterRate(metrics.cpu, prev.get('cpu') as number | null, dtSec);
      queueThroughput = counterRate(metrics.queueCompleted, prev.get('queueCompleted') as number | null, dtSec);
      queueFailRate = counterRate(metrics.queueFailed, prev.get('queueFailed') as number | null, dtSec);
      workflowExecRate = counterRate(metrics.workflowExecCount, prev.get('workflowExecCount') as number | null, dtSec);
      workflowFailRate = counterRate(
        metrics.workflowExecFailedCount,
        prev.get('workflowExecFailedCount') as number | null,
        dtSec,
      );
      httpRequestRate = counterRate(metrics.httpRequestsTotal, prev.get('httpRequestsTotal') as number | null, dtSec);
      httpErrorRate = counterRate(metrics.httpErrorsTotal, prev.get('httpErrorsTotal') as number | null, dtSec);
    }

    const { n8nVersion, nodeVersion, instanceRole, ...numericMetrics } = metrics;
    const values: Record<string, unknown> = {
      ...numericMetrics,
      instanceId,
      cpuRate,
      queueThroughput,
      queueFailRate,
      workflowExecRate,
      workflowFailRate,
      httpRequestRate,
      httpErrorRate,
      healthStatus: health.status,
      healthLatency: health.latencyMs,
      previewStatus: previewHealth.status,
      previewLatency: previewHealth.latencyMs,
    };
    await snapRepo.create({ values });
    return {
      values,
      meta: { n8nVersion, nodeVersion, instanceRole },
    };
  }

  private normalizeExecution(instanceId: number, e: N8nExecutionItem): NormalizedExecution {
    const startedAt = e.startedAt || null;
    const stoppedAt = e.stoppedAt || null;
    const durationMs =
      startedAt && stoppedAt ? Math.max(0, new Date(stoppedAt).getTime() - new Date(startedAt).getTime()) : 0;
    return {
      instanceId,
      executionId: String(e.id),
      workflowId: String(e.workflowId ?? ''),
      workflowName: e.workflowData?.name || '',
      status: normalizeStatus(String(e.status || 'error')),
      mode: e.mode || '',
      finished: Boolean(e.finished),
      startedAt,
      stoppedAt,
      durationMs,
    };
  }

  private rowToExecution(row: { get: (key: string) => unknown }): NormalizedExecution {
    return {
      instanceId: Number(row.get('instanceId')),
      executionId: String(row.get('executionId')),
      workflowId: String(row.get('workflowId')),
      workflowName: (row.get('workflowName') as string) || '',
      status: (row.get('status') as string) || 'error',
      mode: (row.get('mode') as string) || '',
      finished: Boolean(row.get('finished')),
      startedAt: (row.get('startedAt') as string) || null,
      stoppedAt: (row.get('stoppedAt') as string) || null,
      durationMs: Number(row.get('durationMs')) || 0,
    };
  }

  private async syncExecutions(instanceId: number, client: N8nApiClient) {
    const execRepo = this.db.getRepository('n8nExecutionHistory');
    let cursor: string | undefined;
    let maxStartedAt: Date | null = null;

    for (let page = 0; page < MAX_EXEC_PAGES_PER_SYNC; page++) {
      const res = await client.listExecutions({ limit: EXEC_PAGE_SIZE, cursor, includeData: false });
      const items = (res?.data || []) as unknown as N8nExecutionItem[];
      if (items.length === 0) break;

      const ids = items.map((e) => String(e.id));
      const existingRows = await execRepo.find({ filter: { instanceId, executionId: { $in: ids } } });
      const existingMap = new Map<string, (typeof existingRows)[number]>();
      for (const row of existingRows) {
        existingMap.set(String(row.get('executionId')), row);
      }

      let reachedSynced = false;
      for (const item of items) {
        const normalized = this.normalizeExecution(instanceId, item);
        if (!normalized.startedAt) continue;

        const started = new Date(normalized.startedAt);
        if (!maxStartedAt || started > maxStartedAt) maxStartedAt = started;

        const existing = existingMap.get(normalized.executionId);
        if (existing) {
          const unchanged =
            existing.get('status') === normalized.status &&
            Boolean(existing.get('finished')) === normalized.finished &&
            Math.abs(Number(existing.get('durationMs')) - normalized.durationMs) < 1;
          if (unchanged) {
            reachedSynced = true;
            break;
          }
          await this.replaceExecution(instanceId, existing, normalized);
        } else {
          await execRepo.create({ values: normalized });
          await this.applyRollupDelta(instanceId, normalized, 1);
          await this.applyWorkflowStatsDelta(instanceId, normalized, 1, true);
        }
      }

      if (reachedSynced) break;
      cursor = res.nextCursor;
      if (!cursor) break;
    }

    if (maxStartedAt) {
      await this.db.getRepository('n8nInstances').update({
        filter: { id: instanceId },
        values: { lastExecSyncAt: maxStartedAt },
      });
    }

    await this.reconcilePendingExecutions(instanceId, client);
  }

  private async reconcilePendingExecutions(instanceId: number, client: N8nApiClient) {
    const execRepo = this.db.getRepository('n8nExecutionHistory');
    const filter = { instanceId, status: { $in: ['running', 'waiting'] } };
    const pendingCount = await execRepo.count({ filter });
    if (pendingCount === 0) return;

    let offset = this.pendingOffsets.get(instanceId) ?? 0;
    if (offset >= pendingCount) offset = 0;
    this.pendingOffsets.set(instanceId, offset + MAX_PENDING_RECONCILE_PER_SYNC);
    const pendingRows = await execRepo.find({
      filter,
      sort: ['startedAt', 'id'],
      offset,
      limit: MAX_PENDING_RECONCILE_PER_SYNC,
    });

    for (const row of pendingRows) {
      const executionId = String(row.get('executionId'));
      let item: N8nExecutionItem;
      try {
        item = (await client.getExecution(executionId, false)) as unknown as N8nExecutionItem;
      } catch (err) {
        if (isNotFoundError(err)) {
          const oldExec = this.rowToExecution(row);
          await this.applyRollupDelta(instanceId, oldExec, -1);
          await this.applyWorkflowStatsDelta(instanceId, oldExec, -1, true);
          await execRepo.destroy({ filter: { id: row.get('id') } });
        } else {
          this.logger.warn(`[plugin-n8n] failed to reconcile execution ${executionId}: ${err}`);
        }
        continue;
      }

      const normalized = this.normalizeExecution(instanceId, item);
      if (!normalized.startedAt) continue;
      if (!normalized.workflowName) normalized.workflowName = (row.get('workflowName') as string) || '';
      const unchanged =
        row.get('status') === normalized.status &&
        Boolean(row.get('finished')) === normalized.finished &&
        Math.abs(Number(row.get('durationMs')) - normalized.durationMs) < 1;
      if (!unchanged) {
        await this.replaceExecution(instanceId, row, normalized);
      }
    }
  }

  private async replaceExecution(
    instanceId: number,
    existing: { get: (key: string) => unknown },
    normalized: NormalizedExecution,
  ) {
    const oldExec = this.rowToExecution(existing);
    await this.applyRollupDelta(instanceId, oldExec, -1);
    await this.applyWorkflowStatsDelta(instanceId, oldExec, -1, false);
    await this.applyRollupDelta(instanceId, normalized, 1);
    await this.applyWorkflowStatsDelta(instanceId, normalized, 1, false);
    await this.db.getRepository('n8nExecutionHistory').update({
      filter: { id: existing.get('id') },
      values: {
        status: normalized.status,
        finished: normalized.finished,
        stoppedAt: normalized.stoppedAt,
        durationMs: normalized.durationMs,
        workflowName: normalized.workflowName,
      },
    });
  }

  private async applyRollupDelta(instanceId: number, exec: NormalizedExecution, sign: 1 | -1) {
    if (!exec.startedAt) return;
    const bucket = hourBucketOf(new Date(exec.startedAt));
    const repo = this.db.getRepository('n8nExecutionHourly');

    let row = await repo.findOne({ filter: { instanceId, workflowId: exec.workflowId, hourBucket: bucket } });
    if (!row) {
      row = await repo.create({
        values: { instanceId, workflowId: exec.workflowId, workflowName: exec.workflowName, hourBucket: bucket },
      });
    }

    const statusField = exec.status;
    const values: Record<string, unknown> = {
      [statusField]: Math.max(0, Number(row.get(statusField)) + sign),
      finishedCount: Math.max(0, Number(row.get('finishedCount')) + (exec.finished ? sign : 0)),
      totalDurationMs: Math.max(0, Number(row.get('totalDurationMs')) + (exec.finished ? sign * exec.durationMs : 0)),
    };
    if (exec.workflowName) values.workflowName = exec.workflowName;
    await repo.update({ filter: { id: row.get('id') }, values });
  }

  private async applyWorkflowStatsDelta(instanceId: number, exec: NormalizedExecution, sign: 1 | -1, isNew: boolean) {
    const repo = this.db.getRepository('n8nWorkflowStats');

    let row = await repo.findOne({ filter: { instanceId, workflowId: exec.workflowId } });
    if (!row) {
      row = await repo.create({ values: { instanceId, workflowId: exec.workflowId, name: exec.workflowName } });
    }

    const values: Record<string, unknown> = {
      totalRuns: Math.max(0, Number(row.get('totalRuns')) + (isNew ? sign : 0)),
      successCount: Math.max(0, Number(row.get('successCount')) + (exec.status === 'success' ? sign : 0)),
      errorCount: Math.max(0, Number(row.get('errorCount')) + (exec.status === 'error' ? sign : 0)),
      finishedCount: Math.max(0, Number(row.get('finishedCount')) + (exec.finished ? sign : 0)),
      totalDurationMs: Math.max(0, Number(row.get('totalDurationMs')) + (exec.finished ? sign * exec.durationMs : 0)),
    };

    if (sign === 1 && exec.startedAt) {
      const lastRunAt = row.get('lastRunAt') as string | Date | null;
      if (!lastRunAt || new Date(exec.startedAt) >= new Date(lastRunAt)) {
        values.lastRunAt = exec.startedAt;
        values.lastStatus = exec.status;
        values.lastExecutionId = exec.executionId;
      }
    }
    if (exec.workflowName) values.name = exec.workflowName;
    await repo.update({ filter: { id: row.get('id') }, values });
  }

  async syncWorkflowCatalog(instanceId: number, client: N8nApiClient) {
    const [workflows, edition] = await Promise.all([
      client.listAllWorkflows() as Promise<Array<{ id: string | number; name?: string; active?: boolean }>>,
      client.detectEdition(),
    ]);
    const statsRepo = this.db.getRepository('n8nWorkflowStats');
    let activeCount = 0;

    for (const wf of workflows || []) {
      const workflowId = String(wf.id);
      if (wf.active) activeCount++;
      const row = await statsRepo.findOne({ filter: { instanceId, workflowId } });
      if (row) {
        await statsRepo.update({
          filter: { id: row.get('id') },
          values: { name: wf.name, active: Boolean(wf.active) },
        });
      } else {
        await statsRepo.create({
          values: { instanceId, workflowId, name: wf.name || `#${workflowId}`, active: Boolean(wf.active) },
        });
      }
    }

    const updateValues: Record<string, unknown> = {
      totalWorkflows: (workflows || []).length,
      activeWorkflows: activeCount,
      lastWorkflowSyncAt: new Date(),
    };
    if (edition !== 'unknown') {
      updateValues.edition = edition;
    }

    await this.db.getRepository('n8nInstances').update({
      filter: { id: instanceId },
      values: updateValues,
    });
  }

  private async maybeSyncWorkflows(
    instanceId: number,
    client: N8nApiClient,
    instance: { get: (key: string) => unknown },
  ) {
    const intervalSec = Number(instance.get('collectIntervalSeconds')) || DEFAULT_INTERVAL_SECONDS;
    const gap = Math.max(WORKFLOW_SYNC_MIN_GAP_MS, intervalSec * WORKFLOW_SYNC_EVERY_N_INTERVALS * 1000);
    const last = instance.get('lastWorkflowSyncAt') as string | Date | null;
    if (Boolean(instance.get('edition')) && last && Date.now() - new Date(last).getTime() < gap) return;
    await this.syncWorkflowCatalog(instanceId, client);
  }

  private async checkWorkers(instanceId: number, instance: { get: (key: string) => unknown }) {
    const workers = instance.get('workers') as Array<{ hostname?: string; url?: string }> | null;
    if (!Array.isArray(workers) || workers.length === 0) return;

    const results = await Promise.all(
      workers.map(async (w) => {
        const url = (w.url || '').replace(/\/+$/, '');
        if (!url) return null;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          const res = await fetch(`${url}/healthz`, {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
          clearTimeout(timer);
          return {
            workerId: w.hostname,
            hostname: w.hostname,
            status: res.ok ? 'online' : 'error',
            lastSeen: res.ok ? new Date().toISOString() : null,
          };
        } catch {
          return { workerId: w.hostname, hostname: w.hostname, status: 'offline', lastSeen: null };
        }
      }),
    );

    await this.db.getRepository('n8nInstances').update({
      filter: { id: instanceId },
      values: { workerStatus: results.filter(Boolean), lastWorkerCheckAt: new Date() },
    });
  }

  private async prune(instanceId: number, retentionDays: number) {
    const now = Date.now();
    const cutoff = new Date(now - retentionDays * DAY_MS);
    const hourlyCutoff = new Date(now - Math.max(retentionDays, HOURLY_RETENTION_DAYS) * DAY_MS);

    await this.db.getRepository('n8nMetricsSnapshots').destroy({ filter: { instanceId, timestamp: { $lt: cutoff } } });
    await this.db.getRepository('n8nExecutionHistory').destroy({ filter: { instanceId, startedAt: { $lt: cutoff } } });
    await this.db
      .getRepository('n8nExecutionHourly')
      .destroy({ filter: { instanceId, hourBucket: { $lt: hourlyCutoff } } });
    await this.db
      .getRepository('n8nAlertEvents')
      .destroy({ filter: { instanceId, triggeredAt: { $lt: hourlyCutoff } } });
  }

  private async buildAlertMetricContext(instanceId: number, snapshot: Record<string, unknown>) {
    const derived: Record<string, number> = {};
    for (const [key, val] of Object.entries(snapshot)) {
      if (typeof val === 'number') {
        derived[key] = val;
      }
    }

    derived.healthUnhealthy = snapshot.healthStatus === 'healthy' ? 0 : 1;
    derived.healthLatency = Number(snapshot.healthLatency || 0);
    derived.previewUnhealthy =
      snapshot.previewStatus && snapshot.previewStatus !== 'unconfigured'
        ? snapshot.previewStatus === 'healthy'
          ? 0
          : 1
        : 0;

    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const execRepo = this.db.getRepository('n8nExecutionHistory');
    const [totalRecent, errorRecent] = await Promise.all([
      execRepo.count({ filter: { instanceId, startedAt: { $gte: hourAgo } } }),
      execRepo.count({ filter: { instanceId, status: 'error', startedAt: { $gte: hourAgo } } }),
    ]);
    derived.errorRatePct = totalRecent > 0 ? Math.round((errorRecent / totalRecent) * 1000) / 10 : 0;
    derived.recentErrorCount = errorRecent;

    return derived;
  }

  private async evaluateAlerts(instanceId: number, snapshot: Record<string, unknown>) {
    const repo = this.db.getRepository('n8nAlertRules');
    const eventRepo = this.db.getRepository('n8nAlertEvents');
    const rules = await repo.find({ filter: { instanceId, enabled: true } });
    if (rules.length === 0) return;

    const metrics = await this.buildAlertMetricContext(instanceId, snapshot);

    for (const rule of rules) {
      const metric = String(rule.get('metric') || '');
      const operator = String(rule.get('operator') || '>');
      const threshold = Number(rule.get('threshold') ?? 0);
      const windowMinutes = Math.max(1, Number(rule.get('windowMinutes') ?? 60));
      const severity = String(rule.get('severity') || 'warning');
      const prevStatus = String(rule.get('status') || 'ok');
      const lastTriggered = rule.get('lastTriggeredAt') as Date | null;

      // Cumulative counters only grow, so a threshold on them fires forever; rules must use the *Rate metrics.
      if (CUMULATIVE_METRICS.has(metric)) continue;

      let value = metrics[metric];
      if (metric === 'recentErrorCount' && windowMinutes !== 60) {
        const since = new Date(Date.now() - windowMinutes * 60_000);
        value = await this.db
          .getRepository('n8nExecutionHistory')
          .count({ filter: { instanceId, status: 'error', startedAt: { $gte: since } } });
      }
      if (typeof value !== 'number') continue;

      const breached = evaluateOperator(value, operator, threshold);
      const now = new Date();

      if (!breached) {
        if (prevStatus === 'firing') {
          const resolvedMsg = `[n8n Alert Resolved] ${String(
            rule.get('name'),
          )}: ${metric} = ${value} (threshold ${operator} ${threshold})`;
          await repo.update({
            filter: { id: rule.get('id') },
            values: { status: 'ok', lastResolvedAt: now, lastValue: value },
          });
          await eventRepo.create({
            values: {
              ruleId: rule.get('id'),
              instanceId,
              ruleName: rule.get('name'),
              severity,
              eventType: 'resolved',
              metric,
              operator,
              threshold,
              measuredValue: value,
              notifyChannel: String(rule.get('notifyChannel') || 'log'),
              deliveryStatus: 'logged',
              message: resolvedMsg,
              triggeredAt: now,
            },
          });
        } else {
          await repo.update({ filter: { id: rule.get('id') }, values: { lastValue: value } });
        }
        continue;
      }

      if (lastTriggered) {
        const elapsed = (Date.now() - new Date(lastTriggered).getTime()) / 60000;
        if (elapsed < windowMinutes) {
          await repo.update({ filter: { id: rule.get('id') }, values: { status: 'firing', lastValue: value } });
          continue;
        }
      }

      const alertMsg = `[n8n Alert] ${String(
        rule.get('name'),
      )}: ${metric} ${operator} ${threshold} (current: ${value})`;
      const channel = String(rule.get('notifyChannel') || 'log');
      let deliveryStatus: 'logged' | 'delivered' | 'failed' = 'logged';

      if (channel === 'webhook') {
        const webhookUrl = String(rule.get('webhookUrl') || '').trim();
        if (webhookUrl) {
          try {
            const resp = await fetch(webhookUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                event: 'n8n.alert.firing',
                severity,
                alert: rule.get('name'),
                metric,
                value,
                threshold,
                operator,
                instanceId,
                timestamp: now.toISOString(),
              }),
            });
            deliveryStatus = resp.ok ? 'delivered' : 'failed';
          } catch (err) {
            deliveryStatus = 'failed';
            this.logger.warn(`[plugin-n8n] Alert webhook failed: ${err}`);
          }
        } else {
          deliveryStatus = 'failed';
        }
      } else {
        this.logger.warn(alertMsg);
      }

      await repo.update({
        filter: { id: rule.get('id') },
        values: { status: 'firing', lastTriggeredAt: now, lastValue: value },
      });

      await eventRepo.create({
        values: {
          ruleId: rule.get('id'),
          instanceId,
          ruleName: rule.get('name'),
          severity,
          eventType: 'firing',
          metric,
          operator,
          threshold,
          measuredValue: value,
          notifyChannel: channel,
          deliveryStatus,
          message: alertMsg,
          triggeredAt: now,
        },
      });
    }
  }
}
