// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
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
});
