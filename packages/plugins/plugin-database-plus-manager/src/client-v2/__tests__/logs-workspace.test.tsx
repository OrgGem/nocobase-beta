// SPDX-License-Identifier: Apache-2.0

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DatabasePlusPage from '../pages/DatabasePlusPage';

const { request, context } = vi.hoisted(() => {
  const req = vi.fn();
  return { request: req, context: { api: { request: req } } };
});

vi.mock('@nocobase/flow-engine', () => ({ useFlowContext: () => context }));
vi.mock('../locale', () => ({
  useT: () => (key: string) => key,
}));

beforeEach(() => {
  request.mockReset();
});

describe('DatabasePlusPage shared DataSource selector and Logs & Audit workspace', () => {
  it('switches to Logs & Audit using the shared DataSource selector and jumps 1-click from Slow SQL to SQL Console', async () => {
    request.mockImplementation(async ({ url }: { url: string }) => {
      if (url === 'databasePlusManager:statistics') {
        return {
          data: {
            data: {
              collections: [
                {
                  name: 'orders',
                  title: 'Orders',
                  tableName: 'orders',
                  estimatedRowCount: 10,
                  fields: [],
                  columns: [],
                  associationFields: [],
                },
              ],
              views: [],
              dataSources: [
                { key: 'main', displayName: 'Main', dialect: 'postgres', isSql: true },
                { key: 'erp_mssql', displayName: 'ERP MSSQL', dialect: 'mssql', isSql: true },
              ],
              isSql: true,
            },
          },
        };
      }
      if (url === 'databasePlusManager:getSettings') {
        return { data: { data: { paginationMode: 'offset', defaultLimit: 50, collectionModes: {} } } };
      }
      if (url === 'databasePlusManager:logsDashboard') {
        return {
          data: {
            data: {
              dataSourceKey: 'main',
              summary: {
                totalLogFiles: 4,
                totalDiskBytes: 2048,
                totalDiskFormatted: '2 KB',
                todayAuditCount: 12,
                todayErrorCount: 1,
                todayAlertCount: 0,
                todaySlowCount: 1,
                totalAuditCount: 12,
              },
              trend: [{ date: '12/1', requests: 12, errors: 1, audits: 12 }],
              categoryStats: [{ name: 'SQL', value: 2048, formatted: '2 KB' }],
              topSlowQueries: [
                {
                  dataSourceKey: 'erp_mssql',
                  dialect: 'mssql',
                  collectionName: 'orders',
                  sqlText: 'SELECT id, amount FROM orders WHERE amount > 100',
                  durationMs: 1420,
                  thresholdMs: 500,
                  createdAt: '2026-12-01T00:00:00.000Z',
                },
              ],
              topUsers: [{ username: 'admin', count: 12 }],
              topCollections: [{ collection: 'orders', dataSourceKey: 'erp_mssql', count: 12 }],
            },
          },
        };
      }
      return { data: { data: {} } };
    });

    render(<DatabasePlusPage />);

    await screen.findByText('Database Tools');
    fireEvent.click(screen.getByText('Logs & Audit'));

    await screen.findByText('Top slow queries');
    expect(screen.getByText('1420 ms')).toBeTruthy();

    // Click 1-click "SQL Console" button on the Slow Query row from erp_mssql
    const sqlButtons = screen.getAllByRole('button', { name: /SQL Console/i });
    fireEvent.click(sqlButtons[0]);

    await waitFor(() => {
      const editor = screen.getByLabelText('SQL query') as HTMLTextAreaElement;
      expect(editor.value).toBe('SELECT id, amount FROM orders WHERE amount > 100');
    });
  });
});
