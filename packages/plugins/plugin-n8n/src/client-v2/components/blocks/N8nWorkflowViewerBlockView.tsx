// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Empty,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { DesktopOutlined, EyeOutlined, HistoryOutlined, PartitionOutlined, ReloadOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { InstanceProvider, useCurrentInstance } from '../../context/InstanceContext';
import { isAbortError, runN8nSequentialRequest, useN8nRequest } from '../../hooks/useN8nRequest';
import { N8nEmbeddedPreview } from '../N8nEmbeddedPreview';
import { WorkflowCanvas } from '../WorkflowCanvas';
import { ExecutionDetail, type ExecutionDetailRecord } from '../ExecutionList';
import { buildN8nOpenWorkflowCommand, normalizeN8nPreviewDemoUrl } from '../../../shared/embed-preview';
import { useT } from '../../locale';
import { formatDuration, getApiErrorMessage, unwrapListPayload } from '../utils';

export interface N8nWorkflowViewerBlockProps {
  instanceId?: number;
  workflowId?: string;
  defaultMode?: 'embed' | 'canvas' | 'executions';
  height?: number;
}

interface WorkflowSummary {
  id: string;
  name: string;
  active?: boolean;
  nodes?: Array<Record<string, unknown>>;
  connections?: Record<string, unknown>;
}

