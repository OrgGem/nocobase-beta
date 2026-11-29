/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import { useT } from '../locale';

type SubtreePolicy = 'fastForward' | 'replace' | 'merge';
type SubtreeApprovalMode = 'none' | 'replaceOnly' | 'always';

interface RepositoryItem {
  id: number;
  name: string;
}

interface UserItem {
  id: number;
  nickname?: string;
  username?: string;
  email?: string;
}

interface SubtreeConfig {
  id: number;
  name: string;
  repositoryId: number;
  sourceBranch: string;
  sourcePrefix: string;
  sourcePrefixes?: string[];
  targetBranch: string;
  remoteName: string;
  defaultPolicy: SubtreePolicy;
  pushAfterRun: boolean;
  approvalMode?: SubtreeApprovalMode;
  approverIds?: number[];
  enabled: boolean;
  lastStatus?: string;
  lastRunAt?: string;
}

type ConfigFormValues = Omit<SubtreeConfig, 'id' | 'lastStatus' | 'lastRunAt'>;

type SearchOption = { label?: React.ReactNode; value?: string | number };

function optionText(option?: SearchOption): string {
  return String(option?.label ?? option?.value ?? '').toLocaleLowerCase();
}

function filterOption(input: string, option?: SearchOption): boolean {
  return optionText(option).includes(input.trim().toLocaleLowerCase());
}

function filterSort(optionA: SearchOption, optionB: SearchOption, info: { searchValue: string }): number {
  const search = info.searchValue.trim().toLocaleLowerCase();
  const a = optionText(optionA);
  const b = optionText(optionB);
  const aStarts = a.startsWith(search);
  const bStarts = b.startsWith(search);
  if (aStarts !== bStarts) return aStarts ? -1 : 1;
  return a.localeCompare(b);
}

interface PreviewResult {
  sourceSha: string;
  splitSha: string;
  targetExists: boolean;
  targetSha: string | null;
  relationship: 'target-missing' | 'already-up-to-date' | 'fast-forward' | 'diverged';
  recommendedPolicy: SubtreePolicy;
}

interface OptionsResult {
  branches: string[];
  folders: string[];
}

interface SubtreeRun {
  id: number;
  policy: SubtreePolicy;
  executionMode: 'workflow' | 'app';
  push?: boolean;
  status: string;
  approvalRequired?: boolean;
  sourceSha?: string;
  splitSha?: string;
  targetBeforeSha?: string;
  candidateAfterSha?: string;
  targetAfterSha?: string;
  createdAt?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

interface PendingApprovalTask {
  id: number;
  runId: number;
  candidateAfterSha: string;
}

const ACTIVE_RUN_STATUSES = new Set(['queued', 'running', 'prepared', 'awaiting_approval', 'publishing']);

function statusTagColor(status: string): string {
  if (status === 'success') return 'green';
  if (status === 'queued' || status === 'running' || status === 'prepared' || status === 'publishing') return 'blue';
  if (status === 'awaiting_approval') return 'gold';
  if (status === 'conflict') return 'orange';
  if (status === 'canceled') return 'default';
  return 'red';
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const response = 'response' in error ? error.response : undefined;
    if (response && typeof response === 'object' && 'data' in response) {
      const data = response.data;
      if (data && typeof data === 'object' && 'errors' in data && Array.isArray(data.errors)) {
        const first = data.errors[0];
        if (first && typeof first === 'object' && 'message' in first && typeof first.message === 'string') {
          return first.message;
        }
      }
    }
    if ('message' in error && typeof error.message === 'string') return error.message;
  }
  return String(error);
}

