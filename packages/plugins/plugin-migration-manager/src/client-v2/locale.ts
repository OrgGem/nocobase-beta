/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { tExpr as baseTExpr, useFlowEngine } from '@nocobase/flow-engine';
import { PLUGIN_NAME } from '../shared/constants';

export function useT() {
  const engine = useFlowEngine();
  return (key: string, options?: Record<string, unknown>): string =>
    String(engine.context.t(key, { ...options, ns: [PLUGIN_NAME, 'client'] }));
}

export function tExpr(key: string): string {
  return String(baseTExpr(key, { ns: [PLUGIN_NAME, 'client'], nsMode: 'fallback' }));
}
