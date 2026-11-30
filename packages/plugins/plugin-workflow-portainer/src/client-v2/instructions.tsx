/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BranchesOutlined, CloudUploadOutlined, ClusterOutlined } from '@ant-design/icons';
import {
  defaultFieldNames,
  Instruction,
  NodeDefaultView,
  type CanvasNode,
  type UseVariableOptions,
  type VariableOption,
} from '@nocobase/plugin-workflow/client-v2';
import { Alert, Descriptions, Space, Tag } from 'antd';
import React from 'react';
import { DEFAULT_TIMEOUT_MS, INSTRUCTION_GROUP_KEY, INSTRUCTION_TYPES } from '../shared/constants';
import type { PortainerStackControlConfig, PortainerStackRedeployConfig } from '../shared/types';
import { tExpr, useT } from './locale';

type NodeLike = {
  key: string;
  title: string;
};

function makeVarNode(
  fieldNames: NonNullable<UseVariableOptions['fieldNames']>,
  value: string,
  label: string,
): VariableOption {
  return {
    [fieldNames.value ?? defaultFieldNames.value]: value,
    [fieldNames.label ?? defaultFieldNames.label]: label,
  };
}

export function buildRedeployVariableOption(
  { key, title }: NodeLike,
  { fieldNames = defaultFieldNames }: UseVariableOptions = {},
): VariableOption {
  const childrenKey = fieldNames.children ?? defaultFieldNames.children;
  return {
    ...makeVarNode(fieldNames, key, title),
    [childrenKey]: [
      makeVarNode(fieldNames, 'ok', tExpr('Succeeded')),
      makeVarNode(fieldNames, 'instanceId', tExpr('Portainer instance')),
      makeVarNode(fieldNames, 'instanceName', tExpr('Instance name')),
      makeVarNode(fieldNames, 'stackId', tExpr('Stack ID')),
      makeVarNode(fieldNames, 'stackName', tExpr('Stack name')),
      makeVarNode(fieldNames, 'endpointId', tExpr('Environment (Endpoint) ID')),
      makeVarNode(fieldNames, 'stackType', tExpr('Stack type')),
      makeVarNode(fieldNames, 'stackStatus', tExpr('Stack status')),
      makeVarNode(fieldNames, 'gitReference', tExpr('Git reference')),
      makeVarNode(fieldNames, 'appliedEnv', tExpr('Applied environment (masked)')),
      makeVarNode(fieldNames, 'appliedEnvCount', tExpr('Applied variable count')),
      makeVarNode(fieldNames, 'healthy', tExpr('Containers healthy')),
      makeVarNode(fieldNames, 'runningCount', tExpr('Running containers')),
      makeVarNode(fieldNames, 'totalCount', tExpr('Total containers')),
      makeVarNode(fieldNames, 'containers', tExpr('Containers')),
      makeVarNode(fieldNames, 'durationMs', tExpr('Duration (ms)')),
      makeVarNode(fieldNames, 'startedAt', tExpr('Started at')),
      makeVarNode(fieldNames, 'finishedAt', tExpr('Finished at')),
      makeVarNode(fieldNames, 'errorCode', tExpr('Error code')),
      makeVarNode(fieldNames, 'httpStatus', tExpr('HTTP status')),
      makeVarNode(fieldNames, 'errorMessage', tExpr('Error message')),
    ],
  };
}

export function buildControlVariableOption(
  { key, title }: NodeLike,
  { fieldNames = defaultFieldNames }: UseVariableOptions = {},
): VariableOption {
  const childrenKey = fieldNames.children ?? defaultFieldNames.children;
  return {
    ...makeVarNode(fieldNames, key, title),
    [childrenKey]: [
      makeVarNode(fieldNames, 'ok', tExpr('Succeeded')),
      makeVarNode(fieldNames, 'action', tExpr('Executed action')),
      makeVarNode(fieldNames, 'instanceId', tExpr('Portainer instance')),
      makeVarNode(fieldNames, 'instanceName', tExpr('Instance name')),
      makeVarNode(fieldNames, 'stackId', tExpr('Stack ID')),
      makeVarNode(fieldNames, 'stackName', tExpr('Stack name')),
      makeVarNode(fieldNames, 'endpointId', tExpr('Environment (Endpoint) ID')),
      makeVarNode(fieldNames, 'stackType', tExpr('Stack type')),
      makeVarNode(fieldNames, 'stackStatus', tExpr('Stack status')),
      makeVarNode(fieldNames, 'gitReference', tExpr('Git reference')),
      makeVarNode(fieldNames, 'healthy', tExpr('Stack healthy')),
      makeVarNode(fieldNames, 'runningCount', tExpr('Running containers')),
      makeVarNode(fieldNames, 'totalCount', tExpr('Total containers')),
      makeVarNode(fieldNames, 'containers', tExpr('Containers')),
      makeVarNode(fieldNames, 'currentEnv', tExpr('Current environment (masked)')),
      makeVarNode(fieldNames, 'durationMs', tExpr('Duration (ms)')),
      makeVarNode(fieldNames, 'errorCode', tExpr('Error code')),
      makeVarNode(fieldNames, 'httpStatus', tExpr('HTTP status')),
      makeVarNode(fieldNames, 'errorMessage', tExpr('Error message')),
    ],
  };
}

