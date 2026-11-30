// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { LayoutOutlined } from '@ant-design/icons';
import { Plugin } from '@nocobase/client';
import { Instruction } from '@nocobase/plugin-workflow/client';
import { BuildUiTemplateNodeFieldset, buildUiTemplateVariables } from '../client-v2/plugin';
import { BUILD_UI_TEMPLATE_INSTRUCTION_KEY } from '../shared/constants';
import { BuildUITemplateManager } from './BuildUITemplateManager';

export class BuildUiTemplateInstructionV1 extends Instruction {
  title = '{{t("Generate UI Template", { ns: "plugin-build-ui-template" })}}';
  type = BUILD_UI_TEMPLATE_INSTRUCTION_KEY;
  group = 'extended';
  async = true;
  icon = (<LayoutOutlined />);
  description =
    '{{t("Generate NocoBase v2 Block or Popup UI templates asynchronously via Workflow queue", { ns: "plugin-build-ui-template" })}}';
  FieldsetLoader = async () => ({ default: BuildUiTemplateNodeFieldset });

  useVariables(node: { key: string; title: string }) {
    return buildUiTemplateVariables(node);
  }
}

export class PluginBuildUITemplateClient extends Plugin {
  async load() {
    this.app.pm
      ?.get<{ registerInstruction?: (name: string, instruction: typeof BuildUiTemplateInstructionV1) => void }>(
        'workflow',
      )
      ?.registerInstruction?.(BUILD_UI_TEMPLATE_INSTRUCTION_KEY, BuildUiTemplateInstructionV1);

    this.app.pluginSettingsManager.add('ai-build-ui-template', {
      icon: 'LayoutOutlined',
      title: '{{t("Build UI Template", { ns: ["build-ui-template", "plugin-build-ui-template"] })}}',
      Component: BuildUITemplateManager,
      aclSnippet: 'pm.ai-build-ui-template',
    });
  }
}

export default PluginBuildUITemplateClient;
