// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import { N8nOperationsOverviewInitializer, N8nWorkflowViewerInitializer } from './blocks/initializers';
import { n8nOperationsOverviewSettings, n8nWorkflowViewerSettings } from './blocks/schemaSettings';
import { N8nOperationsOverviewBlockModel, N8nWorkflowViewerBlockModel } from './blocks/v1FlowModels';
import { N8nOperationsOverviewBlock, N8nWorkflowViewerBlock } from './blocks/wrappers';

export class PluginN8nClient extends Plugin {
  async load() {
    this.app.addComponents({
      N8nOperationsOverviewBlock,
      N8nWorkflowViewerBlock,
      N8nOperationsOverviewInitializer,
      N8nWorkflowViewerInitializer,
    });

    this.app.schemaSettingsManager.add(n8nOperationsOverviewSettings);
    this.app.schemaSettingsManager.add(n8nWorkflowViewerSettings);

    this.app.pluginSettingsManager.add('n8n', {
      title: this.t('n8n Integration'),
      icon: 'ApiOutlined',
      aclSnippet: 'pm.plugin-n8n',
      componentLoader: () => import('./components/N8nSettingsPage').then((m) => ({ default: m.N8nSettingsPage })),
    });

    const blockTargets = ['page:addBlock', 'popup:common:addBlock', 'mobilePage:addBlock'];
    for (const target of blockTargets) {
      this.app.schemaInitializerManager.addItem(target, 'otherBlocks.n8nOperationsOverview', {
        name: 'n8nOperationsOverview',
        title: this.t('n8n Operations Overview'),
        Component: 'N8nOperationsOverviewInitializer',
      });
      this.app.schemaInitializerManager.addItem(target, 'otherBlocks.n8nWorkflowViewer', {
        name: 'n8nWorkflowViewer',
        title: this.t('n8n Workflow Viewer'),
        Component: 'N8nWorkflowViewerInitializer',
      });
    }

    try {
      this.flowEngine?.registerModels({
        N8nOperationsOverviewBlockModel,
        N8nWorkflowViewerBlockModel,
      });
    } catch {
      // ignore if FlowEngine is unavailable in legacy v1 bootstrap
    }
  }
}

export default PluginN8nClient;
