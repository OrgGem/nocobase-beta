/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Plugin, useAPIClient } from '@nocobase/client';
import { Dashboard } from '../shared/Dashboard';
import { Configuration } from '../shared/Configuration';
import enUS from '../locale/en-US.json';
import zhCN from '../locale/zh-CN.json';
import viVN from '../locale/vi-VN.json';

function SettingsPage() {
  return <Dashboard api={useAPIClient()} />;
}

function ConfigurationPage() {
  return <Configuration api={useAPIClient()} />;
}

export default class PluginVectorManagerClient extends Plugin {
  async load() {
    this.app.i18n.addResources('en-US', 'plugin-vector-manager', enUS);
    this.app.i18n.addResources('zh-CN', 'plugin-vector-manager', zhCN);
    this.app.i18n.addResources('vi-VN', 'plugin-vector-manager', viVN);
    this.app.pluginSettingsManager.add('vector-manager', {
      icon: 'MonitorOutlined',
      title: '{{t("Vector Manager", { ns: "plugin-vector-manager" })}}',
      aclSnippet: 'pm.plugin-vector-manager.access',
    });
    this.app.pluginSettingsManager.add('vector-manager.logs', {
      title: '{{t("View logs", { ns: "plugin-vector-manager" })}}',
      Component: SettingsPage,
      aclSnippet: 'pm.plugin-vector-manager.view',
      sort: 0,
    });
    this.app.pluginSettingsManager.add('vector-manager.configuration', {
      title: '{{t("Configuration", { ns: "plugin-vector-manager" })}}',
      Component: ConfigurationPage,
      aclSnippet: 'pm.plugin-vector-manager.configure',
      sort: 1,
    });
    // Preserve bookmarked 0.2.0 control path in v1 AdminSettingsLayout without exposing a tab or ACL row.
    this.app.pluginSettingsManager.add('vector-manager.control', {
      title: '{{t("View logs", { ns: "plugin-vector-manager" })}}',
      link: '/admin/settings/vector-manager/logs',
      hidden: true,
      skipAclConfigure: true,
    });
  }
}
