/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Key } from 'react';
import type { ColumnsType, ColumnType, SorterResult } from 'antd/es/table/interface';

export type Row = Record<string, unknown> & { children?: Row[] };
export type KeyField = string | string[];
export type OptimizerSettings = { mode: 'auto' | 'native'; maxHeight: number };

export function normalizeSettings(value?: Partial<OptimizerSettings>): OptimizerSettings {
  return {
    mode: value?.mode === 'native' ? 'native' : 'auto',
    maxHeight: Number.isInteger(value?.maxHeight) && value.maxHeight > 0 ? value.maxHeight : 600,
  };
}

// Match the host's row-key contract, including its composite-key serialization.
export function rowKey(record: Row, field: KeyField): Key {
  if (Array.isArray(field)) return field.map((key) => String(record[key] ?? '')).join('-');
  const value = record[field];
  return typeof value === 'number' || typeof value === 'string' ? value : '';
}

export function flattenRows(rows: Row[], keyField: KeyField, expanded?: ReadonlySet<string>): Row[] {
  const result: Row[] = [];
  function visit(nodes: Row[]) {
    for (const row of nodes) {
      result.push(row);
      if (Array.isArray(row.children) && (!expanded || expanded.has(String(rowKey(row, keyField))))) {
        visit(row.children);
      }
    }
  }
  visit(rows);
  return result;
}

// Copy only the changed path. Never write through an index captured before a page/sort change.
export function updateRow(rows: Row[], field: KeyField, key: Key, patch: Partial<Row>): Row[] {
  let changed = false;
  const result = rows.map((row) => {
    if (rowKey(row, field) === key) {
      changed = true;
      return { ...row, ...patch };
    }
    if (Array.isArray(row.children)) {
      const children = updateRow(row.children, field, key, patch);
      if (children !== row.children) {
        changed = true;
        return { ...row, children };
      }
    }
    return row;
  });
  return changed ? result : rows;
}

export function tableSort(
  sorter: SorterResult<Row> | SorterResult<Row>[],
  dragField?: string,
  defaults: string[] = [],
) {
  const active = (Array.isArray(sorter) ? sorter : [sorter]).filter((item) => item.order);
  const fields = active.flatMap((item) => {
    const column = item.column as ColumnType<Row> & { sortField?: string };
    const field = column?.sortField || (Array.isArray(item.field) ? item.field.join('.') : item.field);
    return field ? [`${item.order === 'descend' ? '-' : ''}${field}`] : [];
  });
  return fields.length ? fields : dragField ? [dragField] : defaults;
}

export function columnsWidth(columns: ColumnsType<Row>, availableWidth: number): number {
  return columns.reduce((sum, column) => {
    if ('children' in column) return sum + columnsWidth(column.children, availableWidth);
    const width = column.width;
    if (typeof width === 'number' && Number.isFinite(width)) return sum + width;
    if (typeof width === 'string' && width.endsWith('%')) {
      return sum + (Number.parseFloat(width) * availableWidth) / 100;
    }
    const parsed = typeof width === 'string' ? Number.parseFloat(width) : NaN;
    return sum + (Number.isFinite(parsed) ? parsed : 160);
  }, 0);
}
