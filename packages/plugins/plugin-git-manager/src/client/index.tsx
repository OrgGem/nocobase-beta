// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import type PluginAIClientV2 from '@nocobase/plugin-ai/client-v2';
import React from 'react';
import { registerGitWorkContexts } from './ai-context';
import { subtreeApprovalClientCollection, subtreeRunClientCollection } from '../client-v2/subtree-workflow';
import { registerSubtreeWorkflowClientV1, type WorkflowClientV1Like } from './subtree-workflow';

const GitManagerSettings = React.lazy(() =>
  import('./components/GitManagerSettings').then((m) => ({ default: m.GitManagerSettings })),
);

const ReviewFlowsSettings = React.lazy(() =>
  import('./components/ReviewFlows').then((m) => ({ default: m.ReviewFlowsSettings })),
);

const RepositoryConfig = React.lazy(() =>
  import('./components/RepositoryConfig').then((m) => ({ default: m.RepositoryConfigSettings })),
);

const GitAccounts = React.lazy(() =>
  import('./components/GitAccounts').then((m) => ({ default: m.GitAccountsSettings })),
);

// The settings center can still be rendered by the legacy client runtime.
// Reuse the v2 subtree UI here so the feature is available in both runtimes.
const SubtreeSplits = React.lazy(() => import('../client-v2/components/SubtreeSplits'));

import type PluginACLClient from '@nocobase/plugin-acl/client';
import { RepositoryPermissions } from './components/RepositoryPermissions';

export class PluginGitManagerClient extends Plugin {
  async load() {
    const dataSource = this.app.dataSourceManager?.getDataSource?.('main');
    if (dataSource?.collectionManager) {
      const registerCollections = () => {
        const missing = [subtreeRunClientCollection, subtreeApprovalClientCollection].filter(
          (collection) => !dataSource.collectionManager.getCollection(collection.name),
        );
        if (missing.length) {
          dataSource.collectionManager.addCollections(missing);
        }
      };
      registerCollections();
      dataSource.addReloadCallback?.(registerCollections);
    }
    registerSubtreeWorkflowClientV1(this.app.pm.get<WorkflowClientV1Like>('workflow'));

    const sharedMenuKey = 'ci-deployment';
    if (!this.app.pluginSettingsManager.getSetting?.(sharedMenuKey)) {
      this.app.pluginSettingsManager.add(sharedMenuKey, {
        title: this.t('CI & Deployment'),
        icon: 'CloudServerOutlined',
        skipAclConfigure: true,
      });
    }

    // Full management — requires full plugin permission
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.manage`, {
      title: this.t('Manage'),
      Component: GitManagerSettings,
      sort: 10,
      aclSnippet: 'pm.plugin-git-manager.manage',
    });

    // Repositories config — separate group for ACL-granular access
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.repositories`, {
      title: this.t('Repositories'),
      Component: RepositoryConfig,
      sort: 20,
      aclSnippet: 'pm.plugin-git-manager.repositories',
    });

    // Git Accounts — separate group for managing shared credentials
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.accounts`, {
      title: this.t('Git Accounts'),
      Component: GitAccounts,
      sort: 30,
      aclSnippet: 'pm.plugin-git-manager.repositories',
    });

    this.app.pluginSettingsManager.add(`${sharedMenuKey}.subtree-splits`, {
      title: this.t('Subtree Splits'),
      Component: SubtreeSplits,
      sort: 40,
      aclSnippet: 'pm.plugin-git-manager.write',
    });

    this.app.pluginSettingsManager.add(`${sharedMenuKey}.review-flows`, {
      title: this.t('Review Flows'),
      Component: ReviewFlowsSettings,
      sort: 50,
      aclSnippet: 'pm.plugin-git-manager.read',
    });

    const aiManager = this.app.pm.get<PluginAIClientV2>('ai')?.aiManager;
    if (aiManager) {
      await registerGitWorkContexts(this.app, aiManager);
    }

    const aclPlugin = this.app.pm.get<PluginACLClient>('acl');
    if (aclPlugin) {
      aclPlugin.settingsUI.addPermissionsTab(({ t, TabLayout, activeRole }) => ({
        key: 'git-manager',
        label: 'Git Manager',
        sort: 25,
        children: (
          <TabLayout>
            <RepositoryPermissions key={activeRole?.name} activeRole={activeRole} />
          </TabLayout>
        ),
      }));
    }
  }
}

export default PluginGitManagerClient;
