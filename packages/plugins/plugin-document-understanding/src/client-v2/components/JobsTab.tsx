// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState, useCallback } from 'react';
import {
  Alert,
  Table,
  Tag,
  Timeline,
  Button,
  Drawer,
  Select,
  Space,
  Badge,
  Popconfirm,
  Modal,
  Form,
  Input,
  Switch,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { EyeOutlined, ReloadOutlined, StopOutlined, CheckOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import { useT } from '../locale';
import { extractWorkflowRouteApp, resolveWorkflowHref } from '../workflowRoutes';
import {
  JobRunSource,
  JobState,
  JobTimelineEvent,
  PipelineDef,
  errorMessage,
  formatDateTime,
  unwrapData,
} from '../types';

const STATUS_COLORS: Record<string, string> = {
  queued: 'blue',
  pending: 'default',
  running: 'processing',
  polling: 'processing',
  waiting_input: 'warning',
  completed: 'success',
  failed: 'error',
  cancelled: 'default',
  timeout: 'error',
};

const SOURCE_COLORS: Record<string, string> = {
  public_api: 'blue',
  legacy_api: 'cyan',
  pipeline: 'purple',
  workflow: 'geekblue',
  ai_tool: 'magenta',
  admin_ui: 'green',
};

const TIMELINE_COLORS: Record<JobTimelineEvent['status'], string> = {
  info: 'blue',
  success: 'green',
  warning: 'orange',
  error: 'red',
};

interface JobFilter {
  status?: string;
  source?: string;
  pipelineId?: number;
}

export const JobsTab = ({ roleName }: { roleName?: string }) => {
  const ctx = useFlowContext();
  const api = ctx.api;
  const t = useT();
  const [data, setData] = useState<JobState[]>([]);
  const [pipelines, setPipelines] = useState<PipelineDef[]>([]);
  const [loading, setLoading] = useState(false);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [activeJob, setActiveJob] = useState<JobState | null>(null);
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined);
  const [filterSource, setFilterSource] = useState<JobRunSource | undefined>(undefined);
  const [filterPipeline, setFilterPipeline] = useState<number | undefined>(undefined);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [resumeForm] = Form.useForm();

  const statusLabels: Record<string, string> = {
    queued: t('Queued'),
    pending: t('Pending'),
    running: t('Running'),
    polling: t('Polling'),
    waiting_input: t('Waiting Input'),
    completed: t('Completed'),
    failed: t('Failed'),
    cancelled: t('Cancelled'),
    timeout: t('Timeout'),
  };

  const sourceLabels: Record<JobRunSource, string> = {
    public_api: t('Public API'),
    legacy_api: t('Legacy API'),
    pipeline: t('Pipeline'),
    workflow: t('Workflow'),
    ai_tool: t('AI Tool'),
    admin_ui: t('Admin UI'),
  };

  const fetchJobs = useCallback(async () => {
    setLoading(true);
    try {
      const filter: JobFilter = {};
      if (filterStatus) filter.status = filterStatus;
      if (filterSource) filter.source = filterSource;
      if (filterPipeline) filter.pipelineId = filterPipeline;

      const res = await api.request({
        headers: roleName ? { 'X-DU-Role': roleName } : undefined,
        url: 'docUnderstanding:listJobs',
        params: { filter: Object.keys(filter).length > 0 ? filter : undefined },
      });
      setData(unwrapData<JobState[]>(res, []));
    } finally {
      setLoading(false);
    }
  }, [api, roleName, filterStatus, filterSource, filterPipeline]);

  const fetchPipelines = useCallback(async () => {
    try {
      const res = await api.request({
        headers: roleName ? { 'X-DU-Role': roleName } : undefined,
        url: 'docUnderstanding:listPipelines',
      });
      setPipelines(unwrapData<PipelineDef[]>(res, []));
    } catch {
      // Pipeline names are only used to label rows
    }
  }, [api, roleName]);

  useEffect(() => {
    fetchPipelines();
  }, [fetchPipelines]);

  useEffect(() => {
    fetchJobs();
    const timer = setInterval(fetchJobs, 10000);
    return () => clearInterval(timer);
  }, [fetchJobs]);

  const pipelineMap = new Map(pipelines.map((p) => [p.id, p.name]));

  const formatTargetLabel = (record: JobState): string => {
    if (record.pipelineId && pipelineMap.has(record.pipelineId)) {
      return pipelineMap.get(record.pipelineId) || `#${record.pipelineId}`;
    }
    if (record.businessId && record.action) {
      return `${record.businessId}/${record.action}${record.variant ? ` (${record.variant})` : ''}`;
    }
    if (record.action) {
      return record.action;
    }
    return record.pipelineId ? `#${record.pipelineId}` : t('Direct Action');
  };

  const viewDetails = async (record: JobState) => {
    try {
      const res = await api.request({
        headers: roleName ? { 'X-DU-Role': roleName } : undefined,
        url: 'docUnderstanding:getJobStatus',
        params: { filterByTk: record.id },
      });
      setActiveJob(unwrapData<JobState>(res, record));
    } catch {
      setActiveJob(record);
    }
    setDrawerVisible(true);
  };

  const handleCancelJob = async (jobId: number) => {
    try {
      await api.request({
        headers: roleName ? { 'X-DU-Role': roleName } : undefined,
        url: 'docUnderstanding:cancelJob',
        method: 'POST',
        params: { filterByTk: jobId },
      });
      message.success(t('Job cancelled'));
      fetchJobs();
    } catch (err) {
      message.error(errorMessage(err));
    }
  };

  const handleResumeJob = async () => {
    if (!activeJob) return;
    setResuming(true);
    try {
      const values = await resumeForm.validateFields();
      await api.request({
        headers: roleName ? { 'X-DU-Role': roleName } : undefined,
        url: 'docUnderstanding:resumeJob',
        method: 'POST',
        params: { filterByTk: activeJob.id },
        data: values,
      });
      message.success(t('Job resumed'));
      setResumeOpen(false);
      fetchJobs();
      viewDetails(activeJob);
    } catch (err) {
      message.error(errorMessage(err));
    } finally {
      setResuming(false);
    }
  };

  const columns: ColumnsType<JobState> = [
    { title: t('ID'), dataIndex: 'id', width: 64 },
    {
      title: t('Source'),
      dataIndex: 'source',
      width: 150,
      render: (src: JobRunSource | undefined, record) => {
        const effective = src || 'pipeline';
        return (
          <div>
            <Tag color={SOURCE_COLORS[effective] || 'default'}>{sourceLabels[effective] || effective}</Tag>
            {(record.roleName || (record.tenantId && record.tenantId !== 'default')) && (
              <div style={{ fontSize: 11, color: '#666', marginTop: 2 }}>
                {[record.roleName, record.tenantId].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: t('Pipeline / Action'),
      dataIndex: 'pipelineId',
      width: 210,
      render: (_id: number | null | undefined, record) => {
        const main = formatTargetLabel(record);
        const sub =
          record.pipelineId && record.businessId && record.action
            ? `${record.businessId}/${record.action}${record.variant ? ` · ${record.variant}` : ''}`
            : undefined;
        return (
          <div>
            <div style={{ fontWeight: 500 }}>{main}</div>
            {sub && <div style={{ fontSize: 11, color: '#888' }}>{sub}</div>}
          </div>
        );
      },
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      width: 130,
      render: (status: string, record) => (
        <Space size={4} wrap>
          <Tag color={STATUS_COLORS[status] || 'default'}>{statusLabels[status] || status}</Tag>
          {record.warnings && record.warnings.length > 0 && <Tag color="orange">{`! ${record.warnings.length}`}</Tag>}
        </Space>
      ),
    },
    {
      title: t('Current Step'),
      dataIndex: 'currentStep',
      width: 115,
      render: (v: number, record) => {
        if (record.status === 'completed') return <Tag color="success">{t('Done')}</Tag>;
        if (record.currentStep === 0 && record.status === 'failed') return <Tag color="error">{t('Rejected')}</Tag>;
        if (record.status === 'failed' || record.status === 'cancelled') {
          return <Tag color="error">{`${t('Step')} ${v || 1}`}</Tag>;
        }
        return <Badge status="processing" text={`${t('Step')} ${v || 1}`} />;
      },
    },
    {
      title: t('Model / Tokens'),
      width: 165,
      render: (_: unknown, record) => {
        if (!record.usage) return <span style={{ color: '#999' }}>-</span>;
        const total = (record.usage.inputTokens || 0) + (record.usage.outputTokens || 0);
        return (
          <div style={{ fontSize: 12 }}>
            <div>{record.usage.model}</div>
            {total > 0 && <div style={{ color: '#888', fontSize: 11 }}>{`${total.toLocaleString()} tok`}</div>}
          </div>
        );
      },
    },
    {
      title: t('Started'),
      dataIndex: 'startedAt',
      width: 155,
      render: (val: Date | string) => formatDateTime(val),
    },
    {
      title: t('Completed'),
      dataIndex: 'completedAt',
      width: 155,
      render: (val: Date | string | null | undefined) => formatDateTime(val),
    },
    {
      title: t('Action'),
      width: 180,
      render: (_: unknown, record) => {
        const isTerminal = ['completed', 'failed', 'cancelled', 'timeout'].includes(record.status);
        return (
          <Space size={4}>
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => viewDetails(record)}
              aria-label={`${t('View')} #${record.id}`}
            >
              {t('View')}
            </Button>
            {record.status === 'waiting_input' && (
              <Button
                size="small"
                type="primary"
                icon={<CheckOutlined />}
                onClick={() => {
                  setActiveJob(record);
                  resumeForm.setFieldsValue({ approved: true, note: '' });
                  setResumeOpen(true);
                }}
                aria-label={`${t('Resume')} #${record.id}`}
              >
                {t('Resume')}
              </Button>
            )}
            {!isTerminal && (
              <Popconfirm title={t('Cancel this job?')} onConfirm={() => handleCancelJob(record.id)}>
                <Button size="small" danger icon={<StopOutlined />} aria-label={`${t('Cancel')} #${record.id}`} />
              </Popconfirm>
            )}
          </Space>
        );
      },
    },
  ];

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Select
          allowClear
          placeholder={t('Filter by source')}
          aria-label={t('Filter by source')}
          value={filterSource}
          onChange={setFilterSource}
          style={{ width: 170 }}
          options={(Object.keys(sourceLabels) as JobRunSource[]).map((key) => ({
            value: key,
            label: sourceLabels[key],
          }))}
        />
        <Select
          allowClear
          placeholder={t('Filter by status')}
          aria-label={t('Filter by status')}
          value={filterStatus}
          onChange={setFilterStatus}
          style={{ width: 170 }}
          options={Object.keys(STATUS_COLORS).map((key) => ({ value: key, label: statusLabels[key] }))}
        />
        <Select
          allowClear
          placeholder={t('Filter by pipeline')}
          aria-label={t('Filter by pipeline')}
          value={filterPipeline}
          onChange={setFilterPipeline}
          style={{ width: 210 }}
          options={pipelines.map((p) => ({ value: p.id, label: p.name }))}
        />
        <Button icon={<ReloadOutlined />} onClick={fetchJobs}>
          {t('Refresh')}
        </Button>
      </Space>

      <Table
        rowKey="id"
        columns={columns}
        dataSource={data}
        loading={loading}
        size="small"
        pagination={{ pageSize: 20 }}
      />

      <Modal
        title={`${t('Approve / Resume')} #${activeJob?.id || ''}`}
        open={resumeOpen}
        onOk={handleResumeJob}
        onCancel={() => setResumeOpen(false)}
        confirmLoading={resuming}
        okText={t('Submit Decision')}
        cancelText={t('Cancel')}
        destroyOnClose
      >
        <Form form={resumeForm} layout="vertical" initialValues={{ approved: true }}>
          <Form.Item name="approved" label={t('Approve & Proceed')} valuePropName="checked">
            <Switch checkedChildren={t('Approve')} unCheckedChildren={t('Reject')} />
          </Form.Item>
          <Form.Item name="note" label={t('Reviewer Note')}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={activeJob ? `${t('Job')} #${activeJob.id} — ${formatTargetLabel(activeJob)}` : t('Job Details')}
        width={720}
        open={drawerVisible}
        onClose={() => setDrawerVisible(false)}
      >
        {activeJob && (
          <div>
            <div style={{ marginBottom: 16 }}>
              <Space wrap>
                <Tag color={STATUS_COLORS[activeJob.status] || 'default'}>
                  {statusLabels[activeJob.status] || activeJob.status}
                </Tag>
                {activeJob.source && (
                  <Tag color={SOURCE_COLORS[activeJob.source] || 'default'}>
                    {sourceLabels[activeJob.source] || activeJob.source}
                  </Tag>
                )}
                {activeJob.engineMode && <Tag>{`Engine: ${activeJob.engineMode}`}</Tag>}
                {activeJob.tenantId && <Tag>{`Tenant: ${activeJob.tenantId}`}</Tag>}
                {activeJob.roleName && <Tag>{activeJob.roleName}</Tag>}
                {activeJob.authType && <Tag>{activeJob.authType}</Tag>}
                {activeJob.credentialFingerprint && <Tag>{activeJob.credentialFingerprint}</Tag>}
                {activeJob.apiKeyPrefix && <Tag>{`Key: ${activeJob.apiKeyPrefix}...`}</Tag>}
                {activeJob.operationId && <Tag color="geekblue">{`Op: ${activeJob.operationId}`}</Tag>}
                {activeJob.workflowType && <Tag color="cyan">{`${t('Workflow Type')}: ${activeJob.workflowType}`}</Tag>}
                {activeJob.workflowKey && <Tag color="blue">{activeJob.workflowKey}</Tag>}
                {activeJob.executionId && (
                  <a
                    href={resolveWorkflowHref('execution', activeJob.executionId, extractWorkflowRouteApp(ctx))}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Tag color="purple">{`${t('Workflow Execution')} #${activeJob.executionId}`}</Tag>
                  </a>
                )}
              </Space>
              <div style={{ marginTop: 8, fontSize: 12, color: '#666' }}>
                {activeJob.startedAt && (
                  <span style={{ marginRight: 16 }}>
                    {t('Started')}: {formatDateTime(activeJob.startedAt)}
                  </span>
                )}
                {activeJob.completedAt && (
                  <span>
                    {t('Completed')}: {formatDateTime(activeJob.completedAt)}
                  </span>
                )}
              </div>
            </div>

            {activeJob.warnings && activeJob.warnings.length > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message={t('Warnings')}
                description={
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {activeJob.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                }
              />
            )}

            {activeJob.error && (
              <Alert
                type="error"
                showIcon
                style={{ marginBottom: 16 }}
                message={t('Error')}
                description={<pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{activeJob.error}</pre>}
              />
            )}

            {activeJob.timeline && activeJob.timeline.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <h4>{t('Execution Flow Timeline')}</h4>
                <Timeline
                  style={{ marginTop: 12 }}
                  items={activeJob.timeline.map((ev) => ({
                    color: TIMELINE_COLORS[ev.status] || 'blue',
                    children: (
                      <div>
                        <Space size={6} wrap>
                          <Tag style={{ marginRight: 0 }}>{ev.stage}</Tag>
                          <span style={{ fontSize: 11, color: '#888' }}>{formatDateTime(ev.at)}</span>
                          {typeof ev.durationMs === 'number' && (
                            <Tag color="default" style={{ marginRight: 0 }}>{`${ev.durationMs} ms`}</Tag>
                          )}
                        </Space>
                        <div style={{ marginTop: 4 }}>{ev.message}</div>
                        {ev.meta && Object.keys(ev.meta).length > 0 && (
                          <pre
                            style={{
                              background: '#fafafa',
                              border: '1px solid #f0f0f0',
                              padding: 6,
                              borderRadius: 4,
                              fontSize: 11,
                              marginTop: 4,
                              maxHeight: 120,
                              overflow: 'auto',
                            }}
                          >
                            {JSON.stringify(ev.meta, null, 2)}
                          </pre>
                        )}
                      </div>
                    ),
                  }))}
                />
              </div>
            )}

            {activeJob.usage && (
              <>
                <h4>{t('Token & Cost Usage')}</h4>
                <pre style={{ background: '#f5f5f5', padding: 10, borderRadius: 6, fontSize: 12 }}>
                  {JSON.stringify(activeJob.usage, null, 2)}
                </pre>
              </>
            )}

            <h4>{t('Input')}</h4>
            <pre
              style={{
                background: '#f5f5f5',
                padding: 12,
                borderRadius: 6,
                fontSize: 12,
                maxHeight: 200,
                overflow: 'auto',
              }}
            >
              {JSON.stringify(activeJob.input, null, 2)}
            </pre>

            <h4 style={{ marginTop: 16 }}>{t('Step Results')}</h4>
            {activeJob.stepResults && Object.keys(activeJob.stepResults).length > 0 ? (
              Object.entries(activeJob.stepResults).map(([key, val]) => (
                <div key={key} style={{ marginBottom: 8 }}>
                  <Tag color="blue">{key}</Tag>
                  <pre
                    style={{
                      background: '#f5f5f5',
                      padding: 8,
                      borderRadius: 4,
                      fontSize: 11,
                      maxHeight: 150,
                      overflow: 'auto',
                      marginTop: 4,
                    }}
                  >
                    {JSON.stringify(val, null, 2)}
                  </pre>
                </div>
              ))
            ) : (
              <div style={{ color: '#999' }}>{t('No step results yet')}</div>
            )}

            <h4 style={{ marginTop: 16 }}>{t('Final Result')}</h4>
            <pre
              style={{
                background: '#f0f5ff',
                padding: 12,
                borderRadius: 6,
                fontSize: 12,
                maxHeight: 300,
                overflow: 'auto',
              }}
            >
              {activeJob.finalResult ? JSON.stringify(activeJob.finalResult, null, 2) : t('(not yet available)')}
            </pre>

            {activeJob.externalTaskIds && Object.keys(activeJob.externalTaskIds).length > 0 && (
              <>
                <h4 style={{ marginTop: 16 }}>{t('External Task IDs')}</h4>
                <pre style={{ background: '#f5f5f5', padding: 8, borderRadius: 4, fontSize: 11 }}>
                  {JSON.stringify(activeJob.externalTaskIds, null, 2)}
                </pre>
              </>
            )}
          </div>
        )}
      </Drawer>
    </div>
  );
};
