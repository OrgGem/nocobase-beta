// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Card, Progress, Space, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { useApp } from '@nocobase/client-v2';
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

const POLL_INTERVAL_MS = 3000;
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
  const [tables, setTables] = useState<CloneTaskTableItem[]>([]);
  const [loading, setLoading] = useState(false);
  const mountedRef = useRef(true);

  const fetchTaskDetails = useCallback(async (): Promise<CloneTaskTableItem[]> => {
    setLoading(true);
    try {
      const res = await api.request({
        url: 'clone_task_tables:list',
        params: {
          filter: { task_id: taskId },
          sort: ['id'],
          pageSize: 200,
        },
      });
      const rows = (res?.data?.data ?? []) as CloneTaskTableItem[];
      if (mountedRef.current) {
        setTables(rows);
      }
      return rows;
    } catch (error: unknown) {
      console.error(extractApiErrorMessage(error, tRef.current('Failed to load task details')));
      return [];
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [api, taskId]);

  useEffect(() => {
    mountedRef.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      const rows = await fetchTaskDetails();
      if (!mountedRef.current) {
        return;
      }
      const stillActive = rows.some((row) => row.status === 'pending' || row.status === 'running');
      if (stillActive) {
        timer = setTimeout(poll, POLL_INTERVAL_MS);
      }
    };

    poll();

    return () => {
      mountedRef.current = false;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [fetchTaskDetails]);

  const handleManualRefresh = async () => {
    await fetchTaskDetails();
  };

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
          <Button onClick={handleManualRefresh} loading={loading}>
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
          pagination={false}
          scroll={{ x: 'max-content' }}
          loading={loading && tables.length === 0}
        />
      </div>
    </Card>
  );
};
