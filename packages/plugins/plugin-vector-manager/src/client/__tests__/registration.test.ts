/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it, vi } from 'vitest';
import Client from '../index';
import ClientV2 from '../../client-v2';

vi.mock('@nocobase/client', () => ({ Plugin: class {}, useAPIClient: vi.fn(), useApp: vi.fn() }));
vi.mock('@nocobase/client-v2', () => ({ Plugin: class {}, useApp: vi.fn() }));
vi.mock('../../shared/Dashboard', () => ({ Dashboard: vi.fn() }));
vi.mock('../../shared/Configuration', () => ({ Configuration: vi.fn() }));

describe('Permission settings & legacy route preservation', () => {
  it('registers under shared infrastructure menu with distinct view/configure permissions and preserves legacy redirects in both runtimes', async () => {
    const add = vi.fn();
    const getSetting = vi.fn().mockReturnValue(undefined);
    const routerAddV1 = vi.fn();
    const addMenuItem = vi.fn();
    const addPageTabItem = vi.fn();
    const setPluginSettingsLink = vi.fn();
    const routerAddV2 = vi.fn();

    const legacy = Object.create(Client.prototype) as Client;
    Object.assign(legacy, {
      options: { name: 'plugin-vector-manager' },
      app: {
        i18n: { addResources: vi.fn() },
        pluginSettingsManager: { add, getSetting },
        router: { add: routerAddV1 },
      },
    });
    await legacy.load();

    const modern = Object.create(ClientV2.prototype) as ClientV2;
    Object.assign(modern, {
      options: { name: 'plugin-vector-manager' },
      app: { i18n: { addResources: vi.fn() } },
      t: (key: string) => key,
      pluginSettingsManager: { has: () => false, addMenuItem, addPageTabItem, setPluginSettingsLink },
      router: { add: routerAddV2 },
    });
    await modern.load();

    expect(add).toHaveBeenCalledWith(
      'infrastructure',
      expect.objectContaining({ icon: 'ClusterOutlined', skipAclConfigure: true }),
    );
    expect(addMenuItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'infrastructure', icon: 'ClusterOutlined', showTabs: true }),
    );
    expect(addPageTabItem).toHaveBeenCalledWith(
      expect.objectContaining({
        menuKey: 'infrastructure',
        key: 'vector',
        sort: 30,
        aclSnippet: 'pm.plugin-vector-manager.access',
      }),
    );
    expect(setPluginSettingsLink).toHaveBeenCalledWith('plugin-vector-manager', 'infrastructure.vector');

    const legacySnippets = add.mock.calls
      .filter(([, options]) => !options.skipAclConfigure)
      .map(([, options]) => options.aclSnippet);
    const modernSnippets = addPageTabItem.mock.calls.map(([options]) => options.aclSnippet);

    for (const snippets of [legacySnippets, modernSnippets]) {
      expect(snippets).toEqual(['access', 'view', 'configure'].map((name) => `pm.plugin-vector-manager.${name}`));
      expect(snippets).not.toContain('pm.plugin-vector-manager.control');
    }

    expect(routerAddV1).toHaveBeenCalledWith(
      'admin.legacy-settings-vector-sub',
      expect.objectContaining({ path: '/admin/settings/vector-manager/*' }),
    );
    expect(routerAddV2).toHaveBeenCalledWith(
      'admin.legacy-settings-vector',
      expect.objectContaining({ path: '/admin/settings/vector-manager' }),
    );
    expect(routerAddV2).toHaveBeenCalledWith(
      'admin.legacy-settings-vector-sub',
      expect.objectContaining({ path: '/admin/settings/vector-manager/*' }),
    );
  });
});
