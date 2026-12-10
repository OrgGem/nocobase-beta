/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Application, ExtendCollectionsProvider, Plugin } from '@nocobase/client-v2';
import type { Instruction } from '@nocobase/plugin-workflow/client-v2';
import {
  portainerGitPipelineRunsCollection,
  portainerGitPipelinesCollection,
  portainerInstancesCollection,
} from '../shared/collection';
import { PORTAINER_ACL_SNIPPET } from '../shared/constants';
import { registerInstructionsV2, type WorkflowInstructionRegistryLike } from './instructions';

const SHARED_MENU_KEY = 'ci-deployment';

export class PluginWorkflowPortainerClientV2 extends Plugin<Record<string, never>, Application> {
  async load() {
    const pluginName = this.options?.name || 'plugin-workflow-portainer';

    this.app.addProvider(ExtendCollectionsProvider, {
      collections: [portainerInstancesCollection, portainerGitPipelinesCollection, portainerGitPipelineRunsCollection],
    });

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowInstructionRegistryLike<Instruction>
      | undefined;

    if (workflow) {
      registerInstructionsV2(workflow);
    }

    if (!this.pluginSettingsManager.has?.(SHARED_MENU_KEY)) {
      this.pluginSettingsManager.addMenuItem({
        key: SHARED_MENU_KEY,
        title: this.t('CI & Deployment'),
        icon: 'CloudServerOutlined',
        showTabs: true,
      });
    }

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'git-pipelines',
      title: this.t('Git Build & Deploy'),
      sort: 70,
      aclSnippet: PORTAINER_ACL_SNIPPET,
      componentLoader: () =>
        import('./components/GitDeployPipelinesPage').then((m) => ({ default: m.GitDeployPipelinesPage })),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'instances',
      title: this.t('Portainer Instances'),
      sort: 80,
      aclSnippet: PORTAINER_ACL_SNIPPET,
      componentLoader: () =>
        import('./components/PortainerSettingsPage').then((m) => ({ default: m.PortainerSettingsPage })),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'containers',
      title: this.t('Containers'),
      sort: 90,
      aclSnippet: PORTAINER_ACL_SNIPPET,
      componentLoader: () =>
        import('./components/PortainerContainersPage').then((m) => ({ default: m.PortainerContainersPage })),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'images',
      title: this.t('Docker Images'),
      sort: 100,
      aclSnippet: PORTAINER_ACL_SNIPPET,
      componentLoader: () =>
        import('./components/PortainerImagesPage').then((m) => ({ default: m.PortainerImagesPage })),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_MENU_KEY}.git-pipelines`);
    if (pluginName !== 'workflow-portainer') {
      this.pluginSettingsManager.setPluginSettingsLink?.('workflow-portainer', `${SHARED_MENU_KEY}.git-pipelines`);
    }
  }
}

export default PluginWorkflowPortainerClientV2;
