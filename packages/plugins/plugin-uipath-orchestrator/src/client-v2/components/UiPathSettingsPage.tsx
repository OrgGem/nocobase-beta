// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  DatePicker,
  Drawer,
  Input,
  Segmented,
  Select,
  Space,
  Tabs,
  TreeSelect,
  Typography,
} from 'antd';
import { ReloadOutlined, SettingOutlined } from '@ant-design/icons';
import {
  InstanceProvider,
  useCurrentInstance,
  type AutoRefreshSeconds,
  type TimePreset,
  type UiPathAdminTab,
  type UiPathMainTab,
} from '../context/InstanceContext';
import { CorrelationTracePanel } from '../CorrelationTracePanel';
import { useT } from '../locale';
import { isUuid } from '../utils/odataFilters';

// Tab components — each is a self-contained module
import { OverviewDashboard } from './OverviewDashboard';
import { JobManager } from './JobManager';
import { LogExplorer } from './LogExplorer';
import { QueueManager } from './QueueManager';
import { ProcessManager } from './ProcessManager';
import { AssetManager } from './AssetManager';
import { RobotSessionPanel } from './RobotSessionPanel';
import { FolderUserPanel } from './FolderUserPanel';
import { AlertManager } from './AlertManager';
import { InstanceManager } from './InstanceManager';
import { BusinessMonitor } from './BusinessMonitor';

type QuickTraceTarget = { kind: 'job'; jobKey: string } | { kind: 'queueItem'; id: number };

class UiPathTabErrorBoundary extends React.Component<
  React.PropsWithChildren<{ title: string }>,
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return <Alert type="error" showIcon message={this.props.title} description={this.state.error.message} />;
    }

    return this.props.children;
  }
}

function tabLabelWithBadge(label: string, count: number) {
  if (count <= 0) return label;
  return (
    <Space size={6}>
      <span>{label}</span>
      <Badge count={count} size="small" overflowCount={99} />
    </Space>
  );
}

// ─── Instance + Folder + Time Preset + Quick Trace Header Bar ───────

