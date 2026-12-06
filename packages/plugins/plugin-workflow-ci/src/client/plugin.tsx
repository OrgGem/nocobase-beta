/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin, type DataSource } from '@nocobase/client';
import React from 'react';
import { allWorkflowCiCollections } from '../shared/collection-schemas';
import { CI_MANAGER_ACL_SNIPPET, NAMESPACE } from '../shared/constants';
import { WorkflowCiRuntimeProvider } from '../shared/runtime-context';
import { CiPipelinesSettingsView } from '../shared/ui/CiPipelinesSettingsView';
import { useT, useV1ApiAdapter } from './locale';
import { registerWorkflowCiInstructionsV1, type WorkflowRegistryV1Like } from './workflow';

const CiSettingsPageV1: React.FC = () => {
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <WorkflowCiRuntimeProvider api={api} t={t}>
      <CiPipelinesSettingsView section="all" />
    </WorkflowCiRuntimeProvider>
  );
};

function registerCollectionsOnDataSource(dataSource: DataSource) {
  dataSource.collectionManager.addCollections(allWorkflowCiCollections);
}

export class PluginWorkflowCiClient extends Plugin {
  private t(key: string): string {
    return this.app.i18n.t(key, { ns: [NAMESPACE, 'client'], nsMode: 'fallback' }) as string;
  }

  async load() {
    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowRegistryV1Like
      | undefined;
    if (workflow) {
      registerWorkflowCiInstructionsV1(workflow);
    }

    const mainDataSource = this.app.dataSourceManager.getDataSource('main');
    if (mainDataSource) {
      const syncCollections = () => registerCollectionsOnDataSource(mainDataSource);
      syncCollections();
      mainDataSource.addReloadCallback(syncCollections);
    }

    this.app.pluginSettingsManager.add(NAMESPACE, {
      title: this.t('CI Testing & Quality Gate'),
      icon: 'SafetyCertificateOutlined',
      Component: CiSettingsPageV1,
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
    });
  }
}

export default PluginWorkflowCiClient;
