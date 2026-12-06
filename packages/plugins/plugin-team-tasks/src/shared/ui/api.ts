/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { NAMESPACE } from '../lifecycle';

export interface TaskApi {
  request(options: {
    url: string;
    method?: 'get' | 'post';
    params?: Record<string, unknown>;
    data?: unknown;
    headers?: Record<string, string>;
  }): Promise<{ data: { data: unknown } }>;
}
export function useTaskText() {
  const { t } = useTranslation(NAMESPACE);
  return useCallback((key: string): string => String(t(key)), [t]);
}
export async function request<T>(
  api: TaskApi,
  action: string,
  data?: unknown,
  params?: Record<string, unknown>,
): Promise<T> {
  const response = await api.request({
    url: 'teamTasks:' + action,
    method: data === undefined ? 'get' : 'post',
    data,
    params,
  });
  return response.data.data as T;
}
export function errorText(error: unknown, fallback: string) {
  const response = (error as { response?: { data?: { errors?: Array<{ message?: string }> } } })?.response;
  return response?.data?.errors?.[0]?.message || fallback;
}
