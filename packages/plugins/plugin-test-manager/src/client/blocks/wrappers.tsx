/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { TestManagerRuntimeProvider } from '../../shared/runtime-context';
import type { TestBlockCommonProps } from '../../shared/types';
import { TestDiffInspectorView } from '../../shared/ui/TestDiffInspectorView';
import { TestManagerSettingsView } from '../../shared/ui/TestManagerSettingsView';
import { TestPipelineMonitorView } from '../../shared/ui/TestPipelineMonitorView';
import { TestReportOverviewView } from '../../shared/ui/TestReportOverviewView';
import { useT, useV1ApiAdapter } from '../locale';

export const TestPipelineMonitorBlock: React.FC<TestBlockCommonProps> = (props) => {
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t}>
      <TestPipelineMonitorView {...props} />
    </TestManagerRuntimeProvider>
  );
};

export const TestReportOverviewBlock: React.FC<TestBlockCommonProps> = (props) => {
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t}>
      <TestReportOverviewView {...props} />
    </TestManagerRuntimeProvider>
  );
};

export const TestDiffInspectorBlock: React.FC<TestBlockCommonProps> = (props) => {
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t}>
      <TestDiffInspectorView {...props} />
    </TestManagerRuntimeProvider>
  );
};

export const TestManagerSettingsPageV1: React.FC = () => {
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t}>
      <TestManagerSettingsView section="all" />
    </TestManagerRuntimeProvider>
  );
};
