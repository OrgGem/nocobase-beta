// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { DU_HITL_TASK_TYPE } from '../../common/hitl-task-collection';
import { duHitlTaskType } from '../HitlTasks';
import PluginWorkflowDocumentUnderstandingClientV2 from '../plugin';
import {
  DuOpExecuteClientInstruction,
  DuOpFinalizeClientInstruction,
  DuOpHitlClientInstruction,
  DuOpPrepareClientInstruction,
  DuPipeFinalizeClientInstruction,
  DuPipePrepareClientInstruction,
  DuPipeStepClientInstruction,
  registerInstructions,
} from '../instructions';

describe('plugin-workflow-document-understanding client-v2 instructions', () => {
  it('registers all 7 managed instructions and marks them unavailable for manual user insertion', () => {
    const registerInstructionGroup = vi.fn();
    const registered = new Map<string, unknown>();
    const registerInstruction = vi.fn((type: string, ctor: unknown) => {
      registered.set(type, ctor);
    });

    registerInstructions({
      registerInstructionGroup,
      registerInstruction,
    });

    expect(registerInstructionGroup).toHaveBeenCalledWith(
      'workflow-document-understanding',
      expect.objectContaining({ key: 'workflow-document-understanding' }),
    );
    expect([...registered.keys()]).toEqual([
      'du-managed-op-prepare',
      'du-managed-op-execute',
      'du-managed-op-hitl',
      'du-managed-op-finalize',
      'du-managed-pipe-prepare',
      'du-managed-pipe-step',
      'du-managed-pipe-finalize',
    ]);

    const instances = [
      new DuOpPrepareClientInstruction({} as never),
      new DuOpExecuteClientInstruction({} as never),
      new DuOpHitlClientInstruction({} as never),
      new DuOpFinalizeClientInstruction({} as never),
      new DuPipePrepareClientInstruction({} as never),
      new DuPipeStepClientInstruction({} as never),
      new DuPipeFinalizeClientInstruction({} as never),
    ];

    for (const inst of instances) {
      expect(inst.isAvailable()).toBe(false);
    }
  });

  it('registers the du-hitl Task Center task type and collection metadata on client-v2', async () => {
    const addProvider = vi.fn();
    const registerTaskType = vi.fn();
    const registerInstructionGroup = vi.fn();
    const registerInstruction = vi.fn();

    const plugin = new PluginWorkflowDocumentUnderstandingClientV2({}, {
      addProvider,
      pm: {
        get: () => ({
          registerInstructionGroup,
          registerInstruction,
          getInstruction: () => undefined,
          registerTaskType,
        }),
      },
    } as never);

    await plugin.load();

    expect(addProvider).toHaveBeenCalledTimes(1);
    expect(registerTaskType).toHaveBeenCalledWith(DU_HITL_TASK_TYPE, duHitlTaskType);
    expect(duHitlTaskType.collection).toBe('workflowDocumentUnderstanding');
    expect(duHitlTaskType.action).toBe('tasks');
    expect(duHitlTaskType.useActionParams?.('completed', 'workflow-du-operation-managed')).toEqual({
      status: 'completed',
      workflowKey: 'workflow-du-operation-managed',
    });
  });
});
