/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export interface N8nPrometheusEntry {
  labels: Record<string, string>;
  value: number;
}

export interface N8nMetricsSnapshotData {
  timestamp: number;
  cpu: number;
  memoryRss: number;
  heapUsed: number;
  heapTotal: number;
  externalMemory: number;
  openFds: number;
  eventLoopLag: number;
  eventLoopP99: number;
  activeHandles: number;
  activeRequests: number;
  queueWaiting: number;
  queueActive: number;
  queueCompleted: number;
  queueFailed: number;
  activeWorkflows: number;
  workflowExecCount: number;
  workflowExecFailedCount: number;
  workflowExecDurationSum: number;
  httpRequestsTotal: number;
  httpErrorsTotal: number;
  aiToolCallsTotal: number;
  aiTokensTotal: number;
  aiCostUsdTotal: number;
  aiActiveRuns: number;
  n8nVersion: string | null;
  nodeVersion: string | null;
  instanceRole: 'leader' | 'follower' | null;
}

export interface N8nWebhookInvokeResult {
  ok: boolean;
  status: number;
  durationMs: number;
  contentType: string;
  body: unknown;
}

export class N8nApiClient {
  constructor(
    private baseUrl: string,
    private apiKey: string,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private async request<T = unknown>(
    path: string,
    options: { method?: string; body?: unknown; timeout?: number } = {},
  ): Promise<T> {
    const { method = 'GET', body, timeout = 10000 } = options;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const headers: Record<string, string> = {
        'X-N8N-API-KEY': this.apiKey,
        Accept: 'application/json',
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const url = `${this.baseUrl}${path}`;
      const res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.error(`[plugin-n8n] n8n API error: ${method} ${url} → ${res.status}: ${text}`);
        throw new Error(`n8n API error ${res.status}: ${text}`);
      }
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        return (await res.json()) as T;
      }
      return (await res.text()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private safeId(id: string | number): string {
    return encodeURIComponent(String(id));
  }

  // Workflows
  async listWorkflows(cursor?: string, limit = 250) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return this.request<{ data?: Array<Record<string, unknown>>; nextCursor?: string }>(`/api/v1/workflows?${params}`);
  }

  async listAllWorkflows() {
    const all: Array<Record<string, unknown>> = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await this.listWorkflows(cursor);
      all.push(...(res.data || []));
      cursor = res.nextCursor;
      pages++;
    } while (cursor && pages < 20);
    return all;
  }

