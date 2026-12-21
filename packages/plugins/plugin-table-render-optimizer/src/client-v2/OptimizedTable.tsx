/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Skeleton, Space, Spin } from 'antd';
import type { TableProps } from 'antd';
import type { ColumnsType, TableRowSelection } from 'antd/es/table/interface';
import { QuickEditFormModel, TableBlockModel, TableColumnModel } from '@nocobase/client-v2';
import { createCurrentRecordMetaFactory, FlowModelRenderer, observer } from '@nocobase/flow-engine';
import { columnsWidth, flattenRows, Row, rowKey, tableSort, updateRow } from './data';
import { NAMESPACE } from './locale';
import { RowControls, TableView } from './TableView';
import { useViewport } from './useViewport';

const EMPTY_ROWS: Row[] = [];
const EMPTY_KEYS: React.Key[] = [];
const MemoTableView = React.memo(TableView);

const TableActivity = observer(function TableActivity({
  resource,
  moving,
  children,
}: React.PropsWithChildren<{ resource: TableBlockModel['resource']; moving: boolean }>) {
  return <Spin spinning={resource.loading || moving}>{children}</Spin>;
});

export const OptimizedTable = observer(function OptimizedTable({
  model,
  columns,
  maxHeight,
}: {
  model: TableBlockModel;
  columns: ColumnsType<Row>;
  maxHeight: number;
}) {
  const resource = model.resource;
  const data: Row[] = resource.getData() || EMPTY_ROWS;
  const keyField = model.collection.filterTargetKey;
  const getKey = useCallback((record: Row) => rowKey(record, keyField), [keyField]);
  const area = useRef<HTMLDivElement>(null);
  const viewport = useViewport(
    area,
    model.decoratorProps.heightMode,
    maxHeight,
    model.decoratorProps.height,
    columns.length > 0,
  );
  const dragField = model.getDragSortFieldName();
  const showIndex = model.isShowIndexEnabled();
  const selectionEnabled = model.isRowSelectionEnabled();
  const [moving, setMoving] = useState(false);
  const expanded: React.Key[] = model.props.expandedRowKeys || EMPTY_KEYS;
  const expandAll = !!model.props.defaultExpandAllRows;
  const selectedRows: Row[] = resource.getMeta('selectedRows') || EMPTY_ROWS;
  const changingPage = useRef(false);
  const total = resource.getMeta('count');
  const getPagination = useMemo(() => {
    let previousKey: string;
    let value: ReturnType<TableBlockModel['pagination']>;
    return (current: number, key: string) => {
      if (key !== previousKey) {
        value = { ...model.pagination(), current };
        previousKey = key;
      }
      return value;
    };
  }, [model]);
  // Native pagination creates callbacks on every call. Reuse them while its inputs are unchanged.
  const currentPage = resource.getPage() || 1;
  const pagination = getPagination(
    currentPage,
    JSON.stringify([
      currentPage,
      resource.getPageSize(),
      total,
      resource.getMeta('hasNext'),
      data.length,
      model.context.isMobileLayout,
      model.context.themeToken.controlHeight,
      total ? model.translate('Total {{count}} items', { count: total }) : null,
    ]),
  );
  const highlighted = model.props.highlightedRowKey;
  const isAlive = useRef(true);
  useEffect(() => {
    isAlive.current = true;
    return () => {
      isAlive.current = false;
    };
  }, []);

  useEffect(() => {
    if (expandAll) model.setProps('expandedRowKeys', flattenRows(data, keyField).map(getKey));
  }, [data, expandAll, getKey, keyField, model]);

  const dragItems = useMemo(
    () =>
      dragField ? flattenRows(data, keyField, new Set(expanded.map(String))).map((row) => String(getKey(row))) : [],
    [dragField, data, expanded, getKey, keyField],
  );
  const editLabel = model.context.t('Edit cell', { ns: NAMESPACE });
  const dragLabel = model.context.t('Move row', { ns: NAMESPACE });
  const expandLabel = model.context.t('Expand row', { ns: NAMESPACE });
  const collapseLabel = model.context.t('Collapse row', { ns: NAMESPACE });
  const labels = useMemo(
    () => ({ edit: editLabel, drag: dragLabel, expand: expandLabel, collapse: collapseLabel }),
    [editLabel, dragLabel, expandLabel, collapseLabel],
  );

  const renderControls = useCallback(
    (record: Row, index: number, origin?: React.ReactNode) => (
      <RowControls draggable={!!dragField} index={showIndex ? model.getRecordIndex(record, index) : undefined}>
        {origin}
      </RowControls>
    ),
    [model, dragField, showIndex],
  );

  const handleSelectionChange = useCallback(
    (_keys: React.Key[], rows: Row[]) => resource.setSelectedRows(rows),
    [resource],
  );
  const renderSelectionCell = useCallback(
    (_checked: boolean, record: Row, index: number, origin: React.ReactNode) => renderControls(record, index, origin),
    [renderControls],
  );

  const rowSelection = useMemo<TableRowSelection<Row> | undefined>(
    () =>
      selectionEnabled
        ? {
            columnWidth: dragField ? 90 : showIndex ? 70 : 50,
            type: 'checkbox',
            onChange: handleSelectionChange,
            selectedRowKeys: selectedRows.map(getKey),
            renderCell: renderSelectionCell,
            ...model.rowSelectionProps,
          }
        : undefined,
    [
      selectionEnabled,
      dragField,
      showIndex,
      handleSelectionChange,
      selectedRows,
      getKey,
      renderSelectionCell,
      model.rowSelectionProps,
    ],
  );

  const renderedColumns = useMemo<ColumnsType<Row>>(() => {
    if (selectionEnabled || (!showIndex && !dragField)) return columns;
    const firstVisible = columns.find((col) => !col.hidden);
    const pinLeft = firstVisible?.fixed === 'left' || firstVisible?.fixed === true;
    return [
      {
        key: '__rowSelectionDisabledAuxiliary__',
        width: dragField ? 74 : 50,
        align: 'center',
        ...(pinLeft ? { fixed: 'left' as const } : {}),
        render: (_value: unknown, record: Row, index: number) => renderControls(record, index),
      },
      ...columns,
    ];
  }, [columns, selectionEnabled, showIndex, dragField, renderControls]);

  const scroll = useMemo(
    () => ({
      x: Math.max(
        viewport.width,
        columnsWidth(renderedColumns, viewport.width) + (Number(rowSelection?.columnWidth) || 0),
      ),
      y: viewport.height,
    }),
    [viewport, renderedColumns, rowSelection?.columnWidth],
  );

  const showError = useCallback(
    (key: string) => {
      model.context.message.error(model.context.t(key, { ns: NAMESPACE }));
    },
    [model],
  );

  const change = useCallback<NonNullable<TableProps<Row>['onChange']>>(
    async (pagination, _filters, sorter, extra) => {
      if (changingPage.current || resource.loading) return;
      const previousPage = resource.getRequestParameter('page');
      const previousPageSize = resource.getRequestParameter('pageSize');
      const previousSort = resource.getRequestParameter('sort');
      if (extra.action === 'sort')
        resource.setSort(tableSort(sorter, model.getDragSortFieldName(), model.props.globalSort));
      const pageSize = pagination.pageSize || resource.getPageSize();
      const page = resource.getPageSize() === pageSize ? pagination.current || 1 : 1;
      const sort = resource.getRequestParameter('sort');
      // Keep the displayed page and row indexes tied to the data returned by the resource.
      resource.setRequestParameters({ page, pageSize });
      changingPage.current = true;
      try {
        await resource.refresh();
      } catch {
        if (resource.getRequestParameter('page') === page && resource.getRequestParameter('pageSize') === pageSize) {
          resource.setRequestParameters({ page: previousPage, pageSize: previousPageSize });
        }
        if (extra.action === 'sort' && resource.getRequestParameter('sort') === sort) {
          resource.addRequestParameter('sort', previousSort);
        }
        showError('Could not load table data');
      } finally {
        changingPage.current = false;
      }
    },
    [model, resource, showError],
  );

  const move = useCallback(
    async (source: string, target: string) => {
      const sortField = model.getDragSortFieldName();
      if (!sortField || moving) return;
      const currentRows = flattenRows(resource.getData(), keyField);
      const from = currentRows.find((row) => String(getKey(row)) === source);
      const to = currentRows.find((row) => String(getKey(row)) === target);
      if (!from || !to) return;
      setMoving(true);
      try {
        await resource.runAction('move', {
          method: 'post',
          params: { sourceId: getKey(from), targetId: getKey(to), sortField },
        });
        await resource.refresh();
      } catch {
        showError('Could not move row');
      } finally {
        if (isAlive.current) setMoving(false);
      }
    },
    [model, resource, keyField, getKey, moving, showError],
  );

  const edit = useCallback(
    async (record: Row, column: TableColumnModel, target: HTMLElement) => {
      if (!column.canQuickEdit(record)) return;
      const field = column.subModels.field;
      const dataIndex = column.fieldPath;
      if (!field || Array.isArray(field) || !dataIndex) return;
      const key = getKey(record);
      try {
        await QuickEditFormModel.open({
          flowEngine: model.flowEngine,
          target,
          dataSourceKey: model.collection.dataSourceKey,
          collectionName: model.collection.name,
          fieldPath: dataIndex,
          filterByTk: model.collection.getFilterByTK(record),
          record,
          fieldProps: { ...column.props, ...field.props },
          sourceFieldModelUid: field.uid,
          onSuccess(values: Record<string, unknown>) {
            if (!isAlive.current) return;
            const current: Row[] = resource.getData();
            const next = updateRow(current, keyField, key, { [dataIndex]: values[dataIndex] });
            if (next !== current) {
              resource.setData(next);
              resource.emit('refresh');
              column.rerender();
            }
            if (model.collection.getField(dataIndex)?.targetCollection?.template === 'tree') {
              resource.refresh().catch(() => showError('Could not load table data'));
            }
          },
        });
      } catch {
        showError('Could not open cell editor');
      }
    },
    [model, resource, getKey, keyField, showError],
  );

  const onRow = useCallback<NonNullable<TableProps<Row>['onRow']>>(
    (record, rowIndex) => ({
      onClick: async (event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest('button, a, input, select, textarea, [role="button"], [role="checkbox"]')
        )
          return;
        const selected = highlighted !== getKey(record);
        model.context.defineProperty('clickedRowRecord', {
          get: () => (selected ? record : null),
          meta: createCurrentRecordMetaFactory(model.context, () => model.collection, {
            title: model.context.t('Clicked row record'),
          }),
        });
        try {
          await model.dispatchEvent('rowClick', { record, rowIndex, event, selected });
        } finally {
          model.context.defineProperty('clickedRowRecord', {});
        }
      },
    }),
    [getKey, highlighted, model],
  );

  const expandable = useMemo<NonNullable<TableProps<Row>['expandable']>>(
    () => ({
      expandedRowKeys: expanded,
      onExpandedRowsChange: (keys) => model.setProps('expandedRowKeys', [...keys]),
      indentSize: 15,
    }),
    [expanded, model],
  );
  const rowClassName = useCallback(
    (record: Row) => (getKey(record) === highlighted ? 'nb-table-optimizer-highlight' : ''),
    [getKey, highlighted],
  );
  const components = useMemo(() => ({ header: model.components.header }), [model.components.header]);

  return (
    <>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: model.context.themeToken.margin,
        }}
      >
        {(['left', 'right'] as const).map((position) => (
          <Space wrap key={position}>
            {model.mapSubModels('actions', (action) => {
              if (
                !model.shouldRenderAction(action, false) ||
                ('position' in action.props && action.props.position === 'left' ? 'left' : 'right') !== position
              )
                return null;
              return <FlowModelRenderer key={action.uid} model={action} />;
            })}
          </Space>
        ))}
      </div>
      <div ref={area} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        {!columns.length ? (
          <Skeleton paragraph={{ rows: 3 }} />
        ) : (
          <TableActivity resource={resource} moving={moving}>
            <MemoTableView
              components={components}
              dataSource={data}
              columns={renderedColumns}
              rowKey={getKey}
              rowSelection={rowSelection}
              rowClassName={rowClassName}
              onRow={onRow}
              expandable={expandable}
              pagination={pagination}
              onChange={change}
              size={model.props.size}
              summary={model.props.summary}
              tableLayout="fixed"
              scroll={scroll}
              viewportWidth={viewport.width}
              dragItems={dragItems}
              onMove={dragField ? move : undefined}
              onEdit={edit}
              labels={labels}
            />
          </TableActivity>
        )}
      </div>
    </>
  );
});
