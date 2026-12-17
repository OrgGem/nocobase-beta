// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockServer, type MockServer } from '@nocobase/test';
import { vi } from 'vitest';
import PluginN8nServer from '../plugin';

type Execution = {
  id: string;
  workflowId: string;
  status: string;
  finished: boolean;
  startedAt: string;
  stoppedAt?: string;
};

const N8N_URL = 'http://n8n.test';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('plugin-n8n collector and instance resolution', () => {
  let app: MockServer;
  let plugin: PluginN8nServer;
  let fixtureRoot: string;
  let executions: Execution[];
  let metricsStatus: number;
  let metricsBody: string;
  let createdWorkflowPayloads: unknown[];

  beforeEach(async () => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'plugin-n8n-'));
    app = await createMockServer({
      plugins: [PluginN8nServer],
      name: `plugin-n8n-${process.pid}`,
      database: { storage: join(fixtureRoot, 'main.sqlite') },
      skipSupervisor: true,
    });
    plugin = app.pm.get(PluginN8nServer) as PluginN8nServer;
    plugin.collector.stop();
    executions = [];
    metricsStatus = 200;
    metricsBody = 'process_cpu_seconds_total 5000\n';
    createdWorkflowPayloads = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        if (
          (url.hostname === 'preview.test' || url.hostname === 'n8n-preview') &&
          (url.pathname === '/workflows/demo' || url.pathname === '/healthz')
        ) {
          return new Response('<html>preview</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        if (url.hostname === 'localhost' && url.port === '5679') {
          throw new Error('connect ECONNREFUSED 127.0.0.1:5679');
        }
        if (url.pathname === '/healthz') return json({ status: 'ok' });
        if (url.pathname === '/metrics') {
          if (metricsStatus !== 200) return new Response('not found', { status: metricsStatus });
          return new Response(metricsBody, { headers: { 'content-type': 'text/plain' } });
        }
        if (url.pathname === '/api/v1/workflows' && init?.method === 'POST') {
          const parsed = init.body ? JSON.parse(String(init.body)) : {};
          createdWorkflowPayloads.push(parsed);
          return json({ id: 'wf-imported', name: parsed.name || 'Imported', active: false, nodes: parsed.nodes || [] });
        }
        if (url.pathname === '/api/v1/workflows') return json({ data: [{ id: 'wf', name: 'Flow', active: true }] });
        if (url.pathname === '/api/v1/variables') return json({ message: 'Forbidden' }, 403);
        if (url.pathname === '/api/v1/executions') return json({ data: executions });
        const match = url.pathname.match(/^\/api\/v1\/executions\/(.+)$/);
        if (match) {
          const found = executions.find((e) => e.id === match[1]);
          return found ? json(found) : json({ message: 'not found' }, 404);
        }
        return json({ message: 'unexpected' }, 500);
      }),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await app.destroy();
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  async function createInstance(values: Record<string, unknown> = {}) {
    const instance = await app.db.getRepository('n8nInstances').create({
      values: { name: 'n8n', baseUrl: N8N_URL, apiKey: 'test-key', isDefault: true, ...values },
    });
    return Number(instance.get('id'));
  }

  async function collect(instanceId: number) {
    await app.cache.del(`plugin-n8n:collect-lock:${instanceId}`);
    expect(await plugin.collector.requestCollect(instanceId)).toBe(true);
  }

  it('never returns apiKey, directly or through an appended relation', async () => {
    const instanceId = await createInstance();
    const rule = await app.db.getRepository('n8nAlertRules').create({
      values: { name: 'rule', instanceId, metric: 'cpuRate', operator: '>', threshold: 1 },
    });
    const agent = app.agent();

    const list = await agent.resource('n8nInstances').list();
    expect(list.status).toBe(200);
    expect(list.body.data[0]).not.toHaveProperty('apiKey');
    const got = await agent.resource('n8nInstances').get({ filterByTk: instanceId });
    expect(got.body.data).not.toHaveProperty('apiKey');
    const appended = await agent.resource('n8nAlertRules').get({ filterByTk: rule.get('id'), appends: ['instance'] });
    expect(appended.body.data.instance.name).toBe('n8n');
    expect(appended.body.data.instance).not.toHaveProperty('apiKey');

    // The key is still stored and usable server-side.
    await expect(plugin.getApiClient(instanceId)).resolves.toBeTruthy();
  });

  it('rejects an explicit instance that is missing or disabled instead of using the default one', async () => {
    await createInstance();
    const disabledId = await createInstance({ isDefault: false, enabled: false });

    await expect(plugin.getApiClient(disabledId)).rejects.toThrow(/not found or disabled/);
    await expect(plugin.getApiClient(999999)).rejects.toThrow(/not found or disabled/);
    await expect(plugin.getApiClient()).resolves.toBeTruthy();
  });

  it('settles an older running execution even when a newer finished one is already mirrored', async () => {
    const instanceId = await createInstance();
    const start = Date.now() - 10 * 60_000;
    const longRun: Execution = {
      id: '1',
      workflowId: 'wf',
      status: 'running',
      finished: false,
      startedAt: new Date(start).toISOString(),
    };
    const shortRun: Execution = {
      id: '2',
      workflowId: 'wf',
      status: 'success',
      finished: true,
      startedAt: new Date(start + 60_000).toISOString(),
      stoppedAt: new Date(start + 62_000).toISOString(),
    };
    executions = [shortRun, longRun];
    await collect(instanceId);

    longRun.status = 'success';
    longRun.finished = true;
    longRun.stoppedAt = new Date(start + 300_000).toISOString();
    await collect(instanceId);

    const row = await app.db.getRepository('n8nExecutionHistory').findOne({ filter: { executionId: '1' } });
    expect(row?.get('status')).toBe('success');
    const hourly = await app.db.getRepository('n8nExecutionHourly').find({ filter: { instanceId } });
    expect(hourly.reduce((sum, r) => sum + Number(r.get('running')), 0)).toBe(0);
    expect(hourly.reduce((sum, r) => sum + Number(r.get('success')), 0)).toBe(2);
  });

  it('drops a pending execution that was deleted in n8n', async () => {
    const instanceId = await createInstance();
    executions = [
      {
        id: '7',
        workflowId: 'wf',
        status: 'waiting',
        finished: false,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      },
    ];
    await collect(instanceId);
    executions = [];
    await collect(instanceId);

    expect(await app.db.getRepository('n8nExecutionHistory').count({ filter: { instanceId } })).toBe(0);
    const stats = await app.db.getRepository('n8nWorkflowStats').findOne({ filter: { instanceId, workflowId: 'wf' } });
    expect(Number(stats?.get('totalRuns'))).toBe(0);
  });

  it('keeps collecting health and executions when the metrics endpoint fails', async () => {
    const instanceId = await createInstance({ metricsEnabled: true });
    metricsStatus = 404;
    const start = Date.now() - 60_000;
    executions = [
      {
        id: '3',
        workflowId: 'wf',
        status: 'success',
        finished: true,
        startedAt: new Date(start).toISOString(),
        stoppedAt: new Date(start + 1000).toISOString(),
      },
    ];
    await collect(instanceId);

    const instance = await app.db.getRepository('n8nInstances').findOne({ filter: { id: instanceId } });
    expect(instance?.get('lastCollectedAt')).toBeTruthy();
    expect(instance?.get('lastHealthStatus')).toBe('healthy');
    expect(await app.db.getRepository('n8nExecutionHistory').count({ filter: { instanceId } })).toBe(1);
    const snapshot = await app.db.getRepository('n8nMetricsSnapshots').findOne({ filter: { instanceId } });
    expect(snapshot?.get('healthStatus')).toBe('healthy');
  });

  it('never fires alert rules on cumulative counters', async () => {
    const instanceId = await createInstance({ metricsEnabled: true });
    const rules = app.db.getRepository('n8nAlertRules');
    await rules.create({ values: { name: 'cpu total', instanceId, metric: 'cpu', operator: '>', threshold: 1 } });
    await rules.create({ values: { name: 'cpu rate', instanceId, metric: 'cpuRate', operator: '>=', threshold: 0 } });
    await collect(instanceId);

    const cumulative = await rules.findOne({ filter: { metric: 'cpu' } });
    const rate = await rules.findOne({ filter: { metric: 'cpuRate' } });
    expect(cumulative?.get('lastTriggeredAt')).toBeFalsy();
    expect(rate?.get('lastTriggeredAt')).toBeTruthy();
  });

  it('parses n8n 2.x n8n_-prefixed metrics, preview health, and persists firing -> resolved alert events', async () => {
    const instanceId = await createInstance({
      metricsEnabled: true,
      previewUrl: 'http://preview.test',
    });
    metricsBody = [
      'n8n_version_info{version="2.50.8"} 1',
      'n8n_nodejs_version_info{version="v22.22.0"} 1',
      'n8n_instance_role_leader 1',
      'n8n_active_workflow_count 3',
      'n8n_process_resident_memory_bytes 104857600',
      'n8n_nodejs_heap_size_used_bytes 52428800',
      'n8n_workflow_execution_duration_seconds_count{status="success"} 12',
      'n8n_http_request_duration_seconds_count{status_code="200"} 45',
    ].join('\n');

    executions = [
      {
        id: 'err-1',
        workflowId: 'wf',
        status: 'error',
        finished: true,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
        stoppedAt: new Date(Date.now() - 55_000).toISOString(),
      },
    ];

    const rules = app.db.getRepository('n8nAlertRules');
    const errRule = await rules.create({
      values: {
        name: 'High error rate',
        instanceId,
        metric: 'errorRatePct',
        operator: '>=',
        threshold: 50,
        severity: 'critical',
      },
    });

    await collect(instanceId);

    const instance = await app.db.getRepository('n8nInstances').findOne({ filter: { id: instanceId } });
    expect(instance?.get('n8nVersion')).toBe('2.50.8');
    expect(instance?.get('nodeVersion')).toBe('v22.22.0');
    expect(instance?.get('instanceRole')).toBe('leader');
    expect(instance?.get('edition')).toBe('community');
    expect(instance?.get('lastPreviewStatus')).toBe('healthy');

    const snapshot = await app.db.getRepository('n8nMetricsSnapshots').findOne({ filter: { instanceId } });
    expect(Number(snapshot?.get('activeWorkflows'))).toBe(3);
    expect(Number(snapshot?.get('memoryRss'))).toBe(104857600);
    expect(Number(snapshot?.get('workflowExecCount'))).toBe(12);
    expect(Number(snapshot?.get('httpRequestsTotal'))).toBe(45);

    const eventsRepo = app.db.getRepository('n8nAlertEvents');
    const firingEvents = await eventsRepo.find({ filter: { ruleId: errRule.get('id'), eventType: 'firing' } });
    expect(firingEvents.length).toBe(1);

    // Replace failing run with passing ones and verify resolution event
    executions = [
      {
        id: 'ok-1',
        workflowId: 'wf',
        status: 'success',
        finished: true,
        startedAt: new Date(Date.now() - 30_000).toISOString(),
        stoppedAt: new Date(Date.now() - 29_000).toISOString(),
      },
      {
        id: 'ok-2',
        workflowId: 'wf',
        status: 'success',
        finished: true,
        startedAt: new Date(Date.now() - 20_000).toISOString(),
        stoppedAt: new Date(Date.now() - 19_000).toISOString(),
      },
    ];
    await rules.update({ filterByTk: errRule.get('id'), values: { threshold: 80 } });
    await collect(instanceId);

    const resolvedEvents = await eventsRepo.find({ filter: { ruleId: errRule.get('id'), eventType: 'resolved' } });
    expect(resolvedEvents.length).toBe(1);

    const agent = app.agent();
    const overview = await agent.get(`/n8nMonitoring:overview?instanceId=${instanceId}`);
    expect(overview.status).toBe(200);
    expect(overview.body.data.instance.n8nVersion).toBe('2.50.8');

    const diag = await agent.post(`/n8nMonitoring:testConnection?instanceId=${instanceId}`).send({});
    expect(diag.status).toBe(200);
    expect(diag.body.data.ok).toBe(true);
    expect(diag.body.data.metrics.ok).toBe(true);
    expect(diag.body.data.preview.ok).toBe(true);

    const testAlertRes = await agent
      .post(`/n8nMonitoring:testAlert?instanceId=${instanceId}&ruleId=${errRule.get('id')}`)
      .send({});
    expect(testAlertRes.status).toBe(200);
    expect(testAlertRes.body.data.success).toBe(true);

    const historyRes = await agent.get(`/n8nExecutions:history?instanceId=${instanceId}&minDurationMs=500`);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.data.data.length).toBeGreaterThanOrEqual(2);

    const importRes = await agent.post(`/n8nWorkflows:importJson?instanceId=${instanceId}`).send({
      name: 'Sanitized Flow',
      workflow: {
        id: 'old-id',
        active: true,
        nodes: [{ id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' }],
        connections: {},
        settings: { executionOrder: 'v1', unsupportedKey: 123 },
      },
    });
    expect(importRes.status).toBe(200);
    expect(createdWorkflowPayloads.length).toBe(1);
    expect(createdWorkflowPayloads[0]).toEqual({
      name: 'Sanitized Flow',
      nodes: [{ id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' }],
      connections: {},
      settings: { executionOrder: 'v1' },
    });

    // Docker preview fallback: when previewUrl is localhost:5679 (unreachable in container) and internalUrl is n8n:5678,
    // probe falls back to n8n-preview:5678 (or explicit previewInternalUrl).
    await app.db.getRepository('n8nInstances').update({
      filter: { id: instanceId },
      values: {
        internalUrl: 'http://n8n:5678',
        previewUrl: 'http://localhost:5679',
      },
    });
    const fallbackDiag = await agent.post(`/n8nMonitoring:testConnection?instanceId=${instanceId}`).send({
      values: {
        id: instanceId,
        baseUrl: N8N_URL,
        internalUrl: N8N_URL,
        previewUrl: 'http://localhost:5679',
        previewInternalUrl: 'http://n8n-preview:5678',
      },
    });
    expect(fallbackDiag.status).toBe(200);
    expect(fallbackDiag.body.data.preview.ok).toBe(true);
    expect(fallbackDiag.body.data.preview.resolvedUrl).toBe('http://n8n-preview:5678');

    const { resolvePreviewProbeCandidates } = await import('../services/N8nCollector');
    expect(
      resolvePreviewProbeCandidates({
        previewUrl: 'http://localhost:5679',
        internalUrl: 'http://n8n:5678',
      }),
    ).toEqual(['http://localhost:5679', 'http://n8n-preview:5678']);
  });
});
