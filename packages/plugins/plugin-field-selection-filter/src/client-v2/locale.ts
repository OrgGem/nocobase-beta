// SPDX-License-Identifier: Apache-2.0

import { tExpr as flowTExpr, useFlowEngine } from '@nocobase/flow-engine';

export const NAMESPACE = 'plugin-field-selection-filter';

export function useT() {
  const engine = useFlowEngine();
  return (key: string) => engine.context.t(key, { ns: [NAMESPACE, 'client'], nsMode: 'fallback' });
}

export function tExpr(key: string) {
  return flowTExpr(key, { ns: [NAMESPACE, 'client'], nsMode: 'fallback' });
}
