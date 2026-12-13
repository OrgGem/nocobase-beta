/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PluginDocumentUnderstandingServer from '../plugin';

describe('PluginDocumentUnderstandingServer beforeStop cleanup', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('clears userWfTimer and destroys service when beforeStop or beforeReload fires', async () => {
    vi.useFakeTimers();
    const emitter = new EventEmitter();
    const destroy = vi.fn();
    const app = Object.assign(emitter, {
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      db: {
        closed: vi.fn(() => false),
        off: vi.fn(),
        getCollection: vi.fn(() => null),
      },
    });

    const plugin = new PluginDocumentUnderstandingServer(app as never, { name: 'plugin-document-understanding' });
    plugin.service = { destroy } as never;
    const internals = plugin as unknown as {
      userWfTimer: NodeJS.Timeout | null;
      handleBeforeStop: () => Promise<void>;
    };
    internals.userWfTimer = setInterval(() => undefined, 30_000);

    app.on('beforeStop', internals.handleBeforeStop);
    for (const listener of app.listeners('beforeStop')) {
      await (listener as () => Promise<void>)();
    }

    expect(internals.userWfTimer).toBeNull();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
