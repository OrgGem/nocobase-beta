/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { Plugin } from '@nocobase/client';
import type AIPlugin from '@nocobase/plugin-ai/client';
import type Workflow from '@nocobase/plugin-workflow/client';
import { NS, RECORD_NODE, TAB_CONTEXT, TOOLS } from '../shared/constants';
import { createTabContext, planCard, RecordActionInstruction, Settings } from '../client-v2/builder';
export default class extends Plugin {
  async load() {
    this.app.pm.get<AIPlugin>('ai')?.aiManager?.registerWorkContext(TAB_CONTEXT, createTabContext(this.app.apiClient));
    this.ai.toolsManager.registerTools(TOOLS[4], { ui: { card: planCard(this.app.apiClient, this.flowEngine) } });
    this.app.pm.get<Workflow>('workflow')?.registerInstruction(RECORD_NODE, RecordActionInstruction);
    this.app.pluginSettingsManager.add(NS, {
      title: this.t('App Builder Advance'),
      icon: 'BuildOutlined',
      aclSnippet: 'pm.' + this.options.name,
      Component: () => <Settings api={this.app.apiClient} />,
    });
  }
}
