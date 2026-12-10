// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Collapse,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Timeline,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  DesktopOutlined,
  ExportOutlined,
  EyeOutlined,
  FileTextOutlined,
  NodeIndexOutlined,
  PartitionOutlined,
  PlayCircleOutlined,
  RedoOutlined,
  ReloadOutlined,
  SearchOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { WorkflowCanvas } from './WorkflowCanvas';
import { N8nEmbeddedPreview } from './N8nEmbeddedPreview';
import { buildN8nOpenExecutionPreviewCommand, normalizeN8nPreviewDemoUrl } from '../../shared/embed-preview';
import { useN8nRequest } from '../hooks/useN8nRequest';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { formatDuration, getApiErrorMessage, unwrapListPayload } from './utils';

const statusColors: Record<string, string> = {
  success: 'green',
  error: 'red',
  running: 'blue',
  waiting: 'gold',
  new: 'cyan',
};

const statusIcons: Record<string, React.ReactNode> = {
  success: <CheckCircleOutlined style={{ color: '#52c41a' }} />,
  error: <CloseCircleOutlined style={{ color: '#ff4d4f' }} />,
  running: <PlayCircleOutlined style={{ color: '#1890ff' }} />,
  waiting: <ClockCircleOutlined style={{ color: '#faad14' }} />,
};

interface ExecutionRunNodeEntry {
  startTime?: number;
  executionTime?: number;
  executionStatus?: string;
  error?: { message?: string; description?: string };
  data?: {
    main?: Array<Array<Record<string, unknown>> | null>;
  };
}

export interface ExecutionDetailRecord {
  id: string;
  executionId?: string;
  workflowId?: string;
  workflowName?: string;
  status?: string;
  mode?: string;
  startedAt?: string;
  stoppedAt?: string;
  durationMs?: number;
  workflowData?: {
    id?: string;
    name?: string;
    nodes?: Array<Record<string, unknown>>;
    connections?: Record<string, unknown>;
  };
  data?: {
    resultData?: {
      runData?: Record<string, ExecutionRunNodeEntry[]>;
      error?: { message?: string };
      lastNodeExecuted?: string;
    };
    data?: {
      resultData?: {
        runData?: Record<string, ExecutionRunNodeEntry[]>;
        error?: { message?: string };
      };
    };
  };
}

interface WorkflowOptionItem {
  id: string | number;
  name: string;
}

