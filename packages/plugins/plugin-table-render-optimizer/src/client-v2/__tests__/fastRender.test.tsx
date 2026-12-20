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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FlowEngine } from '@nocobase/flow-engine';
import {
  DeleteActionModel,
  DisplayCheckboxFieldModel,
  DisplayDateTimeFieldModel,
  DisplayEnumFieldModel,
  DisplayHtmlFieldModel,
  DisplayJSONFieldModel,
  DisplayNumberFieldModel,
  DisplayPasswordFieldModel,
  DisplayPercentFieldModel,
  DisplayTextFieldModel,
  DisplayTimeFieldModel,
  DisplayTitleFieldModel,
  DisplayURLFieldModel,
  EditActionModel,
  JSFieldModel,
  LinkActionModel,
  TableActionsColumnModel,
  TableBlockModel,
  TableColumnModel,
  ViewActionModel,
} from '@nocobase/client-v2';
import { OptimizedTableBlockModel } from '../OptimizedTableBlockModel';
import { installTableOptimizer } from '../install';
import { canFastRenderTableColumn, createFastColumnRenderer } from '../fastCell';
import { canFastRenderRowAction, createFastActionsColumnRenderer } from '../fastActions';
import type { Row } from '../data';

function createRichEngine() {
  const engine = new FlowEngine();
  engine.registerModels({
    TableBlockModel,
    TableColumnModel,
    TableActionsColumnModel,
    DisplayTextFieldModel,
    DisplayNumberFieldModel,
    DisplayPercentFieldModel,
    DisplayEnumFieldModel,
    DisplayDateTimeFieldModel,
    DisplayTimeFieldModel,
    DisplayCheckboxFieldModel,
    DisplayURLFieldModel,
    DisplayTitleFieldModel,
    DisplayPasswordFieldModel,
    DisplayJSONFieldModel,
    DisplayHtmlFieldModel,
    JSFieldModel,
    ViewActionModel,
    EditActionModel,
    DeleteActionModel,
    LinkActionModel,
  });
  installTableOptimizer(engine);
  engine.context.defineProperty('themeToken', { value: { margin: 8, marginSM: 12, controlHeight: 32 } });
  engine.context.defineProperty('t', {
    value: (key?: string) => (typeof key === 'string' ? key.replace(/^\{\{t\("([^"]+)"\)\}\}$/, '$1') : ''),
  });

  const ds = engine.dataSourceManager.getDataSource('main');
  ds.addCollection({
    name: 'users',
    filterTargetKey: 'id',
    titleField: 'name',
    fields: [
      { name: 'id', type: 'bigInt', interface: 'id' },
      { name: 'name', type: 'string', interface: 'input' },
    ],
  });
  ds.addCollection({
    name: 'orders',
    filterTargetKey: 'id',
    fields: [
      { name: 'id', type: 'bigInt', interface: 'id' },
      { name: 'title', type: 'string', interface: 'input' },
      { name: 'amount', type: 'double', interface: 'number' },
      { name: 'rate', type: 'double', interface: 'percent' },
      {
        name: 'status',
        type: 'string',
        interface: 'select',
        uiSchema: {
          enum: [
            { value: 'open', label: '{{t("Open")}}', color: 'green' },
            { value: 'closed', label: 'Closed', color: 'red' },
          ],
        },
      },
      { name: 'createdAt', type: 'date', interface: 'datetime' },
      { name: 'alarm', type: 'time', interface: 'time' },
      { name: 'active', type: 'boolean', interface: 'checkbox' },
      { name: 'website', type: 'string', interface: 'url' },
      { name: 'secret', type: 'string', interface: 'password' },
      { name: 'meta', type: 'json', interface: 'json' },
      { name: 'content', type: 'text', interface: 'richText' },
      { name: 'owner', type: 'belongsTo', interface: 'm2o', target: 'users' },
    ],
  });
  return engine;
}

function createColumn(
  engine: FlowEngine,
  table: OptimizedTableBlockModel,
  fieldPath: string,
  fieldUse: string,
  colProps: Record<string, unknown> = {},
  fieldProps: Record<string, unknown> = {},
): TableColumnModel {
  const column = table.addSubModel('columns', {
    use: 'TableColumnModel',
    props: { width: 160, dataIndex: fieldPath, title: fieldPath, ...colProps },
    stepParams: {
      fieldSettings: { init: { dataSourceKey: 'main', collectionName: 'orders', fieldPath } },
    },
    subModels: {
      field: {
        use: fieldUse,
        props: fieldProps,
      },
    },
  }) as TableColumnModel;
  column.context.defineProperty('blockModel', { value: table });
  column.context.defineProperty('collection', { value: table.collection });
  const field = table.collection.getField(fieldPath);
  if (field) {
    column.context.defineProperty('collectionField', { value: field });
    const fieldModel = column.subModels.field;
    if (fieldModel && !Array.isArray(fieldModel)) {
      fieldModel.context.defineProperty('collectionField', { value: field });
    }
  }
  return column;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('synchronous fast cell rendering', () => {
  it('renders primitive, formatted, enum, date, url, password, json, checkbox and association cells synchronously without creating forks', () => {
    const engine = createRichEngine();
    const table = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'orders' } } },
    });

    const record: Row = {
      id: 1,
      title: 'Order #1',
      amount: 12345.67,
      rate: 0.256,
      status: 'open',
      createdAt: '2026-05-10T14:30:00',
      alarm: '09:15:00',
      active: true,
      website: 'https://example.com',
      secret: 'top-secret',
      meta: { ok: true },
      owner: { id: 9, name: 'Alice' },
    };

    const textCol = createColumn(engine, table, 'title', 'DisplayTextFieldModel', {}, { prefix: '[', suffix: ']' });
    const numCol = createColumn(
      engine,
      table,
      'amount',
      'DisplayNumberFieldModel',
      {},
      { separator: '0,0.00', numberStep: '0.01', addonBefore: '$' },
    );
    const pctCol = createColumn(engine, table, 'rate', 'DisplayPercentFieldModel', {}, { numberStep: '0.1' });
    const enumCol = createColumn(engine, table, 'status', 'DisplayEnumFieldModel');
    const dtCol = createColumn(
      engine,
      table,
      'createdAt',
      'DisplayDateTimeFieldModel',
      {},
      { dateFormat: 'YYYY-MM-DD', showTime: true, timeFormat: 'HH:mm' },
    );
    const timeCol = createColumn(engine, table, 'alarm', 'DisplayTimeFieldModel', {}, { timeFormat: 'HH:mm' });
    const checkCol = createColumn(engine, table, 'active', 'DisplayCheckboxFieldModel');
    const urlCol = createColumn(engine, table, 'website', 'DisplayURLFieldModel');
    const pwdCol = createColumn(engine, table, 'secret', 'DisplayPasswordFieldModel');
    const jsonCol = createColumn(engine, table, 'meta', 'DisplayJSONFieldModel', {}, { overflowMode: 'ellipsis' });
    const assocCol = createColumn(
      engine,
      table,
      'owner',
      'DisplayTitleFieldModel',
      { titleField: 'name' },
      { titleField: 'name', clickToOpen: true },
    );

    const cols = [textCol, numCol, pctCol, enumCol, dtCol, timeCol, checkCol, urlCol, pwdCol, jsonCol, assocCol];
    for (const col of cols) {
      expect(canFastRenderTableColumn(col)).toBe(true);
    }

    const assocField = assocCol.subModels.field;
    expect(assocField && !Array.isArray(assocField)).toBe(true);
    const forkSpy = vi.spyOn(
      assocField as NonNullable<typeof assocField> & { createFork: () => unknown },
      'createFork',
    );

    const { container } = render(
      <div>
        <div data-testid="text">{createFastColumnRenderer(textCol)(record.title, record, 0)}</div>
        <div data-testid="num">{createFastColumnRenderer(numCol)(record.amount, record, 0)}</div>
        <div data-testid="pct">{createFastColumnRenderer(pctCol)(record.rate, record, 0)}</div>
        <div data-testid="enum">{createFastColumnRenderer(enumCol)(record.status, record, 0)}</div>
        <div data-testid="dt">{createFastColumnRenderer(dtCol)(record.createdAt, record, 0)}</div>
        <div data-testid="time">{createFastColumnRenderer(timeCol)(record.alarm, record, 0)}</div>
        <div data-testid="check">{createFastColumnRenderer(checkCol)(record.active, record, 0)}</div>
        <div data-testid="url">{createFastColumnRenderer(urlCol)(record.website, record, 0)}</div>
        <div data-testid="pwd">{createFastColumnRenderer(pwdCol)(record.secret, record, 0)}</div>
        <div data-testid="json">{createFastColumnRenderer(jsonCol)(record.meta, record, 0)}</div>
        <div data-testid="assoc">{createFastColumnRenderer(assocCol)(record.owner, record, 0)}</div>
      </div>,
    );

    expect(screen.getByTestId('text').textContent).toBe('[Order #1]');
    expect(screen.getByTestId('num').textContent).toBe('$12,345.67');
    expect(screen.getByTestId('pct').textContent).toBe('25.6%');
    expect(screen.getByTestId('enum').textContent).toBe('Open');
    expect(screen.getByTestId('dt').textContent).toBe('2026-05-10 14:30');
    expect(screen.getByTestId('time').textContent).toBe('09:15');
    expect(screen.getByTestId('check').querySelector('.anticon-check')).toBeTruthy();
    expect(screen.getByTestId('url').querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(screen.getByTestId('pwd').textContent).toBe('********');
    expect(screen.getByTestId('json').textContent).toContain('"ok": true');
    expect(screen.getByTestId('assoc').textContent).toBe('Alice');

    // No fork was created during render even for click-to-open association fields.
    expect(forkSpy).not.toHaveBeenCalled();
    // Clicking the association link lazily creates the fork and dispatches click.
    const assocLink = screen.getByTestId('assoc').querySelector('a');
    const singleAssocField = Array.isArray(assocField) ? undefined : assocField;
    if (!assocLink || !singleAssocField) throw new Error('Expected clickable association link and field model');
    const dispatchSpy = vi.spyOn(singleAssocField, 'dispatchEvent').mockResolvedValue([]);
    fireEvent.click(assocLink);
    expect(forkSpy).toHaveBeenCalledOnce();
    expect(container.querySelector('.ant-form-item')).toBeNull();
    dispatchSpy.mockRestore();
  });

  it('falls back to native rendering for JS fields, HTML fields, and columns with dynamic instance flows', () => {
    const engine = createRichEngine();
    const table = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'orders' } } },
    });

    const jsCol = createColumn(engine, table, 'title', 'JSFieldModel');
    const htmlCol = createColumn(engine, table, 'content', 'DisplayHtmlFieldModel');
    const dynamicCol = createColumn(engine, table, 'title', 'DisplayTextFieldModel');
    const dynamicField = dynamicCol.subModels.field;
    if (dynamicField && !Array.isArray(dynamicField)) {
      dynamicField.registerFlow({ key: 'customDynamicStyle', steps: {} });
    }

    expect(canFastRenderTableColumn(jsCol)).toBe(false);
    expect(canFastRenderTableColumn(htmlCol)).toBe(false);
    expect(canFastRenderTableColumn(dynamicCol)).toBe(false);

    // Text columns with @nocobase/plugin-text-copy remain fast when copy button is off, and fall back when enabled.
    const copyOffCol = createColumn(engine, table, 'title', 'DisplayTextFieldModel');
    const copyOnCol = createColumn(engine, table, 'title', 'DisplayTextFieldModel', {}, { displayCopyButton: true });
    const copyOnField = copyOnCol.subModels.field;
    if (copyOnField && !Array.isArray(copyOnField)) {
      copyOnField.setStepParams('textCopySettings', 'displayCopyButton', { displayCopyButton: true });
    }
    expect(canFastRenderTableColumn(copyOffCol)).toBe(true);
    expect(canFastRenderTableColumn(copyOnCol)).toBe(false);
  });

  it('caches canQuickEdit per record and invalidates when allowedActions metadata changes', () => {
    const engine = createRichEngine();
    const table = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'orders' } } },
    });
    const col = createColumn(engine, table, 'title', 'DisplayTextFieldModel', { editable: true });
    const canEditSpy = vi.spyOn(col, 'canQuickEdit').mockReturnValue(true);

    const columns = table.getColumns();
    const optimizedCol = columns.find((c) => c.dataIndex === 'title');
    if (!optimizedCol) throw new Error('Expected optimized title column');
    const row: Row = { id: 1, title: 'A' };

    expect(optimizedCol.onCell?.(row, 0)).toMatchObject({ editable: true });
    expect(optimizedCol.onCell?.(row, 0)).toMatchObject({ editable: true });
    expect(canEditSpy).toHaveBeenCalledTimes(1);

    // Changing allowedActions invalidates the WeakMap cache.
    table.resource.setMeta({ allowedActions: { update: [] } });
    canEditSpy.mockReturnValue(false);
    expect(optimizedCol.onCell?.(row, 0)).toMatchObject({ editable: false });
    expect(canEditSpy).toHaveBeenCalledTimes(2);
  });
});