const HeaderBar: React.FC = () => {
  const {
    instanceId,
    setInstanceId,
    instances,
    loading,
    folderId,
    folderKey,
    folderPath,
    folderReady,
    setFolder,
    folders,
    folderSyncError,
    retryFolderSync,
    timePreset,
    applyTimePreset,
    customDateRange,
    setCustomDateRange,
    autoRefreshSeconds,
    setAutoRefreshSeconds,
    triggerRefresh,
    navigateToTab,
  } = useCurrentInstance();
  const t = useT();
  const [quickQuery, setQuickQuery] = useState('');
  const [quickTraceTarget, setQuickTraceTarget] = useState<QuickTraceTarget | null>(null);

  const handleQuickTrace = (rawValue: string) => {
    const query = rawValue.trim();
    if (!query) return;

    if (isUuid(query)) {
      setQuickTraceTarget({ kind: 'job', jobKey: query });
      return;
    }

    if (/^\d+$/.test(query)) {
      setQuickTraceTarget({ kind: 'queueItem', id: Number(query) });
      return;
    }

    navigateToTab('logs', { logQueueItem: query });
  };

  return (
    <>
      {folderSyncError ? (
        <Alert
          type="warning"
          showIcon
          message={t('Failed')}
          description={folderSyncError}
          action={
            <Button size="small" onClick={retryFolderSync}>
              {t('Sync')}
            </Button>
          }
          style={{ marginBottom: 12 }}
        />
      ) : null}
      <Space style={{ marginBottom: 12, width: '100%', justifyContent: 'space-between' }} wrap size="small">
        <Space wrap size="small">
          {instances.length > 1 && (
            <Space size={6}>
              <Typography.Text strong>{t('Instance')}:</Typography.Text>
              <Select
                aria-label={t('Instance')}
                value={instanceId}
                onChange={setInstanceId}
                loading={loading}
                style={{ minWidth: 200 }}
                options={instances.map((i) => ({
                  label: `${String(i.name || i.id)} (${String(i.deploymentType || '')})`,
                  value: i.id,
                }))}
              />
            </Space>
          )}
          {folders.length > 0 && (
            <Space size={6}>
              <Typography.Text strong>{t('Folder')}:</Typography.Text>
              <TreeSelect
                aria-label={t('Folder')}
                value={folderId ?? undefined}
                onChange={(val?: number) => {
                  if (val == null) return;
                  const f = folders.find((item) => item.folderId === val);
                  setFolder(val, f?.folderKey || null, f?.fullyQualifiedName || null);
                }}
                style={{ minWidth: 180 }}
                treeData={buildFolderTree(folders)}
                placeholder={t('All Folders')}
                showSearch
                treeNodeFilterProp="title"
              />
            </Space>
          )}
          <Segmented
            aria-label={t('Time Range')}
            size="small"
            value={timePreset}
            onChange={(val) => applyTimePreset(val as TimePreset)}
            options={[
              { label: '15m', value: '15m' },
              { label: '1h', value: '1h' },
              { label: '6h', value: '6h' },
              { label: '24h', value: '24h' },
              { label: '7d', value: '7d' },
              { label: t('All'), value: 'all' },
              { label: t('Custom'), value: 'custom' },
            ]}
          />
          {timePreset === 'custom' && (
            <DatePicker.RangePicker
              aria-label={t('Date Range')}
              size="small"
              showTime
              value={customDateRange as React.ComponentProps<typeof DatePicker.RangePicker>['value']}
              onChange={(range) => setCustomDateRange(range)}
              style={{ minWidth: 320 }}
            />
          )}
        </Space>

        <Space wrap size="small">
          <Input.Search
            aria-label={t('Quick trace by Job Key, Queue ID, or Reference')}
            size="small"
            placeholder={t('Quick trace: Job Key / Queue ID / Ref')}
            value={quickQuery}
            onChange={(event) => setQuickQuery(event.target.value)}
            onSearch={handleQuickTrace}
            allowClear
            style={{ width: 250 }}
          />
          <Select
            aria-label={t('Auto Refresh')}
            size="small"
            value={autoRefreshSeconds}
            onChange={(val) => setAutoRefreshSeconds(val as AutoRefreshSeconds)}
            style={{ width: 112 }}
            options={[
              { label: t('Auto: Off'), value: 0 },
              { label: t('Auto: 30s'), value: 30 },
              { label: t('Auto: 60s'), value: 60 },
            ]}
          />
          <Button size="small" icon={<ReloadOutlined />} onClick={triggerRefresh}>
            {t('Refresh')}
          </Button>
        </Space>
      </Space>

      <Drawer
        title={t('Execution Trace')}
        open={Boolean(quickTraceTarget)}
        onClose={() => setQuickTraceTarget(null)}
        width={920}
      >
        {quickTraceTarget ? (
          <CorrelationTracePanel
            target={quickTraceTarget}
            instanceId={instanceId}
            folderId={folderId}
            folderKey={folderKey}
            folderPath={folderPath}
            folderReady={folderReady}
            onCloseDrawer={() => setQuickTraceTarget(null)}
          />
        ) : null}
      </Drawer>
    </>
  );
};

interface FolderNodeInput {
  folderId: number;
  folderKey?: string | null;
  displayName?: unknown;
  parentId?: unknown;
}

interface FolderTreeNode {
  title: string;
  value: number;
  key: string;
  children: FolderTreeNode[];
}

function buildFolderTree(folders: FolderNodeInput[]): FolderTreeNode[] {
  const map = new Map<number, FolderTreeNode>();
  const roots: FolderTreeNode[] = [];

  for (const f of folders) {
    map.set(f.folderId, {
      title: String(f.displayName || f.folderId),
      value: f.folderId,
      key: f.folderKey || String(f.folderId),
      children: [],
    });
  }

  for (const f of folders) {
    const node = map.get(f.folderId);
    const parentId = typeof f.parentId === 'number' ? f.parentId : Number(f.parentId);
    if (node && parentId && map.has(parentId)) {
      map.get(parentId)?.children.push(node);
    } else if (node) {
      roots.push(node);
    }
  }

  return roots;
}

