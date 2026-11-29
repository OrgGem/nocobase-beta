// SPDX-License-Identifier: Apache-2.0

import { useApp } from '@nocobase/client-v2';
import { useCallback } from 'react';
import { name, tExpr } from '../locale/namespace';

export { name as namespace, tExpr };

export function useT() {
  const app = useApp();
  return useCallback((key: string) => app.i18n.t(key, { ns: [name, 'client'] }) as string, [app.i18n]);
}