export default function SubtreeSplits() {
  const ctx = useFlowContext();
  const t = useT();
  const [form] = Form.useForm<ConfigFormValues>();
  const watchedApprovalMode = Form.useWatch('approvalMode', form);
  const [configs, setConfigs] = useState<SubtreeConfig[]>([]);
  const [repositories, setRepositories] = useState<RepositoryItem[]>([]);
  const [users, setUsers] = useState<UserItem[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [editing, setEditing] = useState<SubtreeConfig | null>(null);
  const [runningConfig, setRunningConfig] = useState<SubtreeConfig | null>(null);
  const [policy, setPolicy] = useState<SubtreePolicy>('fastForward');
  const [pushAfterRun, setPushAfterRun] = useState(true);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [running, setRunning] = useState(false);
  const [replaceConfirmation, setReplaceConfirmation] = useState('');
  const [historyConfig, setHistoryConfig] = useState<SubtreeConfig | null>(null);
  const [historyRuns, setHistoryRuns] = useState<SubtreeRun[]>([]);
  const [pendingTasksByRunId, setPendingTasksByRunId] = useState<Map<string, PendingApprovalTask>>(new Map());
  const [historyLoading, setHistoryLoading] = useState(false);
  const [actingRunId, setActingRunId] = useState<number | null>(null);

  const repositoryName = useMemo(
    () => new Map(repositories.map((repository) => [repository.id, repository.name])),
    [repositories],
  );

  const userOptions = useMemo(
    () =>
      users.map((user) => ({
        value: user.id,
        label: user.nickname || user.username || user.email || `#${user.id}`,
      })),
    [users],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [configResponse, repositoryResponse] = await Promise.all([
        ctx.api.request({ url: 'gitSubtreeConfigs:list', params: { pageSize: 200, sort: ['name'] } }),
        ctx.api.request({ url: 'gitRepositories:list', params: { pageSize: 200, sort: ['name'] } }),
      ]);
      setConfigs((configResponse.data?.data || []) as SubtreeConfig[]);
      setRepositories((repositoryResponse.data?.data || []) as RepositoryItem[]);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [ctx.api]);

  const loadUsers = useCallback(async () => {
    try {
      const response = await ctx.api.request({
        url: 'users:list',
        params: { pageSize: 200, fields: ['id', 'nickname', 'username', 'email'] },
      });
      setUsers((response.data?.data || []) as UserItem[]);
    } catch {
      // Roles without users:list can still view configs; approver options degrade gracefully.
    }
  }, [ctx.api]);

  useEffect(() => {
    loadData();
    loadUsers();
  }, [loadData, loadUsers]);

  const loadOptions = async (repositoryId: number, sourceBranch?: string, remoteName = 'origin') => {
    const response = await ctx.api.request({
      url: 'gitManager:subtreeOptions',
      method: 'post',
      params: { repositoryId, sourceBranch, remoteName },
    });
    const data = (response.data?.data?.data || response.data?.data) as OptionsResult;
    setBranches(data?.branches || []);
    setFolders(data?.folders || []);
  };

  const handleRepositoryChange = async (repositoryId: number) => {
    form.setFieldsValue({ sourceBranch: undefined, sourcePrefix: undefined, sourcePrefixes: undefined });
    setFolders([]);
    try {
      await loadOptions(repositoryId, undefined, form.getFieldValue('remoteName'));
    } catch (error) {
      message.error(errorMessage(error));
    }
  };

  const handleSourceBranchChange = async (sourceBranch: string) => {
    form.setFieldsValue({ sourcePrefix: undefined, sourcePrefixes: undefined });
    const repositoryId = form.getFieldValue('repositoryId');
    if (!repositoryId) return;
    try {
      await loadOptions(repositoryId, sourceBranch, form.getFieldValue('remoteName'));
    } catch (error) {
      message.error(errorMessage(error));
    }
  };

  const openCreate = () => {
    setEditing(null);
    setBranches([]);
    setFolders([]);
    form.resetFields();
    form.setFieldsValue({
      remoteName: 'origin',
      defaultPolicy: 'fastForward',
      pushAfterRun: true,
      approvalMode: 'none',
      approverIds: [],
      enabled: true,
    });
    setConfigOpen(true);
  };

  const openEdit = async (config: SubtreeConfig) => {
    setEditing(config);
    form.setFieldsValue({
      ...config,
      approvalMode: config.approvalMode || 'none',
      approverIds: config.approverIds || [],
      sourcePrefixes: config.sourcePrefixes?.length ? config.sourcePrefixes : [config.sourcePrefix],
    });
    setConfigOpen(true);
    try {
      await loadOptions(config.repositoryId, config.sourceBranch, config.remoteName);
    } catch (error) {
      message.error(errorMessage(error));
    }
  };

  const saveConfig = async () => {
    const values = await form.validateFields();
    const sourcePrefixes = values.sourcePrefixes || [];
    const approvalMode = values.approvalMode || 'none';
    setSaving(true);
    try {
      await ctx.api.request({
        url: editing ? 'gitSubtreeConfigs:update' : 'gitSubtreeConfigs:create',
        method: 'post',
        params: editing ? { filterByTk: editing.id } : undefined,
        data: {
          ...values,
          approvalMode,
          approverIds: approvalMode === 'none' ? [] : values.approverIds || [],
          sourcePrefix: sourcePrefixes[0],
          sourcePrefixes,
        },
      });
      message.success(t(editing ? 'Subtree configuration updated' : 'Subtree configuration created'));
      setConfigOpen(false);
      await loadData();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const deleteConfig = async (id: number) => {
    try {
      await ctx.api.request({ url: 'gitSubtreeConfigs:destroy', method: 'post', params: { filterByTk: id } });
      message.success(t('Deleted'));
      await loadData();
    } catch (error) {
      message.error(errorMessage(error));
    }
  };

  const openRun = (config: SubtreeConfig) => {
    setRunningConfig(config);
    setPolicy(config.defaultPolicy || 'fastForward');
    setPushAfterRun(config.pushAfterRun !== false);
    setPreview(null);
    setReplaceConfirmation('');
  };

  const loadHistory = useCallback(
    async (config: SubtreeConfig, silent = false) => {
      if (!silent) setHistoryLoading(true);
      try {
        const [runsResponse, approvalsResponse] = await Promise.all([
          ctx.api.request({
            url: 'gitSubtreeRuns:list',
            params: { filter: { configId: config.id }, pageSize: 100, sort: ['-id'] },
          }),
          ctx.api
            .request({
              url: 'gitManager:subtreeApprovals',
              params: { configId: config.id, status: 'pending' },
            })
            .catch(() => ({ data: { data: [] } })),
        ]);
        setHistoryRuns((runsResponse.data?.data || []) as SubtreeRun[]);
        const approvalsPayload = approvalsResponse.data?.data;
        const rawApprovals = (
          Array.isArray(approvalsPayload)
            ? approvalsPayload
            : (approvalsPayload as { rows?: unknown[] } | undefined)?.rows ||
              (approvalsResponse.data as { rows?: unknown[] } | undefined)?.rows ||
              []
        ) as Array<{
          id: number;
          runId: number;
          candidateAfterSha: string;
        }>;
        const nextMap = new Map<string, PendingApprovalTask>();
        for (const item of rawApprovals) {
          nextMap.set(String(item.runId), {
            id: item.id,
            runId: item.runId,
            candidateAfterSha: item.candidateAfterSha,
          });
        }
        setPendingTasksByRunId(nextMap);
      } catch (error) {
        if (!silent) message.error(errorMessage(error));
      } finally {
        if (!silent) setHistoryLoading(false);
      }
    },
    [ctx.api],
  );

  const openHistory = async (config: SubtreeConfig) => {
    setHistoryConfig(config);
    await loadHistory(config);
  };

  useEffect(() => {
    if (!historyConfig) return undefined;
    const hasActive = historyRuns.some((run) => ACTIVE_RUN_STATUSES.has(run.status));
    if (!hasActive) return undefined;
    const timer = setInterval(() => {
      loadHistory(historyConfig, true);
      loadData();
    }, 3000);
    return () => clearInterval(timer);
  }, [historyConfig, historyRuns, loadHistory, loadData]);

  const previewRun = async () => {
    if (!runningConfig) return;
    setPreviewing(true);
    try {
      const response = await ctx.api.request({
        url: 'gitManager:subtreePreview',
        method: 'post',
        data: { configId: runningConfig.id },
      });
      const data = (response.data?.data?.data || response.data?.data) as PreviewResult;
      setPreview(data);
      setPolicy(data.recommendedPolicy);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setPreviewing(false);
    }
  };

  const runRequiresApproval = useMemo(() => {
    const mode = runningConfig?.approvalMode || 'none';
    return mode === 'always' || (mode === 'replaceOnly' && policy === 'replace');
  }, [runningConfig, policy]);

  const runSubtree = async () => {
    if (!runningConfig) return;
    if (policy === 'replace' && (!preview || replaceConfirmation !== runningConfig.targetBranch)) return;
    setRunning(true);
    try {
      const response = await ctx.api.request({
        url: policy === 'replace' ? 'gitManager:subtreeReplace' : 'gitManager:subtreeRun',
        method: 'post',
        data: {
          configId: runningConfig.id,
          policy,
          push: pushAfterRun,
          expectedTargetSha: preview?.targetSha,
        },
      });
      const queued = (response.data?.data?.data || response.data?.data) as { approvalRequired?: boolean } | undefined;
      message.success(
        t(queued?.approvalRequired ? 'Subtree sync queued and awaiting approval' : 'Subtree sync queued in workflow'),
      );
      const finishedConfig = runningConfig;
      setRunningConfig(null);
      await loadData();
      await openHistory(finishedConfig);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setRunning(false);
    }
  };

  const handleApprovalDecision = async (task: PendingApprovalTask, decision: 'approve' | 'reject') => {
    if (!historyConfig) return;
    setActingRunId(task.runId);
    try {
      await ctx.api.request({
        url: 'workflowManualTasks:submit',
        method: 'post',
        params: { filterByTk: task.id },
        data: {
          result: {
            subtree: { candidateAfterSha: task.candidateAfterSha },
            _: decision,
          },
        },
      });
      message.success(t(decision === 'approve' ? 'Subtree sync approved' : 'Subtree sync rejected'));
      await loadHistory(historyConfig);
      await loadData();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setActingRunId(null);
    }
  };

  const handleCancelRun = async (runId: number) => {
    if (!historyConfig) return;
    setActingRunId(runId);
    try {
      await ctx.api.request({
        url: 'gitManager:subtreeCancelRun',
        method: 'post',
        data: { runId },
      });
      message.success(t('Subtree sync canceled'));
      await loadHistory(historyConfig);
      await loadData();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setActingRunId(null);
    }
  };

  const columns = [
    { title: t('Name'), dataIndex: 'name', key: 'name' },
    {
      title: t('Repository'),
      dataIndex: 'repositoryId',
      key: 'repositoryId',
      render: (repositoryId: number) => repositoryName.get(repositoryId) || repositoryId,
    },
    {
      title: t('Source'),
      key: 'source',
      render: (_: unknown, config: SubtreeConfig) =>
        `${config.sourceBranch}:${(config.sourcePrefixes?.length ? config.sourcePrefixes : [config.sourcePrefix]).join(
          ', ',
        )}`,
    },
    { title: t('Target branch'), dataIndex: 'targetBranch', key: 'targetBranch' },
    {
      title: t('Approval'),
      dataIndex: 'approvalMode',
      key: 'approvalMode',
      render: (mode?: SubtreeApprovalMode) => {
        if (mode === 'always') return <Tag color="gold">{t('Always require approval')}</Tag>;
        if (mode === 'replaceOnly') return <Tag color="orange">{t('Approval on replace')}</Tag>;
        return <Tag>{t('Auto')}</Tag>;
      },
    },
    {
      title: t('Last status'),
      dataIndex: 'lastStatus',
      key: 'lastStatus',
      render: (status?: string) => (status ? <Tag color={statusTagColor(status)}>{t(status)}</Tag> : '—'),
    },
    {
      title: t('Actions'),
      key: 'actions',
      render: (_: unknown, config: SubtreeConfig) => (
        <Space>
          <Button icon={<PlayCircleOutlined />} size="small" disabled={!config.enabled} onClick={() => openRun(config)}>
            {t('Run')}
          </Button>
          <Button icon={<EditOutlined />} size="small" onClick={() => openEdit(config)} aria-label={t('Edit')} />
          <Button
            icon={<HistoryOutlined />}
            size="small"
            onClick={() => openHistory(config)}
            aria-label={t('Run history')}
          />
          <Popconfirm title={t('Delete this subtree configuration?')} onConfirm={() => deleteConfig(config.id)}>
            <Button icon={<DeleteOutlined />} size="small" danger aria-label={t('Delete')} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={t('Subtree Splits')}
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          {t('Add subtree configuration')}
        </Button>
      }
    >
      <Table rowKey="id" dataSource={configs} columns={columns} loading={loading} pagination={{ pageSize: 20 }} />

      <Modal
        title={editing ? t('Edit subtree configuration') : t('Add subtree configuration')}
        open={configOpen}
        onCancel={() => setConfigOpen(false)}
        onOk={saveConfig}
        confirmLoading={saving}
        width={680}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label={t('Name')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="repositoryId" label={t('Repository')} rules={[{ required: true }]}>
            <Select
              showSearch
              filterOption={filterOption}
              filterSort={filterSort}
              options={repositories.map((repository) => ({ value: repository.id, label: repository.name }))}
              onChange={handleRepositoryChange}
            />
          </Form.Item>
          <Form.Item name="remoteName" label={t('Remote name')} rules={[{ required: true }]}>
            <Input placeholder="origin" />
          </Form.Item>
          <Form.Item name="sourceBranch" label={t('Source branch')} rules={[{ required: true }]}>
            <Select
              showSearch
              filterOption={filterOption}
              filterSort={filterSort}
              options={branches.map((branch) => ({ value: branch, label: branch }))}
              onChange={handleSourceBranchChange}
            />
          </Form.Item>
          <Form.Item name="sourcePrefixes" label={t('Source folder')} rules={[{ required: true }]}>
            <Select
              mode="multiple"
              showSearch
              filterOption={filterOption}
              filterSort={filterSort}
              options={folders.map((folder) => ({ value: folder, label: folder }))}
            />
          </Form.Item>
          <Form.Item name="targetBranch" label={t('Target branch')} rules={[{ required: true }]}>
            <AutoComplete
              filterOption={filterOption}
              filterSort={filterSort}
              options={branches.map((branch) => ({ value: branch, label: branch }))}
            />
          </Form.Item>
          <Form.Item name="defaultPolicy" label={t('Default policy')} rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'fastForward', label: t('Fast-forward only') },
                { value: 'replace', label: t('Replace target') },
                { value: 'merge', label: t('Merge histories') },
              ]}
            />
          </Form.Item>
          <Form.Item name="approvalMode" label={t('Approval mode')} rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'none', label: t('No approval required') },
                { value: 'replaceOnly', label: t('Require approval for Replace') },
                { value: 'always', label: t('Always require approval') },
              ]}
            />
          </Form.Item>
          {watchedApprovalMode && watchedApprovalMode !== 'none' && (
            <Form.Item
              name="approverIds"
              label={t('Approvers')}
              rules={[
                { required: true, message: t('At least one approver is required when subtree approval is enabled') },
              ]}
            >
              <Select
                mode="multiple"
                showSearch
                filterOption={filterOption}
                filterSort={filterSort}
                options={userOptions}
                placeholder={t('Select approvers')}
              />
            </Form.Item>
          )}
          <Form.Item name="pushAfterRun" label={t('Push after run')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('Run subtree split')}
        open={!!runningConfig}
        onCancel={() => setRunningConfig(null)}
        onOk={runSubtree}
        okText={t('Queue run')}
        okButtonProps={{
          disabled: policy === 'replace' && (!preview || replaceConfirmation !== runningConfig?.targetBranch),
        }}
        confirmLoading={running}
        width={720}
      >
        {runningConfig && (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Descriptions size="small" bordered column={1}>
              <Descriptions.Item label={t('Source')}>
                {runningConfig.sourceBranch}:
                {(runningConfig.sourcePrefixes?.length
                  ? runningConfig.sourcePrefixes
                  : [runningConfig.sourcePrefix]
                ).join(', ')}
              </Descriptions.Item>
              <Descriptions.Item label={t('Target branch')}>{runningConfig.targetBranch}</Descriptions.Item>
            </Descriptions>
            <Space>
              <Button onClick={previewRun} loading={previewing}>
                {t('Preview')}
              </Button>
              <Typography.Text type="secondary">
                {t('Execution runs asynchronously via NocoBase Workflow')}
              </Typography.Text>
            </Space>
            {preview && (
              <Alert
                type={preview.relationship === 'diverged' ? 'warning' : 'info'}
                showIcon
                message={t(`Subtree relationship: ${preview.relationship}`)}
                description={`${preview.targetSha || t('Target branch does not exist')} → ${preview.splitSha}`}
              />
            )}
            <Radio.Group value={policy} onChange={(event) => setPolicy(event.target.value as SubtreePolicy)}>
              <Space direction="vertical">
                <Radio value="fastForward">{t('Fast-forward only')}</Radio>
                <Radio value="replace">{t('Replace target')}</Radio>
                <Radio value="merge">{t('Merge histories')}</Radio>
              </Space>
            </Radio.Group>
            {runRequiresApproval && (
              <Alert
                type="info"
                showIcon
                message={t('This run will pause at a workflow approval task before updating the target branch')}
              />
            )}
            {policy === 'replace' && (
              <Alert
                type="error"
                showIcon
                message={t('Replace target may discard target-only commits')}
                description={
                  <Space direction="vertical" style={{ width: '100%' }}>
                    {!preview && (
                      <Typography.Text type="danger">
                        {t('Run Preview first to lock the expected target SHA before replacing')}
                      </Typography.Text>
                    )}
                    <Typography.Text>{t('Type the target branch name to confirm')}</Typography.Text>
                    <Input
                      value={replaceConfirmation}
                      onChange={(event) => setReplaceConfirmation(event.target.value)}
                    />
                  </Space>
                }
              />
            )}
            <Space>
              <Switch checked={pushAfterRun} onChange={setPushAfterRun} />
              <Typography.Text>{t('Push target branch after success')}</Typography.Text>
            </Space>
          </Space>
        )}
      </Modal>

      <Modal
        title={
          <Space>
            <span>{`${t('Run history')}: ${historyConfig?.name || ''}`}</span>
            {historyConfig && (
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={historyLoading}
                onClick={() => loadHistory(historyConfig)}
                aria-label={t('Refresh')}
              >
                {t('Refresh')}
              </Button>
            )}
          </Space>
        }
        open={!!historyConfig}
        onCancel={() => setHistoryConfig(null)}
        footer={null}
        width={1080}
      >
        <Table
          rowKey="id"
          size="small"
          scroll={{ x: 'max-content' }}
          loading={historyLoading}
          dataSource={historyRuns}
          pagination={{ pageSize: 10 }}
          columns={[
            {
              title: t('Started at'),
              dataIndex: 'startedAt',
              width: 165,
              render: (value?: string, row?: SubtreeRun) => {
                const timestamp = value || row?.createdAt;
                return timestamp ? new Date(timestamp).toLocaleString() : '—';
              },
            },
            { title: t('Policy'), dataIndex: 'policy', width: 100 },
            {
              title: t('Execution mode'),
              dataIndex: 'executionMode',
              width: 110,
              render: (mode?: string) => (mode === 'app' ? t('App process') : t('Workflow')),
            },
            {
              title: t('Status'),
              dataIndex: 'status',
              width: 130,
              render: (value: string) => <Tag color={statusTagColor(value)}>{t(value)}</Tag>,
            },
            { title: t('Split SHA'), dataIndex: 'splitSha', width: 110, ellipsis: true },
            { title: t('Target before'), dataIndex: 'targetBeforeSha', width: 110, ellipsis: true },
            {
              title: t('Target after'),
              key: 'targetAfterSha',
              width: 110,
              ellipsis: true,
              render: (_: unknown, row: SubtreeRun) => row.targetAfterSha || row.candidateAfterSha || '—',
            },
            { title: t('Error'), dataIndex: 'error', width: 180, ellipsis: true },
            {
              title: t('Actions'),
              key: 'actions',
              fixed: 'right',
              width: 240,
              render: (_: unknown, row: SubtreeRun) => {
                const pendingTask = pendingTasksByRunId.get(String(row.id));
                const canCancel = row.status === 'queued' || row.status === 'awaiting_approval';
                return (
                  <Space size="small">
                    {pendingTask && row.status === 'awaiting_approval' && (
                      <>
                        <Popconfirm
                          title={t('Approve and publish this subtree synchronization?')}
                          onConfirm={() => handleApprovalDecision(pendingTask, 'approve')}
                          okText={t('Approve')}
                          cancelText={t('Cancel')}
                        >
                          <Button type="primary" size="small" icon={<CheckOutlined />} loading={actingRunId === row.id}>
                            {t('Approve')}
                          </Button>
                        </Popconfirm>
                        <Popconfirm
                          title={t('Reject this subtree synchronization?')}
                          onConfirm={() => handleApprovalDecision(pendingTask, 'reject')}
                          okText={t('Reject')}
                          cancelText={t('Cancel')}
                        >
                          <Button danger size="small" icon={<CloseOutlined />} loading={actingRunId === row.id}>
                            {t('Reject')}
                          </Button>
                        </Popconfirm>
                      </>
                    )}
                    {canCancel && (
                      <Popconfirm
                        title={t('Cancel this subtree synchronization run?')}
                        onConfirm={() => handleCancelRun(row.id)}
                        okText={t('Cancel')}
                        cancelText={t('No')}
                      >
                        <Button size="small" icon={<StopOutlined />} loading={actingRunId === row.id}>
                          {t('Cancel')}
                        </Button>
                      </Popconfirm>
                    )}
                  </Space>
                );
              },
            },
          ]}
        />
      </Modal>
    </Card>
  );
}
