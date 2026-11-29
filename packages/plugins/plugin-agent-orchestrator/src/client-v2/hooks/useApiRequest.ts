/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useApp } from '@nocobase/client-v2';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * client-v2 adapters for the two data-layer hooks the v1 admin tabs relied on
 * (`useAPIClient` and `useRequest` from `@nocobase/client`). client-v2 exposes
 * neither, so these reimplement just the slice the orchestrator UI uses on top
 * of `useApp().apiClient`, keeping the call sites unchanged.
 *
 * v1 contract preserved here:
 * - `useRequest` resolves `data` to the response BODY (`response.data`), so a
 *   list endpoint returning `{ data: rows, meta }` is read as `result.data.data`
 *   / `result.data.meta` — identical to the v1 tabs.
 */

export type ApiRequestService =
  | {
      url: string;
      method?: string;
      params?: Record<string, unknown>;
      data?: unknown;
    }
  | (() => Promise<unknown>);

export type ApiRequestOptions = {
  /** Do not fire on mount; caller triggers via `run`. */
  manual?: boolean;
  /** Re-run whenever any dependency changes (mirrors ahooks refreshDeps). */
  refreshDeps?: unknown[];
  onSuccess?: (data: unknown) => void;
  onError?: (error: unknown) => void;
};

export type ApiRequestResult<TData = unknown> = {
  data: TData | undefined;
  loading: boolean;
  error: unknown;
  refresh: () => void;
  run: (overrideParams?: Record<string, unknown>) => Promise<TData | undefined>;
};

/** Returns the v2 application's API client (replacement for v1 `useAPIClient`). */
export function useApiClient() {
  return useApp().apiClient;
}

/**
 * Minimal `useRequest` replacement. Supports object services
 * (`{ url, method, params }`) and function services, plus `manual`,
 * `refreshDeps`, and `onSuccess`/`onError` — the only options the tabs use.
 */
export function useRequest<TData = unknown>(
  service: ApiRequestService,
  options: ApiRequestOptions = {},
): ApiRequestResult<TData> {
  const api = useApiClient();
  const { manual = false, refreshDeps = [], onSuccess, onError } = options;

  const [data, setData] = useState<TData | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(!manual);
  const [error, setError] = useState<unknown>(undefined);

  // Keep the latest service/callbacks without forcing them into refreshDeps.
  const serviceRef = useRef(service);
  serviceRef.current = service;
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // Guards against out-of-order responses and post-unmount state writes.
  // Each `run` claims a monotonically increasing id; only the newest in-flight
  // request is allowed to commit results, and none may commit after unmount.
  const mountedRef = useRef(true);
  const latestRequestId = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(
    async (overrideParams?: Record<string, unknown>): Promise<TData | undefined> => {
      const current = serviceRef.current;
      const requestId = ++latestRequestId.current;
      const isCurrent = () => mountedRef.current && requestId === latestRequestId.current;
      setLoading(true);
      setError(undefined);
      try {
        let body: TData;
        if (typeof current === 'function') {
          body = (await current()) as TData;
        } else {
          // Serialize object filters as JSON, matching APIClient.resource(), so qs arrayFormat='brackets' does not collapse $or/$and arrays.
          const mergedParams: Record<string, unknown> = { ...(current.params || {}), ...(overrideParams || {}) };
          if (mergedParams.filter && typeof mergedParams.filter === 'object') {
            mergedParams.filter = JSON.stringify(mergedParams.filter);
          }
          const response = await api.request({
            url: current.url,
            method: current.method || 'get',
            params: mergedParams,
            data: current.data,
          });
          const rawData = response?.data;
          body = (
            rawData &&
            typeof rawData === 'object' &&
            rawData.data &&
            typeof rawData.data === 'object' &&
            'data' in rawData.data
              ? rawData.data
              : rawData
          ) as TData;
        }
        if (!isCurrent()) return undefined;
        setData(body);
        onSuccessRef.current?.(body);
        return body;
      } catch (err) {
        if (!isCurrent()) return undefined;
        setError(err);
        onErrorRef.current?.(err);
        return undefined;
      } finally {
        if (isCurrent()) {
          setLoading(false);
        }
      }
    },
    [api],
  );

  const refresh = useCallback(() => {
    run();
  }, [run]);

  useEffect(() => {
    if (manual) return;
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, refreshDeps);

  return { data, loading, error, refresh, run };
}
