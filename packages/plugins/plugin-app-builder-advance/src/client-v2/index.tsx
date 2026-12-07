/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Plugin, Application } from '@nocobase/client-v2';
import type AIPlugin from '@nocobase/plugin-ai/client-v2';
import type Workflow from '@nocobase/plugin-workflow/client-v2';
import { NS, RECORD_NODE, TAB_CONTEXT, TOOLS } from '../shared/constants';
import { createTabContext, planCard, RecordActionInstruction, Settings } from './builder';
export default class extends Plugin<{ name?: string }, Application> {
  async load() {
    const aclSnippet = 'pm.' + this.options.name;
    this.app.pm.get<AIPlugin>('ai')?.aiManager?.registerWorkContext(TAB_CONTEXT, createTabContext(this.app.apiClient));
    this.ai.toolsManager.registerTools(TOOLS[4], { ui: { card: planCard(this.app.apiClient, this.flowEngine) } });
    this.app.pm.get<Workflow>('workflow')?.registerInstruction(RECORD_NODE, RecordActionInstruction);
    const title = this.t('App Builder Advance');
    this.pluginSettingsManager.addMenuItem({ key: NS, title, icon: 'BuildOutlined', aclSnippet });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: NS,
      key: 'index',
      title,
      aclSnippet,
      componentLoader: async () => ({ default: () => <Settings api={this.app.apiClient} /> }),
    });
  }
}
