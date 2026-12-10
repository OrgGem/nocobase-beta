// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Badge, Space, Tabs } from 'antd';
import {
  BellOutlined,
  ClusterOutlined,
  CloudServerOutlined,
  DashboardOutlined,
  HistoryOutlined,
  KeyOutlined,
  LineChartOutlined,
  PartitionOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { InstanceProvider, useCurrentInstance } from '../context/InstanceContext';
import { InstanceStatusBar } from './InstanceStatusBar';
import { Dashboard } from './Dashboard';
import { WorkflowList } from './WorkflowList';
import { ExecutionList } from './ExecutionList';
import { CredentialManager } from './CredentialManager';
import { VariableManager } from './VariableManager';
import { MetricsPanel } from './MetricsPanel';
import { WorkerStatus } from './WorkerStatus';
import { AlertManager } from './AlertManager';
import { InstanceManager } from './InstanceManager';
import { useT } from '../locale';

const SettingsContent: React.FC = () => {
  const t = useT();
  const { activeTab, setActiveTab, overview, currentInstance } = useCurrentInstance();

  const items = [
    {
      key: 'dashboard',
      label: (
        <Space size={6}>
          <DashboardOutlined />
          <span>{t('Dashboard')}</span>
        </Space>
      ),
      children: <Dashboard active={activeTab === 'dashboard'} />,
    },
    {
      key: 'workflows',
      label: (
        <Space size={6}>
          <PartitionOutlined />
          <span>{t('Workflows')}</span>
          {currentInstance?.totalWorkflows ? (
            <Badge
              count={currentInstance.totalWorkflows}
              size="small"
              overflowCount={999}
              style={{ backgroundColor: '#1677ff' }}
            />
          ) : null}
        </Space>
      ),
      children: <WorkflowList active={activeTab === 'workflows'} />,
    },
    {
      key: 'executions',
      label: (
        <Space size={6}>
          <HistoryOutlined />
          <span>{t('Executions')}</span>
          {overview?.recentErrors24h ? (
            <Badge count={overview.recentErrors24h} size="small" overflowCount={99} />
          ) : null}
        </Space>
      ),
      children: <ExecutionList active={activeTab === 'executions'} />,
    },
    {
      key: 'metrics',
      label: (
        <Space size={6}>
          <LineChartOutlined />
          <span>{t('System Metrics')}</span>
        </Space>
      ),
      children: <MetricsPanel active={activeTab === 'metrics'} />,
    },
    {
      key: 'workers',
      label: (
        <Space size={6}>
          <ClusterOutlined />
          <span>{t('Workers')}</span>
        </Space>
      ),
      children: <WorkerStatus active={activeTab === 'workers'} />,
    },
    {
      key: 'credentials',
      label: (
        <Space size={6}>
          <KeyOutlined />
          <span>{t('Credentials')}</span>
        </Space>
      ),
      children: <CredentialManager active={activeTab === 'credentials'} />,
    },
    {
      key: 'variables',
      label: (
        <Space size={6}>
          <SettingOutlined />
          <span>{t('Variables')}</span>
        </Space>
      ),
      children: <VariableManager active={activeTab === 'variables'} />,
    },
    {
      key: 'alerts',
      label: (
        <Space size={6}>
          <BellOutlined />
          <span>{t('Alerts')}</span>
          {overview?.firingAlertsCount ? (
            <Badge count={overview.firingAlertsCount} size="small" overflowCount={99} />
          ) : null}
        </Space>
      ),
      children: <AlertManager active={activeTab === 'alerts'} />,
    },
    {
      key: 'instances',
      label: (
        <Space size={6}>
          <CloudServerOutlined />
          <span>{t('Instances')}</span>
        </Space>
      ),
      children: <InstanceManager />,
    },
  ];

  return (
    <div>
      <InstanceStatusBar />
      <Tabs activeKey={activeTab} onChange={setActiveTab} items={items} destroyInactiveTabPane={false} />
    </div>
  );
};

export const N8nSettingsPage: React.FC = () => (
  <InstanceProvider>
    <SettingsContent />
  </InstanceProvider>
);
