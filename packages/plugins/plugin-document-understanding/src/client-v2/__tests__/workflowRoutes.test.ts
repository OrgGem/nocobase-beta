// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'vitest';
import { resolveWorkflowHref } from '../workflowRoutes';

type RuntimeWindow = Window & {
  __nocobase_modern_client_prefix__?: string;
  __nocobase_public_path__?: string;
};

describe('plugin-document-understanding workflowRoutes', () => {
  const win = window as RuntimeWindow;
  const originalPath = window.location.pathname;

  afterEach(() => {
    delete win.__nocobase_modern_client_prefix__;
    delete win.__nocobase_public_path__;
    window.history.replaceState({}, '', originalPath || '/');
  });

  it('resolves v2 execution and workflow URLs under default /v/ prefix', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/v/';
    window.history.replaceState({}, '', '/v/admin/settings/document-understanding');
    const app = { getPublicPath: () => '/v/', router: { getBasename: () => '/v' } };

    expect(resolveWorkflowHref('execution', 101, app)).toBe('/v/admin/workflow/executions/101');
    expect(resolveWorkflowHref('workflow', 202, app)).toBe('/v/admin/workflow/workflows/202');
  });

  it('resolves v2 execution URLs under custom publicPath and sub-app basename', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/nocobase/v/';
    window.history.replaceState({}, '', '/nocobase/v/apps/demo/admin/du');
    const app = { getPublicPath: () => '/nocobase/v/', router: { getBasename: () => '/nocobase/v/apps/demo' } };

    expect(resolveWorkflowHref('execution', 303, app)).toBe('/nocobase/v/apps/demo/admin/workflow/executions/303');
  });

  it('resolves legacy v1 URLs when running outside modern client shell', () => {
    win.__nocobase_modern_client_prefix__ = 'v';
    win.__nocobase_public_path__ = '/nocobase/';
    window.history.replaceState({}, '', '/nocobase/admin/settings/document-understanding');
    const app = { getPublicPath: () => '/nocobase/' };

    expect(resolveWorkflowHref('execution', 404, app)).toBe('/nocobase/admin/settings/workflow/executions/404');
    expect(resolveWorkflowHref('workflow', 505, app)).toBe('/nocobase/admin/settings/workflow/workflows/505');
  });
});
