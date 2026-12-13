// SPDX-License-Identifier: Apache-2.0

/**
 * Stats actions — dashboard KPIs from UiPath Stats API
 */

import type { Context, Next } from '@nocobase/actions';
import type { PluginUiPathOrchestratorServer } from '../plugin';
import { buildDateRangeFilter, combineODataFilters } from '../utils/odata';
import { handleError, extractFolderContext } from './shared';

function toValidIso(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function extractODataCount(payload: unknown, fallbackLength = 0): number {
  if (payload && typeof payload === 'object') {
    const count = (payload as Record<string, unknown>)['@odata.count'];
    if (typeof count === 'number' && Number.isFinite(count)) {
      return count;
    }
  }
  return fallbackLength;
}

type CountStatEntry = {
  title?: string;
  Title?: string;
  count?: number;
  Count?: number;
  hasPermissions?: boolean;
};

/**
 * UiPath Orchestrator /api/Stats/Get*Stats endpoints return a list of `{ title, count }` entries.
 * Normalize that array into a keyed map so dashboard KPIs and alert evaluators work consistently
 * with both array responses and already-mapped objects.
 */
export function normalizeCountStats(raw: unknown): Record<string, number> | null {
  if (raw == null) {
    return null;
  }

  if (Array.isArray(raw)) {
    const mapped: Record<string, number> = {};
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as CountStatEntry;
      const key = entry.title ?? entry.Title;
      const val = entry.count ?? entry.Count;
      if (typeof key === 'string' && key && typeof val === 'number' && Number.isFinite(val)) {
        mapped[key] = val;
      }
    }
    return mapped;
  }

  if (typeof raw === 'object') {
    const mapped: Record<string, number> = {};
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        mapped[key] = val;
      }
    }
    return mapped;
  }

  return null;
}

export function normalizeSessionsStats(raw: unknown): Record<string, number> | null {
  const mapped = normalizeCountStats(raw);
  if (!mapped) {
    return null;
  }

  if (mapped.Total === undefined) {
    const total = ['Available', 'Busy', 'Disconnected', 'Unresponsive'].reduce(
      (sum, key) => sum + (typeof mapped[key] === 'number' && mapped[key] > 0 ? mapped[key] : 0),
      0,
    );
    mapped.Total = total;
  }

  return mapped;
}

export function resolveMetricValueFromSnapshot(metric: string, snapshot: unknown): number | undefined {
  const parts = metric.split('.');
  let current: unknown = snapshot;

  for (const part of parts) {
    if (current == null) {
      return undefined;
    }

    if (Array.isArray(current)) {
      const normalized = normalizeCountStats(current);
      current = normalized?.[part];
      continue;
    }

    if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[part];
      continue;
    }

    return undefined;
  }

  return typeof current === 'number' && Number.isFinite(current) ? current : undefined;
}

