// SPDX-License-Identifier: Apache-2.0

import { tExpr as _tExpr } from '@nocobase/flow-engine';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from './../../package.json';

export function useT() {
  const { t } = useTranslation([pkg.name, 'client']);
  return useCallback((str: string) => t(str), [t]);
}

export function tExpr(key: string) {
  return _tExpr(key, { ns: [pkg.name, 'client'] });
}
