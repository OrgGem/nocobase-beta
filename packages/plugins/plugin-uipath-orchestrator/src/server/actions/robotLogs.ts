/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createCorrelationActions } from './correlations';
import {
  buildContainsFilter,
  buildGuidEqualsFilter,
  combineODataFilters,
  escapeODataString,
  odataString,
  queueLookupFilter,
  uniqueStrings,
} from '../utils/odata';
/**
 * Robot Logs actions
 *
 * - list:   GET /odata/RobotLogs
 * - search: OData / Elasticsearch search and queue-item correlation lookup
 * - count:  GET /odata/RobotLogs/$count (with $filter)
 */

import type { Context, Next } from '@nocobase/actions';
import type { PluginUiPathOrchestratorServer } from '../plugin';
import { handleError, extractFolderContext, extractODataFilter } from './shared';
import { Agent, fetch as undiciFetch } from 'undici';
import { UiPathCorrelationService } from '../services/UiPathCorrelationService';

const DEFAULT_ES_INDEX = 'default-robotlogs-*';
const ES_TIMEOUT_MS = 15_000;

type EsConfig = {
  nodes: string[];
  index: string;
  username?: string;
  password?: string;
  ignoreSsl?: boolean;
};

type EsLogSource = Record<string, unknown>;

function buildJobKeyFilter(jobKeys: string[]): string {
  return jobKeys
    .map((key) => buildGuidEqualsFilter('JobKey', key))
    .filter((clause): clause is string => Boolean(clause))
    .join(' or ');
}

function parseLogLevels(value: unknown): string[] {
  const rawList = Array.isArray(value)
    ? value.map((item) => String(item ?? ''))
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return uniqueStrings(rawList.map((item) => item.trim()).filter(Boolean));
}

function buildLevelODataFilter(levels: string[]): string | undefined {
  if (!levels.length) return undefined;
  if (levels.length === 1) return `Level eq ${odataString(levels[0])}`;
  return `(${levels.map((lvl) => `Level eq ${odataString(lvl)}`).join(' or ')})`;
}

function sanitizeEsIndex(rawIndex?: string): string {
  const index = (rawIndex || DEFAULT_ES_INDEX).trim();
  if (!index || index.includes('..') || /[?#\s\\]/.test(index)) {
    throw new Error('Invalid Elasticsearch index name');
  }
  return index;
}

function parseEsNodes(value: unknown): string[] {
  if (!value || typeof value !== 'string') {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()));
    }
  } catch {
    // Fallback to comma/newline separated nodes.
  }

  return value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function resolveEsConfig(plugin: PluginUiPathOrchestratorServer, instanceId: number): Promise<EsConfig | null> {
  const repo = plugin.db.getRepository('uipathInstances');
  const instance = await repo.findOne({ filter: { id: instanceId } });
  if (!instance?.get('esEnabled')) {
    return null;
  }

  const nodes = parseEsNodes(instance.get('esNodes'));
  if (!nodes.length) {
    return null;
  }

  return {
    nodes,
    index: sanitizeEsIndex(instance.get('esIndex') as string | undefined),
    username: instance.get('esUsername') as string,
    password: instance.get('esPassword') as string,
    ignoreSsl: Boolean(instance.get('ignoreSsl')),
  };
}

function addExactFieldFilter(filters: unknown[], fields: string[], value: unknown) {
  if (value === undefined || value === null || value === '') {
    return;
  }

  filters.push({
    bool: {
      should: fields.map((field) => ({ term: { [field]: String(value) } })),
      minimum_should_match: 1,
    },
  });
}

