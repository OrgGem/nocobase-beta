/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect } from 'react';
import { Plugin, useAPIClient, useApp } from '@nocobase/client';
import { VectorConsoleView } from '../shared/VectorConsoleView';
import enUS from '../locale/en-US.json';
import zhCN from '../locale/zh-CN.json';
import viVN from '../locale/vi-VN.json';

const SHARED_MENU_KEY = 'infrastructure';

function LegacyVectorSubRedirect() {
  const app = useApp();
  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
    const sub = pathname.endsWith('/configuration') ? 'configuration' : 'logs';
    app?.router?.navigate?.(`/admin/settings/${SHARED_MENU_KEY}/vector?sub=${sub}`, { replace: true });
  }, [app]);
  return null;
}

function VectorSettingsPage() {
  const api = useAPIClient();
  const app = useApp();
  const viewSetting = app?.pluginSettingsManager?.get?.('infrastructure.vector-view');
  const configSetting = app?.pluginSettingsManager?.get?.('infrastructure.vector-configure');
  const canView = viewSetting ? viewSetting.isAllow !== false : true;
  const canConfigure = configSetting ? configSetting.isAllow !== false : true;
  return <VectorConsoleView api={api} canView={canView} canConfigure={canConfigure} />;
}

export default class PluginVectorManagerClient extends Plugin {
  async load() {
    this.app.i18n.addResources('en-US', 'plugin-vector-manager', enUS);
    this.app.i18n.addResources('zh-CN', 'plugin-vector-manager', zhCN);
    this.app.i18n.addResources('vi-VN', 'plugin-vector-manager', viVN);

    if (!this.app.pluginSettingsManager.getSetting?.(SHARED_MENU_KEY)) {
      this.app.pluginSettingsManager.add(SHARED_MENU_KEY, {
        icon: 'ClusterOutlined',
        title: '{{t("Infrastructure", { ns: "plugin-vector-manager" })}}',
        skipAclConfigure: true,
      });
    }

    this.app.pluginSettingsManager.add(`${SHARED_MENU_KEY}.vector`, {
      title: '{{t("Vector", { ns: "plugin-vector-manager" })}}',
      Component: VectorSettingsPage,
      aclSnippet: 'pm.plugin-vector-manager.access',
      sort: 30,
    });

    this.app.pluginSettingsManager.add(`${SHARED_MENU_KEY}.vector-view`, {
      title: '{{t("Vector — View logs", { ns: "plugin-vector-manager" })}}',
      aclSnippet: 'pm.plugin-vector-manager.view',
      hidden: true,
      isTopLevel: false,
      sort: 300,
    });

    this.app.pluginSettingsManager.add(`${SHARED_MENU_KEY}.vector-configure`, {
      title: '{{t("Vector — Configuration", { ns: "plugin-vector-manager" })}}',
      aclSnippet: 'pm.plugin-vector-manager.configure',
      hidden: true,
      isTopLevel: false,
      sort: 301,
    });

    // Preserve bookmarked legacy paths and Plugin Manager Settings link without exposing duplicate menus or ACL rows.
    const pluginName = this.options?.name || 'plugin-vector-manager';
    const targetPath = `/admin/settings/${SHARED_MENU_KEY}/vector`;
    for (const aliasKey of Array.from(new Set([pluginName, 'vector-manager']))) {
      if (!this.app.pluginSettingsManager.getSetting?.(aliasKey)) {
        this.app.pluginSettingsManager.add(aliasKey, {
          title: '{{t("Vector Manager", { ns: "plugin-vector-manager" })}}',
          link: targetPath,
          isTopLevel: false,
          hidden: true,
          hideInMenu: true,
          skipAclConfigure: true,
        });
      }
    }

    // Keep legacy sub-paths (/control, /configuration) redirecting via sibling router route so `vector-manager` remains a leaf alias and redirects cleanly via `link`.
    this.app.router?.add?.('admin.legacy-settings-vector-sub', {
      path: '/admin/settings/vector-manager/*',
      Component: LegacyVectorSubRedirect,
    });
  }
}
