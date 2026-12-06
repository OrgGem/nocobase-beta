/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ISchema, useField, useFieldSchema } from '@formily/react';
import { SchemaSettings, useDesignable } from '@nocobase/client';
import type { TestBlockCommonProps } from '../../shared/types';
import { tStr, useT } from '../locale';

const commonEditSchema: ISchema = {
  type: 'object',
  properties: {
    tenantKey: {
      title: tStr('Tenant Key'),
      type: 'string',
      'x-decorator': 'FormItem',
      'x-component': 'Input',
    },
    branchFilter: {
      title: tStr('Branch Filter'),
      type: 'string',
      'x-decorator': 'FormItem',
      'x-component': 'Input',
    },
    autoRefreshSec: {
      title: tStr('Auto Refresh (seconds)'),
      type: 'number',
      'x-decorator': 'FormItem',
      'x-component': 'InputNumber',
    },
  },
};

function createTestBlockSchemaSettings(settingsName: string, modalTitleKey: string): SchemaSettings {
  return new SchemaSettings({
    name: settingsName,
    items: [
      {
        name: 'editBlock',
        type: 'actionModal',
        useComponentProps() {
          const t = useT();
          const field = useField();
          const fieldSchema = useFieldSchema();
          const { dn } = useDesignable();
          const currentProps = (fieldSchema['x-component-props'] || {}) as TestBlockCommonProps;

          return {
            title: t(modalTitleKey),
            schema: commonEditSchema,
            initialValues: {
              tenantKey: currentProps.tenantKey ?? '',
              branchFilter: currentProps.branchFilter ?? '',
              autoRefreshSec: currentProps.autoRefreshSec ?? 15,
            },
            onSubmit(values: TestBlockCommonProps) {
              const nextProps: TestBlockCommonProps = {
                ...currentProps,
                ...values,
              };
              fieldSchema['x-component-props'] = nextProps;
              field.componentProps = { ...field.componentProps, ...nextProps };
              dn.emit('patch', {
                schema: {
                  'x-uid': fieldSchema['x-uid'],
                  'x-component-props': nextProps,
                },
              });
              dn.refresh();
            },
          };
        },
      },
      {
        name: 'divider',
        type: 'divider',
      },
      {
        name: 'remove',
        type: 'remove',
        componentProps: {
          removeParentsIfNoChildren: true,
          breakRemoveOn: { 'x-component': 'Grid' },
        },
      },
    ],
  });
}

export const testPipelineMonitorSettings = createTestBlockSchemaSettings(
  'blockSettings:testPipelineMonitor',
  'Edit Test Pipeline Monitor',
);

export const testReportOverviewSettings = createTestBlockSchemaSettings(
  'blockSettings:testReportOverview',
  'Edit Test Report Overview',
);

export const testDiffInspectorSettings = createTestBlockSchemaSettings(
  'blockSettings:testDiffInspector',
  'Edit Test Diff Inspector',
);