describe('synchronous fast row actions rendering', () => {
  it('renders static row actions synchronously with ACL filtering and lazy click execution, while falling back for dynamic actions', async () => {
    const engine = createRichEngine();
    const table = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'orders' } } },
    });
    const actionsCol = table.addSubModel('columns', {
      use: 'TableActionsColumnModel',
      props: { title: 'Actions', width: 180 },
      subModels: {
        actions: [
          {
            use: 'ViewActionModel',
            stepParams: { buttonSettings: { general: { title: 'View', type: 'link' } } },
          },
          {
            use: 'DeleteActionModel',
            stepParams: { buttonSettings: { general: { title: 'Delete', type: 'link', danger: true } } },
          },
        ],
      },
    }) as TableActionsColumnModel;

    const actions = actionsCol.subModels.actions;
    const viewAction = actions[0] as ViewActionModel;
    const deleteAction = actions[1] as DeleteActionModel;
    expect(canFastRenderRowAction(viewAction)).toBe(true);
    expect(canFastRenderRowAction(deleteAction)).toBe(true);

    // LinkActionModel and actions with linkage rules must fall back to dynamic rendering.
    const linkAction = engine.createModel<LinkActionModel>({ use: 'LinkActionModel' });
    expect(canFastRenderRowAction(linkAction)).toBe(false);
    const ruledEdit = engine.createModel<EditActionModel>({
      use: 'EditActionModel',
      stepParams: { buttonSettings: { linkageRules: { value: [{ condition: {} }] } } },
    });
    expect(canFastRenderRowAction(ruledEdit)).toBe(false);

    // Role allows view on row 1, denies destroy on row 1.
    const canSpy = vi
      .spyOn(engine.context.acl, 'can')
      .mockImplementation((opts: { actionName?: string }) => opts.actionName === 'view');

    const renderActions = createFastActionsColumnRenderer(actionsCol, table.collection, table.resource);
    const record: Row = { id: 42, title: 'Item 42' };
    render(<div>{renderActions(undefined, record, 0)}</div>);

    const viewBtn = screen.getByRole('button', { name: /View/ });
    expect(viewBtn).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(canSpy).toHaveBeenCalled();

    // Clicking lazily creates the fork, dispatches beforeRender, and invokes onClick.
    const dispatchSpy = vi.spyOn(viewAction, 'dispatchEvent').mockResolvedValue([]);
    const onClickSpy = vi.spyOn(viewAction, 'onClick').mockImplementation(() => undefined);
    fireEvent.click(viewBtn);
    await waitFor(() => {
      expect(onClickSpy).toHaveBeenCalledOnce();
    });
    dispatchSpy.mockRestore();
  });

  it('escapes untrusted HTML in DisplayNumberFieldModel while preserving safe scientific notation and blocking unsafe URL schemes', () => {
    const engine = createRichEngine();
    const table = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'orders' } } },
    });

    const numCol = createColumn(engine, table, 'amount', 'DisplayNumberFieldModel');
    const sciCol = createColumn(
      engine,
      table,
      'amount',
      'DisplayNumberFieldModel',
      {},
      { formatStyle: 'scientifix', numberStep: 0.01 },
    );
    const urlCol = createColumn(engine, table, 'website', 'DisplayURLFieldModel');

    const renderNum = createFastColumnRenderer(numCol);
    const renderSci = createFastColumnRenderer(sciCol);
    const renderUrl = createFastColumnRenderer(urlCol);

    const { container } = render(
      <div>
        <div data-testid="xss-num">{renderNum(undefined, { id: 1, amount: '<img src=x onerror=alert(1)>' }, 0)}</div>
        <div data-testid="sci-num">{renderSci(undefined, { id: 2, amount: 12345 }, 1)}</div>
        <div data-testid="safe-url">{renderUrl(undefined, { id: 3, website: 'https://example.com/ok' }, 2)}</div>
        <div data-testid="rel-url">{renderUrl(undefined, { id: 4, website: '/admin/orders' }, 3)}</div>
        <div data-testid="js-url">{renderUrl(undefined, { id: 5, website: 'javascript:alert(1)' }, 4)}</div>
        <div data-testid="data-url">
          {renderUrl(undefined, { id: 6, website: 'data:text/html,<script>alert(1)</script>' }, 5)}
        </div>
        <div data-testid="proto-rel-url">{renderUrl(undefined, { id: 7, website: '//evil.example/phish' }, 6)}</div>
      </div>,
    );

    const xssBox = screen.getByTestId('xss-num');
    expect(xssBox.querySelector('img')).toBeNull();
    expect(xssBox.textContent).toBe('<img src=x onerror=alert(1)>');

    const sciBox = screen.getByTestId('sci-num');
    expect(sciBox.querySelector('sup')?.textContent).toBe('4');
    expect(sciBox.textContent).toContain('×104');

    expect(screen.getByTestId('safe-url').querySelector('a')?.getAttribute('href')).toBe('https://example.com/ok');
    expect(screen.getByTestId('rel-url').querySelector('a')?.getAttribute('href')).toBe('/admin/orders');
    expect(screen.getByTestId('js-url').querySelector('a')).toBeNull();
    expect(screen.getByTestId('js-url').textContent).toBe('javascript:alert(1)');
    expect(screen.getByTestId('data-url').querySelector('a')).toBeNull();
    expect(screen.getByTestId('proto-rel-url').querySelector('a')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });

  it('guards disabled forks, preserves currentTarget across async beforeRender, and prevents concurrent double-clicks', async () => {
    const engine = createRichEngine();
    const table = engine.createModel<OptimizedTableBlockModel>({
      use: 'TableBlockModel',
      stepParams: { resourceSettings: { init: { dataSourceKey: 'main', collectionName: 'orders' } } },
    });
    const actionsCol = table.addSubModel('columns', {
      use: 'TableActionsColumnModel',
      props: { title: 'Actions', width: 180 },
      subModels: {
        actions: [
          {
            use: 'ViewActionModel',
            stepParams: { buttonSettings: { general: { title: 'Open', type: 'link' } } },
          },
        ],
      },
    }) as TableActionsColumnModel;

    const viewAction = actionsCol.subModels.actions[0] as ViewActionModel;
    vi.spyOn(engine.context.acl, 'can').mockReturnValue(true);

    const renderActions = createFastActionsColumnRenderer(actionsCol, table.collection, table.resource);
    const record: Row = { id: 99, title: 'Row 99' };
    render(<div>{renderActions(undefined, record, 0)}</div>);
    const btn = screen.getByRole('button', { name: /Open/ });

    // 1. Concurrent double-click while beforeRender is pending executes onClick only once and preserves currentTarget.
    let releaseFirst: (() => void) | undefined;
    const pendingFirst = new Promise<unknown[]>((resolve) => {
      releaseFirst = () => resolve([]);
    });
    let capturedTarget: EventTarget | null = null;
    const onClickMock = vi.fn((event: React.MouseEvent) => {
      capturedTarget = event.currentTarget;
    });
    const dispatchSpy = vi.spyOn(viewAction, 'dispatchEvent').mockImplementation(() => pendingFirst);
    const onClickSpy = vi.spyOn(viewAction, 'onClick').mockImplementation(onClickMock);

    fireEvent.click(btn);
    fireEvent.click(btn);
    releaseFirst?.();
    await waitFor(() => {
      expect(onClickSpy).toHaveBeenCalledTimes(1);
    });
    expect(capturedTarget).toBe(btn);

    // 2. When beforeRender disables the fork, onClick must not run.
    onClickSpy.mockClear();
    dispatchSpy.mockImplementation(async function (this: ViewActionModel) {
      this.setProps({ disabled: true });
      return [];
    });

    fireEvent.click(btn);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onClickSpy).not.toHaveBeenCalled();
    dispatchSpy.mockRestore();
  });
});
