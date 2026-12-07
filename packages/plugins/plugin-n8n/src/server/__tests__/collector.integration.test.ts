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

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = new URL(input);
        if (url.pathname === '/healthz') return json({ status: 'ok' });
        if (url.pathname === '/metrics') {
          if (metricsStatus !== 200) return new Response('not found', { status: metricsStatus });
          return new Response('process_cpu_seconds_total 5000\n', { headers: { 'content-type': 'text/plain' } });
        }
        if (url.pathname === '/api/v1/workflows') return json({ data: [{ id: 'wf', name: 'Flow', active: true }] });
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
    const longRun: Execution = {
      id: '1',
      workflowId: 'wf',
      status: 'running',
      finished: false,
      startedAt: '2026-12-07T10:00:00.000Z',
    };
    const shortRun: Execution = {
      id: '2',
      workflowId: 'wf',
      status: 'success',
      finished: true,
      startedAt: '2026-12-07T10:01:00.000Z',
      stoppedAt: '2026-12-07T10:01:02.000Z',
    };
    executions = [shortRun, longRun];
    await collect(instanceId);

    longRun.status = 'success';
    longRun.finished = true;
    longRun.stoppedAt = '2026-12-07T10:05:00.000Z';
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
      { id: '7', workflowId: 'wf', status: 'waiting', finished: false, startedAt: '2026-12-07T09:00:00.000Z' },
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
    executions = [
      {
        id: '3',
        workflowId: 'wf',
        status: 'success',
        finished: true,
        startedAt: '2026-12-07T10:00:00.000Z',
        stoppedAt: '2026-12-07T10:00:01.000Z',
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
});
