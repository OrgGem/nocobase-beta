// SPDX-License-Identifier: Apache-2.0

/**
 * Alert Manager — CRUD alert rules + realtime Webhook Events feed
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useRequest } from 'ahooks';
import { useApp } from '@nocobase/client-v2';
import { CorrelationTracePanel } from '../CorrelationTracePanel';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { getListRows } from '../utils/apiResponse';
import { copyTextToClipboard, extractWebhookSummary, type TraceTargetLike } from '../utils/traceUtils';

const SCOPES = ['jobs', 'sessions'];
const METRICS = [
  'jobsStats.Faulted',
  'jobsStats.Pending',
  'jobsStats.Running',
  'sessionsStats.Disconnected',
  'sessionsStats.Unresponsive',
];
const OPERATORS = ['>', '<', '>=', '<=', '=='];
const SEVERITIES = ['info', 'warning', 'critical'];

type WebhookFilter = 'all' | 'failures' | 'job' | 'queue';
type RowRecord = Record<string, unknown>;

export const AlertManager: React.FC = () => {
  const t = useT();
  const api = useApp().apiClient;
  const { instanceId, folderId, folderKey, folderPath, folderReady, refreshTick, drilldown } = useCurrentInstance();
  const [activeSubTab, setActiveSubTab] = useState<'rules' | 'webhooks'>('rules');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<RowRecord | null>(null);
  const [webhookFilter, setWebhookFilter] = useState<WebhookFilter>('all');
  const [tracingTarget, setTracingTarget] = useState<{ label: string; target: TraceTargetLike } | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [copyStatusText, setCopyStatusText] = useState('');
  const copyTimerRef = useRef<number | null>(null);
  const lastCopyStatusRef = useRef('');
  const [form] = Form.useForm();

  useEffect(() => {
    if (drilldown?.alertSubTab) {
      setActiveSubTab(drilldown.alertSubTab);
    }
  }, [drilldown]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const { data, loading, refresh } = useRequest(
    () => api.resource('uipathAlertRules').list({ pageSize: 100, filter: { instanceId } }),
    { ready: !!instanceId, refreshDeps: [instanceId] },
  );

  const {
    data: webhookData,
    loading: webhooksLoading,
    refresh: refreshWebhooks,
  } = useRequest(
    () =>
      api.resource('uipathWebhookEvents').list({
        pageSize: 100,
        sort: ['-createdAt'],
        filter: { instanceId },
      }),
    { ready: !!instanceId, refreshDeps: [instanceId, refreshTick] },
  );

  const rules = getListRows<RowRecord>(data);
  const webhookEvents = useMemo(() => getListRows<RowRecord>(webhookData), [webhookData]);

  const filteredWebhooks = useMemo(() => {
    return webhookEvents.filter((event) => {
      if (webhookFilter === 'all') return true;
      const summary = extractWebhookSummary(event);
      if (webhookFilter === 'failures') return summary.isFailure;
      return summary.category === webhookFilter;
    });
  }, [webhookEvents, webhookFilter]);

  const webhookEndpointUrl =
    typeof window !== 'undefined' && instanceId
      ? `${window.location.origin}/api/uipathWebhooks:receive?instanceId=${String(instanceId)}`
      : '';

  const handleCopyWebhookUrl = async () => {
    if (!webhookEndpointUrl) return;
    const ok = await copyTextToClipboard(webhookEndpointUrl);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    let nextMessage = ok ? t('Copied') : t('Copy failed');
    if (nextMessage === lastCopyStatusRef.current) {
      nextMessage += '\u00A0';
    }
    lastCopyStatusRef.current = nextMessage;
    setCopyState(ok ? 'copied' : 'failed');
    setCopyStatusText(nextMessage);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      setCopyStatusText('');
    }, 2200);
  };

  const handleSave = async () => {
    try {
      const values = await form.validateFields();
      if (editingRule) {
        await api.resource('uipathAlertRules').update({ filterByTk: editingRule.id, values });
      } else {
        await api.resource('uipathAlertRules').create({ values: { ...values, instanceId } });
      }
      message.success(t('Saved'));
      setModalOpen(false);
      form.resetFields();
      setEditingRule(null);
      refresh();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: number) => {
    await api.resource('uipathAlertRules').destroy({ filterByTk: id });
    message.success(t('Deleted'));
    refresh();
  };

  const columns = [
    { title: t('Name'), dataIndex: 'name' },
    { title: t('Scope'), dataIndex: 'scope', width: 100 },
    { title: t('Metric'), dataIndex: 'metric', width: 200 },
    {
      title: t('Condition'),
      width: 150,
      render: (_: unknown, r: RowRecord) => `${String(r.operator)} ${String(r.threshold)}`,
    },
    {
      title: t('Severity'),
      dataIndex: 'severity',
      width: 100,
      render: (s: string) => <Tag color={s === 'critical' ? 'red' : s === 'warning' ? 'orange' : 'blue'}>{s}</Tag>,
    },
    {
      title: t('Enabled'),
      dataIndex: 'enabled',
      width: 80,
      render: (v: boolean) => (v ? <Tag color="green">{t('On')}</Tag> : <Tag>{t('Off')}</Tag>),
    },
    {
      title: t('Actions'),
      width: 120,
      render: (_: unknown, r: RowRecord) => (
        <Space>
          <Button
            size="small"
            icon={<EditOutlined />}
            aria-label={`${t('Edit')} ${String(r.name || r.id || '')}`}
            onClick={() => {
              setEditingRule(r);
              form.setFieldsValue(r);
              setModalOpen(true);
            }}
          />
          <Popconfirm title={t('Delete?')} onConfirm={() => handleDelete(Number(r.id))}>
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              aria-label={`${t('Delete')} ${String(r.name || r.id || '')}`}
            />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const webhookColumns = [
    {
      title: t('Event'),
      dataIndex: 'eventType',
      width: 210,
      render: (eventType: string, rec: RowRecord) => {
        const info = extractWebhookSummary(rec);
        return <Tag color={info.isFailure ? 'red' : 'blue'}>{eventType || '-'}</Tag>;
      },
    },
    {
      title: t('Time'),
      dataIndex: 'createdAt',
      width: 175,
      render: (ts: string) => (ts ? new Date(ts).toLocaleString() : '-'),
    },
    {
      title: t('Process / Queue'),
      width: 200,
      ellipsis: true,
      render: (_: unknown, rec: RowRecord) => extractWebhookSummary(rec).target,
    },
    {
      title: t('Error Summary'),
      ellipsis: true,
      render: (_: unknown, rec: RowRecord) => {
        const info = extractWebhookSummary(rec);
        return (
          <Typography.Text
            type={info.isFailure ? 'danger' : undefined}
            style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {info.summary}
          </Typography.Text>
        );
      },
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      width: 100,
      render: (s: string) => <Tag color={s === 'processed' ? 'green' : s === 'error' ? 'red' : 'gold'}>{s || '-'}</Tag>,
    },
    {
      title: t('Actions'),
      width: 96,
      render: (_: unknown, rec: RowRecord) => {
        const info = extractWebhookSummary(rec);
        return info.traceTarget ? (
          <Button
            size="small"
            type="link"
            aria-label={`${t('Trace')} ${info.target}`}
            onClick={() => info.traceTarget && setTracingTarget({ label: info.target, target: info.traceTarget })}
          >
            {t('Trace')}
          </Button>
        ) : (
          '-'
        );
      },
    },
  ];

  return (
    <div>
      <Tabs
        size="small"
        activeKey={activeSubTab}
        onChange={(key) => setActiveSubTab(key as 'rules' | 'webhooks')}
        items={[
          {
            key: 'rules',
            label: `${t('Alert Rules')} (${rules.length})`,
            children: (
              <>
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => {
                    setEditingRule(null);
                    form.resetFields();
                    setModalOpen(true);
                  }}
                  style={{ marginBottom: 12 }}
                >
                  {t('Add Alert Rule')}
                </Button>
                <Table dataSource={rules} columns={columns} rowKey="id" loading={loading} size="small" />
              </>
            ),
          },
          {
            key: 'webhooks',
            label: `${t('Webhook Events')} (${webhookEvents.length})`,
            children: (
              <>
                {webhookEndpointUrl ? (
                  <Alert
                    type="info"
                    showIcon
                    style={{ marginBottom: 12 }}
                    message={
                      <Space wrap size="small">
                        <span>{t('Webhook Receiver URL')}:</span>
                        <Typography.Text code>{webhookEndpointUrl}</Typography.Text>
                        <Button
                          size="small"
                          icon={
                            copyState === 'copied' ? (
                              <CheckOutlined aria-hidden="true" />
                            ) : (
                              <CopyOutlined aria-hidden="true" />
                            )
                          }
                          onClick={handleCopyWebhookUrl}
                        >
                          {t('Copy URL')}
                        </Button>
                        <span
                          role="status"
                          style={{
                            fontSize: 12,
                            color: copyState === 'failed' ? '#cf1322' : '#389e0d',
                            opacity: copyStatusText ? 1 : 0,
                          }}
                        >
                          {copyStatusText}
                        </span>
                      </Space>
                    }
                  />
                ) : null}

                <Space style={{ marginBottom: 12, width: '100%', justifyContent: 'space-between' }} wrap size="small">
                  <Segmented
                    aria-label={t('Filter webhook events')}
                    size="small"
                    value={webhookFilter}
                    onChange={(val) => setWebhookFilter(val as WebhookFilter)}
                    options={[
                      { label: t('All'), value: 'all' },
                      { label: t('Failures'), value: 'failures' },
                      { label: t('Jobs'), value: 'job' },
                      { label: t('Queues'), value: 'queue' },
                    ]}
                  />
                  <Button size="small" icon={<ReloadOutlined />} onClick={() => refreshWebhooks()}>
                    {t('Refresh')}
                  </Button>
                </Space>

                <Table
                  dataSource={filteredWebhooks}
                  columns={webhookColumns}
                  rowKey="id"
                  loading={webhooksLoading}
                  size="small"
                  expandable={{
                    expandedRowRender: (rec: RowRecord) => (
                      <pre
                        style={{
                          margin: 0,
                          padding: 8,
                          background: '#fafafa',
                          border: '1px solid #f0f0f0',
                          borderRadius: 4,
                          maxHeight: 260,
                          overflow: 'auto',
                          fontSize: 12,
                        }}
                      >
                        {JSON.stringify(rec.payload || {}, null, 2)}
                      </pre>
                    ),
                  }}
                  pagination={{ pageSize: 25, hideOnSinglePage: true }}
                />
              </>
            ),
          },
        ]}
      />

      <Modal
        title={editingRule ? t('Edit Alert Rule') : t('New Alert Rule')}
        open={modalOpen}
        onOk={handleSave}
        onCancel={() => {
          setModalOpen(false);
          setEditingRule(null);
        }}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label={t('Name')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="scope" label={t('Scope')} initialValue="jobs">
            <Select options={SCOPES.map((s) => ({ label: s, value: s }))} />
          </Form.Item>
          <Form.Item name="metric" label={t('Metric')} rules={[{ required: true }]}>
            <Select options={METRICS.map((m) => ({ label: m, value: m }))} />
          </Form.Item>
          <Form.Item name="operator" label={t('Operator')} initialValue=">">
            <Select options={OPERATORS.map((o) => ({ label: o, value: o }))} />
          </Form.Item>
          <Form.Item name="threshold" label={t('Threshold')} rules={[{ required: true }]}>
            <InputNumber style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="windowMinutes" label={t('Window (min)')} initialValue={60}>
            <InputNumber style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="severity" label={t('Severity')} initialValue="warning">
            <Select options={SEVERITIES.map((s) => ({ label: s, value: s }))} />
          </Form.Item>
          <Form.Item name="notifyChannel" label={t('Channel')} initialValue="log">
            <Select
              options={[
                { label: 'Log', value: 'log' },
                { label: 'Webhook', value: 'webhook' },
              ]}
            />
          </Form.Item>
          <Form.Item name="webhookUrl" label={t('Webhook URL')}>
            <Input placeholder="https://..." />
          </Form.Item>
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked" initialValue={true}>
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={tracingTarget ? `${t('Execution Trace')} — ${tracingTarget.label}` : t('Execution Trace')}
        open={Boolean(tracingTarget)}
        onClose={() => setTracingTarget(null)}
        width={920}
      >
        {tracingTarget ? (
          <CorrelationTracePanel
            target={tracingTarget.target as React.ComponentProps<typeof CorrelationTracePanel>['target']}
            instanceId={instanceId}
            folderId={folderId}
            folderKey={folderKey}
            folderPath={folderPath}
            folderReady={folderReady}
            onCloseDrawer={() => setTracingTarget(null)}
          />
        ) : null}
      </Drawer>
    </div>
  );
};
