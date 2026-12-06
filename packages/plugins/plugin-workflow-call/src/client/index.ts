/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import type WorkflowPlugin from '@nocobase/plugin-workflow/client';
import { CALL_WORKFLOW } from '../common';
import { CallInstruction } from '../client-v2/CallInstruction';

export default class WorkflowCallClient extends Plugin {
  async load() {
    this.app.pm.get<WorkflowPlugin>('workflow').registerInstruction(CALL_WORKFLOW, CallInstruction);
  }
}
