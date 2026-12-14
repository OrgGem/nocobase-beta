// SPDX-License-Identifier: Apache-2.0

import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import Plugin from '../plugin';
import { GitPipelineService } from '../services/GitPipelineService';

it('waits for restart after hot enable before polling the newly synced tables', async () => {
  const app = Object.assign(new EventEmitter(), {
    started: true,
    pm: { get: vi.fn() },
    resourceManager: { define: vi.fn(), use: vi.fn() },
    acl: { registerSnippet: vi.fn(), allow: vi.fn() },
  });
  const plugin = new Plugin(app as never, { name: 'plugin-workflow-portainer' });
  const start = vi.spyOn(GitPipelineService.prototype, 'start').mockResolvedValue(undefined);
  const stop = vi.spyOn(GitPipelineService.prototype, 'stop').mockResolvedValue(undefined);
  try {
    await plugin.load();
    expect(start).not.toHaveBeenCalled();
    app.emit('afterStart');
    expect(start).toHaveBeenCalledOnce();
    app.emit('beforeReload');
    expect(stop).toHaveBeenCalledOnce();
    expect(app.listenerCount('afterStart')).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});
