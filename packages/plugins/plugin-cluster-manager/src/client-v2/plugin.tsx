// SPDX-License-Identifier: Apache-2.0

import { Plugin, Application } from '@nocobase/client-v2';
import { setupClientSafeCache } from './utils/clientSafeCache';
import { setupRequestDedupAndCache } from './utils/requestDedupInterceptor';

const SHARED_MENU_KEY = 'infrastructure';

export class PluginClusterManagerClient extends Plugin<Record<string, never>, Application> {
  async load() {
    setupClientSafeCache(this.app.apiClient, this.app.eventBus);
    setupRequestDedupAndCache(this.app.apiClient);

    const pluginName = this.options?.name || 'plugin-cluster-manager';
    const aclSnippet = `pm.${pluginName}`;

    if (!this.pluginSettingsManager.has?.(SHARED_MENU_KEY)) {
      this.pluginSettingsManager.addMenuItem({
        key: SHARED_MENU_KEY,
        title: this.t('Infrastructure'),
        icon: 'ClusterOutlined',
        showTabs: true,
      });
    }

    // The shared settings screens already consume V2 hooks.
    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'cluster',
      title: this.t('Cluster'),
      sort: 10,
      aclSnippet,
      componentLoader: () =>
        import('../client/ClusterManagerLayout').then((m) => ({ default: m.ClusterManagerLayout })),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_MENU_KEY}.cluster`);
    if (pluginName !== 'cluster-manager') {
      this.pluginSettingsManager.setPluginSettingsLink?.('cluster-manager', `${SHARED_MENU_KEY}.cluster`);
    }

    // Register legacy bookmark redirects as sibling routes under `admin` so React Router matches them ahead of `admin.settings`'s `*` fallback without polluting PluginSettingsManager or ACL tables.
    this.router?.add?.('admin.legacy-settings-cluster', {
      path: '/admin/settings/plugin-cluster-manager',
      componentLoader: () => import('./LegacyClusterRedirect'),
    });
    this.router?.add?.('admin.legacy-settings-cluster-sub', {
      path: '/admin/settings/plugin-cluster-manager/*',
      componentLoader: () => import('./LegacyClusterRedirect'),
    });
  }
}

export default PluginClusterManagerClient;
