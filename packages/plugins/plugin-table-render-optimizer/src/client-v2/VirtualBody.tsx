/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Checkbox, Radio } from 'antd';
import type { TableProps } from 'antd';
import type { ColumnType, TableRowSelection } from 'antd/es/table/interface';
import { useSortable } from '@dnd-kit/sortable';
import type { TableColumnModel } from '@nocobase/client-v2';
import {
  applyScrollbarSize,
  buildRowOffsets,
  findHorizontalRange,
  findVerticalRange,
  FlatRowItem,
  flattenVisibleRows,
  NormalizedLeafColumn,
  Row,
  VirtualColumnLayout,
} from './data';

export type EditCell = (record: Row, column: TableColumnModel, target: HTMLElement) => Promise<void>;
export type Labels = { edit: string; drag: string; expand?: string; collapse?: string };

export type DragRowContextValue = Pick<
  ReturnType<typeof useSortable>,
  'attributes' | 'listeners' | 'setActivatorNodeRef'
>;

export const DragRowContext = React.createContext<DragRowContextValue>({
  attributes: undefined,
  listeners: undefined,
  setActivatorNodeRef: () => undefined,
});

export const ROW_OVERSCAN = 8;
export const COL_OVERSCAN = 2;
const HORIZONTAL_VIRTUAL_WRAP_COLUMN_LIMIT = 40;
const EMPTY_KEY_SET: ReadonlySet<React.Key> = new Set();

type ExtendedCellAttributes = Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
  editable?: boolean;
  record?: Row;
  recordIndex?: number | string;
  dataIndex?: string;
  width?: number;
  model?: TableColumnModel;
  title?: React.ReactNode;
  rowSpan?: number;
  colSpan?: number;
  overflowMode?: string;
};

type ScrollRange = {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
};

function getEstimatedRowHeight(size?: TableProps<Row>['size']): number {
  if (size === 'small') return 39;
  if (size === 'large') return 55;
  return 47;
}

function readDataIndexValue(record: Row, dataIndex: ColumnType<Row>['dataIndex']): unknown {
  if (dataIndex === undefined || dataIndex === null || dataIndex === '') return undefined;
  if (Array.isArray(dataIndex)) {
    let current: unknown = record;
    for (let i = 0; i < dataIndex.length; i++) {
      if (current === null || current === undefined || typeof current !== 'object') return undefined;
      current = (current as Record<string, unknown>)[String(dataIndex[i])];
    }
    return current;
  }
  return record[String(dataIndex)];
}

function isRenderedCell(value: unknown): value is { children?: React.ReactNode; props?: ExtendedCellAttributes } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !React.isValidElement(value) &&
    'children' in value
  );
}

function unwrapRenderedNode(value: unknown): { node: React.ReactNode; cellProps?: ExtendedCellAttributes } {
  if (isRenderedCell(value)) {
    return { node: value.children, cellProps: value.props };
  }
  return { node: value as React.ReactNode };
}

function getColumnAlignClass(align?: ColumnType<Row>['align']): string | undefined {
  if (align === 'center') return 'nb-table-optimizer-align-center';
  if (align === 'right') return 'nb-table-optimizer-align-right';
  return undefined;
}

function readEntryHeight(entry: ResizeObserverEntry): number {
  const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize;
  if (box && typeof box.blockSize === 'number' && box.blockSize > 0) {
    return Math.round(box.blockSize);
  }
  if (entry.contentRect && entry.contentRect.height > 0) {
    return Math.round(entry.contentRect.height);
  }
  return Math.round((entry.target as HTMLElement).offsetHeight);
}

function findModeHeight(heights: readonly number[], fallback: number): number {
  const counts = new Map<number, number>();
  let bestHeight = fallback;
  let bestCount = 0;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    const next = (counts.get(h) || 0) + 1;
    counts.set(h, next);
    if (next > bestCount) {
      bestCount = next;
      bestHeight = h;
    }
  }
  return bestHeight;
}

type VirtualBodyCellProps = {
  leaf: NormalizedLeafColumn;
  sectionLeaves: readonly NormalizedLeafColumn[];
  leafIndex: number;
  item: FlatRowItem;
  hasTree: boolean;
  indentSize: number;
  selected: boolean;
  hasRowSelection: boolean;
  selectionType?: TableRowSelection<Row>['type'];
  getCheckboxProps?: TableRowSelection<Row>['getCheckboxProps'];
  renderSelectionCell?: TableRowSelection<Row>['renderCell'];
  onToggleRow: (record: Row, key: React.Key, checked: boolean) => void;
  onToggleExpand: (record: Row, key: React.Key, expanded: boolean) => void;
  onEdit?: EditCell;
  labels: Labels;
};