export function buildGitPipelineVariableOption(
  { key, title }: NodeLike,
  { fieldNames = defaultFieldNames }: UseVariableOptions = {},
): VariableOption {
  const childrenKey = fieldNames.children ?? defaultFieldNames.children;
  return {
    ...makeVarNode(fieldNames, key, title),
    [childrenKey]: [
      makeVarNode(fieldNames, 'id', tExpr('Run ID')),
      makeVarNode(fieldNames, 'pipelineId', tExpr('Pipeline ID')),
      makeVarNode(fieldNames, 'branch', tExpr('Branch')),
      makeVarNode(fieldNames, 'commitSha', tExpr('Commit SHA')),
      makeVarNode(fieldNames, 'state', tExpr('Status')),
      makeVarNode(fieldNames, 'appliedEnv', tExpr('Applied environment (masked)')),
      makeVarNode(fieldNames, 'buildResult', tExpr('Step 1 Build Stack')),
      makeVarNode(fieldNames, 'deployResult', tExpr('Step 2 Runtime Deploy Stack')),
      makeVarNode(fieldNames, 'durationMs', tExpr('Duration (ms)')),
      makeVarNode(fieldNames, 'errorMessage', tExpr('Error message')),
    ],
  };
}

export function defaultRedeployConfig(): PortainerStackRedeployConfig {
  return {
    mode: 'stack',
    envStrategy: 'merge',
    repullImage: false,
    prune: false,
    envPairs: [],
    timeoutMs: DEFAULT_TIMEOUT_MS,
    ignoreFail: false,
  };
}

export function defaultControlConfig(): PortainerStackControlConfig {
  return {
    action: 'inspect',
    ignoreFail: false,
  };
}

const cardMetaStyle: React.CSSProperties = {
  marginTop: 6,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
};

function RedeployNodeCard({ data }: { data: CanvasNode }) {
  const t = useT();
  const config = (data.config ?? {}) as PortainerStackRedeployConfig;
  const isWebhook = config.mode === 'webhook';
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false} color={isWebhook ? 'purple' : 'blue'}>
            {isWebhook
              ? t('Stack Webhook')
              : config.stackId != null && String(config.stackId).trim()
                ? `${t('Stack ID')}: ${String(config.stackId)}`
                : t('Stack API (Git / Compose)')}
          </Tag>
          {!isWebhook && config.envStrategy ? <Tag bordered={false}>{config.envStrategy}</Tag> : null}
          {!isWebhook && config.repullImage ? (
            <Tag bordered={false} color="cyan">
              repull
            </Tag>
          ) : null}
        </div>
      }
    />
  );
}

function ControlNodeCard({ data }: { data: CanvasNode }) {
  const t = useT();
  const config = (data.config ?? {}) as PortainerStackControlConfig;
  const action = config.action ?? 'inspect';
  const color = action === 'stop' ? 'orange' : action === 'start' ? 'green' : 'default';
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false} color={color}>
            {action.toUpperCase()}
          </Tag>
          {config.stackId != null && String(config.stackId).trim() ? (
            <Tag bordered={false}>{`${t('Stack ID')}: ${String(config.stackId)}`}</Tag>
          ) : null}
        </div>
      }
    />
  );
}

function GitPipelineNodeCard({ data }: { data: CanvasNode }) {
  const t = useT();
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false}>{t('Trigger: portainerGitPipelineRuns')}</Tag>
        </div>
      }
    />
  );
}

