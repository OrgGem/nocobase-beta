// SPDX-License-Identifier: Apache-2.0

import { Plugin, Application } from '@nocobase/client-v2';
import { N8nOperationsOverviewBlockModel, N8nWorkflowViewerBlockModel } from './blocks/N8nBlockModels';

export class PluginN8nClient extends Plugin<Record<string, never>, Application> {
  async load() {
    const pluginName = this.options?.name || 'plugin-n8n';
    const aclSnippet = `pm.${pluginName}`;

    this.flowEngine.registerModels({
      N8nOperationsOverviewBlockModel,
      N8nWorkflowViewerBlockModel,
    });

    this.pluginSettingsManager.addMenuItem({
      key: 'n8n',
      title: this.t('n8n Integration'),
      icon: 'ApiOutlined',
      aclSnippet,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'n8n',
      key: 'index',
      title: this.t('n8n Integration'),
      aclSnippet,
      componentLoader: () => import('./components/N8nSettingsPage').then((m) => ({ default: m.N8nSettingsPage })),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, 'n8n');
  }
}

export default PluginN8nClient;
