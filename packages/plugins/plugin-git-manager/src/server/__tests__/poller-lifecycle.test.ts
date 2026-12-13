// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import { getPollerStatus, pollAllRepos, startPoller, stopPoller } from '../poller';

function mockApp(find = vi.fn().mockResolvedValue([])) {
  return { db: { getRepository: () => ({ find }) }, log: {} } as unknown as Application;
}

describe('Poller application isolation', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts one timer per application and stops only the requested application', async () => {
    vi.useFakeTimers();
    const firstFind = vi.fn().mockResolvedValue([]);
    const secondFind = vi.fn().mockResolvedValue([]);
    const first = mockApp(firstFind);
    const second = mockApp(secondFind);
    try {
      startPoller(first);
      startPoller(first);
      startPoller(second);
      expect(vi.getTimerCount()).toBe(2);
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(firstFind).toHaveBeenCalledTimes(1);
      expect(secondFind).toHaveBeenCalledTimes(1);
      stopPoller(second);
      expect(getPollerStatus(first).running).toBe(true);
      expect(getPollerStatus(second).running).toBe(false);
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(firstFind).toHaveBeenCalledTimes(2);
      expect(secondFind).toHaveBeenCalledTimes(1);
    } finally {
      stopPoller(first);
      stopPoller(second);
    }
  });

  it('prevents concurrent cycles in one application while allowing another application', async () => {
    let finish = () => {};
    const pending = new Promise<never[]>((resolve) => {
      finish = () => resolve([]);
    });
    const firstFind = vi.fn().mockReturnValue(pending);
    const secondFind = vi.fn().mockResolvedValue([]);
    const first = mockApp(firstFind);
    const second = mockApp(secondFind);
    const running = pollAllRepos(first);
    try {
      await pollAllRepos(first);
      await pollAllRepos(second);
      expect(firstFind).toHaveBeenCalledTimes(1);
      expect(secondFind).toHaveBeenCalledTimes(1);
      expect(getPollerStatus(first).polling).toBe(true);
      expect(getPollerStatus(second).polling).toBe(false);
    } finally {
      finish();
      await running;
    }
    expect(getPollerStatus(first).polling).toBe(false);
  });

  it('triggers a startup catch-up poll shortly after startPoller without waiting the full 5-minute interval', async () => {
    vi.useFakeTimers();
    const find = vi.fn().mockResolvedValue([]);
    const app = mockApp(find);
    try {
      startPoller(app);
      expect(find).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15 * 1000);
      expect(find).toHaveBeenCalledTimes(1);
    } finally {
      stopPoller(app);
    }
  });

  it('shares poller state between an app Proxy (plugin.app) and the raw Application (ctx.app)', () => {
    vi.useFakeTimers();
    const rawApp = mockApp();
    const proxiedApp = new Proxy(rawApp, {
      get(target, prop, receiver) {
        return Reflect.get(target, prop, receiver);
      },
    });
    try {
      startPoller(proxiedApp);
      expect(getPollerStatus(rawApp).running).toBe(true);
      expect(getPollerStatus(proxiedApp).running).toBe(true);
      stopPoller(rawApp);
      expect(getPollerStatus(proxiedApp).running).toBe(false);
    } finally {
      stopPoller(rawApp);
    }
  });
});
