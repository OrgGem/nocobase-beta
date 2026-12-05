/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { MetricSample, parseMetrics, VectorManagerError } from './domain';

const INGEST_TOKEN_AAD = 'vector-manager:ingest-token:v1';
const MAX_HEALTH_RESPONSE_BYTES = 64 * 1024;
const MAX_METRICS_RESPONSE_BYTES = 1024 * 1024;
const PROBE_TIMEOUT_MS = 5000;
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

export interface ConnectionWriteValues {
  apiUrl: string;
  metricsUrl: string;
  encryptedIngestToken: string | null;
  revision: number;
  updatedBy: string;
}

export interface ConnectionStore {
  read(): Promise<StoredConnection | null>;
  write(expectedRevision: number, values: ConnectionWriteValues, requestId?: string): Promise<boolean>;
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

  async resolveEndpoints(): Promise<{
    configured: boolean;
    endpoints: DirectEndpoints | null;
    source: 'database' | 'nocobase-env' | 'unconfigured';
    revision: number;
    retentionDays: number;
  }> {
    const stored = await this.store.read();
    const retentionDays = await this.retentionDays(stored);
    const envApi = await this.envBridge.get('VECTOR_API_URL');
    const envMetrics = await this.envBridge.get('VECTOR_METRICS_URL');
    const rawApi = stored?.apiUrl || envApi || '';
    const rawMetrics = stored?.metricsUrl || envMetrics || '';
    // Deliberately never infer direct Vector endpoints from legacy controller `stored.url`.
    if (!rawApi || !rawMetrics) {
      return {
        configured: false,
        endpoints: null,
        source: 'unconfigured',
        revision: stored?.revision || 0,
        retentionDays,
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
      endpoints: { apiUrl, metricsUrl },
      source: fromEnv ? 'nocobase-env' : 'database',
      revision: stored?.revision || 0,
      retentionDays,
    };
  }

  async currentIngestToken(): Promise<string | null> {
    const stored = await this.store.read();
    const envToken = await this.envBridge.get('VECTOR_INGEST_TOKEN');
    if (stored?.encryptedIngestToken) {
      const opened = await this.openIngestToken(stored.encryptedIngestToken);
      const resolved = await expandEnvTemplate(opened, this.envBridge);
      return resolved.length >= 32 ? resolved : null;
    }
    if (envToken && envToken.length >= 32) return envToken;
    return null;
  }

  async describe(apiPrefix = '/api') {
    const stored = await this.store.read();
    const envApi = (await this.envBridge.get('VECTOR_API_URL')) || '';
    const envMetrics = (await this.envBridge.get('VECTOR_METRICS_URL')) || '';
    const envIngest = await this.envBridge.get('VECTOR_INGEST_TOKEN');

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
    if (rawApi && rawMetrics) {
      try {
        const resolved = await this.resolveEndpoints();
        configured = resolved.configured;
      } catch {
        configured = false;
      }
    }

    const ingestSource: 'nocobase-env' | 'database' | 'none' = envIngest
      ? 'nocobase-env'
      : stored?.encryptedIngestToken
        ? 'database'
        : 'none';
    const normalizedPrefix = apiPrefix.endsWith('/') ? apiPrefix.slice(0, -1) : apiPrefix;
    const source: 'nocobase-env' | 'database' | 'unconfigured' =
      rawApi && rawMetrics
        ? !stored?.apiUrl || isSingleEnvTemplate(rawApi)
          ? 'nocobase-env'
          : 'database'
        : 'unconfigured';

    return {
      configured,
      apiUrl,
      metricsUrl,
      hasIngestToken: Boolean(envIngest || stored?.encryptedIngestToken),
      ingestSource,
      ingestEndpoint: `${normalizedPrefix}/vectorManager:ingestLogs`,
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

  async probeCurrent(): Promise<{
    configured: boolean;
    retentionDays: number;
    probe: ProbeResult;
  }> {
    const resolved = await this.resolveEndpoints();
    if (!resolved.configured || !resolved.endpoints) {
      return {
        configured: false,
        retentionDays: resolved.retentionDays,
        probe: { reachable: false, vectorHealthy: false, metricsAvailable: false, metrics: [] },
      };
    }
    const probe = await this.directClient.probe(resolved.endpoints);
    return { configured: true, retentionDays: resolved.retentionDays, probe };
  }

  async test(values: Record<string, unknown>) {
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
    if (!Number.isSafeInteger(values.revision) || Number(values.revision) < 0) {
      throw new VectorManagerError(400, 'Invalid connection revision');
    }
    const { resolved, rawApiInput, rawMetricsInput } = await this.validateCandidateEndpoints(values);
    const stored = await this.store.read();
    const existingEnvToken = await this.envBridge.get('VECTOR_INGEST_TOKEN');

    let plainIngestToken: string | undefined;
    let encryptedIngestToken = stored?.encryptedIngestToken ?? null;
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
      plainIngestToken = isSingleEnvTemplate(trimmedToken) ? undefined : expandedToken;
      encryptedIngestToken = await this.sealIngestToken(
        isSingleEnvTemplate(trimmedToken) ? trimmedToken : expandedToken,
      );
    } else if (!encryptedIngestToken && (!existingEnvToken || existingEnvToken.length < 32)) {
      throw new VectorManagerError(400, 'Ingest token is required');
    }

    // Sync plain values into NocoBase Variables & Secrets (`environmentVariables`) when available so
    // admins can inspect/rotate them centrally across HA nodes without container env overrides.
    const toSync: Array<{ name: string; value: string; secret?: boolean }> = [];
    if (!isSingleEnvTemplate(rawApiInput)) {
      toSync.push({ name: 'VECTOR_API_URL', value: resolved.apiUrl, secret: false });
    }
    if (!isSingleEnvTemplate(rawMetricsInput)) {
      toSync.push({ name: 'VECTOR_METRICS_URL', value: resolved.metricsUrl, secret: false });
    }
    if (plainIngestToken) {
      toSync.push({ name: 'VECTOR_INGEST_TOKEN', value: plainIngestToken, secret: true });
    }
    const syncedToNocoBaseEnv =
      toSync.length > 0 && this.envBridge.upsert ? await this.envBridge.upsert(toSync) : false;
    if (this.envBridge.ensureMissing) {
      await this.envBridge.ensureMissing([
        { name: 'VECTOR_RETENTION_DAYS', value: String(await this.retentionDays(stored)), secret: false },
      ]);
    }

    const storedApiValue =
      syncedToNocoBaseEnv && !isSingleEnvTemplate(rawApiInput)
        ? '{{$env.VECTOR_API_URL}}'
        : isSingleEnvTemplate(rawApiInput)
          ? rawApiInput
          : resolved.apiUrl;
    const storedMetricsValue =
      syncedToNocoBaseEnv && !isSingleEnvTemplate(rawMetricsInput)
        ? '{{$env.VECTOR_METRICS_URL}}'
        : isSingleEnvTemplate(rawMetricsInput)
          ? rawMetricsInput
          : resolved.metricsUrl;
    if (syncedToNocoBaseEnv && plainIngestToken) {
      encryptedIngestToken = await this.sealIngestToken('{{$env.VECTOR_INGEST_TOKEN}}');
    }

    const expectedRevision = Number(values.revision);
    const requestId =
      typeof values.requestId === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(values.requestId)
        ? values.requestId
        : undefined;
    const updated = await this.store.write(
      expectedRevision,
      {
        apiUrl: storedApiValue,
        metricsUrl: storedMetricsValue,
        encryptedIngestToken,
        revision: expectedRevision + 1,
        updatedBy: actor,
      },
      requestId,
    );
    if (!updated) {
      throw new VectorManagerError(409, 'Connection changed; reload before saving');
    }
    const probe = await this.directClient.probe(resolved);
    return {
      ...(await this.describe(apiPrefix)),
      reachable: probe.reachable,
      vectorHealthy: probe.vectorHealthy,
      metricsAvailable: probe.metricsAvailable,
    };
  }
}
