/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { TestManagerRuntimeProvider, type TestManagerHttpRequestConfig } from '../../shared/runtime-context';
import { CatalogSection } from '../../shared/ui/settings/CatalogSection';
import { TestManagerSettingsView } from '../../shared/ui/TestManagerSettingsView';
import { EMPTY_INTEGRATIONS } from '../../shared/ui/utils';
import type { TestTenantRecord } from '../../shared/types';

const tenant: TestTenantRecord = {
  id: 7,
  key: 'qa_orders',
  name: 'QA Orders',
  enabled: true,
  isolationMode: 'postgres_schema',
  postgresSchema: 'test_qa_orders',
  schemaInitialized: false,
  autoRunOnDeploy: true,
};

function createApi(overrides: Record<string, unknown> = {}) {
  const calls: TestManagerHttpRequestConfig[] = [];
  const api = {
    calls,
    async request(config: TestManagerHttpRequestConfig) {
      calls.push(config);
      const match = Object.keys(overrides).find((suffix) => config.url.endsWith(suffix));
      return { data: { data: match ? overrides[match] : [] } } as never;
    },
  };
  return api;
}

describe('plugin-test-manager settings UI', () => {
  it('shows tenant readiness and opens the detail drawer with the setup checklist', async () => {
    const api = createApi({ 'testTenants:list': [tenant] });
    render(
      <TestManagerRuntimeProvider api={api}>
        <TestManagerSettingsView section="tenants" />
      </TestManagerRuntimeProvider>,
    );

    await waitFor(() => expect(screen.getByText('QA Orders')).toBeTruthy());
    expect(screen.getByText('Needs schema init')).toBeTruthy();

    fireEvent.click(screen.getByText('QA Orders'));
    await waitFor(() => expect(screen.getByText('Setup checklist')).toBeTruthy());
    expect(screen.getByText('PostgreSQL schema initialized')).toBeTruthy();
    expect(screen.getByText('Runner connector configured')).toBeTruthy();
  });

  it('shows onboarding when there is no tenant and opens the creation wizard', async () => {
    const api = createApi();
    render(
      <TestManagerRuntimeProvider api={api}>
        <TestManagerSettingsView section="tenants" />
      </TestManagerRuntimeProvider>,
    );

    await waitFor(() => expect(screen.getByText('Set up your first test tenant')).toBeTruthy());
    fireEvent.click(screen.getAllByText('Create Tenant')[0]);
    await waitFor(() => expect(screen.getByText('Step 1 of 4')).toBeTruthy());
    expect(screen.getByText('Automation & Access')).toBeTruthy();
  });

  it('lists cases with suite and dataset names and runs a single case', async () => {
    const api = createApi({
      'testSuites:list': [
        {
          id: 1,
          tenantId: 7,
          key: 'orders_api',
          name: 'Orders API',
          kind: 'api',
          runnerMode: 'workflow_dispatch',
          enabled: true,
        },
      ],
      'testDatasets:list': [{ id: 3, tenantId: 7, name: 'Golden Order', baselineVersion: 2 }],
      'testCases:list': [
        {
          id: 11,
          tenantId: 7,
          suiteId: 1,
          datasetId: 3,
          code: 'TC-ORD-01',
          title: 'Create order',
          httpMethod: 'POST',
          endpointPath: '/api/orders:create',
          enabled: true,
        },
      ],
      'testManager:previewRun': {
        suiteCount: 1,
        caseCount: 1,
        scopeDigest: 'orders-only',
        suites: [{ id: 1, name: 'Orders API', key: 'orders_api', runnerMode: 'workflow_dispatch', caseCount: 1 }],
      },
      'testManager:triggerRun': { id: 99 },
    });
    render(
      <TestManagerRuntimeProvider api={api}>
        <CatalogSection tenant={tenant} integrations={EMPTY_INTEGRATIONS} />
      </TestManagerRuntimeProvider>,
    );

    await waitFor(() => expect(screen.getByText('TC-ORD-01')).toBeTruthy());
    expect(screen.getByText('Orders API')).toBeTruthy();
    expect(screen.getByText('Golden Order')).toBeTruthy();
    expect(screen.getByText('POST /api/orders:create')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Run this case' }));
    const confirm = await screen.findByRole('button', { name: 'Run 1 case' });
    expect(api.calls.some((c) => c.url === 'testManager:triggerRun')).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => {
      const run = api.calls.find((c) => c.url === 'testManager:triggerRun');
      expect(run?.data).toEqual({ tenantId: 7, suiteId: 1, onlyCaseIds: [11], scopeDigest: 'orders-only' });
    });
    expect(await screen.findByRole('link', { name: 'Open run' })).toHaveAttribute(
      'href',
      '/admin/settings/test-manager/workbench?tenantId=7&testRunId=99',
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Case/i }));
    await waitFor(() => expect(screen.getByText('Case Code')).toBeTruthy());
    expect(document.querySelector('.ant-drawer-content-wrapper')).toBeTruthy();
  });
});
