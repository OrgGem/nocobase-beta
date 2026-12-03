// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import {
  BranchesOutlined,
  CloudUploadOutlined,
  FileDoneOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { Alert, Descriptions, Form, Input, Space, Tag, Typography } from 'antd';
import {
  Instruction,
  NodeDefaultView,
  WorkflowTypedVariableInput,
  type CanvasNode,
} from '@nocobase/plugin-workflow/client-v2';
import { tExpr, useT } from './locale';

type ContractItem = { name: string; labelKey: string };

function NodeContractPanel({
  summaryKey,
  inputs,
  outputs,
}: {
  summaryKey: string;
  inputs: ContractItem[];
  outputs: ContractItem[];
}) {
  const t = useT();
  return (
    <Space direction="vertical" size="small" style={{ width: '100%', marginTop: 8 }}>
      <Alert type="info" showIcon message={t(summaryKey)} />
      <Descriptions bordered size="small" column={1}>
        <Descriptions.Item label={t('Node inputs')}>
          <Space size={[4, 4]} wrap>
            {inputs.map((item) => (
              <Tag key={item.name}>
                <code>{item.name}</code>: {t(item.labelKey)}
              </Tag>
            ))}
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label={t('Node outputs')}>
          <Space size={[4, 4]} wrap>
            {outputs.map((item) => (
              <Tag key={item.name} color="blue">
                <code>{item.name}</code>: {t(item.labelKey)}
              </Tag>
            ))}
          </Space>
        </Descriptions.Item>
      </Descriptions>
    </Space>
  );
}

const cardMetaStyle: React.CSSProperties = {
  marginTop: 6,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
};

function ContextCard({ data }: { data: CanvasNode }) {
  const t = useT();
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false}>{t('Trigger: gitReviewRequests')}</Tag>
        </div>
      }
    />
  );
}

function ReviewLLMCard({ data }: { data: CanvasNode }) {
  const config = (data.config ?? {}) as {
    llmService?: string;
    model?: string;
    structuredOutput?: { name?: string };
  };
  const serviceLabel = [config.llmService, config.model].filter(Boolean).join(' / ');
  const schemaLabel = config.structuredOutput?.name;
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        serviceLabel || schemaLabel ? (
          <div style={cardMetaStyle}>
            {serviceLabel ? <Tag bordered={false}>{serviceLabel}</Tag> : null}
            {schemaLabel ? (
              <Tag bordered={false} color="processing">
                {schemaLabel}
              </Tag>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}

function ResultCard({ data }: { data: CanvasNode }) {
  const t = useT();
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false}>{t('Diff & schema validation')}</Tag>
        </div>
      }
    />
  );
}

function PublishCard({ data }: { data: CanvasNode }) {
  const t = useT();
  const config = (data.config ?? {}) as { approvalNodeKey?: string | null };
  const approvalKey = typeof config.approvalNodeKey === 'string' && config.approvalNodeKey.trim();
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={cardMetaStyle}>
          <Tag bordered={false} color={approvalKey ? 'gold' : 'green'}>
            {approvalKey ? `${t('Approval')}: ${config.approvalNodeKey}` : t('Auto / Save publish')}
          </Tag>
        </div>
      }
    />
  );
}

export function ContextFields() {
  return (
    <NodeContractPanel
      summaryKey="The request and pinned Git context are supplied by Git Manager."
      inputs={[
        { name: '$context.data.id', labelKey: 'Git review requests' },
        { name: '$context.data.workflowId', labelKey: 'Workflow ID' },
      ]}
      outputs={[
        { name: 'headSha', labelKey: 'Head SHA' },
        { name: 'diff', labelKey: 'Pinned diff' },
        { name: 'numberedDiff', labelKey: 'Numbered diff' },
        { name: 'instructions', labelKey: 'Review instructions' },
        { name: 'approverIds', labelKey: 'Approver IDs' },
        { name: 'targetType', labelKey: 'Target type' },
        { name: 'postMode', labelKey: 'Publish mode' },
      ]}
    />
  );
}

