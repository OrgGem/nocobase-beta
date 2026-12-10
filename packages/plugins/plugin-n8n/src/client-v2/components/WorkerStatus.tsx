// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Table, Tag, Typography, Button, Space, Alert, Card, Descriptions } from 'antd';
import { ReloadOutlined, CheckCircleOutlined, CloseCircleOutlined, DesktopOutlined } from '@ant-design/icons';
import { useN8nRequest } from '../hooks/useN8nRequest';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { formatDuration, formatVersionLabel, unwrapListPayload } from './utils';

interface WorkerInfo {
  hostname: string;
  url: string;
  status: 'online' | 'offline';
  latencyMs?: number;
  error?: string;
}

export const WorkerStatus: React.FC<{ active?: boolean }> = ({ active = true }) => {
  const { instanceId, currentInstance } = useCurrentInstance();
  const t = useT();
  const { data, loading, error, refresh } = useN8nRequest('n8nMonitoring', 'workers', {}, { enabled: active });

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

  const workers = unwrapListPayload<WorkerInfo>(data);
  const previewConfigured = Boolean(currentInstance?.previewUrl);
  const previewStatus = currentInstance?.lastPreviewStatus || (previewConfigured ? 'unknown' : 'unconfigured');

  const columns = [
    {
      title: t('Hostname'),
      dataIndex: 'hostname',
      key: 'hostname',
      render: (text: string) => <Typography.Text strong>{text}</Typography.Text>,
    },
    {
      title: t('URL'),
      dataIndex: 'url',
      key: 'url',
      render: (url: string) => <Typography.Text code>{url}</Typography.Text>,
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      render: (status: string) => (
        <Tag
          icon={status === 'online' ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
          color={status === 'online' ? 'success' : 'error'}
        >
          {t(status)}
        </Tag>
      ),
    },
    {
      title: t('Latency'),
      dataIndex: 'latencyMs',
      key: 'latencyMs',
      render: (ms?: number) => (ms !== undefined ? formatDuration(ms) : '-'),
    },
    {
      title: t('Error'),
      dataIndex: 'error',
      key: 'error',
      render: (err?: string) => (err ? <Typography.Text type="danger">{err}</Typography.Text> : '-'),
    },
  ];

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Card
        size="small"
        title={
          <Space size={8}>
            <DesktopOutlined />
            <span>{t('Runtime Topology & Preview Server')}</span>
          </Space>
        }
        extra={
          <Button size="small" icon={<ReloadOutlined />} onClick={refresh} loading={loading}>
            {t('Refresh')}
          </Button>
        }
      >
        <Descriptions size="small" column={{ xs: 1, sm: 2, md: 3 }} bordered>
          <Descriptions.Item label={t('Execution Mode')}>
            <Tag color="blue">{currentInstance?.instanceRole || (workers.length > 0 ? 'queue' : 'regular')}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t('n8n Version')}>
            {currentInstance?.n8nVersion ? formatVersionLabel(currentInstance.n8nVersion) : '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('Node.js')}>
            {currentInstance?.nodeVersion ? formatVersionLabel(currentInstance.nodeVersion) : '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('Preview Server Status')}>
            <Space size={8}>
              <Tag
                color={previewStatus === 'healthy' ? 'success' : previewStatus === 'unconfigured' ? 'default' : 'error'}
              >
                {t(previewStatus)}
              </Tag>
              {previewConfigured && currentInstance?.lastPreviewLatency ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {formatDuration(currentInstance.lastPreviewLatency)}
                </Typography.Text>
              ) : null}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label={t('Preview Server URL')} span={2}>
            <Space direction="vertical" size={2}>
              {currentInstance?.previewUrl ? (
                <Typography.Text code>{currentInstance.previewUrl}</Typography.Text>
              ) : (
                <Typography.Text type="secondary">{t('Not configured')}</Typography.Text>
              )}
              {currentInstance?.previewInternalUrl ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('Preview Internal URL')}:{' '}
                  <Typography.Text code>{currentInstance.previewInternalUrl}</Typography.Text>
                </Typography.Text>
              ) : null}
            </Space>
          </Descriptions.Item>
        </Descriptions>
      </Card>

      {error && <Alert type="error" message={t('Failed to fetch workers')} description={error.message} showIcon />}

      <Card size="small" title={t('Queue Mode Workers')}>
        <Table
          dataSource={workers}
          columns={columns}
          rowKey={(r) => `${r.hostname}:${r.url}`}
          loading={loading}
          size="small"
          locale={{
            emptyText: t(
              'No queue workers configured. Edit this instance in Instances to monitor Redis/queue workers.',
            ),
          }}
        />
      </Card>
    </Space>
  );
};
