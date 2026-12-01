// SPDX-License-Identifier: Apache-2.0

import { CodeOutlined, DatabaseOutlined, RobotOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import { Alert, Button, Card, Col, Empty, Progress, Row, Space, Statistic, Table, Tag, Typography } from 'antd';
import React from 'react';
import { formatCellValue, getRowKey } from '../../api/database-plus';
import { fetchLogsDashboard, type SlowQueryRecord } from '../../api/logs';
import { useT } from '../../locale';
import type { DiagnosticsSeed } from './AiDiagnosticsDrawer';

const { Text } = Typography;

interface LogsOverviewTabProps {
  dataSource: string;
  onOpenSqlConsole: (targetDataSource: string, sql: string) => void;
  onInspectIndexes: (targetDataSource: string, collectionName?: string) => void;
  onOpenTrace: (reqId: string) => void;
  onDiagnose: (seed: DiagnosticsSeed) => void;
}

export default function LogsOverviewTab({
  dataSource,
  onOpenSqlConsole,
  onInspectIndexes,
  onOpenTrace,
  onDiagnose,
}: LogsOverviewTabProps) {
  const ctx = useFlowContext();
  const t = useT();

  const { data, loading, error, refresh } = useRequest(() => fetchLogsDashboard(ctx.api, dataSource), {
    refreshDeps: [dataSource],
  });

  const summary = data?.summary;
  const maxTrendVal = Math.max(1, ...(data?.trend ?? []).map((item) => Math.max(item.requests, item.errors)));
  const totalCategoryBytes = Math.max(
    1,
    (data?.categoryStats ?? []).reduce((sum, item) => sum + item.value, 0),
  );

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {error ? <Alert role="alert" type="error" showIcon message={error.message} /> : null}

      <Row gutter={[12, 12]}>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" loading={loading}>
            <Statistic title={t('Today audits')} value={summary?.todayAuditCount ?? 0} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" loading={loading}>
            <Statistic
              title={t('Today errors')}
              value={summary?.todayErrorCount ?? 0}
              valueStyle={{ color: (summary?.todayErrorCount ?? 0) > 0 ? '#cf1322' : undefined }}
            />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" loading={loading}>
            <Statistic
              title={t('Slow queries today')}
              value={summary?.todaySlowCount ?? 0}
              valueStyle={{ color: (summary?.todaySlowCount ?? 0) > 0 ? '#d46b08' : undefined }}
            />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" loading={loading}>
            <Statistic title={t('Alerts today')} value={summary?.todayAlertCount ?? 0} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" loading={loading}>
            <Statistic title={t('Log files')} value={summary?.totalLogFiles ?? 0} />
          </Card>
        </Col>
        <Col xs={12} sm={8} md={4}>
          <Card size="small" loading={loading}>
            <Statistic title={t('Log disk usage')} value={summary?.totalDiskFormatted ?? '0 B'} />
          </Card>
        </Col>
      </Row>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={14}>
          <Card
            size="small"
            title={t('7-day operation & error trend')}
            extra={
              <Button size="small" htmlType="button" onClick={refresh} loading={loading}>
                {t('Refresh')}
              </Button>
            }
          >
            {(data?.trend ?? []).length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              <Space direction="vertical" size="small" style={{ width: '100%' }}>
                {(data?.trend ?? []).map((day) => (
                  <div key={day.date} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <Text style={{ width: 52 }}>{day.date}</Text>
                    <div style={{ flex: 1 }}>
                      <Progress
                        percent={Math.round((day.requests / maxTrendVal) * 100)}
                        success={{ percent: Math.round((day.errors / maxTrendVal) * 100) }}
                        showInfo={false}
                        size="small"
                      />
                    </div>
                    <Space size="small" style={{ minWidth: 150, justifyContent: 'flex-end' }}>
                      <Tag color="blue">{`${t('Audits')}: ${day.requests}`}</Tag>
                      <Tag color={day.errors > 0 ? 'red' : 'default'}>{`${t('Errors')}: ${day.errors}`}</Tag>
                    </Space>
                  </div>
                ))}
              </Space>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={10}>
          <Card size="small" title={t('Log storage breakdown')}>
            {(data?.categoryStats ?? []).length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No log files yet')} />
            ) : (
              <Space direction="vertical" size="small" style={{ width: '100%' }}>
                {(data?.categoryStats ?? []).map((cat) => (
                  <div key={cat.name}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <Text strong>{cat.name}</Text>
                      <Text type="secondary">{cat.formatted}</Text>
                    </div>
                    <Progress percent={Math.round((cat.value / totalCategoryBytes) * 100)} size="small" />
                  </div>
                ))}
              </Space>
            )}
          </Card>
        </Col>
      </Row>

      <Card size="small" title={t('Top slow queries')}>
        <div tabIndex={0} role="region" aria-label={t('Top slow queries')} style={{ overflowX: 'auto' }}>
          <Table<SlowQueryRecord>
            rowKey={getRowKey}
            size="small"
            loading={loading}
            pagination={false}
            scroll={{ x: 'max-content' }}
            dataSource={data?.topSlowQueries ?? []}
            columns={[
              {
                title: t('Data source'),
                dataIndex: 'dataSourceKey',
                key: 'dataSourceKey',
                width: 130,
                render: (val: string, rec) => <Tag color="geekblue">{`${val} (${rec.dialect || 'sql'})`}</Tag>,
              },
              {
                title: t('Duration'),
                dataIndex: 'durationMs',
                key: 'durationMs',
                width: 110,
                render: (ms: number) => <Tag color="volcano">{`${ms} ms`}</Tag>,
              },
              {
                title: t('SQL query'),
                dataIndex: 'sqlText',
                key: 'sqlText',
                ellipsis: true,
                render: (val: string) => <Text code>{formatCellValue(val).slice(0, 140)}</Text>,
              },
              {
                title: t('ReqId'),
                dataIndex: 'reqId',
                key: 'reqId',
                width: 140,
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
                width: 260,
                fixed: 'right',
                render: (_, record) => {
                  const canRunSelect = /^\s*(SELECT|WITH)\b/i.test(record.sqlText);
                  return (
                    <Space size="small" wrap>
                      {canRunSelect ? (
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
                        {t('AI Diagnose')}
                      </Button>
                    </Space>
                  );
                },
              },
            ]}
          />
        </div>
      </Card>

      <Row gutter={[12, 12]}>
        <Col xs={24} md={12}>
          <Card size="small" title={t('Top active users (7 days)')}>
            <Table
              rowKey="username"
              size="small"
              pagination={false}
              dataSource={data?.topUsers ?? []}
              columns={[
                { title: t('User'), dataIndex: 'username', key: 'username' },
                { title: t('Operations'), dataIndex: 'count', key: 'count', width: 110 },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title={t('Top modified collections (7 days)')}>
            <Table
              rowKey={(r) => `${r.dataSourceKey}:${r.collection}`}
              size="small"
              pagination={false}
              dataSource={data?.topCollections ?? []}
              columns={[
                { title: t('Collections'), dataIndex: 'collection', key: 'collection' },
                {
                  title: t('Data source'),
                  dataIndex: 'dataSourceKey',
                  key: 'dataSourceKey',
                  width: 130,
                  render: (v: string) => <Tag>{v}</Tag>,
                },
                { title: t('Operations'), dataIndex: 'count', key: 'count', width: 110 },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
