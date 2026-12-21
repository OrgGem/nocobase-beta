/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Key } from 'react';
import type { ColumnsType, ColumnGroupType, ColumnType, SorterResult } from 'antd/es/table/interface';

export type Row = Record<string, unknown> & { children?: Row[] };
export type KeyField = string | string[];
export type OptimizerSettings = { mode: 'auto' | 'native'; maxHeight: number };

export type FlatRowItem = {
  record: Row;
  key: Key;
  level: number;
  index: number;
  renderIndex: number;
  hasChildren: boolean;
  isExpanded: boolean;
};

export type NormalizedLeafColumn = {
  key: string;
  column: ColumnType<Row>;
  width: number;
  effectiveWidth: number;
  fixed?: 'left' | 'right';
  stickyOffset?: number;
  isLastFixLeft?: boolean;
  isFirstFixRight?: boolean;
  isSelection?: boolean;
  isFirstDataColumn?: boolean;
};

export type VirtualColumnLayout = {
  tableColumns: ColumnsType<Row>;
  leftColumns: NormalizedLeafColumn[];
  centerColumns: NormalizedLeafColumn[];
  rightColumns: NormalizedLeafColumn[];
  centerOffsets: number[];
  centerTotalWidth: number;
  leftFixedWidth: number;
  rightFixedWidth: number;
  totalRowWidth: number;
  tableScrollX: number;
  hasVariableHeightCenter: boolean;
};

const VARIABLE_HEIGHT_COLUMN = Symbol.for('plugin-table-render-optimizer.variableHeight');

export function markVariableHeightColumn<T extends ColumnType<Row>>(column: T): T {
  Reflect.set(column, VARIABLE_HEIGHT_COLUMN, true);
  return column;
}

export function isVariableHeightColumn(column: ColumnType<Row>): boolean {
  return Boolean(Reflect.get(column, VARIABLE_HEIGHT_COLUMN));
}

export type VirtualWindowRange = {
  start: number;
  end: number;
  leadingSpacer: number;
  trailingSpacer: number;
};

const DEFAULT_COLUMN_WIDTH = 160;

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

