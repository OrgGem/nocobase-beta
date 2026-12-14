// SPDX-License-Identifier: Apache-2.0

import { EventEmitter } from 'node:events';
import type { Application } from '@nocobase/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PluginAIBrowserServer from '../plugin';

vi.mock('../tools', () => ({}));
vi.mock('../drivers', () => ({ PlaywrightDriver: class {} }));

describe('AI Browser cleanup timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each(['beforeStop', 'beforeReload'])('cancels both schedules on %s and resumes only once', async (event) => {
    const find = vi.fn().mockResolvedValue([]);
    const app = Object.assign(new EventEmitter(), {
      db: { getRepository: () => ({ find }) },
      resourceManager: { define: vi.fn(), registerPreActionHandler: vi.fn() },
      acl: { allow: vi.fn(), registerSnippet: vi.fn() },
      logger: { warn: vi.fn() },
    });
    const plugin = new PluginAIBrowserServer(app as unknown as Application, { name: 'plugin-ai-browser' });
    await plugin.load();
    app.emit(event);
    await vi.advanceTimersByTimeAsync(31000);
    expect(find).not.toHaveBeenCalled();

    if (event === 'beforeReload') await plugin.load();
    app.emit('afterStart');
    await vi.advanceTimersByTimeAsync(16000);
    expect(find).toHaveBeenCalledTimes(2);
    app.emit('beforeStop');
    app.emit('beforeReload');
    await vi.advanceTimersByTimeAsync(31000);
    expect(find).toHaveBeenCalledTimes(2);
    expect(app.listenerCount('afterStart')).toBe(0);
  });
});
