// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { BranchesOutlined, CloudUploadOutlined, FileDoneOutlined, RobotOutlined } from '@ant-design/icons';
import { Instruction } from '@nocobase/plugin-workflow/client';
import {
  buildContextVariableOptions,
  buildLlmVariableOptions,
  buildPublishVariableOptions,
  buildResultVariableOptions,
  ContextFields,
  PublishFields,
  ResultFields,
  ReviewLLMFallback,
} from '../client-v2/instructions';
import { tExpr } from '../client-v2/locale';

export class ReviewLLMInstruction extends Instruction {
  type = 'git-review-llm';
  title = tExpr('Git review LLM');
  description = tExpr('Run a structured review with the configured AI service.');
  group = 'git-review';
  async = true;
  icon = (<RobotOutlined />);
  FieldsetLoader: Instruction['FieldsetLoader'] = async () => ({ default: ReviewLLMFallback });

  useVariables({ key, title }: { key: string; title: string }) {
    return buildLlmVariableOptions(key, title);
  }
}

export class ContextInstruction extends Instruction {
  declare workflow?: { app?: { i18n?: { t(key: string, options?: { ns?: string }): string } } };
  type = 'git-review-context';
  title = tExpr('Git review context');
  description = tExpr('Claim the request and load its pinned Git context.');
  group = 'git-review';
  icon = (<BranchesOutlined />);
  FieldsetLoader = async () => ({ default: ContextFields });

  useVariables({ key, title }: { key: string; title: string }) {
    const tr = (label: string) => this.workflow?.app?.i18n?.t(label, { ns: 'plugin-workflow-git-review' }) ?? label;
    return buildContextVariableOptions(key, title, tr);
  }
}

export class ResultInstruction extends Instruction {
  type = 'git-review-result';
  title = tExpr('Validate Git review');
  description = tExpr('Validate structured findings and save the exact review.');
  group = 'git-review';
  icon = (<FileDoneOutlined />);
  FieldsetLoader = async () => ({ default: ResultFields });

  useVariables({ key, title }: { key: string; title: string }) {
    return buildResultVariableOptions(key, title);
  }
}

export class PublishInstruction extends Instruction {
  type = 'git-review-publish';
  title = tExpr('Publish Git review');
  description = tExpr('Publish the saved result after any required human approval.');
  group = 'git-review';
  icon = (<CloudUploadOutlined />);
  FieldsetLoader = async () => ({ default: PublishFields });

  useVariables({ key, title }: { key: string; title: string }) {
    return buildPublishVariableOptions(key, title);
  }
}

export type ReviewWorkflowClient = {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: Instruction | { new (): Instruction }): void;
  instructions?: { get(type: string): Instruction | undefined };
};

export function registerInstructions(workflow: ReviewWorkflowClient) {
  workflow.registerInstructionGroup('git-review', { key: 'git-review', label: tExpr('Git review') });
  const llm = new ReviewLLMInstruction();
  const nativeLLM = workflow.instructions?.get('llm');
  if (nativeLLM?.FieldsetLoader) llm.FieldsetLoader = nativeLLM.FieldsetLoader;
  workflow.registerInstruction('git-review-llm', llm);
  workflow.registerInstruction('git-review-context', ContextInstruction);
  workflow.registerInstruction('git-review-result', ResultInstruction);
  workflow.registerInstruction('git-review-publish', PublishInstruction);
}
