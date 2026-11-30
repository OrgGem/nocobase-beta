// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Card, Form, InputNumber, message, Modal, Popconfirm, Select, Space, Table, Tag } from 'antd';
import type { TableColumnsType } from 'antd';
import { useApp } from '@nocobase/client-v2';
import { extractApiErrorMessage, useDataClonerTranslation } from './locale';
import { ProgressMonitor } from './ProgressMonitor';

export interface CloneTaskItem {
  id: number;
  source_datasource_key: string;
  target_datasource_key: string;
  status: string;
  chunk_size?: number;
  total_tables?: number;
  completed_tables?: number;
  workflow_id?: number | null;
  execution_id?: number | null;
  active_run_id?: number | null;
}

interface DataSourceOptionItem {
  key: string;
  displayName?: string;
}

interface ValidatedTableOption {
  tableName: string;
  sortColumn: string;
}

interface CreateCloneFormValues {
  source: string;
  target: string;
  tables?: string[];
  chunkSize?: number;
}

const POLL_INTERVAL_MS = 3000;
const TASK_STATUS_COLORS: Record<string, string> = {
  ready: 'default',
  queued: 'cyan',
  running: 'processing',
  paused: 'warning',
  completed: 'success',
  error: 'error',
};

function isActiveStatus(status: string | undefined): boolean {
  return status === 'queued' || status === 'running';
}

