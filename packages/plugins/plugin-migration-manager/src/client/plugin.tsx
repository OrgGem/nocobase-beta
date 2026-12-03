/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import type { Instruction } from '@nocobase/plugin-workflow/client';
import React from 'react';
import type { WorkflowRegistryLike } from '../client-v2/instructions';
import { ACL_SNIPPET } from '../shared/constants';
import { registerInstructionsV1 } from './instructions';

const MigrationPage = React.lazy(() => import('../client-v2/pages/MigrationPage'));

export class PluginMigrationManagerLegacyClient extends Plugin {
  async load() {
    this.app.pluginSettingsManager.add('migration-manager', {
      title: this.t('Migration Manager'),
      icon: 'SwapOutlined',
      aclSnippet: ACL_SNIPPET,
    });

    this.app.pluginSettingsManager.add('migration-manager.index', {
      title: this.t('Migration Manager'),
      Component: MigrationPage,
      aclSnippet: ACL_SNIPPET,
    });

    try {
      const wf = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
        | WorkflowRegistryLike<Instruction>
        | undefined;
      if (wf) {
        registerInstructionsV1(wf);
      }
    } catch {
      // Workflow plugin optional
    }
  }
}

export default PluginMigrationManagerLegacyClient;
