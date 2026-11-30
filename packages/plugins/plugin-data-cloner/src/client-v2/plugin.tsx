// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { DatabaseOutlined } from '@ant-design/icons';
import { Alert, Descriptions, Space, Tag, Typography } from 'antd';
import { Application, Plugin } from '@nocobase/client-v2';
import {
  Instruction,
  NodeDefaultView,
  type FlowNodeModel,
  type VariableOption,
} from '@nocobase/plugin-workflow/client-v2';
import { useDataClonerTranslation } from './locale';

const DATA_CLONER_ACL_SNIPPET = 'pm.plugin-data-cloner';
const DATA_CLONER_INSTRUCTION_KEY = 'data-cloner-sync';

export const DataClonerNodeFieldset: React.FC = () => {
  const t = useDataClonerTranslation();
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={t(
          'This node is managed by Data Cloner to execute queued synchronization runs sequentially across cluster workers. No manual configuration is required.',
        )}
      />
      <Descriptions size="small" column={1} bordered title={t('Node I/O Contract')}>
        <Descriptions.Item label={t('Trigger Input')}>
          <Typography.Text code>{'{{$context.data.id}}'}</Typography.Text>{' '}
          <Typography.Text type="secondary">({t('clone_task_runs record ID')})</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label={t('Job Outputs')}>
          <Space size={[4, 4]} wrap>
            <Tag>runId</Tag>
            <Tag>taskId</Tag>
            <Tag>sourceDataSource</Tag>
            <Tag>targetDataSource</Tag>
            <Tag color="blue">status</Tag>
            <Tag>completedTables</Tag>
            <Tag>totalTables</Tag>
            <Tag>durationMs</Tag>
            <Tag color="red">failedTables</Tag>
            <Tag color="red">error</Tag>
          </Space>
        </Descriptions.Item>
      </Descriptions>
    </Space>
  );
};

function DataClonerNodeComponent({ data }: { data: FlowNodeModel }) {
  const t = useDataClonerTranslation();
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={{ marginTop: 4 }}>
          <Tag color="purple" style={{ marginInlineEnd: 0 }}>
            {t('Trigger')}: clone_task_runs
          </Tag>
        </div>
      }
    />
  );
}

export function buildDataClonerVariables({ key, title }: { key: string; title?: string }): VariableOption {
  return {
    value: key,
    label: title || key,
    children: [
      { value: 'runId', label: '{{t("Run ID", { ns: "plugin-data-cloner" })}}' },
      { value: 'taskId', label: '{{t("Task ID", { ns: "plugin-data-cloner" })}}' },
      { value: 'sourceDataSource', label: '{{t("Source DataSource", { ns: "plugin-data-cloner" })}}' },
      { value: 'targetDataSource', label: '{{t("Target DataSource", { ns: "plugin-data-cloner" })}}' },
      { value: 'status', label: '{{t("Status", { ns: "plugin-data-cloner" })}}' },
      { value: 'completedTables', label: '{{t("Completed Tables", { ns: "plugin-data-cloner" })}}' },
      { value: 'totalTables', label: '{{t("Total Tables", { ns: "plugin-data-cloner" })}}' },
      { value: 'durationMs', label: '{{t("Duration (ms)", { ns: "plugin-data-cloner" })}}' },
      { value: 'error', label: '{{t("Error", { ns: "plugin-data-cloner" })}}' },
    ],
  };
}

class DataClonerSyncInstructionV2 extends Instruction {
  title = '{{t("Execute Data Clone Task", { ns: "plugin-data-cloner" })}}';
  type = DATA_CLONER_INSTRUCTION_KEY;
  group = 'extended';
  icon = (<DatabaseOutlined />);
  description = '{{t("Synchronize batch data cloning via NocoBase Workflow queue", { ns: "plugin-data-cloner" })}}';
  ComponentLoader = async () => ({ default: DataClonerNodeComponent });
  FieldsetLoader = async () => ({ default: DataClonerNodeFieldset });
  useVariables(node: { key: string; title?: string }): VariableOption {
    return buildDataClonerVariables(node);
  }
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
