/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import { executeCodeRemote, type CodeRequest, type CodeInvoke } from './code-runner';
import { NODE } from '../shared/protocol';
import { serveAsset } from './assets';
import { browserSandboxTools } from './browser-tools';
import SandboxInstruction from './instruction';
import { browserTool } from './tool';
import { executeSkillRemote, type SkillRequest } from './skill-runner';

export default class AiSandboxPlugin extends Plugin {
  runSkill(request: SkillRequest, signal?: AbortSignal) {
    return executeSkillRemote(
      request,
      {
        url: process.env.AI_SANDBOX_RUNNER_URL,
        token: process.env.AI_SANDBOX_RUNNER_TOKEN,
      },
      signal,
    );
  }

  runCode(request: CodeRequest, invoke: CodeInvoke, signal?: AbortSignal) {
    return executeCodeRemote(
      request,
      invoke,
      {
        url: process.env.AI_SANDBOX_RUNNER_URL,
        token: process.env.AI_SANDBOX_RUNNER_TOKEN,
      },
      signal,
    );
  }

  async load() {
    this.app.resourceManager.define({ name: 'aiSandbox', actions: { asset: serveAsset } });
    // Opaque-origin frames cannot send app credentials. Only the fixed public runtime assets are exposed.
    this.app.acl.allow('aiSandbox', 'asset', 'public');
    this.app.aiManager.toolsManager.registerTools([browserTool, ...browserSandboxTools]);
    const workflow = this.app.pm.get<WorkflowPlugin>('workflow');
    workflow.registerInstruction(NODE, new SandboxInstruction(workflow));
  }
}
