/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { createMockClient } from '@nocobase/client-v2';
import { FlowEngineProvider } from '@nocobase/flow-engine';
import type { Trigger } from '@nocobase/plugin-workflow/client-v2';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { Form, type FormInstance } from 'antd';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { DATA_SOURCE_TYPE, POSTGRES_TRIGGER } from '../../constants';
import { postgresDeleteSql } from '../../delete-sql';
import PostgresTriggerConfig, { postgresCollectionOptions } from '../PostgresTriggerConfig';
import { registerPostgresTrigger } from '../postgres-trigger';

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() }));
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const app = createMockClient();
  const manager = app.flowEngine.context.dataSourceManager;
  const fields = [{ name: 'id' }];
  manager.upsertDataSource({ key: 'main', type: DATA_SOURCE_TYPE });
  manager.getDataSource('main').addCollection({ name: 'users', fields, filterTargetKey: 'id' });
  manager.addDataSource({ key: 'other', type: 'postgres', isDBInstance: true });
  manager.getDataSource('other').addCollection({ name: 'orders', fields, filterTargetKey: 'id' });
  manager.addDataSource({ key: 'sales', type: DATA_SOURCE_TYPE, displayName: 'ERP' });
  const sales = manager.getDataSource('sales');
  sales.addCollection({ name: 'orders', fields, filterTargetKey: 'id' });
  sales.addCollection({ name: 'hidden', hidden: true, fields, filterTargetKey: 'id' });
  sales.addCollection({ name: 'query', sql: 'SELECT 1', fields, filterTargetKey: 'id' });
  sales.addCollection({ name: 'missing' });
  sales.addCollection({ name: 'composite', filterTargetKey: ['tenant', 'id'] });
  sales.addCollection({
    name: 'invoices',
    tableName: 'invoice_view',
    title: 'Invoices',
    schema: 'finance',
    view: true,
    filterTargetKey: ['orderId'],
    fields: [{ name: 'orderId', field: 'order_id' }],
  });
  return app;
}

