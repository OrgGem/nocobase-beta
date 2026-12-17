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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, vi } from 'vitest';
import { CI_INSTRUCTIONS } from '../../shared/constants';
import { WorkflowCiRuntimeProvider, type WorkflowCiApiLike } from '../../shared/runtime-context';
import { CiPipelinesSettingsView } from '../../shared/ui/CiPipelinesSettingsView';
import PluginWorkflowCiClientV2 from '../plugin';

describe('plugin-workflow-ci client-v2 registration & settings UI', () => {
  afterEach(cleanup);

  it('registers all 5 CI workflow instructions and settings tabs in client-v2', async () => {
    const app = createMockClient();
    await app.pm.add(Workflow, { name: 'workflow' });
    await app.pm.add(PluginWorkflowCiClientV2, { name: 'plugin-workflow-ci' });
    const plugin = app.pm.get(PluginWorkflowCiClientV2);
    await plugin.load();

    const workflow = app.pm.get(Workflow);
    expect(workflow.getInstruction(CI_INSTRUCTIONS.dispatchRun)).toBeTruthy();
    expect(workflow.getInstruction(CI_INSTRUCTIONS.aiTriage)).toBeTruthy();
    expect(workflow.getInstruction(CI_INSTRUCTIONS.publishGitFeedback)).toBeTruthy();
    expect(workflow.getInstruction(CI_INSTRUCTIONS.waitApproval)).toBeTruthy();
    expect(workflow.getInstruction(CI_INSTRUCTIONS.promoteDeploy)).toBeTruthy();

    const sharedMenu = app.pluginSettingsManager.get('test-manager', false);
    expect(sharedMenu?.children?.map((tab) => tab.pageKey)).toEqual(['ci-pipelines', 'ci-runs']);
    expect(app.pluginSettingsManager.getPluginSettingsName('plugin-workflow-ci')).toBe('test-manager.ci-pipelines');
  });

  it('merges CI tabs into an existing test-manager settings menu in deterministic sort order with independent ACL', async () => {
    const app = createMockClient();
    app.pluginSettingsManager.addMenuItem({
      key: 'test-manager',
      title: 'QA & CI Quality Center',
      icon: 'ExperimentOutlined',
      showTabs: true,
    });
    app.pluginSettingsManager.addPageTabItem({
      menuKey: 'test-manager',
      key: 'tenants',
      title: 'Tenants',
      sort: 10,
      aclSnippet: 'pm.plugin-test-manager',
      Component: () => <div>Tenants</div>,
    });
    app.pluginSettingsManager.addPageTabItem({
      menuKey: 'test-manager',
      key: 'suites',
      title: 'Suites',
      sort: 20,
      aclSnippet: 'pm.plugin-test-manager',
      Component: () => <div>Suites</div>,
    });
    app.pluginSettingsManager.addPageTabItem({
      menuKey: 'test-manager',
      key: 'workbench',
      title: 'Workbench',
      sort: 30,
      aclSnippet: 'pm.plugin-test-manager',
      Component: () => <div>Workbench</div>,
    });

    await app.pm.add(Workflow, { name: 'workflow' });
    await app.pm.add(PluginWorkflowCiClientV2, { name: 'plugin-workflow-ci' });
    const plugin = app.pm.get(PluginWorkflowCiClientV2);
    await plugin.load();

    const allTabs = app.pluginSettingsManager.get('test-manager', false)?.children?.map((tab) => tab.pageKey);
    expect(allTabs).toEqual(['tenants', 'suites', 'workbench', 'ci-pipelines', 'ci-runs']);

    app.pluginSettingsManager.setAclSnippets(['!pm.plugin-test-manager']);
    const ciOnlyTabs = app.pluginSettingsManager.get('test-manager', true)?.children?.map((tab) => tab.pageKey);
    expect(ciOnlyTabs).toEqual(['ci-pipelines', 'ci-runs']);

    app.pluginSettingsManager.setAclSnippets(['!pm.plugin-workflow-ci']);
    const testOnlyTabs = app.pluginSettingsManager.get('test-manager', true)?.children?.map((tab) => tab.pageKey);
    expect(testOnlyTabs).toEqual(['tenants', 'suites', 'workbench']);
  });

  function renderReview(release = true) {
    const row = {
      id: 10,
      pipelineId: 1,
      tenantId: 2,
      testRunId: 55,
      buildRunId: 86,
      manualTaskId: 123,
      eventType: release ? 'pre_deploy_gate' : 'merge_request',
      branch: 'feature/orders',
      commitSha: '99887766aabb',
      state: 'waiting_approval',
      testVerdict: 'diff_mismatch',
      verdictReasonCode: 'DIFF_MISMATCH_ONLY',
      approvalState: 'pending',
      deployOutcome: release ? 'pending' : 'not_applicable',
      canApprove: true,
      reviewCurrent: true,
      reviewTarget: release ? { stackId: 99, endpointId: 3 } : undefined,
      approvalRecord: { originalDiffHash: 'diff-hash' },
    };
    const submit = vi.fn();
    const mockApi: WorkflowCiApiLike = {
      async request({ url, params, method, data }) {
        if (url === 'ciManager:listGateRuns') {
          const payload = params?.page ? { items: [{ ...row }], total: 1, pendingCount: 1 } : [{ ...row }];
          return { data: { data: payload } } as never;
        }
        if (url === 'testManager:listRunCaseResults') {
          expect(params).toEqual({ runId: 55, onlyProblems: 'true' });
          return {
            data: {
              data: {
                run: {
                  id: 55,
                  tenantId: 2,
                  gitCommitSha: row.commitSha,
                  summaryMetrics: { diffMismatch: 1, flaky: 0, failed: 0 },
                  frozenManifest: {
                    pipelineId: 1,
                    buildRunId: 86,
                    qaStackBinding: { stackId: 50 },
                    datasetBaselineVersions: { 5: 7 },
                    expectedServiceImages: [
                      { serviceName: 'orders', imageRef: 'orders:86', imageConfigId: 'sha256:abc' },
                    ],
                  },
                },
                results: [
                  {
                    caseCode: 'orders.shipping',
                    caseTitle: 'Shipping',
                    datasetId: 5,
                    status: 'diff_mismatch',
                    diffReport: {
                      mismatchCount: 2,
                      mismatches: [
                        { layer: 'output', path: 'fee', expected: 30000, actual: 25000 },
                        { layer: 'database', path: 'orders.total', expected: 61000, actual: 56000 },
                      ],
                    },
                  },
                ],
              },
            },
          } as never;
        }
        if (method === 'post') submit(url, params, data);
        return { data: { data: [] } } as never;
      },
    };
    render(
      <WorkflowCiRuntimeProvider api={mockApi}>
        <CiPipelinesSettingsView section="runs" />
      </WorkflowCiRuntimeProvider>,
    );
    return { row, submit };
  }

  it('reviews the full diff and target before submitting the assigned workflow task', async () => {
    const { submit } = renderReview();
    fireEvent.click(await screen.findByRole('button', { name: /Review/ }));
    const confirm = await screen.findByRole('button', { name: 'Approve & Promote' });
    expect(confirm).toBeDisabled();
    expect(screen.getByText('orders:86')).toBeTruthy();
    expect(screen.getByText('Stack #99')).toBeTruthy();
    expect(screen.getByText('30000')).toBeTruthy();
    expect(screen.getByText('25000')).toBeTruthy();
    expect(screen.getByText('61000')).toBeTruthy();
    expect(screen.getByText('56000')).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /reviewed the changes/ }));
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        'workflowManualTasks:submit',
        { filterByTk: 123 },
        { result: { _: 'ci-approve' } },
      ),
    );
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('does not submit an expired review or promise a deployment for a merge request', async () => {
    const { row, submit } = renderReview(false);
    fireEvent.click(await screen.findByRole('button', { name: /Review/ }));
    const confirm = await screen.findByRole('button', { name: 'Approve baselines only' });
    expect(screen.queryByText('Approve & Promote')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /reviewed the changes/ }));
    row.reviewCurrent = false;
    fireEvent.click(confirm);
    expect(await screen.findByText(/review has changed/)).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
  });
});
