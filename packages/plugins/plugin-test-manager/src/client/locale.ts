/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useAPIClient, useApp } from '@nocobase/client';
import { useCallback } from 'react';
import { NAMESPACE } from '../shared/constants';
import type { TestManagerApiLike, TranslateFn } from '../shared/runtime-context';

export function useT(): TranslateFn {
  const app = useApp();
  return useCallback(
    (key: string, options?: Record<string, unknown>): string =>
      app.i18n.t(key, { ns: [NAMESPACE, 'client'], nsMode: 'fallback', ...options }) as unknown as string,
    [app.i18n],
  );
}

export function useV1ApiAdapter(): TestManagerApiLike {
  const api = useAPIClient();
  return api as unknown as TestManagerApiLike;
}

export function tStr(key: string): string {
  return `{{t(${JSON.stringify(key)}, { ns: ['${NAMESPACE}', 'client'], nsMode: 'fallback' })}}`;
}
