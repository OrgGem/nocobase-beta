/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { DeleteOutlined, FolderOpenOutlined, ReloadOutlined, SendOutlined } from '@ant-design/icons';
import { Button, Card, Popconfirm, Space, Table, Tag, Typography, message } from 'antd';
import React, { useCallback, useEffect, useId, useState } from 'react';
import { RUN_DIRECTIONS, RUN_STATUS } from '../../shared/constants';
import type { EntityId, MigrationRunRecord } from '../../shared/types';
import { extractApiError, useMigrationApi, type MigrationProfileRecord } from '../api';
import { useT } from '../locale';

const { Title, Text } = Typography;

export interface RunsAndProfilesTabProps {
  refreshToken: number;
  onLoadProfileSelection: (profile: MigrationProfileRecord) => void;
}

function statusColor(status: string): string {
  switch (status) {
    case RUN_STATUS.completed:
      return 'green';
    case RUN_STATUS.running:
    case RUN_STATUS.queued:
      return 'processing';
    case RUN_STATUS.waitingApproval:
      return 'gold';
    case RUN_STATUS.rejected:
    case RUN_STATUS.failed:
      return 'red';
    default:
      return 'default';
  }
}

export function RunsAndProfilesTab({ refreshToken, onLoadProfileSelection }: RunsAndProfilesTabProps) {
  const t = useT();
  const api = useMigrationApi();
  const profilesHeadingId = useId();
  const runsHeadingId = useId();

  const [profiles, setProfiles] = useState<MigrationProfileRecord[]>([]);
  const [runs, setRuns] = useState<MigrationRunRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [pRows, rRows] = await Promise.all([api.listProfiles(), api.listRuns()]);
      setProfiles(pRows);
      setRuns(rRows);
    } catch {
      // Collections might still be initializing
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshToken]);

  const handleRunProfileExport = async (profile: MigrationProfileRecord) => {
    try {
      await api.enqueueRun({
        title: `Profile Export: ${profile.name}`,
        direction: RUN_DIRECTIONS.export,
        profileId: profile.id,
        selection: profile.selection,
        transportConfig: profile.transportConfig ?? { channel: profile.defaultChannel || 'local' },
      });
      message.success(t('Queued export run for profile "{{name}}".', { name: profile.name }));
      loadData();
    } catch (err) {
      message.error(extractApiError(err, t('Failed to queue workflow run')));
    }
  };

  const handleDeleteProfile = async (id: EntityId) => {
    try {
      await api.deleteProfile(id);
      message.success(t('Profile deleted.'));
      loadData();
    } catch (err) {
      message.error(extractApiError(err, t('Failed to delete profile')));
    }
  };

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card
        size="small"
        extra={
          <Button htmlType="button" size="small" icon={<ReloadOutlined />} onClick={loadData} loading={loading}>
            {t('Refresh')}
          </Button>
        }
      >
        <Title level={2} id={profilesHeadingId} style={{ fontSize: 16, marginTop: 0 }}>
          {t('Saved Migration Profiles')}
        </Title>
        <div role="region" tabIndex={0} aria-labelledby={profilesHeadingId} style={{ overflowX: 'auto' }}>
          <Table<MigrationProfileRecord>
            size="small"
            rowKey="id"
            loading={loading}
            dataSource={profiles}
            scroll={{ x: 'max-content' }}
            columns={[
              { title: t('Name'), dataIndex: 'name', key: 'name' },
              {
                title: t('Channel'),
                dataIndex: 'defaultChannel',
                key: 'defaultChannel',
                render: (val: string) => <Tag bordered={false}>{val}</Tag>,
              },
              { title: t('Description'), dataIndex: 'description', key: 'description' },
              {
                title: t('Actions'),
                key: 'actions',
                render: (_: unknown, record: MigrationProfileRecord) => (
                  <Space size="small">
                    <Button
                      htmlType="button"
                      size="small"
                      icon={<FolderOpenOutlined />}
                      onClick={() => onLoadProfileSelection(record)}
                    >
                      {t('Load into Export')}
                    </Button>
                    <Button
                      htmlType="button"
                      size="small"
                      icon={<SendOutlined />}
                      onClick={() => handleRunProfileExport(record)}
                    >
                      {t('Run Export')}
                    </Button>
                    <Popconfirm
                      title={t('Delete profile "{{name}}"?', { name: record.name })}
                      onConfirm={() => handleDeleteProfile(record.id)}
                    >
                      <Button
                        htmlType="button"
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        aria-label={`${t('Delete')} ${record.name}`}
                      >
                        {t('Delete')}
                      </Button>
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        </div>
      </Card>

      <Card size="small">
        <Title level={2} id={runsHeadingId} style={{ fontSize: 16, marginTop: 0 }}>
          {t('Workflow Migration Runs')}
        </Title>
        <div role="region" tabIndex={0} aria-labelledby={runsHeadingId} style={{ overflowX: 'auto' }}>
          <Table<MigrationRunRecord>
            size="small"
            rowKey="id"
            loading={loading}
            dataSource={runs}
            scroll={{ x: 'max-content' }}
            columns={[
              { title: 'ID', dataIndex: 'id', key: 'id', width: 70 },
              { title: t('Title'), dataIndex: 'title', key: 'title' },
              {
                title: t('Direction'),
                dataIndex: 'direction',
                key: 'direction',
                render: (val: string) => (
                  <Tag color={val === RUN_DIRECTIONS.export ? 'cyan' : 'purple'}>{val.toUpperCase()}</Tag>
                ),
              },
              {
                title: t('Channel'),
                dataIndex: 'channel',
                key: 'channel',
                render: (val: string) => <Tag bordered={false}>{val}</Tag>,
              },
              {
                title: t('Status'),
                dataIndex: 'status',
                key: 'status',
                render: (val: string) => <Tag color={statusColor(val)}>{val}</Tag>,
              },
              {
                title: t('Artifact / Commit'),
                key: 'artifact',
                render: (_: unknown, record: MigrationRunRecord) => {
                  const meta = record.artifactMeta;
                  if (!meta) return '—';
                  return (
                    <Text code>{meta.commitSha ? `${meta.path} @ ${meta.commitSha.slice(0, 8)}` : meta.path}</Text>
                  );
                },
              },
              {
                title: t('Execution ID'),
                dataIndex: 'executionId',
                key: 'executionId',
                render: (val?: EntityId | null) => (val != null ? `#${String(val)}` : '—'),
              },
              {
                title: t('Details / Error'),
                dataIndex: 'errorMessage',
                key: 'errorMessage',
                render: (val?: string | null, record?: MigrationRunRecord) => {
                  if (val) return <Text type="danger">{val}</Text>;
                  if (record?.resultSummary)
                    return <Text type="secondary">{JSON.stringify(record.resultSummary)}</Text>;
                  return '—';
                },
              },
            ]}
          />
        </div>
      </Card>
    </Space>
  );
}
