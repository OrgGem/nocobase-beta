// SPDX-License-Identifier: Apache-2.0

import { useCallback } from 'react';
import { useApp } from '@nocobase/client-v2';
import { tExpr as baseTExpr } from '@nocobase/flow-engine';

export const namespace = '@nocobase/plugin-n8n';

export function useT() {
  const app = useApp();
  return useCallback(
    (str: string, options?: Record<string, unknown>): string =>
      app.i18n.t(str, { ns: [namespace, 'client'], ...options }) as unknown as string,
    [app.i18n],
  );
}

export function tStr(key: string) {
  return `{{t(${JSON.stringify(key)}, { ns: ['${namespace}', 'client'], nsMode: 'fallback' })}}`;
}

export function tExpr(key: string) {
  return baseTExpr(key, { ns: [namespace, 'client'], nsMode: 'fallback' });
}
