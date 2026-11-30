/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import {
  AppstoreAddOutlined,
  CheckCircleOutlined,
  FileTextOutlined,
  FlagOutlined,
  ScissorOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Alert, Descriptions, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  Instruction,
  NodeDefaultView,
  type FlowNodeModel,
  type VariableOption,
} from '@nocobase/plugin-workflow/client-v2';

const NS = 'plugin-workflow-knowledge-base';
const tExpr = (key: string) => `{{t(${JSON.stringify(key)}, { ns: "plugin-workflow-knowledge-base" })}}`;

export type WorkflowClient = {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: { new (): Instruction }): void;
};

export type KbStageKey = 'prepare' | 'extract' | 'split' | 'batch' | 'activate' | 'finalize';

interface StageMeta {
  title: string;
  icon: React.ReactElement;
  inputs: string[];
  outputs: string[];
}

export const STAGE_META: Record<KbStageKey, StageMeta> = {
  prepare: {
    title: 'Prepare vectorization',
    icon: <SettingOutlined />,
    inputs: ['{{$context.data.id}} (requestId)', 'documentId', 'vectorStore config'],
    outputs: ['runId', 'stage', 'durationMs', 'code', 'error'],
  },
  extract: {
    title: 'Extract document text',
    icon: <FileTextOutlined />,
    inputs: ['{{$context.data.id}} (requestId)', 'source snapshot'],
    outputs: ['runId', 'stage', 'durationMs', 'code', 'error'],
  },
  split: {
    title: 'Split document text',
    icon: <ScissorOutlined />,
    inputs: ['extracted text checkpoint', 'chunker settings'],
    outputs: ['runId', 'stage', 'chunkCount', 'batches', 'durationMs', 'code', 'error'],
  },
  batch: {
    title: 'Embed and upsert batch',
    icon: <AppstoreAddOutlined />,
    inputs: ['config.batch (loop item)', 'chunk slice', 'embedding & vector store'],
    outputs: ['runId', 'stage', 'batch', 'chunkCount', 'durationMs', 'code', 'error'],
  },
  activate: {
    title: 'Activate index revision',
    icon: <CheckCircleOutlined />,
    inputs: ['all completed batch checkpoints', 'pinned revision token'],
    outputs: ['runId', 'stage', 'durationMs', 'code', 'error'],
  },
  finalize: {
    title: 'Finalize vectorization',
    icon: <FlagOutlined />,
    inputs: ['active index revision'],
    outputs: ['runId', 'stage', 'durationMs', 'code', 'error'],
  },
};

export function createStageInspector(stage: KbStageKey) {
  return function KbStageInspector() {
    const { t } = useTranslation(NS);
    const meta = STAGE_META[stage];
    return (
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message={t('Managed vectorization step. Configure the vector store in Knowledge Base settings.')}
        />
        <Descriptions size="small" column={1} bordered title={t('Stage I/O Contract')}>
          <Descriptions.Item label={t('Stage')}>
            <Tag color="geekblue">{stage}</Tag> <Typography.Text>{t(meta.title)}</Typography.Text>
          </Descriptions.Item>
          <Descriptions.Item label={t('Stage Inputs')}>
            <Space size={[4, 4]} wrap>
              {meta.inputs.map((item) => (
                <Tag key={item}>{item}</Tag>
              ))}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label={t('Job Outputs')}>
            <Space size={[4, 4]} wrap>
              {meta.outputs.map((item) => (
                <Tag key={item} color={item === 'batches' ? 'blue' : item === 'error' ? 'red' : undefined}>
                  {item}
                </Tag>
              ))}
            </Space>
          </Descriptions.Item>
        </Descriptions>
      </Space>
    );
  };
}

function createStageNodeComponent(stage: KbStageKey) {
  return function KbStageNodeComponent({ data }: { data: FlowNodeModel }) {
    const { t } = useTranslation(NS);
    const cfg = (data?.config ?? {}) as { batch?: unknown };
    return (
      <NodeDefaultView
        data={data}
        cardExtra={
          <Space size={[4, 4]} wrap style={{ marginTop: 4 }}>
            <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
              {t('Stage')}: {stage}
            </Tag>
            {stage === 'batch' && cfg.batch != null ? (
              <Tag style={{ marginInlineEnd: 0 }}>
                {t('Batch')}: {String(cfg.batch)}
              </Tag>
            ) : null}
          </Space>
        }
      />
    );
  };
}

export function buildStageVariables(stage: KbStageKey, { key, title }: { key: string; title: string }): VariableOption {
  const children: VariableOption[] = [
    { value: 'runId', label: tExpr('Run ID') },
    { value: 'stage', label: tExpr('Stage') },
    ...(stage === 'split'
      ? [
          { value: 'batches', label: tExpr('Batches') },
          { value: 'chunkCount', label: tExpr('Chunk Count') },
        ]
      : []),
    ...(stage === 'batch'
      ? [
          { value: 'batch', label: tExpr('Batch Index') },
          { value: 'chunkCount', label: tExpr('Chunk Count') },
        ]
      : []),
    { value: 'durationMs', label: tExpr('Duration (ms)') },
    { value: 'code', label: tExpr('Error Code') },
    { value: 'error', label: tExpr('Error Message') },
  ];
  return {
    value: key,
    label: title,
    children,
  };
}

export function registerInstructions(workflow: WorkflowClient) {
  workflow.registerInstructionGroup('knowledge-base', { key: 'knowledge-base', label: tExpr('Knowledge Base') });
  for (const stage of Object.keys(STAGE_META) as KbStageKey[]) {
    const meta = STAGE_META[stage];
    const Inspector = createStageInspector(stage);
    const NodeCard = createStageNodeComponent(stage);
    workflow.registerInstruction(
      `kb-vectorize-${stage}`,
      class extends Instruction {
        type = `kb-vectorize-${stage}`;
        title = tExpr(meta.title);
        description = tExpr('Managed vectorization step. Configure the vector store in Knowledge Base settings.');
        group = 'knowledge-base';
        icon = meta.icon;
        async = true;
        ComponentLoader = async () => ({ default: NodeCard });
        FieldsetLoader = async () => ({ default: Inspector });
        isAvailable() {
          return false;
        }
        useVariables(node: { key: string; title: string }): VariableOption {
          return buildStageVariables(stage, node);
        }
      },
    );
  }
}
