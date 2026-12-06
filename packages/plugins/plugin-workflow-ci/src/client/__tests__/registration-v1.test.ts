/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CI_INSTRUCTIONS } from '../../shared/constants';
import { registerWorkflowCiInstructionsV1 } from '../workflow';

describe('plugin-workflow-ci legacy client v1 workflow registration', () => {
  it('registers all 5 CI workflow instructions in legacy client v1', () => {
    const registered = new Map<string, unknown>();
    registerWorkflowCiInstructionsV1({
      registerInstruction(type, ctor) {
        registered.set(type, ctor);
      },
    });

    expect([...registered.keys()]).toEqual([
      CI_INSTRUCTIONS.dispatchRun,
      CI_INSTRUCTIONS.aiTriage,
      CI_INSTRUCTIONS.publishGitFeedback,
      CI_INSTRUCTIONS.waitApproval,
      CI_INSTRUCTIONS.promoteDeploy,
    ]);
  });
});
