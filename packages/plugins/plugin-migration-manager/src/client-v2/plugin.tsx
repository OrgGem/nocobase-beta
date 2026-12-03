/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Application, Plugin } from '@nocobase/client-v2';
import type { Instruction } from '@nocobase/plugin-workflow/client-v2';
import { ACL_SNIPPET } from '../shared/constants';
import { registerInstructionsV2, type WorkflowRegistryLike } from './instructions';

export class PluginMigrationManagerClient extends Plugin<Record<string, never>, Application> {
  async load() {
    this.pluginSettingsManager.addMenuItem({
      key: 'migration-manager',
      title: this.t('Migration Manager'),
      icon: 'SwapOutlined',
      aclSnippet: ACL_SNIPPET,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'migration-manager',
      key: 'index',
      title: this.t('Migration Manager'),
      aclSnippet: ACL_SNIPPET,
      componentLoader: () => import('./pages/MigrationPage'),
    });

    try {
      const wf = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
        | WorkflowRegistryLike<Instruction>
        | undefined;
      if (wf) {
        registerInstructionsV2(wf);
      }
    } catch {
      // Workflow plugin optional
    }
  }
}

export default PluginMigrationManagerClient;
