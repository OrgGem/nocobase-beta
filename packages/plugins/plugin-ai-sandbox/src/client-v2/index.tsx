/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client-v2';
import { BROWSER_ACT_TOOL, BROWSER_OPEN_TOOL, BROWSER_SEARCH_TOOL } from '../shared/browser-protocol';
import { NODE, TOOL } from '../shared/protocol';
import { BrowserSandboxCard } from './BrowserSandboxCard';
import { invokeBrowserAct, invokeBrowserOpen, invokeBrowserSearch } from './browser-session';
import { invokeBrowser } from './executions';
import { SandboxCard } from './SandboxCard';
import SandboxWorkflowNode from './WorkflowNode';

export default class AiSandboxClient extends Plugin {
  async load() {
    this.ai.toolsManager.registerTools(TOOL, { invoke: invokeBrowser, ui: { card: SandboxCard } });
    this.ai.toolsManager.registerTools(BROWSER_SEARCH_TOOL, {
      invoke: invokeBrowserSearch,
      ui: { card: BrowserSandboxCard },
    });
    this.ai.toolsManager.registerTools(BROWSER_OPEN_TOOL, {
      invoke: invokeBrowserOpen,
      ui: { card: BrowserSandboxCard },
    });
    this.ai.toolsManager.registerTools(BROWSER_ACT_TOOL, {
      invoke: invokeBrowserAct,
      ui: { card: BrowserSandboxCard },
    });
    this.pm
      .get<{ registerInstruction(name: string, node: typeof SandboxWorkflowNode): void }>('workflow')
      .registerInstruction(NODE, SandboxWorkflowNode);
  }
}
