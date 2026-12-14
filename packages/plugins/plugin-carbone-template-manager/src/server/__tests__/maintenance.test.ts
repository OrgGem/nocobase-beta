// SPDX-License-Identifier: Apache-2.0

import { EventEmitter } from 'node:events';
import { ACL } from '@nocobase/acl';
import { expect, it, vi } from 'vitest';
import Plugin from '../plugin';

it('runs a single maintenance interval after reloads and releases it on stop, reload or disable', async () => {
  const app = Object.assign(new EventEmitter(), {
    acl: new ACL(),
    db: { import: vi.fn(), on: vi.fn() },
    resourcer: { registerActionHandlers: vi.fn() },
    pm: { get: vi.fn() },
    logger: { info: vi.fn(), warn: vi.fn() },
  });
  const run = vi.fn(async () => undefined);
  const load = async () => {
    const plugin = new Plugin(app as never, { name: 'plugin-carbone-template-manager' });
    Object.defineProperty(plugin, 'cleanupTempFiles', { value: vi.fn(async () => undefined) });
    Object.defineProperty(plugin, 'runMaintenance', { value: run });
    await plugin.load();
    return plugin;
  };
  vi.useFakeTimers();
  try {
    await load();
    app.emit('beforeReload');
    await load();
    app.emit('beforeReload');
    const plugin = await load();
    await vi.advanceTimersByTimeAsync(3600000);
    expect(run).not.toHaveBeenCalled();
    app.emit('afterStart');
    app.emit('afterStart');
    await vi.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledOnce();
    app.emit('beforeStop');
    await vi.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledOnce();
    app.emit('afterStart');
    await plugin.afterDisable();
    await vi.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledOnce();
    expect(app.listenerCount('afterStart')).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