export function flattenVisibleRows(
  rows: readonly Row[],
  getKey: (record: Row, index?: number) => Key,
  expanded?: ReadonlySet<Key>,
  childrenColumnName = 'children',
): { items: FlatRowItem[]; hasTree: boolean } {
  const items: FlatRowItem[] = [];
  let hasTree = false;
  function visit(nodes: readonly Row[], level: number) {
    for (let siblingIndex = 0; siblingIndex < nodes.length; siblingIndex++) {
      const record = nodes[siblingIndex];
      const key = getKey(record, siblingIndex);
      const rawChildren = record[childrenColumnName];
      const children = Array.isArray(rawChildren) && rawChildren.length > 0 ? (rawChildren as Row[]) : undefined;
      if (children) hasTree = true;
      const isExpanded = Boolean(children && expanded && (expanded.has(key) || expanded.has(String(key))));
      items.push({
        record,
        key,
        level,
        index: items.length,
        renderIndex: siblingIndex,
        hasChildren: Boolean(children),
        isExpanded,
      });
      if (children && isExpanded) {
        visit(children, level + 1);
      }
    }
  }
  visit(rows, 0);
  return { items, hasTree };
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

export function resolveColumnWidth(width: ColumnType<Row>['width'], availableWidth: number): number {
  if (typeof width === 'number' && Number.isFinite(width) && width > 0) return width;
  if (typeof width === 'string' && width.endsWith('%')) {
    const pct = Number.parseFloat(width);
    if (Number.isFinite(pct) && pct > 0) return Math.max(1, Math.round((pct * availableWidth) / 100));
  }
  const parsed = typeof width === 'string' ? Number.parseFloat(width) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_COLUMN_WIDTH;
}

export function columnsWidth(columns: ColumnsType<Row>, availableWidth: number): number {
  return columns.reduce((sum, column) => {
    if ('children' in column && Array.isArray(column.children)) {
      return sum + columnsWidth(column.children, availableWidth);
    }
    return sum + resolveColumnWidth(column.width, availableWidth);
  }, 0);
}

export function adjustColumnOrder<T extends { fixed?: boolean | 'left' | 'right' }>(columns: readonly T[]): T[] {
  const left: T[] = [];
  const middle: T[] = [];
  const right: T[] = [];
  for (const column of columns) {
    if (column.fixed === 'left' || column.fixed === true) left.push(column);
    else if (column.fixed === 'right') right.push(column);
    else middle.push(column);
  }
  return [...left, ...middle, ...right];
}

function isColumnGroup(column: ColumnsType<Row>[number]): column is ColumnGroupType<Row> {
  return 'children' in column && Array.isArray(column.children);
}

function normalizeFixed(fixed?: boolean | 'left' | 'right'): 'left' | 'right' | undefined {
  if (fixed === 'left' || fixed === true) return 'left';
  if (fixed === 'right') return 'right';
  return undefined;
}

function isEmptyFillerColumn(column: ColumnsType<Row>[number]): boolean {
  return (
    !isColumnGroup(column) &&
    column.key === 'empty' &&
    column.dataIndex === undefined &&
    column.render === undefined &&
    column.title === undefined
  );
}

function flattenWithNumericWidth(
  columns: ColumnsType<Row>,
  availableWidth: number,
  inheritedFixed?: 'left' | 'right',
): {
  normalizedTree: ColumnsType<Row>;
  leaves: Array<{ key: string; column: ColumnType<Row>; width: number; fixed?: 'left' | 'right' }>;
} {
  const normalizedTree: ColumnsType<Row> = [];
  const leaves: Array<{ key: string; column: ColumnType<Row>; width: number; fixed?: 'left' | 'right' }> = [];

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (col.hidden) continue;
    const fixed = normalizeFixed(col.fixed) ?? inheritedFixed;
    if (isColumnGroup(col)) {
      const sub = flattenWithNumericWidth(col.children, availableWidth, fixed);
      if (sub.leaves.length > 0) {
        normalizedTree.push({ ...col, children: sub.normalizedTree });
        leaves.push(...sub.leaves);
      }
    } else {
      const width = resolveColumnWidth(col.width, availableWidth);
      const nextCol: ColumnType<Row> = col.width === width ? col : { ...col, width };
      normalizedTree.push(nextCol);
      const key =
        col.key !== undefined
          ? String(col.key)
          : Array.isArray(col.dataIndex)
            ? col.dataIndex.join('.')
            : col.dataIndex !== undefined
              ? String(col.dataIndex)
              : `col-${leaves.length}`;
      leaves.push({ key, column: nextCol, width, fixed });
    }
  }

  return { normalizedTree, leaves };
}

type FixedHeaderOffset = { fixed: 'left' | 'right'; offset: number };

function wrapFixedHeaderCell<T extends ColumnType<Row> | ColumnGroupType<Row>>(
  col: T,
  fixedOffset: FixedHeaderOffset,
): T {
  const existingOnHeaderCell = col.onHeaderCell;
  const stickyStyle: React.CSSProperties =
    fixedOffset.fixed === 'left'
      ? { position: 'sticky', left: fixedOffset.offset }
      : { position: 'sticky', right: fixedOffset.offset };
  return {
    ...col,
    onHeaderCell: (column, index) => {
      const base = existingOnHeaderCell ? existingOnHeaderCell(column, index) || {} : {};
      return {
        ...base,
        style: {
          ...base.style,
          ...stickyStyle,
        },
      };
    },
  };
}

