// SPDX-License-Identifier: Apache-2.0

import { ExtendCollectionsProvider, Plugin, Application } from '@nocobase/client-v2';
import type PluginAIClientV2 from '@nocobase/plugin-ai/client-v2';
import type PluginAclClientV2 from '@nocobase/plugin-acl/client-v2';
import type { PermissionTabProps } from '@nocobase/plugin-acl/client-v2';
import React from 'react';
import { registerGitWorkContexts } from './ai-context';
import {
  registerSubtreeWorkflowClient,
  subtreeApprovalClientCollection,
  subtreeRunClientCollection,
  type WorkflowClientRegistryLike,
} from './subtree-workflow';

const SHARED_MENU_KEY = 'ci-deployment';

export class PluginGitManagerClient extends Plugin<Record<string, never>, Application> {
  async load() {
    const pluginName = this.options?.name || 'plugin-git-manager';

    this.app.addProvider(ExtendCollectionsProvider, {
      collections: [subtreeRunClientCollection, subtreeApprovalClientCollection],
    });
    registerSubtreeWorkflowClient(this.app.pm.get<WorkflowClientRegistryLike>('workflow'));

    const aiManager = this.app.pm.get<PluginAIClientV2>('ai')?.aiManager;
    if (aiManager) await registerGitWorkContexts(this.app, aiManager);
    this.app.pm.get<PluginAclClientV2>('acl')?.settingsUI.addPermissionsTab({
      key: 'git-manager',
      label: String(this.t('Git Manager')),
      sort: 25,
      componentLoader: () =>
        import('../shared/RepositoryPermissions').then(({ RepositoryPermissions }) => ({
          default: ({ activeRole }: PermissionTabProps) =>
            activeRole ? <RepositoryPermissions key={activeRole.name} activeRole={activeRole} /> : null,
        })),
    });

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
      key: 'manage',
      title: this.t('Manage'),
      sort: 10,
      aclSnippet: 'pm.plugin-git-manager.manage',
      componentLoader: () =>
        import('../client/components/GitManagerSettings').then((m) => ({ default: m.GitManagerSettings })),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'repositories',
      title: this.t('Repositories'),
      sort: 20,
      aclSnippet: 'pm.plugin-git-manager.repositories',
      componentLoader: () =>
        import('../client/components/RepositoryConfig').then((m) => ({ default: m.RepositoryConfigSettings })),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'accounts',
      title: this.t('Git Accounts'),
      sort: 30,
      aclSnippet: 'pm.plugin-git-manager.repositories',
      componentLoader: () =>
        import('../client/components/GitAccounts').then((module) => ({ default: module.GitAccountsSettings })),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'subtree-splits',
      title: this.t('Subtree Splits'),
      sort: 40,
      aclSnippet: 'pm.plugin-git-manager.write',
      componentLoader: () => import('./components/SubtreeSplits'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'review-flows',
      title: this.t('Review Flows'),
      sort: 50,
      aclSnippet: 'pm.plugin-git-manager.read',
      componentLoader: () =>
        import('../client/components/ReviewFlows').then((m) => ({ default: m.ReviewFlowsSettings })),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_MENU_KEY}.repositories`);
    if (pluginName !== 'git-manager') {
      this.pluginSettingsManager.setPluginSettingsLink?.('git-manager', `${SHARED_MENU_KEY}.repositories`);
    }
  }
}

export default PluginGitManagerClient;
