/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Application, ExtendCollectionsProvider, Plugin, useApp } from '@nocobase/client-v2';
import React from 'react';
import { allWorkflowCiCollections } from '../shared/collection-schemas';
import { CI_MANAGER_ACL_SNIPPET, NAMESPACE } from '../shared/constants';
import { WorkflowCiRuntimeProvider } from '../shared/runtime-context';
import { CiPipelinesSettingsView } from '../shared/ui/CiPipelinesSettingsView';
import { useT, useV2ApiAdapter } from './locale';
import { registerWorkflowCiInstructionsV2, type WorkflowRegistryV2Like } from './workflow';

const SHARED_MENU_KEY = 'test-manager';

const CiSettingsSectionTab: React.FC<{ section: 'pipelines' | 'runs' }> = ({ section }) => {
  const app = useApp();
  const api = useV2ApiAdapter();
  const t = useT();
  return (
    <WorkflowCiRuntimeProvider api={api} t={t} app={app}>
      <CiPipelinesSettingsView section={section} />
    </WorkflowCiRuntimeProvider>
  );
};

export class PluginWorkflowCiClientV2 extends Plugin<Record<string, never>, Application> {
  async load() {
    const pluginName = this.options?.name || NAMESPACE;

    this.app.addProvider(ExtendCollectionsProvider, {
      collections: allWorkflowCiCollections,
    });

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowRegistryV2Like
      | undefined;
    if (workflow) {
      registerWorkflowCiInstructionsV2(workflow);
    }

    if (!this.pluginSettingsManager.has(SHARED_MENU_KEY)) {
      this.pluginSettingsManager.addMenuItem({
        key: SHARED_MENU_KEY,
        title: this.t('QA & CI Quality Center'),
        icon: 'ExperimentOutlined',
        showTabs: true,
      });
    }

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'ci-pipelines',
      title: this.t('CI Pipelines & Webhooks'),
      sort: 40,
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
      componentLoader: async () => ({
        default: () => <CiSettingsSectionTab section="pipelines" />,
      }),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'ci-runs',
      title: this.t('CI Gate Runs & Approvals'),
      sort: 50,
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
      componentLoader: async () => ({
        default: () => <CiSettingsSectionTab section="runs" />,
      }),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_MENU_KEY}.ci-pipelines`);
  }
}

export default PluginWorkflowCiClientV2;
