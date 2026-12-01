// SPDX-License-Identifier: Apache-2.0

import { CodeOutlined, DatabaseOutlined, RobotOutlined, SearchOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import { Alert, Button, Card, Form, Input, InputNumber, Space, Table, Tag, Typography } from 'antd';
import React, { useEffect, useState } from 'react';
import { getRowKey } from '../../api/database-plus';
import { fetchSlowQueries, type SlowQueryRecord } from '../../api/logs';
import { useT } from '../../locale';
import type { DiagnosticsSeed } from './AiDiagnosticsDrawer';

const { Text } = Typography;

interface SlowQueriesTabProps {
  dataSource: string;
  onOpenSqlConsole: (targetDataSource: string, sql: string) => void;
  onInspectIndexes: (targetDataSource: string, collectionName?: string) => void;
  onOpenTrace: (reqId: string) => void;
  onDiagnose: (seed: DiagnosticsSeed) => void;
}

export default function SlowQueriesTab({
  dataSource,
  onOpenSqlConsole,
  onInspectIndexes,
  onOpenTrace,
  onDiagnose,
}: SlowQueriesTabProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [collectionName, setCollectionName] = useState('');
  const [keyword, setKeyword] = useState('');
  const [minDurationMs, setMinDurationMs] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [rows, setRows] = useState<SlowQueryRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  async function loadPage(targetPage = page, targetPageSize = pageSize) {
    setLoading(true);
    setError(undefined);
    try {
      const res = await fetchSlowQueries(api, {
        dataSource,
        collectionName: collectionName.trim() || undefined,
        keyword: keyword.trim() || undefined,
        minDurationMs: minDurationMs ?? undefined,
        page: targetPage,
        pageSize: targetPageSize,
      });
      setRows(res?.rows || []);
      setTotal(res?.total || 0);
      setPage(targetPage);
      setPageSize(targetPageSize);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    async function initialFetch() {
      setLoading(true);
      setError(undefined);
      try {
        const res = await fetchSlowQueries(api, { dataSource, page: 1, pageSize: 20 });
        setRows(res?.rows || []);
        setTotal(res?.total || 0);
        setPage(1);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    }
    initialFetch();
  }, [api, dataSource]);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small" title={t('Slow Query Monitor')}>
        <Form layout="inline">
          <Form.Item label={t('Collections')} htmlFor="dpm-slow-col">
            <Input
              id="dpm-slow-col"
              style={{ width: 170 }}
              value={collectionName}
              onChange={(e) => setCollectionName(e.target.value)}
              placeholder={t('Collection name')}
            />
          </Form.Item>

          <Form.Item label={t('Min duration (ms)')} htmlFor="dpm-slow-ms">
            <InputNumber
              id="dpm-slow-ms"
              min={0}
              step={100}
              style={{ width: 130 }}
              value={minDurationMs}
              onChange={(val) => setMinDurationMs(typeof val === 'number' ? val : null)}
              placeholder="500"
            />
          </Form.Item>

          <Form.Item label={t('Keyword')} htmlFor="dpm-slow-kw">
            <Input
              id="dpm-slow-kw"
              style={{ width: 220 }}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="SELECT / JOIN / WHERE..."
            />
          </Form.Item>

          <Form.Item>
            <Space>
              <Button
                type="primary"
                htmlType="button"
                icon={<SearchOutlined />}
                loading={loading}
                onClick={() => loadPage(1, pageSize)}
              >
                {t('Search')}
              </Button>
              <Button
                htmlType="button"
                onClick={() => {
                  setCollectionName('');
                  setKeyword('');
                  setMinDurationMs(null);
                  loadPage(1, pageSize);
                }}
              >
                {t('Reset')}
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Card>

      {error ? <Alert role="alert" type="error" showIcon message={error} /> : null}

      <div tabIndex={0} role="region" aria-label={t('Slow Query Monitor')} style={{ overflowX: 'auto' }}>
        <Table<SlowQueryRecord>
          rowKey={getRowKey}
          size="small"
          loading={loading}
          scroll={{ x: 'max-content' }}
          dataSource={rows}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (nextPage, nextSize) => loadPage(nextPage, nextSize),
          }}
          columns={[
            {
              title: t('Time'),
              dataIndex: 'createdAt',
              key: 'createdAt',
              width: 175,
              render: (val: string) => (val ? new Date(val).toLocaleString() : '—'),
            },
            {
              title: t('Data source'),
              dataIndex: 'dataSourceKey',
              key: 'dataSourceKey',
              width: 140,
              render: (val: string, rec) => <Tag color="geekblue">{`${val} (${rec.dialect || 'sql'})`}</Tag>,
            },
            {
              title: t('Collections'),
              dataIndex: 'collectionName',
              key: 'collectionName',
              width: 140,
              render: (val?: string) => (val ? <Tag>{val}</Tag> : '—'),
            },
            {
              title: t('Duration'),
              dataIndex: 'durationMs',
              key: 'durationMs',
              width: 120,
              render: (ms: number, rec) => (
                <Tag color={ms >= (rec.thresholdMs || 500) * 2 ? 'red' : 'volcano'}>{`${ms} ms`}</Tag>
              ),
            },
            {
              title: t('SQL query'),
              dataIndex: 'sqlText',
              key: 'sqlText',
              ellipsis: true,
              render: (sql: string) => <Text code>{sql.slice(0, 160)}</Text>,
            },
            {
              title: t('ReqId'),
              dataIndex: 'reqId',
              key: 'reqId',
              width: 130,
              render: (reqId?: string) =>
                reqId ? (
                  <Button type="link" size="small" htmlType="button" onClick={() => onOpenTrace(reqId)}>
                    {reqId.slice(0, 12)}
                  </Button>
                ) : (
                  '—'
                ),
            },
            {
              title: t('Actions'),
              key: 'actions',
              width: 280,
              fixed: 'right',
              render: (_, record) => {
                const isSelect = /^\s*(SELECT|WITH)\b/i.test(record.sqlText);
                return (
                  <Space size="small" wrap>
                    {isSelect ? (
                      <Button
                        size="small"
                        htmlType="button"
                        icon={<CodeOutlined />}
                        onClick={() => onOpenSqlConsole(record.dataSourceKey, record.sqlText)}
                      >
                        {t('SQL Console')}
                      </Button>
                    ) : null}
                    {record.dialect !== 'non-sql' ? (
                      <Button
                        size="small"
                        htmlType="button"
                        icon={<DatabaseOutlined />}
                        onClick={() => onInspectIndexes(record.dataSourceKey, record.collectionName)}
                      >
                        {t('Indexes')}
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      htmlType="button"
                      icon={<RobotOutlined />}
                      onClick={() =>
                        onDiagnose({
                          logText: record.sqlText,
                          dataSource: record.dataSourceKey,
                          collectionName: record.collectionName,
                          recordType: 'slow_sql',
                          reqId: record.reqId,
                        })
                      }
                    >
                      {t('AI Optimize')}
                    </Button>
                  </Space>
                );
              },
            },
          ]}
        />
      </div>
    </Space>
  );
}
