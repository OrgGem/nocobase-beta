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

export default class PluginVectorManagerClientV2 extends Plugin<Record<string, never>, Application> {
  async load() {
    this.app.i18n.addResources('en-US', 'plugin-vector-manager', enUS);
    this.app.i18n.addResources('zh-CN', 'plugin-vector-manager', zhCN);
    this.app.i18n.addResources('vi-VN', 'plugin-vector-manager', viVN);
    this.pluginSettingsManager.addMenuItem({
      key: 'vector-manager',
      title: this.t('Vector Manager'),
      icon: 'MonitorOutlined',
      aclSnippet: 'pm.plugin-vector-manager.access',
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'vector-manager',
      key: 'index',
      title: this.t('View logs'),
      aclSnippet: 'pm.plugin-vector-manager.view',
      componentLoader: () => import('./SettingsPage'),
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'vector-manager',
      key: 'control',
      title: this.t('Control Vector'),
      aclSnippet: 'pm.plugin-vector-manager.control',
      componentLoader: () => import('./ControlPage'),
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'vector-manager',
      key: 'configuration',
      title: this.t('Configuration'),
      aclSnippet: 'pm.plugin-vector-manager.configure',
      componentLoader: () => import('./ConfigurationPage'),
    });
  }
}