export function ReviewLLMFallback() {
  return (
    <NodeContractPanel
      summaryKey="The AI plugin is required to edit LLM settings."
      inputs={[
        { name: 'llmService / model', labelKey: 'AI reviewer' },
        { name: 'messages', labelKey: 'Pinned diff' },
      ]}
      outputs={[
        { name: 'content', labelKey: 'Content' },
        { name: 'structuredContent', labelKey: 'Structured content' },
        { name: 'responseMetadata', labelKey: 'Response metadata' },
      ]}
    />
  );
}

export function ResultFields() {
  const t = useT();
  return (
    <>
      <Form.Item name={['config', 'value']} label={t('Structured review')} rules={[{ required: true }]}>
        <WorkflowTypedVariableInput />
      </Form.Item>
      <NodeContractPanel
        summaryKey="Validate structured findings and save the exact review."
        inputs={[{ name: 'config.value', labelKey: 'Structured review' }]}
        outputs={[
          { name: 'markdown', labelKey: 'Rendered Markdown' },
          { name: 'fingerprint', labelKey: 'Review fingerprint' },
          { name: 'verdict', labelKey: 'Review verdict' },
          { name: 'findingsCount', labelKey: 'Findings count' },
        ]}
      />
    </>
  );
}

export function PublishFields() {
  const t = useT();
  return (
    <>
      <Form.Item name={['config', 'result']} label={t('Validated result')} rules={[{ required: true }]}>
        <WorkflowTypedVariableInput />
      </Form.Item>
      <Form.Item name={['config', 'approvalNodeKey']} label={t('Human approval node key')}>
        <Input />
      </Form.Item>
      <NodeContractPanel
        summaryKey="Publish the saved result after any required human approval."
        inputs={[
          { name: 'config.result', labelKey: 'Validated result' },
          { name: 'config.approvalNodeKey', labelKey: 'Human approval node key' },
        ]}
        outputs={[
          { name: 'fingerprint', labelKey: 'Review fingerprint' },
          { name: 'postMode', labelKey: 'Publish mode' },
          { name: 'publicationStatus', labelKey: 'Publication status' },
          { name: 'postedNoteId', labelKey: 'Published comment ID' },
        ]}
      />
    </>
  );
}

export function buildLlmVariableOptions(key: string, title: string, tr: (label: string) => string = tExpr) {
  return {
    value: key,
    label: title,
    children: [
      { value: 'content', label: tr('Content') },
      { value: 'structuredContent', label: tr('Structured content') },
      { value: 'additionalKwargs', label: tr('Additional Kwargs') },
      { value: 'responseMetadata', label: tr('Response metadata') },
    ],
  };
}

export function buildContextVariableOptions(key: string, title: string, tr: (label: string) => string = tExpr) {
  return {
    value: key,
    label: title,
    children: [
      { value: 'approverIds', label: tr('Approver IDs') },
      { value: 'diff', label: tr('Pinned diff') },
      { value: 'numberedDiff', label: tr('Numbered diff') },
      { value: 'instructions', label: tr('Review instructions') },
      { value: 'headSha', label: tr('Head SHA') },
      { value: 'baseSha', label: tr('Base SHA') },
      { value: 'branch', label: tr('Branch') },
      { value: 'targetType', label: tr('Target type') },
      { value: 'postMode', label: tr('Publish mode') },
      { value: 'repositoryId', label: tr('Repository ID') },
      { value: 'reviewId', label: tr('Review ID') },
    ],
  };
}

export function buildResultVariableOptions(key: string, title: string, tr: (label: string) => string = tExpr) {
  return {
    value: key,
    label: title,
    children: [
      { value: 'markdown', label: tr('Rendered Markdown') },
      { value: 'fingerprint', label: tr('Review fingerprint') },
      { value: 'verdict', label: tr('Review verdict') },
      { value: 'findingsCount', label: tr('Findings count') },
      { value: 'limitationsCount', label: tr('Limitations count') },
    ],
  };
}

