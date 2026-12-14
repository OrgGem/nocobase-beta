// SPDX-License-Identifier: Apache-2.0

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePagedPolling } from '../usePagedPolling';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('keeps the last successful rows, backs off, stops on completion and restarts on refresh', async () => {
  vi.useFakeTimers();
  const error = vi.fn();
  const running = { rows: ['running'], total: 1, active: true };
  const load = vi
    .fn()
    .mockResolvedValueOnce(running)
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('still offline'))
    .mockResolvedValueOnce({ rows: ['completed'], total: 1, active: false })
    .mockResolvedValue(running);
  const { result, unmount } = renderHook(() => usePagedPolling(load, error));
  const tick = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  await tick(6000);
  expect(result.current.rows).toEqual(['running']);
  expect(error).toHaveBeenCalledOnce();
  await tick(5999);
  expect(load).toHaveBeenCalledTimes(3);
  await tick(1);
  expect(result.current.rows).toEqual(['completed']);
  await tick(60000);
  expect(load).toHaveBeenCalledTimes(4);
  await act(async () => result.current.refresh());
  await tick(3000);
  expect(load).toHaveBeenCalledTimes(6);
  unmount();
  await tick(60000);
  expect(load).toHaveBeenCalledTimes(6);
});

it('ignores stale responses from a previous page and retries an initial failure', async () => {
  vi.useFakeTimers();
  let finish!: (value: unknown) => void;
  const load = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ rows: ['new'], total: 21, active: false });
  const error = vi.fn();
  const { result } = renderHook(() => usePagedPolling(load, error));
  await act(async () => result.current.pagination.onChange(2));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  await act(async () => finish({ rows: ['stale'], total: 21, active: true }));
  expect(result.current.rows).toEqual(['new']);
  expect(error).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
