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
import type { EsConnectionHealthResult, EsConnectionSummary, EsFieldCapability } from '../../shared/types';

export interface EsSearchCallOptions {
  pitId?: string;
  keepAlive?: string;
}

export interface EsReadOnlyClient {
  testConnection(indexPattern?: string): Promise<EsConnectionHealthResult>;
  readIndices(indexPattern?: string): Promise<string[]>;
  inspectFields(indexPattern: string): Promise<EsFieldCapability[]>;
  openPit(indexPattern: string, keepAlive?: string): Promise<string | null>;
  closePit(pitId: string): Promise<void>;
  search(indexPattern: string, body: Record<string, unknown>, options?: EsSearchCallOptions): Promise<unknown>;
}

interface RawEsClientLike {
  info?: () => Promise<unknown>;
  ping?: () => Promise<unknown>;
  cluster?: {
    health?: () => Promise<unknown>;
  };
  cat?: {
    indices: (params: { index: string; format: 'json'; h: 'index' }) => Promise<unknown>;
  };
  fieldCaps?: (params: { index: string; fields: string }) => Promise<unknown>;
  indices?: {
    getMapping: (params: { index: string }) => Promise<unknown>;
    resolveIndex?: (params: { name: string }) => Promise<unknown>;
  };
  openPointInTime?: (params: { index: string; keep_alive: string }) => Promise<unknown>;
  closePointInTime?: (params: { id: string }) => Promise<unknown>;
  search: (params: { index?: string; body?: Record<string, unknown>; [key: string]: unknown }) => Promise<unknown>;
  close?: () => Promise<void>;
}

type EsEndpointMode = 'nodes' | 'cloud';
type EsAuthMode = 'none' | 'basic' | 'apiKey' | 'bearer';
type EsTlsMode = 'verify' | 'caFingerprint' | 'caCert' | 'skip';

