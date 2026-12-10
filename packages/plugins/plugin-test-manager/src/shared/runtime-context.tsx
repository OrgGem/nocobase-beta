/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { createContext, useContext } from 'react';

export interface TestManagerHttpRequestConfig {
  url: string;
  method?: 'get' | 'post' | 'put' | 'delete' | 'GET' | 'POST' | 'PUT' | 'DELETE';
  params?: Record<string, unknown>;
  data?: unknown;
}

export interface TestManagerApiLike {
  request<T = { data?: unknown }>(config: TestManagerHttpRequestConfig): Promise<{ data: T }>;
}

export type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export interface TestManagerRouteAppLike {
  getPublicPath?: () => string;
  router?: {
    getBasename?: () => string | undefined;
  };
}

export interface TestManagerRuntimeContextValue {
  api: TestManagerApiLike;
  t: TranslateFn;
  app?: TestManagerRouteAppLike | null;
}

const defaultTranslate: TranslateFn = (key, options) => {
  if (!options) return key;
  return key.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, token: string) => {
    const val = options[token];
    return val === undefined || val === null ? '' : String(val);
  });
};

const RuntimeContext = createContext<TestManagerRuntimeContextValue | null>(null);

export const TestManagerRuntimeProvider: React.FC<{
  api: TestManagerApiLike;
  t?: TranslateFn;
  app?: TestManagerRouteAppLike | null;
  children: React.ReactNode;
}> = ({ api, t = defaultTranslate, app, children }) => {
  const value = React.useMemo(() => ({ api, t, app }), [api, t, app]);
  return <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>;
};

export function useOptionalTestManagerRuntime(): TestManagerRuntimeContextValue | null {
  return useContext(RuntimeContext);
}

export function useTestManagerRuntime(): TestManagerRuntimeContextValue {
  const ctx = useContext(RuntimeContext);
  if (!ctx) {
    throw new Error('useTestManagerRuntime must be used inside TestManagerRuntimeProvider');
  }
  return ctx;
}
