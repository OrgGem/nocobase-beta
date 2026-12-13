/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Application, Plugin } from '@nocobase/client-v2';
import enUS from '../locale/en-US.json';
import zhCN from '../locale/zh-CN.json';
import viVN from '../locale/vi-VN.json';

const SHARED_MENU_KEY = 'infrastructure';

export default class PluginVectorManagerClientV2 extends Plugin<Record<string, never>, Application> {
  async load() {
    this.app.i18n.addResources('en-US', 'plugin-vector-manager', enUS);
    this.app.i18n.addResources('zh-CN', 'plugin-vector-manager', zhCN);
    this.app.i18n.addResources('vi-VN', 'plugin-vector-manager', viVN);

    const pluginName = this.options?.name || 'plugin-vector-manager';

    if (!this.pluginSettingsManager.has?.(SHARED_MENU_KEY)) {
      this.pluginSettingsManager.addMenuItem({
        key: SHARED_MENU_KEY,
        title: this.t('Infrastructure'),
        icon: 'ClusterOutlined',
        showTabs: true,
      });
    }

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'vector',
      title: this.t('Vector'),
      sort: 30,
      aclSnippet: 'pm.plugin-vector-manager.access',
      componentLoader: () => import('./SettingsPage'),
    });

    // Preserve distinct view and configure ACL snippets without exposing extra top-level tabs.
    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'vector-view',
      title: this.t('Vector — View logs'),
      sort: 300,
      aclSnippet: 'pm.plugin-vector-manager.view',
      hidden: true,
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'vector-configure',
      title: this.t('Vector — Configuration'),
      sort: 301,
      aclSnippet: 'pm.plugin-vector-manager.configure',
      hidden: true,
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_MENU_KEY}.vector`);
    if (pluginName !== 'vector-manager') {
      this.pluginSettingsManager.setPluginSettingsLink?.('vector-manager', `${SHARED_MENU_KEY}.vector`);
    }

    // Register legacy bookmark redirects as sibling routes under `admin` so React Router matches them ahead of `admin.settings`'s `*` fallback without polluting PluginSettingsManager or ACL tables.
    this.router?.add?.('admin.legacy-settings-vector', {
      path: '/admin/settings/vector-manager',
      componentLoader: () => import('./ControlPage'),
    });
    this.router?.add?.('admin.legacy-settings-vector-sub', {
      path: '/admin/settings/vector-manager/*',
      componentLoader: () => import('./ControlPage'),
    });
  }
}
