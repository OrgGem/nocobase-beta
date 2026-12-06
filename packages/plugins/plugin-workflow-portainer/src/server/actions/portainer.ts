/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type Application from '@nocobase/server';
import {
  DEFAULT_IMAGE_KEEP_COUNT,
  DEFAULT_IMAGE_MAX_AGE_DAYS,
  DEFAULT_PROTECTED_IMAGE_TAGS,
  PLUGIN_NAMESPACE,
  PORTAINER_GIT_PIPELINES_COLLECTION,
  PORTAINER_INSTANCES_COLLECTION,
  SECRET_MASK,
} from '../../shared/constants';
import { isLikelySensitiveKey } from '../../shared/env';
import type {
  ContainerControlOperation,
  ID,
  ImageUsageFilter,
  PortainerContainersListResponse,
  PortainerContainerSummary,
  PortainerImageSummary,
  PortainerImagesListResponse,
  PortainerInstanceSummary,
  PortainerStackOverview,
} from '../../shared/types';
import { decryptIfNeeded, resolvePortainerInstance } from '../instructions/helpers';
import { canUserAccessGitRepository } from '../services/GitBranchWatcher';
import {
  assertPositiveInt,
  assertValidContainerId,
  assertValidDockerRepository,
  assertValidDockerTag,
  assertValidImageRefOrId,
  clampTimeoutMs,
  PortainerApiError,
  PortainerClient,
  summarizeContainersHealth,
} from '../services/PortainerClient';
import {
  clampImageKeepCount,
  clampImageMaxAgeDays,
  collectCiProtectedImageRefs,
  correlateAndFilterPipelineImages,
  evaluateAndCleanupImages,
  filterImagesByQuery,
  parsePatternList,
  resolvePipelineImageScope,
  summarizeImages,
} from '../services/PortainerImageService';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRequestParam(ctx: Context, key: string): unknown {
  const params = isPlainRecord(ctx.action?.params) ? ctx.action.params : {};
  const outerValues = isPlainRecord(params.values) ? params.values : {};
  const innerValues = isPlainRecord(outerValues.values) ? outerValues.values : {};
  if (typeof innerValues[key] !== 'undefined') {
    return innerValues[key];
  }
  if (typeof outerValues[key] !== 'undefined') {
    return outerValues[key];
  }
  return params[key];
}

function sendPortainerError(ctx: Context, error: unknown): never {
  if (error instanceof PortainerApiError) {
    const status =
      error.code === 'INVALID_URL' || error.code === 'INVALID_PARAM' || error.code === 'MISSING_API_KEY'
        ? 400
        : error.code === 'INSTANCE_NOT_FOUND'
          ? 404
          : error.status && error.status >= 400 && error.status < 500
            ? error.status
            : 502;
    ctx.throw(status, error.message);
  }
  throw error;
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const concurrency = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (nextIndex < items.length) {
        const idx = nextIndex;
        nextIndex += 1;
        results[idx] = await worker(items[idx]);
      }
    }),
  );
  return results;
}

