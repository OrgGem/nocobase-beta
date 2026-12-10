/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { createContext, useContext } from 'react';

export interface CiHttpRequestConfig {
  url: string;
  method?: 'get' | 'post' | 'put' | 'delete' | 'GET' | 'POST' | 'PUT' | 'DELETE';
  params?: Record<string, unknown>;
  data?: unknown;
}

export interface WorkflowCiApiLike {
  request<T = { data?: unknown }>(config: CiHttpRequestConfig): Promise<{ data: T }>;
}

export type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export interface WorkflowCiRouteAppLike {
  getPublicPath?: () => string;
  router?: {
    getBasename?: () => string | undefined;
  };
}

export interface WorkflowCiRuntimeContextValue {
  api: WorkflowCiApiLike;
  t: TranslateFn;
  app?: WorkflowCiRouteAppLike | null;
}

const defaultTranslate: TranslateFn = (key, options) => {
  if (!options) return key;
  return key.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, token: string) => {
    const val = options[token];
    return val === undefined || val === null ? '' : String(val);
  });
};

const CiRuntimeContext = createContext<WorkflowCiRuntimeContextValue | null>(null);

export const WorkflowCiRuntimeProvider: React.FC<{
  api: WorkflowCiApiLike;
  t?: TranslateFn;
  app?: WorkflowCiRouteAppLike | null;
  children: React.ReactNode;
}> = ({ api, t = defaultTranslate, app, children }) => {
  const value = React.useMemo(() => ({ api, t, app }), [api, t, app]);
  return <CiRuntimeContext.Provider value={value}>{children}</CiRuntimeContext.Provider>;
};

export function useWorkflowCiRuntime(): WorkflowCiRuntimeContextValue {
  const ctx = useContext(CiRuntimeContext);
  if (!ctx) {
    throw new Error('useWorkflowCiRuntime must be used inside WorkflowCiRuntimeProvider');
  }
  return ctx;
}
