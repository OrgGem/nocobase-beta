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
import { Spin, Tabs } from 'antd';
import React, { Suspense } from 'react';
import type { WorkflowInstructionRegistryLike } from '../client-v2/instructions';
import { useT } from '../client-v2/locale';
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

function V1PortainerSettingsTabs() {
  const t = useT();
  return (
    <Tabs
      defaultActiveKey="instances"
      style={{ paddingInline: 24, paddingTop: 12 }}
      items={[
        {
          key: 'instances',
          label: t('Portainer Instances'),
          children: (
            <Suspense fallback={<Spin style={{ display: 'block', margin: '32px auto' }} />}>
              <PortainerSettingsPage />
            </Suspense>
          ),
        },
        {
          key: 'git-pipelines',
          label: t('Git Build & Deploy'),
          children: (
            <Suspense fallback={<Spin style={{ display: 'block', margin: '32px auto' }} />}>
              <GitDeployPipelinesPage />
            </Suspense>
          ),
        },
        {
          key: 'containers',
          label: t('Containers'),
          children: (
            <Suspense fallback={<Spin style={{ display: 'block', margin: '32px auto' }} />}>
              <PortainerContainersPage />
            </Suspense>
          ),
        },
        {
          key: 'images',
          label: t('Docker Images'),
          children: (
            <Suspense fallback={<Spin style={{ display: 'block', margin: '32px auto' }} />}>
              <PortainerImagesPage />
            </Suspense>
          ),
        },
      ]}
    />
  );
}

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

    this.app.pluginSettingsManager.add('workflow-portainer', {
      title: this.t('Portainer Workflows'),
      icon: 'CloudServerOutlined',
      Component: V1PortainerSettingsTabs,
      aclSnippet: PORTAINER_ACL_SNIPPET,
    });
  }
}

export default PluginWorkflowPortainerClient;
