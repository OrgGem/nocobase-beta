// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/client-v2';
import type { Instruction } from '@nocobase/plugin-workflow/client-v2';
import { registerInstructions, type DuWorkflowClientRegistry } from './instructions';

export default class PluginWorkflowDocumentUnderstandingClientV2 extends Plugin {
  async load() {
    const workflow = this.app.pm.get<
      DuWorkflowClientRegistry & {
        getInstruction(type: string): Instruction | undefined;
      }
    >('workflow');
    if (workflow) registerInstructions(workflow);
  }
}
