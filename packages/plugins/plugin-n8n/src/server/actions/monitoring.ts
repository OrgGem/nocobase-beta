/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type { PluginN8nServer } from '../plugin';
import { N8nApiClient } from '../services/N8nApiClient';
import { resolvePreviewProbeCandidates } from '../services/N8nCollector';

function handleError(ctx: Context, error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  ctx.status = 400;
  ctx.body = { errors: [{ message }] };
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DASHBOARD_RANGES: Record<string, { ms: number; bucket: 'hour' | 'day' }> = {
  '24h': { ms: DAY_MS, bucket: 'hour' },
  '7d': { ms: 7 * DAY_MS, bucket: 'day' },
  '30d': { ms: 30 * DAY_MS, bucket: 'day' },
};

const HISTORY_RANGES: Record<string, number> = {
  '1h': HOUR_MS,
  '6h': 6 * HOUR_MS,
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
};

const MAX_HISTORY_POINTS = 360;

function hourBucketOf(date: Date): Date {
  const d = new Date(date);
  d.setMinutes(0, 0, 0);
  return d;
}

function dayBucketOf(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function assertHttpUrl(raw: string, fieldName: string): string {
  const clean = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error(`Invalid ${fieldName} URL: "${raw}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${fieldName} must use http or https protocol.`);
  }
  return clean;
}

function serializeInstanceMeta(instance: { get: (k: string) => unknown }) {
  return {
    id: Number(instance.get('id')),
    name: String(instance.get('name') || ''),
    baseUrl: String(instance.get('baseUrl') || ''),
    internalUrl: (instance.get('internalUrl') as string | null) || null,
    previewUrl: (instance.get('previewUrl') as string | null) || null,
    previewInternalUrl: (instance.get('previewInternalUrl') as string | null) || null,
    environment: String(instance.get('environment') || 'production'),
    isDefault: Boolean(instance.get('isDefault')),
    metricsEnabled: Boolean(instance.get('metricsEnabled')),
    collectEnabled: Boolean(instance.get('collectEnabled')),
    collectIntervalSeconds: Number(instance.get('collectIntervalSeconds') || 60),
    n8nVersion: (instance.get('n8nVersion') as string | null) || null,
    nodeVersion: (instance.get('nodeVersion') as string | null) || null,
    instanceRole: (instance.get('instanceRole') as string | null) || null,
    edition: (instance.get('edition') as string | null) || null,
    lastCollectedAt: instance.get('lastCollectedAt') || null,
    lastHealthStatus: (instance.get('lastHealthStatus') as string | null) || 'unknown',
    lastHealthLatency: Number(instance.get('lastHealthLatency') || 0),
    lastPreviewStatus: (instance.get('lastPreviewStatus') as string | null) || 'unconfigured',
    lastPreviewLatency: Number(instance.get('lastPreviewLatency') || 0),
    totalWorkflows: Number(instance.get('totalWorkflows') || 0),
    activeWorkflows: Number(instance.get('activeWorkflows') || 0),
  };
}

export function createMonitoringActions(plugin: PluginN8nServer) {
  const resolveInstanceId = async (instanceId?: number | string): Promise<number | null> => {
    return instanceId ? Number(instanceId) : await plugin.getDefaultInstanceId();
  };

  return {
    /** Stored health state — no request to n8n. */
    health: async (ctx: Context, next: Next) => {
      try {
        const resolvedId = await resolveInstanceId(ctx.action.params.instanceId);
        const instance = await plugin.db.getRepository('n8nInstances').findOne({ filter: { id: resolvedId } });
        ctx.body = {
          status: instance?.get('lastHealthStatus') || 'unknown',
          latencyMs: instance?.get('lastHealthLatency') || 0,
          previewStatus: instance?.get('lastPreviewStatus') || 'unconfigured',
          previewLatencyMs: instance?.get('lastPreviewLatency') || 0,
          lastCollectedAt: instance?.get('lastCollectedAt') || null,
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /** Combined active instance summary for global status bar. */
    overview: async (ctx: Context, next: Next) => {
      try {
        const resolvedId = await resolveInstanceId(ctx.action.params.instanceId);
        if (!resolvedId) {
          ctx.body = { instance: null, firingAlertsCount: 0, recentErrors24h: 0, totalExecutions24h: 0 };
          await next();
          return;
        }
        const instance = await plugin.db.getRepository('n8nInstances').findOne({ filter: { id: resolvedId } });
        if (!instance) {
          ctx.body = { instance: null, firingAlertsCount: 0, recentErrors24h: 0, totalExecutions24h: 0 };
          await next();
          return;
        }
        const since24h = new Date(Date.now() - DAY_MS);
        const [firingAlertsCount, recentErrors24h, totalExecutions24h] = await Promise.all([
          plugin.db
            .getRepository('n8nAlertRules')
            .count({ filter: { instanceId: resolvedId, enabled: true, status: 'firing' } }),
          plugin.db
            .getRepository('n8nExecutionHistory')
            .count({ filter: { instanceId: resolvedId, status: 'error', startedAt: { $gte: since24h } } }),
          plugin.db
            .getRepository('n8nExecutionHistory')
            .count({ filter: { instanceId: resolvedId, startedAt: { $gte: since24h } } }),
        ]);

        ctx.body = {
          instance: serializeInstanceMeta(instance),
          firingAlertsCount,
          recentErrors24h,
          totalExecutions24h,
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /** 3-layer connectivity probe (REST API + Prometheus /metrics + Readonly Embed /workflows/demo). */
    testConnection: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          values?: {
            id?: number | string;
            baseUrl?: string;
            internalUrl?: string;
            previewUrl?: string;
            previewInternalUrl?: string;
            apiKey?: string;
          };
        };
        const draft = params.values || {};
        const targetId = draft.id || params.instanceId;
        const stored = targetId
          ? await plugin.db.getRepository('n8nInstances').findOne({ filter: { id: Number(targetId) } })
          : null;

        const baseUrl = String(draft.baseUrl || stored?.get('baseUrl') || '').trim();
        const internalUrl = String(draft.internalUrl || stored?.get('internalUrl') || '').trim();
        const previewUrl = String(draft.previewUrl ?? stored?.get('previewUrl') ?? '').trim();
        const previewInternalUrl = String(draft.previewInternalUrl ?? stored?.get('previewInternalUrl') ?? '').trim();
        const apiKey = String(draft.apiKey || stored?.get('apiKey') || '').trim();

        const effectiveUrl = assertHttpUrl(internalUrl || baseUrl, 'Base/Internal URL');
        if (!apiKey) {
          throw new Error('API Key is required to test n8n connection.');
        }

        const client = new N8nApiClient(effectiveUrl, apiKey);

        // 1. REST API & Auth probe
        const apiStart = Date.now();
        let apiResult: {
          ok: boolean;
          latencyMs: number;
          workflowCount?: number;
          edition?: 'enterprise' | 'community' | 'unknown';
          error?: string;
        };
        try {
          const [health, wfRes, edition] = await Promise.all([
            client.healthCheck(),
            client.listWorkflows(undefined, 5),
            client.detectEdition(),
          ]);
          apiResult = {
            ok: health.status === 'healthy',
            latencyMs: Date.now() - apiStart,
            workflowCount: Array.isArray(wfRes?.data) ? wfRes.data.length : 0,
            edition,
          };
        } catch (err) {
          apiResult = {
            ok: false,
            latencyMs: Date.now() - apiStart,
            error: err instanceof Error ? err.message : String(err),
          };
        }

        // 2. Prometheus /metrics probe
        const metricsStart = Date.now();
        let metricsResult: {
          ok: boolean;
          latencyMs: number;
          n8nVersion?: string | null;
          nodeVersion?: string | null;
          instanceRole?: string | null;
          activeWorkflows?: number;
          memoryMb?: number;
          error?: string;
        };
        try {
          const snap = await client.getMetricsSnapshot();
          metricsResult = {
            ok: true,
            latencyMs: Date.now() - metricsStart,
            n8nVersion: snap.n8nVersion,
            nodeVersion: snap.nodeVersion,
            instanceRole: snap.instanceRole,
            activeWorkflows: snap.activeWorkflows,
            memoryMb: snap.memoryRss > 0 ? Math.round(snap.memoryRss / 1024 / 1024) : 0,
          };
        } catch (err) {
          metricsResult = {
            ok: false,
            latencyMs: Date.now() - metricsStart,
            error: err instanceof Error ? err.message : String(err),
          };
        }

        // 3. Embedded Readonly Preview Server probe (/workflows/demo)
        let previewResult: {
          configured: boolean;
          ok: boolean;
          latencyMs: number;
          resolvedUrl?: string;
          xFrameOptions?: string | null;
          error?: string;
        } = {
          configured: false,
          ok: false,
          latencyMs: 0,
        };
        if (previewUrl || previewInternalUrl) {
          if (previewUrl) assertHttpUrl(previewUrl, 'Preview Server URL');
          if (previewInternalUrl) assertHttpUrl(previewInternalUrl, 'Preview Internal URL');
          const candidates = resolvePreviewProbeCandidates({ previewUrl, previewInternalUrl, internalUrl });
          for (const candidate of candidates) {
            const prevStart = Date.now();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            try {
              const resp = await fetch(`${candidate}/workflows/demo`, { signal: controller.signal });
              const xFrame = resp.headers.get('x-frame-options');
              previewResult = {
                configured: true,
                ok: resp.ok && !xFrame,
                latencyMs: Date.now() - prevStart,
                resolvedUrl: candidate,
                xFrameOptions: xFrame,
                ...(resp.ok
                  ? xFrame
                    ? { error: `Blocked by X-Frame-Options: ${xFrame}` }
                    : {}
                  : { error: `HTTP ${resp.status}` }),
              };
              break;
            } catch (err) {
              previewResult = {
                configured: true,
                ok: false,
                latencyMs: Date.now() - prevStart,
                resolvedUrl: candidate,
                error: err instanceof Error ? err.message : String(err),
              };
            } finally {
              clearTimeout(timer);
            }
          }
        }

        ctx.body = {
          ok: apiResult.ok,
          api: apiResult,
          metrics: metricsResult,
          preview: previewResult,
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /** Send a manual test notification for an alert rule and record an incident event. */
    testAlert: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as { ruleId?: number | string; filterByTk?: number | string };
        const ruleId = Number(params.ruleId || params.filterByTk);
        if (!Number.isFinite(ruleId) || ruleId <= 0) {
          throw new Error('Valid ruleId is required.');
        }
        const rule = await plugin.db.getRepository('n8nAlertRules').findOne({ filter: { id: ruleId } });
        if (!rule) {
          throw new Error(`Alert rule #${ruleId} not found.`);
        }

        const now = new Date();
        const channel = String(rule.get('notifyChannel') || 'log');
        const metric = String(rule.get('metric') || '');
        const operator = String(rule.get('operator') || '>');
        const threshold = Number(rule.get('threshold') ?? 0);
        const testMsg = `[n8n Alert Test] ${String(
          rule.get('name'),
        )}: test notification for ${metric} ${operator} ${threshold}`;
        let deliveryStatus: 'logged' | 'delivered' | 'failed' = 'logged';

        if (channel === 'webhook') {
          const webhookUrl = String(rule.get('webhookUrl') || '').trim();
          if (!webhookUrl) {
            throw new Error('Webhook URL is missing on this alert rule.');
          }
          assertHttpUrl(webhookUrl, 'Webhook URL');
          try {
            const resp = await fetch(webhookUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                event: 'n8n.alert.test',
                severity: rule.get('severity') || 'warning',
                alert: rule.get('name'),
                metric,
                operator,
                threshold,
                instanceId: rule.get('instanceId'),
                timestamp: now.toISOString(),
              }),
            });
            deliveryStatus = resp.ok ? 'delivered' : 'failed';
          } catch {
            deliveryStatus = 'failed';
          }
        } else {
          plugin.app.logger.warn(testMsg);
        }

        const created = await plugin.db.getRepository('n8nAlertEvents').create({
          values: {
            ruleId: rule.get('id'),
            instanceId: rule.get('instanceId'),
            ruleName: rule.get('name'),
            severity: String(rule.get('severity') || 'warning'),
            eventType: 'test',
            metric,
            operator,
            threshold,
            measuredValue: threshold,
            notifyChannel: channel,
            deliveryStatus,
            message: testMsg,
            triggeredAt: now,
          },
        });

        ctx.body = {
          success: deliveryStatus !== 'failed',
          deliveryStatus,
          event: created.toJSON(),
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /** Latest collected metrics snapshot — no request to n8n. */
    metrics: async (ctx: Context, next: Next) => {
      try {
        const resolvedId = await resolveInstanceId(ctx.action.params.instanceId);
        const row = await plugin.db
          .getRepository('n8nMetricsSnapshots')
          .findOne({ filter: { instanceId: resolvedId }, sort: ['-timestamp'] });
        ctx.body = row ? row.toJSON() : null;
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /** Metrics history from DB with range + downsampling. */
    metricsHistory: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, range } = ctx.action.params;
        const resolvedId = await resolveInstanceId(instanceId);
        const rangeMs = HISTORY_RANGES[range as string] || HOUR_MS;
        const since = new Date(Date.now() - rangeMs);

        const rows = await plugin.db.getRepository('n8nMetricsSnapshots').find({
          filter: { instanceId: resolvedId, timestamp: { $gte: since } },
          sort: ['timestamp'],
        });

        let data = rows.map((r: { toJSON: () => Record<string, unknown> }) => r.toJSON());
        if (data.length > MAX_HISTORY_POINTS) {
          const step = Math.ceil(data.length / MAX_HISTORY_POINTS);
          const sampled = data.filter((_, i) => i % step === 0);
          if (sampled[sampled.length - 1] !== data[data.length - 1]) {
            sampled.push(data[data.length - 1]);
          }
          data = sampled;
        }

        ctx.body = { data };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /** Worker status collected in the background — no request to n8n/workers. */
    workers: async (ctx: Context, next: Next) => {
      try {
        const resolvedId = await resolveInstanceId(ctx.action.params.instanceId);
        const instance = await plugin.db.getRepository('n8nInstances').findOne({ filter: { id: resolvedId } });
        const workers = instance?.get('workerStatus');
        ctx.body = Array.isArray(workers) ? workers : [];
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /** Trigger an immediate collection cycle (lock-guarded). */
    collectNow: async (ctx: Context, next: Next) => {
      try {
        const resolvedId = await resolveInstanceId(ctx.action.params.instanceId);
        const triggered = resolvedId ? await plugin.collector.requestCollect(resolvedId) : false;
        ctx.body = { triggered };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    /**
     * Dashboard served entirely from collected data:
     * hourly rollups + executions mirror + workflow stats + snapshots.
     */
    dashboard: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, range } = ctx.action.params;
        const resolvedId = await resolveInstanceId(instanceId);
        if (!resolvedId) {
          throw new Error('No n8n instance configured. Please add an n8n instance first.');
        }

        const instance = await plugin.db.getRepository('n8nInstances').findOne({ filter: { id: resolvedId } });
        if (!instance) {
          throw new Error('n8n instance not found.');
        }

        const { ms: rangeMs, bucket } = DASHBOARD_RANGES[range as string] || DASHBOARD_RANGES['24h'];
        const since = new Date(Date.now() - rangeMs);
        const bucketMs = bucket === 'hour' ? HOUR_MS : DAY_MS;
        const firstBucket = bucket === 'hour' ? hourBucketOf(since) : dayBucketOf(since);

        const [hourlyRows, snapshots, recentFailureRows, workflowStatsRows, firingAlertsCount] = await Promise.all([
          plugin.db
            .getRepository('n8nExecutionHourly')
            .find({ filter: { instanceId: resolvedId, hourBucket: { $gte: firstBucket } } }),
          plugin.db
            .getRepository('n8nMetricsSnapshots')
            .find({ filter: { instanceId: resolvedId, timestamp: { $gte: since } }, sort: ['timestamp'] }),
          plugin.db.getRepository('n8nExecutionHistory').find({
            filter: { instanceId: resolvedId, status: 'error' },
            sort: ['-startedAt'],
            limit: 10,
          }),
          plugin.db.getRepository('n8nWorkflowStats').find({ filter: { instanceId: resolvedId } }),
          plugin.db
            .getRepository('n8nAlertRules')
            .count({ filter: { instanceId: resolvedId, enabled: true, status: 'firing' } }),
        ]);

        const buckets = new Map<number, { label: string; success: number; error: number; running: number }>();
        for (let t = firstBucket.getTime(); t <= Date.now(); t += bucketMs) {
          const d = new Date(t);
          const label =
            bucket === 'hour'
              ? `${d.getHours().toString().padStart(2, '0')}:00`
              : `${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')}`;
          buckets.set(t, { label, success: 0, error: 0, running: 0 });
        }

        let success = 0;
        let error = 0;
        let running = 0;
        let waiting = 0;
        let finishedCount = 0;
        let totalDurationMs = 0;

        for (const row of hourlyRows) {
          const rowSuccess = Number(row.get('success')) || 0;
          const rowError = Number(row.get('error')) || 0;
          const rowRunning = Number(row.get('running')) || 0;
          const rowWaiting = Number(row.get('waiting')) || 0;

          success += rowSuccess;
          error += rowError;
          running += rowRunning;
          waiting += rowWaiting;
          finishedCount += Number(row.get('finishedCount')) || 0;
          totalDurationMs += Number(row.get('totalDurationMs')) || 0;

          const bucketTime =
            bucket === 'hour'
              ? hourBucketOf(new Date(row.get('hourBucket') as Date)).getTime()
              : dayBucketOf(new Date(row.get('hourBucket') as Date)).getTime();
          const target = buckets.get(bucketTime);
          if (target) {
            target.success += rowSuccess;
            target.error += rowError;
            target.running += rowRunning + rowWaiting;
          }
        }

        const total = success + error + running + waiting;
        const healthyCount = snapshots.filter((s) => s.get('healthStatus') === 'healthy').length;
        const latestSnapshot = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;

        const workflowStats = workflowStatsRows
          .map((w) => {
            const wfFinished = Number(w.get('finishedCount')) || 0;
            const wfTotalDuration = Number(w.get('totalDurationMs')) || 0;
            return {
              workflowId: w.get('workflowId'),
              name: w.get('name'),
              active: w.get('active'),
              totalRuns: Number(w.get('totalRuns')) || 0,
              successCount: Number(w.get('successCount')) || 0,
              errorCount: Number(w.get('errorCount')) || 0,
              successRate:
                wfFinished > 0 ? Math.round(((Number(w.get('successCount')) || 0) / wfFinished) * 100) : null,
              avgDuration: wfFinished > 0 ? Math.round(wfTotalDuration / wfFinished) : null,
              lastRunAt: w.get('lastRunAt'),
              lastStatus: w.get('lastStatus'),
              lastExecutionId: w.get('lastExecutionId'),
            };
          })
          .sort((a, b) => {
            const ta = a.lastRunAt ? new Date(a.lastRunAt as string).getTime() : 0;
            const tb = b.lastRunAt ? new Date(b.lastRunAt as string).getTime() : 0;
            return tb - ta;
          })
          .slice(0, 200);

        ctx.body = {
          instance: serializeInstanceMeta(instance),
          firingAlertsCount,
          health: {
            status: instance.get('lastHealthStatus') || 'unknown',
            latencyMs: instance.get('lastHealthLatency') || 0,
            previewStatus: instance.get('lastPreviewStatus') || 'unconfigured',
            previewLatencyMs: instance.get('lastPreviewLatency') || 0,
          },
          collector: {
            lastCollectedAt: instance.get('lastCollectedAt'),
            intervalSeconds: instance.get('collectIntervalSeconds') || 60,
            collectEnabled: Boolean(instance.get('collectEnabled')),
            metricsEnabled: Boolean(instance.get('metricsEnabled')),
            lastExecSyncAt: instance.get('lastExecSyncAt'),
          },
          workflows: {
            total: Number(instance.get('totalWorkflows')) || 0,
            active: Number(instance.get('activeWorkflows')) || 0,
          },
          executions: {
            total,
            success,
            error,
            running,
            waiting,
            successRate: total > 0 ? Math.round((success / total) * 100) : 0,
            avgDuration: finishedCount > 0 ? Math.round(totalDurationMs / finishedCount) : 0,
          },
          uptimePct: snapshots.length > 0 ? Math.round((healthyCount / snapshots.length) * 100) : null,
          queue: latestSnapshot
            ? {
                waiting: Number(latestSnapshot.get('queueWaiting')) || 0,
                active: Number(latestSnapshot.get('queueActive')) || 0,
                throughput: Number(latestSnapshot.get('queueThroughput')) || 0,
                failRate: Number(latestSnapshot.get('queueFailRate')) || 0,
                workflowExecRate: Number(latestSnapshot.get('workflowExecRate')) || 0,
                httpRequestRate: Number(latestSnapshot.get('httpRequestRate')) || 0,
              }
            : null,
          bucket,
          history: Array.from(buckets.values()),
          recentFailures: recentFailureRows.map((e) => ({
            id: e.get('executionId'),
            workflowId: e.get('workflowId'),
            workflowName: e.get('workflowName'),
            status: e.get('status'),
            mode: e.get('mode'),
            startedAt: e.get('startedAt'),
            stoppedAt: e.get('stoppedAt'),
            durationMs: e.get('durationMs'),
          })),
          workflowStats,
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },
  };
}
