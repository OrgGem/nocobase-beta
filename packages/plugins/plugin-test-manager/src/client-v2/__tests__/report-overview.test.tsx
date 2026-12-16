/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { render, screen } from '@testing-library/react';
import React from 'react';
import { TestManagerRuntimeProvider, type TestManagerApiLike } from '../../shared/runtime-context';
import { TestReportOverviewView } from '../../shared/ui/TestReportOverviewView';

it('reports skipped and flaky cases separately without converting them into failures', async () => {
  const point = { branch: 'main', passed: 0, failed: 0, diffMismatch: 0, skipped: 0, flaky: 0 };
  const report = {
    tenant: { key: 'qa', postgresSchema: 'qa' },
    kpis: { latestPassRate: null, passRateDelta: null, totalCasesExecuted: 0 },
    commitTrend: [
      { ...point, runId: 5, shortSha: 'abcd12', flaky: 1 },
      { ...point, runId: 6, shortSha: 'abcd13', skipped: 1 },
    ],
    suiteBreakdown: [
      {
        suiteId: 2,
        suiteKey: 'api',
        suiteName: 'API checks',
        kind: 'api',
        runnerMode: 'webhook_ingest',
        lastStatus: 'skipped',
        totalCases: 1,
        skippedCases: 1,
        failedCases: 0,
        passedCases: 0,
        flakyCases: 0,
        diffMismatchCases: 0,
      },
    ],
  };
  const api: TestManagerApiLike = {
    async request({ url }) {
      return { data: { data: url.endsWith(':getReportOverview') ? report : [report.tenant] } } as never;
    },
  };
  render(
    <TestManagerRuntimeProvider api={api}>
      <TestReportOverviewView tenantKey="qa" autoRefreshSec={0} />
    </TestManagerRuntimeProvider>,
  );
  expect(await screen.findByRole('img', { name: /#5 .*Passed after retry 1, Failed 0.*Skipped cases 0/ })).toBeTruthy();
  expect(screen.getByRole('img', { name: /#6 .*Passed after retry 0, Failed 0.*Skipped cases 1/ })).toBeTruthy();
  expect(screen.getByRole('row', { name: /API checks.*No cases executed.*Skipped cases 1/ })).toBeTruthy();
  expect(screen.getByText('Executed cases 0')).toBeTruthy();
  expect(screen.queryByText(/percentage points vs previous run/)).toBeNull();
});
