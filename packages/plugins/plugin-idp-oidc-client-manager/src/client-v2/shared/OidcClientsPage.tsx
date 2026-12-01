// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, message, Modal, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { BookOutlined, DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import IntegrationGuide from './IntegrationGuide';
import type { GuideProviderInfo } from './IntegrationGuide';

type ApiResponse = { data?: { data?: unknown } };
export type ApiClientLike = {
  request(options: {
    url: string;
    method?: string;
    data?: unknown;
    params?: Record<string, unknown>;
  }): Promise<ApiResponse>;
};

export type ClientRecord = {
  id: string | number;
  name: string;
  clientId: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  scopes: string[];
  clientType: 'public' | 'confidential';
  provider?: 'builtin' | 'custom';
  allowDynamicLoopbackPort: boolean;
  tokenEndpointAuthMethod: 'none' | 'client_secret_basic' | 'client_secret_post';
  enabled: boolean;
};

type FormValues = {
  provider: 'builtin' | 'custom';
  clientType: 'public' | 'confidential';
  tokenEndpointAuthMethod: 'none' | 'client_secret_basic' | 'client_secret_post';
  name: string;
  clientId: string;
  redirectUrisText: string;
  postLogoutRedirectUrisText?: string;
  scopes: string[];
  allowDynamicLoopbackPort: boolean;
  enabled: boolean;
};

type Props = { api: ApiClientLike; t: (key: string) => string };

function readPayload(response: ApiResponse): unknown {
  return response.data?.data;
}

function isClientRecord(value: unknown): value is ClientRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<ClientRecord>;
  return (
    (typeof record.id === 'number' || typeof record.id === 'string') &&
    typeof record.clientId === 'string' &&
    ['public', 'confidential'].includes(record.clientType) &&
    Array.isArray(record.redirectUris)
  );
}

