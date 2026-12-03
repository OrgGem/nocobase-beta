/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { App } from 'antd';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Dashboard } from '../../shared/Dashboard';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe('Vector dashboard', () => {
  it('renders fetched logs, shows details and disables control for a viewer', async () => {
    const api = {
      request: vi.fn(async ({ url, params }: { url: string; params?: Record<string, unknown> }) => {
        const data = url.endsWith('overview')
          ? {
              vectorHealthy: true,
              metricsAvailable: true,
              metrics: [],
              canControl: false,
              summary: { total: 1, errors: 0 },
              databaseBytes: '1024',
              retentionDays: 7,
            }
          : url.endsWith('logs')
            ? {
                data: [
                  {
                    id: '1',
                    timestamp: '2026-12-03T00:00:00Z',
                    level: 'info',
                    service: 'app1',
                    message: 'sample safe log',
                  },
                ],
                meta: { nextCursor: params?.cursor ? null : '1' },
              }
            : { data: [], meta: {} };
        return { data: url.endsWith('overview') ? { data } : data };
      }),
    };
    render(
      <App>
        <Dashboard api={api} />
      </App>,
    );
    await screen.findByText('sample safe log');
    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'vectorManager:logs',
        method: 'get',
        params: { cursor: '1', limit: 50 },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    await screen.findByText('Log details');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Runtime' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'restart' }).hasAttribute('disabled')).toBe(true));
    expect(api.request).toHaveBeenCalledTimes(6);
  });

  it('submits the confirmed operation as the HTTP body expected by NocoBase', async () => {
    const api = {
      request: vi.fn(async ({ url }: { url: string }) => {
        if (url.endsWith('overview')) {
          return {
            data: {
              data: {
                canControl: true,
                metrics: [],
                summary: { total: 0, errors: 0 },
                databaseBytes: '1024',
              },
            },
          };
        }
        if (url.endsWith('control')) return { data: { data: { status: 'succeeded' } } };
        return { data: { data: [], meta: {} } };
      }),
    };
    render(
      <App>
        <Dashboard api={api} />
      </App>,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Runtime' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'restart' }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'restart' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'vectorManager:control',
        method: 'post',
        data: { operation: 'restart', requestId: expect.stringMatching(/^[a-f\d-]{36}$/i) },
      }),
    );
  });
});
