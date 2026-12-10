/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin, useApp, type DataSource } from '@nocobase/client';
import React from 'react';
import { allWorkflowCiCollections } from '../shared/collection-schemas';
import { CI_MANAGER_ACL_SNIPPET, NAMESPACE } from '../shared/constants';
import { WorkflowCiRuntimeProvider } from '../shared/runtime-context';
import { CiPipelinesSettingsView } from '../shared/ui/CiPipelinesSettingsView';
import { useT, useV1ApiAdapter } from './locale';
import { registerWorkflowCiInstructionsV1, type WorkflowRegistryV1Like } from './workflow';

const createCiSettingsTabV1 = (section: 'pipelines' | 'runs'): React.FC => {
  const TabComponent: React.FC = () => {
    const app = useApp();
    const api = useV1ApiAdapter();
    const t = useT();
    return (
      <WorkflowCiRuntimeProvider api={api} t={t} app={app}>
        <CiPipelinesSettingsView section={section} />
      </WorkflowCiRuntimeProvider>
    );
  };
  return TabComponent;
};

const CiPipelinesTabV1 = createCiSettingsTabV1('pipelines');
const CiRunsTabV1 = createCiSettingsTabV1('runs');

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

    const sharedMenuKey = 'test-manager';
    if (!this.app.pluginSettingsManager.getSetting(sharedMenuKey)) {
      this.app.pluginSettingsManager.add(sharedMenuKey, {
        title: this.t('QA & CI Quality Center'),
        icon: 'ExperimentOutlined',
        skipAclConfigure: true,
      });
    }
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.ci-pipelines`, {
      title: this.t('CI Pipelines & Webhooks'),
      Component: CiPipelinesTabV1,
      sort: 40,
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
    });
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.ci-runs`, {
      title: this.t('CI Gate Runs & Approvals'),
      Component: CiRunsTabV1,
      sort: 50,
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
    });
  }
}

export default PluginWorkflowCiClient;
