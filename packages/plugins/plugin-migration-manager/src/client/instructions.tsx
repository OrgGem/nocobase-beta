/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CheckCircleOutlined, ExportOutlined, ImportOutlined } from '@ant-design/icons';
import { Instruction } from '@nocobase/plugin-workflow/client';
import type { UseVariableOptions } from '@nocobase/plugin-workflow/client-v2';
import React from 'react';
import {
  buildExportVars,
  buildImportVars,
  buildValidateVars,
  type WorkflowRegistryLike,
} from '../client-v2/instructions';
import { tExpr } from '../client-v2/locale';
import { CHANNELS, INSTRUCTION_GROUP_KEY, INSTRUCTION_TYPES } from '../shared/constants';

type NodeLike = {
  key: string;
  title: string;
};

export class MigrationExportInstructionV1 extends Instruction {
  type = INSTRUCTION_TYPES.export;
  title = tExpr('Export Migration Bundle');
  description = tExpr(
    'Export collections, workflows, routes, FlowModels (v2), and UI schemas to Local, External Storage, or Git.',
  );
  group = INSTRUCTION_GROUP_KEY;
  icon = (<ExportOutlined />);
  testable = true;
  FieldsetLoader = () =>
    import('../client-v2/instructions/MigrationInstructionFieldsets').then((m) => ({
      default: m.MigrationExportFieldset,
    }));

  createDefaultConfig() {
    return { channel: CHANNELS.local, ignoreFail: false };
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildExportVars(node, options);
  }
}

export class MigrationValidateInstructionV1 extends Instruction {
  type = INSTRUCTION_TYPES.validate;
  title = tExpr('Validate Migration Bundle');
  description = tExpr('Validate a migration bundle from Local, External Storage, or Git and detect schema conflicts.');
  group = INSTRUCTION_GROUP_KEY;
  icon = (<CheckCircleOutlined />);
  testable = true;
  FieldsetLoader = () =>
    import('../client-v2/instructions/MigrationInstructionFieldsets').then((m) => ({
      default: m.MigrationValidateFieldset,
    }));

  createDefaultConfig() {
    return { channel: CHANNELS.local, failOnConflicts: false, ignoreFail: false };
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildValidateVars(node, options);
  }
}

export class MigrationImportInstructionV1 extends Instruction {
  type = INSTRUCTION_TYPES.import;
  title = tExpr('Apply Migration Bundle');
  description = tExpr('Import and synchronize a migration bundle without restarting NocoBase.');
  group = INSTRUCTION_GROUP_KEY;
  icon = (<ImportOutlined />);
  testable = true;
  FieldsetLoader = () =>
    import('../client-v2/instructions/MigrationInstructionFieldsets').then((m) => ({
      default: m.MigrationImportFieldset,
    }));

  createDefaultConfig() {
    return { channel: CHANNELS.local, overwrite: false, preserveWorkflowEnabled: false, ignoreFail: false };
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildImportVars(node, options);
  }
}

export function registerInstructionsV1(workflow: WorkflowRegistryLike<Instruction>): void {
  workflow.registerInstructionGroup?.(INSTRUCTION_GROUP_KEY, {
    key: INSTRUCTION_GROUP_KEY,
    label: tExpr('Migration Manager'),
  });
  workflow.registerInstruction?.(INSTRUCTION_TYPES.export, MigrationExportInstructionV1);
  workflow.registerInstruction?.(INSTRUCTION_TYPES.validate, MigrationValidateInstructionV1);
  workflow.registerInstruction?.(INSTRUCTION_TYPES.import, MigrationImportInstructionV1);
}
