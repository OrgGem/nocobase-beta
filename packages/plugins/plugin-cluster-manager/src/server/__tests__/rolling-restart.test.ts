/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import http from 'http';
import type { Context } from '@nocobase/actions';
import { describe, expect, it, vi } from 'vitest';
import { resolveDefaultProbeUrl } from '../adapters/redis-node-registry';
import { clusterActions, probeRollingRestartNode } from '../actions/cluster-nodes';
import {
  RollingRestartError,
  runRollingRestartSequence,
  type RollingRestartNode,
  type RollingRestartOptions,
} from '../services/rolling-restart';

function appNode(id: string, name: string, generationId = `${id}-generation-1`): RollingRestartNode {
  return {
    id,
    name,
    hostname: name,
    generationId,
    role: 'app',
    status: 'online',
    lastHeartbeatAt: 1_000_000,
    probeUrl: `http://${name}:13000`,
  };
}

function options(nodes: RollingRestartNode[]): RollingRestartOptions {
  return {
    restartId: 'restart-1',
    mode: 'hard',
    nodes,
    coordinatorId: 'main',
    stabilizationMs: 1000,
    recoveryTimeoutMs: 10000,
    pollIntervalMs: 1000,
    heartbeatMaxAgeMs: 25000,
  };
}

describe('runRollingRestartSequence', () => {
  it('restarts remote app nodes sequentially and leaves the coordinator until last', async () => {
    let now = 1_000_000;
    let state = [appNode('main', 'app-main'), appNode('backup-1', 'app-backup-1'), appNode('backup-2', 'app-backup-2')];
    const restartOrder: string[] = [];
    const restartNode = vi.fn(async (target: RollingRestartNode) => {
      restartOrder.push(target.id);
      state = state.map((node) =>
        node.id === target.id ? { ...node, generationId: `${node.id}-generation-2`, lastHeartbeatAt: now + 100 } : node,
      );
      now += 100;
    });

    const result = await runRollingRestartSequence(options([...state]), {
      listNodes: async () => state,
      probeNode: async () => true,
      restartNode,
      sleep: async (milliseconds) => {
        now += milliseconds;
      },
      now: () => now,
    });

    expect(restartOrder).toEqual(['backup-1', 'backup-2']);
    expect(result.published.map((node) => node.id)).toEqual(['backup-1', 'backup-2']);
    expect(result.coordinator?.id).toBe('main');
    expect(restartNode).toHaveBeenCalledTimes(2);
  });

  it('stops the sequence when a restarted node does not return with a new generation', async () => {
    let now = 1_000_000;
    const state = [
      appNode('main', 'app-main'),
      appNode('backup-1', 'app-backup-1'),
      appNode('backup-2', 'app-backup-2'),
    ];
    const restartNode = vi.fn(async () => undefined);

    await expect(
      runRollingRestartSequence(
        { ...options(state), recoveryTimeoutMs: 2000, stabilizationMs: 0 },
        {
          listNodes: async () => state,
          probeNode: async () => true,
          restartNode,
          sleep: async (milliseconds) => {
            now += milliseconds;
          },
          now: () => now,
        },
      ),
    ).rejects.toMatchObject<Partial<RollingRestartError>>({ code: 'node-recovery-timeout' });
    expect(restartNode).toHaveBeenCalledTimes(1);
  });

  it('refuses to restart an app node when no healthy peer can serve traffic', async () => {
    const state = [appNode('main', 'app-main'), appNode('backup-1', 'app-backup-1')];
    const restartNode = vi.fn(async () => undefined);

    await expect(
      runRollingRestartSequence(options(state), {
        listNodes: async () => state,
        probeNode: async () => false,
        restartNode,
        sleep: async () => undefined,
        now: () => 1_000_000,
      }),
    ).rejects.toMatchObject<Partial<RollingRestartError>>({ code: 'no-ready-peer' });
    expect(restartNode).not.toHaveBeenCalled();
  });

  it('requires restart-generation metadata before issuing a restart', async () => {
    const backup = appNode('backup-1', 'app-backup-1');
    delete backup.generationId;
    const state = [appNode('main', 'app-main'), backup];
    const restartNode = vi.fn(async () => undefined);

    await expect(
      runRollingRestartSequence(options(state), {
        listNodes: async () => state,
        probeNode: async () => true,
        restartNode,
        sleep: async () => undefined,
        now: () => 1_000_000,
      }),
    ).rejects.toMatchObject<Partial<RollingRestartError>>({ code: 'generation-unavailable' });
    expect(restartNode).not.toHaveBeenCalled();
  });

  it('allows restarting a single app server with singleNodeWarning when allowSingleAppNode is true', async () => {
    const state = [appNode('main', 'app-main')];
    const restartNode = vi.fn(async () => undefined);

    const result = await runRollingRestartSequence(
      { ...options(state), allowSingleAppNode: true },
      {
        listNodes: async () => state,
        probeNode: async () => true,
        restartNode,
        sleep: async () => undefined,
        now: () => 1_000_000,
      },
    );

    expect(result.coordinator?.id).toBe('main');
    expect(result.singleNodeWarning).toBe(true);
    expect(restartNode).not.toHaveBeenCalled();
  });

  it('still blocks multi-server clusters when peer is unhealthy even with allowSingleAppNode', async () => {
    const state = [appNode('main', 'app-main'), appNode('backup-1', 'app-backup-1')];
    const restartNode = vi.fn(async () => undefined);

    await expect(
      runRollingRestartSequence(
        { ...options(state), allowSingleAppNode: true },
        {
          listNodes: async () => state,
          probeNode: async () => false,
          restartNode,
          sleep: async () => undefined,
          now: () => 1_000_000,
        },
      ),
    ).rejects.toMatchObject<Partial<RollingRestartError>>({ code: 'no-ready-peer' });
    expect(restartNode).not.toHaveBeenCalled();
  });

  it('derives default Pod/container IP probe URLs and probes /api/clusterManagerHealth:readiness without DNS on pod names', async () => {
    expect(
      resolveDefaultProbeUrl(
        '13000',
        {},
        {
          docker0: [
            {
              address: '172.17.0.1',
              netmask: '255.255.0.0',
              family: 'IPv4',
              mac: '00:00:00:00:00:00',
              internal: false,
              cidr: '172.17.0.1/16',
            },
          ],
          eth0: [
            {
              address: '10.244.1.18',
              netmask: '255.255.255.0',
              family: 'IPv4',
              mac: '00:00:00:00:00:01',
              internal: false,
              cidr: '10.244.1.18/24',
            },
          ],
        },
      ),
    ).toBe('http://10.244.1.18:13000');

    expect(resolveDefaultProbeUrl('13000', { POD_IP: '10.244.2.9' }, {})).toBe('http://10.244.2.9:13000');

    let readinessStatus = 503;
    const server = http.createServer((req, res) => {
      if (req.url === '/api/clusterManagerHealth:readiness') {
        res.statusCode = readinessStatus;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { status: readinessStatus === 200 ? 'ready' : 'not-ready' } }));
        return;
      }
      if (req.url === '/api/app:getInfo') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { version: '2.0.0' } }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const k8sWorkerNode: RollingRestartNode = {
        id: 'worker-pod-1',
        hostname: 'nocobase-worker-7c8d9-nonexistent.invalid',
        role: 'worker',
        probeUrl: `http://127.0.0.1:${port}`,
        appPort: String(port),
      };

      // A live 503 on readiness must NOT fall back to app:getInfo.
      expect(await probeRollingRestartNode(k8sWorkerNode, 1000)).toBe(false);

      readinessStatus = 200;
      expect(await probeRollingRestartNode(k8sWorkerNode, 1000)).toBe(true);

      // Legacy 404 on readiness falls back cleanly to /api/app:getInfo.
      readinessStatus = 404;
      expect(await probeRollingRestartNode(k8sWorkerNode, 1000)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('dispatches multi-node rollingRestart asynchronously (202) and exposes progress via rollingRestartStatus', async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: { status: 'ready' } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const redisKv = new Map<string, string>();
    const mockRedis = {
      ping: vi.fn(async () => 'PONG'),
      set: vi.fn(async (key: string, value: string, opts?: { NX?: boolean }) => {
        if (opts?.NX && redisKv.has(key)) return null;
        redisKv.set(key, value);
        return 'OK';
      }),
      sendCommand: vi.fn(async (args: string[]) => {
        const [cmd, key, value] = args;
        if (cmd === 'SET') {
          if (args.includes('NX') && redisKv.has(key)) return null;
          redisKv.set(key, value);
          return 'OK';
        }
        if (cmd === 'GET') return redisKv.get(key) ?? null;
        if (cmd === 'EVAL') {
          const evalKey = args[3];
          const token = args[4];
          if (String(args[1]).includes('del')) {
            if (redisKv.get(evalKey) === token) {
              redisKv.delete(evalKey);
              return 1;
            }
            return 0;
          }
          return redisKv.get(evalKey) === token ? 1 : 0;
        }
        return null;
      }),
    };

    let workerGen = 'gen-1';
    const nodeRegistry = {
      getNodes: vi.fn(async () => [
        {
          id: 'worker-1',
          generationId: workerGen,
          name: 'worker-1',
          hostname: 'worker-pod-1.invalid',
          appRole: 'worker',
          workerMode: '*',
          status: 'online',
          lastHeartbeatAt: Date.now(),
          probeUrl: `http://127.0.0.1:${port}`,
        },
      ]),
    };

    const pubSub = {
      publish: vi.fn(async (_ch: string, raw: string) => {
        const parsed = JSON.parse(raw) as { targetNodeId?: string };
        if (parsed.targetNodeId === 'worker-1') {
          workerGen = 'gen-2';
        }
      }),
    };

    const app = {
      name: 'main',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      redisConnectionManager: { getConnection: () => mockRedis },
      pubSubManager: pubSub,
      pm: { get: () => ({ nodeRegistry }) },
    };

    try {
      const startCtx = {
        app,
        status: 200,
        body: undefined as Record<string, unknown> | undefined,
        action: { params: { values: { role: 'worker', mode: 'soft', delayMs: 1000 } } },
        t: (msg: string) => msg,
        throw: (code: number, msg: string) => {
          throw Object.assign(new Error(msg), { status: code });
        },
      } as unknown as Context;

      await clusterActions.rollingRestart(startCtx, async () => {});
      expect(startCtx.status).toBe(202);
      expect(startCtx.body).toMatchObject({
        success: true,
        status: 'running',
        totalTargets: 1,
      });

      const restartId = String(startCtx.body?.restartId);
      expect(restartId).toBeTruthy();

      // Poll status until background job completes (stabilizationMs clamped to 1000ms).
      let finalStatus: Record<string, unknown> | undefined;
      for (let i = 0; i < 20; i += 1) {
        const statusCtx = {
          app,
          body: undefined as Record<string, unknown> | undefined,
          action: { params: { restartId } },
        } as unknown as Context;
        await clusterActions.rollingRestartStatus(statusCtx, async () => {});
        finalStatus = statusCtx.body;
        if (finalStatus?.status === 'completed' || finalStatus?.status === 'failed') {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }

      expect(finalStatus).toMatchObject({
        restartId,
        status: 'completed',
        completedCount: 1,
        totalTargets: 1,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('releases the distributed rolling-restart lock when persisting initial job state fails', async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: { status: 'ready' } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const redisKv = new Map<string, string>();
    const failInitialJobWrite = true;
    const mockRedis = {
      set: vi.fn(async (key: string, value: string, opts?: { NX?: boolean }) => {
        if (opts?.NX && redisKv.has(key)) return null;
        redisKv.set(key, value);
        return 'OK';
      }),
      sendCommand: vi.fn(async (args: string[]) => {
        const [cmd, key, value] = args;
        if (cmd === 'SET') {
          if (failInitialJobWrite && key.includes(':rolling-restart:job:')) {
            throw new Error('transient redis write failure');
          }
          redisKv.set(key, value);
          return 'OK';
        }
        if (cmd === 'EVAL') {
          const evalKey = args[3];
          const token = args[4];
          if (String(args[1]).includes('del') && redisKv.get(evalKey) === token) {
            redisKv.delete(evalKey);
            return 1;
          }
          return redisKv.get(evalKey) === token ? 1 : 0;
        }
        return null;
      }),
    };

    const app = {
      name: 'main',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      redisConnectionManager: { getConnection: () => mockRedis },
      pubSubManager: { publish: vi.fn(async () => {}) },
      pm: {
        get: () => ({
          nodeRegistry: {
            getNodes: async () => [
              {
                id: 'worker-1',
                generationId: 'gen-1',
                name: 'worker-1',
                hostname: 'worker-1.invalid',
                appRole: 'worker',
                workerMode: '*',
                status: 'online',
                lastHeartbeatAt: Date.now(),
                probeUrl: `http://127.0.0.1:${port}`,
              },
            ],
          },
        }),
      },
    };

    try {
      const makeCtx = () =>
        ({
          app,
          status: 200,
          body: undefined as Record<string, unknown> | undefined,
          action: { params: { values: { role: 'worker', mode: 'soft', delayMs: 1000 } } },
          t: (msg: string) => msg,
          throw: (code: number, msg: string) => {
            throw Object.assign(new Error(msg), { status: code });
          },
        }) as unknown as Context;

      await expect(clusterActions.rollingRestart(makeCtx(), async () => {})).rejects.toMatchObject({ status: 500 });
      expect(redisKv.has('nocobase:main:lock:cluster-manager:rolling-restart')).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
