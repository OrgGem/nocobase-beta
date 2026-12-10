/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { BlockModel, useApp } from '@nocobase/client-v2';
import React from 'react';
import { NAMESPACE } from '../../shared/constants';
import { TestManagerRuntimeProvider } from '../../shared/runtime-context';
import type { TestBlockCommonProps } from '../../shared/types';
import { TestDiffInspectorView } from '../../shared/ui/TestDiffInspectorView';
import { TestPipelineMonitorView } from '../../shared/ui/TestPipelineMonitorView';
import { TestReportOverviewView } from '../../shared/ui/TestReportOverviewView';
import { tExpr, useT, useV2ApiAdapter } from '../locale';

const PipelineMonitorConnected: React.FC<TestBlockCommonProps> = (props) => {
  const app = useApp();
  const api = useV2ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestPipelineMonitorView {...props} />
    </TestManagerRuntimeProvider>
  );
};

const ReportOverviewConnected: React.FC<TestBlockCommonProps> = (props) => {
  const app = useApp();
  const api = useV2ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestReportOverviewView {...props} />
    </TestManagerRuntimeProvider>
  );
};

const DiffInspectorConnected: React.FC<TestBlockCommonProps> = (props) => {
  const app = useApp();
  const api = useV2ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestDiffInspectorView {...props} />
    </TestManagerRuntimeProvider>
  );
};

function createCommonBlockSettingsSchema(ctx: { t: (key: string, opts?: Record<string, unknown>) => string }) {
  const t = (key: string) => ctx.t(key, { ns: [NAMESPACE, 'client'], nsMode: 'fallback' });
  return {
    tenantKey: {
      title: t('Tenant Key'),
      type: 'string',
      'x-decorator': 'FormItem',
      'x-component': 'Input',
    },
    branchFilter: {
      title: t('Branch Filter'),
      type: 'string',
      'x-decorator': 'FormItem',
      'x-component': 'Input',
    },
    autoRefreshSec: {
      title: t('Auto Refresh (seconds)'),
      type: 'number',
      default: 15,
      'x-decorator': 'FormItem',
      'x-component': 'InputNumber',
    },
  };
}

export class TestPipelineMonitorBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as TestBlockCommonProps;
    return <PipelineMonitorConnected {...props} />;
  }
}

TestPipelineMonitorBlockModel.define({
  label: tExpr('Test Pipeline Monitor'),
  createModelOptions: {
    use: 'TestPipelineMonitorBlockModel',
  },
});

TestPipelineMonitorBlockModel.registerFlow({
  key: 'testPipelineMonitorBlockSettings',
  title: tExpr('Edit Test Pipeline Monitor'),
  sort: -100,
  steps: {
    editBlock: {
      title: tExpr('Edit Test Pipeline Monitor'),
      uiSchema: createCommonBlockSettingsSchema,
      handler(ctx, params: TestBlockCommonProps) {
        ctx.model.setProps(params);
      },
    },
  },
});

export class TestReportOverviewBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as TestBlockCommonProps;
    return <ReportOverviewConnected {...props} />;
  }
}

TestReportOverviewBlockModel.define({
  label: tExpr('Test Report Overview'),
  createModelOptions: {
    use: 'TestReportOverviewBlockModel',
  },
});

TestReportOverviewBlockModel.registerFlow({
  key: 'testReportOverviewBlockSettings',
  title: tExpr('Edit Test Report Overview'),
  sort: -100,
  steps: {
    editBlock: {
      title: tExpr('Edit Test Report Overview'),
      uiSchema: createCommonBlockSettingsSchema,
      handler(ctx, params: TestBlockCommonProps) {
        ctx.model.setProps(params);
      },
    },
  },
});

export class TestDiffInspectorBlockModel extends BlockModel {
  renderComponent() {
    const props = (this.props || {}) as TestBlockCommonProps;
    return <DiffInspectorConnected {...props} />;
  }
}

TestDiffInspectorBlockModel.define({
  label: tExpr('Test Diff Inspector'),
  createModelOptions: {
    use: 'TestDiffInspectorBlockModel',
  },
});

TestDiffInspectorBlockModel.registerFlow({
  key: 'testDiffInspectorBlockSettings',
  title: tExpr('Edit Test Diff Inspector'),
  sort: -100,
  steps: {
    editBlock: {
      title: tExpr('Edit Test Diff Inspector'),
      uiSchema: createCommonBlockSettingsSchema,
      handler(ctx, params: TestBlockCommonProps) {
        ctx.model.setProps(params);
      },
    },
  },
});
