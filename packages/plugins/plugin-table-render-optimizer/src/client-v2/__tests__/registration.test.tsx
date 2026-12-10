/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FlowEngine } from '@nocobase/flow-engine';
import { TableBlockModel } from '@nocobase/client-v2';
import { OptimizedTableBlockModel } from '../OptimizedTableBlockModel';
import { installTableOptimizer } from '../install';

function createEngine() {
  const engine = new FlowEngine();
  engine.registerModels({ TableBlockModel });
  engine.dataSourceManager.getDataSource('main').addCollection({
    name: 'items',
    filterTargetKey: 'code',
    fields: [
      { name: 'code', type: 'string', interface: 'input' },
      { name: 'sort', type: 'sort', interface: 'sort' },
    ],
  });
  return engine;
}

describe('v2 model registry override', () => {
  it('loads an existing schema under the same identity and preserves native resource/flows', () => {
    const engine = createEngine();
    expect(installTableOptimizer(engine)).toBe(true);
    const model = engine.createModel<OptimizedTableBlockModel>({
      uid: 'saved-table',
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'items' } } },
    });
    expect(model).toBeInstanceOf(OptimizedTableBlockModel);
    expect(model).toBeInstanceOf(TableBlockModel);
    expect(model.uid).toBe('saved-table');
    expect(model.collection.name).toBe('items');
    expect(model.resource.getRequestOptions().headers['X-With-ACL-Meta']).toBe('true');
    expect(model.getFlow('tableSettings')).toBeDefined();
    expect(model.getFlow('tableRenderOptimizerSettings')).toBeDefined();
    expect(model.isRowSelectionEnabled()).toBe(true);
  });

  it('is idempotent and does not replace a model owned by another plugin', () => {
    const engine = createEngine();
    installTableOptimizer(engine);
    const registered = engine.getModelClass('TableBlockModel');
    expect(installTableOptimizer(engine)).toBe(true);
    expect(engine.getModelClass('TableBlockModel')).toBe(registered);
    class OtherTable extends TableBlockModel {}
    const other = createEngine();
    other.registerModels({ TableBlockModel: OtherTable });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(installTableOptimizer(other)).toBe(false);
    expect(other.getModelClass('TableBlockModel')).toBe(OtherTable);
    warning.mockRestore();
  });

  it('falls back to native rendering explicitly without changing persisted use', () => {
    const engine = createEngine();
    installTableOptimizer(engine);
    const model = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: {
        resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'items' } },
        tableRenderOptimizerSettings: { render: { mode: 'native', maxHeight: 420 } },
      },
    });
    const native = vi.spyOn(TableBlockModel.prototype, 'renderComponent').mockReturnValue(<span>native</span>);
    expect(model.renderComponent()).toEqual(<span>native</span>);
    expect(native).toHaveBeenCalledOnce();
    expect(model.use).toBe('TableBlockModel');
    native.mockRestore();
  });

  it('applies settings through reactive props and preserves designer rendering', () => {
    const engine = createEngine();
    installTableOptimizer(engine);
    const model = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'items' } } },
    });
    const step = model.getFlow('tableRenderOptimizerSettings').steps.render;
    const context = { model } as unknown as Parameters<typeof step.handler>[0];
    step.handler(context, { mode: 'auto', maxHeight: 420 });
    expect(model.props.tableRenderOptimizerMaxHeight).toBe(420);
    const native = vi.spyOn(TableBlockModel.prototype, 'renderComponent').mockReturnValue(<span>designer</span>);
    step.handler(context, { mode: 'native', maxHeight: 420 });
    expect(model.renderComponent()).toEqual(<span>designer</span>);
    step.handler(context, { mode: 'auto', maxHeight: 420 });
    model.context.defineProperty('flowSettingsEnabled', { value: true });
    expect(model.renderComponent()).toEqual(<span>designer</span>);
    expect(native).toHaveBeenCalledTimes(2);
    native.mockRestore();
  });
});
