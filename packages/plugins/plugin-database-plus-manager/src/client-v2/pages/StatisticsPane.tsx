// SPDX-License-Identifier: Apache-2.0

import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import { Alert, Button, Card, Checkbox, Form, Select, Space, Table, Tag, Typography } from 'antd';
import React, { useEffect, useMemo, useState } from 'react';
import {
  fetchStatistics,
  unwrapResponse,
  type CollectionColumnMeta,
  type CollectionStatisticsResult,
  type CollectionStats,
  type CollectionSummary,
  type OverviewStatisticsResult,
} from '../api/database-plus';
import { useT } from '../locale';

const { Text } = Typography;

function viewLabel(view: unknown): string {
  if (typeof view === 'string') return view;
  if (view && typeof view === 'object') {
    const value = view as Record<string, unknown>;
    return String(value.name ?? value.viewname ?? value.viewName ?? value.table_name ?? 'view');
  }
  return String(view);
}

interface StatisticsPaneProps {
  dataSource?: string;
  includeSystem?: boolean;
  collections?: CollectionSummary[];
  views?: unknown[];
  loadingCollections?: boolean;
  onRefreshCollections?: () => void;
}

export default function StatisticsPane({
  dataSource = 'main',
  includeSystem = false,
  collections,
  views: externalViews,
  loadingCollections,
  onRefreshCollections,
}: StatisticsPaneProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [selectedName, setSelectedName] = useState<string>();
  const [exactCount, setExactCount] = useState(true);
  const [detail, setDetail] = useState<CollectionStats>();
  const [detailError, setDetailError] = useState<string>();

  const {
    data: fallbackOverview,
    loading: fallbackLoading,
    error: overviewError,
    refresh: refreshFallback,
  } = useRequest(
    async () => unwrapResponse<OverviewStatisticsResult>(await fetchStatistics(api, '', { dataSource, includeSystem })),
    {
      ready: collections === undefined,
      refreshDeps: [dataSource, includeSystem],
    },
  );

  const collectionList = useMemo(
    () => collections ?? fallbackOverview?.collections ?? [],
    [collections, fallbackOverview?.collections],
  );
  const viewList = externalViews ?? fallbackOverview?.views ?? [];
  const isLoadingList = loadingCollections ?? fallbackLoading;

  const { run: loadDetail, loading: loadingDetail } = useRequest(
    async (name: string, exact: boolean) =>
      unwrapResponse<CollectionStatisticsResult>(await fetchStatistics(api, name, { dataSource, exact })),
    {
      manual: true,
      onSuccess: (result) => {
        setDetailError(undefined);
        setDetail(result.collection);
      },
      onError: (err: unknown) => {
        setDetail(undefined);
        setDetailError(err instanceof Error ? err.message : String(err));
      },
    },
  );

  useEffect(() => {
    setSelectedName(undefined);
    setDetail(undefined);
    setDetailError(undefined);
  }, [dataSource]);

  function inspectCollection(name: string | undefined) {
    setSelectedName(name);
    if (!name) {
      setDetail(undefined);
      setDetailError(undefined);
      return;
    }
    loadDetail(name, exactCount);
  }

  function handleExactToggle(checked: boolean) {
    setExactCount(checked);
    if (selectedName) {
      loadDetail(selectedName, checked);
    }
  }

  function handleRefresh() {
    if (onRefreshCollections) {
      onRefreshCollections();
    } else {
      refreshFallback();
    }
    if (selectedName) {
      loadDetail(selectedName, exactCount);
    }
  }

  const displayedCollections = useMemo(
    () => (selectedName ? collectionList.filter((item) => item.name === selectedName) : collectionList),
    [collectionList, selectedName],
  );

  const selectedSummary = useMemo(
    () => collectionList.find((item) => item.name === detail?.name),
    [collectionList, detail?.name],
  );

  const detailColumns: CollectionColumnMeta[] = detail?.columns?.length
    ? detail.columns
    : selectedSummary?.columns ?? [];

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card title={t('Collections')} size="small">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Form layout="inline">
            <Form.Item label={t('Select a collection')} htmlFor="dpm-stats-collection">
              <Select
                id="dpm-stats-collection"
                style={{ minWidth: 280 }}
                showSearch
                allowClear
                optionFilterProp="label"
                placeholder={t('Select a collection')}
                value={selectedName}
                onChange={inspectCollection}
                options={collectionList.map((item) => ({
                  value: item.name,
                  label: `${item.title} (${item.name})`,
                }))}
              />
            </Form.Item>
            <Form.Item>
              <Checkbox checked={exactCount} onChange={(e) => handleExactToggle(e.target.checked)}>
                {t('Exact row count')}
              </Checkbox>
            </Form.Item>
            <Form.Item>
              <Button htmlType="button" loading={isLoadingList} onClick={handleRefresh}>
                {t('Refresh')}
              </Button>
            </Form.Item>
          </Form>

          {overviewError ? <Alert role="alert" type="error" message={overviewError.message} showIcon /> : null}

          <div tabIndex={0} role="region" aria-label={t('Collections')} style={{ overflowX: 'auto' }}>
            <Table<CollectionSummary>
              rowKey="name"
              loading={isLoadingList}
              size="small"
              scroll={{ x: 'max-content' }}
              dataSource={displayedCollections}
              pagination={{ pageSize: 15, hideOnSinglePage: true }}
              columns={[
                {
                  title: t('Title'),
                  dataIndex: 'title',
                  key: 'title',
                  render: (value: string, record) => (
                    <Button
                      type="link"
                      htmlType="button"
                      style={{ padding: 0, height: 'auto' }}
                      onClick={() => inspectCollection(record.name)}
                    >
                      {value}
                    </Button>
                  ),
                },
                { title: t('Name'), dataIndex: 'name', key: 'name' },
                { title: t('Table name'), dataIndex: 'tableName', key: 'tableName' },
                {
                  title: t('Primary key'),
                  dataIndex: 'primaryKey',
                  key: 'primaryKey',
                  render: (value?: string | null) => value || '—',
                },
                {
                  title: t('Type'),
                  dataIndex: 'isSystem',
                  key: 'isSystem',
                  render: (isSystem?: boolean) =>
                    isSystem ? <Tag>{t('System')}</Tag> : <Tag color="blue">{t('Custom')}</Tag>,
                },
                {
                  title: t('Estimated row count'),
                  dataIndex: 'estimatedRowCount',
                  key: 'estimatedRowCount',
                  render: (value: number | null) => (value === null ? '—' : value),
                },
              ]}
            />
          </div>
        </Space>
      </Card>

      {detailError ? <Alert role="alert" type="error" message={detailError} showIcon /> : null}

      {detail ? (
        <Card title={detail.name} size="small" loading={loadingDetail}>
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Space wrap>
              <Tag>{`${t('Table name')}: ${detail.tableName}`}</Tag>
              <Tag color={detail.tableExists ? 'green' : 'red'}>
                {detail.tableExists ? t('Table exists') : t('Table missing')}
              </Tag>
              {detail.primaryKey ? <Tag color="purple">{`${t('Primary key')}: ${detail.primaryKey}`}</Tag> : null}
            </Space>
            <Text>
              {t('Estimated row count')}: {detail.estimatedRowCount ?? '—'} · {t('Row count')}: {detail.rowCount ?? '—'}
            </Text>
            {detail.autoIncrement ? (
              <Text>
                {t('Auto increment')}: {detail.autoIncrement.currentVal}
                {detail.autoIncrement.seqName ? ` (${detail.autoIncrement.seqName})` : ''}
              </Text>
            ) : null}

            {detailColumns.length > 0 ? (
              <div tabIndex={0} role="region" aria-label={t('Columns')} style={{ overflowX: 'auto' }}>
                <Table<CollectionColumnMeta>
                  rowKey="name"
                  size="small"
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                  dataSource={detailColumns}
                  columns={[
                    { title: t('Field'), dataIndex: 'fieldName', key: 'fieldName' },
                    { title: t('Columns'), dataIndex: 'name', key: 'name' },
                    { title: t('Title'), dataIndex: 'title', key: 'title' },
                    { title: t('Type'), dataIndex: 'type', key: 'type' },
                    {
                      title: t('Primary key'),
                      dataIndex: 'primaryKey',
                      key: 'primaryKey',
                      render: (val: boolean) => (val ? <Tag color="purple">{t('Yes')}</Tag> : t('No')),
                    },
                    {
                      title: t('Nullable'),
                      dataIndex: 'allowNull',
                      key: 'allowNull',
                      render: (val: boolean) => (val ? t('Yes') : t('No')),
                    },
                  ]}
                />
              </div>
            ) : null}
          </Space>
        </Card>
      ) : null}

      {viewList.length > 0 ? (
        <Card title={t('Views')} size="small">
          <Space wrap>
            {viewList.map((view, index) => (
              <Tag key={index}>{viewLabel(view)}</Tag>
            ))}
          </Space>
        </Card>
      ) : null}
    </Space>
  );
}
