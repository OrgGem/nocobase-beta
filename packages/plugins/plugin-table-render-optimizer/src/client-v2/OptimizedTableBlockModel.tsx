/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { TableBlockModel } from '@nocobase/client-v2';
import { observable } from '@nocobase/flow-engine';
import type { ColumnsType } from 'antd/es/table/interface';
import { OptimizedTable } from './OptimizedTable';
import { normalizeSettings, Row } from './data';
import { tExpr } from './locale';

export class OptimizedTableBlockModel extends TableBlockModel {
  readonly rendererColumns = observable.ref<ColumnsType<Row>>([]);

  getColumns() {
    const columns = super.getColumns();
    // Reuse the inherited column autorun instead of recomputing columns on selection/scroll.
    this.rendererColumns.value = columns;
    return columns;
  }

  renderComponent() {
    const saved = this.getStepParams('tableRenderOptimizerSettings', 'render');
    const settings = normalizeSettings({
      mode: this.props.tableRenderOptimizerMode ?? saved?.mode,
      maxHeight: this.props.tableRenderOptimizerMaxHeight ?? saved?.maxHeight,
    });
    if (this.context.flowSettingsEnabled || settings.mode === 'native') return super.renderComponent();
    return <OptimizedTable model={this} columns={this.rendererColumns.value} maxHeight={settings.maxHeight} />;
  }
}

OptimizedTableBlockModel.registerFlow({
  key: 'tableRenderOptimizerSettings',
  title: tExpr('Table rendering'),
  sort: 900,
  steps: {
    render: {
      title: tExpr('Table rendering'),
      defaultParams: { mode: 'auto', maxHeight: 600 },
      uiSchema: {
        mode: {
          type: 'string',
          title: tExpr('Renderer'),
          'x-decorator': 'FormItem',
          'x-component': 'Select',
          enum: [
            { label: tExpr('Optimized'), value: 'auto' },
            { label: tExpr('Native'), value: 'native' },
          ],
        },
        maxHeight: {
          type: 'number',
          title: tExpr('Maximum body height (px)'),
          'x-decorator': 'FormItem',
          'x-component': 'NumberPicker',
          'x-component-props': { min: 1, precision: 0 },
        },
      },
      handler(ctx, params) {
        const settings = normalizeSettings(params);
        ctx.model.setProps({
          tableRenderOptimizerMode: settings.mode,
          tableRenderOptimizerMaxHeight: settings.maxHeight,
        });
      },
    },
  },
});
