/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import type { Instruction } from '@nocobase/plugin-workflow/client';
import { Spin } from 'antd';
import React, { Suspense } from 'react';
import type { WorkflowInstructionRegistryLike } from '../client-v2/instructions';
import {
  portainerGitPipelineRunsCollection,
  portainerGitPipelinesCollection,
  portainerInstancesCollection,
} from '../shared/collection';
import { PORTAINER_ACL_SNIPPET } from '../shared/constants';
import { registerInstructionsV1 } from './instructions';

const PortainerSettingsPage = React.lazy(() => import('../client-v2/components/PortainerSettingsPage'));
const GitDeployPipelinesPage = React.lazy(() => import('../client-v2/components/GitDeployPipelinesPage'));
const PortainerContainersPage = React.lazy(() => import('../client-v2/components/PortainerContainersPage'));
const PortainerImagesPage = React.lazy(() => import('../client-v2/components/PortainerImagesPage'));

function withPortainerSuspense(PageComponent: React.ComponentType): React.FC {
  const SuspendedPage: React.FC = () => (
    <Suspense fallback={<Spin style={{ display: 'block', margin: '32px auto' }} />}>
      <PageComponent />
    </Suspense>
  );
  return SuspendedPage;
}

const V1GitDeployPipelinesTab = withPortainerSuspense(GitDeployPipelinesPage);
const V1PortainerInstancesTab = withPortainerSuspense(PortainerSettingsPage);
const V1PortainerContainersTab = withPortainerSuspense(PortainerContainersPage);
const V1PortainerImagesTab = withPortainerSuspense(PortainerImagesPage);

export class PluginWorkflowPortainerClient extends Plugin {
  async load() {
    const dataSource = this.app.dataSourceManager.getDataSource('main');
    if (dataSource) {
      const registerCollection = () => {
        const missing = [
          portainerInstancesCollection,
          portainerGitPipelinesCollection,
          portainerGitPipelineRunsCollection,
        ].filter((col) => !dataSource.collectionManager.getCollection(col.name));
        if (missing.length > 0) {
          dataSource.collectionManager.addCollections(missing);
        }
      };
      registerCollection();
      dataSource.addReloadCallback(registerCollection);
    }

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowInstructionRegistryLike<Instruction>
      | undefined;

    if (workflow) {
      registerInstructionsV1(workflow);
    }

    const sharedMenuKey = 'ci-deployment';
    if (!this.app.pluginSettingsManager.getSetting?.(sharedMenuKey)) {
      this.app.pluginSettingsManager.add(sharedMenuKey, {
        title: this.t('CI & Deployment'),
        icon: 'CloudServerOutlined',
        skipAclConfigure: true,
      });
    }

    this.app.pluginSettingsManager.add(`${sharedMenuKey}.git-pipelines`, {
      title: this.t('Git Build & Deploy'),
      Component: V1GitDeployPipelinesTab,
      sort: 70,
      aclSnippet: PORTAINER_ACL_SNIPPET,
    });

    this.app.pluginSettingsManager.add(`${sharedMenuKey}.instances`, {
      title: this.t('Portainer Instances'),
      Component: V1PortainerInstancesTab,
      sort: 80,
      aclSnippet: PORTAINER_ACL_SNIPPET,
    });

    this.app.pluginSettingsManager.add(`${sharedMenuKey}.containers`, {
      title: this.t('Containers'),
      Component: V1PortainerContainersTab,
      sort: 90,
      aclSnippet: PORTAINER_ACL_SNIPPET,
    });

    this.app.pluginSettingsManager.add(`${sharedMenuKey}.images`, {
      title: this.t('Docker Images'),
      Component: V1PortainerImagesTab,
      sort: 100,
      aclSnippet: PORTAINER_ACL_SNIPPET,
    });

    // Legacy v1 Plugin Manager checks pluginSettingsManager.has(pluginName) to show the Settings link; register hidden
    // alias entries that redirect inside the v1 router to the shared CI & Deployment tab without duplicating menus.
    const pluginName = this.options?.name || 'plugin-workflow-portainer';
    const targetSettingsPath = `/admin/settings/${sharedMenuKey}/git-pipelines`;
    for (const aliasKey of Array.from(new Set([pluginName, 'workflow-portainer']))) {
      if (!this.app.pluginSettingsManager.getSetting?.(aliasKey)) {
        this.app.pluginSettingsManager.add(aliasKey, {
          title: this.t('Portainer Workflows'),
          aclSnippet: PORTAINER_ACL_SNIPPET,
          isTopLevel: false,
          hidden: true,
          hideInMenu: true,
          link: targetSettingsPath,
        });
      }
    }
  }
}

export default PluginWorkflowPortainerClient;