function attachFixedHeaderOffsets(
  tree: ColumnsType<Row>,
  leafOffsetMap: ReadonlyMap<ColumnType<Row>, FixedHeaderOffset>,
): { columns: ColumnsType<Row>; firstLeft?: FixedHeaderOffset; lastRight?: FixedHeaderOffset } {
  const result: ColumnsType<Row> = [];
  let firstLeft: FixedHeaderOffset | undefined;
  let lastRight: FixedHeaderOffset | undefined;

  for (let i = 0; i < tree.length; i++) {
    const col = tree[i];
    if (isColumnGroup(col)) {
      const sub = attachFixedHeaderOffsets(col.children, leafOffsetMap);
      const groupFixed = normalizeFixed(col.fixed);
      let nextGroup: ColumnGroupType<Row> = { ...col, children: sub.columns };
      if (groupFixed === 'left' && sub.firstLeft) {
        nextGroup = wrapFixedHeaderCell(nextGroup, sub.firstLeft);
      } else if (groupFixed === 'right' && sub.lastRight) {
        nextGroup = wrapFixedHeaderCell(nextGroup, sub.lastRight);
      }
      if (!firstLeft && sub.firstLeft) firstLeft = sub.firstLeft;
      if (sub.lastRight) lastRight = sub.lastRight;
      result.push(nextGroup);
    } else {
      const offsetInfo = leafOffsetMap.get(col);
      if (offsetInfo) {
        if (offsetInfo.fixed === 'left' && !firstLeft) firstLeft = offsetInfo;
        if (offsetInfo.fixed === 'right') lastRight = offsetInfo;
        result.push(wrapFixedHeaderCell(col, offsetInfo));
      } else {
        result.push(col);
      }
    }
  }

  return { columns: result, firstLeft, lastRight };
}

