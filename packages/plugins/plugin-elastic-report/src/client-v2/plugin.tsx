/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Application, Plugin } from '@nocobase/client-v2';
import type PluginAIClient from '@nocobase/plugin-ai/client-v2';
import {
  ACL_SNIPPET,
  BLOCK_ADDED_EVENT,
  BLOCK_SETTINGS_EVENT,
  PLUGIN_NAME,
  REPORT_DESTINATION_CONTEXT,
  SETTINGS_MENU_KEY,
} from '../shared/constants';
import { ReportSelect } from './components/ReportSelect';
import { reportDestinationContext } from './report-destination';
import type { ElasticReportBlockModelProps } from './models/ElasticReportBlockModel';
import type { WorkflowClientRegistry } from './workflow/instructions';

export class PluginElasticReportClient extends Plugin<Record<string, never>, Application> {
  async load() {
    this.app.pm
      ?.get<PluginAIClient>('ai')
      ?.aiManager?.registerWorkContext(REPORT_DESTINATION_CONTEXT, reportDestinationContext);
    this.app.eventBus?.addEventListener(`ws:message:${BLOCK_ADDED_EVENT}`, async (event: Event) => {
      const detail = (event as CustomEvent<{ gridUid: string; blockUid: string }>).detail;
      const grid = detail && this.flowEngine.getModel(detail.gridUid, true);
      if (grid?.use !== 'BlockGridModel' || grid.findSubModel('items', (item) => item.uid === detail.blockUid)) return;
      const child = await grid.flowEngine.loadModel({ uid: detail.blockUid });
      if (
        child?.use === 'ElasticReportBlockModel' &&
        child.parentId === grid.uid &&
        !grid.findSubModel('items', (item) => item.uid === child.uid)
      ) {
        grid.addSubModel('items', child);
        grid.refresh();
      }
    });
    this.app.eventBus?.addEventListener(`ws:message:${BLOCK_SETTINGS_EVENT}`, (event: Event) => {
      const detail = (event as CustomEvent<{ blockUid: string; changes: ElasticReportBlockModelProps }>).detail;
      const model = detail && this.flowEngine.getModel(detail.blockUid, true);
      if (model?.use === 'ElasticReportBlockModel') {
        model.setStepParams('elasticReportBlockSettings', 'editReport', { ...detail.changes });
        model.setProps(detail.changes);
      }
    });
    this.flowEngine.flowSettings?.registerComponents?.({
      ElasticReportSelect: ReportSelect,
    });

    this.flowEngine.registerModelLoaders({
      ElasticReportBlockModel: {
        extends: 'BlockModel',
        loader: () => import('./models/ElasticReportBlockModel'),
      },
      ElasticFilterBarBlockModel: {
        extends: 'BlockModel',
        loader: () => import('./models/ElasticFilterBarBlockModel'),
      },
    });

    const title = this.t('Elastic Report');

    this.pluginSettingsManager.addMenuItem({
      key: SETTINGS_MENU_KEY,
      title,
      icon: 'BarChartOutlined',
      aclSnippet: ACL_SNIPPET,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SETTINGS_MENU_KEY,
      key: 'index',
      title,
      aclSnippet: ACL_SNIPPET,
      componentLoader: () => import('./pages/ElasticReportManager'),
    });

    if (typeof this.pluginSettingsManager.setPluginSettingsLink === 'function') {
      const names = new Set(
        [PLUGIN_NAME, SETTINGS_MENU_KEY, this.options?.name, this.options?.packageName].filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0,
        ),
      );
      for (const pluginName of names) {
        this.pluginSettingsManager.setPluginSettingsLink(pluginName, SETTINGS_MENU_KEY);
      }
    }

    const workflow = (
      this.app as unknown as {
        pm?: { get?: (name: string) => WorkflowClientRegistry | undefined };
      }
    ).pm?.get?.('workflow');
    if (workflow && typeof workflow.registerInstruction === 'function') {
      const { registerElasticReportWorkflowInstructions } = await import('./workflow/instructions');
      registerElasticReportWorkflowInstructions(workflow);
    }
  }
}

export default PluginElasticReportClient;
