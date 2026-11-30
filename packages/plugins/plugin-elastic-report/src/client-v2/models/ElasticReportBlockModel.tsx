/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BlockModel } from '@nocobase/client-v2';
import React from 'react';
import type { ID } from '../../shared/types';
import { resolveFlowRootScopeId } from '../bus/DashboardFilterBus';
import { ElasticReportBlock } from '../components/ElasticReportBlock';
import { tExpr } from '../locale';

export interface ElasticReportBlockModelProps {
  reportId?: ID;
  showToolbar?: boolean;
  compact?: boolean;
  subscribeDashboardFilters?: boolean;
  syncGroup?: string;
}

export class ElasticReportBlockModel extends BlockModel {
  declare props: ElasticReportBlockModelProps;

  renderComponent() {
    const scopeKey = resolveFlowRootScopeId(
      this as unknown as { uid?: string; parent?: unknown },
      this.props.syncGroup,
    );
    const contextRecord = (this as unknown as { context?: { record?: unknown } }).context?.record;
    return (
      <ElasticReportBlock
        reportId={this.props.reportId}
        showToolbar={this.props.showToolbar !== false}
        compact={this.props.compact === true}
        scopeKey={scopeKey}
        subscribeDashboardFilters={this.props.subscribeDashboardFilters !== false}
        contextRecord={contextRecord}
      />
    );
  }
}

ElasticReportBlockModel.define({
  label: tExpr('Elastic Report'),
  createModelOptions: { use: 'ElasticReportBlockModel' },
});

ElasticReportBlockModel.registerFlow({
  key: 'elasticReportBlockSettings',
  title: tExpr('Elastic report settings'),
  on: 'beforeRender',
  steps: {
    editReport: {
      title: tExpr('Select report'),
      uiMode: {
        type: 'dialog',
        props: {
          width: 520,
          style: { maxWidth: 'calc(100vw - 32px)' },
          centered: true,
        },
      },
      uiSchema: {
        reportId: {
          title: tExpr('Report'),
          'x-decorator': 'FormItem',
          'x-component': 'ElasticReportSelect',
          required: true,
        },
        showToolbar: {
          title: tExpr('Show interactive toolbar'),
          type: 'boolean',
          'x-decorator': 'FormItem',
          'x-component': 'Switch',
        },
        compact: {
          title: tExpr('Compact layout'),
          type: 'boolean',
          'x-decorator': 'FormItem',
          'x-component': 'Switch',
        },
        subscribeDashboardFilters: {
          title: tExpr('Subscribe to dashboard filter bar'),
          type: 'boolean',
          'x-decorator': 'FormItem',
          'x-component': 'Switch',
        },
        syncGroup: {
          title: tExpr('Sync Group'),
          type: 'string',
          'x-decorator': 'FormItem',
          'x-component': 'Input',
        },
      },
      defaultParams: {
        showToolbar: true,
        compact: false,
        subscribeDashboardFilters: true,
        syncGroup: '',
      },
      handler(ctx, params) {
        ctx.model.setProps({
          reportId: params.reportId,
          showToolbar: params.showToolbar !== false,
          compact: params.compact === true,
          subscribeDashboardFilters: params.subscribeDashboardFilters !== false,
          syncGroup: typeof params.syncGroup === 'string' ? params.syncGroup : '',
        });
      },
    },
  },
});

export default ElasticReportBlockModel;
