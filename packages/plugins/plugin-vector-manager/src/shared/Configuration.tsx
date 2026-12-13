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
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';
import {
  compilePipelineSpecToYaml,
  createDefaultPipelineSpec,
  generateAgentComposeSnippet,
  parseYamlToPipelineSpec,
  PipelineSpec,
} from './pipeline';
import { PipelineBuilder } from './PipelineBuilder';
import {
  Api,
  ConfigEditorMode,
  ConfigRevisionRow,
  ConfigurationState,
  ConnectionMode,
  ConnectionState,
  unwrap,
  unwrapList,
} from './types';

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

function generateHexToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

interface ConnectionFormFields {
  connectionId?: string;
  name?: string;
  environment?: string;
  mode?: ConnectionMode;
  retentionDays?: number;
  enabled?: boolean;
  apiUrl?: string;
  metricsUrl?: string;
  ingestToken?: string;
}

const DEFAULT_CONNECTION_ID = 'default';

function extractServerErrorDetail(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const response = (err as { response?: { data?: { errors?: Array<{ message?: unknown }>; message?: unknown } } })
    .response;
  const firstMsg = response?.data?.errors?.[0]?.message ?? response?.data?.message;
  if (typeof firstMsg === 'string' && firstMsg.trim()) return firstMsg.trim();
  return null;
}

