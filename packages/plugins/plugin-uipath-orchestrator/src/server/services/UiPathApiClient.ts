// SPDX-License-Identifier: Apache-2.0

/**
 * UiPath API Client
 *
 * Handles OAuth2 client_credentials auth, OData query building, folder scope headers,
 * token caching, and retry logic for both Automation Cloud and on-prem Orchestrator.
 *
 * Design decisions:
 * - Does NOT depend on the @uipath/orchestrator-nodejs package (outdated, uses legacy auth).
 * - Owns its own OAuth2 client_credentials flow with 60s pre-expiry refresh.
 * - Folder context prefers FolderKey (modern folders) for both cloud and on-prem;
 *   OrganizationUnitId is the fallback for classic folders / Organization Units.
 * - Default folder context is only sent to endpoints that support UiPath folder headers.
 * - OData query builder for $top/$skip/$filter/$select/$expand/$orderby/$count.
 * - Uses undici's fetch (not global fetch) so the `dispatcher` option works correctly
 *   for ignoreSsl / custom TLS settings. Global fetch silently ignores `dispatcher`,
 *   which causes unhandled rejections on self-signed / HTTP-only environments.
 */

import type { UiPathInstanceConfig, FolderContext, ODataQuery, UiPathRequestOptions, TokenCacheEntry } from './types';
import { fetch as undiciFetch, Agent } from 'undici';

const TOKEN_REFRESH_BUFFER_MS = 60_000; // Refresh 60s before expiry
const DEFAULT_TIMEOUT_MS = 15_000;
const TOKEN_TIMEOUT_MS = 10_000; // Timeout for token acquisition
const DEFAULT_CLOUD_BASE_URL = 'https://cloud.uipath.com';
export const DEFAULT_UIPATH_SCOPES =
  'OR.Folders.Read OR.Jobs.Read OR.Monitoring.Read OR.Queues.Read OR.Execution.Read OR.Assets.Read OR.Robots.Read OR.Machines.Read OR.Users.Read OR.License.Read';
