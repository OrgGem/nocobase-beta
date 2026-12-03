/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createMockServer, MockServer } from '@nocobase/test';
import PluginClusterManagerServer from '../plugin';
import { getRunnerHistory } from '../services/skill-hub-diagnostics';
import * as queueCoverage from '../services/queue-coverage';
import { getLocalNodeId } from '../utils/node';
import { RedisNodeRegistry } from '../adapters/redis-node-registry';
import { vi } from 'vitest';

describe('plugin-cluster-manager doctor', () => {
  let app: MockServer;

  beforeEach(async () => {
    app = await createMockServer({
      plugins: ['error-handler', PluginClusterManagerServer],
      acl: false,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.destroy();
  });

  it('reports only the confirmed missing queue in its finding', async () => {
    const status = new RedisNodeRegistry(app).getStatus();
    vi.spyOn(RedisNodeRegistry.prototype, 'getNodes').mockResolvedValue([{ id: getLocalNodeId(app) }]);
    vi.spyOn(RedisNodeRegistry.prototype, 'getStatus').mockReturnValue({
      ...status,
      connected: true,
      lastReadError: null,
      lastHeartbeatError: null,
    });
    vi.spyOn(queueCoverage, 'collectQueueObservations').mockResolvedValue({
      'file-search:index': { required: true, state: 'stopped' },
      'workflow:process': { required: true, state: 'receiving' },
      'build-guide:process': { required: true, state: 'unverified' },
    });
    const resource = app.agent().resource('clusterManagerDoctor');
    const started = await resource.start({ values: { durationMs: 10000 } });
    const finished = await resource.stop({ values: { runId: started.body.data.runId } });
    const { queueDiagnostics, recommendations } = finished.body.data.report;
    expect(queueDiagnostics.coverage).toMatchObject({
      covered: ['workflow:process'],
      unverified: ['build-guide:process'],
      missing: ['file-search:index'],
    });
    expect(recommendations).toContainEqual(
      expect.objectContaining({ code: 'worker_process_coverage_missing', queues: ['file-search:index'] }),
    );
  });

  it('runs one diagnostic session at a time and produces a downloadable report', async () => {
    const agent = app.agent();

    const started = await agent.resource('clusterManagerDoctor').start({
      values: { durationMs: 10000 },
    });
    expect(started.status).toBe(200);
    expect(started.body.data.status).toBe('running');
    expect(started.body.data.runId).toBeTruthy();

    const rejected = await agent.resource('clusterManagerDoctor').start({
      values: { durationMs: 10000 },
    });
    expect(rejected.status).toBe(409);

    const stopped = await agent.resource('clusterManagerDoctor').stop({
      values: { runId: started.body.data.runId },
    });
    expect(stopped.status).toBe(200);
    expect(stopped.body.data.status).toBe('finished');
    expect(stopped.body.data.report.summary.nodes).toBeGreaterThan(0);
    expect(stopped.body.data.report.runId).toBe(started.body.data.runId);
    expect(stopped.body.data.report.runnerDiagnostics.nodes[0].runner.connection).toBe('Not used on this node');
    expect(stopped.body.data.report.runnerDiagnostics.history).toHaveLength(3);
    expect(stopped.body.data.report.queueDiagnostics.coverage.missing).toEqual([]);
    expect(stopped.body.data.report.recommendations.map((item: { code: string }) => item.code)).not.toContain(
      'worker_process_coverage_missing',
    );

    const report = await agent.resource('clusterManagerDoctor').report({
      runId: started.body.data.runId,
    });
    expect(report.status).toBe(200);
    expect(report.body.data.report.summary).toBeTruthy();

    const download = await agent.resource('clusterManagerDoctor').download({
      runId: started.body.data.runId,
    });
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toContain('application/json');
  });

  it('uses only successful executions of the corresponding runner feature for cluster history', async () => {
    app.db.collection({ name: 'flow_nodes', fields: [{ name: 'type', type: 'string' }] });
    app.db.collection({
      name: 'jobs',
      fields: [
        { name: 'node', type: 'belongsTo', target: 'flow_nodes' },
        { name: 'status', type: 'integer' },
      ],
    });
    app.db.collection({
      name: 'agentCodeModeExecutions',
      fields: [
        { name: 'status', type: 'string' },
        { name: 'endedAt', type: 'date' },
      ],
    });
    await app.db.sync();
    const jobs = app.db.getRepository('jobs');
    const nodes = app.db.getRepository('flow_nodes');
    const node = await nodes.create({ values: { type: 'ai-sandbox' } });
    const skill = await nodes.create({ values: { type: 'skill-hub-sandbox' } });
    const other = await nodes.create({ values: { type: 'query' } });
    const success = await jobs.create({ values: { nodeId: node.get('id'), status: 1 } });
    await jobs.create({ values: { nodeId: skill.get('id'), status: -1 } });
    await jobs.create({ values: { nodeId: other.get('id'), status: 1 } });
    const code = app.db.getRepository('agentCodeModeExecutions');
    await code.create({ values: { status: 'success', endedAt: new Date('2025-10-01') } });
    await code.create({ values: { status: 'success', endedAt: new Date('2026-01-01') } });
    await code.create({ values: { status: 'error', endedAt: new Date('2026-02-01') } });
    expect(await getRunnerHistory(app)).toEqual([
      {
        feature: 'Workflow AI Sandbox',
        status: 'Success recorded',
        lastSuccessAt: success.get('updatedAt').toISOString(),
      },
      { feature: 'Orchestrator Code Mode', status: 'Success recorded', lastSuccessAt: '2026-01-01T00:00:00.000Z' },
      { feature: 'Skill Hub', status: 'No success recorded' },
    ]);
  });
});
