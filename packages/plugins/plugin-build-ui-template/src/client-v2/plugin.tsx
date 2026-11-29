// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Alert } from 'antd';
import { Plugin } from '@nocobase/client-v2';
import { Instruction } from '@nocobase/plugin-workflow/client-v2';
import { useTranslation } from 'react-i18next';
import { BUILD_UI_TEMPLATE_INSTRUCTION_KEY, PLUGIN_NAMESPACE } from '../shared/constants';

const SETTINGS_MENU_KEY = 'ai-build-ui-template';
const ACL_SNIPPET = 'pm.ai-build-ui-template';
const I18N_NAMESPACES = [PLUGIN_NAMESPACE, 'build-ui-template', 'client'] as const;

export const BuildUiTemplateNodeFieldset: React.FC = () => {
  const { t } = useTranslation(I18N_NAMESPACES);
  return (
    <Alert
      type="info"
      showIcon
      message={t(
        'This node is managed by Build UI Template to execute queued UI template generation runs across cluster workers. No manual configuration is required.',
      )}
    />
  );
};

export class BuildUiTemplateInstructionV2 extends Instruction {
  title = '{{t("Generate UI Template", { ns: "plugin-build-ui-template" })}}';
  type = BUILD_UI_TEMPLATE_INSTRUCTION_KEY;
  group = 'extended';
  description =
    '{{t("Generate NocoBase v2 Block or Popup UI templates asynchronously via Workflow queue", { ns: "plugin-build-ui-template" })}}';
  FieldsetLoader = async () => ({ default: BuildUiTemplateNodeFieldset });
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
