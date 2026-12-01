// SPDX-License-Identifier: Apache-2.0

import { DatabaseOutlined, FileSearchOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import { Alert, Button, Card, Form, Segmented, Select, Space, Switch, Tabs } from 'antd';
import React, { useMemo, useState } from 'react';
import {
  fetchStatistics,
  unwrapResponse,
  type CollectionSummary,
  type OverviewStatisticsResult,
  type SqlDataSourceOption,
} from '../api/database-plus';
import { ALL_DATASOURCES_VALUE } from '../api/logs';
import { useT } from '../locale';
import AggregatePane from './AggregatePane';
import IndexesPane from './IndexesPane';
import PaginationSettingsPage from './PaginationSettingsPage';
import SqlConsolePane from './SqlConsolePane';
import StatisticsPane from './StatisticsPane';
import LogsWorkspace from './logs/LogsWorkspace';

type WorkspaceMode = 'tools' | 'logs';

export default function DatabasePlusPage() {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [workspace, setWorkspace] = useState<WorkspaceMode>('tools');
  const [dataSource, setDataSource] = useState('main');
  const [lastSpecificDs, setLastSpecificDs] = useState('main');
  const [includeSystem, setIncludeSystem] = useState(false);

  const [activeToolsTab, setActiveToolsTab] = useState('pagination');
  const [seededSql, setSeededSql] = useState<string>();
  const [seededIndexCollection, setSeededIndexCollection] = useState<string>();

  const statsTargetDs = dataSource === ALL_DATASOURCES_VALUE ? lastSpecificDs || 'main' : dataSource;

  const {
    data: overview,
    loading,
    error,
    refresh,
  } = useRequest(
    async () =>
      unwrapResponse<OverviewStatisticsResult>(
        await fetchStatistics(api, '', { dataSource: statsTargetDs, includeSystem }),
      ),
    { refreshDeps: [statsTargetDs, includeSystem] },
  );

  const connectedDataSources = useMemo<SqlDataSourceOption[]>(
    () =>
      overview?.dataSources?.length
        ? overview.dataSources
        : [{ key: 'main', displayName: 'Main', dialect: 'sql', isSql: true }],
    [overview?.dataSources],
  );
  const collections: CollectionSummary[] = overview?.collections ?? [];
  const views: unknown[] = Array.isArray(overview?.views) ? overview.views : [];

  const selectedDsMeta = useMemo(
    () => connectedDataSources.find((item) => item.key === statsTargetDs),
    [connectedDataSources, statsTargetDs],
  );
  const isSqlSupported = selectedDsMeta?.isSql !== false && overview?.isSql !== false;

  const selectorOptions = useMemo(() => {
    const base = connectedDataSources.map((ds) => {
      const rawName = ds.displayName || ds.key;
      const unwrapped = rawName.replace(/^\{\{\s*t\(\s*['"](.+?)['"]\s*(?:,.*)?\)\s*\}\}$/, '$1');
      const translatedName = unwrapped === 'Main' ? t('Main') : unwrapped;
      return {
        value: ds.key,
        label: ds.dialect && ds.dialect !== 'sql' ? `${translatedName} (${ds.dialect})` : translatedName,
      };
    });
    if (workspace === 'logs') {
      return [{ value: ALL_DATASOURCES_VALUE, label: t('All data sources') }, ...base];
    }
    return base;
  }, [connectedDataSources, workspace, t]);

  function handleWorkspaceChange(nextMode: WorkspaceMode) {
    setWorkspace(nextMode);
    if (nextMode === 'tools' && dataSource === ALL_DATASOURCES_VALUE) {
      setDataSource(lastSpecificDs || 'main');
    }
  }

  function handleDataSourceChange(nextDs: string) {
    setDataSource(nextDs);
    if (nextDs !== ALL_DATASOURCES_VALUE) {
      setLastSpecificDs(nextDs);
    }
  }

  function handleOpenSqlConsole(targetDs: string, sql: string) {
    const cleanDs = targetDs && targetDs !== ALL_DATASOURCES_VALUE ? targetDs : 'main';
    setDataSource(cleanDs);
    setLastSpecificDs(cleanDs);
    setSeededSql(sql);
    setWorkspace('tools');
    setActiveToolsTab('sql');
  }

  function handleInspectIndexes(targetDs: string, collectionName?: string) {
    const cleanDs = targetDs && targetDs !== ALL_DATASOURCES_VALUE ? targetDs : 'main';
    setDataSource(cleanDs);
    setLastSpecificDs(cleanDs);
    setSeededIndexCollection(collectionName);
    setWorkspace('tools');
    setActiveToolsTab('indexes');
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small">
        <Space wrap align="center" style={{ width: '100%', justifyContent: 'space-between' }}>
          <Form layout="inline">
            <Form.Item label={t('Data source')} htmlFor="dpm-datasource-select">
              <Select
                id="dpm-datasource-select"
                style={{ minWidth: 230 }}
                showSearch
                optionFilterProp="label"
                value={dataSource}
                onChange={handleDataSourceChange}
                options={selectorOptions}
              />
            </Form.Item>

            {workspace === 'tools' ? (
              <Form.Item label={t('Include system collections')} htmlFor="dpm-include-system">
                <Switch id="dpm-include-system" checked={includeSystem} onChange={setIncludeSystem} />
              </Form.Item>
            ) : null}

            <Form.Item>
              <Button htmlType="button" loading={loading} onClick={refresh}>
                {t('Refresh')}
              </Button>
            </Form.Item>
          </Form>

          <Segmented
            aria-label={t('Workspace')}
            value={workspace}
            onChange={(val) => handleWorkspaceChange(val as WorkspaceMode)}
            options={[
              {
                value: 'tools',
                label: (
                  <Space size={6}>
                    <DatabaseOutlined />
                    <span>{t('Database Tools')}</span>
                  </Space>
                ),
              },
              {
                value: 'logs',
                label: (
                  <Space size={6}>
                    <FileSearchOutlined />
                    <span>{t('Logs & Audit')}</span>
                  </Space>
                ),
              },
            ]}
          />
        </Space>
      </Card>

      {error ? <Alert role="alert" type="error" message={error.message} showIcon /> : null}

      {workspace === 'tools' ? (
        <Tabs
          activeKey={activeToolsTab}
          onChange={setActiveToolsTab}
          items={[
            {
              key: 'pagination',
              label: t('Pagination'),
              children: (
                <PaginationSettingsPage
                  dataSource={statsTargetDs}
                  collections={collections}
                  isSqlSupported={isSqlSupported}
                />
              ),
            },
            {
              key: 'statistics',
              label: t('Statistics'),
              children: (
                <StatisticsPane
                  dataSource={statsTargetDs}
                  includeSystem={includeSystem}
                  collections={collections}
                  views={views}
                  loadingCollections={loading}
                  onRefreshCollections={refresh}
                />
              ),
            },
            {
              key: 'indexes',
              label: t('Indexes'),
              children: (
                <IndexesPane
                  dataSource={statsTargetDs}
                  collections={collections}
                  initialCollection={seededIndexCollection}
                  isSqlSupported={isSqlSupported}
                />
              ),
            },
            {
              key: 'sql',
              label: t('SQL Console'),
              children: (
                <SqlConsolePane
                  dataSource={statsTargetDs}
                  collections={collections}
                  initialSql={seededSql}
                  isSqlSupported={isSqlSupported}
                />
              ),
            },
            {
              key: 'aggregate',
              label: t('Aggregate'),
              children: <AggregatePane dataSource={statsTargetDs} collections={collections} />,
            },
          ]}
        />
      ) : (
        <LogsWorkspace
          dataSource={dataSource}
          dataSources={connectedDataSources}
          collections={collections}
          onOpenSqlConsole={handleOpenSqlConsole}
          onInspectIndexes={handleInspectIndexes}
        />
      )}
    </Space>
  );
}
