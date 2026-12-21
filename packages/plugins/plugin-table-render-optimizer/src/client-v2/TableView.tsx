/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Table } from 'antd';
import type { TableProps } from 'antd';
import { HolderOutlined } from '@ant-design/icons';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { KeyboardCoordinateGetter } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { normalizeColumnsForVirtual, Row } from './data';
import { DragRowContext, EditCell, Labels, VirtualBody } from './VirtualBody';
import './style.css';

const ViewContext = createContext<{ labels: Labels }>({ labels: { edit: '', drag: '' } });

export function RowControls({
  index,
  children,
  draggable,
}: {
  index?: React.ReactNode;
  children?: React.ReactNode;
  draggable: boolean;
}) {
  return (
    <span className="nb-table-optimizer-controls" onClick={(event) => event.stopPropagation()}>
      {draggable && <DragHandle />}
      {index !== undefined && <span className="nb-table-optimizer-index">{index}</span>}
      {children}
    </span>
  );
}

function DragHandle() {
  const { attributes, listeners, setActivatorNodeRef } = useContext(DragRowContext);
  const { labels } = useContext(ViewContext);
  return (
    <button
      type="button"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      aria-label={labels.drag}
      className="nb-table-optimizer-handle"
    >
      <HolderOutlined />
    </button>
  );
}

export type TableViewProps = Omit<TableProps<Row>, 'virtual'> & {
  dragItems: string[];
  onMove?: (source: string, target: string) => Promise<void>;
  onEdit?: EditCell;
  labels: Labels;
  viewportWidth?: number;
  // The nonvirtual path is used by the isolated comparison fixture, not the model override.
  virtual?: boolean;
};

type ScrollBodyInfo = {
  scrollbarSize: number;
  ref: React.Ref<{ scrollLeft: number }>;
  onScroll: (info: { currentTarget?: HTMLElement; scrollLeft?: number }) => void;
};

