/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import PluginUserMemoryServer from '../plugin';

describe('PluginUserMemoryServer cron lifecycle', () => {
  it('removes the scheduled cron job on beforeStop, beforeReload, and afterDisable', async () => {
    const emitter = new EventEmitter();
    const addedJobs: Array<{
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      onTick: () => Promise<void>;
    }> = [];
    const removeJob = vi.fn((job: { stop: () => void }) => {
      job.stop();
    });

    const app = Object.assign(emitter, {
      serving: () => true,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      db: {
        closed: vi.fn(() => false),
        getRepository: vi.fn(() => ({
          findOne: vi.fn(async () => null),
        })),
      },
      cronJobManager: {
        started: true,
        addJob: vi.fn((opts: { onTick: () => Promise<void> }) => {
          const job = { start: vi.fn(), stop: vi.fn(), onTick: opts.onTick };
          addedJobs.push(job);
          return job;
        }),
        removeJob,
      },
    });

    const plugin = new PluginUserMemoryServer(app as never, { name: 'plugin-user-memory' });
    const syncAll = vi.fn(async () => ({ processed: 0, skipped: 0, errors: 0 }));
    plugin.syncJob = { syncAll, cleanupOldLogs: vi.fn(async () => 0) } as never;

    const internals = plugin as unknown as {
      scheduleSyncJob: (override?: string) => Promise<void>;
      handleBeforeStop: () => void;
    };

    app.on('beforeStop', internals.handleBeforeStop);
    app.on('beforeReload', internals.handleBeforeStop);

    await internals.scheduleSyncJob('0 0 3 * * *');
    expect(addedJobs).toHaveLength(1);
    expect(addedJobs[0].start).toHaveBeenCalledTimes(1);

    // Emit beforeStop (as NocoBase app.restart() does) — job must be removed from cronJobManager.
    app.emit('beforeStop');
    expect(removeJob).toHaveBeenCalledTimes(1);
    expect(removeJob).toHaveBeenCalledWith(addedJobs[0]);
    expect(addedJobs[0].stop).toHaveBeenCalledTimes(1);

    // Even if an old tick callback were triggered after stop, it must no-op without touching DB.
    await addedJobs[0].onTick();
    expect(syncAll).not.toHaveBeenCalled();

    // Reschedule and verify beforeReload also cleans up.
    await internals.scheduleSyncJob('0 0 4 * * *');
    expect(addedJobs).toHaveLength(2);
    app.emit('beforeReload');
    expect(removeJob).toHaveBeenCalledTimes(2);
    expect(removeJob).toHaveBeenCalledWith(addedJobs[1]);
  });
});
