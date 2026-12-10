/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { FlowEngine } from '@nocobase/flow-engine';
import { QuickEditFormModel, TableBlockModel, TableColumnModel } from '@nocobase/client-v2';
import { OptimizedTable } from '../OptimizedTable';
import type { TableViewProps } from '../TableView';
import type { Row } from '../data';

const capture = vi.hoisted(() => ({ props: undefined as TableViewProps | undefined, renders: 0 }));
vi.mock('../TableView', () => ({
  TableView: (props: TableViewProps) => {
    capture.props = props;
    capture.renders++;
    return null;
  },
  RowControls: ({ children }: React.PropsWithChildren) => children,
}));

function fixture() {
  const engine = new FlowEngine();
  engine.registerModels({ TableBlockModel, TableColumnModel });
  engine.context.defineProperty('themeToken', { value: { margin: 8, controlHeight: 32 } });
  engine.context.defineProperty('message', { value: { error: vi.fn() } });
  engine.dataSourceManager.getDataSource('main').addCollection({
    name: 'items',
    filterTargetKey: 'code',
    fields: [
      { name: 'code', type: 'string', interface: 'input' },
      { name: 'title', type: 'string', interface: 'input' },
      { name: 'sort', type: 'sort', interface: 'sort' },
    ],
  });
  const model = engine.createModel<TableBlockModel>({
    use: 'TableBlockModel',
    stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'items' } } },
  });
  model.setProps({ dragSort: true, dragSortBy: 'sort', globalSort: ['title'] });
  model.resource.setData([
    { code: 'a', title: 'original' },
    { code: 'b', title: 'other' },
  ]);
  model.resource.setPage(2);
  model.resource.setPageSize(20);
  model.resource.setMeta({ count: 100 });
  const refresh = vi.spyOn(model.resource, 'refresh').mockImplementation(async () => {
    model.resource.setMeta({
      page: model.resource.getRequestParameter('page'),
      pageSize: model.resource.getRequestParameter('pageSize'),
    });
  });
  const view = render(
    <OptimizedTable model={model} columns={[{ key: 'title', dataIndex: 'title', width: 180 }]} maxHeight={600} />,
  );
  return { model, refresh, view };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('FlowEngine table adapter', () => {
  it('changes page/size and sorts with a single resource refresh per action', async () => {
    const { model, refresh } = fixture();
    await act(async () =>
      capture.props.onChange({ current: 3, pageSize: 20 }, {}, {}, { action: 'paginate', currentDataSource: [] }),
    );
    expect(model.resource.getPage()).toBe(3);
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () =>
      capture.props.onChange(
        { current: 3, pageSize: 50 },
        {},
        { field: 'title', order: 'descend' },
        { action: 'sort', currentDataSource: [] },
      ),
    );
    expect(model.resource.getPage()).toBe(1);
    expect(model.resource.getSort()).toEqual(['-title']);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('keeps the old page mounted while a request is pending and restores a failed page request', async () => {
    const { model, refresh } = fixture();
    let rejectPage: (error: Error) => void;
    refresh.mockImplementationOnce(() => {
      model.resource.loading = true;
      return new Promise<void>((_resolve, reject) => {
        rejectPage = reject;
      }).finally(() => {
        model.resource.loading = false;
      });
    });
    const changePage = (current: number) =>
      capture.props.onChange({ current, pageSize: 20 }, {}, {}, { action: 'paginate', currentDataSource: [] });
    const renders = capture.renders;
    await act(async () => {
      changePage(3);
      changePage(4);
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(model.resource.getRequestParameter('page')).toBe(3);
    expect(model.resource.getPage()).toBe(2);
    expect(capture.renders).toBe(renders);
    await act(async () => rejectPage(new Error('request failed')));
    expect(model.resource.getRequestParameter('page')).toBe(2);
    expect(model.resource.getPage()).toBe(2);
    expect(capture.renders).toBe(renders);
    await act(async () => changePage(3));
    expect(model.resource.getPage()).toBe(3);
  });

  it('sends stable keys to the native move action and refreshes only on success', async () => {
    const { model, refresh } = fixture();
    const move = vi.spyOn(model.resource, 'runAction').mockResolvedValue(undefined);
    await act(async () => capture.props.onMove('b', 'a'));
    expect(move).toHaveBeenCalledWith('move', {
      method: 'post',
      params: { sourceId: 'b', targetId: 'a', sortField: 'sort' },
    });
    expect(refresh).toHaveBeenCalledOnce();
    move.mockRejectedValueOnce(new Error('server rejected move'));
    await act(async () => capture.props.onMove('a', 'b'));
    expect(refresh).toHaveBeenCalledOnce();
    expect(model.context.message.error).toHaveBeenCalled();
    expect(model.resource.getData().map((row: Row) => row.code)).toEqual(['a', 'b']);
  });

  it('checks quick-edit permission at click time and retains native field options', async () => {
    const { model, refresh } = fixture();
    const allowed = vi.fn(() => false);
    const column = {
      canQuickEdit: allowed,
      fieldPath: 'title',
      props: { editable: true },
      subModels: { field: { uid: 'field-title', props: { format: 'custom' } } },
      rerender: vi.fn(),
    } as unknown as TableColumnModel;
    const open = vi.spyOn(QuickEditFormModel, 'open').mockResolvedValue(undefined);
    const record = model.resource.getData()[0];
    await act(async () => capture.props.onEdit(record, column, document.createElement('button')));
    expect(open).not.toHaveBeenCalled();
    allowed.mockReturnValue(true);
    await act(async () => capture.props.onEdit(record, column, document.createElement('button')));
    const options = open.mock.calls[0][0];
    expect(options.sourceFieldModelUid).toBe('field-title');
    expect(options.filterByTk).toBe('a');
    expect(options.fieldProps).toMatchObject({ editable: true, format: 'custom' });
    await act(async () => {
      model.resource.setData([{ code: 'b', title: 'other' }, record]);
      options.onSuccess({ title: 'edited' });
    });
    expect(model.resource.getData()).toEqual([
      { code: 'b', title: 'other' },
      { code: 'a', title: 'edited' },
    ]);
    await act(async () => {
      model.resource.setData([{ code: 'new-page', title: 'keep' }]);
      options.onSuccess({ title: 'late save' });
    });
    expect(model.resource.getData()).toEqual([{ code: 'new-page', title: 'keep' }]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps selection in the resource and expanded keys in the model', () => {
    const { model } = fixture();
    act(() => {
      capture.props.rowSelection.onChange(['a'], [model.resource.getData()[0]], { type: 'single' });
      capture.props.expandable.onExpandedRowsChange(['a']);
    });
    expect(model.resource.getSelectedRows()[0].code).toBe('a');
    expect(model.props.expandedRowKeys).toEqual(['a']);
  });
});