function VirtualBodyCell({
  leaf,
  sectionLeaves,
  leafIndex,
  item,
  hasTree,
  indentSize,
  selected,
  hasRowSelection,
  selectionType,
  getCheckboxProps,
  renderSelectionCell,
  onToggleRow,
  onToggleExpand,
  onEdit,
  labels,
}: VirtualBodyCellProps) {
  const { record, key, level, renderIndex, hasChildren, isExpanded } = item;
  const col = leaf.column;

  const fixedStyle: React.CSSProperties = {
    flex: `0 0 ${leaf.effectiveWidth}px`,
    width: leaf.effectiveWidth,
  };
  if (leaf.fixed === 'left') {
    fixedStyle.position = 'sticky';
    fixedStyle.left = leaf.stickyOffset ?? 0;
  } else if (leaf.fixed === 'right') {
    fixedStyle.position = 'sticky';
    fixedStyle.right = leaf.stickyOffset ?? 0;
  }

  const fixedClass = [
    'ant-table-cell',
    leaf.isSelection ? 'ant-table-selection-column' : '',
    col.ellipsis ? 'ant-table-cell-ellipsis' : '',
    leaf.fixed === 'left' ? 'ant-table-cell-fix-left' : '',
    leaf.isLastFixLeft ? 'ant-table-cell-fix-left-last' : '',
    leaf.fixed === 'right' ? 'ant-table-cell-fix-right' : '',
    leaf.isFirstFixRight ? 'ant-table-cell-fix-right-first' : '',
    getColumnAlignClass(col.align),
    typeof col.className === 'string' ? col.className : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (leaf.isSelection && hasRowSelection) {
    const checkboxProps = getCheckboxProps?.(record) || {};
    const isRadio = selectionType === 'radio';
    const originNode = isRadio ? (
      <Radio
        {...checkboxProps}
        checked={selected}
        onClick={(event) => event.stopPropagation()}
        onChange={() => onToggleRow(record, key, true)}
      />
    ) : (
      <Checkbox
        {...checkboxProps}
        checked={selected}
        skipGroup
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => onToggleRow(record, key, event.target.checked)}
      />
    );
    const rawContent = renderSelectionCell ? renderSelectionCell(selected, record, item.index, originNode) : originNode;
    const { node: content } = unwrapRenderedNode(rawContent);

    return (
      <div role="cell" className={fixedClass} style={fixedStyle}>
        <div className="nb-table-optimizer-cell-content">{content}</div>
      </div>
    );
  }

  const rawCellProps = col.onCell ? (col.onCell(record, renderIndex) as ExtendedCellAttributes | undefined) : undefined;
  const {
    editable,
    record: cellRecord,
    recordIndex: _cellRecordIndex,
    dataIndex: _cellDataIndex,
    width: _cellWidth,
    model: cellModel,
    title: cellTitle,
    rowSpan,
    colSpan,
    overflowMode: _overflowMode,
    className: extraClassName,
    style: extraStyle,
    ...domCellProps
  } = rawCellProps || {};

  if (colSpan === 0) {
    return null;
  }
  if (rowSpan === 0) {
    return <div role="cell" className={fixedClass} style={{ ...fixedStyle, visibility: 'hidden' }} />;
  }

  const rawValue = readDataIndexValue(record, col.dataIndex);
  const rawRendered = col.render ? col.render(rawValue, record, renderIndex) : rawValue;
  const { node: rendered, cellProps: legacyCellProps } = unwrapRenderedNode(rawRendered);
  const mergedColSpan = legacyCellProps?.colSpan ?? colSpan;
  const mergedRowSpan = legacyCellProps?.rowSpan ?? rowSpan;
  if (mergedColSpan === 0) {
    return null;
  }
  if (mergedRowSpan === 0) {
    return <div role="cell" className={fixedClass} style={{ ...fixedStyle, visibility: 'hidden' }} />;
  }

  if (mergedColSpan && mergedColSpan > 1) {
    let spannedWidth = leaf.effectiveWidth;
    const maxSpan = Math.min(mergedColSpan, sectionLeaves.length - leafIndex);
    for (let k = 1; k < maxSpan; k++) {
      spannedWidth += sectionLeaves[leafIndex + k].effectiveWidth;
    }
    fixedStyle.flex = `0 0 ${spannedWidth}px`;
    fixedStyle.width = spannedWidth;
  }

  const editHandler =
    editable && (cellRecord || record) && cellModel && onEdit
      ? async (event: React.MouseEvent<HTMLButtonElement>) => {
          event.stopPropagation();
          await onEdit(cellRecord || record, cellModel, event.currentTarget);
        }
      : undefined;

  const mergedClassName = extraClassName ? `${fixedClass} ${extraClassName}` : fixedClass;
  const mergedStyle = extraStyle ? { ...extraStyle, ...fixedStyle } : fixedStyle;

  let expandPrefix: React.ReactNode = null;
  if (hasTree && leaf.isFirstDataColumn) {
    const indentNode =
      level > 0 ? (
        <span
          className={`ant-table-row-indent indent-level-${level}`}
          style={{ paddingLeft: level * indentSize }}
          aria-hidden="true"
        />
      ) : null;
    const expandIcon = hasChildren ? (
      <button
        type="button"
        aria-label={isExpanded ? labels.collapse || 'Collapse row' : labels.expand || 'Expand row'}
        aria-expanded={isExpanded}
        className={`ant-table-row-expand-icon ${
          isExpanded ? 'ant-table-row-expand-icon-expanded' : 'ant-table-row-expand-icon-collapsed'
        }`}
        onClick={(event) => {
          event.stopPropagation();
          onToggleExpand(record, key, !isExpanded);
        }}
      />
    ) : (
      <span className="ant-table-row-expand-icon ant-table-row-expand-icon-spaced" aria-hidden="true" />
    );
    expandPrefix = (
      <>
        {indentNode}
        {expandIcon}
      </>
    );
  }

  return (
    <div
      {...domCellProps}
      role="cell"
      className={mergedClassName}
      style={mergedStyle}
      aria-colspan={mergedColSpan}
      aria-rowspan={mergedRowSpan}
      title={typeof cellTitle === 'string' && !col.render ? cellTitle : undefined}
    >
      <div className="nb-table-optimizer-cell-content">
        {expandPrefix}
        {rendered}
      </div>
      {editHandler && (
        <button type="button" className="nb-table-optimizer-edit" aria-label={labels.edit} onClick={editHandler} />
      )}
    </div>
  );
}

