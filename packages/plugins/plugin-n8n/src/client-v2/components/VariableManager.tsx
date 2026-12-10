// SPDX-License-Identifier: Apache-2.0

import React, { useMemo, useState, useCallback } from 'react';
import { Table, Tag, Typography, Button, Space, Modal, Form, Input, Select, Popconfirm, Alert, message } from 'antd';
import { ReloadOutlined, PlusOutlined, DeleteOutlined, EditOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { useN8nRequest } from '../hooks/useN8nRequest';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { getApiErrorMessage, unwrapListPayload } from './utils';

interface VariableItem {
  id: string;
  key: string;
  value: string;
  type: string;
}

interface WorkflowRef {
  id: string;
  name: string;
  nodes?: unknown[];
}

export const VariableManager: React.FC<{ active?: boolean }> = ({ active = true }) => {
  const api = useApp().apiClient;
  const { instanceId, currentInstance, setInspectWorkflowId, setActiveTab } = useCurrentInstance();
  const t = useT();

  const { data, loading, error, refresh } = useN8nRequest('n8nVariables', 'list', {}, { enabled: active });
  const { data: workflowsData } = useN8nRequest('n8nWorkflows', 'list', {}, { enabled: active });

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<VariableItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const variables = useMemo(() => unwrapListPayload<VariableItem>(data), [data]);
  const workflows = useMemo(() => unwrapListPayload<WorkflowRef>(workflowsData), [workflowsData]);

  const varUsageMap = useMemo(() => {
    const map = new Map<string, { id: string; name: string }[]>();
    if (!variables.length || !workflows.length) return map;

    const wfTexts = workflows.map((wf) => ({
      id: wf.id,
      name: wf.name,
      text: JSON.stringify(wf.nodes || []),
    }));

    for (const v of variables) {
      const pattern = `$vars.${v.key}`;
      const matched = wfTexts.filter((w) => w.text.includes(pattern)).map((w) => ({ id: w.id, name: w.name }));
      if (matched.length > 0) map.set(v.key, matched);
    }
    return map;
  }, [variables, workflows]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ type: 'string' });
    setModalOpen(true);
  };

  const openEdit = (record: VariableItem) => {
    setEditing(record);
    form.setFieldsValue(record);
    setModalOpen(true);
  };

  const handleSave = useCallback(async () => {
    if (!instanceId) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      if (editing) {
        await api.request({
          url: 'n8nVariables:update',
          method: 'post',
          params: { instanceId, filterByTk: editing.id },
          data: { values },
        });
        message.success(t('Variable updated'));
      } else {
        await api.request({
          url: 'n8nVariables:create',
          method: 'post',
          params: { instanceId },
          data: { values },
        });
        message.success(t('Variable created'));
      }
      setModalOpen(false);
      await refresh({ force: true, resetErrorBudget: true });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'errorFields' in err) return;
      message.error(getApiErrorMessage(err, t('Failed to save variable')));
    } finally {
      setSaving(false);
    }
  }, [api, instanceId, form, editing, refresh, t]);

  const handleDelete = useCallback(
    async (id: string) => {
      if (!instanceId) return;
      try {
        await api.request({
          url: 'n8nVariables:destroy',
          method: 'post',
          params: { instanceId, filterByTk: id },
        });
        message.success(t('Variable deleted'));
        await refresh({ force: true, resetErrorBudget: true });
      } catch (err: unknown) {
        message.error(getApiErrorMessage(err, t('Failed to delete variable')));
      }
    },
    [api, instanceId, refresh, t],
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

  const columns = [
    {
      title: t('Key'),
      dataIndex: 'key',
      key: 'key',
      render: (text: string) => (
        <Typography.Text code strong>
          {text}
        </Typography.Text>
      ),
    },
    {
      title: t('Value'),
      dataIndex: 'value',
      key: 'value',
      ellipsis: true,
      render: (val: string) => <Typography.Text>{val}</Typography.Text>,
    },
    {
      title: t('Type'),
      dataIndex: 'type',
      key: 'type',
      width: 100,
      render: (type: string) => <Tag>{type || 'string'}</Tag>,
    },
    {
      title: t('Used In Workflows'),
      key: 'usage',
      render: (_: unknown, record: VariableItem) => {
        const usedIn = varUsageMap.get(record.key) || [];
        if (usedIn.length === 0) return <Typography.Text type="secondary">-</Typography.Text>;
        return (
          <Space size={4} wrap>
            {usedIn.map((w) => (
              <Tag
                key={w.id}
                color="geekblue"
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  setInspectWorkflowId(w.id);
                  setActiveTab('workflows');
                }}
              >
                {w.name}
              </Tag>
            ))}
          </Space>
        );
      },
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 140,
      render: (_: unknown, record: VariableItem) => (
        <Space size={4}>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(record)} />
          <Popconfirm title={t('Delete this variable?')} onConfirm={() => handleDelete(record.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      {currentInstance?.edition === 'community' && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('n8n Enterprise / Pro feature')}
          description={t(
            'Environment Variables REST API requires an n8n Enterprise or Pro license. On Community Edition this list will stay empty unless upgraded.',
          )}
        />
      )}

      {error && (
        <Alert
          type="error"
          message={t('Failed to load variables')}
          description={error.message}
          showIcon
          style={{ marginBottom: 16 }}
        />
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {t('Environment Variables')} ({variables.length})
        </Typography.Title>
        <Space>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('Add Variable')}
          </Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={refresh} loading={loading}>
            {t('Refresh')}
          </Button>
        </Space>
      </div>

      <Table
        dataSource={variables}
        columns={columns}
        rowKey="id"
        loading={loading}
        size="middle"
        pagination={{ pageSize: 20, showSizeChanger: true }}
      />

      <Modal
        title={editing ? `${t('Edit Variable')}: ${editing.key}` : t('Add Variable')}
        open={modalOpen}
        onOk={handleSave}
        onCancel={() => setModalOpen(false)}
        confirmLoading={saving}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="key" label={t('Key')} rules={[{ required: true }]}>
            <Input placeholder="e.g. API_BASE_URL" />
          </Form.Item>
          <Form.Item name="value" label={t('Value')} rules={[{ required: true }]}>
            <Input.TextArea rows={3} placeholder="Variable value" />
          </Form.Item>
          <Form.Item name="type" label={t('Type')}>
            <Select options={[{ label: 'string', value: 'string' }]} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
