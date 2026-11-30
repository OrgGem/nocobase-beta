// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { FileTextOutlined, RobotOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Descriptions, Form, Input, Select, Space, Tag, Typography } from 'antd';
import { Instruction, NodeDefaultView, type CanvasNode } from '@nocobase/plugin-workflow/client-v2';
import { tExpr, useT } from './locale';

function ContractTable({ inputs, outputs }: { inputs: Array<[string, string]>; outputs: Array<[string, string]> }) {
  const t = useT();
  return (
    <Descriptions bordered size="small" column={1} style={{ marginTop: 8 }}>
      <Descriptions.Item label={t('Node inputs')}>
        <Space size={[4, 4]} wrap>
          {inputs.map(([name, labelKey]) => (
            <Tag key={name}>
              <code>{name}</code>: {t(labelKey)}
            </Tag>
          ))}
        </Space>
      </Descriptions.Item>
      <Descriptions.Item label={t('Node outputs')}>
        <Space size={[4, 4]} wrap>
          {outputs.map(([name, labelKey]) => (
            <Tag key={name} color="blue">
              <code>{name}</code>: {t(labelKey)}
            </Tag>
          ))}
        </Space>
      </Descriptions.Item>
    </Descriptions>
  );
}

const cardMetaStyle: React.CSSProperties = {
  marginTop: 6,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
};

function PrepareCard({ data }: { data: CanvasNode }) {
  const t = useT();
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false}>{t('Trigger: aiBuildGuideRuns')}</Tag>
        </div>
      }
    />
  );
}

function GuideLLMCard({ data }: { data: CanvasNode }) {
  const t = useT();
  const config = (data.config ?? {}) as { mode?: string; chapterKey?: string };
  const isChapter = config.mode === 'chapter';
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false} color={isChapter ? 'processing' : 'purple'}>
            {isChapter ? t('Write chapter') : t('Plan outline')}
          </Tag>
        </div>
      }
    />
  );
}

function PublishCard({ data }: { data: CanvasNode }) {
  const t = useT();
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false} color="green">
            {t('Validate & publish pages')}
          </Tag>
        </div>
      }
    />
  );
}

export function PrepareFields() {
  const t = useT();
  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={t('This managed step claims the build run and prepares its pinned source documents.')}
      />
      <ContractTable
        inputs={[
          ['$context.data.id', 'Run ID'],
          ['input artifact', 'Pinned source documents'],
        ]}
        outputs={[
          ['sourceHash', 'Source hash'],
          ['documentCount', 'Document count'],
          ['extractedTextChars', 'Extracted characters'],
          ['targetChapterCount', 'Target chapter count'],
        ]}
      />
    </Space>
  );
}

export function LLMFields() {
  const t = useT();
  return (
    <>
      <Form.Item name={['config', 'mode']} label={t('Step mode')}>
        <Select
          disabled
          options={[
            { value: 'plan', label: t('Plan outline') },
            { value: 'chapter', label: t('Write chapter') },
          ]}
        />
      </Form.Item>
      <Form.Item name={['config', 'chapterKey']} label={t('Chapter key')}>
        <Input disabled />
      </Form.Item>
      <Typography.Paragraph type="secondary">
        {t('The AI provider, model, and prompts are managed in the Build Guide space settings.')}
      </Typography.Paragraph>
      <ContractTable
        inputs={[
          ['source-snapshot', 'Pinned source documents'],
          ['llmService / model', 'Build Guide'],
        ]}
        outputs={[
          ['chapterKeys', 'Chapter keys'],
          ['chapterKey / slug', 'Chapter slug'],
          ['markdownChars', 'Markdown length'],
          ['durationMs', 'Duration (ms)'],
        ]}
      />
    </>
  );
}

export function PublishFields() {
  const t = useT();
  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={t('This managed step validates and publishes the complete guide for its current run.')}
      />
      <ContractTable
        inputs={[
          ['plan artifact', 'Plan outline'],
          ['chapter:* artifacts', 'Write chapter'],
        ]}
        outputs={[
          ['pageCount', 'Published page count'],
          ['publishedSlugs', 'Published slugs'],
          ['totalMarkdownChars', 'Markdown length'],
        ]}
      />
    </Space>
  );
}

