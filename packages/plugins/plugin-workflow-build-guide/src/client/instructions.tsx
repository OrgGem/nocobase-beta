// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { FileTextOutlined, RobotOutlined, UploadOutlined } from '@ant-design/icons';
import { Instruction } from '@nocobase/plugin-workflow/client';
import {
  buildLlmVariableOptions,
  buildPrepareVariableOptions,
  buildPublishVariableOptions,
  LLMFields,
  PrepareFields,
  PublishFields,
} from '../client-v2/instructions';
import { tExpr } from '../client-v2/locale';

export class GuideBuildPrepareInstruction extends Instruction {
  type = 'guide-build-prepare';
  title = tExpr('Prepare guide build');
  description = tExpr('Claim the run and load its pinned source documents.');
  group = 'workflow-build-guide';
  icon = (<FileTextOutlined />);
  FieldsetLoader = async () => ({ default: PrepareFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return buildPrepareVariableOptions(key, title);
  }
}

export class GuideBuildLLMInstruction extends Instruction {
  type = 'guide-build-llm';
  title = tExpr('Build Guide AI step');
  description = tExpr('Plan chapters or write one chapter using the configured Build Guide space.');
  group = 'workflow-build-guide';
  async = true;
  icon = (<RobotOutlined />);
  FieldsetLoader = async () => ({ default: LLMFields });

  createDefaultConfig() {
    return { mode: 'plan' as const };
  }

  isAvailable() {
    return false;
  }

  useVariables({ key, title, config }: { key: string; title: string; config?: { mode?: string } }) {
    return buildLlmVariableOptions(key, title, config?.mode);
  }
}

export class GuideBuildPublishInstruction extends Instruction {
  type = 'guide-build-publish';
  title = tExpr('Publish guide');
  description = tExpr('Validate and publish the complete guide.');
  group = 'workflow-build-guide';
  icon = (<UploadOutlined />);
  FieldsetLoader = async () => ({ default: PublishFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return buildPublishVariableOptions(key, title);
  }
}

export type GuideBuildWorkflowClient = {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: Instruction | { new (): Instruction }): void;
};

export function registerInstructions(workflow: GuideBuildWorkflowClient) {
  workflow.registerInstructionGroup('workflow-build-guide', {
    key: 'workflow-build-guide',
    label: tExpr('Build Guide'),
  });
  workflow.registerInstruction('guide-build-prepare', GuideBuildPrepareInstruction);
  workflow.registerInstruction('guide-build-llm', GuideBuildLLMInstruction);
  workflow.registerInstruction('guide-build-publish', GuideBuildPublishInstruction);
}
