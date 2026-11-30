/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BarChartOutlined } from '@ant-design/icons';
import { Instruction, type VariableOption } from '@nocobase/plugin-workflow/client';
import React from 'react';
import {
  ElasticReportQueryFieldset,
  buildElasticReportWorkflowVariables,
  type WorkflowClientRegistry,
} from '../client-v2/workflow/instructions';
import { tExpr } from '../client-v2/locale';
import { WORKFLOW_GROUP_KEY, WORKFLOW_INSTRUCTION_TYPE } from '../shared/constants';

export function registerLegacyWorkflowInstructions(workflow: WorkflowClientRegistry): void {
  workflow.registerInstructionGroup(WORKFLOW_GROUP_KEY, {
    key: WORKFLOW_GROUP_KEY,
    label: tExpr('Elastic Report'),
  });

  workflow.registerInstruction(
    WORKFLOW_INSTRUCTION_TYPE,
    class extends Instruction {
      type = WORKFLOW_INSTRUCTION_TYPE;
      title = tExpr('Query Elasticsearch Report');
      description = tExpr(
        'Execute a Saved Elasticsearch Report and evaluate threshold conditions for scheduled alerts or reports.',
      );
      group = WORKFLOW_GROUP_KEY;
      icon = (<BarChartOutlined />);
      FieldsetLoader = async () => ({ default: ElasticReportQueryFieldset });

      useVariables(node: { key: string; title: string }): VariableOption {
        return buildElasticReportWorkflowVariables(node);
      }
    },
  );
}
