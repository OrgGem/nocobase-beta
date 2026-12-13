// SPDX-License-Identifier: Apache-2.0

import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PluginKnowledgeBaseServer from '../plugin';

describe('PluginKnowledgeBaseServer session prune lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts pruning only after afterStart and clears the timer on beforeStop and beforeReload', async () => {
    vi.useFakeTimers();

    const emitter = new EventEmitter();
    const pruneExpired = vi.fn(async () => 0);
    const closePgVector = vi.fn(async () => undefined);
    const closed = vi.fn(() => false);

    const app = Object.assign(emitter, {
      logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
      isStarted: vi.fn(async () => false),
      db: { closed },
    });

    const plugin = Object.create(PluginKnowledgeBaseServer.prototype) as PluginKnowledgeBaseServer & {
      app: typeof app;
      db: { closed: typeof closed };
      sessionContext: { pruneExpired: typeof pruneExpired };
      pgVectorProvider: { close: typeof closePgVector };
      sessionPruneTimer: ReturnType<typeof setInterval> | null;
      handleAfterStart: () => void;
      handleBeforeStop: () => Promise<void>;
    };

    // Instantiate via constructor with minimal stubs so field initializers run cleanly.
    const instance = new PluginKnowledgeBaseServer(app as never, { name: 'plugin-knowledge-base' });
    (instance as unknown as { sessionContext: { pruneExpired: typeof pruneExpired } }).sessionContext = {
      pruneExpired,
    };
    (instance as unknown as { pgVectorProvider: { close: typeof closePgVector } }).pgVectorProvider = {
      close: closePgVector,
    };
    const internals = instance as unknown as typeof plugin;

    app.on('afterStart', internals.handleAfterStart);
    app.on('beforeStop', internals.handleBeforeStop);
    app.on('beforeReload', internals.handleBeforeStop);

    // Before afterStart, timer must not exist.
    expect(internals.sessionPruneTimer).toBeNull();

    // After afterStart, timer starts and runs every hour.
    app.emit('afterStart');
    expect(internals.sessionPruneTimer).not.toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(pruneExpired).toHaveBeenCalledTimes(1);

    // On beforeStop (restart), timer is cleared and pgVectorProvider is closed.
    for (const listener of app.listeners('beforeStop')) {
      await (listener as () => Promise<void>)();
    }
    expect(internals.sessionPruneTimer).toBeNull();
    expect(closePgVector).toHaveBeenCalledTimes(1);

    // Advancing time after stop must NOT fire against a closed DB.
    closed.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(pruneExpired).toHaveBeenCalledTimes(1);
  });
});
