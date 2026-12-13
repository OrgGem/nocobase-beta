/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { resolveWorkflowExecutionHref } from '../workflowRoutes';

type RuntimeWindow = Window & {
  __nocobase_modern_client_prefix__?: string;
  __nocobase_public_path__?: string;
};

describe('plugin-workflow-portainer workflowRoutes', () => {
  const win = window as RuntimeWindow;
  const originalPath = window.location.pathname;

  afterEach(() => {
    delete win.__nocobase_modern_client_prefix__;
    delete win.__nocobase_public_path__;
    window.history.replaceState({}, '', originalPath || '/');
  });

  it('resolves v2 execution URL when running in modern runtime', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/v/';
    window.history.replaceState({}, '', '/v/admin/settings/workflow-portainer/git-pipelines');
    const app = { getPublicPath: () => '/v/', router: { getBasename: () => '/v' } };

    expect(resolveWorkflowExecutionHref(987, app)).toBe('/v/admin/workflow/executions/987');
  });

  it('resolves v2 execution URL under custom public path and sub-app basename', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/nocobase/v/';
    window.history.replaceState({}, '', '/nocobase/v/apps/ops/admin/settings/workflow-portainer/git-pipelines');
    const app = { getPublicPath: () => '/nocobase/v/', router: { getBasename: () => '/nocobase/v/apps/ops' } };

    expect(resolveWorkflowExecutionHref(987, app)).toBe('/nocobase/v/apps/ops/admin/workflow/executions/987');
  });

  it('resolves legacy v1 execution URL when running in legacy runtime', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/';
    window.history.replaceState({}, '', '/admin/settings/workflow-portainer');
    const app = { getPublicPath: () => '/' };

    expect(resolveWorkflowExecutionHref(987, app)).toBe('/admin/settings/workflow/executions/987');
  });

  it('preserves v1 sub-app basename and ignores bare root basename in v2 modern runtime', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/';
    window.history.replaceState({}, '', '/apps/ops/admin/settings/ci-deployment/git-pipelines');
    const v1SubApp = { getPublicPath: () => '/', router: { getBasename: () => '/apps/ops' } };
    expect(resolveWorkflowExecutionHref(987, v1SubApp)).toBe('/apps/ops/admin/settings/workflow/executions/987');

    win.__nocobase_public_path__ = '/v/';
    window.history.replaceState({}, '', '/v/admin/settings/ci-deployment/git-pipelines');
    const v2BareBasenameApp = { getPublicPath: () => '/v/', router: { getBasename: () => '/' } };
    expect(resolveWorkflowExecutionHref(987, v2BareBasenameApp)).toBe('/v/admin/workflow/executions/987');
  });
});
