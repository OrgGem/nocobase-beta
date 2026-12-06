/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import WorkflowPlugin from '@nocobase/plugin-workflow';
import { CALL_WORKFLOW } from '../common';
import { CallWorkflowInstruction } from './CallWorkflowInstruction';

export default class WorkflowCallPlugin extends Plugin {
  async load() {
    const workflow = this.app.pm.get(WorkflowPlugin);
    workflow.registerInstruction(CALL_WORKFLOW, CallWorkflowInstruction);

    this.app.resourceManager.registerPreActionHandler('workflows:list', async (ctx, next) => {
      if (ctx.action && String(ctx.action.params.workflowCallTargets) === '1') {
        const alwaysSync: string[] = [];
        const configurable: string[] = [];
        for (const [type, trigger] of workflow.triggers.getEntities()) {
          if (typeof trigger.execute !== 'function') continue;
          if (trigger.sync === true) alwaysSync.push(type);
          if (trigger.sync == null) configurable.push(type);
        }
        ctx.action.mergeParams({
          filter: {
            current: true,
            enabled: true,
            $or: [{ type: { $in: alwaysSync } }, { type: { $in: configurable }, sync: true }],
          },
        });
      }
      await next();
    });
  }
}
