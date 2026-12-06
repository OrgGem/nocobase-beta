/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  BarChartOutlined,
  BugOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  ReloadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useState } from 'react';
import { TEST_MANAGER_RESOURCE } from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type { ReportOverviewPayload, TestBlockCommonProps, TestTenantRecord } from '../types';
import { renderVerdictTag } from './TestPipelineMonitorView';

function unwrapBody<T>(resp: { data: { data?: T } | T }): T {
  const outer = resp.data;
  if (outer && typeof outer === 'object' && 'data' in outer && outer.data !== undefined) {
    return outer.data as T;
  }
  return outer as T;
}

export const TestReportOverviewView: React.FC<TestBlockCommonProps> = ({
  tenantKey: lockedTenantKey,
  branchFilter,
  autoRefreshSec = 30,
}) => {
  const { api, t } = useTestManagerRuntime();
  const [tenants, setTenants] = useState<TestTenantRecord[]>([]);
  const [selectedTenantKey, setSelectedTenantKey] = useState<string>(lockedTenantKey || '');
  const [overview, setOverview] = useState<ReportOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);

  const effectiveTenantKey = lockedTenantKey || selectedTenantKey;

  const loadTenants = useCallback(async () => {
    try {
      const resp = await api.request<{ data?: TestTenantRecord[] }>({
        url: `${TEST_MANAGER_RESOURCE}:listAccessibleTenants`,
        method: 'get',
      });
      const list = unwrapBody<TestTenantRecord[]>(resp) || [];
      setTenants(list);
      if (!lockedTenantKey && !selectedTenantKey && list.length > 0) {
        setSelectedTenantKey(list[0].key);
      }
    } catch {
      // Ignore initial tenant load failure
    }
  }, [api, lockedTenantKey, selectedTenantKey]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await api.request<{ data?: ReportOverviewPayload }>({
        url: `${TEST_MANAGER_RESOURCE}:getReportOverview`,
        method: 'get',
        params: {
          ...(effectiveTenantKey ? { tenantKey: effectiveTenantKey } : {}),
          ...(branchFilter ? { branchFilter } : {}),
        },
      });
      setOverview(unwrapBody<ReportOverviewPayload>(resp));
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [api, branchFilter, effectiveTenantKey]);

  useEffect(() => {
    loadTenants().catch(() => undefined);
  }, [loadTenants]);

  useEffect(() => {
    loadOverview().catch(() => undefined);
  }, [loadOverview]);

  useEffect(() => {
    if (!autoRefreshSec || autoRefreshSec < 5) return undefined;
    const timer = setInterval(() => {
      loadOverview().catch(() => undefined);
    }, autoRefreshSec * 1_000);
    return () => clearInterval(timer);
  }, [autoRefreshSec, loadOverview]);

  const suiteColumns: ColumnsType<ReportOverviewPayload['suiteBreakdown'][number]> = [
    {
      title: t('Test Suites'),
      dataIndex: 'suiteName',
      render: (name: string, row) => (
        <Space size={6}>
          <Typography.Text strong>{name}</Typography.Text>
          <Typography.Text type="secondary">({row.suiteKey})</Typography.Text>
        </Space>
      ),
    },
    {
      title: 'Kind / Runner',
      key: 'kind',
      width: 220,
      render: (_, row) => (
        <Space size={4}>
          <Tag color="blue">{row.kind}</Tag>
          <Tag>{row.runnerMode}</Tag>
        </Space>
      ),
    },
    {
      title: t('Verdict'),
      dataIndex: 'lastStatus',
      width: 150,
      render: (status: string) => (status === 'never' ? <Tag>NOT RUN</Tag> : renderVerdictTag(status)),
    },
    {
      title: 'Breakdown',
      key: 'counts',
      width: 240,
      render: (_, row) => (
        <Space size={6}>
          <Tag color="green">{row.passedCases} pass</Tag>
          <Tag color="gold">{row.diffMismatchCases} diff</Tag>
          <Tag color="red">{row.failedCases} fail</Tag>
        </Space>
      ),
    },
  ];

  const kpis = overview?.kpis;

  return (
    <Card
      aria-label={t('Test Report Overview')}
      title={
        <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
          <Space>
            <BarChartOutlined />
            <span>{t('Test Report Overview')}</span>
            {overview?.tenant ? <Tag color="geekblue">{overview.tenant.postgresSchema}</Tag> : null}
          </Space>
          <Space>
            {!lockedTenantKey && tenants.length > 0 ? (
              <Select
                aria-label={t('Select Tenant')}
                style={{ minWidth: 180 }}
                value={effectiveTenantKey || undefined}
                options={tenants.map((item) => ({ label: item.name, value: item.key }))}
                onChange={(val) => setSelectedTenantKey(val)}
              />
            ) : null}
            <Button
              aria-label={t('Refresh')}
              icon={<ReloadOutlined spin={loading} />}
              onClick={() => {
                loadOverview().catch(() => undefined);
              }}
            />
          </Space>
        </Flex>
      }
    >
      {!overview?.tenant ? (
        <Empty description={t('Select or configure a Test Tenant to display live pipeline telemetry.')} />
      ) : (
        <Space direction="vertical" size="large" style={{ width: '100%' }}>
          <Row gutter={[16, 16]}>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic
                  title={t('Pass Rate')}
                  value={kpis?.latestPassRate != null ? kpis.latestPassRate : '—'}
                  precision={kpis?.latestPassRate != null ? 1 : undefined}
                  suffix={kpis?.latestPassRate != null ? '%' : undefined}
                  prefix={<CheckCircleOutlined style={{ color: '#52c41a' }} />}
                />
                <Typography.Text type={(kpis?.passRateDelta ?? 0) >= 0 ? 'success' : 'danger'}>
                  {(kpis?.passRateDelta ?? 0) >= 0 ? '+' : ''}
                  {kpis?.passRateDelta ?? 0}% vs prev
                </Typography.Text>
              </Card>
            </Col>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic
                  title={t('Diff Mismatches')}
                  value={kpis?.diffMismatchCount ?? 0}
                  prefix={<WarningOutlined style={{ color: '#faad14' }} />}
                />
                <Typography.Text type="secondary">Total cases: {kpis?.totalCasesExecuted ?? 0}</Typography.Text>
              </Card>
            </Col>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic
                  title={t('Flaky Cases')}
                  value={kpis?.flakyCount ?? 0}
                  prefix={<BugOutlined style={{ color: '#722ed1' }} />}
                />
                <Typography.Text type="secondary">Quarantine watch</Typography.Text>
              </Card>
            </Col>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic
                  title={t('P95 Duration')}
                  value={Math.round(((kpis?.p95DurationMs ?? 0) / 1000) * 10) / 10}
                  suffix="s"
                  prefix={<ClockCircleOutlined />}
                />
                <Typography.Text type="secondary">
                  {kpis?.lastRunAt ? new Date(kpis.lastRunAt).toLocaleString() : '-'}
                </Typography.Text>
              </Card>
            </Col>
          </Row>

          <Card size="small" title={t('Commit Build Quality Trend')}>
            {overview.commitTrend.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('No test runs recorded for this tenant yet.')}
              />
            ) : (
              <Flex align="flex-end" gap={10} style={{ minHeight: 120, overflowX: 'auto', paddingBottom: 4 }}>
                {overview.commitTrend.map((point) => {
                  const total = Math.max(1, point.passed + point.diffMismatch + point.failed + point.skipped);
                  const passPct = Math.round((point.passed / total) * 100);
                  const diffPct = Math.round((point.diffMismatch / total) * 100);
                  const failPct = Math.max(0, 100 - passPct - diffPct);
                  return (
                    <Tooltip
                      key={point.runId}
                      title={`Run #${point.runId} (${point.shortSha} @ ${point.branch}) — Pass: ${point.passed}, Diff: ${point.diffMismatch}, Fail: ${point.failed}`}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          minWidth: 48,
                        }}
                      >
                        <div
                          aria-label={`Build ${point.shortSha}`}
                          style={{
                            width: 26,
                            height: 84,
                            borderRadius: 4,
                            overflow: 'hidden',
                            display: 'flex',
                            flexDirection: 'column-reverse',
                            background: '#f0f0f0',
                            border: '1px solid #d9d9d9',
                          }}
                        >
                          {passPct > 0 ? <div style={{ height: `${passPct}%`, background: '#52c41a' }} /> : null}
                          {diffPct > 0 ? <div style={{ height: `${diffPct}%`, background: '#faad14' }} /> : null}
                          {failPct > 0 ? <div style={{ height: `${failPct}%`, background: '#ff4d4f' }} /> : null}
                        </div>
                        <Typography.Text code style={{ fontSize: 11, marginTop: 4 }}>
                          {point.shortSha}
                        </Typography.Text>
                      </div>
                    </Tooltip>
                  );
                })}
              </Flex>
            )}
          </Card>

          <Card size="small" title={t('Suite Health Matrix')}>
            <Table
              rowKey="suiteId"
              size="small"
              pagination={false}
              loading={loading}
              columns={suiteColumns}
              dataSource={overview.suiteBreakdown}
            />
          </Card>
        </Space>
      )}
    </Card>
  );
};