export interface DataSourceConnectionOptions {
  endpointMode?: EsEndpointMode;
  nodes?: string;
  cloudId?: string;
  authMode?: EsAuthMode;
  username?: string;
  password?: string;
  apiKey?: string;
  bearerToken?: string;
  tlsMode?: EsTlsMode;
  caFingerprint?: string;
  caCert?: string;
  tlsServerName?: string;
  rejectUnauthorized?: boolean;
  requestTimeoutMs?: number;
  maxRetries?: number;
  compression?: boolean;
  indexPattern?: string;
  hasApiKey?: boolean;
  hasBearerToken?: boolean;
  hasCaCert?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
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

function normalizeCaFingerprint(raw: string): string {
  const cleaned = raw.replace(/[\s:]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) {
    throw new Error('Invalid CA SHA-256 fingerprint: expected 64 hexadecimal characters');
  }
  return cleaned;
}

export function inferConnectionModes(opts: DataSourceConnectionOptions): {
  endpointMode: EsEndpointMode;
  authMode: EsAuthMode;
  tlsMode: EsTlsMode;
} {
  const endpointMode: EsEndpointMode =
    opts.endpointMode === 'cloud' || opts.endpointMode === 'nodes'
      ? opts.endpointMode
      : toNonEmptyString(opts.cloudId)
        ? 'cloud'
        : 'nodes';

  let authMode: EsAuthMode = 'none';
  if (
    opts.authMode === 'none' ||
    opts.authMode === 'basic' ||
    opts.authMode === 'apiKey' ||
    opts.authMode === 'bearer'
  ) {
    authMode = opts.authMode;
  } else if (opts.hasBearerToken === true || toNonEmptyString(opts.bearerToken)) {
    authMode = 'bearer';
  } else if (opts.hasApiKey === true || toNonEmptyString(opts.apiKey)) {
    authMode = 'apiKey';
  } else if (toNonEmptyString(opts.username)) {
    authMode = 'basic';
  }

  let tlsMode: EsTlsMode = 'verify';
  if (
    opts.tlsMode === 'verify' ||
    opts.tlsMode === 'caFingerprint' ||
    opts.tlsMode === 'caCert' ||
    opts.tlsMode === 'skip'
  ) {
    tlsMode = opts.tlsMode;
  } else if (toNonEmptyString(opts.caFingerprint)) {
    tlsMode = 'caFingerprint';
  } else if (opts.hasCaCert === true || toNonEmptyString(opts.caCert)) {
    tlsMode = 'caCert';
  } else if (opts.rejectUnauthorized === false) {
    tlsMode = 'skip';
  }

  return { endpointMode, authMode, tlsMode };
}

function extractConnectionOptions(raw: unknown): DataSourceConnectionOptions {
  if (!isRecord(raw)) return {};
  if (typeof raw.nodes === 'string' || typeof raw.cloudId === 'string' || typeof raw.endpointMode === 'string') {
    return raw as DataSourceConnectionOptions;
  }
  if (isRecord(raw.options)) return raw.options as DataSourceConnectionOptions;
  return raw as DataSourceConnectionOptions;
}

export function buildEsClientOptions(opts: DataSourceConnectionOptions): ClientOptions {
  const { endpointMode, authMode, tlsMode } = inferConnectionModes(opts);
  const timeoutMs =
    typeof opts.requestTimeoutMs === 'number' && Number.isFinite(opts.requestTimeoutMs) && opts.requestTimeoutMs >= 1000
      ? Math.min(300000, Math.trunc(opts.requestTimeoutMs))
      : 30000;

  const clientOpts: ClientOptions = {
    requestTimeout: timeoutMs,
  };

  if (endpointMode === 'cloud') {
    const cloudId = toNonEmptyString(opts.cloudId);
    if (!cloudId) {
      throw new Error('Elasticsearch data source has no configured Cloud ID');
    }
    clientOpts.cloud = { id: cloudId };
  } else {
    const nodes = (opts.nodes || 'http://localhost:9200')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    clientOpts.nodes = nodes;
  }

  if (authMode === 'bearer') {
    const bearer = toNonEmptyString(opts.bearerToken);
    if (bearer) {
      clientOpts.auth = { bearer };
    }
  } else if (authMode === 'apiKey') {
    const apiKey = toNonEmptyString(opts.apiKey);
    if (apiKey) {
      clientOpts.auth = { apiKey: normaliseApiKey(apiKey) };
    }
  } else if (authMode === 'basic') {
    const username = toNonEmptyString(opts.username);
    if (username) {
      clientOpts.auth = {
        username,
        password: opts.password || '',
      };
    }
  }

  const servername = toNonEmptyString(opts.tlsServerName);
  if (tlsMode === 'caFingerprint') {
    const fp = toNonEmptyString(opts.caFingerprint);
    if (fp) {
      clientOpts.caFingerprint = normalizeCaFingerprint(fp);
      // Required by @elastic/elasticsearch UndiciConnection so self-signed ES 8.x CA chains reach isCaFingerprintMatch()
      clientOpts.tls = {
        rejectUnauthorized: false,
        ...(servername ? { servername } : {}),
      };
    } else if (servername) {
      clientOpts.tls = { servername };
    }
  } else if (tlsMode === 'caCert') {
    const ca = toNonEmptyString(opts.caCert);
    clientOpts.tls = {
      ...(ca ? { ca } : {}),
      rejectUnauthorized: true,
      ...(servername ? { servername } : {}),
    };
  } else if (tlsMode === 'skip') {
    clientOpts.tls = {
      rejectUnauthorized: false,
      ...(servername ? { servername } : {}),
    };
  } else if (servername) {
    clientOpts.tls = {
      rejectUnauthorized: true,
      servername,
    };
  }

  if (typeof opts.maxRetries === 'number' && Number.isFinite(opts.maxRetries) && opts.maxRetries >= 0) {
    clientOpts.maxRetries = Math.min(10, Math.trunc(opts.maxRetries));
  }
  if (opts.compression === true) {
    clientOpts.compression = true;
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

function collectResolvedIndexNames(rawResolve: unknown, out: Set<string>): void {
  const unwrapped = isRecord(rawResolve) && isRecord(rawResolve.body) ? rawResolve.body : rawResolve;
  if (!isRecord(unwrapped)) return;

  for (const bucketKey of ['indices', 'data_streams', 'aliases'] as const) {
    const arr = unwrapped[bucketKey];
    if (!Array.isArray(arr)) continue;
    for (const entry of arr) {
      if (!isRecord(entry) || entry.open === false) continue;
      const name = toNonEmptyString(entry.name);
      if (name && !name.startsWith('.')) {
        out.add(name);
      }
    }
  }
}

function wrapEsClient(rawClient: RawEsClientLike): EsReadOnlyClient {
  return {
    async testConnection(indexPattern = '*'): Promise<EsConnectionHealthResult> {
      const safePattern = assertSafeIndexPattern(indexPattern || '*');

      if (typeof rawClient.info === 'function') {
        try {
          const rawInfo = await rawClient.info();
          const info = isRecord(rawInfo) && isRecord(rawInfo.body) ? rawInfo.body : rawInfo;
          const clusterName = isRecord(info) ? toNonEmptyString(info.cluster_name) : undefined;
          const versionObj = isRecord(info) && isRecord(info.version) ? info.version : undefined;
          const version = versionObj ? toNonEmptyString(versionObj.number) : undefined;
          if (clusterName || version) {
            return {
              ok: true,
              ...(clusterName ? { clusterName } : {}),
              ...(version ? { version } : {}),
            };
          }
        } catch (err) {
          const statusCode = isRecord(err) && typeof err.statusCode === 'number' ? err.statusCode : undefined;
          if (statusCode === 403 && rawClient.fieldCaps) {
            await rawClient.fieldCaps({ index: safePattern, fields: '@timestamp' });
            return { ok: true, limitedPrivileges: true };
          }
          throw err;
        }
      }

      if (typeof rawClient.cluster?.health === 'function') {
        try {
          const rawHealth = await rawClient.cluster.health();
          const health = isRecord(rawHealth) && isRecord(rawHealth.body) ? rawHealth.body : rawHealth;
          const clusterName = isRecord(health) ? toNonEmptyString(health.cluster_name) : undefined;
          if (clusterName) {
            return { ok: true, clusterName };
          }
        } catch (err) {
          const statusCode = isRecord(err) && typeof err.statusCode === 'number' ? err.statusCode : undefined;
          if (statusCode === 403 && rawClient.fieldCaps) {
            await rawClient.fieldCaps({ index: safePattern, fields: '@timestamp' });
            return { ok: true, limitedPrivileges: true };
          }
          throw err;
        }
      }

      if (typeof rawClient.ping === 'function') {
        const pong = await rawClient.ping();
        if (pong) {
          return { ok: true };
        }
      }

      if (rawClient.fieldCaps) {
        await rawClient.fieldCaps({ index: safePattern, fields: '@timestamp' });
        return { ok: true };
      }

      return { ok: true };
    },

    async readIndices(indexPattern = '*'): Promise<string[]> {
      const safePattern = assertSafeIndexPattern(indexPattern || '*');
      const names = new Set<string>();

      const resolvePromise =
        typeof rawClient.indices?.resolveIndex === 'function'
          ? rawClient.indices.resolveIndex({ name: safePattern })
          : Promise.resolve(null);
      const catPromise =
        typeof rawClient.cat?.indices === 'function'
          ? rawClient.cat.indices({ index: safePattern, format: 'json', h: 'index' })
          : Promise.resolve(null);

      const [resolveOutcome, catOutcome] = await Promise.allSettled([resolvePromise, catPromise]);

      if (resolveOutcome.status === 'fulfilled' && resolveOutcome.value) {
        collectResolvedIndexNames(resolveOutcome.value, names);
      }

      if (catOutcome.status === 'fulfilled' && catOutcome.value) {
        const unwrapped =
          isRecord(catOutcome.value) && Array.isArray(catOutcome.value.body) ? catOutcome.value.body : catOutcome.value;
        if (Array.isArray(unwrapped)) {
          for (const row of unwrapped) {
            const idx = isRecord(row) ? toNonEmptyString(row.index) : undefined;
            if (idx && !idx.startsWith('.')) {
              names.add(idx);
            }
          }
        }
      }

      if (
        resolveOutcome.status === 'rejected' &&
        (catOutcome.status === 'rejected' || typeof rawClient.cat?.indices !== 'function')
      ) {
        throw resolveOutcome.reason;
      }
      if (catOutcome.status === 'rejected' && typeof rawClient.indices?.resolveIndex !== 'function') {
        throw catOutcome.reason;
      }
      if (resolveOutcome.status === 'rejected' && catOutcome.status === 'rejected') {
        throw catOutcome.reason || resolveOutcome.reason;
      }

      return Array.from(names).sort((a, b) => a.localeCompare(b));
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
      const response = await rawClient.search({
        index: safePattern,
        ...body,
      });
      return isRecord(response) && isRecord(response.body) ? response.body : response;
    },
  };
}

export class ElasticsearchConnectionService {
  private readonly fallbackClients = new Map<string, { signature: string; client: Client }>();

  constructor(private readonly app: Application) {}

  async close(): Promise<void> {
    const entries = Array.from(this.fallbackClients.values());
    this.fallbackClients.clear();
    await Promise.allSettled(entries.map((entry) => entry.client.close()));
  }

  /**
   * Discover all Elasticsearch data sources configured via `plugin-data-source-elasticsearch`
   * without leaking sensitive credentials (`password`, `apiKey`, `bearerToken`, `caCert`).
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

        const modes = inferConnectionModes(opts);
        byKey.set(key, {
          key,
          displayName: typeof ds.displayName === 'string' && ds.displayName ? ds.displayName : key,
          status: 'loaded',
          endpointMode: modes.endpointMode,
          authMode: modes.authMode,
          tlsMode: modes.tlsMode,
          cloudConfigured: modes.endpointMode === 'cloud',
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
          const modes = inferConnectionModes(opts);
          const existing = byKey.get(key);
          byKey.set(key, {
            key,
            displayName:
              typeof plain.displayName === 'string' && plain.displayName.trim()
                ? plain.displayName.trim()
                : existing?.displayName ?? key,
            status: typeof plain.status === 'string' ? plain.status : existing?.status ?? 'configured',
            endpointMode: modes.endpointMode,
            authMode: modes.authMode,
            tlsMode: modes.tlsMode,
            cloudConfigured: modes.endpointMode === 'cloud',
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

    const repo = this.app.db.getRepository('dataSources');
    const record = repo
      ? await repo.findOne({
          filter: { key: cleanKey, type: 'elasticsearch' },
        })
      : null;

    if (!record) {
      const existingCached = this.fallbackClients.get(cleanKey);
      if (existingCached) {
        return wrapEsClient(existingCached.client as unknown as RawEsClientLike);
      }
      throw new Error(`Elasticsearch data source "${cleanKey}" was not found or is not loaded`);
    }

    const plain = typeof record.toJSON === 'function' ? record.toJSON() : record;
    const opts = extractConnectionOptions(isRecord(plain) ? plain.options : undefined);
    const { endpointMode } = inferConnectionModes(opts);
    if (endpointMode === 'cloud') {
      if (!toNonEmptyString(opts.cloudId)) {
        throw new Error(`Elasticsearch data source "${cleanKey}" has no configured Cloud ID`);
      }
    } else if (!toNonEmptyString(opts.nodes)) {
      throw new Error(`Elasticsearch data source "${cleanKey}" has no configured nodes`);
    }

    const signature = JSON.stringify(opts);
    const cached = this.fallbackClients.get(cleanKey);
    if (cached && cached.signature === signature) {
      return wrapEsClient(cached.client as unknown as RawEsClientLike);
    }
    if (cached) {
      await cached.client.close().catch(() => undefined);
      this.fallbackClients.delete(cleanKey);
    }

    const client = new Client(buildEsClientOptions(opts));
    this.fallbackClients.set(cleanKey, { signature, client });
    return wrapEsClient(client as unknown as RawEsClientLike);
  }
}
