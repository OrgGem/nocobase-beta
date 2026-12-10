/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowCiRuntimeProvider } from '../../shared/runtime-context';
import { CiPipelinesSettingsView } from '../../shared/ui/CiPipelinesSettingsView';
import { resolveWorkflowExecutionHref } from '../../shared/ui/workflowRoutes';

type RuntimeWindow = Window & {
  __nocobase_modern_client_prefix__?: string;
  __nocobase_public_path__?: string;
};

describe('plugin-workflow-ci workflow execution navigation', () => {
  const win = window as RuntimeWindow;
  const originalPath = window.location.pathname;

  afterEach(() => {
    cleanup();
    delete win.__nocobase_modern_client_prefix__;
    delete win.__nocobase_public_path__;
    window.history.replaceState({}, '', originalPath || '/');
  });

  it('resolves v2 execution URLs under modern runtime and v1 URLs under legacy runtime', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/v/';
    window.history.replaceState({}, '', '/v/admin/settings/test-manager/ci-runs');

    expect(resolveWorkflowExecutionHref(321, { getPublicPath: () => '/v/', router: { getBasename: () => '/v' } })).toBe(
      '/v/admin/workflow/executions/321',
    );

    win.__nocobase_public_path__ = '/';
    window.history.replaceState({}, '', '/admin/settings/test-manager/ci-runs');

    expect(resolveWorkflowExecutionHref(321, { getPublicPath: () => '/' })).toBe(
      '/admin/settings/workflow/executions/321',
    );
  });

  it('renders CI gate run execution links opening a new v2 tab', async () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/v/';
    window.history.replaceState({}, '', '/v/admin/settings/test-manager/ci-runs');

    const api = {
      request: vi.fn(async ({ url }: { url: string }) => {
        if (url === 'ciManager:listGateRuns') {
          return {
            data: {
              data: [
                {
                  id: 10,
                  pipelineId: 1,
                  tenantId: 2,
                  eventType: 'push',
                  branch: 'main',
                  commitSha: '1234567890abcdef',
                  state: 'succeeded',
                  executionId: 4567,
                },
              ],
            },
          };
        }
        return { data: { data: [] } };
      }),
    };

    render(
      <WorkflowCiRuntimeProvider api={api} app={{ getPublicPath: () => '/v/', router: { getBasename: () => '/v' } }}>
        <CiPipelinesSettingsView section="runs" />
      </WorkflowCiRuntimeProvider>,
    );

    const link = await screen.findByRole('link', { name: /Execution #4567/i });
    expect(link).toHaveAttribute('href', '/v/admin/workflow/executions/4567');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
