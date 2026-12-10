// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';
import { Alert, Badge, Button, Card, Descriptions, Modal, Select, Space, Tag, Typography, message } from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloudSyncOutlined,
  DesktopOutlined,
  ExportOutlined,
  PlusOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { useCurrentInstance } from '../context/InstanceContext';
import { isAbortError, runN8nSequentialRequest } from '../hooks/useN8nRequest';
import { useT } from '../locale';
import { formatVersionLabel, getApiErrorMessage } from './utils';

export interface ConnectionDiagnosticResult {
  ok: boolean;
  api: {
    ok: boolean;
    latencyMs: number;
    workflowCount?: number;
    edition?: string;
    error?: string;
  };
  metrics: {
    ok: boolean;
    latencyMs: number;
    n8nVersion?: string | null;
    nodeVersion?: string | null;
    instanceRole?: string | null;
    activeWorkflows?: number;
    memoryMb?: number;
    error?: string;
  };
  preview: {
    configured: boolean;
    ok: boolean;
    latencyMs: number;
    xFrameOptions?: string | null;
    error?: string;
  };
}

export const ConnectionDiagnosticView: React.FC<{ result: ConnectionDiagnosticResult }> = ({ result }) => {
  const t = useT();
  return (
    <Descriptions bordered size="small" column={1} style={{ marginTop: 12 }}>
      <Descriptions.Item label={t('REST API & Auth')}>
        <Space wrap>
          <Tag
            color={result.api.ok ? 'success' : 'error'}
            icon={result.api.ok ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
          >
            {result.api.ok ? t('Healthy') : t('Failed')}
          </Tag>
          <span>{result.api.latencyMs}ms</span>
          {result.api.edition ? <Tag color="blue">{result.api.edition}</Tag> : null}
          {result.api.error ? <Typography.Text type="danger">{result.api.error}</Typography.Text> : null}
        </Space>
      </Descriptions.Item>
      <Descriptions.Item label={t('Prometheus /metrics')}>
        <Space wrap>
          <Tag
            color={result.metrics.ok ? 'success' : 'warning'}
            icon={result.metrics.ok ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
          >
            {result.metrics.ok ? t('Connected') : t('Unavailable')}
          </Tag>
          <span>{result.metrics.latencyMs}ms</span>
          {result.metrics.n8nVersion ? (
            <Tag color="purple">n8n {formatVersionLabel(result.metrics.n8nVersion)}</Tag>
          ) : null}
          {result.metrics.nodeVersion ? <Tag>Node {formatVersionLabel(result.metrics.nodeVersion)}</Tag> : null}
          {result.metrics.instanceRole ? <Tag color="cyan">{result.metrics.instanceRole}</Tag> : null}
          {result.metrics.error ? <Typography.Text type="secondary">{result.metrics.error}</Typography.Text> : null}
        </Space>
      </Descriptions.Item>
      <Descriptions.Item label={t('Readonly Embed (/workflows/demo)')}>
        {!result.preview.configured ? (
          <Tag>{t('Not configured')}</Tag>
        ) : (
          <Space wrap>
            <Tag
              color={result.preview.ok ? 'success' : 'error'}
              icon={result.preview.ok ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
            >
              {result.preview.ok ? t('Embed Ready') : t('Blocked / Unreachable')}
            </Tag>
            <span>{result.preview.latencyMs}ms</span>
            {result.preview.error ? <Typography.Text type="danger">{result.preview.error}</Typography.Text> : null}
          </Space>
        )}
      </Descriptions.Item>
    </Descriptions>
  );
};

export const InstanceStatusBar: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const t = useT();
  const api = useApp().apiClient;
  const {
    instanceId,
    setInstanceId,
    instances,
    currentInstance,
    overview,
    loading,
    refreshInstances,
    refreshOverview,
    setActiveTab,
  } = useCurrentInstance();

  const [syncing, setSyncing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [diagModalOpen, setDiagModalOpen] = useState(false);
  const [diagResult, setDiagResult] = useState<ConnectionDiagnosticResult | null>(null);

  if (!loading && instances.length === 0) {
    return (
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message={t('No n8n instance configured yet')}
        description={t('Add an n8n instance (Engine URL, API Key, and optional Readonly Preview URL) to begin.')}
        action={
          <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => setActiveTab('instances')}>
            {t('Add Instance')}
          </Button>
        }
      />
    );
  }

  const handleSyncNow = async () => {
    if (!instanceId || syncing) return;
    setSyncing(true);
    try {
      await runN8nSequentialRequest(
        api,
        JSON.stringify([instanceId, 'n8nMonitoring', 'collectNow']),
        (signal) => api.request({ url: 'n8nMonitoring:collectNow', method: 'post', params: { instanceId }, signal }),
        { isReload: true, resetErrorBudget: true, maxErrorAttempts: 1 },
      );
      await refreshOverview({ force: true, resetErrorBudget: true });
      await refreshInstances({ force: true, resetErrorBudget: true });
      message.success(t('Synchronized instance telemetry'));
    } catch (err) {
      if (!isAbortError(err)) {
        message.error(getApiErrorMessage(err, t('Failed')));
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleTestConnection = async () => {
    if (!instanceId) return;
    setTesting(true);
    try {
      const res = await api.request({ url: 'n8nMonitoring:testConnection', method: 'post', params: { instanceId } });
      const diag = (res?.data?.data ?? res?.data) as ConnectionDiagnosticResult;
      setDiagResult(diag);
      setDiagModalOpen(true);
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    } finally {
      setTesting(false);
    }
  };

  const apiHealthy = currentInstance?.lastHealthStatus === 'healthy';
  const apiLatency = currentInstance?.lastHealthLatency;
  const previewStatus =
    currentInstance?.lastPreviewStatus || (currentInstance?.previewUrl ? 'unknown' : 'unconfigured');
  const previewLatency = currentInstance?.lastPreviewLatency;
  const baseUrl = currentInstance?.baseUrl ? currentInstance.baseUrl.replace(/\/+$/, '') : '';
  const firingCount = overview?.firingAlertsCount ?? 0;

  return (
    <Card
      size="small"
      style={{ marginBottom: 12, background: '#fafafa' }}
      styles={{ body: { padding: compact ? '8px 12px' : '10px 14px' } }}
    >
      <div
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
      >
        <Space wrap size={8}>
          <Typography.Text strong>{t('Instance')}:</Typography.Text>
          <Select
            aria-label={t('Instance')}
            size="small"
            value={instanceId ?? undefined}
            onChange={(val) => setInstanceId(val)}
            loading={loading}
            style={{ minWidth: 210 }}
            options={instances.map((i) => ({
              label: `${i.name} (${i.environment || 'production'})`,
              value: i.id,
            }))}
          />
          {currentInstance?.n8nVersion ? (
            <Tag color="purple">n8n {formatVersionLabel(currentInstance.n8nVersion)}</Tag>
          ) : null}
          {currentInstance?.instanceRole ? (
            <Tag color="cyan">{currentInstance.instanceRole === 'leader' ? 'Leader' : 'Follower'}</Tag>
          ) : null}
          {currentInstance?.edition ? (
            <Tag color={currentInstance.edition === 'enterprise' ? 'gold' : 'default'}>
              {currentInstance.edition === 'enterprise' ? 'Enterprise' : 'Community'}
            </Tag>
          ) : null}
          <Tag
            color={apiHealthy ? 'success' : currentInstance?.lastHealthStatus === 'unhealthy' ? 'error' : 'default'}
            icon={apiHealthy ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
          >
            {t('API')}: {apiHealthy ? t('Healthy') : t('Unhealthy')}
            {apiLatency ? ` · ${apiLatency}ms` : ''}
          </Tag>
          <Tag color={currentInstance?.metricsEnabled ? 'processing' : 'default'}>
            {t('Metrics')}: {currentInstance?.metricsEnabled ? 'ON' : 'OFF'}
          </Tag>
          <Tag
            icon={<DesktopOutlined />}
            color={
              previewStatus === 'healthy'
                ? 'geekblue'
                : previewStatus === 'unhealthy'
                  ? 'error'
                  : currentInstance?.previewUrl
                    ? 'geekblue'
                    : 'default'
            }
          >
            {t('Readonly Embed')}:{' '}
            {previewStatus === 'healthy'
              ? `${t('Ready')}${previewLatency ? ` · ${previewLatency}ms` : ''}`
              : previewStatus === 'unhealthy'
                ? t('Unhealthy')
                : currentInstance?.previewUrl
                  ? t('Configured')
                  : t('Not configured')}
          </Tag>
          {firingCount > 0 ? (
            <Badge count={firingCount} size="small">
              <Tag color="error" style={{ cursor: 'pointer', marginRight: 0 }} onClick={() => setActiveTab('alerts')}>
                {t('Firing Alerts')}
              </Tag>
            </Badge>
          ) : null}
        </Space>

        <Space wrap size={6}>
          {currentInstance?.lastCollectedAt ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              <CloudSyncOutlined style={{ marginRight: 4 }} />
              {new Date(currentInstance.lastCollectedAt).toLocaleTimeString()}
            </Typography.Text>
          ) : null}
          <Button size="small" icon={<SyncOutlined spin={syncing} />} loading={syncing} onClick={handleSyncNow}>
            {t('Sync Now')}
          </Button>
          <Button size="small" icon={<ApiOutlined />} loading={testing} onClick={handleTestConnection}>
            {t('Test Connection')}
          </Button>
          {baseUrl ? (
            <Button
              size="small"
              type="link"
              icon={<ExportOutlined />}
              href={baseUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('Open in n8n')}
            </Button>
          ) : null}
        </Space>
      </div>
      <Modal
        title={t('Connection Diagnostic')}
        open={diagModalOpen}
        onCancel={() => setDiagModalOpen(false)}
        footer={[
          <Button key="close" type="primary" onClick={() => setDiagModalOpen(false)}>
            {t('Close')}
          </Button>,
        ]}
        width={600}
      >
        {diagResult ? <ConnectionDiagnosticView result={diagResult} /> : null}
      </Modal>
    </Card>
  );
};
