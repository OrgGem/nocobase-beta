// SPDX-License-Identifier: Apache-2.0

import { expect, it, vi } from 'vitest';
import { LoopSchedulerService } from '../services/LoopSchedulerService';

it('uses separate HA job keys for loop patterns sharing a schedule and reuses a key on reschedule', async () => {
  const manager = { addJob: vi.fn(() => ({})), removeJob: vi.fn() };
  const repo = {
    find: async () => [{ id: 17 }, { id: 26 }],
    findOne: async () => ({ enabled: true, triggerType: 'cron' }),
  };
  const plugin = {
    db: { getRepository: () => repo },
    app: { cronJobManager: manager, logger: { info: vi.fn(), error: vi.fn() } },
  };
  const pattern = { cronExpression: '*/5 * * * *', timezone: 'UTC' };
  const scheduler = new LoopSchedulerService(plugin as never, { get: async () => ({ pattern }) } as never, {} as never);
  await scheduler.start();
  pattern.cronExpression = '*/10 * * * *';
  await scheduler.resyncPattern(17);
  expect(manager.addJob).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ haJobKey: 'plugin-agent-orchestrator:loop:17' }),
  );
  expect(manager.addJob).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ haJobKey: 'plugin-agent-orchestrator:loop:26' }),
  );
  expect(manager.addJob).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ haJobKey: 'plugin-agent-orchestrator:loop:17' }),
  );
  scheduler.stop();
});
