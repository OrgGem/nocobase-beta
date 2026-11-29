// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import { BuildUITemplateManager } from './BuildUITemplateManager';

export class PluginBuildUITemplateClient extends Plugin {
  async load() {
    this.app.pluginSettingsManager.add('ai-build-ui-template', {
      icon: 'LayoutOutlined',
      title: '{{t("Build UI Template", { ns: ["build-ui-template", "plugin-build-ui-template"] })}}',
      Component: BuildUITemplateManager,
      aclSnippet: 'pm.ai-build-ui-template',
    });
  }
}

export default PluginBuildUITemplateClient;
