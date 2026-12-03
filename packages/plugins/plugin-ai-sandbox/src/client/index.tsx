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
import { BROWSER_ACT_TOOL, BROWSER_OPEN_TOOL, BROWSER_SEARCH_TOOL } from '../shared/browser-protocol';
import { NODE, TOOL } from '../shared/protocol';
import { BrowserSandboxCard } from '../client-v2/BrowserSandboxCard';
import { invokeBrowserAct, invokeBrowserOpen, invokeBrowserSearch } from '../client-v2/browser-session';
import { invokeBrowser } from '../client-v2/executions';
import { SandboxCard } from '../client-v2/SandboxCard';
import SandboxWorkflowNode from '../client-v2/WorkflowNode';

type AiToolsHost = { aiManager?: { toolsManager: { registerTools(name: string, options: ToolsOptions): void } } };

export default class AiSandboxClient extends Plugin {
  async load() {
    const toolsManager = (this.app as unknown as AiToolsHost).aiManager?.toolsManager;
    toolsManager?.registerTools(TOOL, { invoke: invokeBrowser, ui: { card: SandboxCard } });
    toolsManager?.registerTools(BROWSER_SEARCH_TOOL, {
      invoke: invokeBrowserSearch,
      ui: { card: BrowserSandboxCard },
    });
    toolsManager?.registerTools(BROWSER_OPEN_TOOL, {
      invoke: invokeBrowserOpen,
      ui: { card: BrowserSandboxCard },
    });
    toolsManager?.registerTools(BROWSER_ACT_TOOL, {
      invoke: invokeBrowserAct,
      ui: { card: BrowserSandboxCard },
    });
    this.app.pm
      .get<{ registerInstruction(name: string, node: typeof SandboxWorkflowNode): void }>('workflow')
      .registerInstruction(NODE, SandboxWorkflowNode);
  }
}
