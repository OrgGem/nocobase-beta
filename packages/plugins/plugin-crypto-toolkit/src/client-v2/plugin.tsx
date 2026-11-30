/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Application, Plugin } from '@nocobase/client-v2';
import type WorkflowPlugin from '@nocobase/plugin-workflow/client-v2';
import { CRYPTO_INSTRUCTION_TYPE } from '../shared/workflow';
import { CryptoToolkitInstruction } from './workflow-instruction';

const SETTINGS_KEY = 'crypto-toolkit';
const SETTINGS_ACL = 'pm.plugin-crypto-toolkit';

export class PluginCryptoToolkitClient extends Plugin<Record<string, never>, Application> {
  async load() {
    this.app.pm.get<WorkflowPlugin>('workflow')?.registerInstruction(CRYPTO_INSTRUCTION_TYPE, CryptoToolkitInstruction);
    this.pluginSettingsManager.addMenuItem({
      key: SETTINGS_KEY,
      title: this.t('Crypto Toolkit'),
      icon: 'SafetyOutlined',
      aclSnippet: SETTINGS_ACL,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SETTINGS_KEY,
      key: 'keys',
      title: this.t('Keys'),
      aclSnippet: SETTINGS_ACL,
      sort: 1,
      componentLoader: () => import('./components/KeysPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SETTINGS_KEY,
      key: 'operations',
      title: this.t('Operations'),
      aclSnippet: SETTINGS_ACL,
      sort: 10,
      componentLoader: () => import('./components/OperationsPage'),
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SETTINGS_KEY,
      key: 'certs',
      title: this.t('Certificates'),
      aclSnippet: SETTINGS_ACL,
      sort: 20,
      componentLoader: () => import('./components/CertsPage'),
    });
  }
}

export default PluginCryptoToolkitClient;
