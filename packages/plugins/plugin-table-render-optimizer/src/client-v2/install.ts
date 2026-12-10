/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { TableBlockModel } from '@nocobase/client-v2';
import type { FlowEngine } from '@nocobase/flow-engine';
import { OptimizedTableBlockModel } from './OptimizedTableBlockModel';

const marker = Symbol.for('plugin-table-render-optimizer.model');
Object.defineProperty(OptimizedTableBlockModel, marker, { value: true });

export function installTableOptimizer(engine: FlowEngine): boolean {
  const current = engine.getModelClass('TableBlockModel');
  // A Symbol marker also handles separate client/client-v2 bundles sharing one engine.
  if (current && Reflect.get(current, marker)) return true;
  if (current !== TableBlockModel) {
    console.warn('[plugin-table-render-optimizer] TableBlockModel is missing or overridden; registration skipped.');
    return false;
  }
  engine.registerModels({ TableBlockModel: OptimizedTableBlockModel });
  return true;
}
