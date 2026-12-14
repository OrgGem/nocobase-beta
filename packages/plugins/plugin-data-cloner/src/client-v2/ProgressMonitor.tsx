// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useId, useRef } from 'react';
import { Button, Card, Progress, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { useApp } from '@nocobase/client-v2';
import { usePagedPolling } from './usePagedPolling';
import { extractApiErrorMessage, useDataClonerTranslation } from './locale';

export interface CloneTaskTableItem {
  id: number;
  task_id?: number;
  table_name: string;
  sort_column: string;
  last_sync_value?: string | null;
  status: string;
  total_records?: number;
  cloned_records?: number;
  error_message?: string | null;
}

export interface ProgressMonitorProps {
  taskId: number;
  onBack: () => void;
}

const STATUS_TAG_COLORS: Record<string, string> = {
  pending: 'default',
  running: 'processing',
  paused: 'warning',
  completed: 'success',
  error: 'error',
};

function computeProgressPercent(record: CloneTaskTableItem): number {
  const total = Number(record.total_records || 0);
  const cloned = Number(record.cloned_records || 0);
  if (record.status === 'completed') {
    return 100;
  }
  if (total <= 0) {
    return cloned > 0 ? 50 : 0;
  }
  return Math.min(100, Math.round((cloned / total) * 100));
}

export const ProgressMonitor: React.FC<ProgressMonitorProps> = ({ taskId, onBack }) => {
  const api = useApp().apiClient;
  const t = useDataClonerTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const headingId = useId();
  const loadDetails = useCallback(
    async (page: number, pageSize: number) => {
      // A task may still be running even when every table on this page has finished.
      const [details, task] = await Promise.all([
        api.request({
          url: 'clone_task_tables:list',
          params: { filter: { task_id: taskId }, sort: ['id'], page, pageSize },
        }),
        api.request({ url: 'clone_tasks:get', params: { filterByTk: taskId } }),
      ]);
      const rows = (details.data?.data ?? []) as CloneTaskTableItem[];
      const status = task.data?.data?.status;
      return {
        rows,
        total: Number(details.data?.meta?.count ?? rows.length),
        active: status === 'queued' || status === 'running',
      };
    },
    [api, taskId],
  );
  const onLoadError = useCallback((error: unknown) => {
    console.error(extractApiErrorMessage(error, tRef.current('Failed to load task details')));
  }, []);
  const { rows: tables, loading, refresh, pagination } = usePagedPolling(loadDetails, onLoadError);

  const columns: TableColumnsType<CloneTaskTableItem> = [
    {
      title: t('Table Name'),
      dataIndex: 'table_name',
      key: 'table_name',
    },
    {
      title: t('Sort Column'),
      dataIndex: 'sort_column',
      key: 'sort_column',
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      render: (status: string) => <Tag color={STATUS_TAG_COLORS[status] || 'default'}>{t(status)}</Tag>,
    },
    {
      title: t('Progress'),
      key: 'progress',
      width: 180,
      render: (_value: unknown, record: CloneTaskTableItem) => (
        <Progress
          percent={computeProgressPercent(record)}
          size="small"
          status={record.status === 'error' ? 'exception' : record.status === 'completed' ? 'success' : 'active'}
        />
      ),
    },
    {
      title: t('Synced Records'),
      key: 'cloned_records',
      render: (_value: unknown, record: CloneTaskTableItem) => {
        const cloned = Number(record.cloned_records || 0);
        const total = Number(record.total_records || 0);
        return total > 0 ? `${cloned.toLocaleString()} / ${total.toLocaleString()}` : cloned.toLocaleString();
      },
    },
    {
      title: t('Last Checkpoint'),
      dataIndex: 'last_sync_value',
      key: 'last_sync_value',
      render: (val: string | null | undefined) => val || t('N/A'),
    },
    {
      title: t('Error'),
      dataIndex: 'error_message',
      key: 'error_message',
      render: (errText: string | null | undefined) =>
        errText ? <Typography.Text type="danger">{errText}</Typography.Text> : t('N/A'),
    },
  ];

  return (
    <Card
      title={<span id={headingId}>{t('Task #{{id}} Progress Details', { id: taskId })}</span>}
      extra={
        <Space>
          <Button onClick={refresh} loading={loading}>
            {t('Refresh')}
          </Button>
          <Button onClick={onBack}>{t('Back')}</Button>
        </Space>
      }
    >
      <div role="region" aria-labelledby={headingId} tabIndex={0}>
        <Table<CloneTaskTableItem>
          dataSource={tables}
          columns={columns}
          rowKey="id"
          pagination={pagination}
          scroll={{ x: 'max-content' }}
          loading={loading && tables.length === 0}
        />
      </div>
    </Card>
  );
};
