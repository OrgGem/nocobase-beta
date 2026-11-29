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
import { ElasticReportBlock } from '../components/ElasticReportBlock';
import { ReportSelect } from '../components/ReportSelect';
import { tExpr } from '../locale';

export interface ElasticReportBlockModelProps {
  reportId?: ID;
  showToolbar?: boolean;
  compact?: boolean;
}

export class ElasticReportBlockModel extends BlockModel {
  declare props: ElasticReportBlockModelProps;

  renderComponent() {
    return (
      <ElasticReportBlock
        reportId={this.props.reportId}
        showToolbar={this.props.showToolbar !== false}
        compact={this.props.compact === true}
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
      uiSchema: {
        reportId: {
          title: tExpr('Report'),
          type: 'string',
          'x-decorator': 'FormItem',
          'x-component': ReportSelect,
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
      },
      defaultParams: {
        showToolbar: true,
        compact: false,
      },
      handler(ctx, params) {
        ctx.model.setProps({
          reportId: params.reportId,
          showToolbar: params.showToolbar !== false,
          compact: params.compact === true,
        });
      },
    },
  },
});

export default ElasticReportBlockModel;
