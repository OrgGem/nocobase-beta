// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client';
import { registerInstructions, type DuWorkflowClientRegistry } from './instructions';

export default class PluginWorkflowDocumentUnderstandingClient extends Plugin {
  async load() {
    const workflow = this.app.pm.get<DuWorkflowClientRegistry>('workflow');
    if (workflow) registerInstructions(workflow);
  }
}
