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

describe('Vector dashboard (direct monitoring)', () => {
  it('renders logs, cursor pagination, log details, partial metrics warning, and omits container lifecycle controls', async () => {
    const api = {
      request: vi.fn(async ({ url, params }: { url: string; params?: Record<string, unknown> }) => {
        if (url === 'vectorManager:overview') {
          return {
            data: {
              data: {
                configured: true,
                reachable: true,
                vectorHealthy: true,
                metricsAvailable: false,
                metrics: [],
                summary: { total: 1, errors: 0, latest: '2026-12-04T00:00:00Z' },
                logBytes: '1048576',
                retentionDays: 7,
              },
            },
          };
        }
        if (url === 'vectorManager:logs') {
          return {
            data: {
              data: [
                {
                  id: '10',
                  timestamp: '2026-12-04T00:00:00Z',
                  received_at: '2026-12-04T00:00:01Z',
                  container: 'app1',
                  level: 'info',
                  service: 'app1',
                  stream: 'stdout',
                  message: 'sample safe log',
                  metadata: {},
                },
              ],
              meta: { nextCursor: params?.cursor ? null : '10' },
            },
          };
        }
        return { data: { data: [], meta: {} } };
      }),
    };

    render(
      <App>
        <Dashboard api={api} />
      </App>,
    );

    await screen.findByText('sample safe log');
    await screen.findByText('Metrics endpoint unavailable');

    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'vectorManager:logs',
        method: 'get',
        params: { cursor: '10', limit: 50 },
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    await screen.findByText('Log details');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('tab', { name: 'Runtime' }));
    await screen.findByText('Reachable');
    expect(screen.queryByRole('button', { name: 'restart' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'stop' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'start' })).toBeNull();
  });

  it('shows setup prompt on unconfigured legacy upgrade and unreachable alert when Vector is offline while keeping logs visible', async () => {
    let configured = false;
    const api = {
      request: vi.fn(async ({ url }: { url: string }) => {
        if (url === 'vectorManager:overview') {
          return {
            data: {
              data: {
                configured,
                reachable: false,
                vectorHealthy: false,
                metricsAvailable: false,
                metrics: [],
                summary: { total: 5, errors: 1, latest: '2026-12-04T00:00:00Z' },
                logBytes: '2048',
                retentionDays: 7,
              },
            },
          };
        }
        if (url === 'vectorManager:logs') {
          return {
            data: {
              data: [
                {
                  id: '5',
                  timestamp: '2026-12-04T00:00:00Z',
                  received_at: '2026-12-04T00:00:00Z',
                  container: 'app1',
                  service: 'app1',
                  level: 'error',
                  stream: 'stderr',
                  message: 'historical error while offline',
                  metadata: {},
                },
              ],
              meta: { nextCursor: null },
            },
          };
        }
        return { data: { data: [], meta: {} } };
      }),
    };

    render(
      <App>
        <Dashboard api={api} />
      </App>,
    );

    await screen.findByText('Vector connection is not configured');
    await screen.findByText('historical error while offline');

    configured = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('Vector is unreachable');
    await screen.findByText('historical error while offline');
  });

  it('displays multi-environment fleet status and agent tags across multiple Vector agents', async () => {
    const api = {
      request: vi.fn(async ({ url }: { url: string }) => {
        if (url === 'vectorManager:overview') {
          return {
            data: {
              data: {
                configured: true,
                reachable: true,
                vectorHealthy: true,
                metricsAvailable: true,
                metrics: [],
                summary: { total: 2, errors: 0, latest: '2026-12-04T00:00:00Z' },
                logBytes: '4096',
                retentionDays: 14,
                environments: ['production', 'staging'],
                connections: [
                  {
                    id: 'prod-01',
                    name: 'Prod Server 01',
                    environment: 'production',
                    mode: 'direct',
                    enabled: true,
                    configured: true,
                    syncStatus: 'synced',
                    publishedRevision: 4,
                    lastHeartbeatAt: '2026-12-04T00:00:00Z',
                    lastIngestAt: '2026-12-04T00:00:00Z',
                  },
                  {
                    id: 'stg-01',
                    name: 'Staging App X',
                    environment: 'staging',
                    mode: 'outbound',
                    enabled: true,
                    configured: true,
                    syncStatus: 'pending',
                    publishedRevision: 2,
                    lastHeartbeatAt: null,
                    lastIngestAt: null,
                  },
                ],
              },
            },
          };
        }
        if (url === 'vectorManager:logs') {
          return {
            data: {
              data: [
                {
                  id: '99',
                  connection_id: 'stg-01',
                  environment: 'staging',
                  timestamp: '2026-12-04T00:00:00Z',
                  received_at: '2026-12-04T00:00:01Z',
                  container: 'app-x',
                  service: 'app-x',
                  level: 'warn',
                  stream: 'stdout',
                  message: 'staging payment retry',
                  metadata: {},
                },
              ],
              meta: { nextCursor: null },
            },
          };
        }
        return { data: { data: [], meta: {} } };
      }),
    };

    render(
      <App>
        <Dashboard api={api} />
      </App>,
    );

    await screen.findByText('staging payment retry');
    await screen.findByText('stg-01');

    fireEvent.click(screen.getByRole('tab', { name: 'Runtime' }));
    await screen.findByText('Prod Server 01 (prod-01)');
    await screen.findByText('Staging App X (stg-01)');
    await screen.findByText('sync.synced');
  });
});