export function createPortainerResourceActions(app: Application) {
  return {
    async listInstances(ctx: Context, next: Next) {
      const repo = app.db.getRepository(PORTAINER_INSTANCES_COLLECTION);
      const rows = await repo.find({
        filter: { enabled: true },
        sort: ['-isDefault', 'id'],
      });
      const items: PortainerInstanceSummary[] = rows.map((row) => ({
        id: Number(row.get('id')),
        name: String(row.get('name') ?? ''),
        baseUrl: String(row.get('baseUrl') ?? ''),
        isDefault: Boolean(row.get('isDefault')),
        enabled: Boolean(row.get('enabled')),
        defaultTimeoutMs: Number(row.get('defaultTimeoutMs') ?? 600_000),
        lastHealthStatus: (row.get('lastHealthStatus') as string | null) ?? null,
        lastVersion: (row.get('lastVersion') as string | null) ?? null,
      }));
      ctx.body = items;
      await next();
    },

    async testConnection(ctx: Context, next: Next) {
      const filterByTk = (getRequestParam(ctx, 'filterByTk') ?? getRequestParam(ctx, 'instanceId')) as ID | undefined;
      try {
        const instance = await resolvePortainerInstance(app, filterByTk ?? null);
        const status = await instance.client.getStatus();
        const endpoints = await instance.client.listEndpoints();
        const version = String(status?.Version ?? 'unknown');

        await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).update({
          filterByTk: instance.id,
          values: {
            lastHealthStatus: 'ok',
            lastVersion: version,
            lastCheckedAt: new Date(),
          },
        });

        ctx.body = {
          ok: true,
          instanceId: instance.id,
          version,
          endpointCount: endpoints.length,
          endpoints,
        };
      } catch (error) {
        if (filterByTk) {
          const numId = Number(filterByTk);
          if (Number.isSafeInteger(numId) && numId > 0) {
            await app.db
              .getRepository(PORTAINER_INSTANCES_COLLECTION)
              .update({
                filterByTk: numId,
                values: {
                  lastHealthStatus: 'error',
                  lastCheckedAt: new Date(),
                },
              })
              .catch(() => {});
          }
        }
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async testConnectionDraft(ctx: Context, next: Next) {
      try {
        const baseUrl = String(getRequestParam(ctx, 'baseUrl') ?? '').trim();
        let apiKey = String(getRequestParam(ctx, 'apiKey') ?? '').trim();
        const instanceId = getRequestParam(ctx, 'id') ?? getRequestParam(ctx, 'instanceId');
        const allowInsecureTls = Boolean(getRequestParam(ctx, 'allowInsecureTls'));
        const timeoutMs = clampTimeoutMs(Number(getRequestParam(ctx, 'defaultTimeoutMs') ?? 15_000), 15_000);

        if ((!apiKey || apiKey === SECRET_MASK) && instanceId) {
          const existing = await app.db
            .getRepository(PORTAINER_INSTANCES_COLLECTION)
            .findOne({ filterByTk: Number(instanceId) });
          if (existing) {
            apiKey = await decryptIfNeeded(app, existing.get('apiKey'));
          }
        }

        const client = new PortainerClient({ baseUrl, apiKey, allowInsecureTls, timeoutMs });
        const status = await client.getStatus();
        const endpoints = await client.listEndpoints();
        ctx.body = {
          ok: true,
          version: String(status?.Version ?? 'unknown'),
          endpointCount: endpoints.length,
          endpoints,
        };
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async listEndpoints(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      try {
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        ctx.body = await instance.client.listEndpoints();
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async listStacks(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      try {
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const endpointId =
          rawEndpointId !== null && typeof rawEndpointId !== 'undefined' && String(rawEndpointId).trim() !== ''
            ? assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID')
            : null;
        ctx.body = await instance.client.listStacks(endpointId);
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async getStackDetail(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawStackId = getRequestParam(ctx, 'stackId');
      const maskValues =
        getRequestParam(ctx, 'includeValues') !== true && getRequestParam(ctx, 'includeValues') !== 'true';
      try {
        if (rawStackId === null || typeof rawStackId === 'undefined' || String(rawStackId).trim() === '') {
          ctx.throw(400, ctx.t('Stack ID is required', { ns: PLUGIN_NAMESPACE }));
        }
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const stackId = assertPositiveInt(rawStackId as ID, 'Stack ID');
        const detail = await instance.client.getStackDetail(stackId);
        ctx.body = {
          ...detail,
          env: detail.env.map((pair) => ({
            name: pair.name,
            value: maskValues || isLikelySensitiveKey(pair.name) ? '' : pair.value,
            hasExistingValue: pair.value.length > 0,
            sensitive: isLikelySensitiveKey(pair.name),
          })),
        };
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async getStackOverview(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawStackId = getRequestParam(ctx, 'stackId');
      const includeStatsParam = getRequestParam(ctx, 'includeStats');
      const includeFileParam = getRequestParam(ctx, 'includeFile');
      const includeStats = includeStatsParam !== false && includeStatsParam !== 'false';
      const includeFile = includeFileParam !== false && includeFileParam !== 'false';

      try {
        if (rawStackId === null || typeof rawStackId === 'undefined' || String(rawStackId).trim() === '') {
          ctx.throw(400, ctx.t('Stack ID is required', { ns: PLUGIN_NAMESPACE }));
        }
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const stackId = assertPositiveInt(rawStackId as ID, 'Stack ID');

        const [detail, stackFileContent] = await Promise.all([
          instance.client.getStackDetail(stackId),
          includeFile ? instance.client.getStackFile(stackId).catch(() => '') : Promise.resolve(''),
        ]);

        const baseContainers = await instance.client
          .listStackContainers(detail.endpointId, detail.name)
          .catch((): PortainerContainerSummary[] => []);

        const containers: PortainerContainerSummary[] = includeStats
          ? await Promise.all(
              baseContainers.map(async (container) => {
                if (container.state !== 'running') {
                  return { ...container, stats: null };
                }
                const stats = await instance.client
                  .getContainerLiveStats(detail.endpointId, container.id)
                  .catch(() => null);
                return { ...container, stats };
              }),
            )
          : baseContainers;

        const health = summarizeContainersHealth(containers);
        let totalCpuPercent = 0;
        let totalMemUsageBytes = 0;
        let memLimitBytes = 0;
        let totalNetRxBytes = 0;
        let totalNetTxBytes = 0;

        for (const item of containers) {
          if (item.stats) {
            totalCpuPercent += item.stats.cpuPercent;
            totalMemUsageBytes += item.stats.memUsageBytes;
            if (item.stats.memLimitBytes > memLimitBytes) {
              memLimitBytes = item.stats.memLimitBytes;
            }
            totalNetRxBytes += item.stats.netRxBytes;
            totalNetTxBytes += item.stats.netTxBytes;
          }
        }

        const totalMemPercent =
          memLimitBytes > 0 ? Math.round(((totalMemUsageBytes / memLimitBytes) * 100 + Number.EPSILON) * 100) / 100 : 0;

        const overview: PortainerStackOverview = {
          detail: {
            ...detail,
            env: detail.env.map((pair) => {
              const sensitive = isLikelySensitiveKey(pair.name);
              return {
                name: pair.name,
                value: sensitive ? SECRET_MASK : pair.value,
                hasExistingValue: pair.value.length > 0,
                sensitive,
              };
            }),
          },
          stackFileContent,
          containers,
          summary: {
            ...health,
            totalCpuPercent: Math.round((totalCpuPercent + Number.EPSILON) * 100) / 100,
            totalMemUsageBytes,
            memLimitBytes,
            totalMemPercent,
            totalNetRxBytes,
            totalNetTxBytes,
          },
          sampledAt: new Date().toISOString(),
        };

        ctx.body = overview;
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async getContainerLogs(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const rawContainerId = getRequestParam(ctx, 'containerId');
      const rawTail = getRequestParam(ctx, 'tail');

      try {
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const endpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
        const containerId = assertValidContainerId(String(rawContainerId ?? ''));
        const tail = Math.min(1000, Math.max(10, Math.trunc(Number(rawTail) || 100)));
        const logs = await instance.client.getContainerLogs(endpointId, containerId, tail);
        ctx.body = {
          containerId,
          tail,
          logs,
          fetchedAt: new Date().toISOString(),
        };
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async listContainers(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const stackFilter = String(getRequestParam(ctx, 'stack') ?? '').trim();
      const serviceFilter = String(getRequestParam(ctx, 'service') ?? '').trim();
      const stateFilter = String(getRequestParam(ctx, 'containerState') ?? getRequestParam(ctx, 'state') ?? 'all')
        .trim()
        .toLowerCase();
      const networkFilter = String(getRequestParam(ctx, 'network') ?? '').trim();
      const imageFilter = String(getRequestParam(ctx, 'image') ?? '').trim();
      const volumeFilter = String(getRequestParam(ctx, 'volume') ?? '').trim();
      const search = String(getRequestParam(ctx, 'search') ?? '')
        .trim()
        .toLowerCase();
      const includeStatsParam = getRequestParam(ctx, 'includeStats');
      const includeStats = includeStatsParam !== false && includeStatsParam !== 'false';
      const rawPage = Number(getRequestParam(ctx, 'page') ?? 1);
      const rawPageSize = Number(getRequestParam(ctx, 'pageSize') ?? 15);
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.trunc(rawPage) : 1;
      const pageSize = Number.isFinite(rawPageSize) && rawPageSize >= 1 ? Math.min(100, Math.trunc(rawPageSize)) : 15;

      try {
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const hasSpecificEndpoint =
          rawEndpointId !== null &&
          typeof rawEndpointId !== 'undefined' &&
          String(rawEndpointId).trim() !== '' &&
          String(rawEndpointId).trim().toLowerCase() !== 'all';

        const [endpoints, stacks] = await Promise.all([
          instance.client.listEndpoints().catch(() => []),
          instance.client.listStacks().catch(() => []),
        ]);

        const stackMapByEndpoint = new Map<number, Map<string, number>>();
        for (const st of stacks) {
          const epMap = stackMapByEndpoint.get(st.endpointId) ?? new Map<string, number>();
          epMap.set(st.name.toLowerCase(), st.id);
          stackMapByEndpoint.set(st.endpointId, epMap);
        }

        let resolvedEndpointId: number | null = null;
        let allContainers: PortainerContainerSummary[] = [];

        if (hasSpecificEndpoint) {
          resolvedEndpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
          const epMeta = endpoints.find((ep) => ep.id === resolvedEndpointId);
          allContainers = await instance.client.listEndpointContainers(resolvedEndpointId, {
            endpointName: epMeta?.name,
            stackIdByLowerName: stackMapByEndpoint.get(resolvedEndpointId),
          });
        } else {
          if (endpoints.length === 0) {
            ctx.throw(400, ctx.t('No environments found on Portainer instance', { ns: PLUGIN_NAMESPACE }));
          }
          const perEndpoint = await Promise.all(
            endpoints.map((ep) =>
              instance.client
                .listEndpointContainers(ep.id, {
                  endpointName: ep.name,
                  stackIdByLowerName: stackMapByEndpoint.get(ep.id),
                })
                .catch((): PortainerContainerSummary[] => []),
            ),
          );
          allContainers = perEndpoint.flat();
        }

        const stackSet = new Set<string>();
        const serviceSet = new Set<string>();
        const stateSet = new Set<string>();
        const networkSet = new Set<string>();
        const imageSet = new Set<string>();
        const volumeSet = new Set<string>();

        let runningCount = 0;
        let stoppedCount = 0;
        let unhealthyCount = 0;

        for (const c of allContainers) {
          if (c.state === 'running') {
            runningCount += 1;
          } else {
            stoppedCount += 1;
          }
          if (!c.healthy && (c.state === 'running' || c.state === 'restarting' || c.state === 'dead')) {
            unhealthyCount += 1;
          }
          if (c.stackName) stackSet.add(c.stackName);
          if (c.service) serviceSet.add(c.service);
          if (c.state) stateSet.add(c.state);
          if (c.image) imageSet.add(c.image);
          for (const net of c.networks ?? []) {
            if (net.name) networkSet.add(net.name);
          }
          for (const m of c.mounts ?? []) {
            const label = m.name || m.source || m.destination;
            if (label) volumeSet.add(label);
          }
        }

        const filtered = allContainers.filter((c) => {
          if (stackFilter) {
            if (stackFilter === '__standalone__') {
              if (c.stackName) return false;
            } else if ((c.stackName ?? '').toLowerCase() !== stackFilter.toLowerCase()) {
              return false;
            }
          }
          if (serviceFilter && !(c.service ?? '').toLowerCase().includes(serviceFilter.toLowerCase())) {
            return false;
          }
          if (stateFilter && stateFilter !== 'all') {
            if (stateFilter === 'unhealthy') {
              if (c.healthy || (c.state !== 'running' && c.state !== 'restarting' && c.state !== 'dead')) {
                return false;
              }
            } else if (stateFilter === 'stopped') {
              if (c.state === 'running') return false;
            } else if (c.state !== stateFilter) {
              return false;
            }
          }
          if (networkFilter && !(c.networks ?? []).some((n) => n.name.toLowerCase() === networkFilter.toLowerCase())) {
            return false;
          }
          if (imageFilter && !c.image.toLowerCase().includes(imageFilter.toLowerCase())) {
            return false;
          }
          if (volumeFilter) {
            const volLower = volumeFilter.toLowerCase();
            const hasVol = (c.mounts ?? []).some(
              (m) =>
                (m.name && m.name.toLowerCase().includes(volLower)) ||
                (m.source && m.source.toLowerCase().includes(volLower)) ||
                m.destination.toLowerCase().includes(volLower),
            );
            if (!hasVol) return false;
          }
          if (search) {
            const matchesText =
              c.name.toLowerCase().includes(search) ||
              c.id.toLowerCase().includes(search) ||
              (c.fullId ?? '').toLowerCase().includes(search) ||
              (c.service ?? '').toLowerCase().includes(search) ||
              (c.stackName ?? '').toLowerCase().includes(search) ||
              (c.endpointName ?? '').toLowerCase().includes(search) ||
              c.image.toLowerCase().includes(search) ||
              c.status.toLowerCase().includes(search) ||
              (c.ports ?? []).some((p) => p.toLowerCase().includes(search)) ||
              (c.ipAddresses ?? []).some((ip) => ip.toLowerCase().includes(search)) ||
              (c.networks ?? []).some((n) => n.name.toLowerCase().includes(search)) ||
              (c.mounts ?? []).some(
                (m) =>
                  (m.name ?? '').toLowerCase().includes(search) ||
                  (m.source ?? '').toLowerCase().includes(search) ||
                  m.destination.toLowerCase().includes(search),
              );
            if (!matchesText) return false;
          }
          return true;
        });

        filtered.sort((a, b) => {
          const epDiff = (a.endpointId ?? 0) - (b.endpointId ?? 0);
          if (epDiff !== 0) return epDiff;
          const stackA = a.stackName ?? '\uffff';
          const stackB = b.stackName ?? '\uffff';
          if (stackA !== stackB) return stackA.localeCompare(stackB);
          return a.name.localeCompare(b.name);
        });

        const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
        const effectivePage = Math.min(page, totalPages);
        const startIdx = (effectivePage - 1) * pageSize;
        const pageSlice = filtered.slice(startIdx, startIdx + pageSize);

        const hydratedContainers = includeStats
          ? await mapWithConcurrency(pageSlice, 8, async (container) => {
              if (container.state !== 'running' || !container.endpointId) {
                return { ...container, stats: null };
              }
              const stats = await instance.client
                .getContainerLiveStats(container.endpointId, container.fullId || container.id)
                .catch(() => null);
              return { ...container, stats };
            })
          : pageSlice;

        const response: PortainerContainersListResponse = {
          instanceId: instance.id,
          instanceName: instance.name,
          endpointId: resolvedEndpointId,
          endpoints,
          containers: hydratedContainers,
          summary: {
            totalCount: allContainers.length,
            filteredCount: filtered.length,
            runningCount,
            stoppedCount,
            unhealthyCount,
          },
          filterOptions: {
            stacks: Array.from(stackSet).sort((a, b) => a.localeCompare(b)),
            services: Array.from(serviceSet).sort((a, b) => a.localeCompare(b)),
            states: Array.from(stateSet).sort((a, b) => a.localeCompare(b)),
            networks: Array.from(networkSet).sort((a, b) => a.localeCompare(b)),
            images: Array.from(imageSet).sort((a, b) => a.localeCompare(b)),
            volumes: Array.from(volumeSet).sort((a, b) => a.localeCompare(b)),
          },
          page: effectivePage,
          pageSize,
          sampledAt: new Date().toISOString(),
        };

        ctx.body = response;
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async controlContainer(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const rawContainerId = getRequestParam(ctx, 'containerId');
      const rawOperation = String(getRequestParam(ctx, 'operation') ?? '')
        .trim()
        .toLowerCase();
      const force = getRequestParam(ctx, 'force') === true || getRequestParam(ctx, 'force') === 'true';
      const removeVolumes =
        getRequestParam(ctx, 'removeVolumes') === true || getRequestParam(ctx, 'removeVolumes') === 'true';

      try {
        if (
          rawOperation !== 'start' &&
          rawOperation !== 'stop' &&
          rawOperation !== 'restart' &&
          rawOperation !== 'remove'
        ) {
          ctx.throw(400, ctx.t('Operation must be start, stop, restart, or remove', { ns: PLUGIN_NAMESPACE }));
        }
        const operation = rawOperation as ContainerControlOperation;
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const endpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
        const containerId = assertValidContainerId(String(rawContainerId ?? ''));

        if (operation === 'start') {
          await instance.client.startContainer(endpointId, containerId);
        } else if (operation === 'stop') {
          await instance.client.stopContainer(endpointId, containerId);
        } else if (operation === 'restart') {
          await instance.client.restartContainer(endpointId, containerId);
        } else {
          await instance.client.removeContainer(endpointId, containerId, { force, removeVolumes });
        }

        ctx.body = {
          ok: true,
          instanceId: instance.id,
          endpointId,
          containerId,
          operation,
        };
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async controlStack(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const rawStackId = getRequestParam(ctx, 'stackId');
      const operation = String(getRequestParam(ctx, 'operation') ?? '')
        .trim()
        .toLowerCase();

      try {
        if (operation !== 'start' && operation !== 'stop') {
          ctx.throw(400, ctx.t('Operation must be start or stop', { ns: PLUGIN_NAMESPACE }));
        }
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const endpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
        const stackId = assertPositiveInt(rawStackId as ID, 'Stack ID');

        const initial =
          operation === 'start'
            ? await instance.client.startStack(stackId, endpointId)
            : await instance.client.stopStack(stackId, endpointId);
        const settled = await instance.client.waitForStackSettlement(stackId, initial, { timeoutMs: 60_000 });

        ctx.body = {
          ok: true,
          stackId,
          endpointId,
          operation,
          status: Number(settled?.Status ?? (operation === 'start' ? 1 : 2)),
        };
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async listImages(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const rawPipelineId = getRequestParam(ctx, 'pipelineId');
      const rawUsage = String(getRequestParam(ctx, 'usageFilter') ?? 'all').trim();
      const usageFilter: ImageUsageFilter =
        rawUsage === 'unused' || rawUsage === 'in_use' || rawUsage === 'dangling' ? rawUsage : 'all';
      const repository = String(getRequestParam(ctx, 'repository') ?? '').trim();
      const tag = String(getRequestParam(ctx, 'tag') ?? '').trim();
      const containerService = String(getRequestParam(ctx, 'containerService') ?? '').trim();
      const search = String(getRequestParam(ctx, 'search') ?? '').trim();

      try {
        if (rawPipelineId !== null && typeof rawPipelineId !== 'undefined' && String(rawPipelineId).trim() !== '') {
          const pipelineId = assertPositiveInt(rawPipelineId as ID, 'Pipeline ID');
          const pipeline = await app.db
            .getRepository(PORTAINER_GIT_PIPELINES_COLLECTION)
            .findOne({ filterByTk: pipelineId });
          if (!pipeline) {
            ctx.throw(404, ctx.t('Git deploy pipeline was not found', { ns: PLUGIN_NAMESPACE }));
          }
          if (!(await canUserAccessGitRepository(ctx, Number(pipeline.get('gitRepositoryId'))))) {
            ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
          }

          const scope = await resolvePipelineImageScope(app, pipeline, {
            overrideInstanceId: instanceId ?? null,
            overrideEndpointId: (rawEndpointId as ID | undefined) ?? null,
          });
          const endpoints = await scope.instance.client.listEndpoints().catch(() => []);
          const epMeta = endpoints.find((ep) => ep.id === scope.endpointId);
          const rawImages = await scope.instance.client.listImages(scope.endpointId, {
            endpointName: epMeta?.name,
          });
          const pipelineImages = correlateAndFilterPipelineImages(rawImages, scope, { filterToPipeline: true });
          const summary = summarizeImages(pipelineImages);
          const filtered = filterImagesByQuery(pipelineImages, {
            usageFilter,
            repository,
            tag,
            containerService,
            search,
          });

          const response: PortainerImagesListResponse = {
            instanceId: scope.instance.id,
            instanceName: scope.instance.name,
            endpointId: scope.endpointId,
            endpoints,
            pipelineId,
            matchedRepositories: scope.matchedRepositories,
            images: filtered,
            summary,
            sampledAt: new Date().toISOString(),
          };
          ctx.body = response;
        } else {
          const instance = await resolvePortainerInstance(app, instanceId ?? null);
          const hasSpecificEndpoint =
            rawEndpointId !== null &&
            typeof rawEndpointId !== 'undefined' &&
            String(rawEndpointId).trim() !== '' &&
            String(rawEndpointId).trim().toLowerCase() !== 'all';

          let resolvedEndpointId: number | null = null;
          let rawImages: PortainerImageSummary[] = [];
          const endpoints = await instance.client.listEndpoints().catch(() => []);

          if (hasSpecificEndpoint) {
            resolvedEndpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
            const epMeta = endpoints.find((ep) => ep.id === resolvedEndpointId);
            rawImages = await instance.client.listImages(resolvedEndpointId, { endpointName: epMeta?.name });
          } else {
            if (endpoints.length === 0) {
              ctx.throw(400, ctx.t('No environments found on Portainer instance', { ns: PLUGIN_NAMESPACE }));
            }
            const perEndpoint = await Promise.all(
              endpoints.map((ep) =>
                instance.client.listImages(ep.id, { endpointName: ep.name }).catch((): PortainerImageSummary[] => []),
              ),
            );
            rawImages = perEndpoint.flat().sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
            resolvedEndpointId = endpoints.length === 1 ? endpoints[0].id : null;
          }

          const summary = summarizeImages(rawImages);
          const filtered = filterImagesByQuery(rawImages, {
            usageFilter,
            repository,
            tag,
            containerService,
            search,
          });

          const response: PortainerImagesListResponse = {
            instanceId: instance.id,
            instanceName: instance.name,
            endpointId: resolvedEndpointId,
            endpoints,
            pipelineId: null,
            images: filtered,
            summary,
            sampledAt: new Date().toISOString(),
          };
          ctx.body = response;
        }
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async retagImage(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const rawImageId = getRequestParam(ctx, 'imageId') ?? getRequestParam(ctx, 'sourceRef');
      const rawRepository = getRequestParam(ctx, 'repository');
      const rawTag = getRequestParam(ctx, 'tag');
      const rawRemoveSourceTag = getRequestParam(ctx, 'removeSourceTag');

      try {
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const endpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
        const sourceRef = assertValidImageRefOrId(String(rawImageId ?? ''));
        const repository = assertValidDockerRepository(String(rawRepository ?? ''));
        const tag = assertValidDockerTag(String(rawTag ?? ''));
        const newRef = `${repository}:${tag}`;

        await instance.client.tagImage(endpointId, sourceRef, repository, tag);

        let removedSourceTag: string | null = null;
        if (typeof rawRemoveSourceTag === 'string' && rawRemoveSourceTag.trim()) {
          const cleanOld = assertValidImageRefOrId(rawRemoveSourceTag);
          if (cleanOld !== newRef && cleanOld.includes(':')) {
            await instance.client.removeImage(endpointId, cleanOld, { force: false, noprune: true });
            removedSourceTag = cleanOld;
          }
        }

        ctx.body = {
          ok: true,
          instanceId: instance.id,
          endpointId,
          newRef,
          removedSourceTag,
        };
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async deleteImage(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const rawTargetRef = getRequestParam(ctx, 'targetRef') ?? getRequestParam(ctx, 'imageId');
      const force = getRequestParam(ctx, 'force') === true || getRequestParam(ctx, 'force') === 'true';

      try {
        const instance = await resolvePortainerInstance(app, instanceId ?? null);
        const endpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
        const targetRef = assertValidImageRefOrId(String(rawTargetRef ?? ''));

        let effectiveForce = force;
        if (!force) {
          const currentImages = await instance.client.listImages(endpointId);
          const matched = currentImages.find(
            (img) => img.id === targetRef || img.shortId === targetRef || img.repoTags.includes(targetRef),
          );
          const targetsByImageId = matched && (matched.id === targetRef || matched.shortId === targetRef);
          const wouldDeleteUnderlying = matched && (targetsByImageId || matched.repoTags.length <= 1);
          if (matched?.inUse && wouldDeleteUnderlying) {
            ctx.throw(409, ctx.t('Cannot delete an image currently in use by a container', { ns: PLUGIN_NAMESPACE }));
          }
          if (matched && !matched.inUse && targetsByImageId && matched.repoTags.length > 1) {
            effectiveForce = true;
          }
        }

        const deleted = await instance.client.removeImage(endpointId, targetRef, {
          force: effectiveForce,
          noprune: false,
        });
        ctx.body = {
          ok: true,
          instanceId: instance.id,
          endpointId,
          targetRef,
          deleted,
        };
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },

    async cleanupImages(ctx: Context, next: Next) {
      const instanceId = getRequestParam(ctx, 'instanceId') as ID | undefined;
      const rawEndpointId = getRequestParam(ctx, 'endpointId');
      const rawPipelineId = getRequestParam(ctx, 'pipelineId');
      const rawRepoFilter = getRequestParam(ctx, 'repositoryFilter');
      const rawKeep = getRequestParam(ctx, 'keepLatestCount');
      const rawMaxAge = getRequestParam(ctx, 'maxAgeDays');
      const rawProtected = getRequestParam(ctx, 'protectedTags');
      const rawDangling = getRequestParam(ctx, 'removeDangling');
      const rawBuildCache = getRequestParam(ctx, 'pruneBuildCache');
      const rawDryRun = getRequestParam(ctx, 'dryRun');
      const dryRun = rawDryRun !== false && rawDryRun !== 'false';

      try {
        if (rawPipelineId !== null && typeof rawPipelineId !== 'undefined' && String(rawPipelineId).trim() !== '') {
          const pipelineId = assertPositiveInt(rawPipelineId as ID, 'Pipeline ID');
          const pipeline = await app.db
            .getRepository(PORTAINER_GIT_PIPELINES_COLLECTION)
            .findOne({ filterByTk: pipelineId });
          if (!pipeline) {
            ctx.throw(404, ctx.t('Git deploy pipeline was not found', { ns: PLUGIN_NAMESPACE }));
          }
          if (!(await canUserAccessGitRepository(ctx, Number(pipeline.get('gitRepositoryId'))))) {
            ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
          }

          const scope = await resolvePipelineImageScope(app, pipeline, {
            overrideInstanceId: instanceId ?? null,
            overrideEndpointId: (rawEndpointId as ID | undefined) ?? null,
          });
          const explicitFilter =
            typeof rawRepoFilter === 'string' && rawRepoFilter.trim()
              ? parsePatternList(rawRepoFilter)
              : scope.matchedRepositories;
          const skipTaggedImages = explicitFilter.length === 0;

          ctx.body = await evaluateAndCleanupImages({
            client: scope.instance.client,
            instanceId: scope.instance.id,
            endpointId: scope.endpointId,
            repositoryPatterns: explicitFilter,
            skipTaggedImages,
            keepLatestCount: clampImageKeepCount(
              typeof rawKeep !== 'undefined' ? rawKeep : pipeline.get('imageKeepCount'),
              DEFAULT_IMAGE_KEEP_COUNT,
            ),
            maxAgeDays: clampImageMaxAgeDays(
              typeof rawMaxAge !== 'undefined' ? rawMaxAge : pipeline.get('imageMaxAgeDays'),
              DEFAULT_IMAGE_MAX_AGE_DAYS,
            ),
            protectedTags:
              typeof rawProtected === 'string'
                ? rawProtected
                : (pipeline.get('imageProtectedTags') as string | null) ?? DEFAULT_PROTECTED_IMAGE_TAGS,
            extraProtectedTags: scope.protectedRunTags,
            extraProtectedImageIds: scope.protectedImageIds,
            removeDangling:
              typeof rawDangling !== 'undefined'
                ? rawDangling !== false && rawDangling !== 'false'
                : pipeline.get('imagePruneDangling') !== false,
            pruneBuildCache:
              typeof rawBuildCache !== 'undefined'
                ? Boolean(rawBuildCache && rawBuildCache !== 'false')
                : Boolean(pipeline.get('imagePruneBuildCache')),
            dryRun,
          });
        } else {
          const instance = await resolvePortainerInstance(app, instanceId ?? null);
          const endpointId = assertPositiveInt(rawEndpointId as ID, 'Environment (Endpoint) ID');
          const repositoryPatterns = typeof rawRepoFilter === 'string' ? parsePatternList(rawRepoFilter) : [];
          const ciProtected = await collectCiProtectedImageRefs(app);

          ctx.body = await evaluateAndCleanupImages({
            client: instance.client,
            instanceId: instance.id,
            endpointId,
            repositoryPatterns,
            keepLatestCount: clampImageKeepCount(rawKeep, DEFAULT_IMAGE_KEEP_COUNT),
            maxAgeDays: clampImageMaxAgeDays(rawMaxAge, DEFAULT_IMAGE_MAX_AGE_DAYS),
            protectedTags: typeof rawProtected === 'string' ? rawProtected : DEFAULT_PROTECTED_IMAGE_TAGS,
            extraProtectedTags: ciProtected.protectedTags,
            extraProtectedImageIds: ciProtected.protectedImageIds,
            removeDangling: rawDangling !== false && rawDangling !== 'false',
            pruneBuildCache: Boolean(rawBuildCache && rawBuildCache !== 'false'),
            dryRun,
          });
        }
      } catch (error) {
        sendPortainerError(ctx, error);
      }
      await next();
    },
  };
}
