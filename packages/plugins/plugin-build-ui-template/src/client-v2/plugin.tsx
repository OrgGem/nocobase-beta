// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { LayoutOutlined } from '@ant-design/icons';
import { Alert, Descriptions, Space, Tag } from 'antd';
import { Plugin } from '@nocobase/client-v2';
import { Instruction, NodeDefaultView, type CanvasNode } from '@nocobase/plugin-workflow/client-v2';
import { useTranslation } from 'react-i18next';
import { BUILD_UI_TEMPLATE_INSTRUCTION_KEY, PLUGIN_NAMESPACE } from '../shared/constants';

const SETTINGS_MENU_KEY = 'ai-build-ui-template';
const ACL_SNIPPET = 'pm.ai-build-ui-template';
const I18N_NAMESPACES = [PLUGIN_NAMESPACE, 'build-ui-template', 'client'] as const;

const expr = (key: string) => `{{t(${JSON.stringify(key)}, { ns: "${PLUGIN_NAMESPACE}" })}}`;

export function buildUiTemplateVariables({ key, title }: { key: string; title: string }) {
  return {
    value: key,
    label: title,
    children: [
      { value: 'spaceId', label: expr('Space ID') },
      { value: 'runId', label: expr('Run ID') },
      { value: 'templateUid', label: expr('Template UID') },
      { value: 'targetUid', label: expr('Target FlowModel UID') },
      { value: 'templateName', label: expr('Template Name') },
      { value: 'templateType', label: expr('Template Type') },
      { value: 'useModel', label: expr('FlowModel Class') },
      { value: 'dataSourceKey', label: expr('Data Source') },
      { value: 'collectionName', label: expr('Collection') },
      { value: 'durationMs', label: expr('Duration (ms)') },
      { value: 'error', label: expr('Error Message') },
    ],
  };
}

function BuildUiTemplateCard({ data }: { data: CanvasNode }) {
  const { t } = useTranslation(I18N_NAMESPACES);
  const config = (data.config ?? {}) as { runId?: string | number | null };
  const runLabel =
    config.runId != null && String(config.runId).trim()
      ? `${t('Run ID')}: ${String(config.runId)}`
      : t('Trigger: aiBuildUiTemplateRuns');
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          <Tag bordered={false}>{runLabel}</Tag>
        </div>
      }
    />
  );
}

export const BuildUiTemplateNodeFieldset: React.FC = () => {
  const { t } = useTranslation(I18N_NAMESPACES);
  const inputs: Array<[string, string]> = [
    ['$context.data.id / config.runId', t('Run ID')],
    ['spaceId', t('Space Name')],
    ['llmService / model', t('LLM')],
    ['targetCollection', t('Collection')],
    ['promptRequirements', t('User Requirements')],
  ];
  const outputs: Array<[string, string]> = [
    ['templateUid', t('Template UID')],
    ['targetUid', t('Target FlowModel UID')],
    ['useModel', t('FlowModel Class')],
    ['collectionName', t('Collection')],
    ['durationMs', t('Duration (ms)')],
  ];
  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={t(
          'This node is managed by Build UI Template to execute queued UI template generation runs across cluster workers. No manual configuration is required.',
        )}
      />
      <Descriptions bordered size="small" column={1}>
        <Descriptions.Item label={t('Node inputs')}>
          <Space size={[4, 4]} wrap>
            {inputs.map(([name, label]) => (
              <Tag key={name}>
                <code>{name}</code>: {label}
              </Tag>
            ))}
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label={t('Node outputs')}>
          <Space size={[4, 4]} wrap>
            {outputs.map(([name, label]) => (
              <Tag key={name} color="blue">
                <code>{name}</code>: {label}
              </Tag>
            ))}
          </Space>
        </Descriptions.Item>
      </Descriptions>
    </Space>
  );
};

export class BuildUiTemplateInstructionV2 extends Instruction {
  title = '{{t("Generate UI Template", { ns: "plugin-build-ui-template" })}}';
  type = BUILD_UI_TEMPLATE_INSTRUCTION_KEY;
  group = 'extended';
  async = true;
  icon = (<LayoutOutlined />);
  description =
    '{{t("Generate NocoBase v2 Block or Popup UI templates asynchronously via Workflow queue", { ns: "plugin-build-ui-template" })}}';
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: BuildUiTemplateCard });
  FieldsetLoader = async () => ({ default: BuildUiTemplateNodeFieldset });

  useVariables(node: { key: string; title: string }) {
    return buildUiTemplateVariables(node);
  }
}

export class PluginBuildUiTemplateClient extends Plugin {
  async load() {
    const pluginManager = (
      this.app as unknown as {
        pm?: {
          get?: <T>(name: string) => T | undefined;
        };
      }
    )?.pm;

    pluginManager
      ?.get<{ registerInstruction?: (name: string, instruction: typeof BuildUiTemplateInstructionV2) => void }>(
        'workflow',
      )
      ?.registerInstruction?.(BUILD_UI_TEMPLATE_INSTRUCTION_KEY, BuildUiTemplateInstructionV2);

    const title = this.t('Build UI Template', {
      ns: [PLUGIN_NAMESPACE, 'build-ui-template', 'client'],
    });

    this.pluginSettingsManager.addMenuItem({
      key: SETTINGS_MENU_KEY,
      title,
      icon: 'LayoutOutlined',
      aclSnippet: ACL_SNIPPET,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: SETTINGS_MENU_KEY,
      key: 'index',
      title,
      aclSnippet: ACL_SNIPPET,
      componentLoader: () => import('./BuildUITemplateManager').then((m) => ({ default: m.BuildUITemplateManager })),
    });

    if (typeof this.pluginSettingsManager.setPluginSettingsLink === 'function') {
      const pluginNames = new Set(
        [PLUGIN_NAMESPACE, 'build-ui-template', this.options?.name, this.options?.packageName].filter(
          (value): value is string => typeof value === 'string' && value.trim().length > 0,
        ),
      );
      for (const pluginName of pluginNames) {
        this.pluginSettingsManager.setPluginSettingsLink(pluginName, SETTINGS_MENU_KEY);
      }
    }
  }
}

export default PluginBuildUiTemplateClient;
