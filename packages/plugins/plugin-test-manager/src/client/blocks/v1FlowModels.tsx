/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BlockModel } from '@nocobase/client-v2';
import { tExpr } from '@nocobase/flow-engine';
import React from 'react';
import { NAMESPACE } from '../../shared/constants';
import type { TestBlockCommonProps } from '../../shared/types';
import { TestDiffInspectorBlock, TestPipelineMonitorBlock, TestReportOverviewBlock } from './wrappers';

export class TestPipelineMonitorBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as TestBlockCommonProps;
    return <TestPipelineMonitorBlock {...props} />;
  }
}

TestPipelineMonitorBlockModel.define({
  label: tExpr('Test Pipeline Monitor', { ns: [NAMESPACE, 'client'], nsMode: 'fallback' }),
  createModelOptions: { use: 'TestPipelineMonitorBlockModel' },
});

export class TestReportOverviewBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as TestBlockCommonProps;
    return <TestReportOverviewBlock {...props} />;
  }
}

TestReportOverviewBlockModel.define({
  label: tExpr('Test Report Overview', { ns: [NAMESPACE, 'client'], nsMode: 'fallback' }),
  createModelOptions: { use: 'TestReportOverviewBlockModel' },
});

export class TestDiffInspectorBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as TestBlockCommonProps;
    return <TestDiffInspectorBlock {...props} />;
  }
}

TestDiffInspectorBlockModel.define({
  label: tExpr('Test Diff Inspector', { ns: [NAMESPACE, 'client'], nsMode: 'fallback' }),
  createModelOptions: { use: 'TestDiffInspectorBlockModel' },
});
