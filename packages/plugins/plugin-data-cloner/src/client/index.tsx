// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { DatabaseOutlined } from '@ant-design/icons';
import { Plugin } from '@nocobase/client';
import { Instruction, type VariableOption } from '@nocobase/plugin-workflow/client';
import { DataClonerNodeFieldset, buildDataClonerVariables } from '../client-v2/plugin';
import { ClonerManager } from './ClonerManager';

const DATA_CLONER_ACL_SNIPPET = 'pm.plugin-data-cloner';
const DATA_CLONER_INSTRUCTION_KEY = 'data-cloner-sync';

class DataClonerSyncInstructionV1 extends Instruction {
  title = '{{t("Execute Data Clone Task", { ns: "plugin-data-cloner" })}}';
  type = DATA_CLONER_INSTRUCTION_KEY;
  group = 'extended';
  icon = (<DatabaseOutlined />);
  description = '{{t("Synchronize batch data cloning via NocoBase Workflow queue", { ns: "plugin-data-cloner" })}}';
  FieldsetLoader = async () => ({ default: DataClonerNodeFieldset });
  useVariables(node: { key: string; title?: string }): VariableOption {
    return buildDataClonerVariables(node);
  }
}

export class PluginDataClonerClient extends Plugin {
  async load() {
    this.app.pm
      .get<{ registerInstruction?: (name: string, instruction: typeof DataClonerSyncInstructionV1) => void }>(
        'workflow',
      )
      ?.registerInstruction?.(DATA_CLONER_INSTRUCTION_KEY, DataClonerSyncInstructionV1);

    this.app.pluginSettingsManager.add('data-cloner', {
      title: this.t('Data Cloner'),
      icon: 'DatabaseOutlined',
      aclSnippet: DATA_CLONER_ACL_SNIPPET,
      Component: ClonerManager,
    });
  }
}

export default PluginDataClonerClient;