export const ClonerManager: React.FC = () => {
  const api = useApp().apiClient;
  const t = useDataClonerTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const headingId = useId();
  const mountedRef = useRef(true);

  const [tasks, setTasks] = useState<CloneTaskItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [validatingSchema, setValidatingSchema] = useState(false);
  const [dataSources, setDataSources] = useState<DataSourceOptionItem[]>([]);
  const [validatedTables, setValidatedTables] = useState<ValidatedTableOption[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [form] = Form.useForm<CreateCloneFormValues>();

  const fetchTasks = useCallback(
    async (silent = false): Promise<CloneTaskItem[]> => {
      if (!silent) {
        setLoading(true);
      }
      try {
        const res = await api.request({ url: 'clone_tasks:list', params: { sort: ['-id'] } });
        const rows = (res?.data?.data ?? []) as CloneTaskItem[];
        if (mountedRef.current) {
          setTasks(rows);
        }
        return rows;
      } catch (error: unknown) {
        if (!silent) {
          message.error(extractApiErrorMessage(error, tRef.current('Failed to load clone tasks')));
        }
        return [];
      } finally {
        if (!silent && mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [api],
  );

  const fetchDataSources = useCallback(async () => {
    try {
      const res = await api.request({ url: 'dataSources:list', params: { pageSize: 200 } });
      if (mountedRef.current) {
        setDataSources((res?.data?.data ?? []) as DataSourceOptionItem[]);
      }
    } catch (error: unknown) {
      message.error(extractApiErrorMessage(error, tRef.current('Failed to load datasources')));
    }
  }, [api]);

  useEffect(() => {
    mountedRef.current = true;
    fetchTasks();
    fetchDataSources();
    return () => {
      mountedRef.current = false;
    };
  }, [fetchTasks, fetchDataSources]);

  const hasActiveTasks = tasks.some((item) => isActiveStatus(item.status));

  useEffect(() => {
    if (!hasActiveTasks || selectedTaskId !== null) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const rows = await fetchTasks(true);
      if (mountedRef.current && rows.some((item) => isActiveStatus(item.status))) {
        timer = setTimeout(poll, POLL_INTERVAL_MS);
      }
    };
    timer = setTimeout(poll, POLL_INTERVAL_MS);
    return () => {
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [hasActiveTasks, selectedTaskId, fetchTasks]);

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setValidatedTables([]);
    form.resetFields();
  };

  const handleInspectSchema = async () => {
    const source = form.getFieldValue('source');
    const target = form.getFieldValue('target');
    if (!source || !target) {
      await form.validateFields(['source', 'target']);
      return;
    }
    if (source === target) {
      message.warning(t('Source and target datasources must be different'));
      return;
    }

    setValidatingSchema(true);
    message.loading({ content: t('Validating schema...'), key: 'validate' });
    try {
      const res = await api.request({
        url: 'dataCloner:validate',
        method: 'post',
        data: { source, target },
      });
      const payload = (res?.data?.data ?? res?.data) as {
        isValid?: boolean;
        errors?: string[];
        tables?: ValidatedTableOption[];
      };
      const tables = payload?.tables ?? [];
      setValidatedTables(tables);

      if (!payload?.isValid) {
        message.destroy('validate');
        Modal.error({
          title: t('Schema Mismatch'),
          content: (payload?.errors ?? []).join('\n'),
        });
        return;
      }

      form.setFieldValue(
        'tables',
        tables.map((item) => item.tableName),
      );
      message.success({
        content: t('Schema validated successfully ({{count}} tables compatible)', { count: tables.length }),
        key: 'validate',
      });
    } catch (error: unknown) {
      message.error({
        content: extractApiErrorMessage(error, t('Failed to create clone task')),
        key: 'validate',
      });
    } finally {
      setValidatingSchema(false);
    }
  };

  const handleCreateAndValidate = async (values: CreateCloneFormValues) => {
    if (values.source === values.target) {
      message.warning(t('Source and target datasources must be different'));
      return;
    }

    setSubmitting(true);
    message.loading({ content: t('Validating schema...'), key: 'validate' });
    try {
      await api.request({
        url: 'dataCloner:createTask',
        method: 'post',
        data: {
          source: values.source,
          target: values.target,
          tables: values.tables && values.tables.length > 0 ? values.tables : undefined,
          chunkSize: values.chunkSize || 1000,
        },
      });
      message.success({ content: t('Clone task created successfully'), key: 'validate' });
      handleCloseModal();
      await fetchTasks();
    } catch (error: unknown) {
      message.error({
        content: extractApiErrorMessage(error, t('Failed to create clone task')),
        key: 'validate',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStart = async (record: CloneTaskItem) => {
    try {
      const res = await api.request({
        url: 'dataCloner:start',
        method: 'post',
        data: { taskId: record.id, chunkSize: record.chunk_size || 1000 },
      });
      const mode = (res?.data?.data ?? res?.data)?.mode;
      message.success(mode === 'workflow' ? t('Clone task queued in Workflow') : t('Clone task started in background'));
      await fetchTasks();
    } catch (error: unknown) {
      message.error(extractApiErrorMessage(error, t('Failed to load clone tasks')));
    }
  };

  const handlePause = async (record: CloneTaskItem) => {
    try {
      await api.request({
        url: 'dataCloner:pause',
        method: 'post',
        data: { taskId: record.id },
      });
      message.success(t('Pause signal sent'));
      await fetchTasks();
    } catch (error: unknown) {
      message.error(extractApiErrorMessage(error, t('Failed to load clone tasks')));
    }
  };

  const handleDelete = async (record: CloneTaskItem) => {
    try {
      await api.request({
        url: 'clone_tasks:destroy',
        method: 'post',
        params: { filterByTk: record.id },
      });
      message.success(t('Task deleted'));
      await fetchTasks();
    } catch (error: unknown) {
      message.error(extractApiErrorMessage(error, t('Failed to load clone tasks')));
    }
  };

  const dataSourceOptions = dataSources.map((ds) => ({
    label: ds.displayName ? `${ds.displayName} (${ds.key})` : ds.key,
    value: ds.key,
  }));

  const tableOptions = validatedTables.map((tbl) => ({
    label: `${tbl.tableName} (${tbl.sortColumn})`,
    value: tbl.tableName,
  }));

  const columns: TableColumnsType<CloneTaskItem> = [
    { title: t('ID'), dataIndex: 'id', key: 'id', width: 80 },
    { title: t('Source'), dataIndex: 'source_datasource_key', key: 'source' },
    { title: t('Target'), dataIndex: 'target_datasource_key', key: 'target' },
    {
      title: t('Tables'),
      key: 'tables_progress',
      render: (_value: unknown, record: CloneTaskItem) =>
        `${Number(record.completed_tables || 0)} / ${Number(record.total_tables || 0)}`,
    },
    {
      title: t('Workflow Execution'),
      dataIndex: 'execution_id',
      key: 'execution_id',
      render: (executionId: number | null | undefined, record: CloneTaskItem) => {
        if (executionId) {
          const openExecution = () => {
            window.location.assign(`/admin/settings/workflow/executions/${executionId}`);
          };
          return (
            <Tag
              color="purple"
              role="link"
              tabIndex={0}
              aria-label={`${t('Workflow Execution')} #${executionId}`}
              style={{ cursor: 'pointer' }}
              onClick={openExecution}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openExecution();
                }
              }}
            >
              #{executionId}
            </Tag>
          );
        }
        if (record.status === 'queued') {
          return <Tag color="cyan">{t('queued')}</Tag>;
        }
        return t('N/A');
      },
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      render: (status: string) => <Tag color={TASK_STATUS_COLORS[status] || 'default'}>{t(status)}</Tag>,
    },
    {
      title: t('Actions'),
      key: 'action',
      render: (_value: unknown, record: CloneTaskItem) => {
        const active = isActiveStatus(record.status);
        return (
          <Space wrap>
            {!active && record.status !== 'completed' && (
              <Button
                size="small"
                type="primary"
                aria-label={`${t('Start / Resume')} #${record.id}`}
                onClick={() => handleStart(record)}
              >
                {t('Start / Resume')}
              </Button>
            )}
            {active && (
              <Button
                size="small"
                danger
                aria-label={`${t('Pause')} #${record.id}`}
                onClick={() => handlePause(record)}
              >
                {t('Pause')}
              </Button>
            )}
            <Button
              size="small"
              aria-label={`${t('Monitor')} #${record.id}`}
              onClick={() => setSelectedTaskId(record.id)}
            >
              {t('Monitor')}
            </Button>
            {!active && (
              <Popconfirm title={t('Delete this clone task?')} onConfirm={() => handleDelete(record)}>
                <Button size="small" danger aria-label={`${t('Delete')} #${record.id}`}>
                  {t('Delete')}
                </Button>
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  if (selectedTaskId !== null) {
    const handleBackFromMonitor = () => {
      setSelectedTaskId(null);
      fetchTasks();
    };
    return <ProgressMonitor taskId={selectedTaskId} onBack={handleBackFromMonitor} />;
  }

  return (
    <Card
      title={<span id={headingId}>{t('Data Cloner Management')}</span>}
      extra={
        <Space>
          <Button onClick={() => fetchTasks()} loading={loading}>
            {t('Refresh')}
          </Button>
          <Button type="primary" onClick={() => setIsModalOpen(true)}>
            {t('Create Clone Task')}
          </Button>
        </Space>
      }
    >
      <div role="region" aria-labelledby={headingId} tabIndex={0}>
        <Table<CloneTaskItem>
          dataSource={tasks}
          columns={columns}
          rowKey="id"
          scroll={{ x: 'max-content' }}
          loading={loading}
        />
      </div>

      <Modal
        title={t('Configure Clone Task')}
        open={isModalOpen}
        confirmLoading={submitting}
        onCancel={handleCloseModal}
        onOk={() => form.submit()}
        destroyOnClose
      >
        <Form<CreateCloneFormValues>
          form={form}
          layout="vertical"
          initialValues={{ chunkSize: 1000 }}
          onFinish={handleCreateAndValidate}
        >
          <Form.Item
            label={t('Source DataSource')}
            name="source"
            rules={[{ required: true, message: t('Select source datasource') }]}
          >
            <Select
              placeholder={t('Select source datasource')}
              options={dataSourceOptions}
              onChange={() => setValidatedTables([])}
            />
          </Form.Item>
          <Form.Item
            label={t('Target DataSource')}
            name="target"
            rules={[{ required: true, message: t('Select target datasource') }]}
          >
            <Select
              placeholder={t('Select target datasource')}
              options={dataSourceOptions}
              onChange={() => setValidatedTables([])}
            />
          </Form.Item>
          <Form.Item>
            <Button onClick={handleInspectSchema} loading={validatingSchema}>
              {t('Validate Schema')}
            </Button>
          </Form.Item>
          <Form.Item label={t('Tables to Clone')} name="tables" extra={t('Leave empty to clone all compatible tables')}>
            <Select
              mode="multiple"
              allowClear
              options={tableOptions}
              placeholder={t('Leave empty to clone all compatible tables')}
            />
          </Form.Item>
          <Form.Item label={t('Chunk Size')} name="chunkSize" extra={t('Records per batch (1 - 50,000)')}>
            <InputNumber min={1} max={50000} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
};
