/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Drawer,
  Form,
  Input,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';
import type { Dayjs } from 'dayjs';
import { Api, AuditRow, ConnectionSummary, LogRow, Overview, unwrap, unwrapList } from './types';

interface Filters {
  range?: [Dayjs, Dayjs];
  level?: string;
  service?: string;
  q?: string;
}

export function Dashboard({ api, initialTab = 'logs' }: { api: Api; initialTab?: string }) {
  const { t } = useTranslation('plugin-vector-manager');
  const [overview, setOverview] = useState<Overview>();
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [selectedEnvironment, setSelectedEnvironment] = useState<string>();
  const [selectedConnectionId, setSelectedConnectionId] = useState<string>();
  const [filters, setFilters] = useState<Record<string, unknown>>({});
  const [cursor, setCursor] = useState<string>();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<LogRow>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [refreshSeconds, setRefreshSeconds] = useState(0);
  const requestNumber = useRef(0);

  const scopeParams = useMemo(() => {
    const next: Record<string, unknown> = {};
    if (selectedEnvironment) next.environment = selectedEnvironment;
    if (selectedConnectionId) next.connectionId = selectedConnectionId;
    return next;
  }, [selectedEnvironment, selectedConnectionId]);

  const reload = useCallback(async () => {
    const number = ++requestNumber.current;
    setLoading(true);
    try {
      const hasScope = Object.keys(scopeParams).length > 0;
      const results = await Promise.all([
        api.request(
          hasScope
            ? { url: 'vectorManager:overview', method: 'get', params: scopeParams }
            : { url: 'vectorManager:overview', method: 'get' },
        ),
        api.request({
          url: 'vectorManager:logs',
          method: 'get',
          params: { ...scopeParams, ...filters, cursor, limit: 50 },
        }),
        api.request(
          selectedConnectionId
            ? { url: 'vectorManager:audit', method: 'get', params: { connectionId: selectedConnectionId } }
            : { url: 'vectorManager:audit', method: 'get' },
        ),
      ]);
      if (number !== requestNumber.current) return;
      const list = unwrapList<LogRow>(results[1]);
      setOverview(unwrap<Overview>(results[0]));
      setLogs(list.rows);
      setNextCursor(list.nextCursor);
      setAudit(unwrapList<AuditRow>(results[2]).rows);
      setError(false);
    } catch {
      if (number === requestNumber.current) setError(true);
    } finally {
      if (number === requestNumber.current) setLoading(false);
    }
  }, [api, scopeParams, filters, cursor, selectedConnectionId]);

  useEffect(() => {
    reload();
    return () => {
      requestNumber.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    if (!refreshSeconds || cursor) return;
    const timer = setInterval(reload, refreshSeconds * 1000);
    return () => clearInterval(timer);
  }, [reload, refreshSeconds, cursor]);

  function applyFilters(values: Filters) {
    setCursor(undefined);
    setFilters({
      q: values.q?.trim(),
      service: values.service?.trim(),
      level: values.level,
      from: values.range?.[0]?.toISOString(),
      to: values.range?.[1]?.toISOString(),
    });
  }

  const date = (value?: string | null) => (value ? new Date(value).toLocaleString() : '—');
  const severity = (value: string) => (
    <Tag color={['error', 'fatal'].includes(value) ? 'red' : value === 'warn' ? 'orange' : 'default'}>{t(value)}</Tag>
  );
  const syncBadge = (status?: string) => {
    const color =
      status === 'synced' ? 'green' : status === 'pending' ? 'gold' : status === 'failed' ? 'red' : 'default';
    return <Tag color={color}>{t(`sync.${status || 'never'}`)}</Tag>;
  };

  const availableEnvironments = overview?.environments || [];
  const filteredConnections = (overview?.connections || []).filter(
    (item) => !selectedEnvironment || item.environment === selectedEnvironment,
  );
  const showAgentColumns =
    (overview?.connections?.length || 0) > 1 || Boolean(selectedEnvironment || selectedConnectionId);

  const healthLabel = !overview
    ? '—'
    : !overview.configured
      ? t('Not configured')
      : overview.vectorHealthy
        ? t('Healthy')
        : overview.reachable
          ? t('Unhealthy')
          : t('Unreachable');

  return (
    <Space direction="vertical" size="middle" style={{ padding: 24, width: '100%' }}>
      <Space wrap style={{ justifyContent: 'space-between', width: '100%' }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('Vector Manager')}
        </Typography.Title>
        <Space wrap>
          {availableEnvironments.length > 0 && (
            <Select
              allowClear
              aria-label={t('Environment')}
              placeholder={t('All environments')}
              style={{ minWidth: 160 }}
              value={selectedEnvironment}
              onChange={(val) => {
                setSelectedEnvironment(val);
                setSelectedConnectionId(undefined);
                setCursor(undefined);
              }}
              options={availableEnvironments.map((env) => ({ value: env, label: env }))}
            />
          )}
          {filteredConnections.length > 0 && (
            <Select
              allowClear
              aria-label={t('Vector agent')}
              placeholder={t('All agents')}
              style={{ minWidth: 210 }}
              value={selectedConnectionId}
              onChange={(val) => {
                setSelectedConnectionId(val);
                setCursor(undefined);
              }}
              options={filteredConnections.map((conn) => ({
                value: conn.id,
                label: `[${conn.environment}] ${conn.name}`,
              }))}
            />
          )}
          <Select
            aria-label={t('Auto refresh')}
            value={refreshSeconds}
            onChange={setRefreshSeconds}
            options={[
              { value: 0, label: t('Manual refresh') },
              { value: 15, label: t('Every 15 seconds') },
            ]}
          />
          <Button onClick={reload} loading={loading}>
            {t('Refresh')}
          </Button>
        </Space>
      </Space>

      {error && (
        <Alert
          type="error"
          showIcon
          message={t('Unable to load Vector data')}
          description={t('Check Vector connection and permissions')}
        />
      )}

      {!error && overview && !overview.configured && (
        <Alert
          type="warning"
          showIcon
          message={t('Vector connection is not configured')}
          description={t('Configure Vector API URL and Metrics URL to monitor live status')}
        />
      )}

      {!error && overview && overview.configured && !overview.reachable && (
        <Alert
          type="warning"
          showIcon
          message={t('Vector is unreachable')}
          description={t('Cannot contact Vector directly; stored logs remain searchable')}
        />
      )}

      {!error &&
        overview &&
        overview.configured &&
        overview.reachable &&
        overview.mode !== 'outbound' &&
        !overview.metricsAvailable && (
          <Alert
            type="info"
            showIcon
            message={t('Metrics endpoint unavailable')}
            description={t('Vector health responded, but Prometheus metrics could not be read')}
          />
        )}

      <Row gutter={[16, 16]}>
        <Col xs={24} md={6}>
          <Card>
            <Statistic title={t('Vector health')} value={healthLabel} />
          </Card>
        </Col>
        <Col xs={24} md={6}>
          <Card>
            <Statistic title={t('Logs in 24 hours')} value={overview?.summary.total ?? '—'} />
          </Card>
        </Col>
        <Col xs={24} md={6}>
          <Card>
            <Statistic title={t('Errors in 24 hours')} value={overview?.summary.errors ?? '—'} />
          </Card>
        </Col>
        <Col xs={24} md={6}>
          <Card>
            <Statistic
              title={t('Log storage (MiB)')}
              value={overview ? Number(overview.logBytes) / 1048576 : '—'}
              precision={2}
            />
          </Card>
        </Col>
      </Row>

      <Tabs
        defaultActiveKey={initialTab}
        items={[
          {
            key: 'logs',
            label: t('Logs'),
            children: (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Typography.Paragraph type="secondary">{t('Default range and pagination')}</Typography.Paragraph>
                <Form<Filters> layout="inline" onFinish={applyFilters} style={{ gap: 8 }}>
                  <Form.Item name="range" label={t('Time range')}>
                    <DatePicker.RangePicker showTime />
                  </Form.Item>
                  <Form.Item name="level" label={t('Level')}>
                    <Select
                      allowClear
                      style={{ width: 120 }}
                      options={['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'unknown'].map((value) => ({
                        value,
                        label: t(value),
                      }))}
                    />
                  </Form.Item>
                  <Form.Item name="service" label={t('Service')}>
                    <Input maxLength={256} />
                  </Form.Item>
                  <Form.Item name="q" label={t('Message')}>
                    <Input maxLength={256} />
                  </Form.Item>
                  <Button type="primary" htmlType="submit">
                    {t('Search')}
                  </Button>
                </Form>
                <Table<LogRow>
                  rowKey="id"
                  dataSource={logs}
                  loading={loading}
                  pagination={false}
                  scroll={{ x: 960 }}
                  columns={[
                    { title: t('Time'), dataIndex: 'timestamp', width: 180, render: date },
                    ...(showAgentColumns
                      ? [
                          {
                            title: t('Agent / Env'),
                            width: 170,
                            render: (_: unknown, row: LogRow) => (
                              <Space size={4}>
                                <Tag color="geekblue">{row.environment || 'production'}</Tag>
                                <Typography.Text code>{row.connection_id || 'default'}</Typography.Text>
                              </Space>
                            ),
                          },
                        ]
                      : []),
                    { title: t('Service'), dataIndex: 'service', width: 140 },
                    { title: t('Level'), dataIndex: 'level', width: 100, render: severity },
                    { title: t('Message'), dataIndex: 'message', ellipsis: true },
                    {
                      title: t('Details'),
                      width: 100,
                      render: (_, row) => <Button onClick={() => setSelected(row)}>{t('View')}</Button>,
                    },
                  ]}
                />
                <Space>
                  <Button disabled={!cursor || loading} onClick={() => setCursor(undefined)}>
                    {t('Newest')}
                  </Button>
                  <Button disabled={!nextCursor || loading} onClick={() => setCursor(nextCursor || undefined)}>
                    {t('Older')}
                  </Button>
                </Space>
              </Space>
            ),
          },
          {
            key: 'runtime',
            label: t('Runtime'),
            children: (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Descriptions
                  bordered
                  column={2}
                  items={[
                    {
                      key: 'connection',
                      label: t('Connection status'),
                      children: !overview
                        ? '—'
                        : !overview.configured
                          ? t('Not configured')
                          : overview.reachable
                            ? t('Reachable')
                            : t('Unreachable'),
                    },
                    {
                      key: 'health',
                      label: t('Vector health'),
                      children: healthLabel,
                    },
                    {
                      key: 'metrics',
                      label: t('Metrics'),
                      children: overview?.metricsAvailable ? t('Available') : t('Unavailable'),
                    },
                    { key: 'latest', label: t('Latest log'), children: date(overview?.summary.latest) },
                    { key: 'retention', label: t('Retention (days)'), children: overview?.retentionDays || '—' },
                  ]}
                />
                {(overview?.connections?.length || 0) > 0 && (
                  <Table<ConnectionSummary>
                    rowKey="id"
                    size="small"
                    dataSource={overview?.connections || []}
                    pagination={{ pageSize: 10 }}
                    columns={[
                      { title: t('Vector agent'), dataIndex: 'name', render: (v, r) => `${v} (${r.id})` },
                      {
                        title: t('Environment'),
                        dataIndex: 'environment',
                        render: (v: string) => <Tag color="geekblue">{v}</Tag>,
                      },
                      { title: t('Connection mode'), dataIndex: 'mode', render: (v: string) => t(`mode.${v}`) },
                      {
                        title: t('Config sync'),
                        dataIndex: 'syncStatus',
                        render: (v: string, r) => (
                          <Space size={4}>
                            {syncBadge(v)}
                            {r.publishedRevision ? (
                              <Typography.Text type="secondary">{`r${r.publishedRevision}`}</Typography.Text>
                            ) : null}
                          </Space>
                        ),
                      },
                      { title: t('Last heartbeat'), dataIndex: 'lastHeartbeatAt', render: date },
                      { title: t('Last ingest'), dataIndex: 'lastIngestAt', render: date },
                    ]}
                  />
                )}
                <Table<Overview['metrics'][number]>
                  rowKey={(row) => `${row.name}:${row.component}`}
                  dataSource={overview?.metrics || []}
                  pagination={{ pageSize: 10 }}
                  columns={[
                    { title: t('Metric'), dataIndex: 'name' },
                    { title: t('Component'), dataIndex: 'component' },
                    { title: t('Value'), dataIndex: 'value' },
                  ]}
                />
              </Space>
            ),
          },
          {
            key: 'audit',
            label: t('Audit history'),
            children: (
              <Table<AuditRow>
                rowKey="request_id"
                dataSource={audit}
                pagination={{ pageSize: 20 }}
                scroll={{ x: 820 }}
                columns={[
                  { title: t('Time'), dataIndex: 'created_at', render: date },
                  {
                    title: t('Vector agent'),
                    dataIndex: 'connection_id',
                    render: (val?: string) => <Typography.Text code>{val || 'default'}</Typography.Text>,
                  },
                  { title: t('User ID'), dataIndex: 'actor' },
                  { title: t('Operation'), dataIndex: 'operation', render: (value: string) => t(value) },
                  { title: t('Status'), dataIndex: 'status', render: (value: string) => t(value) },
                  { title: t('Details'), dataIndex: 'detail', render: (value?: string) => value || '—' },
                  { title: t('Request ID'), dataIndex: 'request_id' },
                ]}
              />
            ),
          },
        ]}
      />
      <Drawer title={t('Log details')} open={Boolean(selected)} onClose={() => setSelected(undefined)} width={720}>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {selected ? JSON.stringify(selected, null, 2) : ''}
        </pre>
      </Drawer>
    </Space>
  );
}
