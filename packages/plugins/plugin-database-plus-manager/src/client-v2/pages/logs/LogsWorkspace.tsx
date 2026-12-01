// SPDX-License-Identifier: Apache-2.0

import { RobotOutlined } from '@ant-design/icons';
import { Button, Space, Tabs } from 'antd';
import React, { useEffect, useState } from 'react';
import type { CollectionSummary, SqlDataSourceOption } from '../../api/database-plus';
import { useT } from '../../locale';
import AiDiagnosticsDrawer, { type DiagnosticsSeed } from './AiDiagnosticsDrawer';
import AlertsTab from './AlertsTab';
import AuditTrailTab from './AuditTrailTab';
import ExternalStorageTab from './ExternalStorageTab';
import LogConsoleTab from './LogConsoleTab';
import LogsOverviewTab from './LogsOverviewTab';
import RequestTraceTab from './RequestTraceTab';
import RuntimeConfigTab from './RuntimeConfigTab';
import SlowQueriesTab from './SlowQueriesTab';

interface LogsWorkspaceProps {
  dataSource: string;
  dataSources: SqlDataSourceOption[];
  collections: CollectionSummary[];
  onOpenSqlConsole: (targetDataSource: string, sql: string) => void;
  onInspectIndexes: (targetDataSource: string, collectionName?: string) => void;
}

export default function LogsWorkspace({
  dataSource,
  dataSources,
  collections,
  onOpenSqlConsole,
  onInspectIndexes,
}: LogsWorkspaceProps) {
  const t = useT();

  const [activeTab, setActiveTab] = useState('overview');
  const [mountedTabs, setMountedTabs] = useState<Set<string>>(() => new Set(['overview']));
  const [traceReqId, setTraceReqId] = useState<string>();
  const [aiOpen, setAiOpen] = useState(false);
  const [aiSeed, setAiSeed] = useState<DiagnosticsSeed>();

  useEffect(() => {
    setMountedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  function handleOpenTrace(reqId: string) {
    setTraceReqId(reqId);
    setActiveTab('trace');
  }

  function handleDiagnose(seed: DiagnosticsSeed) {
    setAiSeed(seed);
    setAiOpen(true);
  }

  const renderLazy = (key: string, node: React.ReactNode) =>
    mountedTabs.has(key) ? node : <div style={{ minHeight: 120 }} />;

  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        tabBarExtraContent={
          <Button
            htmlType="button"
            icon={<RobotOutlined />}
            onClick={() => {
              setAiSeed({ logText: '', dataSource });
              setAiOpen(true);
            }}
          >
            {t('AI Diagnostics')}
          </Button>
        }
        items={[
          {
            key: 'overview',
            label: t('Overview'),
            children: renderLazy(
              'overview',
              <LogsOverviewTab
                dataSource={dataSource}
                onOpenSqlConsole={onOpenSqlConsole}
                onInspectIndexes={onInspectIndexes}
                onOpenTrace={handleOpenTrace}
                onDiagnose={handleDiagnose}
              />,
            ),
          },
          {
            key: 'console',
            label: t('Log Console'),
            children: renderLazy('console', <LogConsoleTab dataSource={dataSource} onDiagnose={handleDiagnose} />),
          },
          {
            key: 'slow-queries',
            label: t('Slow Queries'),
            children: renderLazy(
              'slow-queries',
              <SlowQueriesTab
                dataSource={dataSource}
                onOpenSqlConsole={onOpenSqlConsole}
                onInspectIndexes={onInspectIndexes}
                onOpenTrace={handleOpenTrace}
                onDiagnose={handleDiagnose}
              />,
            ),
          },
          {
            key: 'audit',
            label: t('Audit & Diff'),
            children: renderLazy(
              'audit',
              <AuditTrailTab dataSource={dataSource} onOpenTrace={handleOpenTrace} onDiagnose={handleDiagnose} />,
            ),
          },
          {
            key: 'trace',
            label: t('Request Trace'),
            children: renderLazy(
              'trace',
              <RequestTraceTab dataSource={dataSource} initialReqId={traceReqId} onDiagnose={handleDiagnose} />,
            ),
          },
          {
            key: 'alerts',
            label: t('Alerts'),
            children: renderLazy('alerts', <AlertsTab dataSource={dataSource} dataSources={dataSources} />),
          },
          {
            key: 'config',
            label: t('Config & Retention'),
            children: renderLazy('config', <RuntimeConfigTab dataSource={dataSource} collections={collections} />),
          },
          {
            key: 'external-storage',
            label: t('External Storage'),
            children: renderLazy(
              'external-storage',
              <ExternalStorageTab dataSource={dataSource} onDiagnose={handleDiagnose} />,
            ),
          },
        ]}
      />

      <AiDiagnosticsDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        defaultDataSource={dataSource}
        seed={aiSeed}
      />
    </Space>
  );
}
