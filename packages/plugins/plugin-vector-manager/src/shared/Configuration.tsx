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
import { Api, ConfigRevisionRow, ConfigurationState, ConnectionState, unwrap } from './types';

function triggerDownload(filename: string, content: string) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }
  const blob = new Blob([content], { type: 'application/x-yaml;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}

export function Configuration({ api }: { api: Api }) {
  const { t } = useTranslation('plugin-vector-manager');
  const { message } = App.useApp();
  const [form] = Form.useForm<{ apiUrl: string; metricsUrl: string; ingestToken?: string }>();
  const [connection, setConnection] = useState<ConnectionState>();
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
      const value = unwrap<ConnectionState>(results[0].value);
      setConnection(value);
      form.setFieldsValue({
        apiUrl: value.apiUrl,
        metricsUrl: value.metricsUrl,
        ingestToken: '',
      });
    }
    setError(results.some((result) => result.status === 'rejected'));
    setBusy(false);
  }, [api, form, loadConfig]);

  useEffect(() => {
    load();
  }, [load]);

  async function connect(save: boolean) {
    let values: { apiUrl: string; metricsUrl: string; ingestToken?: string };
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
        data: save
          ? { ...values, revision: connection?.revision ?? 0, requestId: crypto.randomUUID() }
          : { apiUrl: values.apiUrl, metricsUrl: values.metricsUrl },
      });
      if (save) {
        const saved = unwrap<ConnectionState & { vectorHealthy?: boolean }>(response);
        setConnection(saved);
        form.setFieldValue('ingestToken', '');
        message.success(t('Connection saved'));
      } else {
        const result = unwrap<{ vectorHealthy: boolean; metricsAvailable: boolean }>(response);
        if (result.vectorHealthy && result.metricsAvailable) {
          message.success(t('Connection verified'));
        } else if (result.vectorHealthy) {
          message.warning(t('Health verified; metrics endpoint unavailable'));
        } else {
          message.warning(t('Endpoint reached; Vector health reported unhealthy'));
        }
      }
    } catch {
      message.error(t('Connection failed; check URLs, NocoBase variables, ingest token and revision'));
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
      message.success(t('YAML syntax validated'));
    } catch {
      message.error(t('Validation failed; check YAML syntax and remove literal secrets'));
    } finally {
      setBusy(false);
    }
  }

  async function saveOrRestore(targetRequestId?: string) {
    if (!config) return;
    setBusy(true);
    try {
      await api.request({
        url: `vectorManager:${targetRequestId ? 'restoreConfig' : 'saveConfig'}`,
        method: 'post',
        data: targetRequestId
          ? {
              targetRequestId,
              expectedRevision: config.revision,
              requestId: crypto.randomUUID(),
            }
          : {
              yaml,
              expectedRevision: config.revision,
              requestId: crypto.randomUUID(),
            },
      });
      message.success(t(targetRequestId ? 'Revision restored as new saved version' : 'YAML version saved'));
      await loadConfig();
      setError(false);
    } catch {
      message.error(t('Save failed or revision conflict; reload before saving again'));
    } finally {
      setBusy(false);
    }
  }

  async function exportYaml(requestId?: string) {
    setBusy(true);
    try {
      const exported = unwrap<{ filename: string; yaml: string }>(
        await api.request({
          url: 'vectorManager:exportConfig',
          method: 'get',
          params: requestId ? { requestId } : undefined,
        }),
      );
      triggerDownload(exported.filename, exported.yaml);
      message.success(t('Configuration exported'));
    } catch {
      message.error(t('Unable to export YAML version'));
    } finally {
      setBusy(false);
    }
  }

  const statusTag = (status: string) => (
    <Tag color={status === 'saved' ? 'blue' : status === 'draft' ? 'default' : 'gold'}>{t(status)}</Tag>
  );

  return (
    <Space direction="vertical" size="middle" style={{ padding: 24, width: '100%' }}>
      <Typography.Title level={3}>{t('Configuration')}</Typography.Title>
      {error && (
        <Alert
          type="warning"
          showIcon
          message={t('Unable to load configuration')}
          description={t('Check permissions or reload configuration state')}
        />
      )}

      <Card title={t('Vector connection')}>
        <Form form={form} layout="vertical" disabled={busy}>
          <Form.Item
            name="apiUrl"
            label={t('Vector API URL')}
            rules={[{ required: true, message: t('Vector API URL is required') }]}
          >
            <Input placeholder="http://vector:8686/health" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="metricsUrl"
            label={t('Vector Metrics URL')}
            rules={[{ required: true, message: t('Vector Metrics URL is required') }]}
          >
            <Input placeholder="http://vector:9598/metrics" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="ingestToken"
            label={t('Ingest token')}
            extra={t(
              connection?.hasIngestToken
                ? 'Leave blank to keep the current ingest token'
                : 'Enter an ingest token of at least 32 characters',
            )}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Typography.Paragraph type="secondary">
            {t('Ingest endpoint')}: <code>{connection?.ingestEndpoint || '/api/vectorManager:ingestLogs'}</code>
          </Typography.Paragraph>
          <Typography.Paragraph type="secondary">
            {t('NocoBase variables ($env)')}:{' '}
            <code>
              {(
                connection?.envVariables || [
                  'VECTOR_API_URL',
                  'VECTOR_METRICS_URL',
                  'VECTOR_INGEST_TOKEN',
                  'VECTOR_RETENTION_DAYS',
                ]
              ).join(', ')}
            </code>
          </Typography.Paragraph>
          <Typography.Paragraph type="secondary">{t('Direct connection help')}</Typography.Paragraph>
          <Space wrap>
            <Button disabled={busy || !connection} onClick={() => connect(false)}>
              {t('Test connection')}
            </Button>
            <Popconfirm title={t('Save Vector connection settings?')} onConfirm={() => connect(true)}>
              <Button type="primary" disabled={busy || !connection}>
                {t('Save connection')}
              </Button>
            </Popconfirm>
          </Space>
        </Form>
      </Card>

      <Card
        title={
          <Space>
            <span>{t('Vector YAML')}</span>
            {config && statusTag(config.status)}
            {config && config.revision > 0 && (
              <Typography.Text type="secondary">{`r${config.revision}`}</Typography.Text>
            )}
          </Space>
        }
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            message={t('Saved YAML does not auto-reload Vector')}
            description={t('YAML offline workflow help')}
          />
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
            <Popconfirm title={t('Reload and discard unsaved changes?')} onConfirm={loadConfig}>
              <Button disabled={busy || !config}>{t('Reload configuration')}</Button>
            </Popconfirm>
            <Button onClick={validate} disabled={busy || !config}>
              {t('Validate YAML')}
            </Button>
            <Popconfirm title={t('Save new YAML version?')} onConfirm={() => saveOrRestore()}>
              <Button type="primary" disabled={busy || !config || validated !== yaml}>
                {t('Save version')}
              </Button>
            </Popconfirm>
            <Button onClick={() => exportYaml()} disabled={busy || !config}>
              {t('Export YAML')}
            </Button>
          </Space>
          <Typography.Text type="secondary">{t('Syntax validation help')}</Typography.Text>
        </Space>
      </Card>

      <Card title={t('Configuration history')}>
        <Table<ConfigRevisionRow>
          rowKey="request_id"
          dataSource={config?.history || []}
          loading={busy}
          scroll={{ x: 860 }}
          pagination={{ pageSize: 10 }}
          columns={[
            { title: t('Revision'), dataIndex: 'revision', width: 90, render: (val: number) => `r${val}` },
            { title: t('Time'), dataIndex: 'created_at', render: (value: string) => new Date(value).toLocaleString() },
            { title: t('Actor'), dataIndex: 'actor' },
            { title: t('Operation'), dataIndex: 'operation', render: (value: string) => t(value) },
            { title: t('Status'), dataIndex: 'status', render: (value: string) => statusTag(value) },
            {
              title: t('Actions'),
              render: (_, row) => (
                <Space>
                  <Button size="small" disabled={busy} onClick={() => exportYaml(row.request_id)}>
                    {t('Export YAML')}
                  </Button>
                  <Popconfirm
                    title={t('Create a new saved version from this revision?')}
                    onConfirm={() => saveOrRestore(row.request_id)}
                  >
                    <Button size="small" disabled={busy}>
                      {t('Restore revision')}
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );
}
