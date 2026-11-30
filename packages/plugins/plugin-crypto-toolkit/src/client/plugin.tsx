/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import type WorkflowPlugin from '@nocobase/plugin-workflow/client';
import { CRYPTO_INSTRUCTION_TYPE } from '../shared/workflow';
import { CryptoToolkitInstruction } from './workflow-instruction';

const SETTINGS_KEY = 'crypto-toolkit';
const SETTINGS_ACL = 'pm.plugin-crypto-toolkit';

export class PluginCryptoToolkitClient extends Plugin {
  async load() {
    this.app.pm.get<WorkflowPlugin>('workflow')?.registerInstruction(CRYPTO_INSTRUCTION_TYPE, CryptoToolkitInstruction);
    this.app.pluginSettingsManager.add(SETTINGS_KEY, {
      title: this.t('Crypto Toolkit'),
      icon: 'SafetyOutlined',
      aclSnippet: SETTINGS_ACL,
    });

    this.app.pluginSettingsManager.add(`${SETTINGS_KEY}.keys`, {
      title: this.t('Keys'),
      aclSnippet: SETTINGS_ACL,
      componentLoader: () => import('../client-v2/components/KeysPage'),
    });

    this.app.pluginSettingsManager.add(`${SETTINGS_KEY}.operations`, {
      title: this.t('Operations'),
      aclSnippet: SETTINGS_ACL,
      componentLoader: () => import('../client-v2/components/OperationsPage'),
    });

    this.app.pluginSettingsManager.add(`${SETTINGS_KEY}.certs`, {
      title: this.t('Certificates'),
      aclSnippet: SETTINGS_ACL,
      componentLoader: () => import('../client-v2/components/CertsPage'),
    });
  }
}

export default PluginCryptoToolkitClient;
