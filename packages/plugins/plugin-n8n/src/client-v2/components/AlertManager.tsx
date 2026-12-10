// SPDX-License-Identifier: Apache-2.0

import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Table,
  Tag,
  Typography,
  Button,
  Space,
  Modal,
  Form,
  Input,
  Select,
  InputNumber,
  Switch,
  Popconfirm,
  Alert,
  Badge,
  Segmented,
  Tooltip,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ReloadOutlined,
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  BellOutlined,
  SendOutlined,
  HistoryOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { isAbortError, runN8nSequentialRequest } from '../hooks/useN8nRequest';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { getApiErrorMessage, unwrapListPayload } from './utils';

interface AlertRule {
  id: number;
  name: string;
  instanceId: number;
  metric: string;
  operator: string;
  threshold: number;
  windowMinutes: number;
  enabled: boolean;
  severity?: 'critical' | 'warning' | 'info';
  status?: 'ok' | 'firing' | 'unknown';
  lastValue?: number | null;
  notifyChannel: string;
  webhookUrl?: string;
  lastTriggeredAt?: string;
  lastResolvedAt?: string;
}

interface AlertEvent {
  id: number;
  ruleId: number;
  instanceId: number;
  ruleName: string;
  severity: string;
  eventType: 'firing' | 'resolved' | 'test';
  metric: string;
  operator: string;
  threshold: number;
  measuredValue: number;
  notifyChannel: string;
  deliveryStatus: string;
  message: string;
  triggeredAt: string;
}

const SEVERITY_COLORS: Record<string, string> = {
  critical: 'red',
  warning: 'orange',
  info: 'blue',
};

const EVENT_COLORS: Record<string, string> = {
  firing: 'error',
  resolved: 'success',
  test: 'processing',
};

