/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Instruction } from '@nocobase/plugin-workflow/client-v2';
const t = (key: string) => `{{t(${JSON.stringify(key)}, { ns: "plugin-workflow-knowledge-base" })}}`;
export type WorkflowClient = {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: { new (): Instruction }): void;
};
const titles = {
  prepare: 'Prepare vectorization',
  extract: 'Extract document text',
  split: 'Split document text',
  batch: 'Embed and upsert batch',
  activate: 'Activate index revision',
  finalize: 'Finalize vectorization',
};
export function registerInstructions(workflow: WorkflowClient) {
  workflow.registerInstructionGroup('knowledge-base', { key: 'knowledge-base', label: t('Knowledge Base') });
  for (const [stage, title] of Object.entries(titles)) {
    workflow.registerInstruction(
      `kb-vectorize-${stage}`,
      class extends Instruction {
        type = `kb-vectorize-${stage}`;
        title = t(title);
        description = t('Managed vectorization step. Configure the vector store in Knowledge Base settings.');
        group = 'knowledge-base';
        async = true;
        isAvailable() {
          return false;
        }
        useVariables({ key, title }: { key: string; title: string }) {
          return {
            value: key,
            label: title,
            children: stage === 'split' ? [{ value: 'batches', label: t('Batches') }] : [],
          };
        }
      },
    );
  }
}
