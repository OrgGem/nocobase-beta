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
vi.mock('@nocobase/client-v2', () => ({ Plugin: class {} }));
vi.mock('../../shared/Dashboard', () => ({ Dashboard: vi.fn() }));
vi.mock('../../shared/Configuration', () => ({ Configuration: vi.fn() }));

describe('Permission settings registration', () => {
  it('exposes three distinct child permissions in both runtimes so the role table cannot collapse them into the parent', async () => {
    const add = vi.fn();
    const addMenuItem = vi.fn();
    const addPageTabItem = vi.fn();
    const legacy = Object.create(Client.prototype) as Client;
    Object.assign(legacy, { app: { i18n: { addResources: vi.fn() }, pluginSettingsManager: { add } } });
    await legacy.load();
    const modern = Object.create(ClientV2.prototype) as ClientV2;
    Object.assign(modern, {
      app: { i18n: { addResources: vi.fn() } },
      t: (key: string) => key,
      pluginSettingsManager: { addMenuItem, addPageTabItem },
    });
    await modern.load();
    const legacySnippets = add.mock.calls.map(([, options]) => options.aclSnippet);
    const modernSnippets = [...addMenuItem.mock.calls, ...addPageTabItem.mock.calls].map(
      ([options]) => options.aclSnippet,
    );
    for (const snippets of [legacySnippets, modernSnippets]) {
      expect(snippets).toEqual(
        ['access', 'view', 'control', 'configure'].map((name) => `pm.plugin-vector-manager.${name}`),
      );
      expect(new Set(snippets).size).toBe(4);
    }
  });
});
