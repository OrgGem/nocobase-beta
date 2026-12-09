// SPDX-License-Identifier: Apache-2.0

import { Application, Plugin } from '@nocobase/client-v2';
import type React from 'react';
import type { Instruction } from '@nocobase/plugin-workflow/client-v2';
import DocumentUnderstandingInstruction from './workflow/DocumentUnderstandingInstruction';

type WorkflowClientV2Like = {
  registerInstruction?: (type: string, instruction: Instruction | { new (): Instruction }) => void;
};

export class PluginDocumentUnderstandingClient extends Plugin<Record<string, never>, Application> {
  async load() {
    const acl = this.app.pm.get('@nocobase/plugin-acl') as
      | {
          settingsUI?: {
            addPermissionsTab?: (options: {
              key: string;
              label: string;
              sort: number;
              componentLoader: () => Promise<{
                default: React.ComponentType<{ activeRole?: { name?: string } | null }>;
              }>;
            }) => void;
          };
        }
      | undefined;
    acl?.settingsUI?.addPermissionsTab?.({
      key: 'documentUnderstanding',
      label: String(this.t('Document Understanding')),
      sort: 26,
      componentLoader: () => import('./components/RolePermissionsTab'),
    });
    this.pluginSettingsManager.addMenuItem({
      key: 'document-understanding',
      title: this.t('Document Understanding'),
      icon: 'FileSearchOutlined',
      aclSnippet: `pm.${this.options.name || 'document-understanding'}`,
    });

    this.pluginSettingsManager.addPageTabItem({
      menuKey: 'document-understanding',
      key: 'index',
      title: this.t('Document Understanding'),
      componentLoader: () => import('./components/PluginSettings'),
      aclSnippet: `pm.${this.options.name || 'document-understanding'}`,
    });

    this.router.add('admin.du-workspace', {
      path: '/admin/du',
      componentLoader: () => import('./components/PluginSettings'),
    });

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowClientV2Like
      | undefined;
    workflow?.registerInstruction?.('document-understanding', DocumentUnderstandingInstruction);
  }
}

export default PluginDocumentUnderstandingClient;