const FOLDER_SCOPED_ENDPOINTS = [
  /^\/api\/Stats\/GetCountStats(?:[/?]|$)/i,
  /^\/api\/Stats\/GetJobsStats(?:[/?]|$)/i,
  /^\/odata\/Assets(?:[(/]|$)/i,
  /^\/odata\/Jobs(?:[(/]|$)/i,
  /^\/odata\/ProcessSchedules(?:[(/]|$)/i,
  /^\/odata\/QueueDefinitions(?:[(/]|$)/i,
  /^\/odata\/QueueItems(?:[(/]|$)/i,
  /^\/odata\/Queues(?:[(/]|$)/i,
  /^\/odata\/Releases(?:[(/]|$)/i,
  /^\/odata\/RobotLogs(?:[(/]|$)/i,
  /^\/odata\/Robots(?:[(/]|$)/i,
  /^\/odata\/Sessions$/i,
];
const TENANT_SCOPED_ENDPOINTS = [
  /^\/odata\/Folders(?:[(/]|$)/i,
  /^\/odata\/Machines(?:[(/]|$)/i,
  /^\/odata\/Users(?:[(/]|$)/i,
  /^\/odata\/Sessions\/UiPath\.Server\.Configuration\.OData\.GetGlobalSessions(?:[(/]|$)/i,
  /^\/odata\/Robots\/UiPath\.Server\.Configuration\.OData\.GetConfiguredRobots(?:[(/]|$)/i,
];

function normalizeScopes(scopes?: string): string {
  const trimmedScopes = scopes?.trim();
  if (!trimmedScopes || trimmedScopes === 'OR.Default') {
    return DEFAULT_UIPATH_SCOPES;
  }
  return trimmedScopes;
}

export class UiPathApiClient {
  private tokenCache: TokenCacheEntry | null = null;
  private tokenPromise: Promise<string> | null = null;
  private insecureDispatcher: Agent | null = null;
  private config: UiPathInstanceConfig;

  constructor(config: UiPathInstanceConfig) {
    const normalizedConfig = {
      ...config,
      baseUrl: config.baseUrl?.trim(),
      apiBaseUrl: config.apiBaseUrl?.trim(),
      tokenUrl: config.tokenUrl?.trim(),
      clientId: config.clientId?.trim(),
      scopes: normalizeScopes(config.scopes),
    };
    this.config = {
      ...normalizedConfig,
      apiBaseUrl: normalizedConfig.apiBaseUrl?.replace(/\/+$/, '') || this.buildApiBaseUrl(normalizedConfig),
      tokenUrl: normalizedConfig.tokenUrl || this.buildTokenUrl(normalizedConfig),
    };
  }

  // ─── URL Construction ──────────────────────────────────────────────

  private buildApiBaseUrl(config: UiPathInstanceConfig): string {
    const base = (config.baseUrl || '').replace(/\/+$/, '');
    if (!base) return '';

    if (config.deploymentType === 'onPrem') {
      // Use baseUrl as-is; don't assume a /orchestrator sub-path.
      // On-prem deployments may serve Orchestrator at root, under a custom
      // virtual directory, or behind a reverse proxy with arbitrary path mapping.
      return base;
    }

    // Cloud: https://cloud.uipath.com/{accountLogicalName}/{tenantLogicalName}/orchestrator_
    if (config.accountLogicalName && config.tenantLogicalName) {
      const cloudBase = (config.baseUrl || DEFAULT_CLOUD_BASE_URL).replace(/\/+$/, '');
      return `${cloudBase}/${config.accountLogicalName}/${config.tenantLogicalName}/orchestrator_`;
    }

    return base;
  }

  private buildTokenUrl(config: UiPathInstanceConfig): string {
    const base = (config.baseUrl || DEFAULT_CLOUD_BASE_URL).replace(/\/+$/, '');

    if (config.deploymentType === 'onPrem') {
      if (/\/identity\/connect\/token$/i.test(base)) return base;
      if (/\/identity$/i.test(base)) return `${base}/connect/token`;

      // Identity is a sibling of Orchestrator on the same host. Strip any
      // /orchestrator suffix to reach the Identity server root.
      const identityBase = base.replace(/\/orchestrator_?$/i, '');
      return `${identityBase}/identity/connect/token`;
    }

    // Cloud: the identity_ service is scoped to account + tenant.
    // https://cloud.uipath.com/{account}/{tenant}/identity_/connect/token
    if (config.accountLogicalName && config.tenantLogicalName) {
      return `${base}/${config.accountLogicalName}/${config.tenantLogicalName}/identity_/connect/token`;
    }

    return `${base}/identity_/connect/token`;
  }

  /**
   * Build fetch options with proper dispatcher for SSL/TLS handling.
   * Reuses a single undici Agent per client to avoid leaking socket pools on every request.
   */
  private getFetchOptions(signal?: AbortSignal): Record<string, unknown> {
    const options: Record<string, unknown> = {};
    if (signal) options.signal = signal;
    if (this.config.ignoreSsl) {
      if (!this.insecureDispatcher) {
        this.insecureDispatcher = new Agent({
          connect: {
            rejectUnauthorized: false,
          },
        });
      }
      options.dispatcher = this.insecureDispatcher;
    }
    return options;
  }

  /** Close reusable HTTP dispatcher resources when evicting or stopping the client. */
  async close(): Promise<void> {
    const dispatcher = this.insecureDispatcher;
    this.insecureDispatcher = null;
    if (dispatcher) {
      await dispatcher.close().catch(() => {});
    }
  }

  /**
   * Wrapper around undici fetch that catches network-level errors
   * to prevent unhandled rejections from crashing the process.
   */
  private async safeFetch(url: string, init: Record<string, any>): Promise<Response> {
    try {
      return await (undiciFetch as any)(url, init);
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        throw err;
      }

      // Normalize network errors into a standard Error with context
      const code = err?.code || err?.cause?.code || '';
      const message = err?.message || 'Network request failed';
      const sslHint = this.getSslErrorHint(code, message);
      const networkError = new Error(`UiPath connection error [${code}]: ${message}${sslHint}`);
      (networkError as any).statusCode = 503;
      throw networkError;
    }
  }

  private getSslErrorHint(code: string, message: string): string {
    const value = `${code} ${message}`.toUpperCase();
    const sslCodes = [
      'CERT_HAS_EXPIRED',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_GET_ISSUER_CERT',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'ERR_TLS_CERT_ALTNAME_INVALID',
    ];

    if (!sslCodes.some((sslCode) => value.includes(sslCode))) {
      return '';
    }

    if (this.config.ignoreSsl) {
      return ' (Ignore SSL is enabled, but the TLS handshake still failed. Check protocol/cipher support and the server certificate chain.)';
    }

    return ' (This looks like a TLS/certificate validation error. Enable "Ignore SSL" for a quick on-prem test, or install/fix the Orchestrator certificate chain.)';
  }

  // ─── OAuth2 Token ──────────────────────────────────────────────────

  private async getAccessToken(): Promise<string> {
    // Check cached token (with 60s buffer)
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAt - TOKEN_REFRESH_BUFFER_MS) {
      return this.tokenCache.accessToken;
    }

    // Coalesce concurrent token requests
    if (this.tokenPromise) {
      return this.tokenPromise;
    }

    this.tokenPromise = this.fetchToken();
    try {
      return await this.tokenPromise;
    } finally {
      this.tokenPromise = null;
    }
  }

  private async fetchToken(): Promise<string> {
    const { tokenUrl, clientId, clientSecret, scopes } = this.config;

    if (!tokenUrl) {
      throw new Error('UiPath token URL is not configured. Check your instance settings.');
    }

    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      scope: scopes,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);

    try {
      const res = await this.safeFetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        ...this.getFetchOptions(controller.signal),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`UiPath OAuth token error ${res.status}: ${text}`);
      }

      const data = (await res.json()) as any;
      const expiresIn = (data.expires_in || 3600) * 1000; // ms

      this.tokenCache = {
        accessToken: data.access_token,
        expiresAt: Date.now() + expiresIn,
      };

      return data.access_token;
    } catch (err: any) {
      // Re-throw with better context for connection failures
      if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        throw new Error(
          `UiPath token request timed out after ${TOKEN_TIMEOUT_MS}ms. Check that the token URL is reachable: ${tokenUrl}`,
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Force-clear cached token (useful after 401 retry). */
  clearToken(): void {
    this.tokenCache = null;
    this.tokenPromise = null;
  }

  // ─── Folder Header Resolution ─────────────────────────────────────

  private buildFolderHeaders(endpoint: string, folder?: FolderContext): Record<string, string> {
    const cleanEndpoint = endpoint.split('?')[0];
    const isTenantScoped = TENANT_SCOPED_ENDPOINTS.some((pattern) => pattern.test(cleanEndpoint));
    if (isTenantScoped) {
      return {};
    }

    const explicitFolder = Boolean(folder?.folderKey || folder?.folderId || folder?.folderPath);
    const isFolderScoped = FOLDER_SCOPED_ENDPOINTS.some((pattern) => pattern.test(cleanEndpoint));
    if (!explicitFolder && !isFolderScoped) {
      return {};
    }

    const ctx = folder || {
      folderId: this.config.defaultFolderId,
      folderKey: this.config.defaultFolderKey,
      folderPath: this.config.defaultFolderPath,
    };

    const headers: Record<string, string> = {};

    // FolderKey works for both cloud and on-prem modern folders (2020.10+).
    // OrganizationUnitId is the fallback for classic folders / Organization Units.
    if (ctx.folderKey) {
      headers['X-UIPATH-FolderKey'] = ctx.folderKey;
    } else if (ctx.folderId) {
      headers['X-UIPATH-OrganizationUnitId'] = String(ctx.folderId);
    } else if (ctx.folderPath) {
      headers['X-UIPATH-FolderPath'] = ctx.folderPath;
    }

    return headers;
  }

  // ─── OData Query Builder ──────────────────────────────────────────

  static buildODataParams(query?: ODataQuery & Record<string, any>): URLSearchParams {
    const params = new URLSearchParams();
    if (!query) return params;

    const odataKeys = ['$top', '$skip', '$filter', '$select', '$expand', '$orderby', '$count'];
    for (const key of odataKeys) {
      const shortKey = key.replace('$', '') as keyof ODataQuery;
      const val = query[key] ?? query[shortKey];
      if (val !== undefined && val !== null) {
        params.set(key, String(val));
      }
    }

    // Pass through any non-OData query params
    for (const [key, val] of Object.entries(query)) {
      if (!odataKeys.includes(key) && !odataKeys.includes(`$${key}`) && val !== undefined) {
        params.set(key, String(val));
      }
    }

    return params;
  }

  // ─── Core Request ─────────────────────────────────────────────────

  async request<T = any>(method: string, endpoint: string, options: UiPathRequestOptions = {}): Promise<T> {
    const { query, body, folder, timeout = DEFAULT_TIMEOUT_MS } = options;

    const token = await this.getAccessToken();

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...this.buildFolderHeaders(endpoint, folder),
    };
    if (this.config.deploymentType !== 'onPrem' && this.config.tenantName) {
      headers['X-UIPATH-TenantName'] = this.config.tenantName;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const qs = UiPathApiClient.buildODataParams(query);
    const qsStr = qs.toString();
    const sep = endpoint.includes('?') ? '&' : '?';
    const url = `${this.config.apiBaseUrl}${endpoint}${qsStr ? `${sep}${qsStr}` : ''}`;

    // Each attempt gets its own AbortController so that timeout doesn't leak across retries
    const doFetch = async (authToken: string): Promise<Response> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const attemptHeaders = { ...headers, Authorization: `Bearer ${authToken}` };
        const res = await this.safeFetch(url, {
          method,
          headers: attemptHeaders,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          ...this.getFetchOptions(controller.signal),
        });
        return res;
      } catch (err: any) {
        if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
          throw new Error(`UiPath API request timed out after ${timeout}ms: ${method} ${endpoint}`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };

    const res = await doFetch(token);

    // 401 → clear token and retry once with fresh credentials
    if (res.status === 401) {
      this.clearToken();
      const retryToken = await this.getAccessToken();
      const retryRes = await doFetch(retryToken);

      if (!retryRes.ok) {
        const text = await retryRes.text().catch(() => '');
        const err = new Error(`UiPath API error ${retryRes.status}: ${text}`);
        (err as any).statusCode = retryRes.status;
        throw err;
      }

      return this.parseResponse<T>(retryRes);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`UiPath API error ${res.status}: ${text}`);
      (err as any).statusCode = res.status;
      throw err;
    }

    return this.parseResponse<T>(res);
  }

  private async parseResponse<T>(res: Response): Promise<T> {
    if (res.status === 204) {
      return undefined as unknown as T;
    }
    const contentType = res.headers?.get?.('content-type') || '';
    const text = await res.text();
    if (!text.trim()) {
      return (contentType.includes('application/json') ? null : '') as unknown as T;
    }
    if (contentType.includes('application/json')) {
      return JSON.parse(text) as T;
    }
    return text as unknown as T;
  }

  // ─── Convenience Methods ──────────────────────────────────────────

  async get<T = any>(endpoint: string, options?: Omit<UiPathRequestOptions, 'body'>): Promise<T> {
    return this.request<T>('GET', endpoint, options);
  }

  async post<T = any>(endpoint: string, body?: any, options?: UiPathRequestOptions): Promise<T> {
    return this.request<T>('POST', endpoint, { ...options, body });
  }

  async put<T = any>(endpoint: string, body?: any, options?: UiPathRequestOptions): Promise<T> {
    return this.request<T>('PUT', endpoint, { ...options, body });
  }

  async patch<T = any>(endpoint: string, body?: any, options?: UiPathRequestOptions): Promise<T> {
    return this.request<T>('PATCH', endpoint, { ...options, body });
  }

  async delete<T = any>(endpoint: string, options?: UiPathRequestOptions): Promise<T> {
    return this.request<T>('DELETE', endpoint, options);
  }

  // ─── Health Check ─────────────────────────────────────────────────

  async testConnection(): Promise<{ status: string; latencyMs: number; message?: string }> {
    const start = Date.now();
    try {
      // Test token acquisition first so auth/TLS errors are easier to distinguish
      // from Orchestrator permission errors on the health endpoint.
      await this.getAccessToken();
      await this.get('/odata/Folders', { query: { $top: 1 } });
      return { status: 'healthy', latencyMs: Date.now() - start };
    } catch (error: any) {
      return {
        status: 'unhealthy',
        latencyMs: Date.now() - start,
        message: error.message,
      };
    }
  }

  // ─── Accessor ─────────────────────────────────────────────────────

  getConfig(): Readonly<UiPathInstanceConfig> {
    return this.config;
  }
}