export function normalizeColumnsForVirtual(
  columns: ColumnsType<Row>,
  availableWidth: number,
  selectionColumnWidth: number,
  selectionFixed: boolean | 'left' | 'right' | undefined,
  scrollbarSize: number,
): VirtualColumnLayout {
  const safeViewportWidth = Math.max(1, availableWidth);
  const nonEmptyColumns = columns.filter((column) => !column.hidden && !isEmptyFillerColumn(column));
  const realWidthSum = columnsWidth(nonEmptyColumns, safeViewportWidth) + selectionColumnWidth;
  const hasEmptyFiller = columns.some((column) => !column.hidden && isEmptyFillerColumn(column));
  const fillerWidth = Math.floor(safeViewportWidth - realWidthSum);

  let sourceColumns: ColumnsType<Row>;
  if (hasEmptyFiller && fillerWidth > 0) {
    sourceColumns = columns
      .filter((column) => !column.hidden)
      .map((column) =>
        isEmptyFillerColumn(column) ? { ...column, width: Math.max(scrollbarSize + 1, fillerWidth) } : column,
      );
  } else {
    sourceColumns = nonEmptyColumns;
  }

  const { normalizedTree, leaves } = flattenWithNumericWidth(sourceColumns, safeViewportWidth);
  const allLeaves: NormalizedLeafColumn[] = [];

  if (selectionColumnWidth > 0) {
    const firstLeafFixed = leaves[0]?.fixed;
    const resolvedSelectionFixed = normalizeFixed(selectionFixed) ?? (firstLeafFixed === 'left' ? 'left' : undefined);
    allLeaves.push({
      key: '__selection__',
      column: { key: '__selection__', width: selectionColumnWidth },
      width: selectionColumnWidth,
      effectiveWidth: selectionColumnWidth,
      fixed: resolvedSelectionFixed,
      isSelection: true,
    });
  }

  let markedFirstData = false;
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    const isEmpty = isEmptyFillerColumn(leaf.column);
    const isFirstDataColumn = !markedFirstData && !isEmpty;
    if (isFirstDataColumn) markedFirstData = true;
    allLeaves.push({
      key: leaf.key,
      column: leaf.column,
      width: leaf.width,
      effectiveWidth: leaf.width,
      fixed: leaf.fixed,
      isFirstDataColumn,
    });
  }

  if (allLeaves.length > 0 && scrollbarSize > 0) {
    const last = allLeaves[allLeaves.length - 1];
    last.effectiveWidth = Math.max(1, last.width - scrollbarSize);
  }

  const leftColumns: NormalizedLeafColumn[] = [];
  const centerColumns: NormalizedLeafColumn[] = [];
  const rightColumns: NormalizedLeafColumn[] = [];

  for (const leaf of allLeaves) {
    if (leaf.fixed === 'left') leftColumns.push(leaf);
    else if (leaf.fixed === 'right') rightColumns.push(leaf);
    else centerColumns.push(leaf);
  }

  const leafHeaderOffsets = new Map<ColumnType<Row>, FixedHeaderOffset>();
  let leftOffset = 0;
  for (let i = 0; i < leftColumns.length; i++) {
    leftColumns[i].stickyOffset = leftOffset;
    leftColumns[i].isLastFixLeft = i === leftColumns.length - 1;
    if (!leftColumns[i].isSelection) {
      leafHeaderOffsets.set(leftColumns[i].column, { fixed: 'left', offset: leftOffset });
    }
    leftOffset += leftColumns[i].effectiveWidth;
  }

  let rightOffset = 0;
  for (let i = rightColumns.length - 1; i >= 0; i--) {
    rightColumns[i].stickyOffset = rightOffset;
    rightColumns[i].isFirstFixRight = i === 0;
    if (!rightColumns[i].isSelection) {
      leafHeaderOffsets.set(rightColumns[i].column, { fixed: 'right', offset: rightOffset + scrollbarSize });
    }
    rightOffset += rightColumns[i].effectiveWidth;
  }

  // Override rc-table's broken zero stickyOffsets when components.body is customized (MeasureRow never mounts).
  const tableColumns =
    leafHeaderOffsets.size > 0 ? attachFixedHeaderOffsets(normalizedTree, leafHeaderOffsets).columns : normalizedTree;

  const centerOffsets = new Array<number>(centerColumns.length + 1);
  centerOffsets[0] = 0;
  for (let i = 0; i < centerColumns.length; i++) {
    centerOffsets[i + 1] = centerOffsets[i] + centerColumns[i].effectiveWidth;
  }
  const centerTotalWidth = centerOffsets[centerColumns.length];
  const totalRowWidth = leftOffset + centerTotalWidth + rightOffset;
  const tableScrollX = allLeaves.reduce((sum, leaf) => sum + leaf.width, 0);
  const hasVariableHeightCenter = centerColumns.some((leaf) => isVariableHeightColumn(leaf.column));

  return {
    tableColumns,
    leftColumns,
    centerColumns,
    rightColumns,
    centerOffsets,
    centerTotalWidth,
    leftFixedWidth: leftOffset,
    rightFixedWidth: rightOffset,
    totalRowWidth,
    tableScrollX: Math.max(safeViewportWidth, tableScrollX),
    hasVariableHeightCenter,
  };
}