export const AlertManager: React.FC<{ active?: boolean }> = ({ active = true }) => {
  const api = useApp().apiClient;
  const { instanceId, refreshOverview } = useCurrentInstance();
  const t = useT();

  const [view, setView] = useState<'rules' | 'history'>('rules');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AlertRule | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingRuleId, setTestingRuleId] = useState<number | null>(null);
  const [form] = Form.useForm();
  const notifyChannel = Form.useWatch('notifyChannel', form);

  const metricOptions = useMemo(
    () => [
      { label: t('Execution Error Rate (%)'), value: 'errorRatePct' },
      { label: t('Failed Executions in Window'), value: 'recentErrorCount' },
      { label: t('API Health Unhealthy (1=Down)'), value: 'healthUnhealthy' },
      { label: t('API Health Latency (ms)'), value: 'healthLatency' },
      { label: t('Preview Server Unhealthy (1=Down)'), value: 'previewUnhealthy' },
      { label: t('Workflow Executions (/s)'), value: 'workflowExecRate' },
      { label: t('Workflow Failures (/s)'), value: 'workflowFailRate' },
      { label: t('HTTP Errors (/s)'), value: 'httpErrorRate' },
      { label: t('CPU Rate (cores/s)'), value: 'cpuRate' },
      { label: t('Event Loop Lag (s)'), value: 'eventLoopLag' },
      { label: t('Heap Used (MB)'), value: 'heapUsed' },
      { label: t('Queue Waiting Jobs'), value: 'queueWaiting' },
      { label: t('Queue Fail Rate (/s)'), value: 'queueFailRate' },
    ],
    [t],
  );

  const metricLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const opt of metricOptions) {
      map[opt.value] = opt.label;
    }
    return map;
  }, [metricOptions]);

  const [rules, setRules] = useState<AlertRule[]>([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const loadCtrlRef = useRef<AbortController>();

  const loadRules = useCallback(
    async (options: { isReload?: boolean; force?: boolean; resetErrorBudget?: boolean; signal?: AbortSignal } = {}) => {
      if (!instanceId) {
        setRules([]);
        return;
      }
      setRulesLoading(true);
      try {
        const res = await runN8nSequentialRequest(
          api,
          JSON.stringify([instanceId, 'n8nAlertRules', 'list']),
          () =>
            api.resource('n8nAlertRules').list({
              filter: { instanceId },
              pageSize: 100,
              sort: ['-id'],
            }),
          {
            signal: options.signal,
            isReload: options.isReload,
            force: options.force,
            resetErrorBudget: options.resetErrorBudget,
            onAttemptStart: () => {
              if (!options.signal?.aborted) setRulesLoading(true);
            },
            onAttemptError: () => {
              if (!options.signal?.aborted) setRulesLoading(false);
            },
          },
        );
        if (!options.signal?.aborted) {
          setRules(unwrapListPayload<AlertRule>(res?.data));
        }
      } catch (err: unknown) {
        if (!options.signal?.aborted && !isAbortError(err)) {
          // Preserve existing rules on transient error
        }
      } finally {
        if (!options.signal?.aborted) {
          setRulesLoading(false);
        }
      }
    },
    [api, instanceId],
  );

  const loadEvents = useCallback(
    async (options: { isReload?: boolean; force?: boolean; resetErrorBudget?: boolean; signal?: AbortSignal } = {}) => {
      if (!instanceId) {
        setEvents([]);
        return;
      }
      setEventsLoading(true);
      try {
        const res = await runN8nSequentialRequest(
          api,
          JSON.stringify([instanceId, 'n8nAlertEvents', 'list']),
          () =>
            api.resource('n8nAlertEvents').list({
              filter: { instanceId },
              pageSize: 100,
              sort: ['-triggeredAt', '-id'],
            }),
          {
            signal: options.signal,
            isReload: options.isReload,
            force: options.force,
            resetErrorBudget: options.resetErrorBudget,
            onAttemptStart: () => {
              if (!options.signal?.aborted) setEventsLoading(true);
            },
            onAttemptError: () => {
              if (!options.signal?.aborted) setEventsLoading(false);
            },
          },
        );
        if (!options.signal?.aborted) {
          setEvents(unwrapListPayload<AlertEvent>(res?.data));
        }
      } catch (err: unknown) {
        if (!options.signal?.aborted && !isAbortError(err)) {
          // Preserve existing events on transient error
        }
      } finally {
        if (!options.signal?.aborted) {
          setEventsLoading(false);
        }
      }
    },
    [api, instanceId],
  );

  useEffect(() => {
    if (!active) {
      loadCtrlRef.current?.abort();
      return undefined;
    }
    loadCtrlRef.current?.abort();
    const ctrl = new AbortController();
    loadCtrlRef.current = ctrl;
    const runInitial = async () => {
      await loadRules({ signal: ctrl.signal });
      if (!ctrl.signal.aborted) {
        await loadEvents({ signal: ctrl.signal });
      }
    };
    runInitial();
    return () => {
      ctrl.abort();
    };
  }, [active, loadEvents, loadRules]);

  const firingCount = rules.filter((r) => r.enabled && r.status === 'firing').length;

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      metric: 'errorRatePct',
      operator: '>',
      threshold: 10,
      windowMinutes: 60,
      severity: 'warning',
      notifyChannel: 'log',
      enabled: true,
    });
    setModalOpen(true);
  };

  const openEdit = (record: AlertRule) => {
    setEditing(record);
    form.setFieldsValue({
      ...record,
      severity: record.severity || 'warning',
    });
    setModalOpen(true);
  };

  const handleSave = useCallback(async () => {
    if (!instanceId) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      if (editing) {
        await api.resource('n8nAlertRules').update({
          filterByTk: editing.id,
          values: { ...values, instanceId },
        });
        message.success(t('Alert rule updated'));
      } else {
        await api.resource('n8nAlertRules').create({
          values: { ...values, instanceId, status: 'ok' },
        });
        message.success(t('Alert rule created'));
      }
      setModalOpen(false);
      await loadRules({ isReload: true, force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'errorFields' in err) return;
      message.error(getApiErrorMessage(err, t('Failed to save alert rule')));
    } finally {
      setSaving(false);
    }
  }, [api, instanceId, form, editing, loadRules, refreshOverview, t]);

  const handleDelete = useCallback(
    async (id: number) => {
      try {
        await api.resource('n8nAlertRules').destroy({ filterByTk: id });
        message.success(t('Alert rule deleted'));
        await loadRules({ isReload: true, force: true, resetErrorBudget: true });
        await refreshOverview({ force: true, resetErrorBudget: true });
      } catch (err: unknown) {
        message.error(getApiErrorMessage(err, t('Failed to delete alert rule')));
      }
    },
    [api, loadRules, refreshOverview, t],
  );

  const handleToggle = useCallback(
    async (record: AlertRule, enabled: boolean) => {
      try {
        await api.resource('n8nAlertRules').update({
          filterByTk: record.id,
          values: { enabled },
        });
        await loadRules({ isReload: true, force: true, resetErrorBudget: true });
        await refreshOverview({ force: true, resetErrorBudget: true });
      } catch (err: unknown) {
        message.error(getApiErrorMessage(err, t('Failed to update rule')));
      }
    },
    [api, loadRules, refreshOverview, t],
  );

  const handleTestAlert = useCallback(
    async (record: AlertRule) => {
      setTestingRuleId(record.id);
      try {
        const res = await api.request({
          url: 'n8nMonitoring:testAlert',
          method: 'post',
          params: { instanceId, ruleId: record.id },
        });
        const payload = (res?.data?.data ?? res?.data) as { deliveryStatus?: string } | undefined;
        message.success(`${t('Test alert sent')}: ${payload?.deliveryStatus || 'logged'}`);
        await loadEvents({ isReload: true, force: true, resetErrorBudget: true });
      } catch (err: unknown) {
        message.error(getApiErrorMessage(err, t('Failed to send test alert')));
      } finally {
        setTestingRuleId(null);
      }
    },
    [api, instanceId, loadEvents, t],
  );

  if (!instanceId) {
    return (
      <Alert
        type="info"
        showIcon
        message={t('No n8n instance selected')}
        description={t('Please configure an n8n instance in the Instances tab.')}
      />
    );
  }

  const ruleColumns: ColumnsType<AlertRule> = [
    {
      title: t('Rule Name'),
      dataIndex: 'name',
      key: 'name',
      render: (text: string) => (
        <Space>
          <BellOutlined />
          <Typography.Text strong>{text}</Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Severity'),
      dataIndex: 'severity',
      key: 'severity',
      width: 100,
      render: (sev?: string) => <Tag color={SEVERITY_COLORS[sev || 'warning'] || 'default'}>{t(sev || 'warning')}</Tag>,
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (status: string | undefined, r: AlertRule) => {
        if (!r.enabled) return <Badge status="default" text={t('Paused')} />;
        if (status === 'firing') return <Badge status="processing" color="red" text={t('Firing')} />;
        return <Badge status="success" text={t('OK')} />;
      },
    },
    {
      title: t('Condition'),
      key: 'condition',
      render: (_: unknown, r: AlertRule) => (
        <Space size={4} wrap>
          <Tag color="blue">{metricLabels[r.metric] || r.metric}</Tag>
          <Typography.Text code>
            {r.operator} {r.threshold}
          </Typography.Text>
          {r.lastValue !== null && r.lastValue !== undefined && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              ({t('Last')}: {Number(r.lastValue).toFixed(2)})
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: t('Channel'),
      dataIndex: 'notifyChannel',
      key: 'notifyChannel',
      width: 110,
      render: (ch: string) => <Tag color={ch === 'webhook' ? 'purple' : 'default'}>{ch}</Tag>,
    },
    {
      title: t('Enabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: 85,
      render: (val: boolean, r: AlertRule) => (
        <Switch size="small" checked={val} onChange={(c) => handleToggle(r, c)} />
      ),
    },
    {
      title: t('Last Triggered'),
      dataIndex: 'lastTriggeredAt',
      key: 'lastTriggeredAt',
      width: 170,
      render: (d: string) => (d ? new Date(d).toLocaleString() : t('Never')),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 150,
      render: (_: unknown, r: AlertRule) => (
        <Space size={4}>
          <Tooltip title={t('Test Alert')}>
            <Button
              size="small"
              icon={<SendOutlined />}
              loading={testingRuleId === r.id}
              onClick={() => handleTestAlert(r)}
            />
          </Tooltip>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(r)} />
          <Popconfirm title={t('Delete this alert rule?')} onConfirm={() => handleDelete(r.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const eventColumns: ColumnsType<AlertEvent> = [
    {
      title: t('Time'),
      dataIndex: 'triggeredAt',
      key: 'triggeredAt',
      width: 170,
      render: (d: string) => (d ? new Date(d).toLocaleString() : '-'),
    },
    {
      title: t('Event'),
      dataIndex: 'eventType',
      key: 'eventType',
      width: 100,
      render: (ev: string) => <Tag color={EVENT_COLORS[ev] || 'default'}>{ev}</Tag>,
    },
    {
      title: t('Severity'),
      dataIndex: 'severity',
      key: 'severity',
      width: 95,
      render: (sev: string) => <Tag color={SEVERITY_COLORS[sev] || 'default'}>{sev}</Tag>,
    },
    {
      title: t('Rule'),
      dataIndex: 'ruleName',
      key: 'ruleName',
      render: (name: string) => <Typography.Text strong>{name}</Typography.Text>,
    },
    {
      title: t('Measured'),
      key: 'measured',
      width: 180,
      render: (_: unknown, e: AlertEvent) => (
        <Typography.Text code>
          {Number(e.measuredValue ?? 0).toFixed(2)} ({e.operator} {e.threshold})
        </Typography.Text>
      ),
    },
    {
      title: t('Delivery'),
      dataIndex: 'deliveryStatus',
      key: 'deliveryStatus',
      width: 110,
      render: (status: string) => (
        <Tag color={status === 'failed' ? 'error' : status === 'delivered' ? 'success' : 'default'}>{status}</Tag>
      ),
    },
    {
      title: t('Message'),
      dataIndex: 'message',
      key: 'message',
      ellipsis: true,
    },
  ];

  return (
    <div>
      {firingCount > 0 && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={`${firingCount} ${t('alert rule(s) currently firing on this instance')}`}
        />
      )}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 16,
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <Space wrap size={12}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('Monitoring Alerts')} ({rules.length})
          </Typography.Title>
          <Segmented
            size="small"
            value={view}
            onChange={(v) => setView(v as 'rules' | 'history')}
            options={[
              {
                label: (
                  <Space size={4}>
                    <BellOutlined />
                    <span>
                      {t('Alert Rules')} ({rules.length})
                    </span>
                  </Space>
                ),
                value: 'rules',
              },
              {
                label: (
                  <Space size={4}>
                    <HistoryOutlined />
                    <span>
                      {t('Incident History')} ({events.length})
                    </span>
                  </Space>
                ),
                value: 'history',
              },
            ]}
          />
        </Space>
        <Space>
          {view === 'rules' && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              {t('Create Alert Rule')}
            </Button>
          )}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={async () => {
              await loadRules({ isReload: true, resetErrorBudget: true });
              await loadEvents({ isReload: true, resetErrorBudget: true });
              await refreshOverview({ resetErrorBudget: true });
            }}
            loading={rulesLoading || eventsLoading}
          >
            {t('Refresh')}
          </Button>
        </Space>
      </div>

      {view === 'rules' ? (
        <Table
          dataSource={rules}
          columns={ruleColumns}
          rowKey="id"
          loading={rulesLoading}
          size="middle"
          locale={{ emptyText: t('No alert rules configured. Create one to get notified on failures or downtime.') }}
        />
      ) : (
        <Table
          dataSource={events}
          columns={eventColumns}
          rowKey="id"
          loading={eventsLoading}
          size="small"
          pagination={{ pageSize: 20, showSizeChanger: true }}
          locale={{ emptyText: t('No alert incidents recorded yet') }}
        />
      )}

      <Modal
        title={editing ? `${t('Edit Alert Rule')}: ${editing.name}` : t('Create Alert Rule')}
        open={modalOpen}
        onOk={handleSave}
        onCancel={() => setModalOpen(false)}
        confirmLoading={saving}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label={t('Rule Name')} rules={[{ required: true }]}>
            <Input placeholder="e.g. High Failure Rate / API Down" />
          </Form.Item>
          <Space style={{ display: 'flex' }} align="start">
            <Form.Item name="severity" label={t('Severity')} style={{ minWidth: 160 }}>
              <Select
                options={[
                  { label: t('critical'), value: 'critical' },
                  { label: t('warning'), value: 'warning' },
                  { label: t('info'), value: 'info' },
                ]}
              />
            </Form.Item>
            <Form.Item name="windowMinutes" label={t('Window (minutes)')} style={{ flex: 1 }}>
              <InputNumber min={1} max={1440} style={{ width: '100%' }} />
            </Form.Item>
          </Space>
          <Form.Item name="metric" label={t('Metric')} rules={[{ required: true }]}>
            <Select options={metricOptions} />
          </Form.Item>
          <Space style={{ display: 'flex' }} align="start">
            <Form.Item name="operator" label={t('Operator')} rules={[{ required: true }]} style={{ width: 120 }}>
              <Select
                options={[
                  { label: '>', value: '>' },
                  { label: '>=', value: '>=' },
                  { label: '<', value: '<' },
                  { label: '<=', value: '<=' },
                  { label: '==', value: '==' },
                ]}
              />
            </Form.Item>
            <Form.Item name="threshold" label={t('Threshold')} rules={[{ required: true }]} style={{ flex: 1 }}>
              <InputNumber style={{ width: '100%' }} />
            </Form.Item>
          </Space>
          <Form.Item name="notifyChannel" label={t('Notification Channel')}>
            <Select
              options={[
                { label: t('Server Log & Incident History'), value: 'log' },
                { label: t('Webhook POST'), value: 'webhook' },
              ]}
            />
          </Form.Item>
          {notifyChannel === 'webhook' && (
            <Form.Item name="webhookUrl" label={t('Webhook URL')} rules={[{ required: true }]}>
              <Input placeholder="https://hooks.slack.com/services/..." />
            </Form.Item>
          )}
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