describe('PostgreSQL workflow trigger', () => {
  it('only lists external PostgreSQL tables and views with one record key', () => {
    const app = setup();
    expect(postgresCollectionOptions(app.flowEngine.context.dataSourceManager)).toEqual([
      {
        value: 'sales',
        label: 'ERP',
        children: [
          { value: 'orders', label: 'orders' },
          { value: 'invoices', label: 'Invoices' },
        ],
      },
    ]);
  });

  it('registers an asynchronous trigger only when workflow is available and reuses its collection variables', async () => {
    const { flowEngine } = setup();
    registerPostgresTrigger({ flowEngine, pm: { get: () => undefined } });
    const triggers = new Map<string, Trigger>();
    const registry = { triggers, registerTrigger: (type: string, trigger: Trigger) => triggers.set(type, trigger) };
    registerPostgresTrigger({ flowEngine, pm: { get: (key) => (key === 'workflow' ? registry : undefined) } });
    const trigger = triggers.get(POSTGRES_TRIGGER);
    expect(trigger.sync).toBe(false);
    expect((await trigger.PresetFieldsetLoader()).default).toBe(PostgresTriggerConfig);

    expect(trigger.validate({ collection: 'main:users', mode: 3 })).toBe(false);
    expect(trigger.validate({ collection: 'sales:orders', mode: 4 })).toBe(true);
    expect(trigger.validate({ collection: 'sales:orders', mode: 5 })).toBe(false);
    expect(trigger.validate({ collection: 'main:users', mode: 4 })).toBe(false);
    expect(trigger.validate({ collection: 'other:orders', mode: 4 })).toBe(false);
    expect(trigger.validate({ collection: 'other:orders', mode: 3 })).toBe(false);
    expect(trigger.validate({ collection: 'sales:invoices', mode: 3 })).toBe(false);
    expect(trigger.validate({ collection: 'sales:invoices', mode: 3, sourceTable: 'orders' })).toBe(true);
    expect(trigger.validate({ collection: 'sales:invoices', mode: 4, sourceTable: 'orders' })).toBe(true);
    const config = { collection: 'sales:orders', mode: 3 };
    expect(trigger.validate(config)).toBe(true);
    const useVariables = vi.fn(() => [{ key: 'data' }]);
    triggers.set('collection', { title: '', useVariables, validate: () => true, createDefaultConfig: () => ({}) });
    const { result } = renderHook(() => trigger.useVariables(config));
    expect(useVariables).toHaveBeenCalledWith(config, undefined);
    expect(result.current.map(({ key }) => key)).toEqual(['data', 'operation', 'schema', 'table']);
  });

  it('requires a physical table for a view and generates SQL using its schema and key', async () => {
    const app = setup();
    const submit = vi.fn();
    render(
      <FlowEngineProvider engine={app.flowEngine}>
        <Form onFinish={submit} initialValues={{ config: { collection: 'sales:invoices' } }}>
          <PostgresTriggerConfig />
          <button type="submit">Save</button>
        </Form>
      </FlowEngineProvider>,
    );
    const table = await screen.findByLabelText('Source table');
    expect(screen.getByRole('button', { name: 'Set up notifications' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Specify the source table for this view')).toBeTruthy();
    fireEvent.change(table, { target: { value: ' orders ' } });
    fireEvent.click(await screen.findByText('PostgreSQL setup SQL'));
    const sql = await screen.findByText(/CREATE OR REPLACE TRIGGER/);
    expect(sql.textContent).toContain('"finance"."orders"');
    expect(sql.textContent).toContain("E'order_id'");
    fireEvent.change(screen.getByLabelText('Source key column'), { target: { value: 'id' } });
    fireEvent.click(await screen.findByText('PostgreSQL setup SQL'));
    expect((await screen.findByText(/CREATE OR REPLACE TRIGGER/)).textContent).toContain("E'id'");
    app.apiMock.onPost('dataSources:setupPostgresNotifications').reply(200, { data: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Set up notifications' }));
    const confirm = await screen.findByRole('button', { name: 'Apply setup' });
    expect(app.apiMock.history.post).toHaveLength(0);
    fireEvent.click(confirm);
    expect(await screen.findByText('PostgreSQL notifications are configured.')).toBeTruthy();
    expect(JSON.parse(app.apiMock.history.post[0].data)).toEqual({
      collection: 'sales:invoices',
      sourceTable: 'orders',
      sourceKey: 'id',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith({
        config: { collection: 'sales:invoices', sourceTable: 'orders', sourceKey: 'id', mode: 3 },
      }),
    );
  });

  it('offers separate DELETE setup when creating a workflow and maps the physical view and key', async () => {
    const app = setup();
    const submit = vi.fn();
    const config = { collection: 'sales:invoices', sourceTable: 'orders', sourceKey: 'id' };
    app.apiMock.onPost('dataSources:setupPostgresNotifications').reply(200, { data: {} });
    render(
      <FlowEngineProvider engine={app.flowEngine}>
        <Form initialValues={{ config }} onFinish={submit}>
          <PostgresTriggerConfig />
          <button type="submit">Save</button>
        </Form>
      </FlowEngineProvider>,
    );
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Trigger on/ }));
    fireEvent.click(await screen.findByText('After record deleted'));
    expect(await screen.findByText(/Set up DELETE notifications separately/)).toBeTruthy();
    fireEvent.click(await screen.findByText('PostgreSQL setup SQL'));
    const sql = postgresDeleteSql('finance', 'orders', 'id', ['order_id'], 'invoice_view', 'order_id');
    expect(
      await screen.findByText((_, element) => element.tagName === 'PRE' && element.textContent === sql),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ config: { ...config, mode: 4 } }));
    fireEvent.click(screen.getByRole('button', { name: 'Set up notifications' }));
    expect(await screen.findByText(/temporarily store record data captured before deletion/)).toBeTruthy();
    expect(app.apiMock.history.post).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Apply setup' }));
    expect(await screen.findByText('PostgreSQL notifications are configured.')).toBeTruthy();
    expect(JSON.parse(app.apiMock.history.post[0].data)).toEqual({ ...config, mode: 4 });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Trigger on/ }));
    fireEvent.click(await screen.findByText('After record updated'));
    expect(await screen.findByRole('button', { name: 'Set up notifications' })).toBeTruthy();
  });

  it('keeps the setup dialog open when the server rejects a table setup', async () => {
    const app = setup();
    app.apiMock.onPost('dataSources:setupPostgresNotifications').reply(403, { errors: [{ message: 'Access denied' }] });
    render(
      <FlowEngineProvider engine={app.flowEngine}>
        <Form initialValues={{ config: { collection: 'sales:orders' } }}>
          <PostgresTriggerConfig />
        </Form>
      </FlowEngineProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Set up notifications' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply setup' }));
    expect(await screen.findByText('Access denied')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(JSON.parse(app.apiMock.history.post[0].data)).toEqual({ collection: 'sales:orders' });
  });

  it('reuses native workflow controls for editing and selecting a test record', async () => {
    const app = setup();
    const runtime = await import('@nocobase/plugin-workflow/client-v2');
    const triggers = new Map<string, Trigger>();
    const registry = { triggers, registerTrigger: (type: string, trigger: Trigger) => triggers.set(type, trigger) };
    let testMode = 3;
    vi.spyOn(app.requirejs, 'requirejs').mockImplementation((_modules, resolve) =>
      resolve({
        ...runtime,
        useCurrentWorkflowContext: () => ({ config: { mode: testMode } }),
      }),
    );
    registerPostgresTrigger({
      flowEngine: app.flowEngine,
      pm: { get: (key) => (key === 'workflow' ? registry : undefined) },
    });
    const trigger = triggers.get(POSTGRES_TRIGGER);
    const { default: Editor } = await trigger.FieldsetLoader();
    const form = React.createRef<FormInstance>();
    const config = { collection: 'sales:orders', mode: 2, changed: ['id'], condition: { $and: [] }, appends: [] };
    const { unmount } = render(
      <FlowEngineProvider engine={app.flowEngine}>
        <Form ref={form} initialValues={{ config }}>
          <Editor />
        </Form>
      </FlowEngineProvider>,
    );
    expect(await screen.findByText('After record updated')).toBeTruthy();
    expect(screen.getByText('Changed fields')).toBeTruthy();
    expect(screen.getByText('Only triggers when match conditions')).toBeTruthy();
    expect(screen.getByText('Preload associations')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Trigger on/ }));
    fireEvent.click(await screen.findByText('After record deleted'));
    await waitFor(() => expect(screen.queryByText('Changed fields')).toBeNull());
    expect(screen.queryByText('Only triggers when match conditions')).toBeNull();
    expect(screen.queryByText('Preload associations')).toBeNull();
    expect(form.current.getFieldsValue(true)).toEqual({ config: { collection: 'sales:orders', mode: 4 } });
    unmount();
    const loadRecord = vi.fn(async () => ({ default: () => <span>Record picker</span> }));
    triggers.set('collection', { title: 'Collection', validate: () => true, TriggerFieldsetLoader: loadRecord });
    const { default: Manual } = await trigger.TriggerFieldsetLoader();
    const { rerender } = render(
      <Form>
        <Manual />
      </Form>,
    );
    expect(await screen.findByText('After record added')).toBeTruthy();
    expect(screen.getByText('Record picker')).toBeTruthy();
    expect(loadRecord).toHaveBeenCalledOnce();
    testMode = 4;
    rerender(
      <Form>
        <Manual />
      </Form>,
    );
    expect(await screen.findByText(/simulates a deletion/)).toBeTruthy();
    expect(screen.queryByText('After record added')).toBeNull();
    expect(screen.getByText('Record picker')).toBeTruthy();
  });
});