export function applyScrollbarSize(layout: VirtualColumnLayout, scrollbarSize: number): VirtualColumnLayout {
  if (!scrollbarSize || scrollbarSize <= 0) return layout;
  const all = [...layout.leftColumns, ...layout.centerColumns, ...layout.rightColumns];
  if (all.length === 0) return layout;

  const lastLeaf = all[all.length - 1];
  const adjustedLastWidth = Math.max(1, lastLeaf.width - scrollbarSize);
  if (adjustedLastWidth === lastLeaf.effectiveWidth) return layout;

  const leftColumns = layout.leftColumns.map((col) =>
    col === lastLeaf ? { ...col, effectiveWidth: adjustedLastWidth } : col,
  );
  const centerColumns = layout.centerColumns.map((col) =>
    col === lastLeaf ? { ...col, effectiveWidth: adjustedLastWidth } : col,
  );
  const rightColumns = layout.rightColumns.map((col) =>
    col === lastLeaf ? { ...col, effectiveWidth: adjustedLastWidth } : { ...col },
  );

  let leftFixedWidth = 0;
  for (let i = 0; i < leftColumns.length; i++) {
    leftColumns[i] = { ...leftColumns[i], stickyOffset: leftFixedWidth };
    leftFixedWidth += leftColumns[i].effectiveWidth;
  }

  let rightFixedWidth = 0;
  for (let i = rightColumns.length - 1; i >= 0; i--) {
    rightColumns[i] = { ...rightColumns[i], stickyOffset: rightFixedWidth };
    rightFixedWidth += rightColumns[i].effectiveWidth;
  }

  const centerOffsets = new Array<number>(centerColumns.length + 1);
  centerOffsets[0] = 0;
  for (let i = 0; i < centerColumns.length; i++) {
    centerOffsets[i + 1] = centerOffsets[i] + centerColumns[i].effectiveWidth;
  }
  const centerTotalWidth = centerOffsets[centerColumns.length];

  return {
    ...layout,
    leftColumns,
    centerColumns,
    rightColumns,
    centerOffsets,
    centerTotalWidth,
    leftFixedWidth,
    rightFixedWidth,
    totalRowWidth: leftFixedWidth + centerTotalWidth + rightFixedWidth,
  };
}

export function buildRowOffsets(
  items: readonly FlatRowItem[],
  measuredHeights: ReadonlyMap<Key, number>,
  estimatedHeight: number,
): number[] {
  const offsets = new Array<number>(items.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < items.length; i++) {
    const h = measuredHeights.get(items[i].key);
    offsets[i + 1] = offsets[i] + (h !== undefined && h > 0 ? h : estimatedHeight);
  }
  return offsets;
}

function findIndexAtOffset(offsets: readonly number[], count: number, targetOffset: number): number {
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1] <= targetOffset) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

export function findVerticalRange(
  offsets: readonly number[],
  totalCount: number,
  scrollTop: number,
  viewportHeight: number,
  overscan: number,
): VirtualWindowRange {
  if (totalCount <= 0) {
    return { start: 0, end: -1, leadingSpacer: 0, trailingSpacer: 0 };
  }
  const clampedScrollTop = Math.max(0, scrollTop);
  const visibleBottom = clampedScrollTop + Math.max(1, viewportHeight);
  const rawStart = findIndexAtOffset(offsets, totalCount, clampedScrollTop);
  const rawEnd = findIndexAtOffset(offsets, totalCount, visibleBottom);
  const start = Math.max(0, rawStart - overscan);
  const end = Math.min(totalCount - 1, rawEnd + overscan);
  const totalHeight = offsets[totalCount];
  return {
    start,
    end,
    leadingSpacer: offsets[start],
    trailingSpacer: Math.max(0, totalHeight - offsets[end + 1]),
  };
}

export function findHorizontalRange(
  centerOffsets: readonly number[],
  centerCount: number,
  scrollLeft: number,
  centerViewportWidth: number,
  overscan: number,
): VirtualWindowRange {
  if (centerCount <= 0) {
    return { start: 0, end: -1, leadingSpacer: 0, trailingSpacer: 0 };
  }
  const clampedScrollLeft = Math.max(0, scrollLeft);
  const visibleRight = clampedScrollLeft + Math.max(1, centerViewportWidth);
  const rawStart = findIndexAtOffset(centerOffsets, centerCount, clampedScrollLeft);
  const rawEnd = findIndexAtOffset(centerOffsets, centerCount, visibleRight);
  const start = Math.max(0, rawStart - overscan);
  const end = Math.min(centerCount - 1, rawEnd + overscan);
  const totalWidth = centerOffsets[centerCount];
  return {
    start,
    end,
    leadingSpacer: centerOffsets[start],
    trailingSpacer: Math.max(0, totalWidth - centerOffsets[end + 1]),
  };
}
