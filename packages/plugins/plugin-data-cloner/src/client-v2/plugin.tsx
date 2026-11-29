// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Alert } from 'antd';
import { Application, Plugin } from '@nocobase/client-v2';
import { Instruction } from '@nocobase/plugin-workflow/client-v2';
import { useDataClonerTranslation } from './locale';

const DATA_CLONER_ACL_SNIPPET = 'pm.plugin-data-cloner';
const DATA_CLONER_INSTRUCTION_KEY = 'data-cloner-sync';

const DataClonerNodeFieldset: React.FC = () => {
  const t = useDataClonerTranslation();
  return (
    <Alert
      type="info"
      showIcon
      message={t(
        'This node is managed by Data Cloner to execute queued synchronization runs sequentially across cluster workers. No manual configuration is required.',
      )}
    />
  );
};

class DataClonerSyncInstructionV2 extends Instruction {
  title = '{{t("Execute Data Clone Task", { ns: "plugin-data-cloner" })}}';
  type = DATA_CLONER_INSTRUCTION_KEY;
  group = 'extended';
  description = '{{t("Synchronize batch data cloning via NocoBase Workflow queue", { ns: "plugin-data-cloner" })}}';
  FieldsetLoader = async () => ({ default: DataClonerNodeFieldset });
}

export class PluginDataClonerClient extends Plugin<Record<string, never>, Application> {
  async load() {
    this.app.pm
      .get<{ registerInstruction?: (name: string, instruction: typeof DataClonerSyncInstructionV2) => void }>(
        'workflow',
      )
      ?.registerInstruction?.(DATA_CLONER_INSTRUCTION_KEY, DataClonerSyncInstructionV2);

    this.pluginSettingsManager.addMenuItem({
      key: 'data-cloner',
      title: this.t('Data Cloner'),
      icon: 'DatabaseOutlined',
      aclSnippet: DATA_CLONER_ACL_SNIPPET,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'data-cloner',
      key: 'index',
      title: this.t('Data Cloner'),
      aclSnippet: DATA_CLONER_ACL_SNIPPET,
      componentLoader: () => import('./ClonerManager').then((m) => ({ default: m.ClonerManager })),
    });

    this.pluginSettingsManager.setPluginSettingsLink?.('plugin-data-cloner', 'data-cloner');
  }
}

export default PluginDataClonerClient;
