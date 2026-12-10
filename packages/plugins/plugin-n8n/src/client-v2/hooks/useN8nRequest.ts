// SPDX-License-Identifier: Apache-2.0

import { useApp } from '@nocobase/client-v2';
import { useCurrentInstance } from '../context/InstanceContext';
import { useState, useEffect, useCallback, useRef } from 'react';
import type { AxiosResponse } from 'axios';
import {
  MAX_ERROR_ATTEMPTS,
  MIN_RELOAD_DELAY_MS,
  isAbortError,
  isForceRefreshOption,
  isResetErrorBudgetOption,
  runN8nSequentialRequest,
  type N8nRefreshOptions,
  type SequentialRequestOptions,
} from './reloadCoordinator';

export {
  MAX_ERROR_ATTEMPTS,
  MIN_RELOAD_DELAY_MS,
  isAbortError,
  isForceRefreshOption,
  isResetErrorBudgetOption,
  runN8nSequentialRequest,
  type N8nRefreshOptions,
  type SequentialRequestOptions,
};

type ResponseData = AxiosResponse['data'];

export interface UseN8nRequestOptions {
  enabled?: boolean;
}

/**
 * Schedules sequential auto-reload using recursive setTimeout after each completed cycle,
 * guaranteeing at least MIN_RELOAD_DELAY_MS (10s) between reloads and stopping after MAX_ERROR_ATTEMPTS (3) consecutive errors.
 */
export function useN8nAutoRefresh(
  enabled: boolean,
  intervalSeconds: number,
  onReload: () => Promise<unknown> | void,
): void {
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;

  useEffect(() => {
    if (!enabled || intervalSeconds <= 0) return undefined;

    let cancelled = false;
    let consecutiveFailures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const delayMs = Math.max(MIN_RELOAD_DELAY_MS, intervalSeconds * 1000);

    const runTick = async () => {
      if (cancelled) return;
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        try {
          await onReloadRef.current();
          consecutiveFailures = 0;
        } catch (err: unknown) {
          if (!isAbortError(err)) {
            consecutiveFailures += 1;
            if (consecutiveFailures >= MAX_ERROR_ATTEMPTS) {
              return;
            }
          }
        }
      }
      if (!cancelled) {
        timer = setTimeout(runTick, delayMs);
      }
    };

    timer = setTimeout(runTick, delayMs);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [enabled, intervalSeconds]);
}

export function useN8nRequest(
  resource: string,
  action: string,
  extraParams: Record<string, unknown> = {},
  options: UseN8nRequestOptions = {},
) {
  const { enabled = true } = options;
  const api = useApp().apiClient;
  const { instanceId } = useCurrentInstance();
  const paramsKey = JSON.stringify(extraParams);
  const requestKey = JSON.stringify([instanceId, resource, action, paramsKey]);
  const [state, setState] = useState<{ key: string; data: ResponseData; loading: boolean; error: Error | null }>({
    key: '',
    data: null,
    loading: false,
    error: null,
  });
  const generation = useRef(0);
  const controller = useRef<AbortController>();
  const extraParamsRef = useRef(extraParams);
  extraParamsRef.current = extraParams;

  const execute = useCallback(
    async (isReload: boolean, force = false, resetErrorBudget = false) => {
      const current = ++generation.current;
      controller.current?.abort();
      if (!instanceId) {
        setState({ key: requestKey, data: null, loading: false, error: null });
        return undefined;
      }
      const active = new AbortController();
      controller.current = active;
      setState((prev) => ({
        key: requestKey,
        data: prev.key === requestKey ? prev.data : null,
        loading: true,
        error: prev.key === requestKey ? prev.error : null,
      }));
      try {
        const result = await runN8nSequentialRequest(
          api,
          requestKey,
          async (signal) => {
            const res = await api.request({
              url: `${resource}:${action}`,
              params: { instanceId, ...extraParamsRef.current },
              signal,
            });
            return res?.data?.data ?? res?.data;
          },
          {
            signal: active.signal,
            isReload,
            force,
            resetErrorBudget,
            onAttemptStart: () => {
              if (current === generation.current && !active.signal.aborted) {
                setState((prev) => ({
                  key: requestKey,
                  data: prev.key === requestKey ? prev.data : null,
                  loading: true,
                  error: prev.key === requestKey ? prev.error : null,
                }));
              }
            },
            onAttemptError: (attemptErr) => {
              if (current === generation.current && !active.signal.aborted) {
                setState((prev) => ({
                  key: requestKey,
                  data: prev.key === requestKey ? prev.data : null,
                  loading: false,
                  error: attemptErr,
                }));
              }
            },
          },
        );
        if (current === generation.current && !active.signal.aborted) {
          setState({ key: requestKey, data: result, loading: false, error: null });
          return result;
        }
      } catch (err: unknown) {
        if (current === generation.current && !active.signal.aborted && !isAbortError(err)) {
          setState((prev) => ({
            key: requestKey,
            data: prev.key === requestKey ? prev.data : null,
            loading: false,
            error: err instanceof Error ? err : new Error(String(err)),
          }));
        }
      }
      return undefined;
    },
    [api, instanceId, resource, action, requestKey],
  );

  const refresh = useCallback(
    async (refreshOptions?: N8nRefreshOptions | unknown) => {
      return execute(true, isForceRefreshOption(refreshOptions), isResetErrorBudgetOption(refreshOptions));
    },
    [execute],
  );

  const invalidateRequests = useCallback(() => {
    generation.current++;
    controller.current?.abort();
  }, []);

  // Re-fetch when enabled and the selected instance, action or parameters change.
  useEffect(() => {
    if (!enabled) {
      invalidateRequests();
      return undefined;
    }
    execute(false);
    return invalidateRequests;
  }, [enabled, execute, invalidateRequests]);

  return {
    data: state.key === requestKey ? state.data : null,
    loading: enabled ? (state.key === requestKey ? state.loading : !!instanceId) : false,
    error: state.key === requestKey ? state.error : null,
    refresh,
  };
}
