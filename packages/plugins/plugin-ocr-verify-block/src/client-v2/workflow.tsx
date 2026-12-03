/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { PluginWorkflowClientV2 } from '@nocobase/plugin-workflow/client-v2';
import { Form } from 'antd';
import React from 'react';
import { OCR_NODE, OUTPUT_FIELDS } from '../shared/workflow';
import { useT } from './locale';
import { withReviewDetail } from './ReviewTask';

export function registerWorkflow(
  workflow: PluginWorkflowClientV2,
  runtime: typeof import('@nocobase/plugin-workflow/client-v2'),
  eventBus: EventTarget,
  manualPluginName: string,
) {
  const { Instruction, WorkflowTypedVariableInput, useWorkflowTaskRecord } = runtime;
  function ReviewFields() {
    const t = useT();
    return (
      <>
        {(
          [
            ['attachmentId', 'PDF attachment ID', true],
            ['ocrData', 'OCR JSON', true],
            ['assigneeId', 'Reviewer ID', true],
            ['metadata', 'Metadata', false],
            ['mappingProfileName', 'Mapping profile name', false],
            ['title', 'Task title', false],
          ] as const
        ).map(([key, label, required]) => (
          <Form.Item key={key} name={['config', key]} label={t(label)} rules={[{ required }]}>
            <WorkflowTypedVariableInput
              nullable={!required}
              types={
                key === 'ocrData' || key === 'metadata'
                  ? ['object']
                  : key === 'assigneeId' || key === 'attachmentId'
                    ? ['number', 'string']
                    : ['string']
              }
            />
          </Form.Item>
        ))}
      </>
    );
  }
  class ReviewNode extends Instruction {
    type = OCR_NODE;
    title = '{{t("OCR verification", { ns: "plugin-ocr-verify-block" })}}';
    group = 'extended';
    async = true;
    FieldsetLoader = async () => ({ default: ReviewFields });
    useVariables(node: { key: string; title: string }) {
      return { value: node.key, label: node.title, children: OUTPUT_FIELDS.map((key) => ({ value: key, label: key })) };
    }
  }
  workflow.registerInstruction(OCR_NODE, ReviewNode);
  function bind() {
    const manual = workflow.taskTypes.get('manual');
    if (manual) manual.Detail = withReviewDetail(manual.Detail, useWorkflowTaskRecord);
  }
  if (workflow.taskTypes.get('manual')) bind();
  else eventBus.addEventListener(`plugin:${manualPluginName}:loaded`, bind, { once: true });
}
