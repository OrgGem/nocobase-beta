/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin, type DataSource } from '@nocobase/client';
import {
  TestDiffInspectorBlockModel,
  TestPipelineMonitorBlockModel,
  TestReportOverviewBlockModel,
} from './blocks/v1FlowModels';
import { allTestManagerCollections } from '../shared/collection-schemas';
import { NAMESPACE, TEST_MANAGER_ACL_SNIPPET } from '../shared/constants';
import {
  TestDiffInspectorInitializer,
  TestPipelineMonitorInitializer,
  TestReportOverviewInitializer,
} from './blocks/initializers';
import {
  testDiffInspectorSettings,
  testPipelineMonitorSettings,
  testReportOverviewSettings,
} from './blocks/schemaSettings';
import {
  TestDiffInspectorBlock,
  TestManagerSuitesTabV1,
  TestManagerTenantsTabV1,
  TestManagerWorkbenchTabV1,
  TestPipelineMonitorBlock,
  TestReportOverviewBlock,
} from './blocks/wrappers';
import { registerTestWorkflowInstructionV1, type WorkflowRegistryV1Like } from './workflow';

function registerCollectionsOnDataSource(dataSource: DataSource) {
  dataSource.collectionManager.addCollections(allTestManagerCollections);
}

export class PluginTestManagerClient extends Plugin {
  private t(key: string): string {
    return this.app.i18n.t(key, { ns: [NAMESPACE, 'client'], nsMode: 'fallback' }) as string;
  }

  async load() {
    this.app.addComponents({
      TestPipelineMonitorBlock,
      TestReportOverviewBlock,
      TestDiffInspectorBlock,
      TestPipelineMonitorInitializer,
      TestReportOverviewInitializer,
      TestDiffInspectorInitializer,
    });

    this.app.schemaSettingsManager.add(testPipelineMonitorSettings);
    this.app.schemaSettingsManager.add(testReportOverviewSettings);
    this.app.schemaSettingsManager.add(testDiffInspectorSettings);

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowRegistryV1Like
      | undefined;
    if (workflow) {
      registerTestWorkflowInstructionV1(workflow);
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
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.tenants`, {
      title: this.t('Tenants & Postgres Schema'),
      Component: TestManagerTenantsTabV1,
      sort: 10,
      aclSnippet: TEST_MANAGER_ACL_SNIPPET,
    });
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.suites`, {
      title: this.t('Suites, Cases & Datasets'),
      Component: TestManagerSuitesTabV1,
      sort: 20,
      aclSnippet: TEST_MANAGER_ACL_SNIPPET,
    });
    this.app.pluginSettingsManager.add(`${sharedMenuKey}.workbench`, {
      title: this.t('Runs & Diff Workbench'),
      Component: TestManagerWorkbenchTabV1,
      sort: 30,
      aclSnippet: TEST_MANAGER_ACL_SNIPPET,
    });

    const blockTargets = ['page:addBlock', 'popup:common:addBlock', 'mobilePage:addBlock'];
    for (const target of blockTargets) {
      this.app.schemaInitializerManager.addItem(target, 'otherBlocks.testPipelineMonitor', {
        name: 'testPipelineMonitor',
        title: this.t('Test Pipeline Monitor'),
        Component: 'TestPipelineMonitorInitializer',
      });
      this.app.schemaInitializerManager.addItem(target, 'otherBlocks.testReportOverview', {
        name: 'testReportOverview',
        title: this.t('Test Report Overview'),
        Component: 'TestReportOverviewInitializer',
      });
      this.app.schemaInitializerManager.addItem(target, 'otherBlocks.testDiffInspector', {
        name: 'testDiffInspector',
        title: this.t('Test Diff Inspector'),
        Component: 'TestDiffInspectorInitializer',
      });
    }

    try {
      this.flowEngine?.registerModels({
        TestPipelineMonitorBlockModel,
        TestReportOverviewBlockModel,
        TestDiffInspectorBlockModel,
      });
    } catch {
      // Safe fallback when FlowEngine is unavailable in legacy-only contexts
    }
  }
}

export default PluginTestManagerClient;
