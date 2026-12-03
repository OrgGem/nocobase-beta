/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Instruction } from '@nocobase/plugin-workflow/client-v2';
import type WorkflowPlugin from '@nocobase/plugin-workflow/client-v2';
import type { Application } from '@nocobase/client-v2';
import { NAMESPACE, STAGES } from '../shared/workflow';

export function registerWorkflow(app: Pick<Application, 'pm'>) {
  const workflow = app.pm?.get<WorkflowPlugin>('workflow');
  if (!workflow) return;
  for (const stage of STAGES) {
    class ManagedNode extends Instruction {
      type = stage.type;
      title = '{{t(' + JSON.stringify(stage.title) + ', { ns: ' + JSON.stringify(NAMESPACE) + ' })}}';
      group = 'extended';
      async = true;
      FieldsetLoader = () => import('../client-v2/workflow-fields');
    }
    workflow.registerInstruction(stage.type, ManagedNode);
  }
}
