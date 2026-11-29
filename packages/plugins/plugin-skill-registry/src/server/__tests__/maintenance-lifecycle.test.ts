/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import PluginSkillRegistryServer from '../plugin';

type MaintenanceRuntime = {
  startMaintenance(): Promise<void>;
  stopMaintenance(): Promise<void>;
  runMaintenance(): Promise<void> | undefined;
  performMaintenance(): Promise<void>;
  maintenanceJob: unknown;
};

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((_resolve) => {
    resolve = _resolve;
  });
  return { promise, resolve };
}

describe('Skill Registry maintenance lifecycle', () => {
  let app: MockServer;
  let plugin: PluginSkillRegistryServer;
  let runtime: MaintenanceRuntime;

  beforeAll(async () => {
    app = await createMockServer({
      skipSupervisor: true,
      plugins: [
        'field-sort',
        'users',
        'auth',
        'acl',
        'data-source-manager',
        'data-source-main',
        'error-handler',
        [PluginSkillRegistryServer, { name: 'plugin-skill-registry' }],
      ],
    });
    plugin = app.pm.get(PluginSkillRegistryServer);
    runtime = plugin as unknown as MaintenanceRuntime;
    await runtime.stopMaintenance();
  }, 120_000);

  afterAll(async () => {
    await app?.destroy();
  });

  it('coalesces overlapping ticks, drains on stop, and can restart without duplicate cron jobs', async () => {
    const gate = deferred();
    const maintenance = vi.spyOn(runtime, 'performMaintenance').mockReturnValue(gate.promise);
    const addJob = vi.spyOn(app.cronJobManager, 'addJob');
    const removeJob = vi.spyOn(app.cronJobManager, 'removeJob');
    try {
      const starting = runtime.startMaintenance();
      const tick = runtime.runMaintenance();
      expect(runtime.runMaintenance()).toBe(tick);
      expect(maintenance).toHaveBeenCalledOnce();
      const job = runtime.maintenanceJob;
      let stopped = false;
      const stopping = runtime.stopMaintenance().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(stopped).toBe(false);
      expect(removeJob).toHaveBeenCalledWith(job);
      expect(runtime.runMaintenance()).toBeUndefined();
      gate.resolve();
      await Promise.all([starting, tick, stopping]);
      expect(runtime.maintenanceJob).toBeNull();
      maintenance.mockResolvedValue(undefined);
      await runtime.startMaintenance();
      expect(addJob).toHaveBeenCalledTimes(2);
      expect(maintenance).toHaveBeenCalledTimes(2);
    } finally {
      gate.resolve();
      await runtime.stopMaintenance();
      maintenance.mockRestore();
      addJob.mockRestore();
      removeJob.mockRestore();
    }
  });

  it('makes the actual application stop wait before closing the database', async () => {
    const gate = deferred();
    const maintenance = vi.spyOn(runtime, 'performMaintenance').mockReturnValue(gate.promise);
    const close = vi.spyOn(app.db, 'close');
    try {
      expect(app.listeners('beforeStop')).toContain(runtime.stopMaintenance);
      const running = runtime.startMaintenance();
      const stopping = app.stop();
      await Promise.resolve();
      expect(close).not.toHaveBeenCalled();
      gate.resolve();
      await Promise.all([running, stopping]);
      expect(close).toHaveBeenCalledOnce();
      expect(runtime.runMaintenance()).toBeUndefined();
      expect(maintenance).toHaveBeenCalledOnce();
    } finally {
      gate.resolve();
      maintenance.mockRestore();
      close.mockRestore();
    }
  });

  it('removes lifecycle subscriptions when the plugin is disabled', async () => {
    await plugin.beforeDisable();
    expect(app.listeners('afterStart')).not.toContain(runtime.startMaintenance);
    expect(app.listeners('beforeStop')).not.toContain(runtime.stopMaintenance);
    expect(runtime.maintenanceJob).toBeNull();
    expect(runtime.runMaintenance()).toBeUndefined();
  });
});