export function Configuration({ api }: { api: Api }) {
  const { t } = useTranslation('plugin-vector-manager');
  const { message } = App.useApp();
  const [form] = Form.useForm<ConnectionFormFields>();
  const [newConnForm] = Form.useForm<ConnectionFormFields>();
  const [selectedConnectionId, setSelectedConnectionId] = useState<string>(DEFAULT_CONNECTION_ID);
  const [connections, setConnections] = useState<ConnectionState[]>([]);
  const [connection, setConnection] = useState<ConnectionState>();
  const [config, setConfig] = useState<ConfigurationState>();
  const [editorMode, setEditorMode] = useState<ConfigEditorMode>('raw');
  const [pipelineSpec, setPipelineSpec] = useState<PipelineSpec>(() => createDefaultPipelineSpec());
  const [compileError, setCompileError] = useState<string | null>(null);
  const [yaml, setYaml] = useState('');
  const [validated, setValidated] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [deployOpen, setDeployOpen] = useState(false);
  const [cloneSourceId, setCloneSourceId] = useState<string>();
  const [cloneOpen, setCloneOpen] = useState(false);
  const rawYamlSnapshotRef = useRef<string | null>(null);
  const builderTouchedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const watchedMode = Form.useWatch('mode', form) || connection?.mode || 'direct';

  const loadConfig = useCallback(
    async (connId = selectedConnectionId, expectedSeq?: number) => {
      const seq = expectedSeq ?? ++loadSeqRef.current;
      const response = await api.request(
        connId === DEFAULT_CONNECTION_ID
          ? { url: 'vectorManager:config', method: 'get' }
          : { url: 'vectorManager:config', method: 'get', params: { connectionId: connId } },
      );
      if (seq !== loadSeqRef.current) return;
      const value = unwrap<ConfigurationState>(response);
      rawYamlSnapshotRef.current = null;
      builderTouchedRef.current = false;
      setConfig(value);
      setYaml(value.yaml);
      if (value.configMode === 'builder' && value.pipelineSpec) {
        setEditorMode('builder');
        setPipelineSpec(value.pipelineSpec);
        setCompileError(null);
      } else {
        setEditorMode('raw');
        if (value.pipelineSpec) {
          setPipelineSpec(value.pipelineSpec);
        }
        setCompileError(null);
      }
      setValidated(undefined);
    },
    [api, selectedConnectionId],
  );

  const load = useCallback(
    async (connId = selectedConnectionId) => {
      const seq = ++loadSeqRef.current;
      setBusy(true);
      const results = await Promise.allSettled([
        api.request(
          connId === DEFAULT_CONNECTION_ID
            ? { url: 'vectorManager:connection', method: 'get' }
            : { url: 'vectorManager:connection', method: 'get', params: { connectionId: connId } },
        ),
        loadConfig(connId, seq),
        api.request({ url: 'vectorManager:connections', method: 'get' }),
      ]);
      if (seq !== loadSeqRef.current) return;
      if (results[0].status === 'fulfilled') {
        const value = unwrap<ConnectionState>(results[0].value);
        setConnection(value);
        form.setFieldsValue({
          name: value.name || (connId === DEFAULT_CONNECTION_ID ? 'Default Vector Agent' : connId),
          environment: value.environment || 'production',
          mode: value.mode || 'direct',
          retentionDays: value.retentionDays ?? 7,
          enabled: value.enabled !== false,
          apiUrl: value.apiUrl,
          metricsUrl: value.metricsUrl,
          ingestToken: '',
        });
        if (results[2].status === 'fulfilled') {
          const list = unwrapList<ConnectionState>(results[2].value).rows;
          setConnections(Array.isArray(list) && list.length > 0 ? list : [value]);
        } else {
          setConnections([value]);
        }
      }
      setError(results[0].status === 'rejected' || results[1].status === 'rejected');
      setBusy(false);
    },
    [api, form, loadConfig, selectedConnectionId],
  );

  useEffect(() => {
    load(selectedConnectionId);
    return () => {
      loadSeqRef.current += 1;
    };
  }, [load, selectedConnectionId]);

  function handleSpecChange(nextSpec: PipelineSpec) {
    builderTouchedRef.current = true;
    setPipelineSpec(nextSpec);
    setValidated(undefined);
    try {
      const compiled = compilePipelineSpecToYaml(nextSpec);
      setYaml(compiled);
      setCompileError(null);
    } catch (err) {
      setCompileError(err instanceof Error ? err.message : t('Invalid pipeline specification'));
    }
  }

  function handleModeSwitch(nextMode: ConfigEditorMode) {
    if (nextMode === editorMode) return;
    if (nextMode === 'builder') {
      if (!yaml.trim()) {
        const freshSpec = createDefaultPipelineSpec({
          nocobaseIngestUri:
            selectedConnectionId === DEFAULT_CONNECTION_ID
              ? 'http://haproxy/api/vectorManager:ingestLogs'
              : `http://haproxy/api/vectorManager:ingestLogs?connectionId=${encodeURIComponent(selectedConnectionId)}`,
          defaultEnvironment: connection?.environment || 'production',
        });
        rawYamlSnapshotRef.current = yaml;
        builderTouchedRef.current = true;
        setPipelineSpec(freshSpec);
        setYaml(compilePipelineSpecToYaml(freshSpec));
        setCompileError(null);
        setValidated(undefined);
        setEditorMode('builder');
        return;
      }
      try {
        const mappedSpec = parseYamlToPipelineSpec(yaml);
        const compiled = compilePipelineSpecToYaml(mappedSpec);
        rawYamlSnapshotRef.current = yaml;
        builderTouchedRef.current = false;
        setPipelineSpec(mappedSpec);
        if (compiled !== yaml) {
          setYaml(compiled);
          setValidated(undefined);
        }
        setCompileError(null);
        setEditorMode('builder');
      } catch (err) {
        const detail = extractServerErrorDetail(err);
        message.warning(
          detail || t('Cannot switch to Visual Builder; fix YAML syntax and ensure sources/sinks exist first'),
        );
      }
      return;
    }

    setEditorMode('raw');
    setCompileError(null);
    if (!builderTouchedRef.current && rawYamlSnapshotRef.current !== null && rawYamlSnapshotRef.current !== yaml) {
      setYaml(rawYamlSnapshotRef.current);
      setValidated(undefined);
    }
  }

  async function connect(save: boolean) {
    let values: ConnectionFormFields;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setBusy(true);
    try {
      const mode: ConnectionMode = values.mode === 'outbound' ? 'outbound' : 'direct';
      const testPayload: Record<string, unknown> =
        mode === 'outbound'
          ? { mode: 'outbound' }
          : { apiUrl: values.apiUrl || '', metricsUrl: values.metricsUrl || '' };

      const savePayload: Record<string, unknown> = {
        ...(selectedConnectionId !== DEFAULT_CONNECTION_ID ? { connectionId: selectedConnectionId } : {}),
        ...(values.name ? { name: values.name } : {}),
        ...(values.environment ? { environment: values.environment } : {}),
        ...(values.mode ? { mode } : {}),
        ...(values.retentionDays ? { retentionDays: values.retentionDays } : {}),
        ...(values.enabled !== undefined ? { enabled: values.enabled } : {}),
        apiUrl: values.apiUrl || '',
        metricsUrl: values.metricsUrl || '',
        ingestToken: values.ingestToken,
        revision: connection?.revision ?? 0,
        requestId: crypto.randomUUID(),
      };

      const response = await api.request({
        url: `vectorManager:${save ? 'saveConnection' : 'testConnection'}`,
        method: 'post',
        data: save ? savePayload : testPayload,
      });
      if (save) {
        const saved = unwrap<ConnectionState & { vectorHealthy?: boolean }>(response);
        setConnection(saved);
        form.setFieldValue('ingestToken', '');
        message.success(t('Connection saved'));
        await load(selectedConnectionId);
      } else {
        const result = unwrap<{ vectorHealthy: boolean; metricsAvailable: boolean }>(response);
        if (mode === 'outbound' || (result.vectorHealthy && result.metricsAvailable)) {
          message.success(t('Connection verified'));
        } else if (result.vectorHealthy) {
          message.warning(t('Health verified; metrics endpoint unavailable'));
        } else {
          message.warning(t('Endpoint reached; Vector health reported unhealthy'));
        }
      }
    } catch (err) {
      const detail = extractServerErrorDetail(err);
      message.error(detail || t('Connection failed; check URLs, NocoBase variables, ingest token and revision'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateConnection() {
    let values: ConnectionFormFields;
    try {
      values = await newConnForm.validateFields();
    } catch {
      return;
    }
    const newId = String(values.connectionId || '')
      .trim()
      .toLowerCase();
    setBusy(true);
    try {
      await api.request({
        url: 'vectorManager:saveConnection',
        method: 'post',
        data: {
          connectionId: newId,
          name: values.name?.trim() || newId,
          environment: values.environment?.trim().toLowerCase() || 'production',
          mode: values.mode || 'direct',
          retentionDays: values.retentionDays ?? 7,
          enabled: true,
          apiUrl: values.apiUrl || '',
          metricsUrl: values.metricsUrl || '',
          ingestToken: values.ingestToken || '',
          revision: 0,
          requestId: crypto.randomUUID(),
        },
      });
      message.success(t('Vector agent created'));
      setCreateOpen(false);
      newConnForm.resetFields();
      setSelectedConnectionId(newId);
    } catch {
      message.error(t('Unable to create Vector agent; check slug ID, URLs, and 32+ char token'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteConnection() {
    if (selectedConnectionId === DEFAULT_CONNECTION_ID) return;
    setBusy(true);
    try {
      await api.request({
        url: 'vectorManager:deleteConnection',
        method: 'post',
        data: { connectionId: selectedConnectionId, requestId: crypto.randomUUID() },
      });
      message.success(t('Vector agent deleted'));
      setSelectedConnectionId(DEFAULT_CONNECTION_ID);
    } catch {
      message.error(t('Unable to delete Vector agent'));
    } finally {
      setBusy(false);
    }
  }

  async function validate() {
    setBusy(true);
    setValidated(undefined);
    try {
      const payload: Record<string, unknown> =
        editorMode === 'builder' ? { configMode: 'builder', pipelineSpec, yaml } : { yaml };
      const res = await api.request({ url: 'vectorManager:validateConfig', method: 'post', data: payload });
      const body = unwrap<{ yaml?: string }>(res);
      const nextYaml = body?.yaml || yaml;
      if (body?.yaml) setYaml(body.yaml);
      setValidated(nextYaml);
      setCompileError(null);
      message.success(t('YAML syntax validated'));
    } catch (err) {
      const detail = extractServerErrorDetail(err);
      message.error(detail || t('Validation failed; check YAML syntax and remove literal secrets'));
    } finally {
      setBusy(false);
    }
  }

  async function saveOrRestore(options?: { targetRequestId?: string; publish?: boolean }) {
    if (!config) return;
    const targetRequestId = options?.targetRequestId;
    const publish = Boolean(options?.publish);
    setBusy(true);
    try {
      const connField = selectedConnectionId !== DEFAULT_CONNECTION_ID ? { connectionId: selectedConnectionId } : {};
      const publishField = publish ? { publish: true } : {};

      await api.request({
        url: `vectorManager:${targetRequestId ? 'restoreConfig' : 'saveConfig'}`,
        method: 'post',
        data: targetRequestId
          ? {
              ...connField,
              ...publishField,
              targetRequestId,
              expectedRevision: config.revision,
              requestId: crypto.randomUUID(),
            }
          : {
              ...connField,
              ...publishField,
              ...(editorMode === 'builder' ? { configMode: 'builder', pipelineSpec } : {}),
              yaml,
              expectedRevision: config.revision,
              requestId: crypto.randomUUID(),
            },
      });
      message.success(
        t(
          targetRequestId
            ? 'Revision restored as new saved version'
            : publish
              ? 'Configuration saved and published to Vector agent'
              : 'YAML version saved',
        ),
      );
      await load(selectedConnectionId);
      setError(false);
    } catch (err) {
      const detail = extractServerErrorDetail(err);
      message.error(detail || t('Save failed or revision conflict; reload before saving again'));
    } finally {
      setBusy(false);
    }
  }

  async function publishExisting(requestId?: string) {
    setBusy(true);
    try {
      await api.request({
        url: 'vectorManager:publishConfig',
        method: 'post',
        data: {
          connectionId: selectedConnectionId,
          ...(requestId ? { targetRequestId: requestId } : {}),
          requestId: crypto.randomUUID(),
        },
      });
      message.success(t('Revision published for Vector agent pull'));
      await load(selectedConnectionId);
    } catch (err) {
      message.error(extractServerErrorDetail(err) || t('Unable to publish revision'));
    } finally {
      setBusy(false);
    }
  }

  async function handleClonePipeline() {
    if (!cloneSourceId || !config) return;
    setBusy(true);
    try {
      await api.request({
        url: 'vectorManager:cloneConfig',
        method: 'post',
        data: {
          sourceConnectionId: cloneSourceId,
          targetConnectionId: selectedConnectionId,
          expectedRevision: config.revision,
          requestId: crypto.randomUUID(),
        },
      });
      message.success(t('Pipeline cloned to current Vector agent'));
      setCloneOpen(false);
      await load(selectedConnectionId);
    } catch (err) {
      message.error(extractServerErrorDetail(err) || t('Unable to clone pipeline'));
    } finally {
      setBusy(false);
    }
  }

  async function exportYaml(requestId?: string) {
    setBusy(true);
    try {
      const params: Record<string, unknown> = {};
      if (selectedConnectionId !== DEFAULT_CONNECTION_ID) params.connectionId = selectedConnectionId;
      if (requestId) params.requestId = requestId;
      const exported = unwrap<{ filename: string; yaml: string }>(
        await api.request({
          url: 'vectorManager:exportConfig',
          method: 'get',
          params: Object.keys(params).length > 0 ? params : undefined,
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
    <Tag
      color={status === 'published' ? 'green' : status === 'saved' ? 'blue' : status === 'draft' ? 'default' : 'gold'}
    >
      {t(status)}
    </Tag>
  );

  const syncTag = (sync?: string) => (
    <Tag color={sync === 'synced' ? 'green' : sync === 'pending' ? 'gold' : sync === 'failed' ? 'red' : 'default'}>
      {t(`sync.${sync || 'never'}`)}
    </Tag>
  );

  const originUrl =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://haproxy';

  return (
    <Space direction="vertical" size="middle" style={{ padding: 24, width: '100%' }}>
      <Space wrap style={{ justifyContent: 'space-between', width: '100%' }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('Configuration')}
        </Typography.Title>
        <Space wrap>
          <Select
            aria-label={t('Select Vector agent')}
            style={{ minWidth: 260 }}
            value={selectedConnectionId}
            disabled={busy}
            onChange={(val) => setSelectedConnectionId(val)}
            options={
              connections.length > 0
                ? connections.map((c) => ({
                    value: c.id || DEFAULT_CONNECTION_ID,
                    label: `[${c.environment || 'production'}] ${c.name || c.id || DEFAULT_CONNECTION_ID}`,
                  }))
                : [{ value: DEFAULT_CONNECTION_ID, label: '[production] Default Vector Agent' }]
            }
          />
          <Button disabled={busy} onClick={() => setCreateOpen(true)}>
            {t('+ New Vector agent')}
          </Button>
          <Button disabled={busy || !connection} onClick={() => setDeployOpen(true)}>
            {t('Deploy compose')}
          </Button>
          {connections.length > 1 && (
            <Button disabled={busy || !config} onClick={() => setCloneOpen(true)}>
              {t('Clone pipeline')}
            </Button>
          )}
          {selectedConnectionId !== DEFAULT_CONNECTION_ID && (
            <Popconfirm title={t('Delete this Vector agent connection?')} onConfirm={handleDeleteConnection}>
              <Button danger disabled={busy}>
                {t('Delete agent')}
              </Button>
            </Popconfirm>
          )}
        </Space>
      </Space>

      {error && (
        <Alert
          type="warning"
          showIcon
          message={t('Unable to load configuration')}
          description={t('Check permissions or reload configuration state')}
        />
      )}

      <Card
        title={
          <Space wrap>
            <span>{t('Vector connection')}</span>
            <Tag color="geekblue">{connection?.environment || 'production'}</Tag>
            <Typography.Text code>{selectedConnectionId}</Typography.Text>
            {syncTag(connection?.syncStatus)}
            {connection?.publishedRevision ? (
              <Typography.Text type="secondary">{`${t('Published')}: r${
                connection.publishedRevision
              }`}</Typography.Text>
            ) : null}
            {connection?.reportedVectorVersion ? (
              <Tag color="cyan">{`v${connection.reportedVectorVersion}`}</Tag>
            ) : null}
          </Space>
        }
      >
        {connection?.lastSyncError && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 16 }}
            message={t('Agent reported configuration sync failure')}
            description={connection.lastSyncError}
          />
        )}
        <Form form={form} layout="vertical" disabled={busy}>
          <Row gutter={[16, 0]}>
            <Col xs={24} md={7}>
              <Form.Item name="name" label={t('Agent display name')}>
                <Input placeholder="App Server 01" autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} md={5}>
              <Form.Item name="environment" label={t('Environment')}>
                <Input placeholder="production" autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item name="mode" label={t('Connection mode')}>
                <Select
                  options={[
                    { value: 'direct', label: t('mode.direct') },
                    { value: 'outbound', label: t('mode.outbound') },
                  ]}
                />
              </Form.Item>
            </Col>
            <Col xs={12} md={3}>
              <Form.Item name="retentionDays" label={t('Retention (days)')}>
                <InputNumber min={1} max={365} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={12} md={3}>
              <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
          </Row>

          {watchedMode !== 'outbound' && (
            <Row gutter={[16, 0]}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="apiUrl"
                  label={t('Vector API URL')}
                  rules={[{ required: true, message: t('Vector API URL is required') }]}
                >
                  <Input placeholder="http://vector:8686/health" autoComplete="off" />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="metricsUrl"
                  label={t('Vector Metrics URL')}
                  rules={[{ required: true, message: t('Vector Metrics URL is required') }]}
                >
                  <Input placeholder="http://vector:9598/metrics" autoComplete="off" />
                </Form.Item>
              </Col>
            </Row>
          )}

          <Form.Item
            name="ingestToken"
            label={t('Ingest token')}
            extra={t(
              connection?.hasIngestToken
                ? 'Leave blank to keep the current ingest token'
                : 'Enter an ingest token of at least 32 characters',
            )}
          >
            <Input.Password
              autoComplete="new-password"
              addonAfter={
                <Button
                  type="link"
                  size="small"
                  style={{ height: 22, padding: '0 4px' }}
                  onClick={() => {
                    const tok = generateHexToken();
                    form.setFieldValue('ingestToken', tok);
                    navigator.clipboard?.writeText?.(tok).catch(() => undefined);
                    message.info(
                      t('Generated 64-char token (copied if clipboard permitted); click Save connection to apply'),
                    );
                  }}
                >
                  {t('Generate token')}
                </Button>
              }
            />
          </Form.Item>

          <Typography.Paragraph type="secondary">
            {t('Ingest endpoint')}: <code>{connection?.ingestEndpoint || '/api/vectorManager:ingestLogs'}</code>
            {connection?.agentConfigEndpoint ? (
              <>
                {' | '}
                {t('Agent config pull')}: <code>{connection.agentConfigEndpoint}</code>
              </>
            ) : null}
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
          <Space wrap>
            <span>{t('Vector YAML')}</span>
            {config && statusTag(config.status)}
            {config && config.revision > 0 && (
              <Typography.Text type="secondary">{`r${config.revision}`}</Typography.Text>
            )}
          </Space>
        }
        extra={
          <Segmented
            aria-label={t('Configuration mode')}
            disabled={busy || !config}
            value={editorMode}
            onChange={(val) => handleModeSwitch(val as ConfigEditorMode)}
            options={[
              { value: 'builder', label: t('Visual Builder (1:1 Vector)') },
              { value: 'raw', label: t('Raw YAML') },
            ]}
          />
        }
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          {connection?.syncStatus === 'synced' && connection.publishedRevision ? (
            <Alert
              type="success"
              showIcon
              message={`${t('Agent synced with published revision')} r${connection.publishedRevision}${
                connection.reportedVectorVersion ? ` (Vector v${connection.reportedVectorVersion})` : ''
              }`}
              description={t('YAML offline workflow help')}
            />
          ) : (
            <Alert
              type="info"
              showIcon
              message={t('Saved YAML does not auto-reload Vector')}
              description={t('YAML offline workflow help')}
            />
          )}

          {compileError && <Alert type="warning" showIcon message={compileError} />}

          <Row gutter={[16, 16]}>
            {editorMode === 'builder' && (
              <Col xs={24} xl={14}>
                <PipelineBuilder
                  spec={pipelineSpec}
                  environment={connection?.environment || 'production'}
                  disabled={busy || !config}
                  onChange={handleSpecChange}
                />
              </Col>
            )}
            <Col xs={24} xl={editorMode === 'builder' ? 10 : 24}>
              <label htmlFor="vector-manager-yaml">
                {editorMode === 'builder' ? `${t('Vector YAML')} (${t('Live preview')})` : t('Vector YAML')}
              </label>
              <Input.TextArea
                id="vector-manager-yaml"
                aria-label={t('Vector YAML')}
                value={yaml}
                readOnly={editorMode === 'builder'}
                rows={editorMode === 'builder' ? 32 : 22}
                disabled={busy || !config}
                onChange={(event) => {
                  rawYamlSnapshotRef.current = null;
                  setYaml(event.target.value);
                  setValidated(undefined);
                }}
                spellCheck={false}
                style={{ fontFamily: 'monospace', marginTop: 4 }}
              />
            </Col>
          </Row>

          <Space wrap>
            <Popconfirm
              title={t('Reload and discard unsaved changes?')}
              onConfirm={() => loadConfig(selectedConnectionId)}
            >
              <Button disabled={busy || !config}>{t('Reload configuration')}</Button>
            </Popconfirm>
            <Button onClick={validate} disabled={busy || !config || Boolean(compileError)}>
              {t('Validate YAML')}
            </Button>
            <Popconfirm title={t('Save new YAML version?')} onConfirm={() => saveOrRestore()}>
              <Button type="primary" disabled={busy || !config || validated !== yaml || Boolean(compileError)}>
                {t('Save version')}
              </Button>
            </Popconfirm>
            <Popconfirm
              title={t('Save and publish this version so the Vector agent hot-reloads it?')}
              onConfirm={() => saveOrRestore({ publish: true })}
            >
              <Button disabled={busy || !config || validated !== yaml || Boolean(compileError)}>
                {t('Save & publish to agent')}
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
          scroll={{ x: 920 }}
          pagination={{ pageSize: 10 }}
          columns={[
            { title: t('Revision'), dataIndex: 'revision', width: 90, render: (val: number) => `r${val}` },
            {
              title: t('Mode'),
              dataIndex: 'config_mode',
              width: 110,
              render: (val?: string) => <Tag>{val === 'builder' ? t('Visual') : 'YAML'}</Tag>,
            },
            { title: t('Time'), dataIndex: 'created_at', render: (value: string) => new Date(value).toLocaleString() },
            { title: t('Actor'), dataIndex: 'actor' },
            { title: t('Operation'), dataIndex: 'operation', render: (value: string) => t(value) },
            { title: t('Status'), dataIndex: 'status', render: (value: string) => statusTag(value) },
            {
              title: t('Actions'),
              render: (_, row) => (
                <Space wrap>
                  <Popconfirm
                    title={t('Publish this revision for the Vector agent to pull?')}
                    onConfirm={() => publishExisting(row.request_id)}
                  >
                    <Button size="small" disabled={busy}>
                      {t('Publish')}
                    </Button>
                  </Popconfirm>
                  <Button size="small" disabled={busy} onClick={() => exportYaml(row.request_id)}>
                    {t('Export YAML')}
                  </Button>
                  <Popconfirm
                    title={t('Create a new saved version from this revision?')}
                    onConfirm={() => saveOrRestore({ targetRequestId: row.request_id })}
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

      {/* Modal: Create new Vector Agent */}
      <Modal
        title={t('Create Vector agent connection')}
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={handleCreateConnection}
        confirmLoading={busy}
        destroyOnClose
      >
        <Form
          form={newConnForm}
          layout="vertical"
          initialValues={{ environment: 'production', mode: 'outbound', retentionDays: 7 }}
        >
          <Form.Item
            name="connectionId"
            label={t('Agent ID (slug)')}
            rules={[
              { required: true, message: t('Agent ID is required') },
              { pattern: /^[a-z0-9][a-z0-9_-]{0,62}$/, message: t('Lowercase letters, digits, - and _ only') },
            ]}
          >
            <Input placeholder="prod-app-x" autoComplete="off" />
          </Form.Item>
          <Form.Item name="name" label={t('Agent display name')} rules={[{ required: true }]}>
            <Input placeholder="App X Server" autoComplete="off" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="environment" label={t('Environment')} rules={[{ required: true }]}>
                <Input placeholder="production" autoComplete="off" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="retentionDays" label={t('Retention (days)')}>
                <InputNumber min={1} max={365} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="mode" label={t('Connection mode')}>
            <Select
              options={[
                { value: 'outbound', label: t('mode.outbound') },
                { value: 'direct', label: t('mode.direct') },
              ]}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.mode !== cur.mode}>
            {({ getFieldValue }) =>
              getFieldValue('mode') === 'direct' ? (
                <>
                  <Form.Item name="apiUrl" label={t('Vector API URL')} rules={[{ required: true }]}>
                    <Input placeholder="http://10.0.1.20:8686/health" />
                  </Form.Item>
                  <Form.Item name="metricsUrl" label={t('Vector Metrics URL')} rules={[{ required: true }]}>
                    <Input placeholder="http://10.0.1.20:9598/metrics" />
                  </Form.Item>
                </>
              ) : null
            }
          </Form.Item>
          <Form.Item
            name="ingestToken"
            label={t('Ingest token')}
            rules={[{ required: true, min: 32, message: t('Enter an ingest token of at least 32 characters') }]}
          >
            <Input.Password
              autoComplete="new-password"
              addonAfter={
                <Button
                  type="link"
                  size="small"
                  style={{ height: 22, padding: '0 4px' }}
                  onClick={() => {
                    const tok = generateHexToken();
                    newConnForm.setFieldValue('ingestToken', tok);
                    navigator.clipboard?.writeText?.(tok).catch(() => undefined);
                  }}
                >
                  {t('Generate token')}
                </Button>
              }
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* Modal: Clone Pipeline from another Agent */}
      <Modal
        title={t('Clone pipeline from another Vector agent')}
        open={cloneOpen}
        onCancel={() => setCloneOpen(false)}
        onOk={handleClonePipeline}
        okButtonProps={{ disabled: !cloneSourceId }}
        confirmLoading={busy}
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <Typography.Text>{t('Select source Vector agent to copy pipeline configuration from')}:</Typography.Text>
          <Select
            style={{ width: '100%' }}
            value={cloneSourceId}
            onChange={setCloneSourceId}
            options={connections
              .filter((c) => (c.id || DEFAULT_CONNECTION_ID) !== selectedConnectionId)
              .map((c) => ({
                value: c.id || DEFAULT_CONNECTION_ID,
                label: `[${c.environment || 'production'}] ${c.name || c.id}`,
              }))}
          />
        </Space>
      </Modal>

      {/* Modal: Ready-to-run Docker Compose snippet for remote server */}
      <Modal
        title={`${t('Agent Docker Compose deployment')}: ${selectedConnectionId}`}
        open={deployOpen}
        onCancel={() => setDeployOpen(false)}
        width={760}
        footer={[
          <Button
            key="download"
            onClick={() =>
              triggerDownload(
                `compose.agent-${selectedConnectionId}.yml`,
                generateAgentComposeSnippet({
                  connectionId: selectedConnectionId,
                  environment: connection?.environment || 'production',
                  nocobaseBaseUrl: originUrl,
                  mode: connection?.mode || 'outbound',
                  sources: pipelineSpec.sources,
                }),
              )
            }
          >
            {t('Download compose.agent.yml')}
          </Button>,
          <Button key="close" type="primary" onClick={() => setDeployOpen(false)}>
            {t('Close')}
          </Button>,
        ]}
      >
        <pre style={{ maxHeight: 440, overflow: 'auto', fontSize: 12 }}>
          {generateAgentComposeSnippet({
            connectionId: selectedConnectionId,
            environment: connection?.environment || 'production',
            nocobaseBaseUrl: originUrl,
            mode: connection?.mode || 'outbound',
            sources: pipelineSpec.sources,
          })}
        </pre>
      </Modal>
    </Space>
  );
}
