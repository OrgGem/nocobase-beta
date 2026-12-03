/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CheckCircleOutlined, ExportOutlined, ImportOutlined } from '@ant-design/icons';
import {
  defaultFieldNames,
  Instruction,
  NodeDefaultView,
  type CanvasNode,
  type UseVariableOptions,
  type VariableOption,
} from '@nocobase/plugin-workflow/client-v2';
import { Tag } from 'antd';
import React from 'react';
import { CHANNELS, INSTRUCTION_GROUP_KEY, INSTRUCTION_TYPES } from '../../shared/constants';
import type {
  MigrationExportInstructionConfig,
  MigrationImportInstructionConfig,
  MigrationValidateInstructionConfig,
} from '../../shared/types';
import { tExpr } from '../locale';

type NodeLike = {
  key: string;
  title: string;
};

function makeVar(
  fieldNames: NonNullable<UseVariableOptions['fieldNames']>,
  value: string,
  label: string,
): VariableOption {
  return {
    [fieldNames.value ?? defaultFieldNames.value]: value,
    [fieldNames.label ?? defaultFieldNames.label]: label,
  };
}

export function buildExportVars(
  { key, title }: NodeLike,
  { fieldNames = defaultFieldNames }: UseVariableOptions = {},
): VariableOption {
  const childrenKey = fieldNames.children ?? defaultFieldNames.children;
  return {
    ...makeVar(fieldNames, key, title),
    [childrenKey]: [
      makeVar(fieldNames, 'ok', tExpr('Succeeded')),
      makeVar(fieldNames, 'channel', tExpr('Transport Channel')),
      makeVar(fieldNames, 'artifactPath', tExpr('Artifact / Target Path')),
      makeVar(fieldNames, 'filename', tExpr('Filename')),
      makeVar(fieldNames, 'commitSha', tExpr('Commit SHA')),
      makeVar(fieldNames, 'branch', tExpr('Git Branch / Ref')),
      makeVar(fieldNames, 'sha256', tExpr('SHA-256 Checksum')),
      makeVar(fieldNames, 'sizeBytes', tExpr('Size (bytes)')),
      makeVar(fieldNames, 'errorMessage', tExpr('Error message')),
    ],
  };
}

export function buildValidateVars(
  { key, title }: NodeLike,
  { fieldNames = defaultFieldNames }: UseVariableOptions = {},
): VariableOption {
  const childrenKey = fieldNames.children ?? defaultFieldNames.children;
  return {
    ...makeVar(fieldNames, key, title),
    [childrenKey]: [
      makeVar(fieldNames, 'ok', tExpr('Succeeded')),
      makeVar(fieldNames, 'valid', tExpr('Valid')),
      makeVar(fieldNames, 'hasConflicts', tExpr('Has Conflicts')),
      makeVar(fieldNames, 'warningsCount', tExpr('Warnings Count')),
      makeVar(fieldNames, 'conflictsCount', tExpr('Conflicts Count')),
      makeVar(fieldNames, 'taskTitle', tExpr('Approval Task Title')),
      makeVar(fieldNames, 'approverIds', tExpr('Approver IDs')),
      makeVar(fieldNames, 'errorMessage', tExpr('Error message')),
    ],
  };
}

export function buildImportVars(
  { key, title }: NodeLike,
  { fieldNames = defaultFieldNames }: UseVariableOptions = {},
): VariableOption {
  const childrenKey = fieldNames.children ?? defaultFieldNames.children;
  return {
    ...makeVar(fieldNames, key, title),
    [childrenKey]: [
      makeVar(fieldNames, 'ok', tExpr('Succeeded')),
      makeVar(fieldNames, 'summary', tExpr('Import Summary')),
      makeVar(fieldNames, 'message', tExpr('Result Message')),
      makeVar(fieldNames, 'errorMessage', tExpr('Error message')),
    ],
  };
}

function ChannelBadgeCard({ data }: { data: CanvasNode }) {
  const cfg = (data.config ?? {}) as { channel?: string };
  const channel = cfg.channel || CHANNELS.local;
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={{ marginTop: 6 }}>
          <Tag bordered={false} color="blue">
            {channel}
          </Tag>
        </div>
      }
    />
  );
}

export class MigrationExportInstructionV2 extends Instruction {
  type = INSTRUCTION_TYPES.export;
  title = tExpr('Export Migration Bundle');
  description = tExpr(
    'Export collections, workflows, routes, FlowModels (v2), and UI schemas to Local, External Storage, or Git.',
  );
  group = INSTRUCTION_GROUP_KEY;
  icon = (<ExportOutlined />);
  testable = true;
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: ChannelBadgeCard });
  FieldsetLoader = () =>
    import('./MigrationInstructionFieldsets').then((m) => ({ default: m.MigrationExportFieldset }));

  createDefaultConfig(): MigrationExportInstructionConfig {
    return { channel: CHANNELS.local, ignoreFail: false };
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildExportVars(node, options);
  }
}

export class MigrationValidateInstructionV2 extends Instruction {
  type = INSTRUCTION_TYPES.validate;
  title = tExpr('Validate Migration Bundle');
  description = tExpr('Validate a migration bundle from Local, External Storage, or Git and detect schema conflicts.');
  group = INSTRUCTION_GROUP_KEY;
  icon = (<CheckCircleOutlined />);
  testable = true;
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: ChannelBadgeCard });
  FieldsetLoader = () =>
    import('./MigrationInstructionFieldsets').then((m) => ({ default: m.MigrationValidateFieldset }));

  createDefaultConfig(): MigrationValidateInstructionConfig {
    return { channel: CHANNELS.local, failOnConflicts: false, ignoreFail: false };
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildValidateVars(node, options);
  }
}

export class MigrationImportInstructionV2 extends Instruction {
  type = INSTRUCTION_TYPES.import;
  title = tExpr('Apply Migration Bundle');
  description = tExpr('Import and synchronize a migration bundle without restarting NocoBase.');
  group = INSTRUCTION_GROUP_KEY;
  icon = (<ImportOutlined />);
  testable = true;
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: ChannelBadgeCard });
  FieldsetLoader = () =>
    import('./MigrationInstructionFieldsets').then((m) => ({ default: m.MigrationImportFieldset }));

  createDefaultConfig(): MigrationImportInstructionConfig {
    return { channel: CHANNELS.local, overwrite: false, preserveWorkflowEnabled: false, ignoreFail: false };
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildImportVars(node, options);
  }
}

export interface WorkflowRegistryLike<TBase> {
  registerInstructionGroup?: (key: string, group: { key: string; label: string }) => void;
  registerInstruction?: (type: string, instruction: TBase | { new (): TBase }) => void;
}

export function registerInstructionsV2(workflow: WorkflowRegistryLike<Instruction>): void {
  workflow.registerInstructionGroup?.(INSTRUCTION_GROUP_KEY, {
    key: INSTRUCTION_GROUP_KEY,
    label: tExpr('Migration Manager'),
  });
  workflow.registerInstruction?.(INSTRUCTION_TYPES.export, MigrationExportInstructionV2);
  workflow.registerInstruction?.(INSTRUCTION_TYPES.validate, MigrationValidateInstructionV2);
  workflow.registerInstruction?.(INSTRUCTION_TYPES.import, MigrationImportInstructionV2);
}
