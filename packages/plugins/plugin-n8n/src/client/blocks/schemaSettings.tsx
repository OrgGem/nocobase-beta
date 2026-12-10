// SPDX-License-Identifier: Apache-2.0

import { ISchema, useField, useFieldSchema } from '@formily/react';
import { SchemaSettings, useDesignable } from '@nocobase/client';
import type { N8nOperationsOverviewBlockProps, N8nWorkflowViewerBlockProps } from './wrappers';
import { tStr, useT } from '../locale';

const overviewSchema: ISchema = {
  type: 'object',
  properties: {
    instanceId: {
      title: tStr('Instance ID (optional)'),
      type: 'number',
      'x-decorator': 'FormItem',
      'x-component': 'InputNumber',
    },
    defaultTab: {
      title: tStr('Default Tab'),
      type: 'string',
      enum: [
        { label: tStr('Dashboard'), value: 'dashboard' },
        { label: tStr('Executions'), value: 'executions' },
        { label: tStr('System Metrics'), value: 'metrics' },
        { label: tStr('Alerts'), value: 'alerts' },
      ],
      'x-decorator': 'FormItem',
      'x-component': 'Select',
    },
    showStatusBar: {
      title: tStr('Show Status Bar'),
      type: 'boolean',
      'x-decorator': 'FormItem',
      'x-component': 'Switch',
    },
  },
};

const workflowViewerSchema: ISchema = {
  type: 'object',
  properties: {
    instanceId: {
      title: tStr('Instance ID (optional)'),
      type: 'number',
      'x-decorator': 'FormItem',
      'x-component': 'InputNumber',
    },
    workflowId: {
      title: tStr('Default Workflow ID (optional)'),
      type: 'string',
      'x-decorator': 'FormItem',
      'x-component': 'Input',
    },
    defaultMode: {
      title: tStr('Default View Mode'),
      type: 'string',
      enum: [
        { label: tStr('Readonly Embed'), value: 'embed' },
        { label: tStr('Topology Canvas'), value: 'canvas' },
        { label: tStr('Recent Executions'), value: 'executions' },
      ],
      'x-decorator': 'FormItem',
      'x-component': 'Select',
    },
    height: {
      title: tStr('Viewer Height (px)'),
      type: 'number',
      'x-decorator': 'FormItem',
      'x-component': 'InputNumber',
    },
  },
};

function createN8nBlockSchemaSettings<T extends Record<string, unknown>>(
  settingsName: string,
  modalTitleKey: string,
  schema: ISchema,
  defaults: T,
): SchemaSettings {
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
          const currentProps = (fieldSchema['x-component-props'] || {}) as T;

          return {
            title: t(modalTitleKey),
            schema,
            initialValues: {
              ...defaults,
              ...currentProps,
            },
            onSubmit(values: T) {
              const nextProps = { ...currentProps, ...values };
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

export const n8nOperationsOverviewSettings = createN8nBlockSchemaSettings<N8nOperationsOverviewBlockProps>(
  'blockSettings:n8nOperationsOverview',
  'Edit n8n Operations Overview',
  overviewSchema,
  { defaultTab: 'dashboard', showStatusBar: true },
);

export const n8nWorkflowViewerSettings = createN8nBlockSchemaSettings<N8nWorkflowViewerBlockProps>(
  'blockSettings:n8nWorkflowViewer',
  'Edit n8n Workflow Viewer',
  workflowViewerSchema,
  { defaultMode: 'embed', height: 500 },
);
