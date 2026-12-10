/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useApp } from '@nocobase/client';
import React from 'react';
import { TestManagerRuntimeProvider } from '../../shared/runtime-context';
import type { TestBlockCommonProps } from '../../shared/types';
import { TestDiffInspectorView } from '../../shared/ui/TestDiffInspectorView';
import { TestManagerSettingsView } from '../../shared/ui/TestManagerSettingsView';
import { TestPipelineMonitorView } from '../../shared/ui/TestPipelineMonitorView';
import { TestReportOverviewView } from '../../shared/ui/TestReportOverviewView';
import { useT, useV1ApiAdapter } from '../locale';

export const TestPipelineMonitorBlock: React.FC<TestBlockCommonProps> = (props) => {
  const app = useApp();
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestPipelineMonitorView {...props} />
    </TestManagerRuntimeProvider>
  );
};

export const TestReportOverviewBlock: React.FC<TestBlockCommonProps> = (props) => {
  const app = useApp();
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestReportOverviewView {...props} />
    </TestManagerRuntimeProvider>
  );
};

export const TestDiffInspectorBlock: React.FC<TestBlockCommonProps> = (props) => {
  const app = useApp();
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestDiffInspectorView {...props} />
    </TestManagerRuntimeProvider>
  );
};

export const TestManagerSettingsPageV1: React.FC = () => {
  const app = useApp();
  const api = useV1ApiAdapter();
  const t = useT();
  return (
    <TestManagerRuntimeProvider api={api} t={t} app={app}>
      <TestManagerSettingsView section="all" />
    </TestManagerRuntimeProvider>
  );
};

const createSettingsTabV1 = (section: 'tenants' | 'suites' | 'workbench'): React.FC => {
  const TabComponent: React.FC = () => {
    const app = useApp();
    const api = useV1ApiAdapter();
    const t = useT();
    return (
      <TestManagerRuntimeProvider api={api} t={t} app={app}>
        <TestManagerSettingsView section={section} />
      </TestManagerRuntimeProvider>
    );
  };
  return TabComponent;
};

export const TestManagerTenantsTabV1 = createSettingsTabV1('tenants');
export const TestManagerSuitesTabV1 = createSettingsTabV1('suites');
export const TestManagerWorkbenchTabV1 = createSettingsTabV1('workbench');
