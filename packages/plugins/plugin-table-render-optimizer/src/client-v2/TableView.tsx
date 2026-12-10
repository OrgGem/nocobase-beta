/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { createContext, forwardRef, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { Table } from 'antd';
import type { TableProps } from 'antd';
import { EditOutlined, HolderOutlined } from '@ant-design/icons';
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
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import type { TableColumnModel } from '@nocobase/client-v2';
import type { Row } from './data';
import './style.css';

type EditCell = (record: Row, column: TableColumnModel, target: HTMLElement) => Promise<void>;
type Labels = { edit: string; drag: string };
const ViewContext = createContext<{ onEdit?: EditCell; labels: Labels }>({ labels: { edit: '', drag: '' } });
const DragRowContext = createContext<
  Pick<ReturnType<typeof useSortable>, 'attributes' | 'listeners' | 'setActivatorNodeRef'>
>({ attributes: undefined, listeners: undefined, setActivatorNodeRef: () => undefined });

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

type RowProps = React.HTMLAttributes<HTMLDivElement> & { 'data-row-key'?: string; rowIndex?: number };
const PlainRow = forwardRef<HTMLDivElement, RowProps>(function PlainRow({ rowIndex, ...props }, ref) {
  return <div {...props} role="row" ref={ref} />;
});

const SortableRow = forwardRef<HTMLDivElement, RowProps>(function SortableRow({ rowIndex, style, ...props }, ref) {
  const sortable = useSortable({ id: String(props['data-row-key'] ?? ''), disabled: props['data-row-key'] == null });
  const { setNodeRef } = sortable;
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node);
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref, setNodeRef],
  );
  const value = useMemo(
    () => ({
      attributes: sortable.attributes,
      listeners: sortable.listeners,
      setActivatorNodeRef: sortable.setActivatorNodeRef,
    }),
    [sortable.attributes, sortable.listeners, sortable.setActivatorNodeRef],
  );
  // Keep rows at their measured positions; the overlay moves while the server owns their order.
  return (
    <DragRowContext.Provider value={value}>
      <div
        {...props}
        role="row"
        ref={attach}
        style={{ ...style, opacity: sortable.isDragging ? 0.4 : style?.opacity }}
      />
    </DragRowContext.Provider>
  );
});

type CellProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
  editable?: boolean;
  record?: Row;
  recordIndex?: number | string;
  dataIndex?: string;
  width?: number;
  model?: TableColumnModel;
  title?: React.ReactNode;
  rowSpan?: number;
  colSpan?: number;
};

const VirtualCell = forwardRef<HTMLDivElement, CellProps>(function VirtualCell(
  { editable, record, recordIndex, dataIndex, width, model, children, title, rowSpan, colSpan, ...props },
  ref,
) {
  const { onEdit, labels } = useContext(ViewContext);
  const edit =
    editable && record && model && onEdit
      ? async (event: React.MouseEvent<HTMLButtonElement>) => {
          event.stopPropagation();
          await onEdit(record, model, event.currentTarget);
        }
      : undefined;
  return (
    <div
      {...props}
      role="cell"
      ref={ref}
      aria-colspan={colSpan}
      aria-rowspan={rowSpan}
      title={typeof title === 'string' ? title : undefined}
    >
      <div className="nb-table-optimizer-cell-content">{children}</div>
      {edit && (
        <button type="button" className="nb-table-optimizer-edit" aria-label={labels.edit} onClick={edit}>
          <EditOutlined />
        </button>
      )}
    </div>
  );
});

export type TableViewProps = Omit<TableProps<Row>, 'virtual'> & {
  dragItems: string[];
  onMove?: (source: string, target: string) => Promise<void>;
  onEdit?: EditCell;
  labels: Labels;
  // The nonvirtual path is used by the isolated comparison fixture, not the model override.
  virtual?: boolean;
};

export function TableView({ dragItems, onMove, onEdit, labels, components, virtual = true, ...props }: TableViewProps) {
  const sortable = Boolean(virtual && onMove);
  const cellContext = useMemo(() => ({ onEdit, labels }), [onEdit, labels]);
  const mergedComponents = useMemo(
    () =>
      virtual ? { ...components, body: { row: sortable ? SortableRow : PlainRow, cell: VirtualCell } } : components,
    [components, sortable, virtual],
  );
  const table = <Table<Row> {...props} virtual={virtual} components={mergedComponents} />;

  return (
    <ViewContext.Provider value={cellContext}>
      {sortable && onMove ? (
        <SortableTable dragItems={dragItems} onMove={onMove}>
          {table}
        </SortableTable>
      ) : (
        <div className="nb-table-optimizer">{table}</div>
      )}
    </ViewContext.Provider>
  );
}

function SortableTable({
  dragItems,
  onMove,
  children,
}: React.PropsWithChildren<{
  dragItems: string[];
  onMove: NonNullable<TableViewProps['onMove']>;
}>) {
  const root = useRef<HTMLDivElement>(null);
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
      root.current?.querySelector('.ant-table-tbody-virtual-holder')?.scrollBy(0, direction * collisionRect.height);
      return { x: currentCoordinates.x, y: currentCoordinates.y + direction * collisionRect.height };
    },
    [dragItems],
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
    <div ref={root} className="nb-table-optimizer">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={({ active }) => {
          const source = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-row-key]') || []).find(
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
