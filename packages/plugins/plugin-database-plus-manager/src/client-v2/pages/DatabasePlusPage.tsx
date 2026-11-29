// SPDX-License-Identifier: Apache-2.0

import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import { Alert, Button, Card, Form, Select, Space, Switch, Tabs } from 'antd';
import React, { useState } from 'react';
import {
  fetchStatistics,
  unwrapResponse,
  type CollectionSummary,
  type OverviewStatisticsResult,
  type SqlDataSourceOption,
} from '../api/database-plus';
import { useT } from '../locale';
import AggregatePane from './AggregatePane';
import IndexesPane from './IndexesPane';
import PaginationSettingsPage from './PaginationSettingsPage';
import SqlConsolePane from './SqlConsolePane';
import StatisticsPane from './StatisticsPane';

export default function DatabasePlusPage() {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [dataSource, setDataSource] = useState('main');
  const [includeSystem, setIncludeSystem] = useState(false);

  const {
    data: overview,
    loading,
    error,
    refresh,
  } = useRequest(
    async () => unwrapResponse<OverviewStatisticsResult>(await fetchStatistics(api, '', { dataSource, includeSystem })),
    { refreshDeps: [dataSource, includeSystem] },
  );

  const dataSources: SqlDataSourceOption[] = overview?.dataSources?.length
    ? overview.dataSources
    : [{ key: 'main', displayName: 'Main', dialect: 'sql' }];
  const collections: CollectionSummary[] = overview?.collections ?? [];
  const views: unknown[] = Array.isArray(overview?.views) ? overview.views : [];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small">
        <Form layout="inline">
          <Form.Item label={t('Data source')} htmlFor="dpm-datasource-select">
            <Select
              id="dpm-datasource-select"
              style={{ minWidth: 220 }}
              showSearch
              optionFilterProp="label"
              value={dataSource}
              onChange={(nextDs: string) => setDataSource(nextDs)}
              options={dataSources.map((ds) => ({
                value: ds.key,
                label: `${ds.displayName} (${ds.dialect})`,
              }))}
            />
          </Form.Item>
          <Form.Item label={t('Include system collections')} htmlFor="dpm-include-system">
            <Switch id="dpm-include-system" checked={includeSystem} onChange={setIncludeSystem} />
          </Form.Item>
          <Form.Item>
            <Button htmlType="button" loading={loading} onClick={refresh}>
              {t('Refresh')}
            </Button>
          </Form.Item>
        </Form>
      </Card>

      {error ? <Alert role="alert" type="error" message={error.message} showIcon /> : null}

      <Tabs
        items={[
          {
            key: 'pagination',
            label: t('Pagination'),
            children: <PaginationSettingsPage dataSource={dataSource} collections={collections} />,
          },
          {
            key: 'statistics',
            label: t('Statistics'),
            children: (
              <StatisticsPane
                dataSource={dataSource}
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
            children: <IndexesPane dataSource={dataSource} collections={collections} />,
          },
          {
            key: 'sql',
            label: t('SQL Console'),
            children: <SqlConsolePane dataSource={dataSource} collections={collections} />,
          },
          {
            key: 'aggregate',
            label: t('Aggregate'),
            children: <AggregatePane dataSource={dataSource} collections={collections} />,
          },
        ]}
      />
    </Space>
  );
}