export class PortainerStackRedeployInstructionV2 extends Instruction {
  type = INSTRUCTION_TYPES.redeploy;
  title = tExpr('Run / Redeploy Stack');
  description = tExpr(
    'Pull Git changes, build compose services, or redeploy a Portainer Stack with full environment variable control.',
  );
  group = INSTRUCTION_GROUP_KEY;
  icon = (<CloudUploadOutlined />);
  testable = true;
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: RedeployNodeCard });
  FieldsetLoader = () =>
    import('./components/RedeployFieldset').then((module) => ({ default: module.RedeployFieldset }));

  createDefaultConfig(): PortainerStackRedeployConfig {
    return defaultRedeployConfig();
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildRedeployVariableOption(node, options);
  }
}

export class PortainerStackControlInstructionV2 extends Instruction {
  type = INSTRUCTION_TYPES.control;
  title = tExpr('Control / Inspect Stack');
  description = tExpr('Inspect Stack container health, start, or stop a Portainer Stack in an environment.');
  group = INSTRUCTION_GROUP_KEY;
  icon = (<ClusterOutlined />);
  testable = true;
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: ControlNodeCard });
  FieldsetLoader = () => import('./components/ControlFieldset').then((module) => ({ default: module.ControlFieldset }));

  createDefaultConfig(): PortainerStackControlConfig {
    return defaultControlConfig();
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildControlVariableOption(node, options);
  }
}

export function GitPipelineManagedNote() {
  const t = useT();
  const inputs: Array<[string, string]> = [
    ['$context.data.id', t('Run ID')],
    ['pipelineId', t('Pipeline ID')],
    ['branch / commitSha', t('Commit SHA')],
  ];
  const outputs: Array<[string, string]> = [
    ['buildResult', t('Step 1 Build Stack')],
    ['deployResult', t('Step 2 Runtime Deploy Stack')],
    ['appliedEnv', t('Applied environment (masked)')],
    ['durationMs', t('Duration (ms)')],
  ];
  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={t('Managed automatically by Portainer Workflows -> Git Build & Deploy settings.')}
      />
      <Descriptions bordered size="small" column={1}>
        <Descriptions.Item label={t('Node inputs')}>
          <Space size={[4, 4]} wrap>
            {inputs.map(([name, label]) => (
              <Tag key={name}>
                <code>{name}</code>: {label}
              </Tag>
            ))}
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label={t('Node outputs')}>
          <Space size={[4, 4]} wrap>
            {outputs.map(([name, label]) => (
              <Tag key={name} color="blue">
                <code>{name}</code>: {label}
              </Tag>
            ))}
          </Space>
        </Descriptions.Item>
      </Descriptions>
    </Space>
  );
}

export class PortainerGitPipelineInstructionV2 extends Instruction {
  type = INSTRUCTION_TYPES.gitPipeline;
  title = tExpr('Run Portainer Build & Deploy');
  description = tExpr('Internal managed pipeline step for scheduled Git build and runtime stack deployment.');
  group = INSTRUCTION_GROUP_KEY;
  icon = (<BranchesOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: GitPipelineNodeCard });
  FieldsetLoader = async () => ({ default: GitPipelineManagedNote });

  isAvailable() {
    return false;
  }

  useVariables(node: NodeLike, options?: UseVariableOptions) {
    return buildGitPipelineVariableOption(node, options);
  }
}

export type WorkflowInstructionRegistryLike<TBase> = {
  registerInstructionGroup?: (key: string, group: { key: string; label: string }) => void;
  registerInstruction?: (type: string, instruction: TBase | { new (): TBase }) => void;
};

export function registerInstructionsV2(workflow: WorkflowInstructionRegistryLike<Instruction>) {
  workflow.registerInstructionGroup?.(INSTRUCTION_GROUP_KEY, {
    key: INSTRUCTION_GROUP_KEY,
    label: tExpr('Portainer'),
  });
  workflow.registerInstruction?.(INSTRUCTION_TYPES.redeploy, PortainerStackRedeployInstructionV2);
  workflow.registerInstruction?.(INSTRUCTION_TYPES.control, PortainerStackControlInstructionV2);
  workflow.registerInstruction?.(INSTRUCTION_TYPES.gitPipeline, PortainerGitPipelineInstructionV2);
}
