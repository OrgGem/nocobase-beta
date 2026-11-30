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
import { ElasticFilterBar } from '../components/ElasticFilterBar';
import { tExpr } from '../locale';

export interface ElasticFilterBarBlockModelProps {
  referenceReportId?: ID;
  filterFieldsCsv?: string;
  showGlobalKql?: boolean;
  showGlobalTimeRange?: boolean;
  syncGroup?: string;
}

export class ElasticFilterBarBlockModel extends BlockModel {
  declare props: ElasticFilterBarBlockModelProps;

  renderComponent() {
    const scopeKey = resolveFlowRootScopeId(
      this as unknown as { uid?: string; parent?: unknown },
      this.props.syncGroup,
    );
    return (
      <ElasticFilterBar
        scopeKey={scopeKey}
        referenceReportId={this.props.referenceReportId}
        filterFieldsCsv={this.props.filterFieldsCsv ?? ''}
        showGlobalKql={this.props.showGlobalKql !== false}
        showGlobalTimeRange={this.props.showGlobalTimeRange !== false}
      />
    );
  }
}

ElasticFilterBarBlockModel.define({
  label: tExpr('Elastic Filter Bar'),
  createModelOptions: { use: 'ElasticFilterBarBlockModel' },
});

ElasticFilterBarBlockModel.registerFlow({
  key: 'elasticFilterBarBlockSettings',
  title: tExpr('Elastic filter bar settings'),
  on: 'beforeRender',
  steps: {
    editFilterBar: {
      title: tExpr('Elastic filter bar settings'),
      uiMode: {
        type: 'dialog',
        props: {
          width: 520,
          style: { maxWidth: 'calc(100vw - 32px)' },
          centered: true,
        },
      },
      uiSchema: {
        referenceReportId: {
          title: tExpr('Report'),
          'x-decorator': 'FormItem',
          'x-component': 'ElasticReportSelect',
        },
        filterFieldsCsv: {
          title: tExpr('Filter Fields (comma-separated, e.g. service, region)'),
          type: 'string',
          'x-decorator': 'FormItem',
          'x-component': 'Input',
        },
        showGlobalKql: {
          title: tExpr('Show global KQL input'),
          type: 'boolean',
          'x-decorator': 'FormItem',
          'x-component': 'Switch',
        },
        showGlobalTimeRange: {
          title: tExpr('Show global time range'),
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
        showGlobalKql: true,
        showGlobalTimeRange: true,
        filterFieldsCsv: '',
        syncGroup: '',
      },
      handler(ctx, params) {
        ctx.model.setProps({
          referenceReportId: params.referenceReportId,
          filterFieldsCsv: typeof params.filterFieldsCsv === 'string' ? params.filterFieldsCsv : '',
          showGlobalKql: params.showGlobalKql !== false,
          showGlobalTimeRange: params.showGlobalTimeRange !== false,
          syncGroup: typeof params.syncGroup === 'string' ? params.syncGroup : '',
        });
      },
    },
  },
});

export default ElasticFilterBarBlockModel;