function lines(value?: string) {
  return (value || '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function OidcClientsPage({ api, t }: Props) {
  const [form] = Form.useForm<FormValues>();
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<ClientRecord | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [guideClient, setGuideClient] = useState<ClientRecord | null>(null);
  const [providerInfo, setProviderInfo] = useState<GuideProviderInfo>({});
  const [secret, setSecret] = useState<string>();
  const [saving, setSaving] = useState(false);
  const selectedProvider = Form.useWatch('provider', form) || 'builtin';
  const selectedType = Form.useWatch('clientType', form) || 'public';
  const activeProvider = providerInfo.providers?.[selectedProvider] || providerInfo;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [clientResponse, providerResponse] = await Promise.all([
        api.request({ url: 'oidcClientManager:list' }),
        api.request({ url: 'oidcClientManager:providerInfo' }),
      ]);
      const payload = readPayload(clientResponse);
      setClients(Array.isArray(payload) ? payload.filter(isClientRecord) : []);
      const info = readPayload(providerResponse);
      setProviderInfo(info && typeof info === 'object' ? (info as GuideProviderInfo) : {});
    } catch {
      message.error(t('Failed to load OIDC applications'));
    } finally {
      setLoading(false);
    }
  }, [api, t]);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({
      name: '',
      provider: providerInfo.defaultProvider || 'builtin',
      clientType: 'public',
      tokenEndpointAuthMethod: 'none',
      clientId: '',
      redirectUrisText: '',
      postLogoutRedirectUrisText: '',
      scopes: ['openid', 'profile', 'email'],
      allowDynamicLoopbackPort: false,
      enabled: true,
    });
    setFormOpen(true);
  };

  const openEdit = (record: ClientRecord) => {
    setEditing(record);
    form.setFieldsValue({
      name: record.name,
      provider: record.provider || 'builtin',
      clientType: record.clientType,
      tokenEndpointAuthMethod:
        record.clientType === 'public'
          ? 'none'
          : record.tokenEndpointAuthMethod === 'client_secret_post'
            ? 'client_secret_post'
            : 'client_secret_basic',
      clientId: record.clientId,
      redirectUrisText: record.redirectUris.join('\n'),
      postLogoutRedirectUrisText: record.postLogoutRedirectUris.join('\n'),
      scopes: record.scopes,
      allowDynamicLoopbackPort: record.allowDynamicLoopbackPort,
      enabled: record.enabled,
    });
    setFormOpen(true);
  };

  const save = async () => {
    const values = await form.validateFields();
    const data = {
      name: values.name,
      clientId: values.clientId,
      redirectUris: lines(values.redirectUrisText),
      postLogoutRedirectUris: lines(values.postLogoutRedirectUrisText),
      scopes: values.scopes,
      provider: values.provider,
      clientType: values.clientType,
      allowDynamicLoopbackPort: values.allowDynamicLoopbackPort,
      tokenEndpointAuthMethod:
        values.clientType === 'public' ? 'none' : values.tokenEndpointAuthMethod || 'client_secret_basic',
      enabled: values.enabled,
    };
    setSaving(true);
    try {
      const response = await api.request({
        url: editing ? `oidcClientManager:update/${editing.id}` : 'oidcClientManager:create',
        method: 'post',
        data,
      });
      const result = readPayload(response) as { clientSecret?: string } | undefined;
      if (result?.clientSecret) setSecret(result.clientSecret);
      setFormOpen(false);
      message.success(t(editing ? 'OIDC application updated' : 'OIDC application created'));
      await load();
    } catch {
      message.error(t('Failed to save OIDC application'));
    } finally {
      setSaving(false);
    }
  };

  const resetSecret = (record: ClientRecord) =>
    Modal.confirm({
      title: t('Reset client secret?'),
      content: t('The current secret will stop working immediately.'),
      onOk: async () => {
        const response = await api.request({ url: `oidcClientManager:resetSecret/${record.id}`, method: 'post' });
        const result = readPayload(response) as { clientSecret?: string };
        setSecret(result.clientSecret);
      },
    });

  const remove = (record: ClientRecord) =>
    Modal.confirm({
      title: t('Delete OIDC application?'),
      content: record.name,
      okButtonProps: { danger: true },
      onOk: async () => {
        await api.request({ url: `oidcClientManager:destroy/${record.id}`, method: 'post' });
        message.success(t('OIDC application deleted'));
        await load();
      },
    });

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card title={t('Provider information')}>
        <Typography.Text type="secondary">{t('Issuer')}</Typography.Text>
        <Typography.Paragraph copyable>{providerInfo.issuer || '-'}</Typography.Paragraph>
        <Typography.Text type="secondary">{t('Discovery URL')}</Typography.Text>
        <Typography.Paragraph copyable>{providerInfo.discoveryUrl || '-'}</Typography.Paragraph>
        <Typography.Text type="secondary">{t('Supported scopes')}</Typography.Text>
        <Typography.Paragraph>
          {(providerInfo.supportedScopes || []).map((scope) => (
            <Tag key={scope}>{scope}</Tag>
          ))}
        </Typography.Paragraph>
      </Card>
      <Card
        title={t('OIDC applications')}
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('Add application')}
          </Button>
        }
      >
        <Table<ClientRecord>
          rowKey="id"
          loading={loading}
          dataSource={clients}
          pagination={false}
          tableLayout="fixed"
          scroll={{ x: 1590 }}
          columns={[
            { title: t('Name'), dataIndex: 'name', width: 180 },
            {
              title: t('Client ID'),
              dataIndex: 'clientId',
              width: 220,
              render: (value: string) => <Typography.Text copyable>{value}</Typography.Text>,
            },
            {
              title: t('Callback URLs'),
              dataIndex: 'redirectUris',
              width: 280,
              render: (values: string[]) =>
                values.map((value) => (
                  <div key={value}>
                    <Typography.Text code>{value}</Typography.Text>
                  </div>
                )),
            },
            {
              title: t('Client type'),
              dataIndex: 'clientType',
              width: 130,
              render: (value: string) => t(value === 'confidential' ? 'Confidential' : 'Public'),
            },
            {
              title: t('Provider'),
              dataIndex: 'provider',
              width: 200,
              render: (value: string) => t(value === 'custom' ? 'Custom OIDC provider' : 'Built-in provider'),
            },
            {
              title: t('Status'),
              dataIndex: 'enabled',
              width: 100,
              render: (enabled: boolean) => (
                <Tag color={enabled ? 'green' : 'default'}>{t(enabled ? 'Enabled' : 'Disabled')}</Tag>
              ),
            },
            {
              title: t('Scopes'),
              dataIndex: 'scopes',
              width: 220,
              render: (values: string[]) => values.map((value) => <Tag key={value}>{value}</Tag>),
            },
            {
              title: t('Actions'),
              key: 'actions',
              fixed: 'right',
              width: 260,
              render: (_value, record) => (
                <Space>
                  <Button aria-label={t('Edit')} icon={<EditOutlined />} onClick={() => openEdit(record)} />
                  {record.clientType === 'confidential' && (
                    <Button onClick={() => resetSecret(record)}>{t('Reset secret')}</Button>
                  )}
                  <Button
                    aria-label={t('Integration guide')}
                    icon={<BookOutlined />}
                    onClick={() => setGuideClient(record)}
                  />
                  <Button danger aria-label={t('Delete')} icon={<DeleteOutlined />} onClick={() => remove(record)} />
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <Modal
        title={t(editing ? 'Edit OIDC application' : 'Add OIDC application')}
        open={formOpen}
        onOk={save}
        confirmLoading={saving}
        onCancel={() => setFormOpen(false)}
        destroyOnClose
      >
        <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item name="provider" label={t('Provider')} rules={[{ required: true }]}>
            <Select
              disabled={Boolean(editing)}
              options={Object.keys(providerInfo.providers || { builtin: {} }).map((value) => ({
                value,
                label: t(value === 'custom' ? 'Custom OIDC provider' : 'Built-in provider'),
              }))}
              onChange={() =>
                form.setFieldsValue({
                  clientType: 'public',
                  tokenEndpointAuthMethod: 'none',
                  allowDynamicLoopbackPort: false,
                  scopes: ['openid', 'profile', 'email'],
                })
              }
            />
          </Form.Item>
          <Form.Item name="name" label={t('Name')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="clientId" label={t('Client ID')} rules={[{ required: true }]}>
            <Input disabled={Boolean(editing)} />
          </Form.Item>
          <Form.Item name="clientType" label={t('Client type')}>
            <Select
              options={[
                { value: 'public', label: t('Public') },
                ...(selectedProvider === 'custom' ? [{ value: 'confidential', label: t('Confidential') }] : []),
              ]}
              onChange={(value) =>
                form.setFieldsValue({
                  allowDynamicLoopbackPort: false,
                  tokenEndpointAuthMethod: value === 'confidential' ? 'client_secret_basic' : 'none',
                })
              }
            />
          </Form.Item>
          <Form.Item
            name="redirectUrisText"
            label={t('Callback URLs')}
            extra={t('Enter one exact URL per line. HTTPS is required except for localhost.')}
            rules={[{ required: true }]}
          >
            <Input.TextArea rows={4} />
          </Form.Item>
          <Form.Item
            name="postLogoutRedirectUrisText"
            label={t('Post logout callback URLs')}
            extra={t('Enter one exact URL per line.')}
          >
            <Input.TextArea rows={3} />
          </Form.Item>
          {selectedType === 'confidential' ? (
            <Form.Item name="tokenEndpointAuthMethod" label={t('Token endpoint authentication')}>
              <Select
                options={['client_secret_basic', 'client_secret_post'].map((value) => ({ value, label: value }))}
              />
            </Form.Item>
          ) : (
            <Form.Item label={t('Token endpoint authentication')}>
              <Input value="none" disabled />
            </Form.Item>
          )}
          <Form.Item
            name="allowDynamicLoopbackPort"
            label={t('Allow dynamic loopback redirect port')}
            extra={t('The actual redirect URI may use any port, but its loopback host and path must match exactly.')}
            valuePropName="checked"
          >
            <Switch disabled={selectedType === 'confidential'} />
          </Form.Item>
          <Form.Item
            name="scopes"
            label={t('Allowed scopes')}
            extra={t('The application can only request scopes selected here.')}
            rules={[{ required: true }]}
          >
            <Select
              mode="multiple"
              options={(activeProvider.supportedScopes || ['openid', 'profile', 'email', 'offline_access', 'api']).map(
                (scope) => ({ value: scope, label: scope }),
              )}
            />
          </Form.Item>
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        open={Boolean(secret)}
        title={t('Client secret')}
        destroyOnClose
        closable={false}
        maskClosable={false}
        footer={
          <Button type="primary" onClick={() => setSecret(undefined)}>
            {t('I have saved the secret')}
          </Button>
        }
      >
        <Alert
          type="warning"
          showIcon
          message={t('This secret is shown only once. Store it in the application secret manager now.')}
        />
        <Typography.Paragraph copyable style={{ marginTop: 16 }}>
          {secret}
        </Typography.Paragraph>
      </Modal>
      <IntegrationGuide
        client={guideClient}
        provider={providerInfo.providers?.[guideClient?.provider || 'builtin'] || providerInfo}
        t={t}
        onClose={() => setGuideClient(null)}
      />
    </Space>
  );
}

export default OidcClientsPage;
