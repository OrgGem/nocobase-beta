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
import { allTestManagerCollections } from '../shared/collection-schemas';
import { NAMESPACE, TEST_MANAGER_ACL_SNIPPET } from '../shared/constants';
import { TestManagerRuntimeProvider } from '../shared/runtime-context';
import { TestManagerSettingsView } from '../shared/ui/TestManagerSettingsView';
import {
  TestDiffInspectorBlockModel,
  TestPipelineMonitorBlockModel,
  TestReportOverviewBlockModel,
} from './blocks/TestBlockModels';
import { useT, useV2ApiAdapter } from './locale';
import { registerTestWorkflowInstructionV2, type WorkflowRegistryV2Like } from './workflow';

const SHARED_MENU_KEY = 'test-manager';

const SettingsSectionTab: React.FC<{ section: 'tenants' | 'suites' | 'workbench' }> = ({ section }) => {
  const app = useApp();
  const api = useV2ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestManagerSettingsView section={section} />
    </TestManagerRuntimeProvider>
  );
};

export class PluginTestManagerClientV2 extends Plugin<Record<string, never>, Application> {
  async load() {
    const pluginName = this.options?.name || NAMESPACE;

    this.app.addProvider(ExtendCollectionsProvider, {
      collections: allTestManagerCollections,
    });

    this.flowEngine.registerModels({
      TestPipelineMonitorBlockModel,
      TestReportOverviewBlockModel,
      TestDiffInspectorBlockModel,
    });

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowRegistryV2Like
      | undefined;
    if (workflow) {
      registerTestWorkflowInstructionV2(workflow);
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
      key: 'tenants',
      title: this.t('Tenants & Postgres Schema'),
      sort: 10,
      aclSnippet: TEST_MANAGER_ACL_SNIPPET,
      componentLoader: async () => ({
        default: () => <SettingsSectionTab section="tenants" />,
      }),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'suites',
      title: this.t('Suites, Cases & Datasets'),
      sort: 20,
      aclSnippet: TEST_MANAGER_ACL_SNIPPET,
      componentLoader: async () => ({
        default: () => <SettingsSectionTab section="suites" />,
      }),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'workbench',
      title: this.t('Runs & Diff Workbench'),
      sort: 30,
      aclSnippet: TEST_MANAGER_ACL_SNIPPET,
      componentLoader: async () => ({
        default: () => <SettingsSectionTab section="workbench" />,
      }),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_MENU_KEY}.tenants`);
  }
}

export default PluginTestManagerClientV2;
