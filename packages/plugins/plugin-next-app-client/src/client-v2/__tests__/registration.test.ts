// SPDX-License-Identifier: Apache-2.0

import { createMockClient } from '@nocobase/client-v2';
import { describe, expect, it } from 'vitest';
import PluginNextAppClient from '../plugin';

describe('Next App client registration', () => {
  it('adds the management page and leaves app routes to the UI layout plugin', async () => {
    const app = createMockClient();
    await new PluginNextAppClient({}, app).load();

    const routes = app.router.getRoutes();
    expect(routes['next-app-legacy-redirect']).toMatchObject({ path: '/next-app/*', authCheck: true });
    expect(Object.values(routes).filter((route) => route.path?.startsWith('/hub'))).toEqual([]);

    const menu = app.pluginSettingsManager.getList().find((item) => item.name === 'next-apps');
    expect(menu?.aclSnippet).toBe('pm.plugin-next-app-client');
    expect(menu?.children?.[0].aclSnippet).toBe('pm.plugin-next-app-client');
  });
});
