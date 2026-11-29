/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import type { ToolsOptions } from '@nocobase/client-v2';
import { NODE, TOOL } from '../shared/protocol';
import { invokeBrowser } from '../client-v2/executions';
import { SandboxCard } from '../client-v2/SandboxCard';
import SandboxWorkflowNode from '../client-v2/WorkflowNode';

type AiToolsHost = { aiManager?: { toolsManager: { registerTools(name: string, options: ToolsOptions): void } } };

export default class AiSandboxClient extends Plugin {
  async load() {
    (this.app as unknown as AiToolsHost).aiManager?.toolsManager.registerTools(TOOL, {
      invoke: invokeBrowser,
      ui: { card: SandboxCard },
    });
    this.app.pm
      .get<{ registerInstruction(name: string, node: typeof SandboxWorkflowNode): void }>('workflow')
      .registerInstruction(NODE, SandboxWorkflowNode);
  }
}
