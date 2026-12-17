/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { TestManagerRuntimeProvider, type TestManagerHttpRequestConfig } from '../../shared/runtime-context';
import type { TestTenantRecord } from '../../shared/types';
import { RunPreviewModal } from '../../shared/ui/RunPreviewModal';
import { CatalogSection } from '../../shared/ui/settings/CatalogSection';
import { TestManagerSettingsView } from '../../shared/ui/TestManagerSettingsView';
import { EMPTY_INTEGRATIONS } from '../../shared/ui/utils';

const tenant: TestTenantRecord = {
  id: 7,
  key: 'orders',
  name: 'Orders',
  enabled: true,
  isolationMode: 'postgres_schema',
  postgresSchema: 'orders',
  schemaInitialized: true,
  autoRunOnDeploy: true,
};
const run = {
  id: 418,
  tenantId: 7,
  triggerSource: 'ci_gate',
  gitBranch: 'main',
  gitCommitSha: 'b0000b',
  stage: 'completed',
  verdict: 'diff_mismatch',
  verdictReasonCode: 'DIFF_MISMATCH_ONLY',
  frozenManifest: { pipelineId: 3, buildRunId: 86, datasetBaselineVersions: { 1: 7, 2: 6 } },
};
const cases = ['shipping', 'billing'].map((name, index) => ({
  id: index + 1,
  tenantId: 7,
  runId: 418,
  suiteId: 1,
  caseId: index + 1,
  datasetId: index + 1,
  caseCode: name,
  caseTitle: `check ${name}`,
  status: 'diff_mismatch',
  enabled: true,
  diffReport: {
    mismatchCount: 1,
    matched: false,
    checkedLayers: ['output'],
    mismatches: [{ path: `orders.${name}`, layer: 'output', reason: 'value_mismatch', expected: 30, actual: 25 }],
  },
}));

function apiFor(data: Record<string, unknown>) {
  const calls: TestManagerHttpRequestConfig[] = [];
  return {
    calls,
    async request(config: TestManagerHttpRequestConfig) {
      calls.push(config);
      const result = data[config.url];
      if (result instanceof Error) throw result;
      return { data: { data: result ?? [] } } as never;
    },
  };
}

describe('Test Manager workbench', () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, '', '/');
  });

  it('opens exactly the linked run, links back to CI, keeps CI approval out of the inspector, and clears filtered details', async () => {
    window.history.replaceState({}, '', '/v/admin/settings/test-manager/workbench?testRunId=418&tenantId=7');
    const api = apiFor({
      'testManager:listAccessibleTenants': [{ ...tenant, id: 1, key: 'other', name: 'Other' }, tenant],
      'testManager:getPipelineMonitor': { tenant, recentRuns: [] },
      'testRuns:list': [{ ...run, id: 419, verdict: 'passed', verdictReasonCode: 'FLAKY_RECOVERED' }],
      'testRuns:get': run,
      'testManager:listRunCaseResults': { run, results: cases },
      'ciManager:listGateRuns': [
        {
          id: 8,
          pipelineId: 3,
          tenantId: 7,
          testRunId: 418,
          canApprove: true,
          approvalState: 'pending',
          deployOutcome: 'pending',
        },
      ],
    });
    render(
      <TestManagerRuntimeProvider api={api} app={{ router: { getBasename: () => '/v' } }}>
        <TestManagerSettingsView section="workbench" />
      </TestManagerRuntimeProvider>,
    );
    expect(await screen.findByText('orders.shipping')).toBeTruthy();
    expect(screen.getByText('FLAKY')).toBeTruthy();
    expect(screen.getAllByRole('combobox', { name: 'Select Tenant' })).toHaveLength(1);
    expect(screen.queryByText('Approve run baselines')).toBeNull();
    expect(screen.queryByText('Accept as New Baseline')).toBeNull();
    expect(await screen.findByRole('link', { name: 'Review in CI Gate' })).toHaveAttribute(
      'href',
      '/v/admin/settings/test-manager/ci-runs?testRunId=418&pipelineId=3&gateRunId=8',
    );
    fireEvent.change(screen.getByPlaceholderText('Search cases'), { target: { value: 'billing' } });
    expect(screen.queryByText('orders.shipping')).toBeNull();
    expect(screen.getByText('orders.billing')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Search cases'), { target: { value: 'absent' } });
    expect(screen.queryByText('orders.billing')).toBeNull();
    expect(
      api.calls.filter(({ url }) => url.endsWith(':listRunCaseResults')).every(({ params }) => params?.runId === 418),
    ).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Run ID, SHA, branch or commit'), { target: { value: 'abc' } });
    expect(screen.queryByText('Run #418')).toBeNull();
  });

  it('does not queue a smoke run with no eligible cases', async () => {
    const api = apiFor({ 'testManager:previewRun': { suiteCount: 0, caseCount: 0, scopeDigest: 'empty', suites: [] } });
    render(
      <TestManagerRuntimeProvider api={api}>
        <RunPreviewModal
          tenant={tenant}
          scope={{ smokeOnly: true }}
          onClose={() => undefined}
          onQueued={() => undefined}
        />
      </TestManagerRuntimeProvider>,
    );
    expect(await screen.findByText(/No enabled smoke cases/)).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Run 0 cases' });
    expect(start).toBeDisabled();
    fireEvent.click(start);
    expect(api.calls.map(({ url }) => url)).toEqual(['testManager:previewRun']);
  });

  it('keeps selected cases after a stale preview and does not allow silent resubmission', async () => {
    const api = apiFor({
      'testSuites:list': [{ id: 1, tenantId: 7, key: 'suite', name: 'Suite 1', enabled: true }],
      'testCases:list': [{ ...cases[0], code: 'T-1', title: 'First' }],
      'testManager:previewRun': {
        suiteCount: 1,
        caseCount: 1,
        scopeDigest: 'stale',
        suites: [{ id: 1, name: 'Suite 1', caseCount: 1 }],
      },
      'testManager:triggerRun': new Error('Catalog changed'),
    });
    render(
      <TestManagerRuntimeProvider api={api}>
        <CatalogSection tenant={tenant} integrations={EMPTY_INTEGRATIONS} />
      </TestManagerRuntimeProvider>,
    );
    await screen.findByText('T-1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'T-1' }));
    fireEvent.click(await screen.findByRole('button', { name: /Run 1 selected/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Run 1 case' }));
    expect(await screen.findByText('Catalog changed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run 1 case' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Run 1 selected/ })).toBeTruthy());
  });
});
