/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client-v2';
import {
  Instruction,
  NodeDefaultView,
  type FlowNodeModel,
  type VariableOption,
} from '@nocobase/plugin-workflow/client-v2';
import { FileSearchOutlined } from '@ant-design/icons';
import React from 'react';
import { Alert, Descriptions, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

const NS = 'plugin-workflow-file-ocr';

export function OcrFields() {
  const { t } = useTranslation(NS);
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={t(
          'This node processes the file attached to the OCR request. No additional configuration is required.',
        )}
      />
      <Descriptions size="small" column={1} bordered title={t('Node I/O Contract')}>
        <Descriptions.Item label={t('Trigger Input')}>
          <Typography.Text code>{'{{$context.data.id}}'}</Typography.Text>{' '}
          <Typography.Text type="secondary">({t('fileOcrRequests record ID')})</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label={t('Job Outputs')}>
          <Space size={[4, 4]} wrap>
            <Tag>requestId</Tag>
            <Tag>attachmentId</Tag>
            <Tag>filename</Tag>
            <Tag color="blue">pageCount</Tag>
            <Tag>durationMs</Tag>
            <Tag color="red">error</Tag>
          </Space>
        </Descriptions.Item>
      </Descriptions>
    </Space>
  );
}

function OcrNodeComponent({ data }: { data: FlowNodeModel }) {
  const { t } = useTranslation(NS);
  return (
    <NodeDefaultView
      data={data}
      cardExtra={
        <div style={{ marginTop: 4 }}>
          <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
            {t('Trigger')}: fileOcrRequests
          </Tag>
        </div>
      }
    />
  );
}

export function buildOcrVariables({ key, title }: { key: string; title?: string }): VariableOption {
  return {
    value: key,
    label: title || key,
    children: [
      { value: 'requestId', label: '{{t("OCR Request ID", { ns: "plugin-workflow-file-ocr" })}}' },
      { value: 'attachmentId', label: '{{t("Attachment ID", { ns: "plugin-workflow-file-ocr" })}}' },
      { value: 'filename', label: '{{t("Filename", { ns: "plugin-workflow-file-ocr" })}}' },
      { value: 'pageCount', label: '{{t("Page Count", { ns: "plugin-workflow-file-ocr" })}}' },
      { value: 'durationMs', label: '{{t("Duration (ms)", { ns: "plugin-workflow-file-ocr" })}}' },
      { value: 'error', label: '{{t("Error Message", { ns: "plugin-workflow-file-ocr" })}}' },
    ],
  };
}

class OcrInstruction extends Instruction {
  title = '{{t("File OCR", { ns: "plugin-workflow-file-ocr" })}}';
  type = 'file-ocr';
  group = 'extended';
  icon = (<FileSearchOutlined />);
  description = '{{t("Process an authenticated OCR request", { ns: "plugin-workflow-file-ocr" })}}';
  ComponentLoader = async () => ({ default: OcrNodeComponent });
  FieldsetLoader = async () => ({ default: OcrFields });
  useVariables(node: { key: string; title?: string }): VariableOption {
    return buildOcrVariables(node);
  }
}
export default class extends Plugin {
  async load() {
    this.app.pm
      .get<{ registerInstruction(name: string, instruction: typeof OcrInstruction): void }>('workflow')
      ?.registerInstruction('file-ocr', OcrInstruction);
  }
}