export function createStatsActions(plugin: PluginUiPathOrchestratorServer) {
  return {
    /** Aggregated dashboard snapshot with 3-source issue triage (jobs, queues, logs) */
    dashboard: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, tenantId, days, from, to } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);
        const parsedTenantId = Number(tenantId);
        const parsedDays = Math.min(3650, Math.max(1, Number(days) || 7));
        const fromIso = toValidIso(from);
        const toIso = toValidIso(to);
        const hasCustomWindow = Boolean(fromIso || toIso);
        const defaultSince24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

        const jobsDateFilter = hasCustomWindow
          ? buildDateRangeFilter('CreationTime', { from: fromIso, to: toIso })
          : undefined;
        const queuesDateFilter = hasCustomWindow
          ? buildDateRangeFilter('CreationTime', { from: fromIso, to: toIso })
          : undefined;
        const logsDateFilter = buildDateRangeFilter('TimeStamp', {
          from: fromIso || (hasCustomWindow ? undefined : defaultSince24h),
          to: toIso,
        });

        const licensePromise =
          Number.isInteger(parsedTenantId) && parsedTenantId > 0
            ? client
                .get('/api/Stats/GetLicenseStats', {
                  query: { tenantId: parsedTenantId, days: parsedDays },
                  folder,
                })
                .catch(() => null)
            : client.get('/odata/Settings/UiPath.Server.Configuration.OData.GetLicense', { folder }).catch(() => null);

        const [
          rawJobsStats,
          rawSessionsStats,
          rawCountStats,
          licenseStats,
          faultedJobs,
          failedQueueItems,
          queueBacklog,
          errorLogs,
          queueDefinitions,
        ] = await Promise.all([
          client.get('/api/Stats/GetJobsStats', { folder }).catch(() => null),
          client.get('/api/Stats/GetSessionsStats', { folder }).catch(() => null),
          client.get('/api/Stats/GetCountStats', { folder }).catch(() => null),
          licensePromise,
          client
            .get('/odata/Jobs', {
              query: {
                $filter: combineODataFilters(["State eq 'Faulted' or State eq 'Stopped'", jobsDateFilter]),
                $top: 15,
                $count: true,
                $orderby: 'CreationTime desc',
              },
              folder,
            })
            .catch(() => ({ value: [] })),
          client
            .get('/odata/QueueItems', {
              query: {
                $filter: combineODataFilters(["Status eq 'Failed' or Status eq 'Abandoned'", queuesDateFilter]),
                $top: 15,
                $count: true,
                $orderby: 'CreationTime desc',
              },
              folder,
            })
            .catch(() => ({ value: [] })),
          client
            .get('/odata/QueueItems', {
              query: {
                $filter: "Status eq 'New' or Status eq 'InProgress'",
                $top: 1,
                $count: true,
              },
              folder,
            })
            .catch(() => ({ value: [] })),
          client
            .get('/odata/RobotLogs', {
              query: {
                $filter: combineODataFilters(["Level eq 'Error' or Level eq 'Fatal'", logsDateFilter]),
                $top: 15,
                $count: true,
                $orderby: 'TimeStamp desc',
              },
              folder,
            })
            .catch(() => ({ value: [] })),
          client
            .get('/odata/QueueDefinitions', {
              query: { $top: 100, $select: 'Id,Name' },
              folder,
            })
            .catch(() => ({ value: [] })),
        ]);

        const faultedRows = Array.isArray(faultedJobs?.value) ? faultedJobs.value : [];
        const failedQueueRows = Array.isArray(failedQueueItems?.value) ? failedQueueItems.value : [];
        const errorLogRows = Array.isArray(errorLogs?.value) ? errorLogs.value : [];
        const queueDefRows = Array.isArray(queueDefinitions?.value) ? queueDefinitions.value : [];
        const errorLogsCount = extractODataCount(errorLogs, errorLogRows.length);

        ctx.body = {
          timestamp: Date.now(),
          jobsStats: normalizeCountStats(rawJobsStats),
          sessionsStats: normalizeSessionsStats(rawSessionsStats),
          countStats: normalizeCountStats(rawCountStats),
          licenseStats,
          recentFaultedJobs: faultedRows,
          faultedJobsCount: extractODataCount(faultedJobs, faultedRows.length),
          recentFailedQueueItems: failedQueueRows,
          failedQueueItemsCount: extractODataCount(failedQueueItems, failedQueueRows.length),
          queueBacklogCount: extractODataCount(queueBacklog, 0),
          recentErrorLogs: errorLogRows,
          errorLogsCount,
          errorLogs24h: errorLogsCount,
          queueDefinitions: queueDefRows,
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    jobsStats: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);
        const raw = await client.get('/api/Stats/GetJobsStats', { folder });
        ctx.body = normalizeCountStats(raw) ?? raw;
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    sessionsStats: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);
        const raw = await client.get('/api/Stats/GetSessionsStats', { folder });
        ctx.body = normalizeSessionsStats(raw) ?? raw;
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    countStats: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);
        const raw = await client.get('/api/Stats/GetCountStats', { folder });
        ctx.body = normalizeCountStats(raw) ?? raw;
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    licenseStats: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, tenantId, days } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);
        const parsedTenantId = Number(tenantId);
        const parsedDays = Math.min(3650, Math.max(1, Number(days) || 7));

        if (Number.isInteger(parsedTenantId) && parsedTenantId > 0) {
          ctx.body = await client.get('/api/Stats/GetLicenseStats', {
            query: { tenantId: parsedTenantId, days: parsedDays },
            folder,
          });
        } else {
          ctx.body = await client.get('/odata/Settings/UiPath.Server.Configuration.OData.GetLicense', { folder });
        }
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },
  };
}
