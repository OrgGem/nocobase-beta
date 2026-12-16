/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createMockClient } from '@nocobase/client-v2';
import Workflow from '@nocobase/plugin-workflow/client-v2';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { WORKFLOW_INSTRUCTION_TYPE, WORKFLOW_STAGE_INSTRUCTIONS } from '../../shared/constants';
import { TestManagerRuntimeProvider, type TestManagerApiLike } from '../../shared/runtime-context';
import { TestDiffInspectorView } from '../../shared/ui/TestDiffInspectorView';
import { TestPipelineMonitorView } from '../../shared/ui/TestPipelineMonitorView';
import { TestReportOverviewView } from '../../shared/ui/TestReportOverviewView';
import {
  TestDiffInspectorBlockModel,
  TestPipelineMonitorBlockModel,
  TestReportOverviewBlockModel,
} from '../blocks/TestBlockModels';
import PluginTestManagerClientV2 from '../plugin';

describe('plugin-test-manager client-v2 registration & UI blocks', () => {
  it('registers all 3 FlowModel blocks, workflow instruction, and settings tabs in client-v2', async () => {
    const app = createMockClient();
    await app.pm.add(Workflow, { name: 'workflow' });
    await app.pm.add(PluginTestManagerClientV2, { name: 'plugin-test-manager' });
    const plugin = app.pm.get(PluginTestManagerClientV2);
    await plugin.load();

    expect(app.flowEngine.getModelClass('TestPipelineMonitorBlockModel')).toBe(TestPipelineMonitorBlockModel);
    expect(app.flowEngine.getModelClass('TestReportOverviewBlockModel')).toBe(TestReportOverviewBlockModel);
    expect(app.flowEngine.getModelClass('TestDiffInspectorBlockModel')).toBe(TestDiffInspectorBlockModel);

    const workflow = app.pm.get(Workflow);
    expect(workflow.getInstruction(WORKFLOW_STAGE_INSTRUCTIONS.prepareEnv)).toBeTruthy();
    expect(workflow.getInstruction(WORKFLOW_STAGE_INSTRUCTIONS.dispatchCases)).toBeTruthy();
    expect(workflow.getInstruction(WORKFLOW_STAGE_INSTRUCTIONS.evaluateDiff)).toBeTruthy();
    expect(workflow.getInstruction(WORKFLOW_STAGE_INSTRUCTIONS.submitResults)).toBeTruthy();
    expect(workflow.getInstruction(WORKFLOW_INSTRUCTION_TYPE)).toBeTruthy();

    const sharedMenu = app.pluginSettingsManager.get('test-manager', false);
    expect(sharedMenu?.children?.map((tab) => tab.pageKey)).toEqual(['tenants', 'suites', 'workbench']);
    expect(app.pluginSettingsManager.getPluginSettingsName('plugin-test-manager')).toBe('test-manager.tenants');
  });

  it('renders Pipeline Monitor, Report Overview, and Diff Inspector views with telemetry data', async () => {
    const mockApi: TestManagerApiLike = {
      async request({ url }) {
        if (url.endsWith(':listAccessibleTenants')) {
          return {
            data: {
              data: [
                {
                  id: 1,
                  key: 'qa_alpha',
                  name: 'QA Alpha',
                  enabled: true,
                  isolationMode: 'postgres_schema',
                  postgresSchema: 'test_qa_alpha',
                  schemaInitialized: true,
                  autoRunOnDeploy: true,
                },
              ],
            },
          } as never;
        }
        if (url.endsWith(':getPipelineMonitor')) {
          return {
            data: {
              data: {
                tenant: {
                  id: 1,
                  key: 'qa_alpha',
                  name: 'QA Alpha',
                  enabled: true,
                  isolationMode: 'postgres_schema',
                  postgresSchema: 'test_qa_alpha',
                  schemaInitialized: true,
                  autoRunOnDeploy: true,
                },
                latestPortainerRun: {
                  id: 12,
                  pipelineId: 5,
                  branch: 'staging',
                  commitSha: '9f8e7d6c5b4a',
                  state: 'succeeded',
                  currentStage: 'done',
                  healthy: true,
                },
                latestTestRun: {
                  id: 42,
                  tenantId: 1,
                  triggerSource: 'portainer_deploy',
                  gitBranch: 'staging',
                  gitCommitSha: '9f8e7d6c5b4a',
                  stage: 'completed',
                  verdict: 'diff_mismatch',
                  summaryMetrics: {
                    total: 4,
                    passed: 3,
                    diffMismatch: 1,
                    failed: 0,
                    flaky: 0,
                    skipped: 0,
                    passRate: 75,
                    durationMs: 2100,
                  },
                },
                recentRuns: [],
              },
            },
          } as never;
        }
        if (url.endsWith(':getReportOverview')) {
          return {
            data: {
              data: {
                tenant: {
                  id: 1,
                  key: 'qa_alpha',
                  name: 'QA Alpha',
                  enabled: true,
                  isolationMode: 'postgres_schema',
                  postgresSchema: 'test_qa_alpha',
                  schemaInitialized: true,
                  autoRunOnDeploy: true,
                },
                kpis: {
                  latestPassRate: 75,
                  passRateDelta: -25,
                  totalCasesExecuted: 4,
                  diffMismatchCount: 1,
                  flakyCount: 0,
                  p95DurationMs: 2100,
                  lastRunAt: '2026-12-05T10:00:00Z',
                },
                commitTrend: [
                  {
                    runId: 42,
                    shortSha: '9f8e7d6',
                    branch: 'staging',
                    verdict: 'diff_mismatch',
                    passed: 3,
                    diffMismatch: 1,
                    failed: 0,
                    skipped: 0,
                    durationMs: 2100,
                    createdAt: '2026-12-05T10:00:00Z',
                  },
                ],
                suiteBreakdown: [
                  {
                    suiteId: 1,
                    suiteKey: 'checkout_e2e',
                    suiteName: 'Checkout E2E Suite',
                    kind: 'e2e_ui',
                    runnerMode: 'playwright_portainer',
                    lastStatus: 'diff_mismatch',
                    totalCases: 4,
                    passedCases: 3,
                    failedCases: 0,
                    diffMismatchCases: 1,
                  },
                ],
              },
            },
          } as never;
        }
        if (url.endsWith('testRuns:list')) {
          return {
            data: {
              data: [
                {
                  id: 42,
                  tenantId: 1,
                  triggerSource: 'portainer_deploy',
                  gitCommitSha: '9f8e7d6c5b4a',
                  stage: 'completed',
                  verdict: 'diff_mismatch',
                },
              ],
            },
          } as never;
        }
        if (url.endsWith(':listRunCaseResults')) {
          return {
            data: {
              data: {
                run: { id: 42, tenantId: 1, verdict: 'diff_mismatch', stage: 'completed', triggerSource: 'manual' },
                results: [
                  {
                    id: 101,
                    runId: 42,
                    tenantId: 1,
                    suiteId: 1,
                    caseId: 9,
                    datasetId: 3,
                    caseCode: 'TC-DIFF-01',
                    caseTitle: 'Order database row matches expected total',
                    suiteKind: 'e2e_ui',
                    status: 'diff_mismatch',
                    durationMs: 820,
                    diffReport: {
                      matched: false,
                      mismatchCount: 1,
                      checkedLayers: ['database'],
                      mismatches: [
                        {
                          layer: 'database',
                          path: '$db.orders[0].total',
                          reason: 'value_mismatch',
                          expected: 200,
                          actual: 185,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          } as never;
        }
        return { data: { data: [] } } as never;
      },
    };

    render(
      <TestManagerRuntimeProvider api={mockApi}>
        <TestPipelineMonitorView tenantKey="qa_alpha" autoRefreshSec={0} />
        <TestReportOverviewView tenantKey="qa_alpha" autoRefreshSec={0} />
        <TestDiffInspectorView tenantKey="qa_alpha" />
      </TestManagerRuntimeProvider>,
    );

    await waitFor(() => {
      expect(screen.getAllByText('DIFF MISMATCH').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('Checkout E2E Suite')).toBeTruthy();
    expect(await screen.findByText('$db.orders[0].total')).toBeTruthy();
    expect(screen.getByText('Accept as New Baseline')).toBeTruthy();
  });
});
