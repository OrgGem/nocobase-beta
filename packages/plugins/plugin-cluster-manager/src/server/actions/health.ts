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
import { randomUUID } from 'crypto';
import type { PluginClusterManagerServer } from '../plugin';
import { isPluginHotReloadInProgress } from '../services/plugin-hot-reload';
import { getRedisClient } from '../utils/redis';

type CheckResult = { status: 'ok' | 'error'; detail?: string; latencyMs?: number };

export interface ReadinessLifecycleState {
  afterStartAt: number | null;
  draining: boolean;
  drainReason: string | null;
  drainStartedAt: number | null;
}

interface CachedDependencyProbe {
  expiresAt: number;
  checks: Record<string, CheckResult>;
}

const DEFAULT_READINESS_SETTLE_MS = 5_000;
const DEFAULT_READINESS_CACHE_MS = 1_500;
const dependencyProbeCache = new WeakMap<object, CachedDependencyProbe>();

export function resetReadinessProbeCache(app?: object): void {
  if (app) {
    dependencyProbeCache.delete(app);
  }
}

function parseNonNegativeMs(raw: string | undefined, fallback: number, maxMs: number): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(Math.floor(parsed), maxMs);
}

function getReadinessSettleMs(): number {
  const defaultMs = process.env.VITEST ? 0 : DEFAULT_READINESS_SETTLE_MS;
  return parseNonNegativeMs(process.env.CLUSTER_READINESS_SETTLE_MS, defaultMs, 60_000);
}

function getReadinessCacheMs(): number {
  const defaultMs = process.env.VITEST ? 0 : DEFAULT_READINESS_CACHE_MS;
  return parseNonNegativeMs(process.env.CLUSTER_READINESS_CACHE_MS, defaultMs, 10_000);
}

async function runCheck(check: () => Promise<void>): Promise<CheckResult> {
  const startedAt = Date.now();
  try {
    await check();
    return { status: 'ok', latencyMs: Date.now() - startedAt };
  } catch (error: unknown) {
    return {
      status: 'error',
      detail: error instanceof Error ? error.message : String(error),
      latencyMs: Date.now() - startedAt,
    };
  }
}

function inspectEnabledPlugins(app: Context['app']): string[] {
  const pm = app.pm as unknown as {
    getPlugins?: () => Iterable<[unknown, { name?: string; enabled?: boolean; state?: { loaded?: boolean } }]>;
  };
  if (typeof pm?.getPlugins !== 'function') {
    return [];
  }
  const notLoaded: string[] = [];
  for (const [, instance] of pm.getPlugins()) {
    if (instance?.enabled && instance.state?.loaded !== true) {
      notLoaded.push(instance.name || 'unknown');
    }
  }
  return notLoaded;
}

