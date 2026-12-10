// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { BlockModel } from '@nocobase/client-v2';
import {
  N8nOperationsOverviewBlockView,
  type N8nOperationsOverviewBlockProps,
} from '../components/blocks/N8nOperationsOverviewBlockView';
import {
  N8nWorkflowViewerBlockView,
  type N8nWorkflowViewerBlockProps,
} from '../components/blocks/N8nWorkflowViewerBlockView';
import { namespace, tExpr } from '../locale';

function translate(ctx: { t: (key: string, opts?: Record<string, unknown>) => string }, key: string) {
  return ctx.t(key, { ns: [namespace, 'client'], nsMode: 'fallback' });
}

export class N8nOperationsOverviewBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as N8nOperationsOverviewBlockProps;
    return <N8nOperationsOverviewBlockView {...props} />;
  }
}

N8nOperationsOverviewBlockModel.define({
  label: tExpr('n8n Operations Overview'),
  createModelOptions: {
    use: 'N8nOperationsOverviewBlockModel',
  },
});

N8nOperationsOverviewBlockModel.registerFlow({
  key: 'n8nOperationsOverviewSettings',
  title: tExpr('Edit n8n Operations Overview'),
  sort: -100,
  steps: {
    editBlock: {
      title: tExpr('Edit n8n Operations Overview'),
      uiSchema: (ctx) => ({
        instanceId: {
          title: translate(ctx, 'Instance ID (optional)'),
          type: 'number',
          'x-decorator': 'FormItem',
          'x-component': 'InputNumber',
        },
        defaultTab: {
          title: translate(ctx, 'Default Tab'),
          type: 'string',
          default: 'dashboard',
          enum: [
            { label: translate(ctx, 'Dashboard'), value: 'dashboard' },
            { label: translate(ctx, 'Executions'), value: 'executions' },
            { label: translate(ctx, 'System Metrics'), value: 'metrics' },
            { label: translate(ctx, 'Alerts'), value: 'alerts' },
          ],
          'x-decorator': 'FormItem',
          'x-component': 'Select',
        },
        showStatusBar: {
          title: translate(ctx, 'Show Status Bar'),
          type: 'boolean',
          default: true,
          'x-decorator': 'FormItem',
          'x-component': 'Switch',
        },
      }),
      handler(ctx, params: N8nOperationsOverviewBlockProps) {
        ctx.model.setProps(params);
      },
    },
  },
});

export class N8nWorkflowViewerBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as N8nWorkflowViewerBlockProps;
    return <N8nWorkflowViewerBlockView {...props} />;
  }
}

N8nWorkflowViewerBlockModel.define({
  label: tExpr('n8n Workflow Viewer'),
  createModelOptions: {
    use: 'N8nWorkflowViewerBlockModel',
  },
});

N8nWorkflowViewerBlockModel.registerFlow({
  key: 'n8nWorkflowViewerSettings',
  title: tExpr('Edit n8n Workflow Viewer'),
  sort: -100,
  steps: {
    editBlock: {
      title: tExpr('Edit n8n Workflow Viewer'),
      uiSchema: (ctx) => ({
        instanceId: {
          title: translate(ctx, 'Instance ID (optional)'),
          type: 'number',
          'x-decorator': 'FormItem',
          'x-component': 'InputNumber',
        },
        workflowId: {
          title: translate(ctx, 'Default Workflow ID (optional)'),
          type: 'string',
          'x-decorator': 'FormItem',
          'x-component': 'Input',
        },
        defaultMode: {
          title: translate(ctx, 'Default View Mode'),
          type: 'string',
          default: 'embed',
          enum: [
            { label: translate(ctx, 'Readonly Embed'), value: 'embed' },
            { label: translate(ctx, 'Topology Canvas'), value: 'canvas' },
            { label: translate(ctx, 'Recent Executions'), value: 'executions' },
          ],
          'x-decorator': 'FormItem',
          'x-component': 'Select',
        },
        height: {
          title: translate(ctx, 'Viewer Height (px)'),
          type: 'number',
          default: 500,
          'x-decorator': 'FormItem',
          'x-component': 'InputNumber',
        },
      }),
      handler(ctx, params: N8nWorkflowViewerBlockProps) {
        ctx.model.setProps(params);
      },
    },
  },
});
