// SPDX-License-Identifier: Apache-2.0

import { EventEmitter } from 'node:events';
import Plugin from '../plugin';
import { LockAcquireError } from '@nocobase/lock-manager';
import { describe, expect, it, vi } from 'vitest';
import { installCronPatch } from '../cron-patch';

function createCronManager() {
  const jobs: Array<{ onTick?: (...args: unknown[]) => unknown }> = [];
  const manager = {
    addJob: vi.fn((options: { haJobKey?: string; cronTime?: string; onTick?: (...args: unknown[]) => unknown }) => {
      const job = { onTick: options.onTick };
      jobs.push(job);
      return job;
    }),
    jobs,
    start: vi.fn(),
    stop: vi.fn(),
  };
  return manager;
}

describe('installCronPatch', () => {
  it('wraps cron callbacks registered after installation', async () => {
    const manager = createCronManager();
    const app = {
      cronJobManager: manager,
      logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
      lockManager: undefined,
    } as never;
    const restore = installCronPatch(app);
    const callback = vi.fn();

    manager.addJob({ cronTime: '*/5 * * * * *', onTick: callback });
    await manager.jobs[0].onTick?.();

    expect(callback).toHaveBeenCalledOnce();
    restore();
    expect(manager.addJob).not.toBeUndefined();
  });
});

it('coordinates jobs across nodes even after reordering and rescheduling, without blocking independent jobs', async () => {
  vi.stubEnv('LOCK_ADAPTER_DEFAULT', 'redis');
  const locks = new Set<string>();
  const lockManager = {
    async tryAcquire(key: string) {
      if (locks.has(key)) throw new LockAcquireError('busy');
      locks.add(key);
      return {
        async runExclusive(fn: () => Promise<void>) {
          try {
            await fn();
          } finally {
            locks.delete(key);
          }
        },
      };
    },
  };
  function node(name: string) {
    const cronJobManager = createCronManager();
    installCronPatch({ name, cronJobManager, lockManager, logger: { info: vi.fn(), debug: vi.fn() } } as never);
    return cronJobManager;
  }
  const a = node('main'),
    b = node('main'),
    c = node('other');
  const onTick = vi.fn();
  const job = { haJobKey: 'plugin-user-memory:sync', cronTime: '0 0 3 * * *', onTick };
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    a.addJob({ ...job, haJobKey: 'other:job' });
    const running = a.addJob({ ...job, onTick: () => pending }).onTick?.();
    await b.addJob(job).onTick?.();
    await b.addJob({ ...job, cronTime: '0 0 2 * * *' }).onTick?.();
    expect(onTick).not.toHaveBeenCalled();
    await a.jobs[0].onTick?.();
    await c.addJob(job).onTick?.();
    expect(onTick).toHaveBeenCalledTimes(2);
    release();
    await running;
    const legacy = { cronTime: job.cronTime, onTick: vi.fn() };
    await Promise.all([a.addJob(legacy).onTick?.(), b.addJob(legacy).onTick?.()]);
    expect(legacy.onTick).toHaveBeenCalledOnce();
    expect(locks.size).toBe(0);
  } finally {
    release();
    vi.unstubAllEnvs();
  }
});

it('restores the original scheduler on stop, reinstalls on start and detaches on reload', async () => {
  const cronJobManager = createCronManager();
  const original = cronJobManager.addJob;
  const app = Object.assign(new EventEmitter(), { cronJobManager, logger: { info: vi.fn(), debug: vi.fn() } });
  const plugin = new Plugin(app as never, { name: 'plugin-ha-scheduler' });
  await plugin.beforeLoad();
  expect(cronJobManager.addJob).not.toBe(original);
  app.emit('beforeStop');
  expect(cronJobManager.addJob).toBe(original);
  app.emit('beforeStart');
  expect(cronJobManager.addJob).not.toBe(original);
  app.emit('beforeReload');
  expect(cronJobManager.addJob).toBe(original);
  expect(app.listenerCount('beforeStart')).toBe(0);
  expect(app.listenerCount('beforeStop')).toBe(0);
  await plugin.afterDisable();
});
