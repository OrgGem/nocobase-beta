/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { AgentSyncStatus, ConnectionMode, ConnectionSummary } from '../shared/types';
import {
  authorizedBearer,
  DEFAULT_CONNECTION_ID,
  DEFAULT_ENVIRONMENT,
  MetricSample,
  normalizeConnectionId,
  normalizeEnvironmentName,
  parseMetrics,
  redact,
  tokenDigest,
  VectorManagerError,
} from './domain';

const INGEST_TOKEN_AAD = 'vector-manager:ingest-token:v1';
const MAX_HEALTH_RESPONSE_BYTES = 64 * 1024;
const MAX_METRICS_RESPONSE_BYTES = 1024 * 1024;
const PROBE_TIMEOUT_MS = 5000;
const OUTBOUND_LIVE_WINDOW_MS = 120000;
const ENV_TEMPLATE_PATTERN = /\{\{\s*\$env\.([A-Za-z0-9_]+)\s*\}\}/g;

export interface StoredConnection {
  id: string;
  url?: string | null;
  encryptedToken?: string | null;
  apiUrl: string | null;
  metricsUrl: string | null;
  encryptedIngestToken: string | null;
  retentionDays?: number | null;
  revision: number;
  updatedBy: string | null;
}

export interface StoredConnectionRecord extends StoredConnection {
  name: string;
  environment: string;
  mode: ConnectionMode;
  tokenHash?: string | null;
  enabled: boolean;
  publishedRevision?: number | null;
  publishedHash?: string | null;
  reportedHash?: string | null;
  reportedVectorVersion?: string | null;
  syncStatus?: AgentSyncStatus;
  lastHeartbeatAt?: Date | string | null;
  lastIngestAt?: Date | string | null;
  lastSyncError?: string | null;
}

export interface ConnectionWriteValues {
  apiUrl: string;
  metricsUrl: string;
  encryptedIngestToken: string | null;
  revision: number;
  updatedBy: string;
}

export interface ConnectionRecordWriteValues {
  name: string;
  environment: string;
  mode: ConnectionMode;
  apiUrl: string | null;
  metricsUrl: string | null;
  encryptedIngestToken: string | null;
  tokenHash: string | null;
  retentionDays: number;
  enabled: boolean;
  revision: number;
  updatedBy: string;
}

export interface HeartbeatRecordValues {
  reportedHash: string | null;
  reportedVectorVersion: string | null;
  status: 'applied' | 'failed';
  lastSyncError: string | null;
  now: Date;
}

export interface ConnectionStore {
  read(): Promise<StoredConnection | null>;
  write(expectedRevision: number, values: ConnectionWriteValues, requestId?: string): Promise<boolean>;
  listConnections?(): Promise<StoredConnectionRecord[]>;
  readConnection?(id: string): Promise<StoredConnectionRecord | null>;
  writeConnection?(
    id: string,
    expectedRevision: number,
    values: ConnectionRecordWriteValues,
    requestId?: string,
  ): Promise<boolean>;
  deleteConnection?(id: string, actor: string, requestId?: string): Promise<boolean>;
  touchConnectionIngest?(id: string, now: Date): Promise<void>;
  recordHeartbeat?(id: string, values: HeartbeatRecordValues): Promise<void>;
}

export interface NocoBaseEnvBridge {
  get(name: string): Promise<string | undefined>;
  upsert?(entries: Array<{ name: string; value: string; secret?: boolean }>): Promise<boolean>;
  ensureMissing?(entries: Array<{ name: string; value: string; secret?: boolean }>): Promise<boolean>;
}

export interface DirectEndpoints {
  apiUrl: string;
  metricsUrl: string;
}

export interface ProbeResult {
  reachable: boolean;
  vectorHealthy: boolean;
  metricsAvailable: boolean;
  metrics: MetricSample[];
}

interface EnvCapableApp {
  environment?: {
    getVariable?: (name: string) => unknown;
    getVariables?: () => Record<string, unknown> | undefined;
    setVariable?: (name: string, value: string, options?: { isSecret?: boolean }) => void;
  };
  aesEncryptor?: {
    decrypt?: (cipherText: string) => Promise<string>;
  };
  db?: {
    getCollection?: (name: string) => unknown;
    getRepository?: (name: string) =>
      | {
          collection?: { existsInDb?: () => Promise<boolean> };
          findOne?: (opts: Record<string, unknown>) => Promise<{
            get?: (field: string) => unknown;
            set?: (values: Record<string, unknown>) => void;
            save?: () => Promise<unknown>;
            type?: unknown;
            value?: unknown;
          } | null>;
          create?: (opts: Record<string, unknown>) => Promise<unknown>;
        }
      | undefined;
  };
}