const WorkflowViewerInner: React.FC<N8nWorkflowViewerBlockProps> = ({
  workflowId: configuredWorkflowId,
  defaultMode = 'embed',
  height = 500,
}) => {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const api = useApp().apiClient;
  const { instanceId, currentInstance } = useCurrentInstance();

  const { data: listData, loading: listLoading, refresh: refreshList } = useN8nRequest('n8nWorkflows', 'list');
  const workflows = useMemo(() => unwrapListPayload<WorkflowSummary>(listData), [listData]);

  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | undefined>(configuredWorkflowId);
  const [mode, setMode] = useState<'embed' | 'canvas' | 'executions'>(defaultMode);
  const [workflowDetail, setWorkflowDetail] = useState<WorkflowSummary | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [executions, setExecutions] = useState<ExecutionDetailRecord[]>([]);
  const [execLoading, setExecLoading] = useState(false);
  const [drawerExec, setDrawerExec] = useState<ExecutionDetailRecord | null>(null);
  const loadCtrlRef = useRef<AbortController>();

  useEffect(() => {
    if (configuredWorkflowId) {
      setSelectedWorkflowId(configuredWorkflowId);
    } else if (!selectedWorkflowId && workflows.length > 0) {
      setSelectedWorkflowId(workflows[0].id);
    }
  }, [configuredWorkflowId, selectedWorkflowId, workflows]);

  const loadWorkflowDetail = useCallback(
    async (wfId: string, signal?: AbortSignal, isReload = false, resetErrorBudget = false) => {
      if (!instanceId || !wfId) return;
      setDetailLoading(true);
      try {
        const res = await runN8nSequentialRequest(
          api,
          JSON.stringify([instanceId, 'n8nWorkflows', 'get', wfId]),
          (reqSignal) =>
            api.request({
              url: 'n8nWorkflows:get',
              params: { instanceId, filterByTk: wfId },
              signal: reqSignal,
            }),
          {
            signal,
            isReload,
            resetErrorBudget,
            onAttemptStart: () => {
              if (!signal?.aborted) setDetailLoading(true);
            },
            onAttemptError: () => {
              if (!signal?.aborted) setDetailLoading(false);
            },
          },
        );
        if (!signal?.aborted) {
          setWorkflowDetail((res?.data?.data ?? res?.data ?? null) as WorkflowSummary | null);
        }
      } catch (err: unknown) {
        if (!signal?.aborted && !isAbortError(err)) {
          message.error(getApiErrorMessage(err, tRef.current('Failed to load workflow')));
        }
      } finally {
        if (!signal?.aborted) {
          setDetailLoading(false);
        }
      }
    },
    [api, instanceId],
  );

  const loadExecutions = useCallback(
    async (wfId: string, signal?: AbortSignal, isReload = false, resetErrorBudget = false) => {
      if (!instanceId || !wfId) return;
      setExecLoading(true);
      try {
        const res = await runN8nSequentialRequest(
          api,
          JSON.stringify([instanceId, 'n8nExecutions', 'list', '', wfId, '']),
          (reqSignal) =>
            api.request({
              url: 'n8nExecutions:list',
              params: { instanceId, workflowId: wfId, limit: 25, filter: { workflowId: wfId, limit: 25 } },
              signal: reqSignal,
            }),
          {
            signal,
            isReload,
            resetErrorBudget,
            onAttemptStart: () => {
              if (!signal?.aborted) setExecLoading(true);
            },
            onAttemptError: () => {
              if (!signal?.aborted) setExecLoading(false);
            },
          },
        );
        if (!signal?.aborted) {
          setExecutions(unwrapListPayload<ExecutionDetailRecord>(res?.data));
        }
      } catch (err: unknown) {
        if (!signal?.aborted && !isAbortError(err)) {
          message.error(getApiErrorMessage(err, tRef.current('Failed to load executions')));
        }
      } finally {
        if (!signal?.aborted) {
          setExecLoading(false);
        }
      }
    },
    [api, instanceId],
  );

  const runViewerLoad = useCallback(
    async (wfId: string, isReload = false, resetErrorBudget = false) => {
      loadCtrlRef.current?.abort();
      const ctrl = new AbortController();
      loadCtrlRef.current = ctrl;
      await loadWorkflowDetail(wfId, ctrl.signal, isReload, resetErrorBudget);
      if (!ctrl.signal.aborted && mode === 'executions') {
        await loadExecutions(wfId, ctrl.signal, isReload, resetErrorBudget);
      }
    },
    [loadExecutions, loadWorkflowDetail, mode],
  );

  useEffect(() => {
    if (selectedWorkflowId && instanceId) {
      runViewerLoad(selectedWorkflowId, false, false);
    }
    return () => {
      loadCtrlRef.current?.abort();
    };
  }, [selectedWorkflowId, instanceId, runViewerLoad]);

  const handleOpenExecution = useCallback(
    async (execId: string) => {
      if (!instanceId) return;
      try {
        const res = await api.request({
          url: 'n8nExecutions:get',
          params: { instanceId, filterByTk: execId },
        });
        const record = (res?.data?.data ?? res?.data ?? null) as ExecutionDetailRecord | null;
        setDrawerExec(record);
      } catch (err: unknown) {
        message.error(getApiErrorMessage(err, t('Failed to load execution details')));
      }
    },
    [api, instanceId, t],
  );

  const hasPreview = Boolean(normalizeN8nPreviewDemoUrl(currentInstance?.previewUrl));
  const embedCommand = useMemo(
    () => (workflowDetail ? buildN8nOpenWorkflowCommand(workflowDetail) : null),
    [workflowDetail],
  );

  if (!instanceId) {
    return <Alert type="info" showIcon message={t('No n8n instance selected')} />;
  }

  const execColumns: ColumnsType<ExecutionDetailRecord> = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 90,
      render: (id: string) => <Typography.Text code>#{id}</Typography.Text>,
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (status?: string) => (
        <Tag color={status === 'success' ? 'green' : status === 'error' ? 'red' : 'blue'}>{status || '-'}</Tag>
      ),
    },
    {
      title: t('Mode'),
      dataIndex: 'mode',
      key: 'mode',
      width: 110,
      render: (m?: string) => <Tag>{m || '-'}</Tag>,
    },
    {
      title: t('Duration'),
      key: 'duration',
      width: 110,
      render: (_: unknown, r: ExecutionDetailRecord) => {
        if (r.durationMs !== undefined) return formatDuration(r.durationMs);
        if (r.startedAt && r.stoppedAt) {
          return formatDuration(new Date(r.stoppedAt).getTime() - new Date(r.startedAt).getTime());
        }
        return '-';
      },
    },
    {
      title: t('Started At'),
      dataIndex: 'startedAt',
      key: 'startedAt',
      render: (d?: string) => (d ? new Date(d).toLocaleString() : '-'),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 90,
      render: (_: unknown, r: ExecutionDetailRecord) => (
        <Button size="small" icon={<EyeOutlined />} onClick={() => handleOpenExecution(r.id)} />
      ),
    },
  ];

  return (
    <Card
      size="small"
      title={
        <Space wrap size={8}>
          <PartitionOutlined />
          <Select
            style={{ minWidth: 240 }}
            size="small"
            showSearch
            loading={listLoading}
            value={selectedWorkflowId}
            placeholder={t('Select Workflow')}
            onChange={(val) => setSelectedWorkflowId(val)}
            options={workflows.map((wf) => ({ label: wf.name, value: wf.id }))}
            filterOption={(input, opt) => (opt?.label as string)?.toLowerCase().includes(input.toLowerCase())}
          />
          {workflowDetail && (
            <Tag color={workflowDetail.active ? 'success' : 'default'}>
              {workflowDetail.active ? t('Active') : t('Inactive')}
            </Tag>
          )}
        </Space>
      }
      extra={
        <Space wrap size={8}>
          <Segmented
            size="small"
            value={mode}
            onChange={(v) => setMode(v as 'embed' | 'canvas' | 'executions')}
            options={[
              {
                label: (
                  <Space size={4}>
                    <DesktopOutlined />
                    <span>{t('Readonly Embed')}</span>
                  </Space>
                ),
                value: 'embed',
                disabled: !hasPreview,
              },
              {
                label: (
                  <Space size={4}>
                    <PartitionOutlined />
                    <span>{t('Topology Canvas')}</span>
                  </Space>
                ),
                value: 'canvas',
              },
              {
                label: (
                  <Space size={4}>
                    <HistoryOutlined />
                    <span>{t('Recent Executions')}</span>
                  </Space>
                ),
                value: 'executions',
              },
            ]}
          />
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={listLoading || detailLoading || execLoading}
            onClick={async () => {
              await refreshList({ resetErrorBudget: true });
              if (selectedWorkflowId) {
                await runViewerLoad(selectedWorkflowId, true, true);
              }
            }}
          />
        </Space>
      }
    >
      {!selectedWorkflowId ? (
        <Empty description={t('No workflow selected')} />
      ) : (
        <Spin spinning={detailLoading}>
          {mode === 'embed' && hasPreview ? (
            <N8nEmbeddedPreview
              previewUrl={currentInstance?.previewUrl}
              command={embedCommand}
              externalUrl={
                currentInstance?.baseUrl
                  ? `${currentInstance.baseUrl.replace(/\/+$/, '')}/workflow/${selectedWorkflowId}`
                  : null
              }
              height={height}
              title={workflowDetail?.name}
            />
          ) : mode === 'executions' ? (
            <Table
              dataSource={executions}
              columns={execColumns}
              rowKey="id"
              loading={execLoading}
              size="small"
              pagination={{ pageSize: 10 }}
            />
          ) : (
            <div style={{ height }}>
              <WorkflowCanvas workflow={workflowDetail} />
            </div>
          )}
        </Spin>
      )}

      <Drawer
        title={drawerExec ? `${t('Execution Detail')} #${drawerExec.id}` : t('Execution Detail')}
        open={!!drawerExec}
        onClose={() => setDrawerExec(null)}
        width={900}
      >
        <ExecutionDetail
          detail={drawerExec}
          previewUrl={currentInstance?.previewUrl}
          baseUrl={currentInstance?.baseUrl}
        />
      </Drawer>
    </Card>
  );
};

export const N8nWorkflowViewerBlockView: React.FC<N8nWorkflowViewerBlockProps> = (props) => (
  <InstanceProvider initialInstanceId={props.instanceId ?? null}>
    <WorkflowViewerInner {...props} />
  </InstanceProvider>
);