type VirtualRowProps = {
  item: FlatRowItem;
  layout: VirtualColumnLayout;
  colStart: number;
  colEnd: number;
  leftSpacer: number;
  rightSpacer: number;
  hasTree: boolean;
  indentSize: number;
  selected: boolean;
  rowMinHeight?: number;
  rowClassName?: string;
  onRow?: TableProps<Row>['onRow'];
  hasRowSelection: boolean;
  selectionType?: TableRowSelection<Row>['type'];
  getCheckboxProps?: TableRowSelection<Row>['getCheckboxProps'];
  renderSelectionCell?: TableRowSelection<Row>['renderCell'];
  onToggleRow: (record: Row, key: React.Key, checked: boolean) => void;
  onToggleExpand: (record: Row, key: React.Key, expanded: boolean) => void;
  onEdit?: EditCell;
  labels: Labels;
  registerRowRef: (key: React.Key, element: HTMLDivElement | null) => void;
};

type BaseVirtualRowProps = VirtualRowProps & {
  setSortableNodeRef?: (node: HTMLDivElement | null) => void;
  draggingOpacity?: number;
};

function BaseVirtualRow({
  item,
  layout,
  colStart,
  colEnd,
  leftSpacer,
  rightSpacer,
  hasTree,
  indentSize,
  selected,
  rowMinHeight,
  rowClassName,
  onRow,
  hasRowSelection,
  selectionType,
  getCheckboxProps,
  renderSelectionCell,
  onToggleRow,
  onToggleExpand,
  onEdit,
  labels,
  registerRowRef,
  setSortableNodeRef,
  draggingOpacity,
}: BaseVirtualRowProps) {
  const rowDomProps = onRow ? onRow(item.record, item.index) : undefined;
  const { className: extraRowClass, style: extraRowStyle, ...restRowProps } = rowDomProps || {};
  const mergedClassName = [
    'ant-table-row',
    `ant-table-row-level-${item.level}`,
    selected ? 'ant-table-row-selected' : '',
    rowClassName || '',
    extraRowClass || '',
  ]
    .filter(Boolean)
    .join(' ');

  const attachRef = useCallback(
    (node: HTMLDivElement | null) => {
      setSortableNodeRef?.(node);
      registerRowRef(item.key, node);
    },
    [item.key, registerRowRef, setSortableNodeRef],
  );

  const visibleCenterCols = colEnd >= colStart ? layout.centerColumns.slice(colStart, colEnd + 1) : [];

  const renderCells = (sectionLeaves: readonly NormalizedLeafColumn[]) =>
    sectionLeaves.map((leaf, leafIndex) => (
      <VirtualBodyCell
        key={leaf.key}
        leaf={leaf}
        sectionLeaves={sectionLeaves}
        leafIndex={leafIndex}
        item={item}
        hasTree={hasTree}
        indentSize={indentSize}
        selected={selected}
        hasRowSelection={hasRowSelection}
        selectionType={selectionType}
        getCheckboxProps={getCheckboxProps}
        renderSelectionCell={renderSelectionCell}
        onToggleRow={onToggleRow}
        onToggleExpand={onToggleExpand}
        onEdit={onEdit}
        labels={labels}
      />
    ));

  return (
    <div
      {...(restRowProps as React.HTMLAttributes<HTMLDivElement>)}
      ref={attachRef}
      role="row"
      data-row-key={String(item.key)}
      className={mergedClassName}
      style={{
        ...extraRowStyle,
        width: layout.totalRowWidth,
        ...(rowMinHeight !== undefined ? { minHeight: rowMinHeight } : undefined),
        ...(draggingOpacity !== undefined ? { opacity: draggingOpacity } : undefined),
      }}
    >
      {renderCells(layout.leftColumns)}
      {leftSpacer > 0 && (
        <div
          aria-hidden="true"
          className="nb-table-optimizer-col-spacer"
          style={{ flex: `0 0 ${leftSpacer}px`, width: leftSpacer }}
        />
      )}
      {renderCells(visibleCenterCols)}
      {rightSpacer > 0 && (
        <div
          aria-hidden="true"
          className="nb-table-optimizer-col-spacer"
          style={{ flex: `0 0 ${rightSpacer}px`, width: rightSpacer }}
        />
      )}
      {renderCells(layout.rightColumns)}
    </div>
  );
}

