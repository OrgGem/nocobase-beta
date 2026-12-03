/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin, Application } from '@nocobase/client-v2';
import type { PluginWorkflowClientV2 } from '@nocobase/plugin-workflow/client-v2';
import { NAMESPACE } from '../shared/constants';
import { OcrVerifyBlockModel } from './block/OcrVerifyBlockModel';

export class PluginOcrVerifyBlockClient extends Plugin<Record<string, never>, Application> {
  async load() {
    this.flowEngine.registerModels({ OcrVerifyBlockModel });
    const workflow = this.app.pm.get<PluginWorkflowClientV2>('workflow');
    const manual = this.app.pm.get<{ options: { name?: string } }>('workflow-manual');
    if (workflow && manual) {
      const { registerWorkflow } = await import('./workflow');
      // Static imports make the optional workflow module a required dependency of the entire AMD block bundle.
      const runtime = await new Promise<typeof import('@nocobase/plugin-workflow/client-v2')>((resolve, reject) => {
        this.app.requirejs.requirejs(['@nocobase/plugin-workflow/client-v2'], resolve, reject);
      });
      registerWorkflow(workflow, runtime, this.app.eventBus, manual.options.name || 'workflow-manual');
    }
    this.pluginSettingsManager.addMenuItem({
      key: 'ocr-verify-block',
      title: this.t('OCR Verify Block'),
      icon: 'FileSearchOutlined',
      aclSnippet: `pm.${NAMESPACE}.settings`,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'ocr-verify-block',
      key: 'index',
      title: this.t('OCR Verify Block'),

      componentLoader: () => import('./pages/SettingsPage'),
    });
  }
}

export default PluginOcrVerifyBlockClient;