export const healthActions = {
  async liveness(ctx: Context, next: () => Promise<void>) {
    ctx.body = { status: 'ok', timestamp: new Date().toISOString() };
    await next();
  },

  async readiness(ctx: Context, next: () => Promise<void>) {
    const plugin = (ctx.app.pm.get('plugin-cluster-manager') || ctx.app.pm.get('cluster-manager')) as
      | PluginClusterManagerServer
      | undefined;
    const lifecycle = plugin?.readinessState;
    const includeDetails = Boolean(ctx.state?.currentUser);

    // Pre-stop drain must fail closed immediately (0ms, bypass cache) so HAProxy removes the node before shutdown.
    if (lifecycle?.draining) {
      ctx.status = 503;
      ctx.body = {
        status: 'draining',
        maintaining: lifecycle.drainReason || 'draining',
        failed: ['draining'],
        timestamp: new Date().toISOString(),
        ...(includeDetails
          ? {
              version: process.env.NOCOBASE_VERSION || process.version,
              mode: process.env.WORKER_MODE || 'main',
              checks: {
                draining: {
                  status: 'error',
                  detail: `Node is draining (${lifecycle.drainReason || 'shutdown'})`,
                },
              },
            }
          : {}),
      };
      await next();
      return;
    }

    const checks: Record<string, CheckResult> = {};

    // Core retains maintainingMessage after command_end; the command state is the maintenance authority.
    const command = ctx.app.getMaintaining();
    const maintaining =
      command && (command.status !== 'command_end' || command.error)
        ? ctx.app.maintainingMessage || command.status
        : null;
    const settleMs = getReadinessSettleMs();

    checks.application = await runCheck(async () => {
      if (maintaining) throw new Error('Application is in maintenance');
      if (ctx.app.stopped || !(await ctx.app.isStarted())) throw new Error('Application is not started');
      const appWithLoaded = ctx.app as unknown as { loaded?: boolean };
      if (appWithLoaded.loaded === false) throw new Error('Application is still loading');
      if (lifecycle) {
        if (lifecycle.afterStartAt === null) {
          throw new Error('Application afterStart has not completed');
        }
        const elapsed = Date.now() - lifecycle.afterStartAt;
        if (settleMs > 0 && elapsed < settleMs) {
          throw new Error(`Application startup settle window in progress (${elapsed}ms/${settleMs}ms)`);
        }
      }
    });

    checks.plugins = await runCheck(async () => {
      if (isPluginHotReloadInProgress()) {
        throw new Error('Plugin hot-reload is in progress');
      }
      const pendingPlugins = inspectEnabledPlugins(ctx.app);
      if (pendingPlugins.length > 0) {
        throw new Error(`Enabled plugins not yet loaded: ${pendingPlugins.slice(0, 5).join(', ')}`);
      }
    });

    // Reuse recent passing dependency checks for a short TTL so 2s HAProxy polls do not spam Redis writes/locks.
    const cacheMs = getReadinessCacheMs();
    const now = Date.now();
    const cached = cacheMs > 0 ? dependencyProbeCache.get(ctx.app) : undefined;

    if (cached && cached.expiresAt > now) {
      Object.assign(checks, cached.checks);
    } else {
      const probeKey = `cluster-manager:readiness:${randomUUID()}`;
      const depChecks: Record<string, CheckResult> = {};

      depChecks.database = await runCheck(async () => {
        await ctx.app.db.sequelize.query('SELECT 1');
      });

      depChecks.cache = await runCheck(async () => {
        const expected = randomUUID();
        await ctx.app.cache.set(probeKey, expected, 10_000);
        const actual = await ctx.app.cache.get(probeKey);
        await ctx.app.cache.del(probeKey);
        if (actual !== expected) throw new Error('Shared cache read-after-write check failed');
      });

      depChecks.redis = await runCheck(async () => {
        const redis = getRedisClient(ctx.app);
        if (!redis) throw new Error('Cluster Redis is not configured');
        const result = await redis.sendCommand(['PING']);
        if (result !== 'PONG') throw new Error(`Unexpected Redis PING response: ${String(result)}`);
      });

      depChecks.pubsub = await runCheck(async () => {
        if (!(await ctx.app.pubSubManager.isConnected())) throw new Error('Redis Pub/Sub adapter is not connected');
      });

      depChecks.queue = await runCheck(async () => {
        if (!ctx.app.eventQueue.isConnected()) throw new Error('Redis event queue is not connected');
      });

      depChecks.lock = await runCheck(async () => {
        const lock = await ctx.app.lockManager.tryAcquire(`readiness:${randomUUID()}`);
        await lock.release();
      });

      depChecks.workerId = await runCheck(async () => {
        const status = plugin?.workerIdAllocator?.getStatus();
        if (status) {
          if (!status.healthy || status.workerId === null) {
            throw new Error(status.lastError || 'Worker ID lease is unhealthy');
          }
          return;
        }
        const allocator = ctx.app.workerIdAllocator as unknown as { adapter?: unknown };
        if (!allocator.adapter) throw new Error('Redis Worker ID allocator is not configured');
      });

      Object.assign(checks, depChecks);

      const allDepsHealthy = Object.values(depChecks).every((result) => result.status === 'ok');
      if (cacheMs > 0 && allDepsHealthy) {
        dependencyProbeCache.set(ctx.app, {
          expiresAt: Date.now() + cacheMs,
          checks: depChecks,
        });
      } else {
        dependencyProbeCache.delete(ctx.app);
      }
    }

    const failed = Object.entries(checks)
      .filter(([, result]) => result.status === 'error')
      .map(([name]) => name);
    const ready = failed.length === 0;
    ctx.status = ready ? 200 : 503;

    // This endpoint is public (load balancers and docker healthchecks call it without a session). Raw check errors can expose internal topology (DB host/port, Redis address, auth failures), so detailed results are only returned to authenticated callers.
    ctx.body = {
      status: ready ? 'ready' : 'not-ready',
      maintaining,
      failed,
      timestamp: new Date().toISOString(),
      ...(includeDetails
        ? {
            version: process.env.NOCOBASE_VERSION || process.version,
            mode: process.env.WORKER_MODE || 'main',
            checks,
          }
        : {}),
    };
    await next();
  },
};
