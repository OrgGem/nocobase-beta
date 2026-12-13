/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useEffect } from 'react';
import { Plugin, useApp } from '@nocobase/client';
import { ClusterManagerLayout } from './ClusterManagerLayout';
import { setupClientSafeCache } from './utils/clientSafeCache';
import { setupRequestDedupAndCache } from './utils/requestDedupInterceptor';

const SHARED_MENU_KEY = 'infrastructure';

function LegacyClusterSubRedirect() {
  const app = useApp();
  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
    const search = typeof window !== 'undefined' ? window.location.search : '';
    if (search) {
      app?.router?.navigate?.(`/admin/settings/${SHARED_MENU_KEY}/cluster${search}`, { replace: true });
      return;
    }
    const match = pathname.match(/\/plugin-cluster-manager\/([^/?#]+)/);
    const sub = match?.[1] ? `?sub=${encodeURIComponent(match[1])}` : '';
    app?.router?.navigate?.(`/admin/settings/${SHARED_MENU_KEY}/cluster${sub}`, { replace: true });
  }, [app]);
  return null;
}

export class PluginClusterManagerClient extends Plugin {
  async load() {
    // Initialize safe sessionStorage clean-ups on role / token change
    setupClientSafeCache(this.app.apiClient);

    // Initialize in-flight request deduplication and safe storage
    setupRequestDedupAndCache(this.app.apiClient);

    const pluginName = this.options?.name || 'plugin-cluster-manager';
    const aclSnippet = `pm.${pluginName}`;

    if (!this.app.pluginSettingsManager.getSetting?.(SHARED_MENU_KEY)) {
      this.app.pluginSettingsManager.add(SHARED_MENU_KEY, {
        title: this.t('Infrastructure'),
        icon: 'ClusterOutlined',
        skipAclConfigure: true,
      });
    }

    this.app.pluginSettingsManager.add(`${SHARED_MENU_KEY}.cluster`, {
      title: this.t('Cluster'),
      Component: ClusterManagerLayout,
      sort: 10,
      aclSnippet,
    });

    // Preserve legacy v1 Plugin Manager Settings link and old bookmarks without duplicating top-level menus.
    const targetPath = `/admin/settings/${SHARED_MENU_KEY}/cluster`;
    for (const aliasKey of Array.from(new Set([pluginName, 'cluster-manager']))) {
      if (!this.app.pluginSettingsManager.getSetting?.(aliasKey)) {
        this.app.pluginSettingsManager.add(aliasKey, {
          title: this.t('Cluster Manager'),
          aclSnippet,
          isTopLevel: false,
          hidden: true,
          hideInMenu: true,
          skipAclConfigure: true,
          link: targetPath,
        });
      }
    }
    this.app.router?.add?.('admin.legacy-settings-cluster-sub', {
      path: '/admin/settings/plugin-cluster-manager/*',
      Component: LegacyClusterSubRedirect,
    });
  }
}

export default PluginClusterManagerClient;