  async getWorkflow(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/workflows/${this.safeId(id)}`);
  }

  async activateWorkflow(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/workflows/${this.safeId(id)}/activate`, { method: 'POST' });
  }

  async deactivateWorkflow(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/workflows/${this.safeId(id)}/deactivate`, { method: 'POST' });
  }

  async createWorkflow(data: Record<string, unknown>) {
    return this.request<Record<string, unknown>>('/api/v1/workflows', { method: 'POST', body: data });
  }

  async updateWorkflow(id: string, data: Record<string, unknown>) {
    return this.request<Record<string, unknown>>(`/api/v1/workflows/${this.safeId(id)}`, { method: 'PUT', body: data });
  }

  async deleteWorkflow(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/workflows/${this.safeId(id)}`, { method: 'DELETE' });
  }

  async updateWorkflowTags(workflowId: string, tagIds: string[]) {
    return this.request<Array<Record<string, unknown>>>(`/api/v1/workflows/${this.safeId(workflowId)}/tags`, {
      method: 'PUT',
      body: tagIds.map((id) => ({ id })),
    });
  }

  // Executions
  async listExecutions(
    params: { status?: string; workflowId?: string; limit?: number; cursor?: string; includeData?: boolean } = {},
  ) {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.workflowId) qs.set('workflowId', params.workflowId);
    qs.set('limit', String(params.limit || 20));
    if (params.includeData === false) qs.set('includeData', 'false');
    if (params.cursor) qs.set('cursor', params.cursor);
    return this.request<{ data?: Array<Record<string, unknown>>; nextCursor?: string }>(`/api/v1/executions?${qs}`);
  }

  async getExecution(id: string, includeData = true) {
    const qs = new URLSearchParams({ includeData: includeData ? 'true' : 'false' });
    return this.request<Record<string, unknown>>(`/api/v1/executions/${this.safeId(id)}?${qs}`);
  }

  async retryExecution(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/executions/${this.safeId(id)}/retry`, { method: 'POST' });
  }

  async stopExecution(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/executions/${this.safeId(id)}/stop`, { method: 'POST' });
  }

  async deleteExecution(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/executions/${this.safeId(id)}`, { method: 'DELETE' });
  }

  // Variables
  async listVariables() {
    return this.request<{ data?: Array<Record<string, unknown>> }>('/api/v1/variables');
  }

  async createVariable(data: { key: string; value: string; type?: string }) {
    return this.request<Record<string, unknown>>('/api/v1/variables', { method: 'POST', body: data });
  }

  async updateVariable(id: string, data: { key?: string; value?: string }) {
    return this.request<Record<string, unknown>>(`/api/v1/variables/${this.safeId(id)}`, { method: 'PUT', body: data });
  }

  async deleteVariable(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/variables/${this.safeId(id)}`, { method: 'DELETE' });
  }

  // Edition probe (Variables API returns 403/404 when Community license)
  async detectEdition(): Promise<'enterprise' | 'community' | 'unknown'> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/variables`, {
        method: 'GET',
        headers: { 'X-N8N-API-KEY': this.apiKey, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.ok) return 'enterprise';
      if (res.status === 403 || res.status === 404) return 'community';
      return 'unknown';
    } catch {
      return 'unknown';
    } finally {
      clearTimeout(timer);
    }
  }

  // Projects
  async listProjects(cursor?: string, limit = 100) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return this.request<{ data?: Array<Record<string, unknown>>; nextCursor?: string }>(`/api/v1/projects?${params}`);
  }

  async listAllProjects() {
    const all: Array<Record<string, unknown>> = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await this.listProjects(cursor);
      all.push(...(res.data || []));
      cursor = res.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    return all;
  }

  // Tags
  async listTags() {
    return this.request<{ data?: Array<Record<string, unknown>> }>('/api/v1/tags');
  }

  async createTag(name: string) {
    return this.request<Record<string, unknown>>('/api/v1/tags', { method: 'POST', body: { name } });
  }

  async deleteTag(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/tags/${this.safeId(id)}`, { method: 'DELETE' });
  }

  // Credentials
  async listCredentials() {
    return this.request<{ data?: Array<Record<string, unknown>> }>('/api/v1/credentials');
  }

  async getCredentialSchema(typeName: string) {
    return this.request<Record<string, unknown>>(`/api/v1/credentials/schema/${encodeURIComponent(typeName)}`);
  }

  async createCredential(data: Record<string, unknown>) {
    return this.request<Record<string, unknown>>('/api/v1/credentials', { method: 'POST', body: data });
  }

  async updateCredential(id: string, data: Record<string, unknown>) {
    return this.request<Record<string, unknown>>(`/api/v1/credentials/${this.safeId(id)}`, {
      method: 'PATCH',
      body: data,
    });
  }

  async deleteCredential(id: string) {
    return this.request<Record<string, unknown>>(`/api/v1/credentials/${this.safeId(id)}`, { method: 'DELETE' });
  }

  // Monitoring
  async healthCheck(): Promise<{ status: 'healthy' | 'unhealthy'; latencyMs: number }> {
    const start = Date.now();
    try {
      await this.request('/healthz', { timeout: 5000 });
      return { status: 'healthy', latencyMs: Date.now() - start };
    } catch {
      return { status: 'unhealthy', latencyMs: Date.now() - start };
    }
  }

  async getMetricsRaw(): Promise<Record<string, N8nPrometheusEntry[]>> {
    const text = await this.request<string>('/metrics', { timeout: 5000 });
    return parsePrometheusText(text);
  }

  async getMetricsSnapshot(): Promise<N8nMetricsSnapshotData> {
    const raw = await this.getMetricsRaw();

    const firstMetric = (names: string[], labelFilter?: Record<string, string>): number => {
      for (const name of names) {
        const entries = raw[name];
        if (!entries || entries.length === 0) continue;
        if (!labelFilter) return entries[0]?.value ?? 0;
        const matched = entries.find((e) => Object.entries(labelFilter).every(([k, v]) => e.labels[k] === v));
        if (matched) return matched.value;
      }
      return 0;
    };

    const sumMetric = (names: string[], filter?: (labels: Record<string, string>) => boolean): number => {
      for (const name of names) {
        const entries = raw[name];
        if (!entries || entries.length === 0) continue;
        let total = 0;
        let matchedAny = false;
        for (const entry of entries) {
          if (!filter || filter(entry.labels)) {
            total += entry.value;
            matchedAny = true;
          }
        }
        if (matchedAny || !filter) return total;
      }
      return 0;
    };

    const roleEntry = raw['n8n_instance_role_leader']?.[0];
    const instanceRole: 'leader' | 'follower' | null = roleEntry
      ? roleEntry.value === 1
        ? 'leader'
        : 'follower'
      : null;

    return {
      timestamp: Date.now(),
      cpu: firstMetric(['n8n_process_cpu_seconds_total', 'process_cpu_seconds_total']),
      memoryRss: firstMetric(['n8n_process_resident_memory_bytes', 'process_resident_memory_bytes']),
      heapUsed: firstMetric(['n8n_nodejs_heap_size_used_bytes', 'nodejs_heap_size_used_bytes']),
      heapTotal: firstMetric(['n8n_nodejs_heap_size_total_bytes', 'nodejs_heap_size_total_bytes']),
      externalMemory: firstMetric(['n8n_nodejs_external_memory_bytes', 'nodejs_external_memory_bytes']),
      openFds: firstMetric(['n8n_process_open_fds', 'process_open_fds']),
      eventLoopLag: firstMetric(['n8n_nodejs_eventloop_lag_seconds', 'nodejs_eventloop_lag_seconds']),
      eventLoopP99: firstMetric(['n8n_nodejs_eventloop_lag_p99_seconds', 'nodejs_eventloop_lag_p99_seconds']),
      activeHandles: firstMetric([
        'n8n_nodejs_active_handles_total',
        'n8n_nodejs_active_handles',
        'nodejs_active_handles_total',
      ]),
      activeRequests: firstMetric(['n8n_nodejs_active_requests_total', 'nodejs_active_requests_total']),
      queueWaiting: firstMetric([
        'n8n_queue_waiting_total',
        'n8n_scaling_mode_queue_jobs_waiting',
        'bull_waiting_count',
      ]),
      queueActive: firstMetric(['n8n_queue_active_total', 'n8n_scaling_mode_queue_jobs_active', 'bull_active_count']),
      queueCompleted: firstMetric([
        'n8n_queue_completed_total',
        'n8n_scaling_mode_queue_jobs_completed',
        'bull_completed_count',
      ]),
      queueFailed: firstMetric(['n8n_queue_failed_total', 'n8n_scaling_mode_queue_jobs_failed', 'bull_failed_count']),
      activeWorkflows: firstMetric(['n8n_active_workflow_count', 'n8n_active_workflows_total']),
      workflowExecCount: sumMetric(['n8n_workflow_execution_duration_seconds_count']),
      workflowExecFailedCount: sumMetric(
        ['n8n_workflow_execution_duration_seconds_count'],
        (l) => l.status === 'failed' || l.status === 'error',
      ),
      workflowExecDurationSum: sumMetric(['n8n_workflow_execution_duration_seconds_sum']),
      httpRequestsTotal: sumMetric(['n8n_http_request_duration_seconds_count']),
      httpErrorsTotal: sumMetric(['n8n_http_request_duration_seconds_count'], (l) => Number(l.status_code) >= 400),
      aiToolCallsTotal: sumMetric(['n8n_instance_ai_tool_calls_total']),
      aiTokensTotal: sumMetric(['n8n_instance_ai_tokens_total']),
      aiCostUsdTotal: sumMetric(['n8n_instance_ai_cost_usd_total']),
      aiActiveRuns: sumMetric(['n8n_instance_ai_active_runs']),
      n8nVersion: raw['n8n_version_info']?.[0]?.labels?.version || null,
      nodeVersion: raw['n8n_nodejs_version_info']?.[0]?.labels?.version || null,
      instanceRole,
    };
  }

  async getWorkers() {
    try {
      return await this.request<Array<Record<string, unknown>>>('/api/v1/workers');
    } catch {
      return [];
    }
  }

  async invokeWebhook(params: {
    path: string;
    method?: string;
    headers?: Record<string, string>;
    payload?: unknown;
    testMode?: boolean;
  }): Promise<N8nWebhookInvokeResult> {
    const cleanPath = params.path.trim().replace(/^\/+/, '');
    const prefix = params.testMode ? 'webhook-test' : 'webhook';
    const webhookUrl = params.path.startsWith('http') ? params.path : `${this.baseUrl}/${prefix}/${cleanPath}`;
    const method = (params.method || 'POST').toUpperCase();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(params.headers || {}),
    };
    const canSendBody = method !== 'GET' && method !== 'HEAD';
    if (canSendBody && params.payload !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(webhookUrl, {
        method,
        headers,
        body:
          canSendBody && params.payload !== undefined
            ? typeof params.payload === 'string'
              ? params.payload
              : JSON.stringify(params.payload)
            : undefined,
        signal: controller.signal,
      });
      const durationMs = Date.now() - start;
      const contentType = res.headers.get('content-type') || '';
      const rawText = await res.text().catch(() => '');
      let parsedBody: unknown = rawText;
      if (
        contentType.includes('application/json') ||
        rawText.trim().startsWith('{') ||
        rawText.trim().startsWith('[')
      ) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      }
      return {
        ok: res.ok,
        status: res.status,
        durationMs,
        contentType,
        body: parsedBody,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async triggerWebhook(path: string, data?: unknown) {
    return this.invokeWebhook({ path, method: 'POST', payload: data });
  }
}

export function parsePrometheusText(text: string): Record<string, N8nPrometheusEntry[]> {
  const result: Record<string, N8nPrometheusEntry[]> = {};
  if (!text || typeof text !== 'string') return result;

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)\{?(.*?)\}?\s+([\d.eE+-]+|NaN|Inf|-Inf)$/);
    if (!match) continue;

    const [, name, labelsStr, valueStr] = match;
    const value = parseFloat(valueStr);
    if (isNaN(value)) continue;

    const labels: Record<string, string> = {};
    if (labelsStr) {
      const labelRegex = /(\w+)="([^"]*)"/g;
      let m: RegExpExecArray | null;
      while ((m = labelRegex.exec(labelsStr)) !== null) {
        labels[m[1]] = m[2];
      }
    }

    if (!result[name]) result[name] = [];
    result[name].push({ labels, value });
  }
  return result;
}
