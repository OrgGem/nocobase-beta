/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Doctor } from '../Doctor';

const app = { apiClient: { request: vi.fn() }, i18n: { t: (key: string) => key } };
vi.mock('@nocobase/client-v2', () => ({ useApp: () => app }));

describe('Doctor runner report', () => {
  it('shows incomplete queue evidence without a warning', async () => {
    const nodes = [{ nodeId: 'one', hostname: 'app1', state: 'unverified' }];
    app.apiClient.request.mockResolvedValue({
      data: {
        run: {
          report: {
            queueDiagnostics: {
              coverage: { processes: [{ process: 'file-search:index', state: 'unverified', nodes }] },
            },
          },
        },
      },
    });
    render(<Doctor />);
    const row = await screen.findByRole('row', { name: /file-search:index/ });
    expect(within(row).getByText('Unverified')).toBeTruthy();
    expect(within(row).getByText(/app1/)).toBeTruthy();
    expect(screen.queryByText('Findings')).toBeNull();
  });
  it('shows connectivity separately from execution history and handles mixed-version nodes', async () => {
    app.apiClient.request.mockResolvedValue({
      data: {
        run: {
          report: {
            runnerDiagnostics: {
              nodes: [
                {
                  nodeId: 'app1',
                  hostname: 'http-node',
                  runner: {
                    connection: 'Broker reachable',
                    tokenConfigured: false,
                    features: ['Orchestrator Code Mode'],
                  },
                },
                { nodeId: 'app2', hostname: 'old-node' },
              ],
              history: [{ feature: 'Orchestrator Code Mode', status: 'No success recorded' }],
            },
          },
        },
      },
    });
    render(<Doctor />);
    const node = await screen.findByRole('row', { name: /http-node/ });
    expect(within(node).getByText('Broker reachable')).toBeTruthy();
    expect(within(node).getByText('Missing')).toBeTruthy();
    expect(within(screen.getByRole('row', { name: /old-node/ })).getByText('Unknown')).toBeTruthy();
    expect(screen.getByText('No success recorded')).toBeTruthy();
  });

  it('still renders a stored report created before shared runner diagnostics', async () => {
    app.apiClient.request.mockResolvedValue({ data: { run: { report: { runId: 'old' } } } });
    render(<Doctor />);
    await screen.findByText('Node Log Distribution');
    expect(screen.queryByText('Shared AI Sandbox runner')).toBeNull();
  });

  it('shows legacy stack-based queue coverage as unverified', async () => {
    app.apiClient.request.mockResolvedValue({
      data: {
        run: {
          report: {
            queueDiagnostics: { coverage: { required: ['workflow:process'], missing: ['workflow:process'] } },
            recommendations: [
              { code: 'worker_process_coverage_missing', level: 'warning', message: 'Old stack finding' },
            ],
          },
        },
      },
    });
    render(<Doctor />);
    const row = await screen.findByRole('row', { name: /workflow:process/ });
    expect(within(row).getByText('Unverified')).toBeTruthy();
    expect(screen.queryByText('Findings')).toBeNull();
  });
});