export function buildPublishVariableOptions(key: string, title: string, tr: (label: string) => string = tExpr) {
  return {
    value: key,
    label: title,
    children: [
      { value: 'fingerprint', label: tr('Review fingerprint') },
      { value: 'postMode', label: tr('Publish mode') },
      { value: 'publicationStatus', label: tr('Publication status') },
      { value: 'postedNoteId', label: tr('Published comment ID') },
    ],
  };
}

export class ReviewLLMInstruction extends Instruction {
  type = 'git-review-llm';
  title = tExpr('Git review LLM');
  description = tExpr('Run a structured review with the configured AI service.');
  group = 'git-review';
  async = true;
  icon = (<RobotOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: ReviewLLMCard });
  FieldsetLoader: Instruction['FieldsetLoader'] = async () => ({ default: ReviewLLMFallback });
  useVariables({ key, title }: { key: string; title: string }) {
    return buildLlmVariableOptions(key, title);
  }
}

function ManualFields() {
  const t = useT();
  return (
    <Typography.Text>
      {t('Edit manual nodes in the legacy canvas. Configure Git review approvers in Git Review Workflows settings.')}
    </Typography.Text>
  );
}

export class NativeManualInstruction extends Instruction {
  type = 'manual';
  title = tExpr('Manual approval');
  description = tExpr('Wait for a review decision from an assigned user.');
  group = 'manual';
  icon = (<SafetyCertificateOutlined />);
  FieldsetLoader = async () => ({ default: ManualFields });
  isAvailable() {
    return false;
  }
  useVariables({ key, title }: { key: string; title: string }) {
    return { value: key, label: title };
  }
}

export class ContextInstruction extends Instruction {
  type = 'git-review-context';
  title = tExpr('Git review context');
  description = tExpr('Claim the request and load its pinned Git context.');
  group = 'git-review';
  icon = (<BranchesOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: ContextCard });
  FieldsetLoader = async () => ({ default: ContextFields });
  useVariables({ key, title }: { key: string; title: string }) {
    return buildContextVariableOptions(key, title);
  }
}

export class ResultInstruction extends Instruction {
  type = 'git-review-result';
  title = tExpr('Validate Git review');
  description = tExpr('Validate structured findings and save the exact review.');
  group = 'git-review';
  icon = (<FileDoneOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: ResultCard });
  FieldsetLoader = async () => ({ default: ResultFields });
  useVariables({ key, title }: { key: string; title: string }) {
    return buildResultVariableOptions(key, title);
  }
}

export class PublishInstruction extends Instruction {
  type = 'git-review-publish';
  title = tExpr('Publish Git review');
  description = tExpr('Publish the saved result after any required human approval.');
  group = 'git-review';
  icon = (<CloudUploadOutlined />);
  ComponentLoader: Instruction['ComponentLoader'] = async () => ({ default: PublishCard });
  FieldsetLoader = async () => ({ default: PublishFields });
  useVariables({ key, title }: { key: string; title: string }) {
    return buildPublishVariableOptions(key, title);
  }
}

export type ReviewWorkflowClient = {
  registerInstructionGroup(key: string, group: { key: string; label: string }): void;
  registerInstruction(type: string, instruction: Instruction | { new (): Instruction }): void;
  instructions?: { get(type: string): Instruction | undefined };
};

export function registerInstructions(workflow: ReviewWorkflowClient) {
  workflow.registerInstructionGroup('git-review', { key: 'git-review', label: tExpr('Git review') });
  const llm = new ReviewLLMInstruction();
  const nativeLLM = workflow.instructions?.get('llm');
  if (nativeLLM?.FieldsetLoader) llm.FieldsetLoader = nativeLLM.FieldsetLoader;
  workflow.registerInstruction('git-review-llm', llm);
  workflow.registerInstruction('git-review-context', ContextInstruction);
  workflow.registerInstruction('git-review-result', ResultInstruction);
  workflow.registerInstruction('git-review-publish', PublishInstruction);
}
