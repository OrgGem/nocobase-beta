/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client-v2';
import { NODE, TOOL } from '../shared/protocol';
import { invokeBrowser } from './executions';
import { SandboxCard } from './SandboxCard';
import SandboxWorkflowNode from './WorkflowNode';

export default class AiSandboxClient extends Plugin {
  async load() {
    this.ai.toolsManager.registerTools(TOOL, { invoke: invokeBrowser, ui: { card: SandboxCard } });
    this.pm
      .get<{ registerInstruction(name: string, node: typeof SandboxWorkflowNode): void }>('workflow')
      .registerInstruction(NODE, SandboxWorkflowNode);
  }
}
