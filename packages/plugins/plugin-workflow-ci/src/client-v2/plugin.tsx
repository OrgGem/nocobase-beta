/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Application, ExtendCollectionsProvider, Plugin } from '@nocobase/client-v2';
import React from 'react';
import { allWorkflowCiCollections } from '../shared/collection-schemas';
import { CI_MANAGER_ACL_SNIPPET, NAMESPACE } from '../shared/constants';
import { WorkflowCiRuntimeProvider } from '../shared/runtime-context';
import { CiPipelinesSettingsView } from '../shared/ui/CiPipelinesSettingsView';
import { useT, useV2ApiAdapter } from './locale';
import { registerWorkflowCiInstructionsV2, type WorkflowRegistryV2Like } from './workflow';

const MENU_KEY = 'workflow-ci';

const CiSettingsSectionTab: React.FC<{ section: 'pipelines' | 'runs' }> = ({ section }) => {
  const api = useV2ApiAdapter();
  const t = useT();
  return (
    <WorkflowCiRuntimeProvider api={api} t={t}>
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

    this.pluginSettingsManager.addMenuItem({
      key: MENU_KEY,
      title: this.t('CI Testing & Quality Gate'),
      icon: 'SafetyCertificateOutlined',
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: MENU_KEY,
      key: 'pipelines',
      title: this.t('CI Pipelines & Webhooks'),
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
      componentLoader: async () => ({
        default: () => <CiSettingsSectionTab section="pipelines" />,
      }),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: MENU_KEY,
      key: 'runs',
      title: this.t('CI Gate Runs & Approvals'),
      aclSnippet: CI_MANAGER_ACL_SNIPPET,
      componentLoader: async () => ({
        default: () => <CiSettingsSectionTab section="runs" />,
      }),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, MENU_KEY);
  }
}

export default PluginWorkflowCiClientV2;