// ─── Administration Sub-Tabs (Resources & Configuration) ────────────

const AdministrationPanel: React.FC = () => {
  const t = useT();
  const { adminTab, setAdminTab } = useCurrentInstance();
  const tab = (title: string, children: React.ReactNode) => (
    <UiPathTabErrorBoundary title={title}>{children}</UiPathTabErrorBoundary>
  );

  const items = [
    { key: 'processes', label: t('Processes'), children: tab(t('Processes'), <ProcessManager />) },
    { key: 'assets', label: t('Assets'), children: tab(t('Assets'), <AssetManager />) },
    { key: 'robots', label: t('Robots & Sessions'), children: tab(t('Robots & Sessions'), <RobotSessionPanel />) },
    { key: 'folders', label: t('Users & Folders'), children: tab(t('Users & Folders'), <FolderUserPanel />) },
    { key: 'alerts', label: t('Alerts'), children: tab(t('Alerts'), <AlertManager />) },
    { key: 'instances', label: t('Instances'), children: tab(t('Instances'), <InstanceManager />) },
  ];

  return (
    <Tabs
      type="card"
      size="small"
      activeKey={adminTab}
      onChange={(key) => setAdminTab(key as UiPathAdminTab)}
      items={items}
    />
  );
};

// ─── Settings Page Content ──────────────────────────────────────────

const UiPathSettingsContent: React.FC = () => {
  const t = useT();
  const { activeTab, setActiveTab, issueCounts, instances, loading, navigateToTab } = useCurrentInstance();
  const tab = (title: string, children: React.ReactNode) => (
    <UiPathTabErrorBoundary title={title}>{children}</UiPathTabErrorBoundary>
  );
  const totalIssues = issueCounts.jobs + issueCounts.queues + issueCounts.logs;

  const items = [
    {
      key: 'overview',
      label: tabLabelWithBadge(t('Overview & Issues'), totalIssues),
      children: tab(t('Overview & Issues'), <OverviewDashboard />),
    },
    {
      key: 'jobs',
      label: tabLabelWithBadge(t('Jobs'), issueCounts.jobs),
      children: tab(t('Jobs'), <JobManager />),
    },
    {
      key: 'queues',
      label: tabLabelWithBadge(t('Queues'), issueCounts.queues),
      children: tab(t('Queues'), <QueueManager />),
    },
    {
      key: 'logs',
      label: tabLabelWithBadge(t('Robot Logs'), issueCounts.logs),
      children: tab(t('Robot Logs'), <LogExplorer />),
    },
    {
      key: 'business',
      label: t('Business Monitor'),
      children: tab(t('Business Monitor'), <BusinessMonitor />),
    },
    {
      key: 'admin',
      label: (
        <Space size={6}>
          <SettingOutlined aria-hidden="true" />
          <span>{t('Administration')}</span>
        </Space>
      ),
      children: tab(t('Administration'), <AdministrationPanel />),
    },
  ];

  return (
    <div>
      <HeaderBar />
      {!loading && instances.length === 0 && activeTab !== 'admin' ? (
        <Alert
          type="info"
          showIcon
          message={t('No UiPath Orchestrator instance configured')}
          description={t('Add an Orchestrator instance under Administration → Instances to begin monitoring.')}
          action={
            <Button size="small" type="primary" onClick={() => navigateToTab('admin', { adminTab: 'instances' })}>
              {t('Configure Instance')}
            </Button>
          }
          style={{ marginBottom: 12 }}
        />
      ) : null}
      <Tabs activeKey={activeTab} onChange={(key) => setActiveTab(key as UiPathMainTab)} items={items} />
    </div>
  );
};

// ─── Root Export ─────────────────────────────────────────────────────

export const UiPathSettingsPage: React.FC = () => {
  return (
    <InstanceProvider>
      <UiPathSettingsContent />
    </InstanceProvider>
  );
};
