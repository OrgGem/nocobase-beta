// SPDX-License-Identifier: Apache-2.0

import { useEffect } from 'react';
import { Plugin, useApp } from '@nocobase/client';
import {
  HAPROXY_PERMISSION_ITEMS,
  HAPROXY_SNIPPETS,
  PLUGIN_NAME,
  SETTINGS_KEY,
  SHARED_INFRA_MENU_KEY,
} from '../shared/constants';
import { HaproxyDataplaneBlock } from './HaproxyDataplaneBlock';
import { HaproxyDataplaneBlockInitializer } from './HaproxyDataplaneBlockInitializer';
import { HaproxyDataplaneBlockModel } from './models/HaproxyDataplaneBlockModel';
import { haproxyDataplaneBlockSettings } from './schemaSettings';

function LegacyHaproxySubRedirect() {
  const app = useApp();
  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
    const match = pathname.match(/\/haproxy-dataplane\/([^/?#]+)/);
    const sub = match?.[1] ? `?sub=${encodeURIComponent(match[1])}` : '';
    app?.router?.navigate?.(`/admin/settings/${SHARED_INFRA_MENU_KEY}/haproxy${sub}`, { replace: true });
  }, [app]);
  return null;
}

export class PluginHaproxyDataplaneClient extends Plugin {
  async load() {
    this.app.addComponents({
      HaproxyDataplaneBlock,
      HaproxyDataplaneBlockInitializer,
    });

    this.app.schemaSettingsManager.add(haproxyDataplaneBlockSettings);

    const initializerItem = {
      title: `{{t("HAProxy Data Plane", { ns: "${PLUGIN_NAME}" })}}`,
      Component: 'HaproxyDataplaneBlockInitializer',
    };
    this.app.schemaInitializerManager.addItem('page:addBlock', 'otherBlocks.haproxyDataplane', initializerItem);
    this.app.schemaInitializerManager.addItem('popup:common:addBlock', 'otherBlocks.haproxyDataplane', initializerItem);
    this.app.schemaInitializerManager.addItem('popup:addNew:addBlock', 'otherBlocks.haproxyDataplane', initializerItem);

    this.flowEngine.registerModels({
      HaproxyDataplaneBlockModel,
    });

    if (!this.app.pluginSettingsManager.getSetting?.(SHARED_INFRA_MENU_KEY)) {
      this.app.pluginSettingsManager.add(SHARED_INFRA_MENU_KEY, {
        title: this.t('Infrastructure'),
        icon: 'ClusterOutlined',
        skipAclConfigure: true,
      });
    }

    this.app.pluginSettingsManager.add(`${SHARED_INFRA_MENU_KEY}.haproxy`, {
      title: this.t('HAProxy'),
      aclSnippet: HAPROXY_SNIPPETS.access,
      sort: 20,
      componentLoader: () => import('../client-v2/components/HaproxySettingsPage'),
    });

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
      this.app.pluginSettingsManager.add(`${SHARED_INFRA_MENU_KEY}.${item.key}`, {
        title: this.t(item.title),
        aclSnippet: item.aclSnippet,
        hidden: true,
        isTopLevel: false,
        sort: 200 + index,
      });
    }

    // Preserve legacy v1 Plugin Manager Settings link and old bookmarks without duplicating top-level menus.
    const pluginName = this.options?.name || PLUGIN_NAME;
    const targetPath = `/admin/settings/${SHARED_INFRA_MENU_KEY}/haproxy`;
    for (const aliasKey of Array.from(new Set([pluginName, SETTINGS_KEY]))) {
      if (!this.app.pluginSettingsManager.getSetting?.(aliasKey)) {
        this.app.pluginSettingsManager.add(aliasKey, {
          title: this.t('HAProxy Data Plane'),
          aclSnippet: HAPROXY_SNIPPETS.access,
          isTopLevel: false,
          hidden: true,
          hideInMenu: true,
          skipAclConfigure: true,
          link: targetPath,
        });
      }
    }
    this.app.router?.add?.('admin.legacy-settings-haproxy-sub', {
      path: `/admin/settings/${SETTINGS_KEY}/*`,
      Component: LegacyHaproxySubRedirect,
    });
  }
}

export default PluginHaproxyDataplaneClient;
