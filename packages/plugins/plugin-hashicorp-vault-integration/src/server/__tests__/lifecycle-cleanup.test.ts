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
import PluginHashicorpVaultIntegrationServer from '../plugin';

describe('PluginHashicorpVaultIntegrationServer cron lifecycle', () => {
  it('removes cron job on beforeStop and beforeReload so restarted apps do not leak jobs', () => {
    const emitter = new EventEmitter();
    const jobs: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
    const removeJob = vi.fn((job: { stop: () => void }) => job.stop());
    const app = Object.assign(emitter, {
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      db: { closed: vi.fn(() => false) },
      cronJobManager: {
        started: true,
        addJob: vi.fn(() => {
          const job = { start: vi.fn(), stop: vi.fn() };
          jobs.push(job);
          return job;
        }),
        removeJob,
      },
    });

    const plugin = new PluginHashicorpVaultIntegrationServer(app as never, {
      name: 'plugin-hashicorp-vault-integration',
    });
    const internals = plugin as unknown as {
      scheduleSyncJob: () => void;
      handleBeforeStop: () => void;
    };

    app.on('beforeStop', internals.handleBeforeStop);
    app.on('beforeReload', internals.handleBeforeStop);

    internals.scheduleSyncJob();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].start).toHaveBeenCalledTimes(1);

    app.emit('beforeStop');
    expect(removeJob).toHaveBeenCalledTimes(1);
    expect(removeJob).toHaveBeenCalledWith(jobs[0]);

    internals.scheduleSyncJob();
    expect(jobs).toHaveLength(2);
    app.emit('beforeReload');
    expect(removeJob).toHaveBeenCalledTimes(2);
    expect(removeJob).toHaveBeenCalledWith(jobs[1]);
  });
});
