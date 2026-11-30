/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Client, type ClientOptions } from '@elastic/elasticsearch';
import type { Application } from '@nocobase/server';
import type { EsConnectionSummary, EsFieldCapability } from '../../shared/types';

export interface EsSearchCallOptions {
  pitId?: string;
  keepAlive?: string;
}

export interface EsReadOnlyClient {
  readIndices(indexPattern?: string): Promise<string[]>;
  inspectFields(indexPattern: string): Promise<EsFieldCapability[]>;
  openPit(indexPattern: string, keepAlive?: string): Promise<string | null>;
  closePit(pitId: string): Promise<void>;
  search(indexPattern: string, body: Record<string, unknown>, options?: EsSearchCallOptions): Promise<unknown>;
}

interface RawEsClientLike {
  cat?: {
    indices: (params: { index: string; format: 'json'; h: 'index' }) => Promise<unknown>;
  };
  fieldCaps?: (params: { index: string; fields: string }) => Promise<unknown>;
  indices?: {
    getMapping: (params: { index: string }) => Promise<unknown>;
  };
  openPointInTime?: (params: { index: string; keep_alive: string }) => Promise<unknown>;
  closePointInTime?: (params: { id: string }) => Promise<unknown>;
  search: (params: { index?: string; body?: Record<string, unknown>; [key: string]: unknown }) => Promise<unknown>;
  close?: () => Promise<void>;
}

interface DataSourceConnectionOptions {
  nodes?: string;
  username?: string;
  password?: string;
  apiKey?: string;
  indexPattern?: string;
  rejectUnauthorized?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRawEsClientLike(value: unknown): value is RawEsClientLike {
  return isRecord(value) && typeof value.search === 'function';
}

function normaliseApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes(':')) {
    return Buffer.from(trimmed).toString('base64');
  }
  return trimmed;
}

function extractConnectionOptions(raw: unknown): DataSourceConnectionOptions {
  if (!isRecord(raw)) return {};
  if (typeof raw.nodes === 'string') return raw as DataSourceConnectionOptions;
  if (isRecord(raw.options)) return raw.options as DataSourceConnectionOptions;
  return raw as DataSourceConnectionOptions;
}

function buildEsClientOptions(opts: DataSourceConnectionOptions): ClientOptions {
  const nodes = (opts.nodes || 'http://localhost:9200')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const clientOpts: ClientOptions = {
    nodes,
    requestTimeout: 20000,
  };
  if (opts.apiKey) {
    clientOpts.auth = { apiKey: normaliseApiKey(opts.apiKey) };
  } else if (opts.username) {
    clientOpts.auth = {
      username: opts.username,
      password: opts.password || '',
    };
  }
  if (opts.rejectUnauthorized === false) {
    clientOpts.tls = { rejectUnauthorized: false };
  }
  return clientOpts;
}

function assertSafeIndexPattern(indexPattern: string): string {
  const clean = indexPattern.trim();
  if (!clean) {
    throw new Error('Index pattern is required');
  }
  if (clean.includes('/') || clean.includes('..') || clean.includes('?') || clean.includes('#')) {
    throw new Error('Invalid index pattern');
  }
  const segments = clean
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) {
    throw new Error('Index pattern is required');
  }
  if (segments.some((seg) => seg.startsWith('.') && seg !== '.*')) {
    throw new Error('System dot-indices cannot be queried in reports');
  }
  return segments.join(',');
}

const AGGREGATABLE_ES_TYPES = new Set([
  'keyword',
  'constant_keyword',
  'wildcard',
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'half_float',
  'scaled_float',
  'unsigned_long',
  'boolean',
  'date',
  'date_nanos',
  'ip',
]);

function flattenMappingProperties(
  properties: Record<string, unknown>,
  prefix = '',
  out: Map<string, EsFieldCapability> = new Map(),
): Map<string, EsFieldCapability> {
  for (const [name, rawDef] of Object.entries(properties)) {
    if (!isRecord(rawDef)) continue;
    const fullPath = prefix ? `${prefix}.${name}` : name;
    const esType = typeof rawDef.type === 'string' ? rawDef.type : undefined;

    if (esType) {
      const aggregatable = AGGREGATABLE_ES_TYPES.has(esType);
      out.set(fullPath, {
        name: fullPath,
        type: esType,
        searchable: esType !== 'binary',
        aggregatable,
      });
    }

    if (isRecord(rawDef.fields)) {
      for (const [subName, rawSub] of Object.entries(rawDef.fields)) {
        if (!isRecord(rawSub)) continue;
        const subType = typeof rawSub.type === 'string' ? rawSub.type : 'keyword';
        const subPath = `${fullPath}.${subName}`;
        out.set(subPath, {
          name: subPath,
          type: subType,
          searchable: true,
          aggregatable: AGGREGATABLE_ES_TYPES.has(subType),
          isSubfield: true,
        });
      }
    }

    if (isRecord(rawDef.properties)) {
      flattenMappingProperties(rawDef.properties, fullPath, out);
    }
  }
  return out;
}

