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

vi.mock('@nocobase/client', () => ({ Plugin: class {}, useAPIClient: vi.fn() }));
vi.mock('@nocobase/client-v2', () => ({ Plugin: class {}, useApp: vi.fn() }));
vi.mock('../../shared/Dashboard', () => ({ Dashboard: vi.fn() }));
vi.mock('../../shared/Configuration', () => ({ Configuration: vi.fn() }));

describe('Permission settings & legacy route preservation', () => {
  it('registers distinct view and configure permissions without control, while preserving the legacy control route redirect in both runtimes', async () => {
    const add = vi.fn();
    const addMenuItem = vi.fn();
    const addPageTabItem = vi.fn();
    const routerAddV2 = vi.fn();

    const legacy = Object.create(Client.prototype) as Client;
    Object.assign(legacy, {
      app: {
        i18n: { addResources: vi.fn() },
        pluginSettingsManager: { add },
      },
    });
    await legacy.load();

    const modern = Object.create(ClientV2.prototype) as ClientV2;
    Object.assign(modern, {
      app: { i18n: { addResources: vi.fn() } },
      t: (key: string) => key,
      pluginSettingsManager: { addMenuItem, addPageTabItem },
      router: { add: routerAddV2 },
    });
    await modern.load();

    const legacySnippets = add.mock.calls
      .filter(([, options]) => !options.skipAclConfigure)
      .map(([, options]) => options.aclSnippet);
    const modernSnippets = [...addMenuItem.mock.calls, ...addPageTabItem.mock.calls].map(
      ([options]) => options.aclSnippet,
    );

    for (const snippets of [legacySnippets, modernSnippets]) {
      expect(snippets).toEqual(['access', 'view', 'configure'].map((name) => `pm.plugin-vector-manager.${name}`));
      expect(snippets).not.toContain('pm.plugin-vector-manager.control');
    }

    expect(add).toHaveBeenCalledWith(
      'vector-manager.control',
      expect.objectContaining({
        link: '/admin/settings/vector-manager/logs',
        hidden: true,
        skipAclConfigure: true,
      }),
    );
    expect(routerAddV2).toHaveBeenCalledWith(
      'admin.settings.vector-manager.control',
      expect.objectContaining({ path: 'control' }),
    );
  });
});