function toIsoOrNull(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  const date = val instanceof Date ? val : new Date(val);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function createNocoBaseEnvBridge(app: unknown, fallbackEnv: NodeJS.ProcessEnv = process.env): NocoBaseEnvBridge {
  const typedApp = app as EnvCapableApp | null | undefined;

  return {
    async get(name: string): Promise<string | undefined> {
      const envService = typedApp?.environment;
      if (envService) {
        const direct = typeof envService.getVariable === 'function' ? envService.getVariable(name) : undefined;
        if (direct !== undefined && direct !== null && String(direct) !== '') {
          return String(direct);
        }
        const mapVal = typeof envService.getVariables === 'function' ? envService.getVariables()?.[name] : undefined;
        if (mapVal !== undefined && mapVal !== null && String(mapVal) !== '') {
          return String(mapVal);
        }
      }

      // HA fallback: read from NocoBase `environmentVariables` collection if another node just saved it.
      try {
        const hasCollection = Boolean(typedApp?.db?.getCollection?.('environmentVariables'));
        const repo = hasCollection ? typedApp?.db?.getRepository?.('environmentVariables') : undefined;
        if (repo && typeof repo.findOne === 'function') {
          const row = await repo.findOne({ filter: { name } });
          if (row) {
            const rawVal = typeof row.get === 'function' ? row.get('value') : row.value;
            if (rawVal !== undefined && rawVal !== null && String(rawVal) !== '') {
              const rowType = String((typeof row.get === 'function' ? row.get('type') : row.type) ?? 'default');
              const isSecret = rowType === 'secret';
              let plain = String(rawVal);
              if (isSecret && typeof typedApp?.aesEncryptor?.decrypt === 'function') {
                plain = await typedApp.aesEncryptor.decrypt(plain);
              }
              typedApp?.environment?.setVariable?.(name, plain, { isSecret });
              return plain;
            }
          }
        }
      } catch {
        // Ignore when environmentVariables plugin/table is not installed.
      }

      const fromProcess = fallbackEnv[name];
      return fromProcess !== undefined && fromProcess !== '' ? fromProcess : undefined;
    },

    async upsert(entries): Promise<boolean> {
      try {
        const hasCollection = Boolean(typedApp?.db?.getCollection?.('environmentVariables'));
        const repo = hasCollection ? typedApp?.db?.getRepository?.('environmentVariables') : undefined;
        if (!repo || typeof repo.findOne !== 'function' || typeof repo.create !== 'function') {
          return false;
        }
        if (typeof repo.collection?.existsInDb === 'function' && !(await repo.collection.existsInDb())) {
          return false;
        }
        for (const entry of entries) {
          const type = entry.secret ? 'secret' : 'default';
          const existing = await repo.findOne({ filter: { name: entry.name } });
          if (existing && typeof existing.set === 'function' && typeof existing.save === 'function') {
            existing.set({ type, value: entry.value });
            await existing.save();
          } else {
            await repo.create({ values: { name: entry.name, type, value: entry.value } });
          }
        }
        return true;
      } catch {
        return false;
      }
    },

    async ensureMissing(entries): Promise<boolean> {
      try {
        const hasCollection = Boolean(typedApp?.db?.getCollection?.('environmentVariables'));
        const repo = hasCollection ? typedApp?.db?.getRepository?.('environmentVariables') : undefined;
        if (!repo || typeof repo.findOne !== 'function' || typeof repo.create !== 'function') {
          return false;
        }
        if (typeof repo.collection?.existsInDb === 'function' && !(await repo.collection.existsInDb())) {
          return false;
        }

        const hydrateRowIntoMemory = async (
          varName: string,
          row: {
            get?: (field: string) => unknown;
            type?: unknown;
            value?: unknown;
          },
        ) => {
          const rawVal = typeof row.get === 'function' ? row.get('value') : row.value;
          if (rawVal === undefined || rawVal === null || String(rawVal) === '') return;
          const rowType = String((typeof row.get === 'function' ? row.get('type') : row.type) ?? 'default');
          const isSecret = rowType === 'secret';
          let plain = String(rawVal);
          if (isSecret && typeof typedApp?.aesEncryptor?.decrypt === 'function') {
            try {
              plain = await typedApp.aesEncryptor.decrypt(plain);
            } catch {
              // Keep raw value when already decrypted in memory or test mock.
            }
          }
          typedApp?.environment?.setVariable?.(varName, plain, { isSecret });
        };

        for (const entry of entries) {
          const existing = await repo.findOne({ filter: { name: entry.name } });
          if (existing) {
            await hydrateRowIntoMemory(entry.name, existing);
            continue;
          }
          const type = entry.secret ? 'secret' : 'default';
          try {
            await repo.create({ values: { name: entry.name, type, value: entry.value } });
            if (typedApp?.environment?.getVariables && !typedApp.environment.getVariables()?.[entry.name]) {
              typedApp.environment.setVariable?.(entry.name, entry.value, { isSecret: Boolean(entry.secret) });
            }
          } catch {
            // Another HA node may have inserted the same primary key concurrently; adopt the winning DB row.
            const winner = await repo.findOne({ filter: { name: entry.name } });
            if (winner) {
              await hydrateRowIntoMemory(entry.name, winner);
            }
          }
        }
        return true;
      } catch {
        return false;
      }
    },
  };
}

export async function expandEnvTemplate(value: string, bridge: NocoBaseEnvBridge): Promise<string> {
  if (!value.includes('$env.')) return value;
  const matches = [...value.matchAll(ENV_TEMPLATE_PATTERN)];
  if (matches.length === 0) return value;

  let expanded = value;
  for (const match of matches) {
    const varName = match[1];
    const resolved = await bridge.get(varName);
    if (resolved === undefined || resolved === '') {
      throw new VectorManagerError(400, 'Referenced NocoBase environment variable is not defined');
    }
    expanded = expanded.replace(match[0], resolved);
  }
  return expanded;
}

export function isSingleEnvTemplate(value: string): boolean {
  return /^\{\{\s*\$env\.[A-Za-z0-9_]+\s*\}\}$/.test(value.trim());
}

export function normalizeEndpointUrl(value: unknown, expectedPath: '/health' | '/metrics'): string {
  try {
    if (typeof value !== 'string' || value.length > 512) throw new Error();
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error();
    }
    const normalizedPath = url.pathname === '/' ? expectedPath : url.pathname.replace(/\/+$/, '');
    if (normalizedPath !== expectedPath) {
      throw new Error();
    }
    url.pathname = expectedPath;
    return url.toString();
  } catch {
    throw new VectorManagerError(
      400,
      expectedPath === '/health' ? 'Invalid Vector API URL' : 'Invalid Vector Metrics URL',
    );
  }
}