export const ExecutionDetail: React.FC<{
  detail: ExecutionDetailRecord | null;
  previewUrl?: string | null;
  baseUrl?: string | null;
  onRetry?: (id: string) => void;
}> = ({ detail, previewUrl, baseUrl, onRetry }) => {
  const t = useT();
  const hasEmbeddedPreview = Boolean(normalizeN8nPreviewDemoUrl(previewUrl));
  const [view, setView] = useState<'embed' | 'canvas' | 'timeline' | 'json'>(hasEmbeddedPreview ? 'embed' : 'timeline');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [nodeSearch, setNodeSearch] = useState('');

  const data = detail?.data;
  const runData = data?.resultData?.runData || data?.data?.resultData?.runData;
  const globalError = data?.resultData?.error || data?.data?.resultData?.error;

  const nodeExecutions = useMemo(() => {
    if (!runData) return [];
    const nodes: Array<{
      name: string;
      status: 'success' | 'error';
      startTime: number;
      executionTime: number;
      error?: string;
      itemCount: number;
      outputData?: unknown;
    }> = [];

    for (const [nodeName, runs] of Object.entries(runData)) {
      if (!Array.isArray(runs)) continue;
      for (const run of runs) {
        const items = run.data?.main?.flatMap((m) => m || []) || [];
        nodes.push({
          name: nodeName,
          status: run.error ? 'error' : 'success',
          startTime: run.startTime || 0,
          executionTime: run.executionTime || 0,
          error: run.error?.message,
          itemCount: items.length,
          outputData: run.data,
        });
      }
    }

    return nodes.sort((a, b) => a.startTime - b.startTime);
  }, [runData]);

  const filteredNodeExecutions = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return nodeExecutions.filter((n) => {
      if (errorsOnly && n.status !== 'error') return false;
      if (q && !n.name.toLowerCase().includes(q) && !(n.error || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [nodeExecutions, errorsOnly, nodeSearch]);

  const embedCommand = useMemo(() => (detail ? buildN8nOpenExecutionPreviewCommand(detail) : null), [detail]);

  const externalExecutionUrl = useMemo(() => {
    if (!baseUrl || !detail?.workflowId || !detail?.id) return null;
    return `${baseUrl.replace(/\/+$/, '')}/workflow/${encodeURIComponent(
      String(detail.workflowId),
    )}/executions/${encodeURIComponent(String(detail.id))}`;
  }, [baseUrl, detail?.id, detail?.workflowId]);

  const copyJson = async (payload: unknown) => {
    try {
      await navigator.clipboard?.writeText(JSON.stringify(payload, null, 2));
      message.success(t('Copied to clipboard'));
    } catch {
      message.warning(t('Copy failed'));
    }
  };

  if (!detail) return null;

  const executionStatus = detail.status || 'unknown';
  const workflowName = detail.workflowData?.name || detail.workflowName || `#${detail.workflowId || ''}`;
  const startedAt = detail.startedAt ? new Date(detail.startedAt).toLocaleString() : '-';
  const duration =
    detail.startedAt && detail.stoppedAt
      ? formatDuration(new Date(detail.stoppedAt).getTime() - new Date(detail.startedAt).getTime())
      : detail.durationMs
        ? formatDuration(detail.durationMs)
        : '-';

  const effectiveView = view === 'embed' && !hasEmbeddedPreview ? 'timeline' : view;

  return (
    <div>
      <Card size="small" style={{ marginBottom: 16 }}>
        <div
          style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'center', justifyContent: 'space-between' }}
        >
          <Space wrap size={20}>
            <div>
              {statusIcons[executionStatus] || statusIcons.waiting}
              <Tag color={statusColors[executionStatus]} style={{ marginLeft: 8, textTransform: 'capitalize' }}>
                {executionStatus}
              </Tag>
            </div>
            <div>
              <span style={{ color: '#999', fontSize: 12 }}>{t('Workflow')}</span>
              <div style={{ fontWeight: 600 }}>{workflowName}</div>
            </div>
            <div>
              <span style={{ color: '#999', fontSize: 12 }}>{t('Started')}</span>
              <div>{startedAt}</div>
            </div>
            <div>
              <span style={{ color: '#999', fontSize: 12 }}>{t('Duration')}</span>
              <div style={{ fontWeight: 600 }}>{duration}</div>
            </div>
            {detail.mode ? (
              <div>
                <span style={{ color: '#999', fontSize: 12 }}>{t('Mode')}</span>
                <div>{detail.mode}</div>
              </div>
            ) : null}
          </Space>
          <Space>
            {executionStatus === 'error' && onRetry ? (
              <Popconfirm title={t('Retry this execution?')} onConfirm={() => onRetry(detail.id)}>
                <Button size="small" type="primary" icon={<RedoOutlined />}>
                  {t('Retry')}
                </Button>
              </Popconfirm>
            ) : null}
            {externalExecutionUrl ? (
              <Button
                size="small"
                icon={<ExportOutlined />}
                href={externalExecutionUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('Open in n8n')}
              </Button>
            ) : null}
          </Space>
        </div>
      </Card>

      {globalError ? (
        <Card size="small" style={{ marginBottom: 16, borderColor: '#ffccc7', backgroundColor: '#fff2f0' }}>
          <div style={{ color: '#cf1322', fontWeight: 600, marginBottom: 4 }}>
            <CloseCircleOutlined /> {t('Error')}
          </div>
          <div style={{ color: '#cf1322', fontSize: 13 }}>{globalError.message || JSON.stringify(globalError)}</div>
        </Card>
      ) : null}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 12,
        }}
      >
        <Space wrap>
          {hasEmbeddedPreview ? (
            <Button
              type={effectiveView === 'embed' ? 'primary' : 'default'}
              size="small"
              icon={<DesktopOutlined />}
              onClick={() => setView('embed')}
            >
              {t('Embedded Execution (Readonly)')}
            </Button>
          ) : null}
          <Button
            type={effectiveView === 'timeline' ? 'primary' : 'default'}
            size="small"
            icon={<NodeIndexOutlined />}
            onClick={() => setView('timeline')}
          >
            {t('Node Timeline')} ({nodeExecutions.length})
          </Button>
          {detail.workflowData ? (
            <Button
              type={effectiveView === 'canvas' ? 'primary' : 'default'}
              size="small"
              icon={<PartitionOutlined />}
              onClick={() => setView('canvas')}
            >
              {t('Flow')}
            </Button>
          ) : null}
          <Button
            type={effectiveView === 'json' ? 'primary' : 'default'}
            size="small"
            icon={<FileTextOutlined />}
            onClick={() => setView('json')}
          >
            JSON
          </Button>
        </Space>

        {effectiveView === 'timeline' ? (
          <Space wrap>
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder={t('Filter nodes...')}
              value={nodeSearch}
              onChange={(e) => setNodeSearch(e.target.value)}
              style={{ width: 170 }}
            />
            <Space size={4}>
              <Switch size="small" checked={errorsOnly} onChange={setErrorsOnly} />
              <Typography.Text style={{ fontSize: 12 }}>{t('Errors Only')}</Typography.Text>
            </Space>
          </Space>
        ) : null}

        {effectiveView === 'json' ? (
          <Button size="small" icon={<CopyOutlined />} onClick={() => copyJson(detail)}>
            {t('Copy JSON')}
          </Button>
        ) : null}
      </div>

      {effectiveView === 'embed' && (
        <div style={{ border: '1px solid #f0f0f0', borderRadius: 6, overflow: 'hidden', height: 560 }}>
          <N8nEmbeddedPreview
            previewUrl={previewUrl}
            command={embedCommand}
            externalUrl={externalExecutionUrl}
            height={515}
            title={`${t('Execution')} #${detail.id}`}
          />
        </div>
      )}

      {effectiveView === 'canvas' && detail.workflowData && (
        <div style={{ border: '1px solid #f0f0f0', borderRadius: 6, overflow: 'hidden', height: 520 }}>
          <WorkflowCanvas workflow={detail.workflowData} />
        </div>
      )}

      {effectiveView === 'timeline' &&
        (filteredNodeExecutions.length > 0 ? (
          <Timeline
            items={filteredNodeExecutions.map((node) => ({
              color: node.status === 'error' ? 'red' : 'green',
              dot:
                node.status === 'error' ? (
                  <CloseCircleOutlined style={{ fontSize: 14 }} />
                ) : (
                  <CheckCircleOutlined style={{ fontSize: 14 }} />
                ),
              children: (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{node.name}</span>
                    <Space size={8}>
                      <span style={{ fontSize: 11, color: '#999' }}>
                        {node.executionTime}ms
                        {node.itemCount > 0 ? ` · ${node.itemCount} items` : ''}
                      </span>
                      {node.outputData ? (
                        <Button
                          type="text"
                          size="small"
                          aria-label={t('Copy JSON')}
                          icon={<CopyOutlined />}
                          onClick={() => copyJson(node.outputData)}
                        />
                      ) : null}
                    </Space>
                  </div>
                  {node.error ? (
                    <div
                      style={{
                        marginTop: 4,
                        padding: '4px 8px',
                        background: '#fff2f0',
                        border: '1px solid #ffccc7',
                        borderRadius: 4,
                        color: '#cf1322',
                        fontSize: 12,
                      }}
                    >
                      {node.error}
                    </div>
                  ) : null}
                  {node.outputData ? (
                    <Collapse
                      size="small"
                      ghost
                      items={[
                        {
                          key: 'output',
                          label: <span style={{ fontSize: 11, color: '#1890ff' }}>{t('Output Data')}</span>,
                          children: (
                            <pre
                              style={{
                                fontSize: 11,
                                maxHeight: 200,
                                overflow: 'auto',
                                margin: 0,
                                background: '#fafafa',
                                padding: 8,
                                borderRadius: 4,
                              }}
                            >
                              {JSON.stringify(node.outputData, null, 2)}
                            </pre>
                          ),
                        },
                      ]}
                    />
                  ) : null}
                </div>
              ),
            }))}
          />
        ) : (
          <Empty description={t('No node execution data available')} />
        ))}

      {effectiveView === 'json' && (
        <pre style={{ fontSize: 12, overflow: 'auto', maxHeight: 'calc(100vh - 300px)', margin: 0 }}>
          {JSON.stringify(detail, null, 2)}
        </pre>
      )}
    </div>
  );
};