function buildEsSearchBody(params: Record<string, any>) {
  const filters: unknown[] = [];
  const must: unknown[] = [];
  const top = Number(params.top || 100);
  const skip = Math.max(0, Number(params.skip) || 0);

  addExactFieldFilter(filters, ['organizationUnitId', 'OrganizationUnitId'], params.folderId);
  const levels = parseLogLevels(params.level);
  if (levels.length === 1) {
    addExactFieldFilter(filters, ['Level.keyword', 'level.keyword', 'Level', 'level'], levels[0]);
  } else if (levels.length > 1) {
    filters.push({
      bool: {
        should: ['Level.keyword', 'level.keyword', 'Level', 'level'].map((field) => ({
          terms: { [field]: levels },
        })),
        minimum_should_match: 1,
      },
    });
  }
  addExactFieldFilter(filters, ['JobKey.keyword', 'jobKey.keyword', 'job_key.keyword', 'JobKey'], params.jobKey);

  const messageTerms = [params.message, params.queueItem, params.queueItemId]
    .map((item) => (item === undefined || item === null ? '' : String(item).trim()))
    .filter(Boolean);

  for (const term of messageTerms) {
    must.push({
      multi_match: {
        query: term,
        fields: [
          'Message',
          'message',
          'JobKey',
          'jobKey',
          'QueueItemId',
          'queueItemId',
          'QueueItemKey',
          'queueItemKey',
          'Reference',
          'reference',
        ],
        lenient: true,
      },
    });
  }

  return {
    from: skip,
    size: Number.isFinite(top) ? top : 100,
    query: {
      bool: {
        filter: filters,
        must,
      },
    },
    sort: [{ TimeStamp: { order: 'desc', unmapped_type: 'date' } }],
  };
}

function firstValue(source: EsLogSource, keys: string[]) {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== '') {
      return value;
    }
  }
  return undefined;
}

async function searchEsLogs(plugin: PluginUiPathOrchestratorServer, config: EsConfig, params: Record<string, unknown>) {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  if (config.username || config.password) {
    headers.Authorization = `Basic ${Buffer.from(`${config.username || ''}:${config.password || ''}`).toString(
      'base64',
    )}`;
  }

  const requestBody = JSON.stringify(buildEsSearchBody(params));
  const dispatcher = config.ignoreSsl ? new Agent({ connect: { rejectUnauthorized: false } }) : undefined;
  let lastError: unknown;
  let response: Awaited<ReturnType<typeof undiciFetch>> | null = null;

  try {
    for (const rawNode of config.nodes) {
      const node = rawNode.replace(/\/+$/, '');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ES_TIMEOUT_MS);
      try {
        const res = await undiciFetch(`${node}/${config.index}/_search`, {
          method: 'POST',
          headers,
          body: requestBody,
          signal: controller.signal,
          ...(dispatcher ? { dispatcher } : {}),
        });
        if (res.ok) {
          response = res;
          break;
        }
        const text = await res.text().catch(() => '');
        lastError = new Error(`Elasticsearch log search error ${res.status}: ${text}`);
      } catch (err) {
        lastError = err;
      } finally {
        clearTimeout(timer);
      }
    }

    if (!response) {
      throw lastError instanceof Error ? lastError : new Error('Elasticsearch log search failed');
    }

    const body = (await response.json()) as {
      hits?: { hits?: Array<{ _id?: string; _source?: EsLogSource }>; total?: number | { value?: number } };
    };
    const hits = Array.isArray(body?.hits?.hits) ? body.hits.hits : [];
    const rows = hits.map((hit) => {
      const source = (hit._source || {}) as EsLogSource;
      const machineName = firstValue(source, ['HostMachineName', 'MachineName', 'machineName', 'machine_name']);
      return {
        ...source,
        Id: firstValue(source, ['Id', 'id']) || hit._id,
        Level: firstValue(source, ['Level', 'level']),
        TimeStamp: firstValue(source, ['TimeStamp', 'timeStamp', 'timestamp', '@timestamp']),
        ProcessName: firstValue(source, ['ProcessName', 'processName', 'process_name']),
        RobotName: firstValue(source, ['RobotName', 'robotName', 'robot_name']),
        HostMachineName: machineName,
        MachineName: machineName,
        Message: firstValue(source, ['Message', 'message']),
        JobKey: firstValue(source, ['JobKey', 'jobKey', 'job_key']),
      };
    });
    const total = typeof body?.hits?.total === 'number' ? body.hits.total : body?.hits?.total?.value;

    plugin.app.logger.debug(`[plugin-uipath] Robot logs loaded from Elasticsearch: ${rows.length}`);

    return {
      data: rows,
      count: total,
      jobKeys: uniqueStrings(rows.map((row) => (typeof row.JobKey === 'string' ? row.JobKey : undefined))),
    };
  } finally {
    if (dispatcher) {
      await dispatcher.close().catch(() => {});
    }
  }
}

