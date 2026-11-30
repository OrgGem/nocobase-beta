// SPDX-License-Identifier: Apache-2.0

import { BellOutlined, DeleteOutlined, PlusOutlined, SendOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  message,
} from 'antd';
import React, { useCallback, useEffect, useState } from 'react';
import type { SqlDataSourceOption } from '../../api/database-plus';
import {
  ALL_DATASOURCES_VALUE,
  deleteAlertRule,
  fetchAlertLogs,
  fetchAlertRules,
  saveAlertRule,
  testAlertRule,
  type AlertLogItem,
  type AlertRuleItem,
} from '../../api/logs';
import { useT } from '../../locale';

interface AlertsTabProps {
  dataSource: string;
  dataSources: SqlDataSourceOption[];
}

export default function AlertsTab({ dataSource, dataSources }: AlertsTabProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [rules, setRules] = useState<AlertRuleItem[]>([]);
  const [logs, setLogs] = useState<AlertLogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<number | string | null>(null);

  const [editingRule, setEditingRule] = useState<AlertRuleItem>({
    name: '',
    dataSourceKey: dataSource,
    type: 'slow_sql',
    condition: { thresholdMs: 1000 },
    channelType: 'custom_webhook',
    channelConfig: { webhookUrl: '' },
    silenceMinutes: 5,
    enabled: true,
    aiSummaryEnabled: false,
    workflowKey: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [ruleRows, logRows] = await Promise.all([
        fetchAlertRules(api, dataSource),
        fetchAlertLogs(api, dataSource, 40),
      ]);
      setRules(ruleRows);
      setLogs(logRows);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, dataSource]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function openNewModal() {
    setEditingRule({
      name: '',
      dataSourceKey: dataSource,
      type: 'slow_sql',
      condition: { thresholdMs: 1000 },
      channelType: 'custom_webhook',
      channelConfig: { webhookUrl: '' },
      silenceMinutes: 5,
      enabled: true,
      aiSummaryEnabled: false,
      workflowKey: '',
    });
    setModalOpen(true);
  }

  async function handleSaveRule() {
    if (!editingRule.name.trim()) {
      message.warning(t('Rule name is required'));
      return;
    }
    setSaving(true);
    try {
      await saveAlertRule(api, editingRule);
      message.success(t('Alert rule saved'));
      setModalOpen(false);
      await loadAll();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleTestRule(rule: AlertRuleItem) {
    setTestingId(rule.id ?? 'draft');
    try {
      const res = await testAlertRule(api, rule);
      if (res.success) {
        message.success(t('Test alert delivered'));
      } else {
        message.error(res.error || t('Test alert failed'));
      }
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingId(null);
    }
  }

  async function handleDeleteRule(id: number | string) {
    try {
      await deleteAlertRule(api, id);
      message.success(t('Alert rule deleted'));
      await loadAll();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleToggleRule(record: AlertRuleItem, checked: boolean) {
    try {
      await saveAlertRule(api, { ...record, enabled: checked });
      await loadAll();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {error ? <Alert role="alert" type="error" showIcon message={error} /> : null}

      <Card
        size="small"
        title={
          <Space>
            <BellOutlined />
            <span>{t('Anomaly Alert Rules')}</span>
          </Space>
        }
        extra={
          <Button type="primary" size="small" htmlType="button" icon={<PlusOutlined />} onClick={openNewModal}>
            {t('New alert rule')}
          </Button>
        }
      >
        <div tabIndex={0} role="region" aria-label={t('Anomaly Alert Rules')} style={{ overflowX: 'auto' }}>
          <Table<AlertRuleItem>
            rowKey={(r) => String(r.id ?? r.name)}
            size="small"
            loading={loading}
            pagination={false}
            dataSource={rules}
            columns={[
              { title: t('Name'), dataIndex: 'name', key: 'name' },
              {
                title: t('Data source'),
                dataIndex: 'dataSourceKey',
                key: 'dataSourceKey',
                width: 140,
                render: (v: string) => (
                  <Tag color={v === ALL_DATASOURCES_VALUE ? 'purple' : 'geekblue'}>
                    {v === ALL_DATASOURCES_VALUE ? t('All data sources') : v}
                  </Tag>
                ),
              },
              {
                title: t('Trigger type'),
                dataIndex: 'type',
                key: 'type',
                width: 130,
                render: (v: string) => <Tag color="orange">{v}</Tag>,
              },
              {
                title: t('Channel'),
                dataIndex: 'channelType',
                key: 'channelType',
                width: 150,
                render: (v: string) => <Tag>{v}</Tag>,
              },
              {
                title: t('Silence (min)'),
                dataIndex: 'silenceMinutes',
                key: 'silenceMinutes',
                width: 110,
              },
              {
                title: t('Enabled'),
                dataIndex: 'enabled',
                key: 'enabled',
                width: 90,
                render: (val: boolean, record) => (
                  <Switch
                    size="small"
                    checked={val}
                    aria-label={`${t('Enabled')} ${record.name}`}
                    onChange={(checked) => {
                      handleToggleRule(record, checked);
                    }}
                  />
                ),
              },
              {
                title: t('Actions'),
                key: 'actions',
                width: 240,
                render: (_, record) => (
                  <Space size="small">
                    <Button
                      size="small"
                      htmlType="button"
                      onClick={() => {
                        setEditingRule({ ...record });
                        setModalOpen(true);
                      }}
                    >
                      {t('Edit')}
                    </Button>
                    <Button
                      size="small"
                      htmlType="button"
                      icon={<SendOutlined />}
                      loading={testingId === record.id}
                      onClick={() => handleTestRule(record)}
                    >
                      {t('Test')}
                    </Button>
                    {record.id !== undefined ? (
                      <Popconfirm
                        title={t('Delete this alert rule?')}
                        onConfirm={() => {
                          const targetId = record.id;
                          if (targetId !== undefined) {
                            handleDeleteRule(targetId);
                          }
                        }}
                      >
                        <Button danger size="small" htmlType="button" icon={<DeleteOutlined />} />
                      </Popconfirm>
                    ) : null}
                  </Space>
                ),
              },
            ]}
          />
        </div>
      </Card>

      <Card size="small" title={t('Alert Delivery Logs')}>
        <Table<AlertLogItem>
          rowKey="id"
          size="small"
          loading={loading}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          dataSource={logs}
          columns={[
            {
              title: t('Time'),
              dataIndex: 'createdAt',
              key: 'createdAt',
              width: 175,
              render: (v?: string) => (v ? new Date(v).toLocaleString() : '—'),
            },
            { title: t('Rule'), dataIndex: 'ruleName', key: 'ruleName', width: 160 },
            {
              title: t('Data source'),
              dataIndex: 'dataSourceKey',
              key: 'dataSourceKey',
              width: 120,
              render: (v?: string) => <Tag>{v || 'main'}</Tag>,
            },
            { title: t('Channel'), dataIndex: 'channelType', key: 'channelType', width: 140 },
            {
              title: t('Status'),
              dataIndex: 'status',
              key: 'status',
              width: 100,
              render: (s?: string) => <Tag color={s === 'success' ? 'green' : 'red'}>{s || 'unknown'}</Tag>,
            },
            { title: t('Detail'), dataIndex: 'title', key: 'title', ellipsis: true },
          ]}
        />
      </Card>

      <Modal
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={handleSaveRule}
        confirmLoading={saving}
        title={editingRule.id ? t('Edit alert rule') : t('New alert rule')}
      >
        <Form layout="vertical">
          <Form.Item label={t('Name')} required>
            <Input
              value={editingRule.name}
              onChange={(e) => setEditingRule((prev) => ({ ...prev, name: e.target.value }))}
            />
          </Form.Item>

          <Space wrap size="middle" style={{ width: '100%' }}>
            <Form.Item label={t('Data source')} style={{ minWidth: 200 }}>
              <Select
                value={editingRule.dataSourceKey}
                onChange={(v: string) => setEditingRule((prev) => ({ ...prev, dataSourceKey: v }))}
                options={[
                  { value: ALL_DATASOURCES_VALUE, label: t('All data sources') },
                  ...dataSources.map((ds) => ({ value: ds.key, label: `${ds.displayName} (${ds.dialect})` })),
                ]}
              />
            </Form.Item>

            <Form.Item label={t('Trigger type')} style={{ minWidth: 180 }}>
              <Select
                value={editingRule.type}
                onChange={(v: string) => setEditingRule((prev) => ({ ...prev, type: v }))}
                options={[
                  { value: 'slow_sql', label: t('Slow SQL') },
                  { value: 'status_5xx', label: 'HTTP 5xx' },
                  { value: 'error_log', label: 'ERROR Log' },
                  { value: 'keyword', label: t('Keyword match') },
                ]}
              />
            </Form.Item>
          </Space>

          {editingRule.type === 'slow_sql' ? (
            <Form.Item label={t('Threshold (ms)')}>
              <InputNumber
                min={50}
                step={100}
                style={{ width: '100%' }}
                value={Number(editingRule.condition.thresholdMs ?? 1000)}
                onChange={(val) =>
                  setEditingRule((prev) => ({ ...prev, condition: { ...prev.condition, thresholdMs: val ?? 1000 } }))
                }
              />
            </Form.Item>
          ) : null}

          {editingRule.type === 'keyword' ? (
            <Form.Item label={t('Keyword')}>
              <Input
                value={String(editingRule.condition.keyword ?? '')}
                onChange={(e) =>
                  setEditingRule((prev) => ({ ...prev, condition: { ...prev.condition, keyword: e.target.value } }))
                }
              />
            </Form.Item>
          ) : null}

          <Space wrap size="middle" style={{ width: '100%' }}>
            <Form.Item label={t('Channel')} style={{ minWidth: 200 }}>
              <Select
                value={editingRule.channelType}
                onChange={(v: string) => setEditingRule((prev) => ({ ...prev, channelType: v }))}
                options={[
                  { value: 'notification_manager', label: 'NocoBase Notification Manager' },
                  { value: 'slack', label: 'Slack Webhook' },
                  { value: 'teams', label: 'Microsoft Teams Webhook' },
                  { value: 'telegram', label: 'Telegram Bot Webhook' },
                  { value: 'wecom', label: 'WeCom Robot' },
                  { value: 'dingtalk', label: 'DingTalk Robot' },
                  { value: 'feishu', label: 'Feishu Robot' },
                  { value: 'custom_webhook', label: 'Custom JSON Webhook' },
                ]}
              />
            </Form.Item>

            <Form.Item label={t('Silence (min)')} style={{ width: 150 }}>
              <InputNumber
                min={0}
                max={1440}
                value={editingRule.silenceMinutes}
                onChange={(v) => setEditingRule((prev) => ({ ...prev, silenceMinutes: Number(v ?? 5) }))}
              />
            </Form.Item>
          </Space>

          {editingRule.channelType === 'notification_manager' ? (
            <Form.Item label={t('Notification channel name')}>
              <Input
                value={String(editingRule.channelConfig.channelName ?? '')}
                onChange={(e) =>
                  setEditingRule((prev) => ({
                    ...prev,
                    channelConfig: { ...prev.channelConfig, channelName: e.target.value },
                  }))
                }
                placeholder="email-default / in-app-message"
              />
            </Form.Item>
          ) : (
            <Form.Item label={t('Webhook URL')}>
              <Input
                value={String(editingRule.channelConfig.webhookUrl ?? '')}
                onChange={(e) =>
                  setEditingRule((prev) => ({
                    ...prev,
                    channelConfig: { ...prev.channelConfig, webhookUrl: e.target.value },
                  }))
                }
                placeholder="https://hooks.slack.com/services/..."
              />
            </Form.Item>
          )}

          <Form.Item label={t('Optional Workflow key to trigger')}>
            <Input
              value={editingRule.workflowKey ?? ''}
              onChange={(e) => setEditingRule((prev) => ({ ...prev, workflowKey: e.target.value }))}
              placeholder="incident-response-workflow"
            />
          </Form.Item>

          <Form.Item label={t('Attach AI root-cause summary')}>
            <Switch
              checked={Boolean(editingRule.aiSummaryEnabled)}
              onChange={(v) => setEditingRule((prev) => ({ ...prev, aiSummaryEnabled: v }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
