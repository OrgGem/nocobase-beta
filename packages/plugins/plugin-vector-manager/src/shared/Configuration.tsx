/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Form, Input, Popconfirm, Space, Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { Api, unwrap } from './types';

interface Connection {
  url: string;
  revision: number;
  source: string;
  hasToken: boolean;
  allowedOrigins: string[];
}
interface Revision {
  request_id: string;
  actor: string;
  operation: string;
  status: string;
  created_at: string;
}
interface ConfigurationState {
  yaml: string;
  hash: string;
  history: Revision[];
  recoveryRequired: boolean;
}

export function Configuration({ api }: { api: Api }) {
  const { t } = useTranslation('plugin-vector-manager');
  const { message } = App.useApp();
  const [form] = Form.useForm<{ url: string; password?: string }>();
  const [connection, setConnection] = useState<Connection>();
  const [config, setConfig] = useState<ConfigurationState>();
  const [yaml, setYaml] = useState('');
  const [validated, setValidated] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const loadConfig = useCallback(async () => {
    const value = unwrap<ConfigurationState>(await api.request({ url: 'vectorManager:config', method: 'get' }));
    setConfig(value);
    setYaml(value.yaml);
    setValidated(undefined);
  }, [api]);
  const load = useCallback(async () => {
    setBusy(true);
    const results = await Promise.allSettled([
      api.request({ url: 'vectorManager:connection', method: 'get' }),
      loadConfig(),
    ]);
    if (results[0].status === 'fulfilled') {
      const value = unwrap<Connection>(results[0].value);
      setConnection(value);
      form.setFieldsValue({ url: value.url, password: '' });
    }
    setError(results.some((result) => result.status === 'rejected'));
    setBusy(false);
  }, [api, form, loadConfig]);
  useEffect(() => {
    load();
  }, [load]);

  async function connect(save: boolean) {
    let values: { url: string; password?: string };
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setBusy(true);
    try {
      const response = await api.request({
        url: `vectorManager:${save ? 'saveConnection' : 'testConnection'}`,
        method: 'post',
        data: { ...values, revision: connection?.revision ?? 0 },
      });
      if (save) {
        setConnection(unwrap<Connection>(response));
        form.setFieldValue('password', '');
        setConfig(undefined);
        setYaml('');
        message.success(t('Connection saved'));
        try {
          await loadConfig();
          setError(false);
        } catch {
          setError(true);
        }
      } else {
        const result = unwrap<{ vectorHealthy: boolean }>(response);
        message.success(t(result.vectorHealthy ? 'Connection verified' : 'Controller connected; Vector is unhealthy'));
      }
    } catch {
      message.error(t('Connection failed; check allowed origin, token and revision'));
    } finally {
      setBusy(false);
    }
  }

  async function validate() {
    setBusy(true);
    setValidated(undefined);
    try {
      await api.request({ url: 'vectorManager:validateConfig', method: 'post', data: { yaml } });
      setValidated(yaml);
      message.success(t('Configuration validated'));
    } catch {
      message.error(t('Validation failed; check YAML, protected fields and Vector status'));
    } finally {
      setBusy(false);
    }
  }

  async function apply(revision?: string) {
    if (!config) return;
    setBusy(true);
    try {
      const result = unwrap<{ status: string }>(
        await api.request({
          url: `vectorManager:${revision ? 'rollbackConfig' : 'applyConfig'}`,
          method: 'post',
          data: { yaml: revision ? undefined : yaml, revision, baseHash: config.hash, requestId: crypto.randomUUID() },
        }),
      );
      if (result.status === 'applied') message.success(t('Configuration applied'));
      else
        message.error(
          t(
            result.status === 'rolled_back'
              ? 'Apply failed; previous configuration restored'
              : 'Recovery required; inspect Vector before retrying',
          ),
        );
      await loadConfig();
      setError(false);
    } catch {
      // Preserve the draft and base hash. A timeout does not prove the controller failed to apply it.
      message.error(t('Result uncertain or revision conflict; reload and inspect history before retrying'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Space direction="vertical" size="middle" style={{ padding: 24, width: '100%' }}>
      <Typography.Title level={3}>{t('Configuration')}</Typography.Title>
      {error && (
        <Alert
          type="warning"
          showIcon
          message={t('Unable to load configuration')}
          description={t('Connection can be repaired even when Vector is unavailable')}
        />
      )}
      <Card title={t('Controller connection')}>
        <Form form={form} layout="vertical" disabled={busy}>
          <Form.Item
            name="url"
            label={t('Controller URL')}
            rules={[{ required: true, message: t('Controller URL is required') }]}
          >
            <Input placeholder="http://vector-controller:8790" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="password"
            label={t('Management token')}
            extra={t(
              connection?.hasToken
                ? 'Leave blank to keep the saved token for the same origin'
                : 'Enter a token of at least 32 characters',
            )}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Typography.Paragraph type="secondary">
            {t('Allowed origins')}: {connection?.allowedOrigins.join(', ') || '—'}
          </Typography.Paragraph>
          <Typography.Paragraph type="secondary">{t('Connection scope help')}</Typography.Paragraph>
          <Space wrap>
            <Button disabled={busy || !connection} onClick={() => connect(false)}>
              {t('Test connection')}
            </Button>
            <Popconfirm title={t('Save connection and reload YAML?')} onConfirm={() => connect(true)}>
              <Button type="primary" disabled={busy || !connection}>
                {t('Save connection')}
              </Button>
            </Popconfirm>
          </Space>
        </Form>
      </Card>
      <Card title={t('Vector YAML')}>
        <Space direction="vertical" style={{ width: '100%' }}>
          <Alert type="info" showIcon message={t('Editable YAML scope')} description={t('YAML scope help')} />
          {config?.recoveryRequired && (
            <Alert
              type="error"
              showIcon
              message={t('Recovery required; inspect Vector before retrying')}
              description={t('Recovery help')}
            />
          )}
          <label htmlFor="vector-manager-yaml">{t('Vector YAML')}</label>
          <Input.TextArea
            id="vector-manager-yaml"
            aria-label={t('Vector YAML')}
            value={yaml}
            rows={22}
            disabled={busy || !config}
            onChange={(event) => {
              setYaml(event.target.value);
              setValidated(undefined);
            }}
            spellCheck={false}
            style={{ fontFamily: 'monospace' }}
          />
          <Space wrap>
            <Popconfirm title={t('Reload and discard unsaved changes?')} onConfirm={load}>
              <Button disabled={busy}>{t('Reload configuration')}</Button>
            </Popconfirm>
            <Button onClick={validate} disabled={busy || !config}>
              {t('Validate YAML')}
            </Button>
            <Popconfirm title={t('Apply configuration and restart Vector?')} onConfirm={() => apply()}>
              <Button type="primary" disabled={busy || !config || validated !== yaml}>
                {t('Apply configuration')}
              </Button>
            </Popconfirm>
          </Space>
          <Typography.Text type="secondary">{t('Validation help')}</Typography.Text>
        </Space>
      </Card>
      <Card title={t('Configuration history')}>
        <Table<Revision>
          rowKey="request_id"
          dataSource={config?.history || []}
          loading={busy}
          scroll={{ x: 800 }}
          pagination={{ pageSize: 10 }}
          columns={[
            { title: t('Time'), dataIndex: 'created_at', render: (value: string) => new Date(value).toLocaleString() },
            { title: t('Actor'), dataIndex: 'actor' },
            { title: t('Operation'), dataIndex: 'operation', render: (value: string) => t(value) },
            { title: t('Status'), dataIndex: 'status', render: (value: string) => <Tag>{t(value)}</Tag> },
            {
              title: t('Actions'),
              render: (_, row) => (
                <Popconfirm
                  title={t('Restore this revision and restart Vector?')}
                  onConfirm={() => apply(row.request_id)}
                >
                  <Button disabled={busy || !['applied', 'recovered'].includes(row.status)}>
                    {t('Restore revision')}
                  </Button>
                </Popconfirm>
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
