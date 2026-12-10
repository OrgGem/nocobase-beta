// SPDX-License-Identifier: Apache-2.0

import { ExtendCollectionsProvider, Plugin } from '@nocobase/client-v2';
import type { Instruction, TaskTypeOptions } from '@nocobase/plugin-workflow/client-v2';
import { NativeManualInstruction, registerInstructions, type ReviewWorkflowClient } from './instructions';
import { reviewApprovalTaskType } from './Approvals';
import { reviewApprovalCollection, reviewRequestCollection } from '../common/review-request-collection';
import { installReviewTestFieldset } from './ReviewTestFieldset';

const SHARED_MENU_KEY = 'ci-deployment';

export default class PluginWorkflowGitReviewClientV2 extends Plugin {
  async load() {
    const pluginName = this.options?.name || 'plugin-workflow-git-review';
    this.app.addProvider(ExtendCollectionsProvider, {
      collections: [reviewRequestCollection, reviewApprovalCollection],
    });
    const workflow = this.app.pm.get<
      ReviewWorkflowClient & {
        getTriggerOptions?(type: string): Parameters<typeof installReviewTestFieldset>[0];
        getInstruction(type: string): Instruction | undefined;
        registerTaskType(type: string, option: TaskTypeOptions): void;
      }
    >('workflow');
    if (workflow) {
      installReviewTestFieldset(workflow.getTriggerOptions?.('collection'));
      registerInstructions(workflow);
      if (!workflow.getInstruction('manual')) workflow.registerInstruction('manual', NativeManualInstruction);
      workflow.registerTaskType('git-review-approval', reviewApprovalTaskType);
    }
    if (!this.pluginSettingsManager.has?.(SHARED_MENU_KEY)) {
      this.pluginSettingsManager.addMenuItem({
        key: SHARED_MENU_KEY,
        title: this.t('CI & Deployment'),
        icon: 'CloudServerOutlined',
        showTabs: true,
      });
    }
    this.pluginSettingsManager.addPageTabItem({
      menuKey: SHARED_MENU_KEY,
      key: 'git-review-workflows',
      title: this.t('Git Review Workflows'),
      sort: 60,
      aclSnippet: 'pm.plugin-workflow-git-review.manage',
      componentLoader: () => import('./Settings'),
    });
    this.pluginSettingsManager.setPluginSettingsLink?.(pluginName, `${SHARED_MENU_KEY}.git-review-workflows`);
    if (pluginName !== 'workflow-git-review') {
      this.pluginSettingsManager.setPluginSettingsLink?.(
        'workflow-git-review',
        `${SHARED_MENU_KEY}.git-review-workflows`,
      );
    }
  }
}
