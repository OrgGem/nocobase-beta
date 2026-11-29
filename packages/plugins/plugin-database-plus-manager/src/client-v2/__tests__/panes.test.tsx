// SPDX-License-Identifier: Apache-2.0

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatCellValue, formatIndexField, unwrapRowsResponse, type CollectionSummary } from '../api/database-plus';
import AggregatePane from '../pages/AggregatePane';
import IndexesPane from '../pages/IndexesPane';
import SqlConsolePane from '../pages/SqlConsolePane';
import StatisticsPane from '../pages/StatisticsPane';

const { request, context } = vi.hoisted(() => {
  const req = vi.fn();
  return { request: req, context: { api: { request: req } } };
});

vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => context }));
vi.mock('../locale', () => ({
  useT: () => (key: string, opts?: Record<string, unknown>) =>
    opts?.limit !== undefined ? key.replace('{{limit}}', String(opts.limit)) : key,
}));

const sampleCollections: CollectionSummary[] = [
  {
    name: 'orders',
    title: 'Orders',
    tableName: 'orders',
    estimatedRowCount: 42,
    primaryKey: 'id',
    isSystem: false,
    fields: [
      {
        name: 'id',
        title: 'ID',
        type: 'integer',
        columnName: 'id',
        isAssociation: false,
        primaryKey: true,
        allowNull: false,
      },
      {
        name: 'amount',
        title: 'Amount',
        type: 'integer',
        columnName: 'amount',
        isAssociation: false,
        primaryKey: false,
        allowNull: false,
      },
      {
        name: 'status',
        title: 'Status',
        type: 'string',
        columnName: 'status',
        isAssociation: false,
        primaryKey: false,
        allowNull: true,
      },
    ],
    columns: [
      { name: 'id', fieldName: 'id', title: 'ID', type: 'integer', primaryKey: true, allowNull: false },
      { name: 'amount', fieldName: 'amount', title: 'Amount', type: 'integer', primaryKey: false, allowNull: false },
      { name: 'status', fieldName: 'status', title: 'Status', type: 'string', primaryKey: false, allowNull: true },
    ],
    associationFields: [{ value: 'customer.name', label: 'Customer → Name (customer.name)', type: 'string' }],
  },
];

beforeEach(() => {
  request.mockReset();
});

describe('database-plus UI helpers and panes', () => {
  it('unwraps dataWrapping envelopes and formats complex cell & index values safely', () => {
    const parsed = unwrapRowsResponse({
      data: {
        data: [{ id: 1, payload: { ok: true }, active: false }],
        meta: { rowCount: 1, limit: 100, truncated: false },
      },
    });
    expect(parsed.rows).toEqual([{ id: 1, payload: { ok: true }, active: false }]);
    expect(parsed.meta).toEqual({ rowCount: 1, limit: 100, truncated: false });
    expect(formatCellValue({ ok: true })).toBe('{"ok":true}');
    expect(formatCellValue(false)).toBe('false');
    expect(formatCellValue(null)).toBe('—');
    expect(formatIndexField({ attribute: 'created_at', order: 'DESC' })).toBe('created_at DESC');
  });

  it('renders SQL Console rows from wrapped responses including JSON and boolean columns', async () => {
    request.mockResolvedValueOnce({
      data: {
        data: [{ id: 1, config: { nested: 'yes' }, enabled: true }],
        meta: { rowCount: 1, limit: 100, truncated: false },
      },
    });

    render(<SqlConsolePane dataSource="main" collections={sampleCollections} />);
    const editor = screen.getByLabelText('SQL query');
    fireEvent.change(editor, { target: { value: 'SELECT * FROM orders;' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run query' }));

    await screen.findByText('{"nested":"yes"}');
    expect(screen.getByText('true')).toBeTruthy();
  });

  it('formats Sequelize index objects and protects primary key indexes in IndexesPane', async () => {
    request.mockResolvedValueOnce({
      data: {
        data: {
          indexes: [
            { name: 'orders_pkey', primary: true, unique: true, fields: [{ attribute: 'id' }] },
            {
              name: 'idx_orders_status',
              primary: false,
              unique: false,
              fields: [{ attribute: 'status', order: 'DESC' }],
            },
          ],
        },
      },
    });

    render(<IndexesPane dataSource="main" collections={sampleCollections} />);
    const select = screen.getByRole('combobox', { name: 'Select a collection' });
    fireEvent.mouseDown(select);
    fireEvent.click(await screen.findByText('Orders (orders)'));

    await screen.findByText('status DESC');
    expect(screen.getByText('Protected')).toBeTruthy();
    expect(screen.queryByText('[object Object]')).toBeNull();
  });

  it('populates field selectors and sends AggregateDimension objects in AggregatePane', async () => {
    request.mockResolvedValueOnce({
      data: {
        data: [{ status: 'paid', total: 350 }],
      },
    });

    render(<AggregatePane dataSource="main" collections={sampleCollections} />);

    const colSelect = screen.getByRole('combobox', { name: 'Select a collection' });
    fireEvent.mouseDown(colSelect);
    fireEvent.click(await screen.findByText('Orders (orders)'));

    const measureSelect = screen.getByRole('combobox', { name: 'Field' });
    fireEvent.mouseDown(measureSelect);
    fireEvent.click(await screen.findByText('* (All rows)'));
    fireEvent.click(screen.getByRole('button', { name: 'Add measure' }));

    const dimSelect = screen.getByRole('combobox', { name: 'Dimension field' });
    fireEvent.mouseDown(dimSelect);
    const dimOptions = await screen.findAllByText('Status (status) — string');
    fireEvent.click(dimOptions[dimOptions.length - 1]);
    fireEvent.click(screen.getByRole('button', { name: 'Add dimension' }));

    await screen.findByText('COUNT(*)');
    await screen.findByText('status');

    fireEvent.click(screen.getByRole('button', { name: 'Run query' }));

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        url: 'databasePlusManager:aggregate',
        method: 'post',
        data: expect.objectContaining({
          collection: 'orders',
          measures: [{ field: '*', aggregation: 'count' }],
          dimensions: [{ field: 'status' }],
        }),
      }),
    );
    await screen.findByText('350');
  });

  it('loads collection details via keyboard-accessible button in StatisticsPane', async () => {
    request.mockResolvedValueOnce({
      data: {
        data: {
          collection: {
            name: 'orders',
            tableName: 'orders',
            tableExists: true,
            estimatedRowCount: 42,
            rowCount: 40,
            primaryKey: 'id',
            autoIncrement: { currentVal: 41 },
            columns: sampleCollections[0].columns,
          },
          views: [{ name: 'v_orders_summary' }],
        },
      },
    });

    render(<StatisticsPane dataSource="main" collections={sampleCollections} views={[{ name: 'v_orders_summary' }]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Orders' }));
    await screen.findByText('Table exists');
    expect(screen.getByText('v_orders_summary')).toBeTruthy();
  });
});