export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Response exceeds size limit');
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Response exceeds size limit');
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (let step = await reader.read(); !step.done; step = await reader.read()) {
      const { value } = step;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error('Response exceeds size limit');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

export class VectorDirectClient {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  async probe(endpoints: DirectEndpoints): Promise<ProbeResult> {
    const [healthOutcome, metricsOutcome] = await Promise.allSettled([
      this.fetchHealth(endpoints.apiUrl),
      this.fetchMetrics(endpoints.metricsUrl),
    ]);

    const healthOk = healthOutcome.status === 'fulfilled' && healthOutcome.value.ok;
    const healthReachable = healthOutcome.status === 'fulfilled';
    const metricsAvailable = metricsOutcome.status === 'fulfilled';
    const metrics = metricsOutcome.status === 'fulfilled' ? metricsOutcome.value : [];

    return {
      reachable: healthReachable || metricsAvailable,
      vectorHealthy: healthOk,
      metricsAvailable,
      metrics,
    };
  }

  private async fetchHealth(apiUrl: string): Promise<{ ok: boolean }> {
    const url = new URL(normalizeEndpointUrl(apiUrl, '/health'));
    const response = await this.fetcher(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await readBoundedText(response, MAX_HEALTH_RESPONSE_BYTES);
    return { ok: response.ok };
  }

  private async fetchMetrics(metricsUrl: string): Promise<MetricSample[]> {
    const url = new URL(normalizeEndpointUrl(metricsUrl, '/metrics'));
    const response = await this.fetcher(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error('Metrics unavailable');
    const body = await readBoundedText(response, MAX_METRICS_RESPONSE_BYTES);
    return parseMetrics(body);
  }
}

export class ConnectionService {
  private readonly directClient: VectorDirectClient;
  private readonly envBridge: NocoBaseEnvBridge;

  constructor(
    private readonly store: ConnectionStore,
    envOrBridge: NodeJS.ProcessEnv | NocoBaseEnvBridge = process.env,
    fetcher: typeof fetch = fetch,
  ) {
    this.directClient = new VectorDirectClient(fetcher);
    if ('get' in envOrBridge && typeof envOrBridge.get === 'function') {
      this.envBridge = envOrBridge as NocoBaseEnvBridge;
    } else {
      const plainEnv = envOrBridge as NodeJS.ProcessEnv;
      this.envBridge = {
        get: async (name: string) =>
          plainEnv[name] !== undefined && plainEnv[name] !== '' ? plainEnv[name] : undefined,
      };
    }
  }

  async retentionDays(stored?: StoredConnection | null): Promise<number> {
    if (
      stored?.retentionDays &&
      Number.isInteger(stored.retentionDays) &&
      stored.retentionDays >= 1 &&
      stored.retentionDays <= 365
    ) {
      return stored.retentionDays;
    }
    const envRaw = await this.envBridge.get('VECTOR_RETENTION_DAYS');
    const candidate = envRaw ? Number(envRaw) : 7;
    if (!Number.isInteger(candidate) || candidate < 1 || candidate > 365) return 7;
    return candidate;
  }

  async ensureDefaultEnvVariables(): Promise<boolean> {
    if (!this.envBridge.ensureMissing) {
      return false;
    }
    const stored = await this.store.read();

    let defaultApiUrl = 'http://vector:8686/health';
    const candidateApi =
      stored?.apiUrl && !isSingleEnvTemplate(stored.apiUrl)
        ? stored.apiUrl
        : await this.envBridge.get('VECTOR_API_URL');
    if (candidateApi && !candidateApi.includes('$env.')) {
      try {
        defaultApiUrl = normalizeEndpointUrl(candidateApi, '/health');
      } catch {
        defaultApiUrl = 'http://vector:8686/health';
      }
    }

    let defaultMetricsUrl = 'http://vector:9598/metrics';
    const candidateMetrics =
      stored?.metricsUrl && !isSingleEnvTemplate(stored.metricsUrl)
        ? stored.metricsUrl
        : await this.envBridge.get('VECTOR_METRICS_URL');
    if (candidateMetrics && !candidateMetrics.includes('$env.')) {
      try {
        defaultMetricsUrl = normalizeEndpointUrl(candidateMetrics, '/metrics');
      } catch {
        defaultMetricsUrl = 'http://vector:9598/metrics';
      }
    }

    const defaultRetentionDays = String(await this.retentionDays(stored));

    let defaultIngestToken: string | undefined;
    if (stored?.encryptedIngestToken) {
      try {
        const opened = await this.openIngestToken(stored.encryptedIngestToken);
        if (!opened.includes('$env.') && opened.length >= 32) {
          defaultIngestToken = opened;
        }
      } catch {
        // Fall through to env or generated secret when stored ciphertext cannot be opened.
      }
    }
    if (!defaultIngestToken) {
      const existingEnvToken = await this.envBridge.get('VECTOR_INGEST_TOKEN');
      if (existingEnvToken && existingEnvToken.length >= 32) {
        defaultIngestToken = existingEnvToken;
      } else {
        defaultIngestToken = randomBytes(32).toString('hex');
      }
    }

    return this.envBridge.ensureMissing([
      { name: 'VECTOR_API_URL', value: defaultApiUrl, secret: false },
      { name: 'VECTOR_METRICS_URL', value: defaultMetricsUrl, secret: false },
      { name: 'VECTOR_RETENTION_DAYS', value: defaultRetentionDays, secret: false },
      { name: 'VECTOR_INGEST_TOKEN', value: defaultIngestToken, secret: true },
    ]);
  }

  private async key(): Promise<Buffer> {
    const secret =
      (await this.envBridge.get('VECTOR_MANAGER_ENCRYPTION_KEY')) ||
      (await this.envBridge.get('APP_KEY')) ||
      process.env.APP_KEY;
    if (!secret || secret.trim().length < 16) {
      throw new VectorManagerError(503, 'Connection encryption key is not configured');
    }
    return Buffer.from(hkdfSync('sha256', secret, 'plugin-vector-manager', 'connection-v1', 32));
  }

  private async sealIngestToken(token: string): Promise<string> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', await this.key(), iv);
    cipher.setAAD(Buffer.from(INGEST_TOKEN_AAD, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      ciphertext.toString('base64url'),
    ].join('.');
  }

  private async openIngestToken(sealed: string): Promise<string> {
    try {
      const [version, iv, tag, data, extra] = sealed.split('.');
      if (version !== 'v1' || !iv || !tag || !data || extra) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', await this.key(), Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(INGEST_TOKEN_AAD, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    } catch {
      throw new VectorManagerError(503, 'Unable to decrypt ingest credential');
    }
  }

  private async getRecordOrDefault(connectionId = DEFAULT_CONNECTION_ID): Promise<StoredConnectionRecord | null> {
    const id = normalizeConnectionId(connectionId);
    const directRow = this.store.readConnection ? await this.store.readConnection(id) : null;
    if (directRow) {
      if (id === DEFAULT_CONNECTION_ID) {
        const legacy = await this.store.read();
        return {
          ...directRow,
          url: directRow.url ?? legacy?.url ?? null,
          encryptedToken: directRow.encryptedToken ?? legacy?.encryptedToken ?? null,
        };
      }
      return directRow;
    }
    if (id !== DEFAULT_CONNECTION_ID) {
      return null;
    }
    const legacy = await this.store.read();
    return {
      id: DEFAULT_CONNECTION_ID,
      name: 'Default Vector Agent',
      environment: DEFAULT_ENVIRONMENT,
      mode: 'direct',
      enabled: true,
      syncStatus: 'never',
      url: legacy?.url ?? null,
      encryptedToken: legacy?.encryptedToken ?? null,
      apiUrl: legacy?.apiUrl ?? null,
      metricsUrl: legacy?.metricsUrl ?? null,
      encryptedIngestToken: legacy?.encryptedIngestToken ?? null,
      retentionDays: legacy?.retentionDays ?? null,
      revision: legacy?.revision || 0,
      updatedBy: legacy?.updatedBy ?? null,
    };
  }

  async resolveEndpoints(connectionId = DEFAULT_CONNECTION_ID): Promise<{
    configured: boolean;
    mode: ConnectionMode;
    endpoints: DirectEndpoints | null;
    source: 'database' | 'nocobase-env' | 'unconfigured';
    revision: number;
    retentionDays: number;
    record: StoredConnectionRecord | null;
  }> {
    const id = normalizeConnectionId(connectionId);
    const stored = await this.getRecordOrDefault(id);
    const retentionDays = await this.retentionDays(stored);
    const mode: ConnectionMode = stored?.mode === 'outbound' ? 'outbound' : 'direct';

    if (!stored && id !== DEFAULT_CONNECTION_ID) {
      return {
        configured: false,
        mode: 'direct',
        endpoints: null,
        source: 'unconfigured',
        revision: 0,
        retentionDays,
        record: null,
      };
    }

    const useEnvFallback = id === DEFAULT_CONNECTION_ID;
    const envApi = useEnvFallback ? await this.envBridge.get('VECTOR_API_URL') : undefined;
    const envMetrics = useEnvFallback ? await this.envBridge.get('VECTOR_METRICS_URL') : undefined;
    const rawApi = stored?.apiUrl || envApi || '';
    const rawMetrics = stored?.metricsUrl || envMetrics || '';

    if (mode === 'outbound') {
      const token = await this.currentIngestToken(id);
      return {
        configured: Boolean(token),
        mode: 'outbound',
        endpoints: null,
        source: stored?.encryptedIngestToken ? 'database' : 'unconfigured',
        revision: stored?.revision || 0,
        retentionDays,
        record: stored,
      };
    }

    // Deliberately never infer direct Vector endpoints from legacy controller `stored.url`.
    if (!rawApi || !rawMetrics) {
      return {
        configured: false,
        mode: 'direct',
        endpoints: null,
        source: 'unconfigured',
        revision: stored?.revision || 0,
        retentionDays,
        record: stored,
      };
    }
    const expandedApi = await expandEnvTemplate(rawApi, this.envBridge);
    const expandedMetrics = await expandEnvTemplate(rawMetrics, this.envBridge);
    const apiUrl = normalizeEndpointUrl(expandedApi, '/health');
    const metricsUrl = normalizeEndpointUrl(expandedMetrics, '/metrics');
    const fromEnv =
      (!stored?.apiUrl && Boolean(envApi)) || isSingleEnvTemplate(rawApi) || isSingleEnvTemplate(rawMetrics);
    return {
      configured: true,
      mode: 'direct',
      endpoints: { apiUrl, metricsUrl },
      source: fromEnv ? 'nocobase-env' : 'database',
      revision: stored?.revision || 0,
      retentionDays,
      record: stored,
    };
  }

  async currentIngestToken(connectionId = DEFAULT_CONNECTION_ID): Promise<string | null> {
    const id = normalizeConnectionId(connectionId);
    const stored = await this.getRecordOrDefault(id);
    if (stored?.encryptedIngestToken) {
      const opened = await this.openIngestToken(stored.encryptedIngestToken);
      const resolved = await expandEnvTemplate(opened, this.envBridge);
      return resolved.length >= 32 ? resolved : null;
    }
    if (id === DEFAULT_CONNECTION_ID) {
      const envToken = await this.envBridge.get('VECTOR_INGEST_TOKEN');
      if (envToken && envToken.length >= 32) return envToken;
    }
    return null;
  }

  async authenticateIngestToken(
    authHeader: unknown,
    connectionHint?: unknown,
  ): Promise<{ connectionId: string; environment: string }> {
    const hint =
      typeof connectionHint === 'string' && connectionHint.trim() !== ''
        ? normalizeConnectionId(connectionHint)
        : undefined;

    if (hint) {
      const record = await this.getRecordOrDefault(hint);
      if (!record || record.enabled === false) {
        throw new VectorManagerError(401, 'Unauthorized');
      }
      const expected = await this.currentIngestToken(hint);
      if (!expected) {
        throw new VectorManagerError(503, 'Ingest token is not configured');
      }
      if (!authorizedBearer(authHeader, expected)) {
        throw new VectorManagerError(401, 'Unauthorized');
      }
      return { connectionId: record.id, environment: record.environment || DEFAULT_ENVIRONMENT };
    }

    const records = await this.allConnectionRecords();
    const rawBearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const candidateHash = rawBearer.length >= 32 ? tokenDigest(rawBearer) : '';

    // Check O(1) hash match candidates first, then remaining enabled connections (such as $env-templated ones).
    const ordered = [...records].sort((a, b) => {
      const aMatch = candidateHash && a.tokenHash === candidateHash ? 0 : 1;
      const bMatch = candidateHash && b.tokenHash === candidateHash ? 0 : 1;
      return aMatch - bMatch;
    });

    let anyConfigured = false;
    for (const rec of ordered) {
      if (rec.enabled === false) continue;
      let expected: string | null = null;
      try {
        expected = await this.currentIngestToken(rec.id);
      } catch {
        expected = null;
      }
      if (!expected) continue;
      anyConfigured = true;
      if (authorizedBearer(authHeader, expected)) {
        return { connectionId: rec.id, environment: rec.environment || DEFAULT_ENVIRONMENT };
      }
    }

    if (!anyConfigured) {
      throw new VectorManagerError(503, 'Ingest token is not configured');
    }
    throw new VectorManagerError(401, 'Unauthorized');
  }

  private async allConnectionRecords(): Promise<StoredConnectionRecord[]> {
    const list = this.store.listConnections ? await this.store.listConnections() : [];
    const hasDefault = list.some((item) => item.id === DEFAULT_CONNECTION_ID);
    if (hasDefault) {
      return list;
    }
    const def = await this.getRecordOrDefault(DEFAULT_CONNECTION_ID);
    return def ? [def, ...list] : list;
  }

  async listConnections(apiPrefix = '/api') {
    const records = await this.allConnectionRecords();
    const states = await Promise.all(records.map((rec) => this.describe(apiPrefix, rec.id)));
    return states.sort((a, b) => {
      if (a.id === DEFAULT_CONNECTION_ID) return -1;
      if (b.id === DEFAULT_CONNECTION_ID) return 1;
      const envCmp = String(a.environment || '').localeCompare(String(b.environment || ''));
      return envCmp !== 0 ? envCmp : String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  async listConnectionSummaries(apiPrefix = '/api'): Promise<{
    connections: ConnectionSummary[];
    environments: string[];
  }> {
    const all = await this.listConnections(apiPrefix);
    const connections: ConnectionSummary[] = all.map((item) => ({
      id: item.id || DEFAULT_CONNECTION_ID,
      name: item.name || item.id || DEFAULT_CONNECTION_ID,
      environment: item.environment || DEFAULT_ENVIRONMENT,
      mode: item.mode || 'direct',
      enabled: item.enabled !== false,
      configured: item.configured,
      syncStatus: item.syncStatus || 'never',
      publishedRevision: item.publishedRevision ?? null,
      lastHeartbeatAt: item.lastHeartbeatAt ?? null,
      lastIngestAt: item.lastIngestAt ?? null,
    }));
    const environments = [...new Set(connections.map((c) => c.environment))].sort();
    return { connections, environments };
  }

  async describe(apiPrefix = '/api', connectionId = DEFAULT_CONNECTION_ID) {
    const id = normalizeConnectionId(connectionId);
    const stored = await this.getRecordOrDefault(id);
    if (!stored && id !== DEFAULT_CONNECTION_ID) {
      throw new VectorManagerError(404, 'Connection not found');
    }

    const useEnvFallback = id === DEFAULT_CONNECTION_ID;
    const envApi = useEnvFallback ? (await this.envBridge.get('VECTOR_API_URL')) || '' : '';
    const envMetrics = useEnvFallback ? (await this.envBridge.get('VECTOR_METRICS_URL')) || '' : '';
    const envIngest = useEnvFallback ? await this.envBridge.get('VECTOR_INGEST_TOKEN') : undefined;

    const mode: ConnectionMode = stored?.mode === 'outbound' ? 'outbound' : 'direct';
    const rawApi = stored?.apiUrl || envApi;
    const rawMetrics = stored?.metricsUrl || envMetrics;
    const safeFormat = async (raw: string, path: '/health' | '/metrics') => {
      if (!raw) return '';
      if (isSingleEnvTemplate(raw)) {
        try {
          const resolved = await expandEnvTemplate(raw, this.envBridge);
          return normalizeEndpointUrl(resolved, path);
        } catch {
          return raw;
        }
      }
      try {
        return normalizeEndpointUrl(raw, path);
      } catch {
        return raw;
      }
    };

    const apiUrl = await safeFormat(rawApi, '/health');
    const metricsUrl = await safeFormat(rawMetrics, '/metrics');
    let configured = false;
    try {
      const resolved = await this.resolveEndpoints(id);
      configured = resolved.configured;
    } catch {
      configured = false;
    }

    let storedTokenUsesEnv = false;
    if (stored?.encryptedIngestToken) {
      try {
        const opened = await this.openIngestToken(stored.encryptedIngestToken);
        storedTokenUsesEnv = isSingleEnvTemplate(opened);
      } catch {
        storedTokenUsesEnv = false;
      }
    }

    const ingestSource: 'nocobase-env' | 'database' | 'none' =
      (useEnvFallback && envIngest && (!stored?.encryptedIngestToken || storedTokenUsesEnv)) || storedTokenUsesEnv
        ? 'nocobase-env'
        : stored?.encryptedIngestToken
          ? 'database'
          : 'none';
    const normalizedPrefix = apiPrefix.endsWith('/') ? apiPrefix.slice(0, -1) : apiPrefix;
    const source: 'nocobase-env' | 'database' | 'unconfigured' =
      mode === 'outbound'
        ? configured
          ? ingestSource === 'nocobase-env'
            ? 'nocobase-env'
            : 'database'
          : 'unconfigured'
        : rawApi && rawMetrics
          ? !stored?.apiUrl || isSingleEnvTemplate(rawApi)
            ? 'nocobase-env'
            : 'database'
          : 'unconfigured';

    const querySuffix = id === DEFAULT_CONNECTION_ID ? '' : `?connectionId=${encodeURIComponent(id)}`;
    return {
      id,
      name: stored?.name || (id === DEFAULT_CONNECTION_ID ? 'Default Vector Agent' : id),
      environment: stored?.environment || DEFAULT_ENVIRONMENT,
      mode,
      enabled: stored?.enabled !== false,
      retentionDays: await this.retentionDays(stored),
      configured,
      apiUrl,
      metricsUrl,
      hasIngestToken: Boolean((useEnvFallback && envIngest) || stored?.encryptedIngestToken),
      ingestSource,
      ingestEndpoint: `${normalizedPrefix}/vectorManager:ingestLogs${querySuffix}`,
      agentConfigEndpoint: `${normalizedPrefix}/vectorManager:agentConfig${querySuffix}`,
      agentHeartbeatEndpoint: `${normalizedPrefix}/vectorManager:agentHeartbeat`,
      publishedRevision: stored?.publishedRevision ?? null,
      publishedHash: stored?.publishedHash ?? null,
      reportedHash: stored?.reportedHash ?? null,
      reportedVectorVersion: stored?.reportedVectorVersion ?? null,
      syncStatus: stored?.syncStatus || 'never',
      lastHeartbeatAt: toIsoOrNull(stored?.lastHeartbeatAt),
      lastIngestAt: toIsoOrNull(stored?.lastIngestAt),
      lastSyncError: stored?.lastSyncError ?? null,
      revision: stored?.revision || 0,
      source,
      envVariables: ['VECTOR_API_URL', 'VECTOR_METRICS_URL', 'VECTOR_INGEST_TOKEN', 'VECTOR_RETENTION_DAYS'],
      legacyRollbackPreserved: Boolean(stored?.url),
    };
  }

  async validateCandidateEndpoints(values: Record<string, unknown>): Promise<{
    resolved: DirectEndpoints;
    rawApiInput: string;
    rawMetricsInput: string;
  }> {
    if (typeof values.apiUrl !== 'string' || typeof values.metricsUrl !== 'string') {
      throw new VectorManagerError(400, 'Invalid Vector endpoint URL');
    }
    const rawApiInput = values.apiUrl.trim();
    const rawMetricsInput = values.metricsUrl.trim();
    const expandedApi = await expandEnvTemplate(rawApiInput, this.envBridge);
    const expandedMetrics = await expandEnvTemplate(rawMetricsInput, this.envBridge);
    const apiUrl = normalizeEndpointUrl(expandedApi, '/health');
    const metricsUrl = normalizeEndpointUrl(expandedMetrics, '/metrics');
    return {
      resolved: { apiUrl, metricsUrl },
      rawApiInput,
      rawMetricsInput,
    };
  }

  async probeCurrent(
    connectionId = DEFAULT_CONNECTION_ID,
    now = new Date(),
  ): Promise<{
    connectionId: string;
    environment: string;
    mode: ConnectionMode;
    configured: boolean;
    retentionDays: number;
    probe: ProbeResult;
  }> {
    const id = normalizeConnectionId(connectionId);
    const resolved = await this.resolveEndpoints(id);
    const environment = resolved.record?.environment || DEFAULT_ENVIRONMENT;

    if (resolved.mode === 'outbound') {
      const hbMs = resolved.record?.lastHeartbeatAt ? new Date(resolved.record.lastHeartbeatAt).getTime() : NaN;
      const ingestMs = resolved.record?.lastIngestAt ? new Date(resolved.record.lastIngestAt).getTime() : NaN;
      const lastSeenMs =
        Number.isFinite(hbMs) && Number.isFinite(ingestMs)
          ? Math.max(hbMs, ingestMs)
          : Number.isFinite(hbMs)
            ? hbMs
            : ingestMs;
      const recentlySeen = Number.isFinite(lastSeenMs) && now.getTime() - lastSeenMs <= OUTBOUND_LIVE_WINDOW_MS;
      const healthy = recentlySeen && resolved.record?.syncStatus !== 'failed';
      return {
        connectionId: id,
        environment,
        mode: 'outbound',
        configured: resolved.configured,
        retentionDays: resolved.retentionDays,
        probe: {
          reachable: recentlySeen,
          vectorHealthy: healthy,
          metricsAvailable: false,
          metrics: [],
        },
      };
    }

    if (!resolved.configured || !resolved.endpoints) {
      return {
        connectionId: id,
        environment,
        mode: 'direct',
        configured: false,
        retentionDays: resolved.retentionDays,
        probe: { reachable: false, vectorHealthy: false, metricsAvailable: false, metrics: [] },
      };
    }
    const probe = await this.directClient.probe(resolved.endpoints);
    return {
      connectionId: id,
      environment,
      mode: 'direct',
      configured: true,
      retentionDays: resolved.retentionDays,
      probe,
    };
  }

  async test(values: Record<string, unknown>) {
    if (values.mode === 'outbound') {
      return {
        connected: true,
        vectorHealthy: true,
        metricsAvailable: false,
      };
    }
    const { resolved } = await this.validateCandidateEndpoints(values);
    const probe = await this.directClient.probe(resolved);
    if (!probe.reachable) {
      throw new VectorManagerError(503, 'Vector endpoint is unreachable');
    }
    return {
      connected: true,
      vectorHealthy: probe.vectorHealthy,
      metricsAvailable: probe.metricsAvailable,
    };
  }

  async save(values: Record<string, unknown>, actor: string, apiPrefix = '/api') {
    const connectionId = normalizeConnectionId(values.connectionId ?? values.id, DEFAULT_CONNECTION_ID);
    if (!Number.isSafeInteger(values.revision) || Number(values.revision) < 0) {
      throw new VectorManagerError(400, 'Invalid connection revision');
    }

    const mode: ConnectionMode = values.mode === 'outbound' ? 'outbound' : 'direct';
    const stored = await this.getRecordOrDefault(connectionId);
    const nameRaw = typeof values.name === 'string' ? values.name.trim() : '';
    const name =
      nameRaw.slice(0, 128) ||
      stored?.name ||
      (connectionId === DEFAULT_CONNECTION_ID ? 'Default Vector Agent' : connectionId);
    const environment = normalizeEnvironmentName(values.environment ?? stored?.environment, DEFAULT_ENVIRONMENT);
    const enabled = values.enabled === undefined ? stored?.enabled !== false : Boolean(values.enabled);

    let retentionDays = await this.retentionDays(stored);
    if (values.retentionDays !== undefined && values.retentionDays !== '') {
      const candidateRet = Number(values.retentionDays);
      if (!Number.isInteger(candidateRet) || candidateRet < 1 || candidateRet > 365) {
        throw new VectorManagerError(400, 'Invalid retention days');
      }
      retentionDays = candidateRet;
    }

    let resolvedEndpoints: DirectEndpoints | null = null;
    let rawApiInput = '';
    let rawMetricsInput = '';
    if (mode === 'direct') {
      const validated = await this.validateCandidateEndpoints(values);
      resolvedEndpoints = validated.resolved;
      rawApiInput = validated.rawApiInput;
      rawMetricsInput = validated.rawMetricsInput;
    } else {
      if (typeof values.apiUrl === 'string' && values.apiUrl.trim()) {
        const expApi = await expandEnvTemplate(values.apiUrl.trim(), this.envBridge);
        rawApiInput = normalizeEndpointUrl(expApi, '/health');
      }
      if (typeof values.metricsUrl === 'string' && values.metricsUrl.trim()) {
        const expMet = await expandEnvTemplate(values.metricsUrl.trim(), this.envBridge);
        rawMetricsInput = normalizeEndpointUrl(expMet, '/metrics');
      }
    }

    const useEnvFallback = connectionId === DEFAULT_CONNECTION_ID;
    const existingEnvToken = useEnvFallback ? await this.envBridge.get('VECTOR_INGEST_TOKEN') : undefined;

    let plainIngestToken: string | undefined;
    let encryptedIngestToken = stored?.encryptedIngestToken ?? null;
    let computedTokenHash: string | null = stored?.tokenHash ?? null;
    const rawIngestToken = values.ingestToken;

    if (rawIngestToken !== undefined && rawIngestToken !== '') {
      if (typeof rawIngestToken !== 'string' || /[\r\n]/.test(rawIngestToken)) {
        throw new VectorManagerError(400, 'Invalid ingest credential');
      }
      const trimmedToken = rawIngestToken.trim();
      const expandedToken = await expandEnvTemplate(trimmedToken, this.envBridge);
      if (expandedToken.length < 32 || expandedToken.length > 4096 || /[\r\n]/.test(expandedToken)) {
        throw new VectorManagerError(400, 'Invalid ingest credential');
      }
      const usesEnvRef = isSingleEnvTemplate(trimmedToken);
      plainIngestToken = usesEnvRef ? undefined : expandedToken;
      computedTokenHash = usesEnvRef ? null : tokenDigest(expandedToken);
      encryptedIngestToken = await this.sealIngestToken(usesEnvRef ? trimmedToken : expandedToken);
    } else if (!encryptedIngestToken && (!existingEnvToken || existingEnvToken.length < 32)) {
      throw new VectorManagerError(400, 'Ingest token is required');
    }

    let storedApiValue: string | null = rawApiInput || null;
    let storedMetricsValue: string | null = rawMetricsInput || null;

    if (connectionId === DEFAULT_CONNECTION_ID && mode === 'direct' && resolvedEndpoints) {
      const toSync: Array<{ name: string; value: string; secret?: boolean }> = [];
      if (!isSingleEnvTemplate(rawApiInput)) {
        toSync.push({ name: 'VECTOR_API_URL', value: resolvedEndpoints.apiUrl, secret: false });
      }
      if (!isSingleEnvTemplate(rawMetricsInput)) {
        toSync.push({ name: 'VECTOR_METRICS_URL', value: resolvedEndpoints.metricsUrl, secret: false });
      }
      if (plainIngestToken) {
        toSync.push({ name: 'VECTOR_INGEST_TOKEN', value: plainIngestToken, secret: true });
      }
      const syncedToNocoBaseEnv =
        toSync.length > 0 && this.envBridge.upsert ? await this.envBridge.upsert(toSync) : false;
      if (this.envBridge.ensureMissing) {
        await this.envBridge.ensureMissing([
          { name: 'VECTOR_RETENTION_DAYS', value: String(retentionDays), secret: false },
        ]);
      }

      storedApiValue =
        syncedToNocoBaseEnv && !isSingleEnvTemplate(rawApiInput)
          ? '{{$env.VECTOR_API_URL}}'
          : isSingleEnvTemplate(rawApiInput)
            ? rawApiInput
            : resolvedEndpoints.apiUrl;
      storedMetricsValue =
        syncedToNocoBaseEnv && !isSingleEnvTemplate(rawMetricsInput)
          ? '{{$env.VECTOR_METRICS_URL}}'
          : isSingleEnvTemplate(rawMetricsInput)
            ? rawMetricsInput
            : resolvedEndpoints.metricsUrl;
      if (syncedToNocoBaseEnv && plainIngestToken) {
        encryptedIngestToken = await this.sealIngestToken('{{$env.VECTOR_INGEST_TOKEN}}');
        computedTokenHash = null;
      }
    } else if (mode === 'direct' && resolvedEndpoints) {
      storedApiValue = isSingleEnvTemplate(rawApiInput) ? rawApiInput : resolvedEndpoints.apiUrl;
      storedMetricsValue = isSingleEnvTemplate(rawMetricsInput) ? rawMetricsInput : resolvedEndpoints.metricsUrl;
    }

    const expectedRevision = Number(values.revision);
    const requestId =
      typeof values.requestId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(values.requestId)
        ? values.requestId
        : undefined;

    if (connectionId === DEFAULT_CONNECTION_ID && !this.store.writeConnection) {
      const updated = await this.store.write(
        expectedRevision,
        {
          apiUrl: storedApiValue || '',
          metricsUrl: storedMetricsValue || '',
          encryptedIngestToken,
          revision: expectedRevision + 1,
          updatedBy: actor,
        },
        requestId,
      );
      if (!updated) {
        throw new VectorManagerError(409, 'Connection changed; reload before saving');
      }
    } else if (this.store.writeConnection) {
      const updated = await this.store.writeConnection(
        connectionId,
        expectedRevision,
        {
          name,
          environment,
          mode,
          apiUrl: storedApiValue,
          metricsUrl: storedMetricsValue,
          encryptedIngestToken,
          tokenHash: computedTokenHash,
          retentionDays,
          enabled,
          revision: expectedRevision + 1,
          updatedBy: actor,
        },
        requestId,
      );
      if (!updated) {
        throw new VectorManagerError(409, 'Connection changed; reload before saving');
      }
    } else {
      throw new VectorManagerError(503, 'Multi-connection store unavailable');
    }

    const probe =
      mode === 'direct' && resolvedEndpoints
        ? await this.directClient.probe(resolvedEndpoints)
        : { reachable: true, vectorHealthy: true, metricsAvailable: false, metrics: [] };

    return {
      ...(await this.describe(apiPrefix, connectionId)),
      reachable: probe.reachable,
      vectorHealthy: probe.vectorHealthy,
      metricsAvailable: probe.metricsAvailable,
    };
  }

  async deleteConnection(values: Record<string, unknown>, actor: string) {
    const connectionId = normalizeConnectionId(values.connectionId ?? values.id, '');
    if (!connectionId) {
      throw new VectorManagerError(400, 'Invalid connection ID');
    }
    if (connectionId === DEFAULT_CONNECTION_ID) {
      throw new VectorManagerError(400, 'Default connection cannot be deleted');
    }
    if (!this.store.deleteConnection) {
      throw new VectorManagerError(503, 'Multi-connection store unavailable');
    }
    const requestId =
      typeof values.requestId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(values.requestId)
        ? values.requestId
        : undefined;
    const removed = await this.store.deleteConnection(connectionId, actor, requestId);
    if (!removed) {
      throw new VectorManagerError(404, 'Connection not found');
    }
    return { deleted: true, connectionId };
  }

  async touchIngest(connectionId: string, now = new Date()): Promise<void> {
    if (!this.store.touchConnectionIngest) return;
    await this.store.touchConnectionIngest(connectionId, now).catch(() => undefined);
  }

  async recordHeartbeat(connectionId: string, payload: Record<string, unknown>, now = new Date()) {
    const activeHash =
      typeof payload.activeHash === 'string' && /^[a-f0-9]{64}$/i.test(payload.activeHash.trim())
        ? payload.activeHash.trim().toLowerCase()
        : null;
    const vectorVersion =
      typeof payload.vectorVersion === 'string' ? String(redact(payload.vectorVersion)).slice(0, 64) : null;
    const status: 'applied' | 'failed' = payload.status === 'failed' ? 'failed' : 'applied';
    const errorMsg =
      typeof payload.error === 'string' && payload.error.trim()
        ? String(redact(payload.error.trim())).slice(0, 1024)
        : null;

    if (this.store.recordHeartbeat) {
      await this.store.recordHeartbeat(connectionId, {
        reportedHash: activeHash,
        reportedVectorVersion: vectorVersion,
        status,
        lastSyncError: status === 'failed' ? errorMsg || 'Configuration reload failed' : null,
        now,
      });
    }
    return { ok: true, connectionId, receivedAt: now.toISOString() };
  }
}
