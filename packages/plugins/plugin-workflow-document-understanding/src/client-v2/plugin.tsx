// SPDX-License-Identifier: Apache-2.0

import { ExtendCollectionsProvider, Plugin } from '@nocobase/client-v2';
import type { Instruction, TaskTypeOptions } from '@nocobase/plugin-workflow/client-v2';
import { DU_HITL_TASK_TYPE, duHitlTaskCollection } from '../common/hitl-task-collection';
import { duHitlTaskType } from './HitlTasks';
import { registerInstructions, type DuWorkflowClientRegistry } from './instructions';

export default class PluginWorkflowDocumentUnderstandingClientV2 extends Plugin {
  async load() {
    this.app.addProvider(ExtendCollectionsProvider, {
      collections: [duHitlTaskCollection],
    });
    const workflow = this.app.pm.get<
      DuWorkflowClientRegistry & {
        getInstruction(type: string): Instruction | undefined;
        registerTaskType?: (type: string, option: TaskTypeOptions) => void;
      }
    >('workflow');
    if (workflow) {
      registerInstructions(workflow);
      workflow.registerTaskType?.(DU_HITL_TASK_TYPE, duHitlTaskType);
    }
  }
}
