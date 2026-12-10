// SPDX-License-Identifier: Apache-2.0

import React, { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import {
  Table,
  Tag,
  Typography,
  Button,
  Space,
  Modal,
  Form,
  Input,
  InputNumber,
  Select,
  Switch,
  Popconfirm,
  Alert,
  Segmented,
  Spin,
  message,
} from 'antd';
import {
  ReloadOutlined,
  PlusOutlined,
  DeleteOutlined,
  EditOutlined,
  KeyOutlined,
  FormOutlined,
  CodeOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { isAbortError, runN8nSequentialRequest, useN8nRequest } from '../hooks/useN8nRequest';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { getApiErrorMessage, unwrapListPayload } from './utils';

interface CredentialItem {
  id: string;
  name: string;
  type: string;
  createdAt?: string;
  updatedAt?: string;
}

interface CredTypeItem {
  name: string;
  displayName?: string;
}

interface CredNodeRef {
  credentials?: Record<string, { id?: string; name?: string }>;
}

interface WorkflowRefItem {
  id: string;
  name: string;
  nodes?: CredNodeRef[];
}

interface JsonSchemaProperty {
  type?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  format?: string;
}

interface CredentialJsonSchema {
  type?: string;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

function isSensitiveField(key: string, prop: JsonSchemaProperty): boolean {
  if (prop.format === 'password') return true;
  return /(password|secret|token|apikey|api_key|passphrase|privatekey|value|auth)/i.test(key);
}

function humanizeFieldKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export const CredentialManager: React.FC<{ active?: boolean }> = ({ active = true }) => {
  const api = useApp().apiClient;
  const { instanceId, currentInstance, setInspectWorkflowId, setActiveTab } = useCurrentInstance();
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;

  const { data, loading, error, refresh } = useN8nRequest('n8nCredentials', 'list', {}, { enabled: active });
  const { data: typesData } = useN8nRequest('n8nCredentials', 'listTypes', {}, { enabled: active });
  const { data: workflowsData } = useN8nRequest('n8nWorkflows', 'list', {}, { enabled: active });

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CredentialItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [inputMode, setInputMode] = useState<'form' | 'json'>('form');
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [schema, setSchema] = useState<CredentialJsonSchema | null>(null);
  const [form] = Form.useForm();

  const selectedType = Form.useWatch('type', form) as string | undefined;

  const credentials = useMemo(() => unwrapListPayload<CredentialItem>(data), [data]);
  const credTypes = useMemo(() => unwrapListPayload<CredTypeItem>(typesData), [typesData]);
  const workflows = useMemo(() => unwrapListPayload<WorkflowRefItem>(workflowsData), [workflowsData]);

  const credUsageMap = useMemo(() => {
    const map = new Map<string, { id: string; name: string }[]>();
    for (const wf of workflows) {
      if (!Array.isArray(wf.nodes)) continue;
      for (const node of wf.nodes) {
        if (!node.credentials) continue;
        for (const credRef of Object.values(node.credentials)) {
          if (credRef?.id) {
            const list = map.get(credRef.id) || [];
            if (!list.some((w) => w.id === wf.id)) {
              list.push({ id: wf.id, name: wf.name });
              map.set(credRef.id, list);
            }
          }
        }
      }
    }
    return map;
  }, [workflows]);

  const loadSchema = useCallback(
    async (typeName: string) => {
      if (!instanceId || !typeName) {
        setSchema(null);
        setSchemaError(null);
        return;
      }
      setSchemaLoading(true);
      setSchemaError(null);
      try {
        const res = await runN8nSequentialRequest(
          api,
          JSON.stringify([instanceId, 'n8nCredentials', 'schema', typeName]),
          (signal) =>
            api.request({
              url: 'n8nCredentials:schema',
              params: { instanceId, filterByTk: typeName },
              signal,
            }),
          { maxErrorAttempts: 1 },
        );
        const payload = (res?.data?.data ?? res?.data ?? null) as CredentialJsonSchema | null;
        setSchema(payload);
        const editableKeys = Object.entries(payload?.properties || {}).filter(([, p]) => p.type !== 'notice');
        if (editableKeys.length > 0 && !editing) {
          setInputMode('form');
          const defaults: Record<string, unknown> = {};
          for (const [k, prop] of editableKeys) {
            if (prop.default !== undefined) {
              defaults[k] = prop.default;
            }
          }
          form.setFieldValue('schemaData', defaults);
        } else if (editableKeys.length === 0) {
          setInputMode('json');
        }
      } catch (err: unknown) {
        if (!isAbortError(err)) {
          setSchema(null);
          setSchemaError(getApiErrorMessage(err, tRef.current('Schema unavailable; use Raw JSON')));
          setInputMode('json');
        }
      } finally {
        setSchemaLoading(false);
      }
    },
    [api, instanceId, editing, form],
  );

  useEffect(() => {
    if (modalOpen && selectedType && !editing) {
      loadSchema(selectedType);
    }
  }, [modalOpen, selectedType, editing, loadSchema]);

  const openCreate = () => {
    setEditing(null);
    setSchema(null);
    setSchemaError(null);
    setInputMode('form');
    form.resetFields();
    form.setFieldsValue({ dataJson: '{}', schemaData: {} });
    setModalOpen(true);
  };

  const openEdit = (record: CredentialItem) => {
    setEditing(record);
    setSchema(null);
    setSchemaError(null);
    setInputMode('json');
    form.setFieldsValue({
      name: record.name,
      type: record.type,
      dataJson: '{}',
      schemaData: {},
    });
    setModalOpen(true);
    if (record.type) {
      loadSchema(record.type);
    }
  };

  const handleSave = useCallback(async () => {
    if (!instanceId) return;
    try {
      const values = await form.validateFields();
      let parsedData: Record<string, unknown> = {};

      if (inputMode === 'form' && schema?.properties) {
        const rawSchemaData = (values.schemaData || {}) as Record<string, unknown>;
        for (const [key, prop] of Object.entries(schema.properties)) {
          if (prop.type === 'notice') continue;
          const val = rawSchemaData[key];
          if (val !== undefined && val !== '') {
            parsedData[key] = val;
          }
        }
      } else {
        try {
          parsedData = JSON.parse(String(values.dataJson || '{}')) as Record<string, unknown>;
        } catch {
          message.error(t('Invalid JSON format in credential data'));
          return;
        }
      }

      setSaving(true);
      if (editing) {
        await api.request({
          url: 'n8nCredentials:update',
          method: 'post',
          params: { instanceId, filterByTk: editing.id },
          data: { values: { name: values.name, type: values.type, data: parsedData } },
        });
        message.success(t('Credential updated'));
      } else {
        await api.request({
          url: 'n8nCredentials:create',
          method: 'post',
          params: { instanceId },
          data: { values: { name: values.name, type: values.type, data: parsedData } },
        });
        message.success(t('Credential created'));
      }
      setModalOpen(false);
      await refresh({ force: true, resetErrorBudget: true });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'errorFields' in err) return;
      message.error(getApiErrorMessage(err, t('Failed to save credential')));
    } finally {
      setSaving(false);
    }
  }, [api, instanceId, form, editing, inputMode, schema, refresh, t]);

  const handleDelete = useCallback(
    async (id: string) => {
      if (!instanceId) return;
      try {
        await api.request({
          url: 'n8nCredentials:destroy',
          method: 'post',
          params: { instanceId, filterByTk: id },
        });
        message.success(t('Credential deleted'));
        await refresh({ force: true, resetErrorBudget: true });
      } catch (err: unknown) {
        message.error(getApiErrorMessage(err, t('Failed to delete credential')));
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

  const editableProperties = Object.entries(schema?.properties || {}).filter(([, prop]) => prop.type !== 'notice');
  const noticeProperties = Object.entries(schema?.properties || {}).filter(([, prop]) => prop.type === 'notice');
  const requiredSet = new Set(schema?.required || []);

  const columns = [
    {
      title: t('Name'),
      dataIndex: 'name',
      key: 'name',
      render: (text: string) => (
        <Space>
          <KeyOutlined />
          <Typography.Text strong>{text}</Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Type'),
      dataIndex: 'type',
      key: 'type',
      render: (type: string) => <Tag color="blue">{type}</Tag>,
    },
    {
      title: t('Used In Workflows'),
      key: 'usage',
      render: (_: unknown, record: CredentialItem) => {
        const usedIn = credUsageMap.get(record.id) || [];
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
      title: t('Updated At'),
      dataIndex: 'updatedAt',
      key: 'updatedAt',
      width: 180,
      render: (d: string) => (d ? new Date(d).toLocaleString() : '-'),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 140,
      render: (_: unknown, record: CredentialItem) => (
        <Space size={4}>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(record)} />
          <Popconfirm title={t('Delete this credential?')} onConfirm={() => handleDelete(record.id)}>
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
          message={t('n8n Community Edition API note')}
          description={t(
            'n8n Community Edition does not expose GET /credentials listing, but creating new credentials via schema-guided form or raw JSON is supported.',
          )}
        />
      )}

      {error && (
        <Alert
          type="error"
          message={t('Failed to load credentials')}
          description={error.message}
          showIcon
          style={{ marginBottom: 16 }}
        />
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {t('Credentials')} ({credentials.length})
        </Typography.Title>
        <Space>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('Add Credential')}
          </Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={refresh} loading={loading}>
            {t('Refresh')}
          </Button>
        </Space>
      </div>

      <Table
        dataSource={credentials}
        columns={columns}
        rowKey="id"
        loading={loading}
        size="middle"
        pagination={{ pageSize: 20, showSizeChanger: true }}
        locale={{ emptyText: t('No credentials returned by this n8n instance') }}
      />

      <Modal
        title={editing ? `${t('Edit Credential')}: ${editing.name}` : t('Add Credential')}
        open={modalOpen}
        onOk={handleSave}
        onCancel={() => setModalOpen(false)}
        confirmLoading={saving}
        width={620}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label={t('Name')} rules={[{ required: true }]}>
            <Input placeholder="e.g. Production Slack Bot" />
          </Form.Item>
          <Form.Item name="type" label={t('Credential Type')} rules={[{ required: true }]}>
            <Select
              showSearch
              disabled={!!editing}
              placeholder={t('Select credential type (e.g. httpHeaderAuth, slackApi)')}
              options={credTypes.map((ct) => ({
                label: ct.displayName ? `${ct.displayName} (${ct.name})` : ct.name,
                value: ct.name,
              }))}
              filterOption={(input, option) =>
                (option?.label as string)?.toLowerCase().includes(input.toLowerCase()) ||
                (option?.value as string)?.toLowerCase().includes(input.toLowerCase())
              }
            />
          </Form.Item>

          {selectedType && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Segmented
                size="small"
                value={inputMode}
                onChange={(v) => setInputMode(v as 'form' | 'json')}
                options={[
                  {
                    label: (
                      <Space size={4}>
                        <FormOutlined />
                        <span>{t('Guided Form')}</span>
                      </Space>
                    ),
                    value: 'form',
                    disabled: editableProperties.length === 0,
                  },
                  {
                    label: (
                      <Space size={4}>
                        <CodeOutlined />
                        <span>{t('Raw JSON')}</span>
                      </Space>
                    ),
                    value: 'json',
                  },
                ]}
              />
              {schemaLoading && <Spin size="small" />}
            </div>
          )}

          {schemaError && <Alert type="warning" showIcon message={schemaError} style={{ marginBottom: 12 }} />}

          {noticeProperties.map(([k, prop]) => (
            <Alert
              key={k}
              type="info"
              showIcon
              message={prop.description || humanizeFieldKey(k)}
              style={{ marginBottom: 12 }}
            />
          ))}

          {inputMode === 'form' && editableProperties.length > 0 ? (
            editableProperties.map(([key, prop]) => {
              const required = requiredSet.has(key);
              const label = humanizeFieldKey(key);
              const rules = required ? [{ required: true, message: `${label} ${t('is required')}` }] : undefined;

              if (prop.type === 'boolean') {
                return (
                  <Form.Item
                    key={key}
                    name={['schemaData', key]}
                    label={label}
                    tooltip={prop.description}
                    valuePropName="checked"
                  >
                    <Switch />
                  </Form.Item>
                );
              }
              if (Array.isArray(prop.enum) && prop.enum.length > 0) {
                return (
                  <Form.Item
                    key={key}
                    name={['schemaData', key]}
                    label={label}
                    tooltip={prop.description}
                    rules={rules}
                  >
                    <Select options={prop.enum.map((val) => ({ label: String(val), value: val }))} />
                  </Form.Item>
                );
              }
              if (prop.type === 'number' || prop.type === 'integer') {
                return (
                  <Form.Item
                    key={key}
                    name={['schemaData', key]}
                    label={label}
                    tooltip={prop.description}
                    rules={rules}
                  >
                    <InputNumber style={{ width: '100%' }} />
                  </Form.Item>
                );
              }
              return (
                <Form.Item key={key} name={['schemaData', key]} label={label} tooltip={prop.description} rules={rules}>
                  {isSensitiveField(key, prop) ? (
                    <Input.Password placeholder={prop.description || key} autoComplete="new-password" />
                  ) : (
                    <Input placeholder={prop.description || key} />
                  )}
                </Form.Item>
              );
            })
          ) : (
            <Form.Item
              name="dataJson"
              label={t('Credential Data (JSON)')}
              tooltip={
                editing
                  ? t('Provide only fields to overwrite; existing secret fields stay untouched unless included.')
                  : t('JSON payload matching the selected credential type schema.')
              }
            >
              <Input.TextArea rows={5} style={{ fontFamily: 'monospace' }} placeholder='{"token": "..."}' />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </div>
  );
};
