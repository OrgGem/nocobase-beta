/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ILock } from '@nocobase/lock-manager';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VectorizationBusy, withVectorizationLock } from '../services/vectorization-lock';

describe('vectorization worker leases', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function fixture(local: boolean) {
    const release = vi.fn(async () => {});
    const renew = vi.fn(async () => {});
    const acquire = vi.fn(async (ttl: number) => {
      expect(ttl).toBeGreaterThan(0);
      await renew();
      return release;
    });
    const lock: ILock = {
      acquire,
      release,
      ...(local ? { extend: renew } : {}),
      runExclusive: async (work) => work(),
    };
    return { lock, renew, acquire, release };
  }

  it.each([true, false])('keeps a long provider call owned with bounded leases (local=%s)', async (local) => {
    const f = fixture(local);
    let finish = () => {};
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const work = withVectorizationLock(f.lock, async (assertOwned) => {
      await gate;
      await assertOwned();
      return 'checkpoint';
    });
    await vi.advanceTimersByTimeAsync(75_000);
    expect(f.renew.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(f.acquire.mock.calls.every(([ttl]) => ttl === 30_000)).toBe(true);
    expect(f.release).not.toHaveBeenCalled();
    finish();
    await expect(work).resolves.toBe('checkpoint');
    expect(f.release).toHaveBeenCalledTimes(1);
    const count = f.renew.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.renew).toHaveBeenCalledTimes(count);
  });

  it('rejects a late provider result after ownership is lost instead of committing it', async () => {
    const f = fixture(false);
    const commit = vi.fn();
    let finish = () => {};
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const work = withVectorizationLock(f.lock, async (assertOwned) => {
      await gate;
      await assertOwned();
      commit();
    });
    await vi.advanceTimersByTimeAsync(1);
    f.renew.mockRejectedValueOnce(new Error('owner was replaced'));
    await vi.advanceTimersByTimeAsync(10_000);
    const rejected = expect(work).rejects.toBeInstanceOf(VectorizationBusy);
    finish();
    await rejected;
    expect(commit).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('refuses a checkpoint after the worker was suspended beyond its lease', async () => {
    const f = fixture(true);
    await expect(
      withVectorizationLock(f.lock, async (assertOwned) => {
        vi.setSystemTime(Date.now() + 31_000);
        await assertOwned();
      }),
    ).rejects.toBeInstanceOf(VectorizationBusy);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
});
