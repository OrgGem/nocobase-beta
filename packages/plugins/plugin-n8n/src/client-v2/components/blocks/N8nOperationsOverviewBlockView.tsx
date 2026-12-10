// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Card, Tabs } from 'antd';
import { BellOutlined, DashboardOutlined, HistoryOutlined, LineChartOutlined } from '@ant-design/icons';
import { InstanceProvider, useCurrentInstance } from '../../context/InstanceContext';
import { InstanceStatusBar } from '../InstanceStatusBar';
import { Dashboard } from '../Dashboard';
import { ExecutionList } from '../ExecutionList';
import { MetricsPanel } from '../MetricsPanel';
import { AlertManager } from '../AlertManager';
import { useT } from '../../locale';

export interface N8nOperationsOverviewBlockProps {
  instanceId?: number;
  defaultTab?: 'dashboard' | 'executions' | 'metrics' | 'alerts';
  showStatusBar?: boolean;
}

const OverviewBlockInner: React.FC<{ showStatusBar?: boolean }> = ({ showStatusBar = true }) => {
  const t = useT();
  const { activeTab, setActiveTab } = useCurrentInstance();

  const items = [
    {
      key: 'dashboard',
      label: (
        <span>
          <DashboardOutlined /> {t('Dashboard')}
        </span>
      ),
      children: <Dashboard active={activeTab === 'dashboard'} />,
    },
    {
      key: 'executions',
      label: (
        <span>
          <HistoryOutlined /> {t('Executions')}
        </span>
      ),
      children: <ExecutionList active={activeTab === 'executions'} />,
    },
    {
      key: 'metrics',
      label: (
        <span>
          <LineChartOutlined /> {t('System Metrics')}
        </span>
      ),
      children: <MetricsPanel active={activeTab === 'metrics'} />,
    },
    {
      key: 'alerts',
      label: (
        <span>
          <BellOutlined /> {t('Alerts')}
        </span>
      ),
      children: <AlertManager active={activeTab === 'alerts'} />,
    },
  ];

  return (
    <Card size="small">
      {showStatusBar && <InstanceStatusBar />}
      <Tabs activeKey={activeTab} onChange={setActiveTab} items={items} />
    </Card>
  );
};

export const N8nOperationsOverviewBlockView: React.FC<N8nOperationsOverviewBlockProps> = ({
  instanceId,
  defaultTab = 'dashboard',
  showStatusBar = true,
}) => (
  <InstanceProvider initialInstanceId={instanceId ?? null} defaultTab={defaultTab}>
    <OverviewBlockInner showStatusBar={showStatusBar} />
  </InstanceProvider>
);
