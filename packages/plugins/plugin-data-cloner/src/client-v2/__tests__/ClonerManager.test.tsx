// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClonerManager } from '../ClonerManager';

const mocks = vi.hoisted(() => {
  const request = vi.fn();
  return {
    request,
    apiClient: { request },
  };
});

vi.mock('@nocobase/client-v2', () => ({
  useApp: () => ({
    apiClient: mocks.apiClient,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      values ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values[name])) : key,
  }),
}));

describe('ClonerManager & ProgressMonitor UI', () => {
  beforeEach(() => {
    mocks.request.mockReset();
    mocks.request.mockImplementation(async (config: { url: string }) => {
      if (config.url === 'clone_tasks:list') {
        return {
          data: {
            data: [
              {
                id: 7,
                source_datasource_key: 'mssql_src',
                target_datasource_key: 'mssql_dst',
                status: 'paused',
                chunk_size: 500,
                total_tables: 2,
                completed_tables: 1,
                execution_id: 55,
              },
            ],
          },
        };
      }
      if (config.url === 'dataSources:list') {
        return {
          data: {
            data: [
              { key: 'mssql_src', displayName: 'Source MSSQL' },
              { key: 'mssql_dst', displayName: 'Target MSSQL' },
            ],
          },
        };
      }
      if (config.url === 'clone_task_tables:list') {
        return {
          data: {
            data: [
              {
                id: 101,
                task_id: 7,
                table_name: 'orders',
                sort_column: 'id',
                last_sync_value: '250',
                status: 'completed',
                total_records: 250,
                cloned_records: 250,
                error_message: null,
              },
            ],
          },
        };
      }
      if (config.url === 'dataCloner:start') {
        return { data: { data: { taskId: 7, mode: 'workflow', runId: 12 } } };
      }
      return { data: { data: {} } };
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders task list with Workflow Execution tag, queues task via workflow, and opens ProgressMonitor', async () => {
    render(<ClonerManager />);

    expect(await screen.findByText('mssql_src')).toBeTruthy();
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByText('#55')).toBeTruthy();

    const startBtn = screen.getByRole('button', { name: 'Start / Resume #7' });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith({
        url: 'dataCloner:start',
        method: 'post',
        data: { taskId: 7, chunkSize: 500 },
      });
    });

    const monitorBtn = screen.getByRole('button', { name: 'Monitor #7' });
    fireEvent.click(monitorBtn);

    expect(await screen.findByText('Task #7 Progress Details')).toBeTruthy();
    expect(await screen.findByText('orders')).toBeTruthy();
    expect(screen.getByText('250 / 250')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Data Cloner Management')).toBeTruthy();
  });
});