export function normalizeFieldCapabilitiesResponse(rawFieldCaps: unknown): EsFieldCapability[] {
  const root = isRecord(rawFieldCaps) && isRecord(rawFieldCaps.fields) ? rawFieldCaps.fields : {};
  const map = new Map<string, EsFieldCapability>();

  for (const [fieldName, typeBuckets] of Object.entries(root)) {
    if (fieldName.startsWith('_') && fieldName !== '_id' && fieldName !== '_index') {
      continue;
    }
    if (!isRecord(typeBuckets)) continue;

    let chosenType = 'string';
    let searchable = false;
    let aggregatable = false;

    for (const [typeName, rawCap] of Object.entries(typeBuckets)) {
      if (!isRecord(rawCap)) continue;
      chosenType = typeName;
      if (rawCap.searchable === true) searchable = true;
      if (rawCap.aggregatable === true) aggregatable = true;
    }

    map.set(fieldName, {
      name: fieldName,
      type: chosenType,
      searchable,
      aggregatable,
    });
  }

  return linkKeywordSubfields(map);
}

function linkKeywordSubfields(map: Map<string, EsFieldCapability>): EsFieldCapability[] {
  for (const [name, cap] of map.entries()) {
    const keywordCandidate = `${name}.keyword`;
    const sub = map.get(keywordCandidate);
    if (sub && sub.aggregatable) {
      cap.keywordSubfield = keywordCandidate;
      sub.isSubfield = true;
    }
  }

  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function wrapEsClient(rawClient: RawEsClientLike): EsReadOnlyClient {
  return {
    async readIndices(indexPattern = '*'): Promise<string[]> {
      const safePattern = indexPattern.trim() || '*';
      if (!rawClient.cat?.indices) {
        return [];
      }
      const response = await rawClient.cat.indices({
        index: safePattern,
        format: 'json',
        h: 'index',
      });
      const unwrapped = isRecord(response) && Array.isArray(response.body) ? response.body : response;
      if (!Array.isArray(unwrapped)) return [];
      return unwrapped
        .map((row) => (isRecord(row) && typeof row.index === 'string' ? row.index.trim() : ''))
        .filter((idx) => Boolean(idx) && !idx.startsWith('.'))
        .sort((a, b) => a.localeCompare(b));
    },

    async inspectFields(indexPattern: string): Promise<EsFieldCapability[]> {
      const safePattern = assertSafeIndexPattern(indexPattern);
      if (rawClient.fieldCaps) {
        const raw = await rawClient.fieldCaps({
          index: safePattern,
          fields: '*',
        });
        const unwrapped = isRecord(raw) && isRecord(raw.body) ? raw.body : raw;
        const parsed = normalizeFieldCapabilitiesResponse(unwrapped);
        if (parsed.length > 0) {
          return parsed;
        }
      }

      if (rawClient.indices?.getMapping) {
        const rawMapping = await rawClient.indices.getMapping({ index: safePattern });
        const unwrapped = isRecord(rawMapping) && isRecord(rawMapping.body) ? rawMapping.body : rawMapping;
        if (isRecord(unwrapped)) {
          const merged = new Map<string, EsFieldCapability>();
          for (const indexEntry of Object.values(unwrapped)) {
            if (!isRecord(indexEntry)) continue;
            const mappings = isRecord(indexEntry.mappings) ? indexEntry.mappings : undefined;
            const props = mappings && isRecord(mappings.properties) ? mappings.properties : undefined;
            if (props) {
              flattenMappingProperties(props, '', merged);
            }
          }
          return linkKeywordSubfields(merged);
        }
      }

      return [];
    },

    async openPit(indexPattern: string, keepAlive = '1m'): Promise<string | null> {
      const safePattern = assertSafeIndexPattern(indexPattern);
      if (typeof rawClient.openPointInTime !== 'function') {
        return null;
      }
      try {
        const raw = await rawClient.openPointInTime({
          index: safePattern,
          keep_alive: keepAlive,
        });
        const unwrapped = isRecord(raw) && isRecord(raw.body) ? raw.body : raw;
        return isRecord(unwrapped) && typeof unwrapped.id === 'string' && unwrapped.id ? unwrapped.id : null;
      } catch {
        // Gracefully degrade when cluster/role/OpenSearch does not support _pit.
        return null;
      }
    },

    async closePit(pitId: string): Promise<void> {
      if (!pitId || typeof rawClient.closePointInTime !== 'function') {
        return;
      }
      try {
        await rawClient.closePointInTime({ id: pitId });
      } catch {
        // Ignore already-expired PIT cleanup errors.
      }
    },

    async search(indexPattern: string, body: Record<string, unknown>, options?: EsSearchCallOptions): Promise<unknown> {
      if (options?.pitId) {
        const response = await rawClient.search({
          ...body,
          pit: {
            id: options.pitId,
            keep_alive: options.keepAlive ?? '1m',
          },
        });
        return isRecord(response) && isRecord(response.body) ? response.body : response;
      }
      const safePattern = assertSafeIndexPattern(indexPattern);
      // Elasticsearch v8 client accepts top-level search params (`{ index, ...body }`).
      const response = await rawClient.search({
        index: safePattern,
        ...body,
      });
      return isRecord(response) && isRecord(response.body) ? response.body : response;
    },
  };
}

export class ElasticsearchConnectionService {
  private readonly fallbackClients = new Map<string, Client>();

  constructor(private readonly app: Application) {}

  async close(): Promise<void> {
    const clients = Array.from(this.fallbackClients.values());
    this.fallbackClients.clear();
    await Promise.allSettled(clients.map((client) => client.close()));
  }

  /**
   * Discover all Elasticsearch data sources configured via `plugin-data-source-elasticsearch`
   * without leaking sensitive credentials (`password`, `apiKey`).
   */
  async listConnections(): Promise<EsConnectionSummary[]> {
    const byKey = new Map<string, EsConnectionSummary>();

    const dsManager = this.app.dataSourceManager as unknown as {
      dataSources?: Map<string, unknown>;
    };

    if (dsManager?.dataSources instanceof Map) {
      for (const [key, ds] of dsManager.dataSources.entries()) {
        if (!isRecord(ds)) continue;
        const cm = isRecord(ds.collectionManager) ? ds.collectionManager : undefined;
        const pubOpts = typeof ds.publicOptions === 'function' ? ds.publicOptions() : undefined;
        const opts = extractConnectionOptions(pubOpts ?? ds.options);
        const isEs = isRawEsClientLike(cm?.esClient) || ds.constructor?.name === 'ElasticsearchDataSource';
        if (!isEs) continue;

        byKey.set(key, {
          key,
          displayName: typeof ds.displayName === 'string' && ds.displayName ? ds.displayName : key,
          status: 'loaded',
          ...(typeof opts.indexPattern === 'string' ? { indexPattern: opts.indexPattern } : {}),
          ...(typeof opts.nodes === 'string' ? { nodes: opts.nodes } : {}),
        });
      }
    }

    try {
      const repo = this.app.db.getRepository('dataSources');
      if (repo) {
        const rows = await repo.find({
          filter: { type: 'elasticsearch' },
        });
        for (const row of rows) {
          const plain = typeof row?.toJSON === 'function' ? row.toJSON() : row;
          if (!isRecord(plain) || typeof plain.key !== 'string' || !plain.key.trim()) continue;
          const key = plain.key.trim();
          const opts = extractConnectionOptions(plain.options);
          const existing = byKey.get(key);
          byKey.set(key, {
            key,
            displayName:
              typeof plain.displayName === 'string' && plain.displayName.trim()
                ? plain.displayName.trim()
                : existing?.displayName ?? key,
            status: typeof plain.status === 'string' ? plain.status : existing?.status ?? 'configured',
            ...(typeof opts.indexPattern === 'string'
              ? { indexPattern: opts.indexPattern }
              : existing?.indexPattern
                ? { indexPattern: existing.indexPattern }
                : {}),
            ...(typeof opts.nodes === 'string'
              ? { nodes: opts.nodes }
              : existing?.nodes
                ? { nodes: existing.nodes }
                : {}),
          });
        }
      }
    } catch {
      // `dataSources` table may not exist in lightweight unit test setups without plugin-data-source-manager.
    }

    return Array.from(byKey.values()).sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async getClient(dataSourceKey: string): Promise<EsReadOnlyClient> {
    const cleanKey = dataSourceKey.trim();
    if (!cleanKey) {
      throw new Error('Elasticsearch dataSourceKey is required');
    }

    const liveDs = this.app.dataSourceManager?.get(cleanKey) as unknown;
    if (
      isRecord(liveDs) &&
      isRecord(liveDs.collectionManager) &&
      isRawEsClientLike(liveDs.collectionManager.esClient)
    ) {
      return wrapEsClient(liveDs.collectionManager.esClient);
    }

    const cached = this.fallbackClients.get(cleanKey);
    if (cached) {
      return wrapEsClient(cached as unknown as RawEsClientLike);
    }

    const repo = this.app.db.getRepository('dataSources');
    const record = repo
      ? await repo.findOne({
          filter: { key: cleanKey, type: 'elasticsearch' },
        })
      : null;

    if (!record) {
      throw new Error(`Elasticsearch data source "${cleanKey}" was not found or is not loaded`);
    }

    const plain = typeof record.toJSON === 'function' ? record.toJSON() : record;
    const opts = extractConnectionOptions(isRecord(plain) ? plain.options : undefined);
    if (!opts.nodes) {
      throw new Error(`Elasticsearch data source "${cleanKey}" has no configured nodes`);
    }

    const client = new Client(buildEsClientOptions(opts));
    this.fallbackClients.set(cleanKey, client);
    return wrapEsClient(client as unknown as RawEsClientLike);
  }
}
