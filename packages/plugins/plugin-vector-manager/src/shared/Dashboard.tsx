/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Drawer,
  Form,
  Input,
  Popconfirm,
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
import { Api, AuditRow, LogRow, Overview, unwrap, unwrapList } from './types';

interface Filters {
  range?: [Dayjs, Dayjs];
  level?: string;
  service?: string;
  q?: string;
}

export function Dashboard({ api, initialTab = 'logs' }: { api: Api; initialTab?: string }) {
  const { t } = useTranslation('plugin-vector-manager');
  const { message } = App.useApp();
  const [overview, setOverview] = useState<Overview>();
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [filters, setFilters] = useState<Record<string, unknown>>({});
  const [cursor, setCursor] = useState<string>();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<LogRow>();
  const [loading, setLoading] = useState(false);
  const [controlling, setControlling] = useState(false);
  const [error, setError] = useState(false);
  const [refreshSeconds, setRefreshSeconds] = useState(0);
  const requestNumber = useRef(0);

  const reload = useCallback(async () => {
    const number = ++requestNumber.current;
    setLoading(true);
    try {
      const results = await Promise.all([
        api.request({ url: 'vectorManager:overview', method: 'get' }),
        api.request({ url: 'vectorManager:logs', method: 'get', params: { ...filters, cursor, limit: 50 } }),
        api.request({ url: 'vectorManager:audit', method: 'get' }),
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
  }, [api, filters, cursor]);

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

  async function control(operation: string) {
    setControlling(true);
    try {
      const result = unwrap<AuditRow>(
        await api.request({
          url: 'vectorManager:control',
          method: 'post',
          data: { operation, requestId: crypto.randomUUID() },
        }),
      );
      if (result.status === 'succeeded') message.success(t('Operation completed'));
      else message.warning(t('Check status before retrying'));
    } catch {
      message.error(t('Check status before retrying'));
    } finally {
      setControlling(false);
      await reload();
    }
  }

  const date = (value?: string | null) => (value ? new Date(value).toLocaleString() : '—');
  const severity = (value: string) => (
    <Tag color={['error', 'fatal'].includes(value) ? 'red' : value === 'warn' ? 'orange' : 'default'}>{t(value)}</Tag>
  );

  return (
    <Space direction="vertical" size="middle" style={{ padding: 24, width: '100%' }}>
      <Space wrap style={{ justifyContent: 'space-between', width: '100%' }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('Vector Manager')}
        </Typography.Title>
        <Space wrap>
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
          description={t('Check controller configuration and permissions')}
        />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={24} md={6}>
          <Card>
            <Statistic title={t('Vector health')} value={overview?.vectorHealthy ? t('Healthy') : t('Unavailable')} />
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
              title={t('Database size (MiB)')}
              value={overview ? Number(overview.databaseBytes) / 1048576 : '—'}
              precision={1}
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
                  scroll={{ x: 900 }}
                  columns={[
                    { title: t('Time'), dataIndex: 'timestamp', width: 180, render: date },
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
                    { key: 'container', label: t('Container'), children: overview?.container?.name || '—' },
                    { key: 'state', label: t('Status'), children: t(overview?.container?.status || 'unknown') },
                    { key: 'image', label: t('Image'), children: overview?.container?.image || '—' },
                    { key: 'source', label: t('Source project'), children: overview?.sourceProject || '—' },
                    { key: 'started', label: t('Started at'), children: date(overview?.container?.startedAt) },
                    { key: 'latest', label: t('Latest log'), children: date(overview?.summary.latest) },
                    { key: 'retention', label: t('Retention (days)'), children: overview?.retentionDays || '—' },
                    {
                      key: 'metrics',
                      label: t('Metrics'),
                      children: overview?.metricsAvailable ? t('Available') : t('Unavailable'),
                    },
                  ]}
                />
                <Alert type="info" showIcon message={t('Control scope')} description={t('Stopping may lose logs')} />
                <Space>
                  {['start', 'stop', 'restart'].map((operation) => (
                    <Popconfirm
                      key={operation}
                      title={t('Confirm operation')}
                      description={t('Confirm {{operation}} Vector?', { operation: t(operation) })}
                      onConfirm={() => control(operation)}
                      okText={t('Confirm')}
                      cancelText={t('Cancel')}
                    >
                      <Button danger={operation === 'stop'} disabled={!overview?.canControl || error || controlling}>
                        {t(operation)}
                      </Button>
                    </Popconfirm>
                  ))}
                </Space>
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
            label: t('Control audit'),
            children: (
              <Table<AuditRow>
                rowKey="request_id"
                dataSource={audit}
                pagination={{ pageSize: 20 }}
                scroll={{ x: 700 }}
                columns={[
                  { title: t('Time'), dataIndex: 'created_at', render: date },
                  { title: t('User ID'), dataIndex: 'actor' },
                  { title: t('Operation'), dataIndex: 'operation', render: (value: string) => t(value) },
                  { title: t('Status'), dataIndex: 'status', render: (value: string) => t(value) },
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
