// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client-v2';

const SETTINGS_MENU_KEY = 'ai-build-ui-template';
const ACL_SNIPPET = 'pm.ai-build-ui-template';

export class PluginBuildUiTemplateClient extends Plugin {
  async load() {
    const title = this.t('Build UI Template', {
      ns: ['plugin-build-ui-template', 'build-ui-template', 'client'],
    });

    this.pluginSettingsManager.addMenuItem({
      key: SETTINGS_MENU_KEY,
      title,
      icon: 'LayoutOutlined',
      aclSnippet: ACL_SNIPPET,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SETTINGS_MENU_KEY,
      key: 'index',
      title,
      aclSnippet: ACL_SNIPPET,
      componentLoader: () => import('./BuildUITemplateManager').then((m) => ({ default: m.BuildUITemplateManager })),
    });

    if (typeof this.pluginSettingsManager.setPluginSettingsLink === 'function') {
      const pluginNames = new Set(
        ['plugin-build-ui-template', 'build-ui-template', this.options?.name, this.options?.packageName].filter(
          (value): value is string => typeof value === 'string' && value.trim().length > 0,
        ),
      );
      for (const pluginName of pluginNames) {
        this.pluginSettingsManager.setPluginSettingsLink(pluginName, SETTINGS_MENU_KEY);
      }
    }
  }
}

export default PluginBuildUiTemplateClient;
