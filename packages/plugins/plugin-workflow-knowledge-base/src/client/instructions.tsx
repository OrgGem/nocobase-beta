/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Instruction, type VariableOption } from '@nocobase/plugin-workflow/client';
import { STAGE_META, buildStageVariables, createStageInspector, type KbStageKey } from '../client-v2/instructions';

const t = (key: string) => `{{t(${JSON.stringify(key)}, { ns: "plugin-workflow-knowledge-base" })}}`;
export type WorkflowClient = {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: { new (): Instruction }): void;
};
export function registerInstructions(workflow: WorkflowClient) {
  workflow.registerInstructionGroup('knowledge-base', { key: 'knowledge-base', label: t('Knowledge Base') });
  for (const stage of Object.keys(STAGE_META) as KbStageKey[]) {
    const meta = STAGE_META[stage];
    const Inspector = createStageInspector(stage);
    workflow.registerInstruction(
      `kb-vectorize-${stage}`,
      class extends Instruction {
        type = `kb-vectorize-${stage}`;
        title = t(meta.title);
        description = t('Managed vectorization step. Configure the vector store in Knowledge Base settings.');
        group = 'knowledge-base';
        icon = meta.icon;
        async = true;
        FieldsetLoader = async () => ({ default: Inspector });
        isAvailable() {
          return false;
        }
        useVariables(node: { key: string; title: string }): VariableOption {
          return buildStageVariables(stage, node);
        }
      },
    );
  }
}