export const ExecutionList: React.FC<{ defaultWorkflowId?: string }> = ({ defaultWorkflowId }) => {
  const t = useT();
  const api = useApp().apiClient;
  const { instanceId, currentInstance, executionWorkflowFilter, setExecutionWorkflowFilter } = useCurrentInstance();

  const [sourceMode, setSourceMode] = useState<'live' | 'history'>('live');
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [workflowFilter, setWorkflowFilter] = useState<string | undefined>(defaultWorkflowId);
  const [modeFilter, setModeFilter] = useState<string | undefined>();
  const [minDurationMs, setMinDurationMs] = useState<number>(0);
  const [searchText, setSearchText] = useState('');

  // Live cursor pagination state
  const [liveItems, setLiveItems] = useState<ExecutionDetailRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);

  // History DB pagination state
  const [historyItems, setHistoryItems] = useState<ExecutionDetailRecord[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<ExecutionDetailRecord | null>(null);

  useEffect(() => {
    if (executionWorkflowFilter) {
      setWorkflowFilter(executionWorkflowFilter);
      setExecutionWorkflowFilter(undefined);
    }
  }, [executionWorkflowFilter, setExecutionWorkflowFilter]);

  const { data: workflowsData } = useN8nRequest('n8nWorkflows', 'list');
  const workflows: WorkflowOptionItem[] = useMemo(
    () => unwrapListPayload<WorkflowOptionItem>(workflowsData),
    [workflowsData],
  );

  const workflowNameById = useMemo(() => {
    const map = new Map<string, string>();
    workflows.forEach((w) => map.set(String(w.id), w.name));
    return map;
  }, [workflows]);

  const fetchLive = useCallback(
    async (cursor?: string) => {
      if (!instanceId) return;
      setLiveLoading(true);
      try {
        const filter: Record<string, unknown> = { limit: 25 };
        if (statusFilter) filter.status = statusFilter;
        if (workflowFilter) filter.workflowId = workflowFilter;
        if (cursor) filter.cursor = cursor;

        const res = await api.request({
          url: 'n8nExecutions:list',
          params: { instanceId, filter },
        });
        const body = (res?.data?.data ?? res?.data) as
          | { data?: ExecutionDetailRecord[]; nextCursor?: string }
          | undefined;
        const rows = Array.isArray(body?.data) ? body.data : unwrapListPayload<ExecutionDetailRecord>(body);
        setLiveItems((prev) => (cursor ? [...prev, ...rows] : rows));
        setNextCursor(body?.nextCursor || null);
      } catch (err) {
        message.error(getApiErrorMessage(err, t('Failed')));
      } finally {
        setLiveLoading(false);
      }
    },
    [api, instanceId, statusFilter, t, workflowFilter],
  );

  const fetchHistory = useCallback(
    async (targetPage = historyPage) => {
      if (!instanceId) return;
      setHistoryLoading(true);
      try {
        const filter: Record<string, unknown> = {};
        if (statusFilter) filter.status = statusFilter;
        if (workflowFilter) filter.workflowId = workflowFilter;
        if (modeFilter) filter.mode = modeFilter;
        if (minDurationMs > 0) filter.minDurationMs = minDurationMs;
        if (searchText.trim()) filter.search = searchText.trim();

        const res = await api.request({
          url: 'n8nExecutions:history',
          params: { instanceId, page: targetPage, pageSize: 20, filter },
        });
        const body = (res?.data?.data ?? res?.data) as {
          data?: ExecutionDetailRecord[];
          meta?: { count?: number };
        };
        const rows = Array.isArray(body?.data) ? body.data : unwrapListPayload<ExecutionDetailRecord>(body);
        setHistoryItems(rows);
        setHistoryTotal(Number(body?.meta?.count ?? rows.length));
      } catch (err) {
        message.error(getApiErrorMessage(err, t('Failed')));
      } finally {
        setHistoryLoading(false);
      }
    },
    [api, historyPage, instanceId, minDurationMs, modeFilter, searchText, statusFilter, t, workflowFilter],
  );

  useEffect(() => {
    setSelectedRowKeys([]);
    if (sourceMode === 'live') {
      fetchLive();
    } else {
      fetchHistory(historyPage);
    }
  }, [fetchHistory, fetchLive, historyPage, sourceMode]);

  const filteredLiveExecutions = useMemo(() => {
    let res = liveItems;
    if (modeFilter) {
      res = res.filter((e) => e.mode === modeFilter);
    }
    if (minDurationMs > 0) {
      res = res.filter((e) => {
        if (!e.startedAt || !e.stoppedAt) return false;
        return new Date(e.stoppedAt).getTime() - new Date(e.startedAt).getTime() >= minDurationMs;
      });
    }
    if (searchText.trim()) {
      const q = searchText.trim().toLowerCase();
      res = res.filter((e) => {
        const wfLabel = e.workflowData?.name || workflowNameById.get(String(e.workflowId || '')) || '';
        return String(e.id).includes(q) || wfLabel.toLowerCase().includes(q) || String(e.workflowId || '').includes(q);
      });
    }
    return res;
  }, [liveItems, minDurationMs, modeFilter, searchText, workflowNameById]);

  const refreshActiveList = useCallback(() => {
    if (sourceMode === 'live') {
      fetchLive();
    } else {
      fetchHistory(historyPage);
    }
  }, [fetchHistory, fetchLive, historyPage, sourceMode]);

  const handleRetry = async (id: string) => {
    try {
      await api.request({ url: 'n8nExecutions:retry', method: 'post', params: { instanceId, filterByTk: id } });
      message.success(t('Retry initiated'));
      refreshActiveList();
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleStop = async (id: string) => {
    try {
      await api.request({ url: 'n8nExecutions:stop', method: 'post', params: { instanceId, filterByTk: id } });
      message.success(t('Execution stopped'));
      refreshActiveList();
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleDestroy = async (id: string) => {
    try {
      await api.request({ url: 'n8nExecutions:destroy', method: 'post', params: { instanceId, filterByTk: id } });
      message.success(t('Deleted'));
      refreshActiveList();
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const handleBulkAction = async (action: 'retry' | 'destroy') => {
    if (selectedRowKeys.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await api.request({
        url: 'n8nExecutions:bulkAction',
        method: 'post',
        params: { instanceId },
        data: { action, ids: selectedRowKeys.map(String) },
      });
      const out = (res?.data?.data ?? res?.data) as { succeeded?: string[]; failed?: Array<{ id: string }> };
      message.success(
        `${t('Completed')}: ${out.succeeded?.length ?? 0}${
          out.failed?.length ? ` · ${t('Failed')}: ${out.failed.length}` : ''
        }`,
      );
      setSelectedRowKeys([]);
      refreshActiveList();
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleViewDetail = async (id: string) => {
    try {
      const res = await api.request({ url: 'n8nExecutions:get', params: { instanceId, filterByTk: id } });
      const payload = (res?.data?.data ?? res?.data) as ExecutionDetailRecord | null;
      setDetail(payload);
      setDetailOpen(true);
    } catch (err) {
      message.error(getApiErrorMessage(err, t('Failed')));
    }
  };

  const columns: ColumnsType<ExecutionDetailRecord> = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 90,
      render: (id: string) => <Typography.Link onClick={() => handleViewDetail(id)}>#{id}</Typography.Link>,
    },
    {
      title: t('Workflow'),
      dataIndex: 'workflowId',
      key: 'workflowId',
      render: (wfId: string | undefined, record: ExecutionDetailRecord) =>
        record.workflowData?.name ||
        record.workflowName ||
        (wfId ? workflowNameById.get(String(wfId)) : null) ||
        `#${wfId || ''}`,
    },
    {
      title: t('Mode'),
      dataIndex: 'mode',
      key: 'mode',
      width: 100,
      render: (mode?: string) => (mode ? <Tag>{mode}</Tag> : '-'),
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (status = 'unknown') => (
        <span>
          {statusIcons[status]} <Badge color={statusColors[status] || 'default'} text={status} />
        </span>
      ),
    },
    {
      title: t('Started'),
      dataIndex: 'startedAt',
      key: 'startedAt',
      width: 180,
      render: (v?: string) => (v ? new Date(v).toLocaleString() : ''),
    },
    {
      title: t('Duration'),
      key: 'duration',
      width: 100,
      render: (_val: unknown, record: ExecutionDetailRecord) => {
        if (typeof record.durationMs === 'number' && record.durationMs > 0) {
          return formatDuration(record.durationMs);
        }
        if (!record.startedAt || !record.stoppedAt) return '-';
        const ms = new Date(record.stoppedAt).getTime() - new Date(record.startedAt).getTime();
        return formatDuration(ms);
      },
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 150,
      render: (_val: unknown, record: ExecutionDetailRecord) => (
        <Space size={2}>
          <Button
            type="link"
            size="small"
            aria-label={t('Execution')}
            icon={<EyeOutlined />}
            onClick={() => handleViewDetail(record.id)}
          />
          {record.status === 'error' ? (
            <Popconfirm title={t('Retry this execution?')} onConfirm={() => handleRetry(record.id)}>
              <Button type="link" size="small" aria-label={t('Retry')} icon={<RedoOutlined />} />
            </Popconfirm>
          ) : null}
          {record.status === 'running' || record.status === 'waiting' ? (
            <Popconfirm title={t('Stop this execution?')} onConfirm={() => handleStop(record.id)}>
              <Button type="link" size="small" danger aria-label={t('Stop')} icon={<StopOutlined />} />
            </Popconfirm>
          ) : null}
          <Popconfirm title={t('Delete this execution?')} onConfirm={() => handleDestroy(record.id)}>
            <Button type="link" size="small" danger aria-label={t('Delete')} icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const dataSource = sourceMode === 'live' ? filteredLiveExecutions : historyItems;

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
          marginBottom: 14,
        }}
      >
        <Space wrap>
          <Segmented
            value={sourceMode}
            onChange={(val) => setSourceMode(val as 'live' | 'history')}
            options={[
              { label: t('Live API'), value: 'live' },
              { label: t('History Search (DB)'), value: 'history' },
            ]}
          />
          <Select
            placeholder={t('Status')}
            allowClear
            value={statusFilter}
            onChange={(v) => {
              setStatusFilter(v);
              setHistoryPage(1);
            }}
            style={{ width: 130 }}
            options={[
              { label: t('Success'), value: 'success' },
              { label: t('Error'), value: 'error' },
              { label: t('Running'), value: 'running' },
              { label: t('Waiting'), value: 'waiting' },
            ]}
          />
          <Select
            placeholder={t('Workflow')}
            allowClear
            showSearch
            optionFilterProp="label"
            value={workflowFilter}
            onChange={(v) => {
              setWorkflowFilter(v);
              setHistoryPage(1);
            }}
            style={{ width: 220 }}
            options={workflows.map((w) => ({ label: w.name, value: String(w.id) }))}
          />
          <Select
            placeholder={t('Mode')}
            allowClear
            value={modeFilter}
            onChange={(v) => {
              setModeFilter(v);
              setHistoryPage(1);
            }}
            style={{ width: 120 }}
            options={[
              { label: 'webhook', value: 'webhook' },
              { label: 'trigger', value: 'trigger' },
              { label: 'manual', value: 'manual' },
              { label: 'integrated', value: 'integrated' },
            ]}
          />
          <Select
            value={minDurationMs}
            onChange={(v) => {
              setMinDurationMs(v);
              setHistoryPage(1);
            }}
            style={{ width: 140 }}
            options={[
              { label: t('Any duration'), value: 0 },
              { label: `${t('Slow')} >= 500ms`, value: 500 },
              { label: `${t('Slow')} >= 2s`, value: 2000 },
              { label: `${t('Slow')} >= 10s`, value: 10000 },
            ]}
          />
          <Input.Search
            placeholder={t('Search ID or Workflow...')}
            allowClear
            value={searchText}
            onSearch={(v) => {
              setSearchText(v);
              setHistoryPage(1);
            }}
            onChange={(e) => {
              setSearchText(e.target.value);
              if (!e.target.value) setHistoryPage(1);
            }}
            style={{ width: 200 }}
            prefix={<SearchOutlined />}
          />
        </Space>

        <Space wrap>
          {selectedRowKeys.length > 0 ? (
            <>
              <Button size="small" icon={<RedoOutlined />} loading={bulkBusy} onClick={() => handleBulkAction('retry')}>
                {t('Bulk Retry')} ({selectedRowKeys.length})
              </Button>
              <Popconfirm title={t('Delete selected executions?')} onConfirm={() => handleBulkAction('destroy')}>
                <Button size="small" danger icon={<DeleteOutlined />} loading={bulkBusy}>
                  {t('Bulk Delete')} ({selectedRowKeys.length})
                </Button>
              </Popconfirm>
            </>
          ) : null}
          <Button icon={<ReloadOutlined />} onClick={refreshActiveList}>
            {t('Refresh')}
          </Button>
        </Space>
      </div>

      <Table<ExecutionDetailRecord>
        columns={columns}
        dataSource={dataSource}
        rowKey={(r) => String(r.id)}
        loading={sourceMode === 'live' ? liveLoading : historyLoading}
        rowSelection={{
          selectedRowKeys,
          onChange: setSelectedRowKeys,
        }}
        pagination={
          sourceMode === 'live'
            ? { pageSize: 25, showSizeChanger: false }
            : {
                current: historyPage,
                pageSize: 20,
                total: historyTotal,
                onChange: (p) => setHistoryPage(p),
                showTotal: (total) => `${total} executions`,
              }
        }
        size="small"
      />

      {sourceMode === 'live' && nextCursor ? (
        <div style={{ marginTop: 12, textAlign: 'center' }}>
          <Button loading={liveLoading} onClick={() => fetchLive(nextCursor)}>
            {t('Load More')}
          </Button>
        </div>
      ) : null}

      <Drawer
        title={`${t('Execution')} #${detail?.id || ''}`}
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        width="min(1140px, 92vw)"
      >
        <ExecutionDetail
          detail={detail}
          previewUrl={currentInstance?.previewUrl}
          baseUrl={currentInstance?.baseUrl}
          onRetry={handleRetry}
        />
      </Drawer>
    </div>
  );
};
