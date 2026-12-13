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

import type { Context } from '@nocobase/actions';
import { healthActions, resetReadinessProbeCache, type ReadinessLifecycleState } from '../actions/health';
import { getRedisClient } from '../utils/redis';

vi.mock('../utils/redis', () => ({ getRedisClient: vi.fn() }));

type Command = { status: 'command_begin' | 'command_running' | 'command_error' | 'command_end'; error?: Error };
type HealthBody = {
  status: string;
  maintaining: string | null;
  failed: string[];
  checks?: Record<string, { status: string; detail?: string }>;
};

function fixture(command: Command | undefined = { status: 'command_end' }) {
  const cache = new Map<string, unknown>();
  const allocator = { getStatus: vi.fn(() => ({ healthy: true, workerId: 1 })) };
  const redis = { sendCommand: vi.fn().mockResolvedValue('PONG') };
  vi.mocked(getRedisClient).mockReturnValue(redis);
  const app = {
    pm: { get: vi.fn(() => ({ workerIdAllocator: allocator })) },
    db: { sequelize: { query: vi.fn().mockResolvedValue([]) } },
    cache: {
      set: vi.fn(async (key: string, value: unknown) => cache.set(key, value)),
      get: vi.fn(async (key: string) => cache.get(key)),
      del: vi.fn(async (key: string) => cache.delete(key)),
    },
    pubSubManager: { isConnected: vi.fn().mockResolvedValue(true) },
    eventQueue: { isConnected: vi.fn(() => true) },
    lockManager: { tryAcquire: vi.fn().mockResolvedValue({ release: vi.fn() }) },
    getMaintaining: vi.fn(() => command),
    maintainingMessage: 'Loading data sources...',
    isStarted: vi.fn().mockResolvedValue(true),
    stopped: false,
  };
  const ctx = { app, state: {}, status: 404, body: undefined as HealthBody | undefined };
  const next = vi.fn();
  return { ctx, app, allocator, redis, next, run: () => healthActions.readiness(ctx as unknown as Context, next) };
}

