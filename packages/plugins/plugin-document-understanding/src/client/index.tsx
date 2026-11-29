// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Plugin } from '@nocobase/client';
import { RolePolicyEditor } from '../client-v2/components/RolePermissionsTab';
import type WorkflowPlugin from '@nocobase/plugin-workflow/client';
import V2DocumentUnderstandingInstruction from '../client-v2/workflow/DocumentUnderstandingInstruction';

class LegacyDocumentUnderstandingInstruction extends V2DocumentUnderstandingInstruction {}

export class PluginDocumentUnderstandingClient extends Plugin {
  async load() {
    const acl = this.app.pm.get('@nocobase/plugin-acl') as
      | {
          settingsUI?: {
            addPermissionsTab?: (
              factory: (props: {
                TabLayout: React.ComponentType<React.PropsWithChildren>;
                activeRole?: { name?: string };
              }) => { key: string; label: string; sort: number; children: React.ReactNode },
            ) => void;
          };
        }
      | undefined;
    acl?.settingsUI?.addPermissionsTab(({ TabLayout, activeRole }) => ({
      key: 'documentUnderstanding',
      label: String(this.t('Document Understanding')),
      sort: 26,
      children: (
        <TabLayout>
          <RolePolicyEditor roleName={activeRole?.name} api={this.app.apiClient} />
        </TabLayout>
      ),
    }));
    this.pluginSettingsManager.add('document-understanding', {
      title: this.t('Document Understanding'),
      icon: 'FileSearchOutlined',
      Component: React.lazy(() => import('../client-v2/components/PluginSettings')),
      aclSnippet: 'pm.document-understanding',
    });

    const workflow = (this.app.pm.get('workflow') || this.app.pm.get('@nocobase/plugin-workflow')) as
      | WorkflowPlugin
      | undefined;
    workflow?.registerInstruction?.('document-understanding', LegacyDocumentUnderstandingInstruction);
  }
}

export default PluginDocumentUnderstandingClient;