function areVirtualRowPropsEqual(prev: VirtualRowProps, next: VirtualRowProps): boolean {
  return (
    prev.item.record === next.item.record &&
    prev.item.key === next.item.key &&
    prev.item.level === next.item.level &&
    prev.item.index === next.item.index &&
    prev.item.renderIndex === next.item.renderIndex &&
    prev.item.hasChildren === next.item.hasChildren &&
    prev.item.isExpanded === next.item.isExpanded &&
    prev.layout === next.layout &&
    prev.colStart === next.colStart &&
    prev.colEnd === next.colEnd &&
    prev.leftSpacer === next.leftSpacer &&
    prev.rightSpacer === next.rightSpacer &&
    prev.hasTree === next.hasTree &&
    prev.indentSize === next.indentSize &&
    prev.selected === next.selected &&
    prev.rowMinHeight === next.rowMinHeight &&
    prev.rowClassName === next.rowClassName &&
    prev.onRow === next.onRow &&
    prev.hasRowSelection === next.hasRowSelection &&
    prev.selectionType === next.selectionType &&
    prev.getCheckboxProps === next.getCheckboxProps &&
    prev.renderSelectionCell === next.renderSelectionCell &&
    prev.onToggleRow === next.onToggleRow &&
    prev.onToggleExpand === next.onToggleExpand &&
    prev.onEdit === next.onEdit &&
    prev.labels === next.labels &&
    prev.registerRowRef === next.registerRowRef
  );
}

const PlainVirtualRow = React.memo(function PlainVirtualRow(props: VirtualRowProps) {
  return <BaseVirtualRow {...props} />;
}, areVirtualRowPropsEqual);

const SortableVirtualRow = React.memo(function SortableVirtualRow(props: VirtualRowProps) {
  const sortable = useSortable({ id: String(props.item.key) });
  const dragValue = useMemo<DragRowContextValue>(
    () => ({
      attributes: sortable.attributes,
      listeners: sortable.listeners,
      setActivatorNodeRef: sortable.setActivatorNodeRef,
    }),
    [sortable.attributes, sortable.listeners, sortable.setActivatorNodeRef],
  );

  return (
    <DragRowContext.Provider value={dragValue}>
      <BaseVirtualRow
        {...props}
        setSortableNodeRef={sortable.setNodeRef}
        draggingOpacity={sortable.isDragging ? 0.4 : undefined}
      />
    </DragRowContext.Provider>
  );
}, areVirtualRowPropsEqual);

export type VirtualBodyProps = {
  rawData: readonly Row[];
  scrollbarSize: number;
  onScrollbarSizeChange?: (size: number) => void;
  bodyRef: React.Ref<HTMLDivElement>;
  onHeaderScrollSync: (info: { currentTarget?: HTMLElement; scrollLeft?: number }) => void;
  layout: VirtualColumnLayout;
  viewportWidth: number;
  viewportHeight: number;
  size?: TableProps<Row>['size'];
  getRowKey: (record: Row, index?: number) => React.Key;
  rowSelection?: TableRowSelection<Row>;
  expandable?: TableProps<Row>['expandable'];
  rowClassName?: TableProps<Row>['rowClassName'];
  onRow?: TableProps<Row>['onRow'];
  sortable: boolean;
  onEdit?: EditCell;
  labels: Labels;
};

