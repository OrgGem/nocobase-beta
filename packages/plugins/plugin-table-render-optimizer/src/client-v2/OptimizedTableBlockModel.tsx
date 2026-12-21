/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { TableBlockModel, TableColumnModel } from '@nocobase/client-v2';
import type { FlowModel } from '@nocobase/flow-engine';
import { observable } from '@nocobase/flow-engine';
import type { ColumnsType, ColumnType } from 'antd/es/table/interface';
import { OptimizedTable } from './OptimizedTable';
import { adjustColumnOrder, markVariableHeightColumn, normalizeSettings, Row } from './data';
import { canFastRenderTableColumn, createFastColumnRenderer } from './fastCell';
import { createFastActionsColumnRenderer, isTableActionsColumn } from './fastActions';
import { tExpr } from './locale';

type ColumnModelWithProps = FlowModel & {
  getColumnProps?: () => ColumnType<Row> | null | undefined;
};

export class OptimizedTableBlockModel extends TableBlockModel {
  readonly rendererColumns = observable.ref<ColumnsType<Row>>([]);

  private getOptimizerSettings() {
    const saved = this.getStepParams('tableRenderOptimizerSettings', 'render');
    return normalizeSettings({
      mode: this.props.tableRenderOptimizerMode ?? saved?.mode,
      maxHeight: this.props.tableRenderOptimizerMaxHeight ?? saved?.maxHeight,
    });
  }

  private buildCachedOnCell(column: TableColumnModel): NonNullable<ColumnType<Row>['onCell']> {
    let cachedAllowedActions: unknown = undefined;
    let editableCache = new WeakMap<Row, boolean>();
    const customOnCell = column.props.onCell as
      | ((record: Row, recordIndex?: number) => Record<string, unknown> | undefined)
      | undefined;
    const colEditable = Boolean(column.props.editable);
    const width = typeof column.props.width === 'number' ? column.props.width - 16 : undefined;
    const dataIndex = column.props.dataIndex;
    const title = column.props.title;
    const overflowMode = column.props.overflowMode;

    return (record: Row, recordIndex?: number) => {
      const cellProps = customOnCell ? customOnCell(record, recordIndex) || {} : {};
      let editable = false;
      if (colEditable) {
        const currentAllowed = this.resource?.getMeta?.('allowedActions');
        if (currentAllowed !== cachedAllowedActions) {
          cachedAllowedActions = currentAllowed;
          editableCache = new WeakMap<Row, boolean>();
        }
        const cached = editableCache.get(record);
        if (cached !== undefined) {
          editable = cached;
        } else {
          editable = column.canQuickEdit(record);
          editableCache.set(record, editable);
        }
      }
      return {
        ...cellProps,
        record,
        recordIndex: (record?.__index as string | number | undefined) ?? recordIndex,
        width,
        editable,
        dataIndex,
        title,
        overflowMode,
        model: column,
      };
    };
  }

  private buildOptimizedColumn(column: ColumnModelWithProps): ColumnType<Row> | null {
    const colProps = column.getColumnProps?.();
    if (!colProps) return null;

    if (isTableActionsColumn(column)) {
      return {
        ...colProps,
        render: createFastActionsColumnRenderer(column, this.collection, this.resource),
      };
    }

    if (column instanceof TableColumnModel) {
      const optimizedOnCell = this.buildCachedOnCell(column);
      if (canFastRenderTableColumn(column)) {
        const field = !Array.isArray(column.subModels?.field) ? column.subModels?.field : undefined;
        const fieldOverflow = (field?.getProps?.() as { overflowMode?: unknown } | undefined)?.overflowMode;
        const colOverflow = (column.props as { overflowMode?: unknown }).overflowMode;
        const fastColumn: ColumnType<Row> = {
          ...colProps,
          onCell: optimizedOnCell,
          render: createFastColumnRenderer(column),
        };
        if (fieldOverflow === 'wrap' || colOverflow === 'wrap') {
          markVariableHeightColumn(fastColumn);
        }
        return fastColumn;
      }
      return markVariableHeightColumn({
        ...colProps,
        onCell: optimizedOnCell,
      });
    }

    return markVariableHeightColumn({ ...colProps });
  }

  getColumns() {
    const settings = this.getOptimizerSettings();
    if (this.context.flowSettingsEnabled || settings.mode === 'native') {
      const columns = super.getColumns();
      // Reuse the inherited column autorun instead of recomputing columns on selection/scroll.
      this.rendererColumns.value = columns;
      return columns;
    }

    const cols = this.mapSubModels('columns', (column) => this.buildOptimizedColumn(column as ColumnModelWithProps))
      .filter((col): col is ColumnType<Row> => Boolean(col))
      .concat({ key: 'empty' });
    const ordered = adjustColumnOrder(cols);
    this.rendererColumns.value = ordered;
    return ordered;
  }

  renderComponent() {
    const settings = this.getOptimizerSettings();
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