export function buildPrepareVariableOptions(key: string, title: string) {
  return {
    value: key,
    label: title,
    children: [
      { value: 'runId', label: tExpr('Run ID') },
      { value: 'spaceId', label: tExpr('Space ID') },
      { value: 'sourceHash', label: tExpr('Source hash') },
      { value: 'documentCount', label: tExpr('Document count') },
      { value: 'extractedTextChars', label: tExpr('Extracted characters') },
      { value: 'targetChapterCount', label: tExpr('Target chapter count') },
      { value: 'durationMs', label: tExpr('Duration (ms)') },
    ],
  };
}

export function buildLlmVariableOptions(key: string, title: string, mode?: string) {
  if (mode === 'chapter') {
    return {
      value: key,
      label: title,
      children: [
        { value: 'runId', label: tExpr('Run ID') },
        { value: 'spaceId', label: tExpr('Space ID') },
        { value: 'chapterKey', label: tExpr('Chapter key') },
        { value: 'title', label: tExpr('Chapter title') },
        { value: 'slug', label: tExpr('Chapter slug') },
        { value: 'markdownChars', label: tExpr('Markdown length') },
        { value: 'durationMs', label: tExpr('Duration (ms)') },
      ],
    };
  }
  return {
    value: key,
    label: title,
    children: [
      { value: 'runId', label: tExpr('Run ID') },
      { value: 'spaceId', label: tExpr('Space ID') },
      { value: 'chapterKeys', label: tExpr('Chapter keys') },
      { value: 'chapterCount', label: tExpr('Target chapter count') },
      { value: 'durationMs', label: tExpr('Duration (ms)') },
    ],
  };
}

export function buildPublishVariableOptions(key: string, title: string) {
  return {
    value: key,
    label: title,
    children: [
      { value: 'runId', label: tExpr('Run ID') },
      { value: 'spaceId', label: tExpr('Space ID') },
      { value: 'stage', label: tExpr('Publish guide') },
      { value: 'pageCount', label: tExpr('Published page count') },
      { value: 'totalMarkdownChars', label: tExpr('Markdown length') },
      { value: 'publishedSlugs', label: tExpr('Published slugs') },
    ],
  };
}

export class GuideBuildPrepareInstruction extends Instruction {
  type = 'guide-build-prepare';
  title = tExpr('Prepare guide build');
  description = tExpr('Claim the run and load its pinned source documents.');
  group = 'workflow-build-guide';
  icon = (<FileTextOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: PrepareCard });
  FieldsetLoader = async () => ({ default: PrepareFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return buildPrepareVariableOptions(key, title);
  }
}

export class GuideBuildLLMInstruction extends Instruction {
  type = 'guide-build-llm';
  title = tExpr('Build Guide AI step');
  description = tExpr('Plan chapters or write one chapter using the configured Build Guide space.');
  group = 'workflow-build-guide';
  async = true;
  icon = (<RobotOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: GuideLLMCard });
  FieldsetLoader = async () => ({ default: LLMFields });

  createDefaultConfig() {
    return { mode: 'plan' as const };
  }

  isAvailable() {
    return false;
  }

  useVariables({ key, title, config }: { key: string; title: string; config?: { mode?: string } }) {
    return buildLlmVariableOptions(key, title, config?.mode);
  }
}

export class GuideBuildPublishInstruction extends Instruction {
  type = 'guide-build-publish';
  title = tExpr('Publish guide');
  description = tExpr('Validate and publish the complete guide.');
  group = 'workflow-build-guide';
  icon = (<UploadOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: PublishCard });
  FieldsetLoader = async () => ({ default: PublishFields });

  isAvailable() {
    return false;
  }

  useVariables({ key, title }: { key: string; title: string }) {
    return buildPublishVariableOptions(key, title);
  }
}

export type GuideBuildWorkflowClient = {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: Instruction | { new (): Instruction }): void;
};

export function registerInstructions(workflow: GuideBuildWorkflowClient) {
  workflow.registerInstructionGroup('workflow-build-guide', {
    key: 'workflow-build-guide',
    label: tExpr('Build Guide'),
  });
  workflow.registerInstruction('guide-build-prepare', GuideBuildPrepareInstruction);
  workflow.registerInstruction('guide-build-llm', GuideBuildLLMInstruction);
  workflow.registerInstruction('guide-build-publish', GuideBuildPublishInstruction);
}
