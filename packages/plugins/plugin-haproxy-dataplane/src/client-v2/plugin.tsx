// SPDX-License-Identifier: Apache-2.0

import { Application, Plugin } from '@nocobase/client-v2';
import {
  HAPROXY_PERMISSION_ITEMS,
  HAPROXY_SNIPPETS,
  PLUGIN_NAME,
  SETTINGS_KEY,
  SHARED_INFRA_MENU_KEY,
} from '../shared/constants';
import { HaproxyDataplaneBlockModel } from './models/HaproxyDataplaneBlockModel';

export class PluginHaproxyDataplaneClientV2 extends Plugin<Record<string, never>, Application> {
  async load() {
    this.flowEngine.registerModels({
      HaproxyDataplaneBlockModel,
    });

    const pluginName = this.options?.name || PLUGIN_NAME;

    if (!this.pluginSettingsManager.has?.(SHARED_INFRA_MENU_KEY)) {
      this.pluginSettingsManager.addMenuItem({
        key: SHARED_INFRA_MENU_KEY,
        title: this.t('Infrastructure'),
        icon: 'ClusterOutlined',
        showTabs: true,
      });
    }

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_INFRA_MENU_KEY,
      key: 'haproxy',
      title: this.t('HAProxy'),
      aclSnippet: HAPROXY_SNIPPETS.access,
      sort: 20,
      componentLoader: () => import('./components/HaproxySettingsPage'),
    });

    // Keep granular ACL snippets configurable in Roles & Permissions without exposing extra top-level tabs.
    const hiddenPermissions = [
      { key: 'haproxy-read', title: 'HAProxy — Read & Live Stats', aclSnippet: HAPROXY_SNIPPETS.read },
      { key: 'haproxy-connections', title: 'HAProxy — Connections', aclSnippet: HAPROXY_SNIPPETS.connections },
      ...HAPROXY_PERMISSION_ITEMS.map((item) => ({
        key: `haproxy-${item.key}`,
        title: item.title,
        aclSnippet: item.aclSnippet,
      })),
    ];

    for (const [index, item] of hiddenPermissions.entries()) {
      this.pluginSettingsManager.addPageTabItem({
        menuKey: SHARED_INFRA_MENU_KEY,
        key: item.key,
        title: this.t(item.title),
        aclSnippet: item.aclSnippet,
        hidden: true,
        sort: 200 + index,
      });
    }

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_INFRA_MENU_KEY}.haproxy`);
    if (pluginName !== SETTINGS_KEY) {
      this.pluginSettingsManager.setPluginSettingsLink?.(SETTINGS_KEY, `${SHARED_INFRA_MENU_KEY}.haproxy`);
    }

    // Register legacy bookmark redirects as sibling routes under `admin` so React Router matches them ahead of `admin.settings`'s `*` fallback without polluting PluginSettingsManager or ACL tables.
    this.router?.add?.('admin.legacy-settings-haproxy', {
      path: `/admin/settings/${SETTINGS_KEY}`,
      componentLoader: () => import('./components/LegacyHaproxyRedirect'),
    });
    this.router?.add?.('admin.legacy-settings-haproxy-sub', {
      path: `/admin/settings/${SETTINGS_KEY}/*`,
      componentLoader: () => import('./components/LegacyHaproxyRedirect'),
    });
  }
}

export default PluginHaproxyDataplaneClientV2;
