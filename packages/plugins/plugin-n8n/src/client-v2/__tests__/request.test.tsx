// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import * as client from '@nocobase/client-v2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecutionList } from '../components/ExecutionList';
import { MetricsPanel } from '../components/MetricsPanel';
import {
  MAX_ERROR_ATTEMPTS,
  MIN_RELOAD_DELAY_MS,
  runN8nSequentialRequest,
  useN8nRequest,
} from '../hooks/useN8nRequest';

let instanceId: string | number | null = '90071992547409933';
const refreshInstancesMock = vi.fn(async () => {});
const refreshOverviewMock = vi.fn(async () => {});

vi.mock('../context/InstanceContext', () => ({
  useCurrentInstance: () => ({
    instanceId,
    currentInstance: instanceId ? { id: Number(instanceId), name: 'Primary n8n', baseUrl: 'http://n8n.local' } : null,
    executionWorkflowFilter: undefined,
    setExecutionWorkflowFilter: vi.fn(),
    refreshInstances: refreshInstancesMock,
    refreshOverview: refreshOverviewMock,
  }),
}));

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  instanceId = '90071992547409933';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('n8n native V2 request lifecycle and controlled sequential reload', () => {
  it('preserves string IDs, clears data when switching instance and ignores a late previous response', async () => {
    const app = client.createMockClient();
    vi.spyOn(client, 'useApp').mockReturnValue(app);
    const requests: { resolve: (value: unknown) => void }[] = [];
    const request = vi
      .spyOn(app.apiClient, 'request')
      .mockImplementation(() => new Promise((resolve) => requests.push({ resolve })));
    const hook = renderHook(() => useN8nRequest('n8nWorkflows', 'list'));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(request.mock.calls[0][0]).toMatchObject({ params: { instanceId: '90071992547409933' } });
    instanceId = '90071992547409934';
    hook.rerender();
    expect(hook.result.current.data).toBeNull();
    await waitFor(() => expect(requests).toHaveLength(2));
    await act(async () => requests[1].resolve({ data: { data: [{ id: 'new' }] } }));
    await act(async () => requests[0].resolve({ data: { data: [{ id: 'old' }] } }));
    expect(hook.result.current.data).toEqual([{ id: 'new' }]);
    instanceId = null;
    hook.rerender();
    expect(hook.result.current.data).toBeNull();
    hook.unmount();
  });

  it('executes requests sequentially one-by-one and prevents infinite reload loops on Executions and Metrics tabs', async () => {
    const app = client.createMockClient();
    vi.spyOn(client, 'useApp').mockReturnValue(app);

    let inFlightCount = 0;
    let maxConcurrent = 0;
    const callOrder: string[] = [];
    const pendingResolvers: Array<() => void> = [];

    vi.spyOn(app.apiClient, 'request').mockImplementation((cfg: { url?: string }) => {
      const url = String(cfg.url || '');
      callOrder.push(url);
      inFlightCount += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlightCount);

      return new Promise((resolve) => {
        pendingResolvers.push(() => {
          inFlightCount -= 1;
          if (url === 'n8nMonitoring:health') {
            resolve({ data: { data: { status: 'healthy', latencyMs: 12 } } });
          } else if (url === 'n8nMonitoring:metrics') {
            resolve({ data: { data: { timestamp: new Date().toISOString(), heapUsed: 52428800 } } });
          } else {
            resolve({ data: { data: [] } });
          }
        });
      });
    });

    const execView = render(<ExecutionList />);
    await waitFor(() => expect(pendingResolvers).toHaveLength(1));
    expect(callOrder).toEqual(['n8nWorkflows:list']);

    // Second request (n8nExecutions:list) must not start until first request finishes
    await act(async () => {
      pendingResolvers.shift()?.();
    });
    await waitFor(() => expect(pendingResolvers).toHaveLength(1));
    expect(callOrder).toEqual(['n8nWorkflows:list', 'n8nExecutions:list']);

    await act(async () => {
      pendingResolvers.shift()?.();
    });
    // Must stay stable after settling — no runaway re-render reload storm
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(callOrder).toEqual(['n8nWorkflows:list', 'n8nExecutions:list']);
    execView.unmount();

    const metricsView = render(<MetricsPanel />);
    await waitFor(() => expect(pendingResolvers).toHaveLength(1));
    expect(callOrder).toEqual(['n8nWorkflows:list', 'n8nExecutions:list', 'n8nMonitoring:health']);

    await act(async () => {
      pendingResolvers.shift()?.();
    });
    await waitFor(() => expect(pendingResolvers).toHaveLength(1));
    expect(callOrder[3]).toBe('n8nMonitoring:metrics');

    await act(async () => {
      pendingResolvers.shift()?.();
    });
    await waitFor(() => expect(pendingResolvers).toHaveLength(1));
    expect(callOrder[4]).toBe('n8nMonitoring:metricsHistory');

    await act(async () => {
      pendingResolvers.shift()?.();
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(callOrder).toHaveLength(5);
    expect(maxConcurrent).toBe(1);
    metricsView.unmount();
  });

  it('enforces a minimum 10s delay between consecutive reloads and coalesces duplicate refresh triggers', async () => {
    vi.useFakeTimers();
    const app = client.createMockClient();
    vi.spyOn(client, 'useApp').mockReturnValue(app);

    let seq = 0;
    const request = vi.spyOn(app.apiClient, 'request').mockImplementation(async () => {
      seq += 1;
      return { data: { data: [{ id: `row-${seq}` }] } };
    });

    const hook = renderHook(() => useN8nRequest('n8nExecutions', 'list'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(hook.result.current.data).toEqual([{ id: 'row-1' }]);

    // Trigger multiple reloads at t = 2s and t = 4s — must wait until t = 10s and fire only once
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    let reloadPromise: Promise<unknown> | undefined;
    act(() => {
      hook.result.current.refresh();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    act(() => {
      reloadPromise = hook.result.current.refresh();
    });

    // At t = 9.999s (still < 10s since initial completion at t = 0), no second request has been sent
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN_RELOAD_DELAY_MS - 4001);
    });
    expect(request).toHaveBeenCalledTimes(1);

    // Reaching t = 10s releases the single coalesced reload
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2);
      await reloadPromise;
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(hook.result.current.data).toEqual([{ id: 'row-2' }]);
    hook.unmount();
  });

  it('caps failed requests at 3 attempts with a 10s delay between attempts and halts further automatic retries', async () => {
    vi.useFakeTimers();
    const api = {};
    const fetcher = vi.fn(async () => {
      throw new Error('503 Service Unavailable');
    });
    const attemptErrors: number[] = [];

    let caughtError: Error | null = null;
    const promise = runN8nSequentialRequest(api, 'exec-503-key', fetcher, {
      onAttemptError: (_err, attempt) => {
        attemptErrors.push(attempt);
      },
    }).catch((err: Error) => {
      caughtError = err;
    });

    // Attempt 1 fires immediately at t = 0s
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(attemptErrors).toEqual([1]);
    expect(caughtError).toBeNull();

    // Before 10s, Attempt 2 must not fire
    await vi.advanceTimersByTimeAsync(MIN_RELOAD_DELAY_MS - 1);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // At t = 10s, Attempt 2 fires
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(attemptErrors).toEqual([1, 2]);
    expect(caughtError).toBeNull();

    // Before another 10s (t = 19.999s), Attempt 3 must not fire
    await vi.advanceTimersByTimeAsync(MIN_RELOAD_DELAY_MS - 1);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // At t = 20s, Attempt 3 fires and terminates the retry loop (MAX_ERROR_ATTEMPTS = 3)
    await vi.advanceTimersByTimeAsync(1);
    await promise;
    expect(fetcher).toHaveBeenCalledTimes(MAX_ERROR_ATTEMPTS);
    expect(caughtError?.message).toBe('503 Service Unavailable');

    // Subsequent automatic reload attempts after 3 failures must halt immediately without hitting the server
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(runN8nSequentialRequest(api, 'exec-503-key', fetcher, { isReload: true })).rejects.toThrow(
      '503 Service Unavailable',
    );
    expect(fetcher).toHaveBeenCalledTimes(MAX_ERROR_ATTEMPTS);

    // Manual user refresh (resetErrorBudget: true) after >=10s can recover when server comes back up
    fetcher.mockImplementationOnce(async () => ({ recovered: true }) as never);
    const recovered = await runN8nSequentialRequest(api, 'exec-503-key', fetcher, {
      isReload: true,
      resetErrorBudget: true,
    });
    expect(recovered).toEqual({ recovered: true });
    expect(fetcher).toHaveBeenCalledTimes(MAX_ERROR_ATTEMPTS + 1);
  });
});
