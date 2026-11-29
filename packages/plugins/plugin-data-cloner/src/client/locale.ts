// SPDX-License-Identifier: Apache-2.0

import { tExpr as _tExpr } from '@nocobase/flow-engine';
import { NAMESPACE, useDataClonerTranslation } from '../client-v2/locale';

export { NAMESPACE };

export function useT() {
  return useDataClonerTranslation();
}

export function tExpr(key: string) {
  return _tExpr(key, { ns: [NAMESPACE, 'client'] });
}
