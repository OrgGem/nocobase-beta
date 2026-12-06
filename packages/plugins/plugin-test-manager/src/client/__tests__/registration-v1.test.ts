/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { WORKFLOW_INSTRUCTION_TYPE, WORKFLOW_STAGE_INSTRUCTIONS } from '../../shared/constants';
import { registerTestWorkflowInstructionV1 } from '../workflow';

describe('plugin-test-manager legacy client v1 workflow registration', () => {
  it('registers all 3 multi-stage workflow instructions plus legacy compatibility node', () => {
    const v1Registered = new Map<string, unknown>();
    registerTestWorkflowInstructionV1({
      registerInstruction(type, ctor) {
        v1Registered.set(type, ctor);
      },
    });

    expect([...v1Registered.keys()]).toEqual([
      WORKFLOW_STAGE_INSTRUCTIONS.prepareEnv,
      WORKFLOW_STAGE_INSTRUCTIONS.dispatchCases,
      WORKFLOW_STAGE_INSTRUCTIONS.evaluateDiff,
      WORKFLOW_STAGE_INSTRUCTIONS.submitResults,
      WORKFLOW_INSTRUCTION_TYPE,
    ]);
  });
});
