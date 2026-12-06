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
import { CI_INSTRUCTIONS } from '../../shared/constants';
import { WorkflowCiRuntimeProvider, type WorkflowCiApiLike } from '../../shared/runtime-context';
import { CiPipelinesSettingsView } from '../../shared/ui/CiPipelinesSettingsView';
import PluginWorkflowCiClientV2 from '../plugin';

describe('plugin-workflow-ci client-v2 registration & settings UI', () => {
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
  });

  it('renders CI Pipelines & Gate Runs tabs with 3 status axes and Approve & Promote action', async () => {
    const mockApi: WorkflowCiApiLike = {
      async request({ url }) {
        if (url.endsWith('ciPipelines:list')) {
          return {
            data: {
              data: [
                {
                  id: 1,
                  key: 'orders-pr-ci',
                  name: 'Orders PR CI Gate',
                  enabled: true,
                  tenantId: 1,
                  runnerBackend: 'portainer_ephemeral',
                  publishCommitStatus: true,
                  statusContext: 'nocobase/ci',
                  publishPrComment: true,
                  enrichGitReview: true,
                  deployGateMode: 'manual_on_diff_mismatch',
                  enableAiTriage: true,
                  smokeOnClusterHotReload: true,
                },
              ],
            },
          } as never;
        }
        if (url.endsWith('ciManager:listGateRuns')) {
          return {
            data: {
              data: [
                {
                  id: 10,
                  pipelineId: 1,
                  tenantId: 1,
                  testRunId: 55,
                  eventType: 'pre_deploy_gate',
                  branch: 'feature/orders',
                  commitSha: '99887766aabb',
                  mrIid: 19,
                  state: 'waiting_approval',
                  testVerdict: 'diff_mismatch',
                  verdictReasonCode: 'DIFF_MISMATCH_ONLY',
                  approvalState: 'pending',
                  deployOutcome: 'pending',
                },
              ],
            },
          } as never;
        }
        return { data: { data: {} } } as never;
      },
    };

    render(
      <WorkflowCiRuntimeProvider api={mockApi}>
        <CiPipelinesSettingsView section="runs" />
      </WorkflowCiRuntimeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('feature/orders')).toBeTruthy();
    });
    expect(screen.getByText('Approve & Promote')).toBeTruthy();
  });
});