describe('cluster health readiness', () => {
  it('ignores a stale maintenance message after command_end without changing core state', async () => {
    const { ctx, app, next, run } = fixture();
    await run();
    expect(ctx.status).toBe(200);
    expect(ctx.body).toMatchObject({ status: 'ready', maintaining: null, failed: [] });
    expect(app.maintainingMessage).toBe('Loading data sources...');
    expect(next).toHaveBeenCalledOnce();
  });

  it.each(['command_begin', 'command_running', 'command_error'] as const)(
    'rejects active %s even when the message is empty',
    async (status) => {
      const { ctx, app, run } = fixture({ status });
      app.maintainingMessage = '';
      await run();
      expect(ctx.status).toBe(503);
      expect(ctx.body).toMatchObject({ status: 'not-ready', maintaining: status, failed: ['application'] });
    },
  );

  it('keeps a failed completed command unready', async () => {
    const { ctx, run } = fixture({ status: 'command_end', error: new Error('upgrade failed') });
    await run();
    expect(ctx.status).toBe(503);
    expect(ctx.body?.failed).toEqual(['application']);
  });

  it.each(['not-started', 'stopped'])('rejects an app that is %s', async (state) => {
    const { ctx, app, run } = fixture();
    if (state === 'stopped') app.stopped = true;
    else app.isStarted.mockResolvedValue(false);
    await run();
    expect(ctx.status).toBe(503);
    expect(ctx.body?.failed).toEqual(['application']);
  });

  it('checks startup even without a maintenance command', async () => {
    const { ctx, app, run } = fixture();
    app.getMaintaining.mockReturnValue(undefined);
    app.isStarted.mockResolvedValue(false);
    await run();
    expect(ctx.status).toBe(503);
    app.isStarted.mockResolvedValue(true);
    await run();
    expect(ctx.status).toBe(200);
  });

  it.each(['database', 'cache', 'redis', 'pubsub', 'queue', 'lock', 'workerId'])(
    'still fails closed when %s fails and hides internal errors from anonymous callers',
    async (dependency) => {
      const { ctx, app, allocator, redis, run } = fixture();
      const error = new Error('private infrastructure address');
      if (dependency === 'database') app.db.sequelize.query.mockRejectedValue(error);
      if (dependency === 'cache') app.cache.get.mockResolvedValue('wrong cache value');
      if (dependency === 'redis') redis.sendCommand.mockRejectedValue(error);
      if (dependency === 'pubsub') app.pubSubManager.isConnected.mockResolvedValue(false);
      if (dependency === 'queue') app.eventQueue.isConnected.mockReturnValue(false);
      if (dependency === 'lock') app.lockManager.tryAcquire.mockRejectedValue(error);
      if (dependency === 'workerId') allocator.getStatus.mockReturnValue({ healthy: false, workerId: 1 });
      await run();
      expect(ctx.status).toBe(503);
      expect(ctx.body?.failed).toEqual([dependency]);
      expect(ctx.body?.checks).toBeUndefined();
      expect(JSON.stringify(ctx.body)).not.toContain(error.message);
    },
  );

  it('includes dependency details for authenticated callers', async () => {
    const { ctx, app, run } = fixture();
    ctx.state = { currentUser: { id: 1 } };
    app.db.sequelize.query.mockRejectedValue(new Error('database probe failed'));
    await run();
    expect(ctx.status).toBe(503);
    expect(ctx.body?.checks?.database).toMatchObject({ status: 'error', detail: 'database probe failed' });
  });

  it('fails closed immediately with 503 draining when pre-stop drain is active', async () => {
    const { ctx, app, run } = fixture();
    const readinessState: ReadinessLifecycleState = {
      afterStartAt: Date.now() - 60_000,
      draining: true,
      drainReason: 'beforeDestroy',
      drainStartedAt: Date.now(),
    };
    app.pm.get.mockReturnValue({
      workerIdAllocator: { getStatus: () => ({ healthy: true, workerId: 1 }) },
      readinessState,
    });
    await run();
    expect(ctx.status).toBe(503);
    expect(ctx.body).toMatchObject({ status: 'draining', failed: ['draining'] });
    expect(app.db.sequelize.query).not.toHaveBeenCalled();
  });

  it('gates readiness until afterStart completes and startup settle window elapses', async () => {
    const prevSettle = process.env.CLUSTER_READINESS_SETTLE_MS;
    process.env.CLUSTER_READINESS_SETTLE_MS = '5000';
    try {
      const { ctx, app, run } = fixture();
      const readinessState: ReadinessLifecycleState = {
        afterStartAt: null,
        draining: false,
        drainReason: null,
        drainStartedAt: null,
      };
      app.pm.get.mockReturnValue({
        workerIdAllocator: { getStatus: () => ({ healthy: true, workerId: 1 }) },
        readinessState,
      });

      await run();
      expect(ctx.status).toBe(503);
      expect(ctx.body?.failed).toEqual(['application']);

      readinessState.afterStartAt = Date.now() - 1000;
      await run();
      expect(ctx.status).toBe(503);
      expect(ctx.body?.failed).toEqual(['application']);

      readinessState.afterStartAt = Date.now() - 6000;
      await run();
      expect(ctx.status).toBe(200);
      expect(ctx.body?.status).toBe('ready');
    } finally {
      if (prevSettle === undefined) delete process.env.CLUSTER_READINESS_SETTLE_MS;
      else process.env.CLUSTER_READINESS_SETTLE_MS = prevSettle;
    }
  });

  it('rejects readiness when any enabled plugin has not finished loading', async () => {
    const { ctx, app, run } = fixture();
    (app.pm as Record<string, unknown>).getPlugins = vi.fn(() => [
      ['p1', { name: 'plugin-a', enabled: true, state: { loaded: true } }],
      ['p2', { name: 'plugin-b', enabled: true, state: { loaded: false } }],
      ['p3', { name: 'plugin-disabled', enabled: false, state: { loaded: false } }],
    ]);
    await run();
    expect(ctx.status).toBe(503);
    expect(ctx.body?.failed).toEqual(['plugins']);
  });

  it('caches healthy dependency probes within short TTL and bypasses cache on drain', async () => {
    const prevCache = process.env.CLUSTER_READINESS_CACHE_MS;
    process.env.CLUSTER_READINESS_CACHE_MS = '2000';
    try {
      const { ctx, app, run } = fixture();
      const readinessState: ReadinessLifecycleState = {
        afterStartAt: Date.now() - 60_000,
        draining: false,
        drainReason: null,
        drainStartedAt: null,
      };
      app.pm.get.mockReturnValue({
        workerIdAllocator: { getStatus: () => ({ healthy: true, workerId: 1 }) },
        readinessState,
      });

      await run();
      expect(ctx.status).toBe(200);
      expect(app.db.sequelize.query).toHaveBeenCalledTimes(1);

      await run();
      expect(ctx.status).toBe(200);
      expect(app.db.sequelize.query).toHaveBeenCalledTimes(1);

      readinessState.draining = true;
      await run();
      expect(ctx.status).toBe(503);
      expect(ctx.body?.status).toBe('draining');

      resetReadinessProbeCache(app);
    } finally {
      if (prevCache === undefined) delete process.env.CLUSTER_READINESS_CACHE_MS;
      else process.env.CLUSTER_READINESS_CACHE_MS = prevCache;
    }
  });
});
