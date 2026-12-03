// SPDX-License-Identifier: Apache-2.0

import { BlockModel } from '@nocobase/client-v2';
import { tExpr } from '@nocobase/flow-engine';
import React from 'react';
import { NAMESPACE } from '../../shared/constants';
import { CategorySelect } from '../components/CategorySelect';
import { CollectionFieldPicker, CollectionPicker, ColumnMappingsInput } from '../components/OcrBlockConfigFields';
import { OcrVerifyBlock } from '../components/OcrVerifyBlock';
import type { OcrBlockProps } from '../types';

export class OcrVerifyBlockModel extends BlockModel {
  // Only override renderComponent — base BlockModel.render() wraps this in
  // BlockItemCard with title, description, heightMode, and settings toolbar.
  renderComponent() {
    const blockProps = this.props || {};
    return <OcrVerifyBlock {...blockProps} />;
  }
}

OcrVerifyBlockModel.define({
  label: tExpr('OCR Verify', { ns: NAMESPACE }),
  createModelOptions: {
    use: 'OcrVerifyBlockModel',
  },
});

// Settings flow for v2 runtime.
// Title, description, block height, linkage rules, and remove are inherited
// from BlockModel.registerFlow('cardSettings') automatically.
OcrVerifyBlockModel.registerFlow({
  key: 'ocrVerifyBlockSettings',
  title: tExpr('OCR Verify block settings', { ns: NAMESPACE }),
  sort: -100,
  steps: {
    editOcrVerifyBlock: {
      title: tExpr('Edit OCR Verify block', { ns: NAMESPACE }),
      uiSchema(ctx) {
        const t = (key: string) => ctx.t(key, { ns: NAMESPACE });
        const recordFields = {
          dependencies: ['sourceMode'],
          fulfill: { state: { visible: "{{$deps[0] !== 'workflowTask'}}" } },
        };
        const manualRecordOnly = {
          dependencies: ['sourceMode'],
          fulfill: { state: { visible: "{{$deps[0] === 'manualRecord'}}" } },
        };
        return {
          sourceMode: {
            title: t('Source mode'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': 'Select',
            default: 'currentRecord',
            enum: [
              { label: t('Current record'), value: 'currentRecord' },
              { label: t('Manual record'), value: 'manualRecord' },
              { label: t('Current workflow task'), value: 'workflowTask' },
            ],
            required: true,
          },
          collection: {
            'x-reactions': recordFields,
            title: t('Collection'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': CollectionPicker,
            description: t('Optional for current-record blocks.'),
          },
          recordId: {
            'x-reactions': manualRecordOnly,
            title: t('Record ID'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': 'Input',
            description: t('Only used in manual-record mode.'),
          },
          pdfField: {
            'x-reactions': recordFields,
            title: t('PDF attachment field'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': CollectionFieldPicker,
            'x-component-props': { fieldKind: 'attachment', allowClear: false },
            required: true,
          },
          jsonField: {
            'x-reactions': recordFields,
            title: t('OCR JSON field'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': CollectionFieldPicker,
            'x-component-props': { fieldKind: 'json', allowClear: false },
            required: true,
          },
          statusField: {
            'x-reactions': recordFields,
            title: t('Status field'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': CollectionFieldPicker,
            'x-component-props': { fieldKind: 'status', allowClear: true },
            description: t('String field updated to accepted/rejected.'),
          },
          categoryId: {
            'x-reactions': recordFields,
            title: t('Verify category / profile'),
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': CategorySelect,
            required: true,
          },
          columnMappings: {
            'x-reactions': recordFields,
            title: t('Column write-back mappings'),
            type: 'object',
            'x-decorator': 'FormItem',
            'x-component': ColumnMappingsInput,
            description: t('Automatically copy verified OCR field values into target collection columns on Accept.'),
          },
          closeOnSettle: {
            'x-reactions': recordFields,
            title: t('Close popup after Accept or Reject'),
            type: 'boolean',
            'x-decorator': 'FormItem',
            'x-component': 'Checkbox',
          },
        };
      },
      handler(ctx, params: OcrBlockProps) {
        ctx.model.setProps(params);
      },
    },
  },
});