export function TableView({
  dragItems,
  onMove,
  onEdit,
  labels,
  components,
  columns,
  dataSource,
  rowKey,
  rowSelection,
  expandable,
  rowClassName,
  onRow,
  scroll,
  size,
  viewportWidth,
  virtual = true,
  ...props
}: TableViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(() =>
    viewportWidth && viewportWidth > 0 ? viewportWidth : 1200,
  );
  const [scrollbarSize, setScrollbarSize] = useState<number>(0);

  useLayoutEffect(() => {
    if (viewportWidth && viewportWidth > 0) return;
    const node = containerRef.current;
    if (!node) return;
    const updateWidth = () => {
      const next = Math.floor(node.clientWidth);
      if (next > 0) setMeasuredWidth((prev) => (prev === next ? prev : next));
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, [viewportWidth]);

  const effectiveViewportWidth = viewportWidth && viewportWidth > 0 ? viewportWidth : measuredWidth;
  const viewportHeight = typeof scroll?.y === 'number' && scroll.y > 0 ? scroll.y : 600;
  const sortable = Boolean(virtual && onMove);
  const stableLabels = useMemo(
    () => ({ edit: labels.edit, drag: labels.drag, expand: labels.expand, collapse: labels.collapse }),
    [labels.edit, labels.drag, labels.expand, labels.collapse],
  );
  const viewContextValue = useMemo(() => ({ labels: stableLabels }), [stableLabels]);

  const getRowKey = useCallback(
    (record: Row, index?: number): React.Key => {
      if (typeof rowKey === 'function') return rowKey(record, index);
      if (typeof rowKey === 'string') {
        const val = record[rowKey];
        return typeof val === 'string' || typeof val === 'number' ? val : String(index ?? '');
      }
      const fallback = record.key ?? record.id;
      return typeof fallback === 'string' || typeof fallback === 'number' ? fallback : String(index ?? '');
    },
    [rowKey],
  );

  const firstVisibleFixedLeft = useMemo(() => {
    const first = (columns || []).find((col) => !col.hidden);
    return first?.fixed === 'left' || first?.fixed === true;
  }, [columns]);

  const normalizedRowSelection = useMemo<TableProps<Row>['rowSelection']>(() => {
    if (!rowSelection) return undefined;
    const hasNumericWidth = typeof rowSelection.columnWidth === 'number' && rowSelection.columnWidth > 0;
    const needsPinLeft = rowSelection.fixed === undefined && firstVisibleFixedLeft;
    if (hasNumericWidth && !needsPinLeft) return rowSelection;
    return {
      ...rowSelection,
      ...(hasNumericWidth ? {} : { columnWidth: Number(rowSelection.columnWidth) || 50 }),
      ...(needsPinLeft ? { fixed: 'left' as const } : {}),
    };
  }, [rowSelection, firstVisibleFixedLeft]);
  const selectionColumnWidth = normalizedRowSelection ? Number(normalizedRowSelection.columnWidth) || 50 : 0;
  const baseLayout = useMemo(
    () =>
      virtual
        ? normalizeColumnsForVirtual(
            columns || [],
            effectiveViewportWidth,
            selectionColumnWidth,
            normalizedRowSelection?.fixed,
            scrollbarSize,
          )
        : undefined,
    [virtual, columns, effectiveViewportWidth, selectionColumnWidth, normalizedRowSelection?.fixed, scrollbarSize],
  );

  const handleScrollbarSizeChange = useCallback((nextSize: number) => {
    setScrollbarSize((prev) => (prev === nextSize ? prev : nextSize));
  }, []);

  const hasData = Boolean(dataSource && dataSource.length > 0);

  const renderVirtualBody = useCallback(
    (rawData: readonly Row[], info: ScrollBodyInfo) => {
      if (!baseLayout) return null;
      return (
        <VirtualBody
          rawData={rawData}
          scrollbarSize={info.scrollbarSize}
          onScrollbarSizeChange={handleScrollbarSizeChange}
          bodyRef={info.ref as unknown as React.Ref<HTMLDivElement>}
          onHeaderScrollSync={info.onScroll}
          layout={baseLayout}
          viewportWidth={effectiveViewportWidth}
          viewportHeight={viewportHeight}
          size={size}
          getRowKey={getRowKey}
          rowSelection={normalizedRowSelection}
          expandable={expandable}
          rowClassName={rowClassName}
          onRow={onRow}
          sortable={sortable}
          onEdit={onEdit}
          labels={stableLabels}
        />
      );
    },
    [
      baseLayout,
      effectiveViewportWidth,
      viewportHeight,
      size,
      getRowKey,
      normalizedRowSelection,
      expandable,
      rowClassName,
      onRow,
      sortable,
      onEdit,
      stableLabels,
      handleScrollbarSizeChange,
    ],
  );

  const mergedComponents = useMemo(() => {
    if (!virtual) return components;
    return {
      ...components,
      body: hasData ? (renderVirtualBody as unknown as NonNullable<TableProps<Row>['components']>['body']) : undefined,
    };
  }, [components, hasData, renderVirtualBody, virtual]);

  const effectiveScroll = useMemo(() => {
    if (!virtual || !baseLayout) return scroll;
    return {
      ...scroll,
      x: baseLayout.tableScrollX,
      y: viewportHeight,
    };
  }, [virtual, baseLayout, scroll, viewportHeight]);

  const table = (
    <Table<Row>
      {...props}
      columns={virtual && baseLayout ? baseLayout.tableColumns : columns}
      dataSource={dataSource}
      rowKey={rowKey}
      rowSelection={virtual ? normalizedRowSelection : rowSelection}
      expandable={expandable}
      rowClassName={rowClassName}
      onRow={onRow}
      size={size}
      scroll={effectiveScroll}
      virtual={false}
      components={mergedComponents}
    />
  );

  return (
    <ViewContext.Provider value={viewContextValue}>
      {sortable && onMove ? (
        <SortableTable containerRef={containerRef} dragItems={dragItems} onMove={onMove}>
          {table}
        </SortableTable>
      ) : (
        <div ref={containerRef} className="nb-table-optimizer">
          {table}
        </div>
      )}
    </ViewContext.Provider>
  );
}

function SortableTable({
  containerRef,
  dragItems,
  onMove,
  children,
}: React.PropsWithChildren<{
  containerRef: React.RefObject<HTMLDivElement>;
  dragItems: string[];
  onMove: NonNullable<TableViewProps['onMove']>;
}>) {
  const [snapshot, setSnapshot] = useState<HTMLElement>();
  const keyboardCoordinates = useCallback<KeyboardCoordinateGetter>(
    (event, { currentCoordinates, context }) => {
      if (event.code !== 'ArrowDown' && event.code !== 'ArrowUp') return;
      event.preventDefault();
      const { active, over, collisionRect, droppableRects } = context;
      if (!active || !collisionRect) return;
      const direction = event.code === 'ArrowDown' ? 1 : -1;
      const index = dragItems.indexOf(String(over?.id ?? active.id));
      const next = dragItems[index + direction];
      if (index < 0 || next === undefined) return;
      const rect = droppableRects.get(next);
      if (rect) return { x: currentCoordinates.x, y: currentCoordinates.y + rect.top - collisionRect.top };
      // The source row may already be unmounted. Navigate by stable keys and reveal the next virtual window.
      containerRef.current
        ?.querySelector('.ant-table-tbody-virtual-holder')
        ?.scrollBy(0, direction * collisionRect.height);
      return { x: currentCoordinates.x, y: currentCoordinates.y + direction * collisionRect.height };
    },
    [containerRef, dragItems],
  );
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: keyboardCoordinates }),
  );
  const attachOverlay = useCallback(
    (node: HTMLDivElement | null) => {
      if (node && snapshot) node.replaceChildren(snapshot);
    },
    [snapshot],
  );

  return (
    <div ref={containerRef} className="nb-table-optimizer">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={({ active }) => {
          const source = Array.from(containerRef.current?.querySelectorAll<HTMLElement>('[data-row-key]') || []).find(
            (element) => element.dataset.rowKey === String(active.id),
          );
          if (source) {
            const clone = source.cloneNode(true) as HTMLElement;
            clone.style.width = `${source.getBoundingClientRect().width}px`;
            clone.style.height = `${source.getBoundingClientRect().height}px`;
            clone.style.display = 'flex';
            clone.style.overflow = 'hidden';
            clone.style.opacity = '1';
            clone.setAttribute('inert', '');
            clone.removeAttribute('data-row-key');
            clone.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
            setSnapshot(clone);
          }
        }}
        onDragCancel={() => {
          setSnapshot(undefined);
        }}
        onDragEnd={async ({ active, over }) => {
          setSnapshot(undefined);
          if (over && active.id !== over.id) await onMove(String(active.id), String(over.id));
        }}
      >
        <SortableContext items={dragItems} strategy={verticalListSortingStrategy}>
          {children}
        </SortableContext>
        <DragOverlay dropAnimation={null}>
          {snapshot ? <div className="nb-table-optimizer ant-table" aria-hidden="true" ref={attachOverlay} /> : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
