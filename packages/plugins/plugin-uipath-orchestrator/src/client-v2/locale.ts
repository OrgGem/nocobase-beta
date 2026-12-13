// SPDX-License-Identifier: Apache-2.0

import { useApp } from '@nocobase/client-v2';

export const namespace = 'plugin-uipath-orchestrator';

export function useT() {
  const app = useApp();
  return (str: string, options?: any): string =>
    app.i18n.t(str, { ns: [namespace, 'client'], ...options }) as unknown as string;
}

export function tStr(key: string) {
  return `{{t(${JSON.stringify(key)}, { ns: ['${namespace}', 'client'], nsMode: 'fallback' })}}`;
}