export function createRobotLogActions(plugin: PluginUiPathOrchestratorServer) {
  return {
    list: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);
        const query = extractODataFilter(ctx.action.params);

        // Default: newest first
        if (!query.$orderby) query.$orderby = 'TimeStamp desc';

        const data = await client.get('/odata/RobotLogs', { query, folder });
        ctx.body = {
          data: data.value || data,
          count: data['@odata.count'],
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    search: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, jobKey, message, queueItem, queueItemId, level } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);
        const query = extractODataFilter(ctx.action.params);
        const lookup = String(queueItemId || queueItem || '').trim();
        if (lookup) {
          let id = lookup;
          if (!/^\d+$/.test(id)) {
            const result = await client.get('/odata/QueueItems', {
              query: { $top: 2, $filter: queueLookupFilter(lookup) },
              folder,
            });
            const items = Array.isArray(result.value) ? result.value : [];
            if (items.length !== 1) {
              ctx.body = {
                data: [],
                count: 0,
                diagnostics: items.length ? ['Multiple queue items match. Search by item ID.'] : [],
              };
              await next();
              return;
            }
            id = String(items[0].Id);
          }
          const filters = [query.$filter];
          const levelClause = buildLevelODataFilter(parseLogLevels(level));
          if (levelClause) filters.push(levelClause);
          if (jobKey) filters.push(buildGuidEqualsFilter('JobKey', String(jobKey)));
          if (message) filters.push(buildContainsFilter('Message', String(message)));
          const combinedFilter = combineODataFilters(filters);
          const result = await new UiPathCorrelationService(client, plugin.app.logger).fromQueueItem({
            queueItemId: id,
            folder,
            logFilter: combinedFilter || undefined,
          });
          const rows = result.logs;
          if (query.$orderby !== 'TimeStamp asc') rows.reverse();
          const diagnostics = [...result.diagnostics];
          if (Object.values(result.limits).some((status) => status.failed || status.truncated))
            diagnostics.push('Trace results are incomplete.');
          ctx.body = {
            data: rows.slice(query.$skip || 0, (query.$skip || 0) + query.$top),
            count: rows.length,
            jobKeys: uniqueStrings(rows.map((row) => String(row.JobKey || ''))),
            diagnostics,
          };
          await next();
          return;
        }
        const esFolderId = folder ? folder.folderId : client.getConfig().defaultFolderId;
        const esConfig = !ctx.action.params.filter ? await resolveEsConfig(plugin, client.getConfig().id) : null;
        if (esConfig) {
          try {
            ctx.body = await searchEsLogs(plugin, esConfig, { ...ctx.action.params, folderId: esFolderId });
            await next();
            return;
          } catch (error) {
            plugin.app.logger.warn('Elasticsearch search failed. Using Orchestrator logs. ' + String(error));
          }
        }
        if (!query.$orderby) query.$orderby = 'TimeStamp desc';

        const filterParts: string[] = [];
        const levelClause = buildLevelODataFilter(parseLogLevels(level));
        if (levelClause) filterParts.push(levelClause);
        if (jobKey) {
          const jobKeyClause = buildJobKeyFilter([String(jobKey).trim()]);
          if (jobKeyClause) filterParts.push(`(${jobKeyClause})`);
        }
        if (message) {
          filterParts.push(`contains(Message, '${escapeODataString(String(message).trim())}')`);
        }

        if (ctx.action.params.filter) filterParts.push(`(${ctx.action.params.filter})`);
        query.$filter = filterParts.join(' and ') || query.$filter;

        const data = await client.get('/odata/RobotLogs', { query, folder });
        const rows = Array.isArray(data?.value) ? data.value : Array.isArray(data) ? data : [];
        ctx.body = {
          data: rows,
          count: data['@odata.count'],
          jobKeys: uniqueStrings(
            rows.map((row: Record<string, unknown>) => (typeof row?.JobKey === 'string' ? row.JobKey : undefined)),
          ),
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    count: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params;
        const client = await plugin.getApiClient(instanceId);
        const folder = extractFolderContext(ctx.action.params);

        // Build filter for count — e.g., errors in last 24h
        const { filter: odataFilter } = ctx.action.params;
        const query: Record<string, any> = {};
        if (odataFilter) query.$filter = odataFilter;

        const data = await client.get('/odata/RobotLogs/$count', { query, folder });
        ctx.body = { count: typeof data === 'number' ? data : Number(data) || 0 };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    traceQueueItem: createCorrelationActions(plugin).fromLog,
  };
}
