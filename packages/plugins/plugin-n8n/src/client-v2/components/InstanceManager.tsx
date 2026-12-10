// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';
import { Table, Button, Modal, Form, Input, Select, Switch, Space, message, Popconfirm, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, EditOutlined, DeleteOutlined, ApiOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { useRequest } from 'ahooks';
import { useCurrentInstance, type N8nInstanceItem } from '../context/InstanceContext';
import { useT } from '../locale';
import { ConnectionDiagnosticView, type ConnectionDiagnosticResult } from './InstanceStatusBar';
import { formatVersionLabel, getApiErrorMessage, unwrapListPayload } from './utils';

interface InstanceFormValues extends Partial<N8nInstanceItem> {
  apiKey?: string;
}

export const InstanceManager: React.FC = () => {
  const t = useT();
  const api = useApp().apiClient;
  const { refreshInstances, refreshOverview } = useCurrentInstance();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [testingModal, setTestingModal] = useState(false);
  const [modalDiag, setModalDiag] = useState<ConnectionDiagnosticResult | null>(null);
  const [rowTestingId, setRowTestingId] = useState<number | null>(null);
  const [rowDiagTitle, setRowDiagTitle] = useState('');
  const [rowDiag, setRowDiag] = useState<ConnectionDiagnosticResult | null>(null);
  const [form] = Form.useForm<InstanceFormValues>();

  const { data, loading, refresh } = useRequest(() => api.resource('n8nInstances').list({ pageSize: 100 }));
  const instances = unwrapListPayload<N8nInstanceItem>(data?.data);

  const handleSave = async () => {
    try {
      const values = { ...(await form.validateFields()) };
      if (editingId && !values.apiKey) {
        delete values.apiKey;
      }
      if (editingId) {
        await api.resource('n8nInstances').update({ filterByTk: editingId, values });
      } else {
        await api.resource('n8nInstances').create({ values });
      }
      message.success(t('Saved'));
      setModalOpen(false);
      setEditingId(null);
      setModalDiag(null);
      form.resetFields();
      refresh();
      await refreshInstances({ force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
    } catch (err: unknown) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleTestDraftConnection = async () => {
    setTestingModal(true);
    setModalDiag(null);
    try {
      const rawValues = form.getFieldsValue();
      const res = await api.request({
        url: 'n8nMonitoring:testConnection',
        method: 'post',
        params: editingId ? { instanceId: editingId } : undefined,
        data: { values: { ...rawValues, id: editingId || undefined } },
      });
      const result = (res?.data?.data ?? res?.data) as ConnectionDiagnosticResult;
      setModalDiag(result);
      if (result.ok) {
        message.success(t('Connection test succeeded'));
      } else {
        message.warning(t('Connection test reported issues'));
      }
    } catch (err: unknown) {
      message.error(getApiErrorMessage(err, t('Connection test failed')));
    } finally {
      setTestingModal(false);
    }
  };

  const handleRowTestConnection = async (record: N8nInstanceItem) => {
    setRowTestingId(record.id);
    try {
      const res = await api.request({
        url: 'n8nMonitoring:testConnection',
        method: 'post',
        params: { instanceId: record.id },
      });
      const result = (res?.data?.data ?? res?.data) as ConnectionDiagnosticResult;
      setRowDiagTitle(`${t('Connection Diagnostics')}: ${record.name}`);
      setRowDiag(result);
    } catch (err: unknown) {
      message.error(getApiErrorMessage(err, t('Connection test failed')));
    } finally {
      setRowTestingId(null);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await api.resource('n8nInstances').destroy({ filterByTk: id });
      message.success(t('Deleted'));
      refresh();
      await refreshInstances({ force: true, resetErrorBudget: true });
      await refreshOverview({ force: true, resetErrorBudget: true });
    } catch (err: unknown) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleEdit = (record: N8nInstanceItem) => {
    setEditingId(record.id);
    setModalDiag(null);
    form.setFieldsValue(record);
    setModalOpen(true);
  };

  const columns: ColumnsType<N8nInstanceItem> = [
    {
      title: t('Name'),
      dataIndex: 'name',
      key: 'name',
      render: (name: string, record: N8nInstanceItem) => (
        <Space size={6}>
          <span>{name}</span>
          {record.n8nVersion ? <Tag color="purple">{formatVersionLabel(record.n8nVersion)}</Tag> : null}
        </Space>
      ),
    },
    { title: t('URL'), dataIndex: 'baseUrl', key: 'baseUrl', ellipsis: true },
    {
      title: t('Readonly Embed'),
      dataIndex: 'previewUrl',
      key: 'previewUrl',
      ellipsis: true,
      render: (v?: string | null) => (v ? <Tag color="geekblue">{v}</Tag> : '-'),
    },
    {
      title: t('Environment'),
      dataIndex: 'environment',
      key: 'environment',
      width: 110,
      render: (v?: string) => <span style={{ textTransform: 'capitalize' }}>{v || ''}</span>,
    },
    {
      title: t('Health'),
      dataIndex: 'lastHealthStatus',
      key: 'lastHealthStatus',
      width: 100,
      render: (status?: string | null) => (
        <Tag color={status === 'healthy' ? 'success' : status === 'unhealthy' ? 'error' : 'default'}>
          {t(status || 'unknown')}
        </Tag>
      ),
    },
    {
      title: t('Default'),
      dataIndex: 'isDefault',
      key: 'isDefault',
      width: 80,
      render: (v?: boolean) => (v ? '✓' : ''),
    },
    {
      title: t('Enabled'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: 80,
      render: (v?: boolean) => (v ? '✓' : '✗'),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 150,
      render: (_, record) => (
        <Space size={4}>
          <Tooltip title={t('Test Connection')}>
            <Button
              size="small"
              icon={<ApiOutlined />}
              loading={rowTestingId === record.id}
              onClick={() => handleRowTestConnection(record)}
            />
          </Tooltip>
          <Button size="small" icon={<EditOutlined />} onClick={() => handleEdit(record)} />
          <Popconfirm title={t('Delete instance?')} onConfirm={() => handleDelete(record.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditingId(null);
            setModalDiag(null);
            form.resetFields();
            setModalOpen(true);
          }}
        >
          {t('Add Instance')}
        </Button>
      </div>
      <Table columns={columns} dataSource={instances} rowKey="id" loading={loading} pagination={false} />

      <Modal
        title={rowDiagTitle}
        open={!!rowDiag}
        onCancel={() => setRowDiag(null)}
        footer={[
          <Button key="close" type="primary" onClick={() => setRowDiag(null)}>
            {t('Close')}
          </Button>,
        ]}
        width={620}
      >
        {rowDiag ? <ConnectionDiagnosticView result={rowDiag} /> : null}
      </Modal>

      <Modal
        title={editingId ? t('Edit Instance') : t('Add Instance')}
        open={modalOpen}
        onOk={handleSave}
        onCancel={() => {
          setModalOpen(false);
          setEditingId(null);
          setModalDiag(null);
        }}
        destroyOnClose
        width={640}
        footer={[
          <Button key="test" icon={<ApiOutlined />} loading={testingModal} onClick={handleTestDraftConnection}>
            {t('Test Connection')}
          </Button>,
          <Button
            key="cancel"
            onClick={() => {
              setModalOpen(false);
              setEditingId(null);
              setModalDiag(null);
            }}
          >
            {t('Cancel')}
          </Button>,
          <Button key="save" type="primary" onClick={handleSave}>
            {t('Save')}
          </Button>,
        ]}
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            environment: 'production',
            enabled: true,
            collectEnabled: true,
            collectIntervalSeconds: 60,
            retentionDays: 7,
          }}
        >
          <Form.Item name="name" label={t('Name')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="baseUrl" label={t('Base URL')} rules={[{ required: true }]}>
            <Input placeholder="http://localhost:5678" />
          </Form.Item>
          <Form.Item name="apiKey" label={t('API Key')} rules={editingId ? [] : [{ required: true }]}>
            <Input.Password placeholder={editingId ? t('Leave blank to keep current') : ''} />
          </Form.Item>
          <Form.Item name="environment" label={t('Environment')}>
            <Select
              options={[
                { label: 'Production', value: 'production' },
                { label: 'Staging', value: 'staging' },
                { label: 'Development', value: 'development' },
              ]}
            />
          </Form.Item>
          <Form.Item name="internalUrl" label={t('Internal URL')}>
            <Input placeholder={t('Optional, e.g. http://n8n:5678 for Docker network')} />
          </Form.Item>
          <Form.Item
            name="previewUrl"
            label={t('Preview Server URL (Readonly Embed)')}
            extra={t('Optional n8n N8N_PREVIEW_MODE=true URL (e.g. http://localhost:5679) for embedded readonly view')}
          >
            <Input placeholder="http://localhost:5679" />
          </Form.Item>
          <Form.Item
            name="previewInternalUrl"
            label={t('Preview Internal URL')}
            extra={t('Optional Docker internal URL for Readonly Preview health check (e.g. http://n8n-preview:5678)')}
          >
            <Input placeholder="http://n8n-preview:5678" />
          </Form.Item>
          <Form.Item name="isDefault" label={t('Default Instance')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="metricsEnabled" label={t('Metrics Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>

          {modalDiag ? <ConnectionDiagnosticView result={modalDiag} /> : null}

          <div style={{ marginTop: 24, marginBottom: 8, fontWeight: 500 }}>{t('Monitoring Collector')}</div>
          <Form.Item name="collectEnabled" label={t('Collector Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="collectIntervalSeconds" label={t('Collect Interval')}>
            <Select
              options={[
                { label: t('Every 30 seconds'), value: 30 },
                { label: t('Every 1 minute'), value: 60 },
                { label: t('Every 2 minutes'), value: 120 },
                { label: t('Every 5 minutes'), value: 300 },
              ]}
            />
          </Form.Item>
          <Form.Item name="retentionDays" label={t('Data Retention')}>
            <Select
              options={[
                { label: t('3 days'), value: 3 },
                { label: t('7 days'), value: 7 },
                { label: t('14 days'), value: 14 },
                { label: t('30 days'), value: 30 },
              ]}
            />
          </Form.Item>

          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>

          <div style={{ marginTop: 24, marginBottom: 8, fontWeight: 500 }}>{t('Worker Nodes')}</div>
          <Form.List name="workers">
            {(fields, { add, remove }) => (
              <>
                {fields.map(({ key, name, ...restField }) => (
                  <Space key={key} style={{ display: 'flex', marginBottom: 8 }} align="baseline">
                    <Form.Item
                      {...restField}
                      name={[name, 'hostname']}
                      rules={[{ required: true, message: 'Missing hostname' }]}
                    >
                      <Input placeholder="Worker Hostname" />
                    </Form.Item>
                    <Form.Item {...restField} name={[name, 'url']} rules={[{ required: true, message: 'Missing URL' }]}>
                      <Input placeholder="http://internal:5678" />
                    </Form.Item>
                    <Popconfirm title="Remove worker?" onConfirm={() => remove(name)}>
                      <Button type="text" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                ))}
                <Form.Item>
                  <Button type="dashed" onClick={() => add()} block icon={<PlusOutlined />}>
                    {t('Add Worker')}
                  </Button>
                </Form.Item>
              </>
            )}
          </Form.List>
        </Form>
      </Modal>
    </div>
  );
};
