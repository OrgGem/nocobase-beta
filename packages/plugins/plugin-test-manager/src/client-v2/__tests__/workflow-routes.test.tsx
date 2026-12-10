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
import { TestManagerRuntimeProvider } from '../../shared/runtime-context';
import type { TestRunRecord } from '../../shared/types';
import { RunDetailDrawer } from '../../shared/ui/RunDetailDrawer';
import { resolveWorkflowCanvasHref, resolveWorkflowExecutionHref } from '../../shared/ui/utils';

type RuntimeWindow = Window & {
  __nocobase_modern_client_prefix__?: string;
  __nocobase_public_path__?: string;
};

describe('plugin-test-manager workflow execution & canvas navigation', () => {
  const win = window as RuntimeWindow;
  const originalPath = window.location.pathname;

  afterEach(() => {
    cleanup();
    delete win.__nocobase_modern_client_prefix__;
    delete win.__nocobase_public_path__;
    window.history.replaceState({}, '', originalPath || '/');
  });

  it('resolves v2 URLs with router basename and legacy v1 URLs otherwise', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/v/';
    window.history.replaceState({}, '', '/v/admin/settings/test-manager/workbench');
    const v2App = { getPublicPath: () => '/v/', router: { getBasename: () => '/v/apps/qa' } };

    expect(resolveWorkflowExecutionHref(77, v2App)).toBe('/v/apps/qa/admin/workflow/executions/77');
    expect(resolveWorkflowCanvasHref(88, v2App)).toBe('/v/apps/qa/admin/workflow/workflows/88');

    win.__nocobase_public_path__ = '/';
    window.history.replaceState({}, '', '/admin/settings/test-manager/workbench');
    const v1App = { getPublicPath: () => '/' };

    expect(resolveWorkflowExecutionHref(77, v1App)).toBe('/admin/settings/workflow/executions/77');
    expect(resolveWorkflowCanvasHref(88, v1App)).toBe('/admin/settings/workflow/workflows/88');
  });

  it('renders RunDetailDrawer workflow and execution links opening new v2 tabs', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/v/';
    window.history.replaceState({}, '', '/v/admin/settings/test-manager/workbench');

    const run: TestRunRecord = {
      id: 12,
      tenantId: 1,
      triggerSource: 'manual',
      stage: 'completed',
      verdict: 'passed',
      workflowId: 500,
      workflowKey: 'tm_runner_demo',
      executionId: 9001,
    };

    render(
      <TestManagerRuntimeProvider
        api={{ request: vi.fn(async () => ({ data: { data: [] } })) }}
        app={{ getPublicPath: () => '/v/', router: { getBasename: () => '/v' } }}
      >
        <RunDetailDrawer run={run} onClose={vi.fn()} onCancelRun={vi.fn()} onRerunFailed={vi.fn()} />
      </TestManagerRuntimeProvider>,
    );

    const workflowLink = screen.getByRole('link', { name: /tm_runner_demo/i });
    expect(workflowLink).toHaveAttribute('href', '/v/admin/workflow/workflows/500');
    expect(workflowLink).toHaveAttribute('target', '_blank');
    expect(workflowLink).toHaveAttribute('rel', 'noopener noreferrer');

    const execLink = screen.getByRole('link', { name: /#9001/i });
    expect(execLink).toHaveAttribute('href', '/v/admin/workflow/executions/9001');
    expect(execLink).toHaveAttribute('target', '_blank');
    expect(execLink).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