export function VirtualBody({
  rawData,
  scrollbarSize,
  onScrollbarSizeChange,
  bodyRef,
  onHeaderScrollSync,
  layout: baseLayout,
  viewportWidth,
  viewportHeight,
  size,
  getRowKey,
  rowSelection,
  expandable,
  rowClassName,
  onRow,
  sortable,
  onEdit,
  labels,
}: VirtualBodyProps) {
  const layout = useMemo(() => applyScrollbarSize(baseLayout, scrollbarSize), [baseLayout, scrollbarSize]);
  const holderRef = useRef<HTMLDivElement | null>(null);
  const measuredHeightsRef = useRef<Map<React.Key, number>>(new Map());
  const recordByKeyCacheRef = useRef<Map<React.Key, Row>>(new Map());
  const mountedRowNodesRef = useRef<Map<React.Key, HTMLDivElement>>(new Map());
  const elementToKeyRef = useRef<WeakMap<Element, React.Key>>(new WeakMap());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const [measuredHeights, setMeasuredHeights] = useState<ReadonlyMap<React.Key, number>>(() => new Map());

  useEffect(() => {
    onScrollbarSizeChange?.(scrollbarSize);
  }, [scrollbarSize, onScrollbarSizeChange]);

  const defaultRowHeight = getEstimatedRowHeight(size);
  const prevDefaultHeightRef = useRef<number>(defaultRowHeight);
  const prevRowWidthRef = useRef<number>(layout.totalRowWidth);
  const [baselineHeight, setBaselineHeight] = useState<number>(defaultRowHeight);
  const baselineHeightRef = useRef<number>(defaultRowHeight);
  const baselineAdoptedRef = useRef<boolean>(false);
  const indentSize = expandable?.indentSize ?? 15;
  const childrenColumnName = expandable?.childrenColumnName || 'children';

  useEffect(() => {
    if (prevDefaultHeightRef.current === defaultRowHeight) return;
    prevDefaultHeightRef.current = defaultRowHeight;
    baselineAdoptedRef.current = false;
    baselineHeightRef.current = defaultRowHeight;
    measuredHeightsRef.current.clear();
    setBaselineHeight(defaultRowHeight);
    setMeasuredHeights(new Map());
  }, [defaultRowHeight]);

  // Column or viewport width changes can change text wrapping; re-measure row heights cleanly.
  useEffect(() => {
    if (prevRowWidthRef.current === layout.totalRowWidth) return;
    prevRowWidthRef.current = layout.totalRowWidth;
    if (measuredHeightsRef.current.size > 0) {
      measuredHeightsRef.current.clear();
      setMeasuredHeights(new Map());
    }
  }, [layout.totalRowWidth]);

  const expandedKeySet = useMemo<ReadonlySet<React.Key>>(() => {
    const keys = expandable?.expandedRowKeys;
    return keys && keys.length > 0 ? new Set(keys) : EMPTY_KEY_SET;
  }, [expandable?.expandedRowKeys]);

  const { items: flatRows, hasTree } = useMemo(
    () => flattenVisibleRows(rawData, getRowKey, expandedKeySet, childrenColumnName),
    [rawData, getRowKey, expandedKeySet, childrenColumnName],
  );

  // Drop cached heights when rows leave the dataset or their record reference changes (e.g. after quick-edit).
  useEffect(() => {
    const activeRecords = new Map<React.Key, Row>();
    let pruned = false;
    for (let i = 0; i < flatRows.length; i++) {
      const { key, record } = flatRows[i];
      activeRecords.set(key, record);
      const prevRecord = recordByKeyCacheRef.current.get(key);
      if (prevRecord && prevRecord !== record && measuredHeightsRef.current.delete(key)) {
        pruned = true;
      }
    }
    recordByKeyCacheRef.current = activeRecords;
    for (const cachedKey of measuredHeightsRef.current.keys()) {
      if (!activeRecords.has(cachedKey)) {
        measuredHeightsRef.current.delete(cachedKey);
        pruned = true;
      }
    }
    if (pruned) {
      setMeasuredHeights(new Map(measuredHeightsRef.current));
    }
  }, [flatRows]);

  const rowOffsets = useMemo(
    () => buildRowOffsets(flatRows, measuredHeights, baselineHeight),
    [flatRows, measuredHeights, baselineHeight],
  );
  const rowOffsetsRef = useRef(rowOffsets);
  rowOffsetsRef.current = rowOffsets;
  const flatRowsRef = useRef(flatRows);
  flatRowsRef.current = flatRows;

  const centerViewportWidth = Math.max(1, viewportWidth - layout.leftFixedWidth - layout.rightFixedWidth);
  // Keep all center columns mounted when multi-line/wrap columns are present (up to 40 columns) so rows never jump height on horizontal scroll.
  const virtualizeColumnsHorizontally =
    !layout.hasVariableHeightCenter || layout.centerColumns.length > HORIZONTAL_VIRTUAL_WRAP_COLUMN_LIMIT;
  const virtualizeColumnsRef = useRef(virtualizeColumnsHorizontally);
  virtualizeColumnsRef.current = virtualizeColumnsHorizontally;

  const computeRange = useCallback(
    (scrollTop: number, scrollLeft: number): ScrollRange => {
      const vRange = findVerticalRange(
        rowOffsetsRef.current,
        flatRowsRef.current.length,
        scrollTop,
        viewportHeight,
        ROW_OVERSCAN,
      );
      if (!virtualizeColumnsHorizontally) {
        return {
          rowStart: vRange.start,
          rowEnd: vRange.end,
          colStart: 0,
          colEnd: layout.centerColumns.length - 1,
        };
      }
      const hRange = findHorizontalRange(
        layout.centerOffsets,
        layout.centerColumns.length,
        scrollLeft,
        centerViewportWidth,
        COL_OVERSCAN,
      );
      return {
        rowStart: vRange.start,
        rowEnd: vRange.end,
        colStart: hRange.start,
        colEnd: hRange.end,
      };
    },
    [
      viewportHeight,
      virtualizeColumnsHorizontally,
      layout.centerOffsets,
      layout.centerColumns.length,
      centerViewportWidth,
    ],
  );

  const [range, setRange] = useState<ScrollRange>(() => computeRange(0, 0));

  useLayoutEffect(() => {
    const holder = holderRef.current;
    const next = computeRange(holder?.scrollTop || 0, holder?.scrollLeft || 0);
    setRange((prev) =>
      prev.rowStart === next.rowStart &&
      prev.rowEnd === next.rowEnd &&
      prev.colStart === next.colStart &&
      prev.colEnd === next.colEnd
        ? prev
        : next,
    );
  }, [computeRange, rowOffsets, flatRows.length]);

  const attachHolderRef = useCallback(
    (node: HTMLDivElement | null) => {
      holderRef.current = node;
      if (typeof bodyRef === 'function') bodyRef(node);
      else if (bodyRef && typeof bodyRef === 'object') {
        (bodyRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    [bodyRef],
  );

  // Batch row height measurements via ResizeObserver borderBoxSize without forced layout reads or redundant re-renders.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const holder = holderRef.current;
      const scrollTop = holder?.scrollTop || 0;
      const offsets = rowOffsetsRef.current;
      const rows = flatRowsRef.current;

      const measuredBatch: Array<{ key: React.Key; height: number }> = [];
      for (let i = 0; i < entries.length; i++) {
        const key = elementToKeyRef.current.get(entries[i].target);
        if (key === undefined) continue;
        const measured = readEntryHeight(entries[i]);
        if (measured > 0) measuredBatch.push({ key, height: measured });
      }
      if (measuredBatch.length === 0) return;

      // Adopt the actual rendered row height once at scrollTop === 0 so uniform rows never trigger scroll re-renders.
      if (!baselineAdoptedRef.current && scrollTop === 0) {
        baselineAdoptedRef.current = true;
        const modeHeight = findModeHeight(
          measuredBatch.map((item) => item.height),
          baselineHeightRef.current,
        );
        const baselineChanged = Math.abs(modeHeight - baselineHeightRef.current) >= 1;
        if (baselineChanged) {
          baselineHeightRef.current = modeHeight;
        }
        let mapChanged = false;
        if (baselineChanged) {
          for (const [k, h] of measuredHeightsRef.current.entries()) {
            if (Math.abs(h - modeHeight) < 1) {
              measuredHeightsRef.current.delete(k);
              mapChanged = true;
            }
          }
        }
        for (let i = 0; i < measuredBatch.length; i++) {
          const { key, height } = measuredBatch[i];
          if (Math.abs(height - baselineHeightRef.current) >= 1) {
            if (measuredHeightsRef.current.get(key) !== height) {
              measuredHeightsRef.current.set(key, height);
              mapChanged = true;
            }
          } else if (measuredHeightsRef.current.delete(key)) {
            mapChanged = true;
          }
        }
        if (baselineChanged) setBaselineHeight(modeHeight);
        if (mapChanged) setMeasuredHeights(new Map(measuredHeightsRef.current));
        return;
      }

      const currentBaseline = baselineHeightRef.current;
      const keepPeakHeight = virtualizeColumnsRef.current;
      const updates: Array<{ key: React.Key; height: number }> = [];
      for (let i = 0; i < measuredBatch.length; i++) {
        const { key, height } = measuredBatch[i];
        const prev = measuredHeightsRef.current.get(key);
        if (prev === undefined) {
          if (Math.abs(height - currentBaseline) >= 1) {
            updates.push({ key, height });
          }
        } else if (keepPeakHeight ? height - prev >= 1 : Math.abs(height - prev) >= 1) {
          updates.push({ key, height });
        }
      }
      if (updates.length === 0) return;

      const keyToIndex = new Map<React.Key, number>();
      for (let i = 0; i < rows.length; i++) keyToIndex.set(rows[i].key, i);

      let deltaAboveViewport = 0;
      for (let i = 0; i < updates.length; i++) {
        const { key, height } = updates[i];
        const prevHeight = measuredHeightsRef.current.get(key) ?? currentBaseline;
        if (Math.abs(height - currentBaseline) < 1) {
          measuredHeightsRef.current.delete(key);
        } else {
          measuredHeightsRef.current.set(key, height);
        }
        const idx = keyToIndex.get(key);
        if (idx !== undefined && scrollTop > 0 && offsets[idx] + prevHeight <= scrollTop) {
          deltaAboveViewport += height - prevHeight;
        }
      }

      if (deltaAboveViewport !== 0 && holder) {
        holder.scrollTop += deltaAboveViewport;
      }
      setMeasuredHeights(new Map(measuredHeightsRef.current));
    });

    resizeObserverRef.current = observer;
    for (const node of mountedRowNodesRef.current.values()) {
      observer.observe(node);
    }
    return () => {
      observer.disconnect();
      resizeObserverRef.current = null;
    };
  }, [defaultRowHeight]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const registerRowRef = useCallback((key: React.Key, element: HTMLDivElement | null) => {
    const prev = mountedRowNodesRef.current.get(key);
    if (prev && prev !== element) {
      resizeObserverRef.current?.unobserve(prev);
      mountedRowNodesRef.current.delete(key);
    }
    if (element) {
      mountedRowNodesRef.current.set(key, element);
      elementToKeyRef.current.set(element, key);
      resizeObserverRef.current?.observe(element);
    }
  }, []);

  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const target = event.currentTarget;
      // Sync header horizontal scroll immediately so sticky headers stay locked to body columns.
      onHeaderScrollSync({ currentTarget: target, scrollLeft: target.scrollLeft });
      if (scrollRafRef.current !== null) return;
      const update = () => {
        scrollRafRef.current = null;
        const holder = holderRef.current;
        if (!holder) return;
        const next = computeRange(holder.scrollTop, holder.scrollLeft);
        setRange((prev) =>
          prev.rowStart === next.rowStart &&
          prev.rowEnd === next.rowEnd &&
          prev.colStart === next.colStart &&
          prev.colEnd === next.colEnd
            ? prev
            : next,
        );
      };
      if (typeof requestAnimationFrame === 'function') {
        scrollRafRef.current = requestAnimationFrame(update);
      } else {
        update();
      }
    },
    [onHeaderScrollSync, computeRange],
  );

  const selectedKeySet = useMemo<ReadonlySet<React.Key>>(
    () => new Set(rowSelection?.selectedRowKeys || []),
    [rowSelection?.selectedRowKeys],
  );

  const recordByKey = useMemo(() => {
    const map = new Map<React.Key, Row>();
    for (let i = 0; i < flatRows.length; i++) map.set(flatRows[i].key, flatRows[i].record);
    return map;
  }, [flatRows]);

  const rowSelectionRef = useRef(rowSelection);
  rowSelectionRef.current = rowSelection;
  const recordByKeyRef = useRef(recordByKey);
  recordByKeyRef.current = recordByKey;
  const expandableRef = useRef(expandable);
  expandableRef.current = expandable;

  const onToggleRow = useCallback((record: Row, key: React.Key, checked: boolean) => {
    const currentSelection = rowSelectionRef.current;
    if (!currentSelection?.onChange) return;
    const currentKeys = currentSelection.selectedRowKeys || [];
    let nextKeys: React.Key[];
    if (currentSelection.type === 'radio') {
      nextKeys = [key];
    } else if (checked) {
      nextKeys = currentKeys.includes(key) ? [...currentKeys] : [...currentKeys, key];
    } else {
      nextKeys = currentKeys.filter((item) => item !== key);
    }
    const lookup = recordByKeyRef.current;
    const nextRows: Row[] = [];
    for (let i = 0; i < nextKeys.length; i++) {
      const found = lookup.get(nextKeys[i]);
      if (found) nextRows.push(found);
      else if (nextKeys[i] === key) nextRows.push(record);
    }
    currentSelection.onChange(nextKeys, nextRows, { type: 'single' });
  }, []);

  const onToggleExpand = useCallback((record: Row, key: React.Key, nextExpanded: boolean) => {
    const currentExpandable = expandableRef.current;
    const currentKeys = currentExpandable?.expandedRowKeys ? [...currentExpandable.expandedRowKeys] : [];
    const nextKeys = nextExpanded
      ? currentKeys.includes(key)
        ? currentKeys
        : [...currentKeys, key]
      : currentKeys.filter((item) => item !== key && String(item) !== String(key));
    currentExpandable?.onExpand?.(nextExpanded, record);
    currentExpandable?.onExpandedRowsChange?.(nextKeys);
  }, []);

  const clampedRowStart = Math.min(range.rowStart, Math.max(0, flatRows.length - 1));
  const clampedRowEnd = Math.min(range.rowEnd, flatRows.length - 1);
  const clampedColStart = Math.min(range.colStart, Math.max(0, layout.centerColumns.length - 1));
  const clampedColEnd = Math.min(range.colEnd, layout.centerColumns.length - 1);

  const topSpacerHeight = flatRows.length > 0 ? rowOffsets[clampedRowStart] : 0;
  const bottomSpacerHeight =
    flatRows.length > 0 && clampedRowEnd >= clampedRowStart
      ? Math.max(0, rowOffsets[flatRows.length] - rowOffsets[clampedRowEnd + 1])
      : 0;
  const leftSpacerWidth = layout.centerColumns.length > 0 ? layout.centerOffsets[clampedColStart] : 0;
  const rightSpacerWidth =
    layout.centerColumns.length > 0 && clampedColEnd >= clampedColStart
      ? Math.max(0, layout.centerTotalWidth - layout.centerOffsets[clampedColEnd + 1])
      : 0;

  const visibleRows = clampedRowEnd >= clampedRowStart ? flatRows.slice(clampedRowStart, clampedRowEnd + 1) : [];
  const RowComponent = sortable ? SortableVirtualRow : PlainVirtualRow;

  const hasRowSelection = Boolean(rowSelection);
  const selectionType = rowSelection?.type;
  const getCheckboxProps = rowSelection?.getCheckboxProps;
  const renderSelectionCell = rowSelection?.renderCell;

  return (
    <div className="ant-table-tbody ant-table-tbody-virtual">
      <div
        ref={attachHolderRef}
        className="ant-table-tbody-virtual-holder nb-table-optimizer-holder"
        style={{ maxHeight: viewportHeight }}
        onScroll={handleScroll}
      >
        <div
          className="ant-table-tbody-virtual-holder-inner nb-table-optimizer-canvas"
          style={{ width: layout.totalRowWidth }}
        >
          {topSpacerHeight > 0 && (
            <div aria-hidden="true" className="nb-table-optimizer-row-spacer" style={{ height: topSpacerHeight }} />
          )}
          {visibleRows.map((item) => {
            const cls =
              typeof rowClassName === 'function'
                ? rowClassName(item.record, item.index, item.level)
                : typeof rowClassName === 'string'
                  ? rowClassName
                  : '';
            return (
              <RowComponent
                key={item.key}
                item={item}
                layout={layout}
                colStart={clampedColStart}
                colEnd={clampedColEnd}
                leftSpacer={leftSpacerWidth}
                rightSpacer={rightSpacerWidth}
                hasTree={hasTree}
                indentSize={indentSize}
                selected={selectedKeySet.has(item.key)}
                rowMinHeight={measuredHeights.get(item.key)}
                rowClassName={cls}
                onRow={onRow}
                hasRowSelection={hasRowSelection}
                selectionType={selectionType}
                getCheckboxProps={getCheckboxProps}
                renderSelectionCell={renderSelectionCell}
                onToggleRow={onToggleRow}
                onToggleExpand={onToggleExpand}
                onEdit={onEdit}
                labels={labels}
                registerRowRef={registerRowRef}
              />
            );
          })}
          {bottomSpacerHeight > 0 && (
            <div aria-hidden="true" className="nb-table-optimizer-row-spacer" style={{ height: bottomSpacerHeight }} />
          )}
        </div>
      </div>
    </div>
  );
}
