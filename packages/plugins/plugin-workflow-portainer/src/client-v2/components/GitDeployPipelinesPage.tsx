/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  AppstoreOutlined,
  BranchesOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  FileTextOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Checkbox,
  Collapse,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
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
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  DEFAULT_BUILD_TIMEOUT_MS,
  DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC,
  DEFAULT_IMAGE_KEEP_COUNT,
  DEFAULT_IMAGE_MAX_AGE_DAYS,
  DEFAULT_POLL_INTERVAL_SEC,
  DEFAULT_PROTECTED_IMAGE_TAGS,
  DEFAULT_TIMEOUT_MS,
  MAX_DEPLOY_COOLDOWN_BUFFER_SEC,
  MAX_POLL_INTERVAL_SEC,
  MAX_TIMEOUT_MS,
  MIN_POLL_INTERVAL_SEC,
  MIN_TIMEOUT_MS,
  PORTAINER_RESOURCE,
} from '../../shared/constants';
import type {
  BuildWaitMode,
  GitBranchSummary,
  GitRepositorySummary,
  PortainerEndpointSummary,
  PortainerGitPipelineRecord,
  PortainerGitPipelineRunRecord,
  PortainerGitPipelineStageSummary,
  PortainerInstanceSummary,
  PortainerStackSummary,
} from '../../shared/types';
import { useT } from '../locale';
import { resolveWorkflowExecutionHref } from '../workflowRoutes';
import { PipelineRunLogsDrawer } from './PipelineRunLogsDrawer';
import { PortainerImagesPanel } from './PortainerImagesPage';
import { formatBytes } from './StackDetailDrawer';

interface PipelineFormValues {
  name: string;
  enabled: boolean;
  gitRepositoryId?: number;
  branch: string;
  pollIntervalSec: number;
  injectGitEnv: boolean;
  imageTagEnvName?: string;
  imageTagTemplate?: string;
  buildInstanceId?: number | null;
  buildEndpointId?: number | null;
  buildStackId?: number;
  buildStackName?: string | null;
  buildGitReference?: string;
  buildRepullImage: boolean;
  buildPrune: boolean;
  buildWaitMode: BuildWaitMode;
  buildEnvText?: string;
  buildTimeoutMs: number;
  deployEnabled: boolean;
  deployInstanceId?: number | null;
  deployEndpointId?: number | null;
  deployStackId?: number | null;
  deployStackName?: string | null;
  deployGitReference?: string;
  deployRepullImage: boolean;
  deployPrune: boolean;
  deployEnvText?: string;
  deployTimeoutMs: number;
  deployWaitCooldown: boolean;
  deployCooldownBufferSec: number;
  imageRepoFilter?: string;
  imageCleanupEnabled: boolean;
  imageKeepCount: number;
  imageMaxAgeDays: number;
  imageProtectedTags?: string;
  imagePruneDangling: boolean;
  imagePruneBuildCache: boolean;
}

function extractApiErrorMessage(err: unknown, fallback: string): string {
  const errObj = err as { response?: { data?: { errors?: Array<{ message?: string }> } }; message?: string };
  return errObj?.response?.data?.errors?.[0]?.message || errObj?.message || fallback;
}

function isStageSummary(val: unknown): val is PortainerGitPipelineStageSummary {
  return Boolean(val && typeof val === 'object' && 'stackId' in (val as Record<string, unknown>));
}

function StackTargetGroup({
  prefix,
  instances,
  required,
}: {
  prefix: 'build' | 'deploy';
  instances: PortainerInstanceSummary[];
  required: boolean;
}) {
  const t = useT();
  const api = useApp().apiClient;
  const form = Form.useFormInstance<PipelineFormValues>();

  const instanceField = `${prefix}InstanceId` as const;
  const endpointField = `${prefix}EndpointId` as const;
  const stackField = `${prefix}StackId` as const;
  const stackNameField = `${prefix}StackName` as const;

  const watchedInstanceId = Form.useWatch(instanceField, form);
  const watchedEndpointId = Form.useWatch(endpointField, form);

  const [endpoints, setEndpoints] = useState<PortainerEndpointSummary[]>([]);
  const [stacks, setStacks] = useState<PortainerStackSummary[]>([]);
  const [loadingEndpoints, setLoadingEndpoints] = useState(false);
  const [loadingStacks, setLoadingStacks] = useState(false);

  const loadEndpoints = useCallback(async () => {
    setLoadingEndpoints(true);
    try {
      const res = await api.request<{ data?: PortainerEndpointSummary[] }>({
        url: `${PORTAINER_RESOURCE}:listEndpoints`,
        method: 'get',
        params: watchedInstanceId ? { instanceId: watchedInstanceId } : {},
      });
      setEndpoints(Array.isArray(res?.data?.data) ? res.data.data : []);
    } catch {
      setEndpoints([]);
    } finally {
      setLoadingEndpoints(false);
    }
  }, [api, watchedInstanceId]);

  const loadStacks = useCallback(async () => {
    setLoadingStacks(true);
    try {
      const res = await api.request<{ data?: PortainerStackSummary[] }>({
        url: `${PORTAINER_RESOURCE}:listStacks`,
        method: 'get',
        params: {
          ...(watchedInstanceId ? { instanceId: watchedInstanceId } : {}),
          ...(watchedEndpointId ? { endpointId: watchedEndpointId } : {}),
        },
      });
      setStacks(Array.isArray(res?.data?.data) ? res.data.data : []);
    } catch {
      setStacks([]);
    } finally {
      setLoadingStacks(false);
    }
  }, [api, watchedEndpointId, watchedInstanceId]);

  useEffect(() => {
    loadEndpoints();
  }, [loadEndpoints]);

  useEffect(() => {
    loadStacks();
  }, [loadStacks]);

  const instanceOptions = useMemo(
    () =>
      instances.map((inst) => ({
        value: inst.id,
        label: inst.isDefault ? `${inst.name} (${t('Default')})` : inst.name,
      })),
    [instances, t],
  );

  const endpointOptions = useMemo(
    () =>
      endpoints.map((ep) => ({
        value: ep.id,
        searchLabel: `${ep.name} ${ep.id}`,
        label: `${ep.name} (#${ep.id})`,
      })),
    [endpoints],
  );

  const stackOptions = useMemo(
    () =>
      stacks.map((st) => ({
        value: st.id,
        searchLabel: `${st.name} ${st.id} ${st.gitReference ?? ''}`,
        label: `${st.name} (#${st.id}) — ${st.isGitStack ? t('Git Stack') : t('Compose')}`,
      })),
    [stacks, t],
  );

  return (
    <>
      <Flex gap="middle" wrap="wrap">
        <Form.Item name={instanceField} label={t('Portainer instance')} style={{ flex: '1 1 220px', minWidth: 200 }}>
          <Select
            allowClear
            options={instanceOptions}
            placeholder={t('Default Portainer instance')}
            onChange={() => {
              form.setFieldValue(endpointField, null);
              form.setFieldValue(stackField, undefined);
              form.setFieldValue(stackNameField, null);
            }}
          />
        </Form.Item>

        <Form.Item
          name={endpointField}
          label={t('Environment (Endpoint)')}
          style={{ flex: '1 1 220px', minWidth: 200 }}
        >
          <Select
            allowClear
            showSearch
            optionFilterProp="searchLabel"
            loading={loadingEndpoints}
            options={endpointOptions}
            placeholder={t('Auto-resolve from Stack or select environment')}
            onChange={() => {
              form.setFieldValue(stackField, undefined);
              form.setFieldValue(stackNameField, null);
            }}
          />
        </Form.Item>
      </Flex>

      <Form.Item name={stackNameField} hidden>
        <Input />
      </Form.Item>

      <Form.Item
        label={prefix === 'build' ? t('Build / Primary Stack') : t('Runtime Deploy Stack')}
        required={required}
      >
        <Flex gap="small">
          <Form.Item
            name={stackField}
            noStyle
            rules={
              required
                ? [
                    {
                      required: true,
                      message: t('Please select an existing Portainer Stack'),
                    },
                  ]
                : undefined
            }
          >
            <Select
              allowClear={!required}
              showSearch
              optionFilterProp="searchLabel"
              loading={loadingStacks}
              options={stackOptions}
              placeholder={t('Select Portainer Stack')}
              style={{ flex: 1, minWidth: 0 }}
              onChange={(val) => {
                const matched = stacks.find((s) => s.id === val);
                form.setFieldValue(stackNameField, matched?.name ?? null);
                if (matched?.endpointId && !form.getFieldValue(endpointField)) {
                  form.setFieldValue(endpointField, matched.endpointId);
                }
              }}
            />
          </Form.Item>
          <Button
            htmlType="button"
            icon={<ReloadOutlined aria-hidden="true" />}
            loading={loadingStacks}
            aria-label={prefix === 'build' ? t('Refresh build stack list') : t('Refresh runtime deploy stack list')}
            onClick={() => {
              loadEndpoints();
              loadStacks();
            }}
          />
        </Flex>
      </Form.Item>
    </>
  );
}

export function GitDeployPipelinesPage() {
  const t = useT();
  const app = useApp();
  const api = app.apiClient;
  const [form] = Form.useForm<PipelineFormValues>();
  const tableHeadingId = useId();
  const runsHeadingId = useId();

  const [pipelines, setPipelines] = useState<PortainerGitPipelineRecord[]>([]);
  const [instances, setInstances] = useState<PortainerInstanceSummary[]>([]);
  const [repositories, setRepositories] = useState<GitRepositorySummary[]>([]);
  const [branches, setBranches] = useState<GitBranchSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingBranches, setLoadingBranches] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PortainerGitPipelineRecord | null>(null);
  const [saving, setSaving] = useState(false);

  const [checkingId, setCheckingId] = useState<number | null>(null);
  const [runningId, setRunningId] = useState<number | null>(null);

  const [historyPipeline, setHistoryPipeline] = useState<PortainerGitPipelineRecord | null>(null);
  const [runs, setRuns] = useState<PortainerGitPipelineRunRecord[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);

  const [logsTarget, setLogsTarget] = useState<{ runId: number; pipelineName: string } | null>(null);
  const [imagesPipeline, setImagesPipeline] = useState<PortainerGitPipelineRecord | null>(null);

  const watchedRepoId = Form.useWatch('gitRepositoryId', form);
  const watchedDeployEnabled = Form.useWatch('deployEnabled', form);
  const watchedDeployWaitCooldown = Form.useWatch('deployWaitCooldown', form);
  const watchedInjectGitEnv = Form.useWatch('injectGitEnv', form);
  const watchedImageCleanupEnabled = Form.useWatch('imageCleanupEnabled', form);

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    try {
      const [pipeRes, instRes, repoRes] = await Promise.all([
        api.request<{ data?: PortainerGitPipelineRecord[] }>({
          url: `${PORTAINER_RESOURCE}:listPipelines`,
          method: 'get',
        }),
        api
          .request<{ data?: PortainerInstanceSummary[] }>({
            url: `${PORTAINER_RESOURCE}:listInstances`,
            method: 'get',
          })
          .catch(() => ({ data: { data: [] } })),
        api
          .request<{ data?: GitRepositorySummary[] }>({
            url: `${PORTAINER_RESOURCE}:listGitRepositories`,
            method: 'get',
          })
          .catch(() => ({ data: { data: [] } })),
      ]);
      setPipelines(Array.isArray(pipeRes?.data?.data) ? pipeRes.data.data : []);
      setInstances(Array.isArray(instRes?.data?.data) ? instRes.data.data : []);
      setRepositories(Array.isArray(repoRes?.data?.data) ? repoRes.data.data : []);
    } catch (error) {
      message.error(extractApiErrorMessage(error, t('Failed to load Git build & deploy pipelines')));
    } finally {
      setLoading(false);
    }
  }, [api, t]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const loadBranchesForRepo = useCallback(
    async (repoId?: number) => {
      if (!repoId) {
        setBranches([]);
        return;
      }
      setLoadingBranches(true);
      try {
        const res = await api.request<{ data?: GitBranchSummary[] }>({
          url: `${PORTAINER_RESOURCE}:listGitBranches`,
          method: 'get',
          params: { gitRepositoryId: repoId },
        });
        setBranches(Array.isArray(res?.data?.data) ? res.data.data : []);
      } catch {
        setBranches([]);
      } finally {
        setLoadingBranches(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (modalOpen && watchedRepoId) {
      loadBranchesForRepo(watchedRepoId);
    } else if (!watchedRepoId) {
      setBranches([]);
    }
  }, [loadBranchesForRepo, modalOpen, watchedRepoId]);

  const loadRuns = useCallback(
    async (pipelineId: number, silent = false) => {
      if (!silent) setLoadingRuns(true);
      try {
        const res = await api.request<{
          data?: PortainerGitPipelineRunRecord[] | { rows?: PortainerGitPipelineRunRecord[] };
        }>({
          url: `${PORTAINER_RESOURCE}:listPipelineRuns`,
          method: 'get',
          params: { pipelineId, page: 1, pageSize: 30 },
        });
        const payload = res?.data?.data;
        const rows = Array.isArray(payload) ? payload : payload?.rows;
        setRuns(Array.isArray(rows) ? rows : []);
      } catch (error) {
        if (!silent) {
          message.error(extractApiErrorMessage(error, t('Failed to load pipeline run history')));
        }
      } finally {
        if (!silent) setLoadingRuns(false);
      }
    },
    [api, t],
  );

  useEffect(() => {
    if (!historyPipeline) return undefined;
    const hasActive = runs.some((r) => r.state === 'queued' || r.state === 'running');
    if (!hasActive) return undefined;
    const timer = setInterval(() => {
      loadRuns(historyPipeline.id, true);
      loadInitialData();
    }, 4000);
    return () => clearInterval(timer);
  }, [historyPipeline, loadInitialData, loadRuns, runs]);

  const openCreateModal = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      enabled: true,
      branch: 'main',
      pollIntervalSec: DEFAULT_POLL_INTERVAL_SEC,
      injectGitEnv: true,
      imageTagEnvName: 'IMAGE_TAG',
      imageTagTemplate: '{{shortSha}}',
      buildRepullImage: true,
      buildPrune: false,
      buildWaitMode: 'settlement',
      buildTimeoutMs: DEFAULT_BUILD_TIMEOUT_MS,
      deployEnabled: false,
      deployRepullImage: true,
      deployPrune: false,
      deployTimeoutMs: DEFAULT_TIMEOUT_MS,
      deployWaitCooldown: true,
      deployCooldownBufferSec: DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC,
      imageRepoFilter: '',
      imageCleanupEnabled: false,
      imageKeepCount: DEFAULT_IMAGE_KEEP_COUNT,
      imageMaxAgeDays: DEFAULT_IMAGE_MAX_AGE_DAYS,
      imageProtectedTags: DEFAULT_PROTECTED_IMAGE_TAGS,
      imagePruneDangling: true,
      imagePruneBuildCache: false,
    });
    setModalOpen(true);
  };

  const openEditModal = (record: PortainerGitPipelineRecord) => {
    setEditing(record);
    form.resetFields();
    form.setFieldsValue({
      name: record.name,
      enabled: record.enabled,
      gitRepositoryId: record.gitRepositoryId,
      branch: record.branch,
      pollIntervalSec: record.pollIntervalSec,
      injectGitEnv: record.injectGitEnv,
      imageTagEnvName: record.imageTagEnvName ?? '',
      imageTagTemplate: record.imageTagTemplate ?? '{{shortSha}}',
      buildInstanceId: record.buildInstanceId ?? null,
      buildEndpointId: record.buildEndpointId ?? null,
      buildStackId: record.buildStackId,
      buildStackName: record.buildStackName ?? null,
      buildGitReference: record.buildGitReference ?? '',
      buildRepullImage: record.buildRepullImage,
      buildPrune: record.buildPrune,
      buildWaitMode: record.buildWaitMode,
      buildEnvText: record.buildEnvText ?? '',
      buildTimeoutMs: record.buildTimeoutMs,
      deployEnabled: record.deployEnabled,
      deployInstanceId: record.deployInstanceId ?? null,
      deployEndpointId: record.deployEndpointId ?? null,
      deployStackId: record.deployStackId ?? null,
      deployStackName: record.deployStackName ?? null,
      deployGitReference: record.deployGitReference ?? '',
      deployRepullImage: record.deployRepullImage,
      deployPrune: record.deployPrune,
      deployEnvText: record.deployEnvText ?? '',
      deployTimeoutMs: record.deployTimeoutMs,
      deployWaitCooldown: record.deployWaitCooldown ?? true,
      deployCooldownBufferSec: record.deployCooldownBufferSec ?? DEFAULT_DEPLOY_COOLDOWN_BUFFER_SEC,
      imageRepoFilter: record.imageRepoFilter ?? '',
      imageCleanupEnabled: record.imageCleanupEnabled,
      imageKeepCount: record.imageKeepCount ?? DEFAULT_IMAGE_KEEP_COUNT,
      imageMaxAgeDays: record.imageMaxAgeDays ?? DEFAULT_IMAGE_MAX_AGE_DAYS,
      imageProtectedTags: record.imageProtectedTags ?? DEFAULT_PROTECTED_IMAGE_TAGS,
      imagePruneDangling: record.imagePruneDangling !== false,
      imagePruneBuildCache: Boolean(record.imagePruneBuildCache),
    });
    setModalOpen(true);
  };

  const handleSave = async () => {
    let values: PipelineFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await api.request({
          url: `${PORTAINER_RESOURCE}:updatePipeline`,
          method: 'post',
          params: { filterByTk: editing.id },
          data: { values },
        });
        message.success(t('Git build & deploy pipeline updated'));
      } else {
        await api.request({
          url: `${PORTAINER_RESOURCE}:createPipeline`,
          method: 'post',
          data: { values },
        });
        message.success(t('Git build & deploy pipeline created'));
      }
      setModalOpen(false);
      await loadInitialData();
    } catch (error) {
      message.error(extractApiErrorMessage(error, t('Failed to save Git build & deploy pipeline')));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (record: PortainerGitPipelineRecord, checked: boolean) => {
    try {
      await api.request({
        url: `${PORTAINER_RESOURCE}:updatePipeline`,
        method: 'post',
        params: { filterByTk: record.id },
        data: { values: { enabled: checked } },
      });
      await loadInitialData();
    } catch (error) {
      message.error(extractApiErrorMessage(error, t('Failed to update status')));
    }
  };

  const handleToggleDeployEnabled = async (record: PortainerGitPipelineRecord, checked: boolean) => {
    if (checked && !record.deployStackId) {
      openEditModal({ ...record, deployEnabled: true });
      return;
    }
    try {
      await api.request({
        url: `${PORTAINER_RESOURCE}:updatePipeline`,
        method: 'post',
        params: { filterByTk: record.id },
        data: { values: { deployEnabled: checked } },
      });
      message.success(
        checked ? t('Runtime stack auto-deploy enabled') : t('Runtime stack auto-deploy disabled (build stack only)'),
      );
      await loadInitialData();
    } catch (error) {
      message.error(extractApiErrorMessage(error, t('Failed to update status')));
    }
  };

  const handleCheckNow = async (record: PortainerGitPipelineRecord) => {
    setCheckingId(record.id);
    try {
      const res = await api.request<{
        data?: { changed?: boolean; headSha?: string; triggeredRun?: PortainerGitPipelineRunRecord | null };
      }>({
        url: `${PORTAINER_RESOURCE}:checkPipelineNow`,
        method: 'post',
        params: { filterByTk: record.id },
      });
      const payload = res?.data?.data;
      if (payload?.changed && payload.triggeredRun) {
        message.success(
          t('Detected new commit {{sha}} and triggered pipeline run #{{runId}}', {
            sha: payload.headSha?.slice(0, 7) ?? '',
            runId: payload.triggeredRun.id,
          }),
        );
      } else {
        message.info(
          t('Branch {{branch}} is up to date ({{sha}})', {
            branch: record.branch,
            sha: payload?.headSha?.slice(0, 7) ?? '-',
          }),
        );
      }
      await loadInitialData();
    } catch (error) {
      message.error(extractApiErrorMessage(error, t('Failed to check Git branch')));
    } finally {
      setCheckingId(null);
    }
  };

  const handleRunNow = async (record: PortainerGitPipelineRecord) => {
    setRunningId(record.id);
    try {
      const res = await api.request<{ data?: PortainerGitPipelineRunRecord }>({
        url: `${PORTAINER_RESOURCE}:runPipelineNow`,
        method: 'post',
        params: { filterByTk: record.id },
      });
      const runId = res?.data?.data?.id;
      message.success(runId ? t('Started pipeline run #{{runId}}', { runId }) : t('Pipeline run started'));
      await loadInitialData();
      setHistoryPipeline(record);
      await loadRuns(record.id);
    } catch (error) {
      message.error(extractApiErrorMessage(error, t('Failed to start pipeline run')));
    } finally {
      setRunningId(null);
    }
  };

  const handleDelete = async (record: PortainerGitPipelineRecord) => {
    try {
      await api.request({
        url: `${PORTAINER_RESOURCE}:deletePipeline`,
        method: 'post',
        params: { filterByTk: record.id },
      });
      message.success(t('Git build & deploy pipeline deleted'));
      await loadInitialData();
    } catch (error) {
      message.error(extractApiErrorMessage(error, t('Failed to delete pipeline')));
    }
  };

  const renderRunStateTag = (state?: string | null) => {
    if (!state) return <Tag>{t('Never run')}</Tag>;
    if (state === 'succeeded') {
      return (
        <Tag color="success" icon={<CheckCircleOutlined aria-hidden="true" />}>
          {t('Succeeded')}
        </Tag>
      );
    }
    if (state === 'running' || state === 'queued') {
      return (
        <Tag color="processing" icon={<SyncOutlined spin aria-hidden="true" />}>
          {state === 'queued' ? t('Queued') : t('Running')}
        </Tag>
      );
    }
    return <Tag color="error">{t('Failed')}</Tag>;
  };

  const columns: ColumnsType<PortainerGitPipelineRecord> = [
    {
      title: t('Name'),
      dataIndex: 'name',
      key: 'name',
      render: (val: string, record) => (
        <Space direction="vertical" size={2}>
          <Space size="small">
            <Typography.Text strong>{val}</Typography.Text>
            <Tag>{t('Every {{sec}}s', { sec: record.pollIntervalSec })}</Tag>
          </Space>
          {record.lastCheckError ? (
            <Typography.Text type="danger" style={{ fontSize: 12 }}>
              {record.lastCheckError}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Git Branch & Baseline'),
      key: 'git',
      render: (_val, record) => (
        <Space direction="vertical" size={2}>
          <Space size={4} wrap>
            <BranchesOutlined aria-hidden="true" />
            <Typography.Text>{record.gitRepositoryName || `#${record.gitRepositoryId}`}</Typography.Text>
            <Tag color="blue">{record.branch}</Tag>
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            SHA: <Typography.Text code>{record.lastKnownSha ? record.lastKnownSha.slice(0, 7) : '-'}</Typography.Text>
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Step 1: Build / Primary Stack'),
      key: 'buildStack',
      render: (_val, record) => (
        <Space direction="vertical" size={2}>
          <Typography.Text>
            {record.buildStackName ? `${record.buildStackName} (#${record.buildStackId})` : `#${record.buildStackId}`}
          </Typography.Text>
          <Tag color={record.buildWaitMode === 'container_exit_zero' ? 'gold' : 'geekblue'}>
            {record.buildWaitMode === 'container_exit_zero' ? t('Wait ExitCode = 0') : t('Wait Stack Active')}
          </Tag>
        </Space>
      ),
    },
    {
      title: t('Step 2: Runtime Stack Deploy'),
      key: 'deployStack',
      render: (_val, record) => (
        <Space size="small">
          <Switch
            size="small"
            checked={record.deployEnabled}
            aria-label={`${t('Toggle runtime deploy stack')}: ${record.name}`}
            onChange={(checked) => handleToggleDeployEnabled(record, checked)}
          />
          {record.deployEnabled && record.deployStackId ? (
            <Typography.Text>
              {record.deployStackName
                ? `${record.deployStackName} (#${record.deployStackId})`
                : `#${record.deployStackId}`}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary">{t('Off (Build stack only)')}</Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: t('Schedule'),
      dataIndex: 'enabled',
      key: 'enabled',
      width: 95,
      render: (enabled: boolean, record) => (
        <Switch
          checked={Boolean(enabled)}
          aria-label={`${t('Toggle schedule')}: ${record.name}`}
          onChange={(checked) => handleToggleEnabled(record, checked)}
        />
      ),
    },
    {
      title: t('Last Run'),
      key: 'lastRun',
      render: (_val, record) => (
        <Space direction="vertical" size={2}>
          {renderRunStateTag(record.lastRunState)}
          {record.lastRunAt ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {new Date(record.lastRunAt).toLocaleString()}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Actions'),
      key: 'actions',
      render: (_val, record) => (
        <Space size="small" wrap>
          <Button
            size="small"
            icon={<SyncOutlined aria-hidden="true" />}
            loading={checkingId === record.id}
            aria-label={`${t('Check branch')}: ${record.name}`}
            onClick={() => handleCheckNow(record)}
          >
            {t('Check branch')}
          </Button>
          <Popconfirm
            title={t('Run build & deploy now with the latest commit on {{branch}}?', { branch: record.branch })}
            onConfirm={() => handleRunNow(record)}
            okText={t('Run now')}
            cancelText={t('Cancel')}
          >
            <Button
              size="small"
              type="primary"
              ghost
              icon={<PlayCircleOutlined aria-hidden="true" />}
              loading={runningId === record.id}
              aria-label={`${t('Run now')}: ${record.name}`}
            >
              {t('Run now')}
            </Button>
          </Popconfirm>
          <Button
            size="small"
            icon={<AppstoreOutlined aria-hidden="true" />}
            aria-label={`${t('Images')}: ${record.name}`}
            onClick={() => setImagesPipeline(record)}
          >
            {t('Images')}
          </Button>
          {record.lastRunId ? (
            <Button
              size="small"
              type={record.lastRunState === 'running' || record.lastRunState === 'queued' ? 'primary' : 'default'}
              icon={<FileTextOutlined aria-hidden="true" />}
              aria-label={`${t('Logs')}: ${record.name}`}
              onClick={() => setLogsTarget({ runId: record.lastRunId as number, pipelineName: record.name })}
            >
              {record.lastRunState === 'running' || record.lastRunState === 'queued' ? t('Live Logs') : t('Logs')}
            </Button>
          ) : null}
          <Button
            size="small"
            icon={<HistoryOutlined aria-hidden="true" />}
            aria-label={`${t('History')}: ${record.name}`}
            onClick={() => {
              setHistoryPipeline(record);
              loadRuns(record.id);
            }}
          >
            {t('History')}
          </Button>
          <Button
            size="small"
            icon={<EditOutlined aria-hidden="true" />}
            aria-label={`${t('Edit pipeline')}: ${record.name}`}
            onClick={() => openEditModal(record)}
          />
          <Popconfirm
            title={t('Delete this Git build & deploy pipeline?')}
            onConfirm={() => handleDelete(record)}
            okText={t('Delete')}
            cancelText={t('Cancel')}
          >
            <Button
              size="small"
              danger
              icon={<DeleteOutlined aria-hidden="true" />}
              aria-label={`${t('Delete pipeline')}: ${record.name}`}
            />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const runColumns: ColumnsType<PortainerGitPipelineRunRecord> = [
    {
      title: t('ID'),
      dataIndex: 'id',
      key: 'id',
      width: 70,
      render: (id: number) => `#${id}`,
    },
    {
      title: t('Commit & Trigger'),
      key: 'commit',
      render: (_val, run) => (
        <Space direction="vertical" size={2}>
          <Space size={4} wrap>
            <Tag color={run.triggeredBy === 'manual' ? 'purple' : 'cyan'}>
              {run.triggeredBy === 'manual' ? t('Manual') : t('Schedule')}
            </Tag>
            <Typography.Text code>{run.commitSha.slice(0, 7)}</Typography.Text>
            {run.previousSha && run.previousSha !== run.commitSha ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                ({t('from')} {run.previousSha.slice(0, 7)})
              </Typography.Text>
            ) : null}
          </Space>
          {run.commitMessage ? (
            <Typography.Text type="secondary" ellipsis style={{ maxWidth: 280, fontSize: 12 }}>
              {run.commitMessage}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Status & Stage'),
      key: 'state',
      render: (_val, run) => (
        <Space size={4} wrap>
          {renderRunStateTag(run.state)}
          <Tag>{run.currentStage}</Tag>
          {run.executionId != null ? (
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: 'auto' }}
              href={resolveWorkflowExecutionHref(run.executionId, app)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {`${t('Execution')} #${run.executionId}`}
            </Button>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Build -> Deploy'),
      key: 'stages',
      render: (_val, run) => {
        const buildOk = isStageSummary(run.buildResult);
        const deployStage = run.deployResult;
        const deploySkipped = Boolean(deployStage && 'skipped' in deployStage && deployStage.skipped);
        const deployOk = isStageSummary(deployStage);
        return (
          <Space size={4} wrap>
            <Tag color={buildOk ? 'success' : run.state === 'failed' ? 'error' : 'default'}>
              {t('Build')}: {buildOk ? `${run.buildResult.stackName}` : '-'}
            </Tag>
            {deploySkipped || !run.deployEnabled ? (
              <Tag>{t('Deploy: Off')}</Tag>
            ) : (
              <Tag color={deployOk ? 'success' : run.state === 'failed' && buildOk ? 'error' : 'default'}>
                {t('Deploy')}: {deployOk ? `${deployStage.stackName}` : '-'}
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: t('Duration'),
      dataIndex: 'durationMs',
      key: 'durationMs',
      width: 100,
      render: (ms?: number | null) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)}s` : '-'),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 115,
      render: (_val, run) => (
        <Button
          size="small"
          type={run.state === 'running' || run.state === 'queued' ? 'primary' : 'default'}
          htmlType="button"
          icon={<FileTextOutlined aria-hidden="true" />}
          aria-label={`${t('Logs')} #${run.id}`}
          onClick={() =>
            setLogsTarget({
              runId: run.id,
              pipelineName: historyPipeline?.name ?? `#${run.pipelineId}`,
            })
          }
        >
          {run.state === 'running' || run.state === 'queued' ? t('Live Logs') : t('Logs')}
        </Button>
      ),
    },
  ];

  const repoOptions = useMemo(
    () =>
      repositories.map((repo) => ({
        value: repo.id,
        searchLabel: `${repo.name} ${repo.repoUrl}`,
        label: `${repo.name} (${repo.repoUrl})`,
      })),
    [repositories],
  );

  const branchAutoCompleteOptions = useMemo(
    () =>
      branches.map((b) => ({
        value: b.name,
        label: (
          <Flex justify="space-between" align="center" gap="small">
            <span>{b.name}</span>
            <span>
              {b.isDefault ? <Tag color="blue">{t('Default')}</Tag> : null}
              {b.sha ? <Typography.Text code>{b.sha.slice(0, 7)}</Typography.Text> : null}
            </span>
          </Flex>
        ),
      })),
    [branches, t],
  );

  return (
    <div style={{ padding: 24 }}>
      <Card
        title={<span id={tableHeadingId}>{t('Git Build & Deploy Pipelines')}</span>}
        extra={
          <Space>
            <Button
              htmlType="button"
              icon={<ReloadOutlined aria-hidden="true" />}
              onClick={loadInitialData}
              loading={loading}
            >
              {t('Refresh')}
            </Button>
            <Button
              htmlType="button"
              type="primary"
              icon={<PlusOutlined aria-hidden="true" />}
              onClick={openCreateModal}
            >
              {t('Add Git Pipeline')}
            </Button>
          </Space>
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t(
            'Monitor a selected Git branch on schedule: when merged commits change HEAD SHA, automatically run your existing Build / Primary Stack and optionally redeploy a separate Runtime Compose Stack.',
          )}
        />

        {repositories.length === 0 && !loading ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message={t(
              'No accessible Git repositories found. Add a repository in Git Manager Settings first so branches can be monitored.',
            )}
          />
        ) : null}

        <div tabIndex={0} role="region" aria-labelledby={tableHeadingId} style={{ overflowX: 'auto' }}>
          <Table<PortainerGitPipelineRecord>
            rowKey="id"
            loading={loading}
            columns={columns}
            dataSource={pipelines}
            pagination={false}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: <Empty description={t('No Git build & deploy pipelines configured yet')} /> }}
          />
        </div>
      </Card>

      <Modal
        title={editing ? t('Edit Git Build & Deploy Pipeline') : t('Add Git Build & Deploy Pipeline')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        width={760}
        destroyOnClose
        footer={
          <Flex justify="flex-end" gap="small">
            <Button htmlType="button" onClick={() => setModalOpen(false)}>
              {t('Cancel')}
            </Button>
            <Button type="primary" loading={saving} onClick={handleSave}>
              {t('Save')}
            </Button>
          </Flex>
        }
      >
        <Form form={form} layout="vertical" validateTrigger={['onBlur', 'onSubmit']}>
          <Card size="small" title={t('1. Git Branch Schedule & Variables')} style={{ marginBottom: 16 }}>
            <Flex gap="middle" wrap="wrap">
              <Form.Item
                name="name"
                label={t('Pipeline name')}
                style={{ flex: '2 1 280px' }}
                rules={[{ required: true, message: t('Pipeline name is required') }]}
              >
                <Input placeholder={t('Example: Portal Main Auto Build & Deploy')} maxLength={200} />
              </Form.Item>

              <Form.Item
                name="pollIntervalSec"
                label={t('Check interval (seconds)')}
                style={{ flex: '1 1 160px' }}
                rules={[{ required: true }]}
              >
                <InputNumber
                  min={MIN_POLL_INTERVAL_SEC}
                  max={MAX_POLL_INTERVAL_SEC}
                  step={30}
                  style={{ width: '100%' }}
                />
              </Form.Item>

              <Form.Item name="enabled" label={t('Schedule')} valuePropName="checked">
                <Switch />
              </Form.Item>
            </Flex>

            <Flex gap="middle" wrap="wrap">
              <Form.Item
                name="gitRepositoryId"
                label={t('Git repository (from Git Manager)')}
                style={{ flex: '2 1 300px' }}
                rules={[{ required: true, message: t('Please select a Git repository') }]}
              >
                <Select
                  showSearch
                  optionFilterProp="searchLabel"
                  options={repoOptions}
                  placeholder={t('Select repository')}
                  onChange={(repoId) => {
                    const matched = repositories.find((r) => r.id === repoId);
                    if (matched?.defaultBranch) {
                      form.setFieldValue('branch', matched.defaultBranch);
                    }
                  }}
                />
              </Form.Item>

              <Form.Item
                label={t('Target branch to watch')}
                required
                style={{ flex: '1 1 220px' }}
                extra={t('Baseline SHA is recorded on save; auto-run triggers on subsequent commits/merges.')}
              >
                <Flex gap="small">
                  <Form.Item
                    name="branch"
                    noStyle
                    rules={[{ required: true, message: t('Target branch is required') }]}
                  >
                    <AutoComplete
                      options={branchAutoCompleteOptions}
                      style={{ flex: 1, minWidth: 0 }}
                      filterOption={(inputValue, option) =>
                        String(option?.value ?? '')
                          .toLowerCase()
                          .includes(inputValue.toLowerCase())
                      }
                    >
                      <Input placeholder="main" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
                    </AutoComplete>
                  </Form.Item>
                  <Button
                    htmlType="button"
                    icon={<ReloadOutlined aria-hidden="true" />}
                    loading={loadingBranches}
                    disabled={!watchedRepoId}
                    aria-label={t('Refresh Git branches')}
                    onClick={() => loadBranchesForRepo(watchedRepoId)}
                  />
                </Flex>
              </Form.Item>
            </Flex>

            <Form.Item name="injectGitEnv" valuePropName="checked" style={{ marginBottom: 8 }}>
              <Checkbox>
                {t('Pass GIT_COMMIT_SHA, GIT_SHORT_SHA, and GIT_BRANCH environment variables to stacks')}
              </Checkbox>
            </Form.Item>

            {watchedInjectGitEnv !== false ? (
              <Flex gap="middle" wrap="wrap">
                <Form.Item
                  name="imageTagEnvName"
                  label={t('Image tag env variable name (optional)')}
                  style={{ flex: '1 1 220px', marginBottom: 0 }}
                >
                  <Input placeholder="IMAGE_TAG" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
                </Form.Item>
                <Form.Item
                  name="imageTagTemplate"
                  label={t('Image tag value template')}
                  extra={t(
                    'Supports {{shortSha}}, {{sha}}, {{branch}}, {{date}} (yyyy-mm-dd), and {{time}} (hhmmss). Date and time use the server time zone.',
                  )}
                  style={{ flex: '1 1 260px', marginBottom: 0 }}
                >
                  <Input placeholder="{{shortSha}}" autoCorrect="off" autoCapitalize="none" spellCheck={false} />
                </Form.Item>
              </Flex>
            ) : null}
          </Card>

          <Card
            size="small"
            title={t('2. Step 1 — Build Stack or In-Place Build & Deploy Stack')}
            style={{ marginBottom: 16 }}
          >
            <StackTargetGroup prefix="build" instances={instances} required />

            <Form.Item
              name="buildWaitMode"
              label={t('Build completion criteria')}
              extra={t(
                'Choose ExitCode = 0 when Step 1 is a one-shot builder stack that builds/pushes an image and stops before Step 2.',
              )}
            >
              <Radio.Group>
                <Space direction="vertical">
                  <Radio value="settlement">
                    {t('Wait for Portainer stack Active (stack builds & runs in-place)')}
                  </Radio>
                  <Radio value="container_exit_zero">
                    {t('Wait for builder container(s) to finish with ExitCode = 0 (one-shot image builder)')}
                  </Radio>
                </Space>
              </Radio.Group>
            </Form.Item>

            <Space size="large" wrap style={{ marginBottom: 8 }}>
              <Form.Item name="buildRepullImage" valuePropName="checked" noStyle>
                <Checkbox>{t('Force pull / repull latest images')}</Checkbox>
              </Form.Item>
              <Form.Item name="buildPrune" valuePropName="checked" noStyle>
                <Checkbox>{t('Prune orphan services on redeploy')}</Checkbox>
              </Form.Item>
            </Space>

            <Collapse
              size="small"
              items={[
                {
                  key: 'build-advanced',
                  label: t('Advanced Build Stack options (Git ref, timeout, extra .env)'),
                  children: (
                    <>
                      <Flex gap="middle" wrap="wrap">
                        <Form.Item
                          name="buildGitReference"
                          label={t('Git branch / tag override (optional)')}
                          style={{ flex: '1 1 260px' }}
                        >
                          <Input
                            placeholder="refs/heads/main"
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                          />
                        </Form.Item>
                        <Form.Item name="buildTimeoutMs" label={t('Build timeout (ms)')} style={{ flex: '1 1 180px' }}>
                          <InputNumber
                            min={MIN_TIMEOUT_MS}
                            max={MAX_TIMEOUT_MS}
                            step={30_000}
                            style={{ width: '100%' }}
                          />
                        </Form.Item>
                      </Flex>
                      <Form.Item
                        name="buildEnvText"
                        label={t('Extra .env variables for Build Stack')}
                        style={{ marginBottom: 0 }}
                      >
                        <Input.TextArea rows={3} placeholder={'BUILD_TARGET=production\nDOCKER_BUILDKIT=1'} />
                      </Form.Item>
                    </>
                  ),
                },
              ]}
            />
          </Card>

          <Card
            size="small"
            title={
              <Flex justify="space-between" align="center">
                <span>{t('3. Step 2 — Runtime Compose Stack Deploy (Optional)')}</span>
                <Form.Item name="deployEnabled" valuePropName="checked" noStyle>
                  <Switch aria-label={t('Run deploy on a separate Runtime Stack after Step 1 succeeds')} />
                </Form.Item>
              </Flex>
            }
          >
            {!watchedDeployEnabled ? (
              <Typography.Text type="secondary">
                {t(
                  'Disabled: pipeline stops after Step 1 completes (suitable when your single stack already builds and deploys in-place). Turn on the switch above to deploy a separate Runtime Compose Stack afterward.',
                )}
              </Typography.Text>
            ) : (
              <>
                <StackTargetGroup prefix="deploy" instances={instances} required />

                <Space size="large" wrap style={{ marginBottom: 8 }}>
                  <Form.Item name="deployRepullImage" valuePropName="checked" noStyle>
                    <Checkbox>{t('Force pull newly built image on Runtime Stack')}</Checkbox>
                  </Form.Item>
                  <Form.Item name="deployPrune" valuePropName="checked" noStyle>
                    <Checkbox>{t('Prune orphan services on redeploy')}</Checkbox>
                  </Form.Item>
                </Space>

                <Flex gap="middle" wrap="wrap" align="center">
                  <Form.Item
                    name="deployWaitCooldown"
                    valuePropName="checked"
                    style={{ flex: '2 1 340px', marginBottom: 12 }}
                    extra={t(
                      'When Portainer reports a cooldown, retry only the runtime deployment using the built image. The wait counts toward the deploy timeout.',
                    )}
                  >
                    <Checkbox>{t('Wait for Portainer cooldown and retry')}</Checkbox>
                  </Form.Item>
                  <Form.Item
                    name="deployCooldownBufferSec"
                    label={t('Extra wait after cooldown (seconds)')}
                    style={{ flex: '1 1 230px', marginBottom: 12 }}
                    rules={
                      watchedDeployWaitCooldown === false
                        ? []
                        : [
                            {
                              required: true,
                              type: 'integer',
                              min: 0,
                              max: MAX_DEPLOY_COOLDOWN_BUFFER_SEC,
                              message: t('Enter a whole number from 0 to {{max}}.', {
                                max: MAX_DEPLOY_COOLDOWN_BUFFER_SEC,
                              }),
                            },
                          ]
                    }
                  >
                    <InputNumber
                      disabled={watchedDeployWaitCooldown === false}
                      min={0}
                      max={MAX_DEPLOY_COOLDOWN_BUFFER_SEC}
                      precision={0}
                      style={{ width: '100%' }}
                    />
                  </Form.Item>
                </Flex>

                <Collapse
                  size="small"
                  items={[
                    {
                      key: 'deploy-advanced',
                      label: t('Advanced Runtime Stack options (Git ref, timeout, extra .env)'),
                      children: (
                        <>
                          <Flex gap="middle" wrap="wrap">
                            <Form.Item
                              name="deployGitReference"
                              label={t('Git branch / tag override (optional)')}
                              style={{ flex: '1 1 260px' }}
                            >
                              <Input
                                placeholder="refs/heads/main"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                              />
                            </Form.Item>
                            <Form.Item
                              name="deployTimeoutMs"
                              label={t('Deploy timeout (ms)')}
                              style={{ flex: '1 1 180px' }}
                            >
                              <InputNumber
                                min={MIN_TIMEOUT_MS}
                                max={MAX_TIMEOUT_MS}
                                step={15_000}
                                style={{ width: '100%' }}
                              />
                            </Form.Item>
                          </Flex>
                          <Form.Item
                            name="deployEnvText"
                            label={t('Extra .env variables for Runtime Stack')}
                            style={{ marginBottom: 0 }}
                          >
                            <Input.TextArea rows={3} placeholder="APP_ENV=production" />
                          </Form.Item>
                        </>
                      ),
                    },
                  ]}
                />
              </>
            )}
          </Card>
          <Card
            size="small"
            style={{ marginTop: 16 }}
            title={
              <Flex justify="space-between" align="center">
                <span>{t('4. Image Management & Auto-Cleanup Rule (Optional)')}</span>
                <Form.Item name="imageCleanupEnabled" valuePropName="checked" noStyle>
                  <Switch aria-label={t('Auto-delete unused old images after pipeline succeeds')} />
                </Form.Item>
              </Flex>
            }
          >
            <Form.Item
              name="imageRepoFilter"
              label={t('Built image repository filter (optional)')}
              extra={t(
                'Auto-detected from Build/Runtime Compose files by default. Specify explicitly (e.g. registry.local/org/portal) when your builder script uses custom image names.',
              )}
              style={{ marginBottom: watchedImageCleanupEnabled ? 12 : 0 }}
            >
              <Input
                placeholder="registry.local/org/portal"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Form.Item>

            {watchedImageCleanupEnabled ? (
              <>
                <Flex gap="middle" wrap="wrap">
                  <Form.Item
                    name="imageKeepCount"
                    label={t('Keep latest N images per repository')}
                    style={{ flex: '1 1 220px' }}
                  >
                    <InputNumber min={0} max={500} style={{ width: '100%' }} />
                  </Form.Item>

                  <Form.Item
                    name="imageMaxAgeDays"
                    label={t('Only delete images older than N days (0 = any age)')}
                    style={{ flex: '1 1 240px' }}
                  >
                    <InputNumber min={0} max={3650} style={{ width: '100%' }} />
                  </Form.Item>
                </Flex>

                <Form.Item name="imageProtectedTags" label={t('Protected tags (never delete, supports * wildcard)')}>
                  <Input
                    placeholder="latest,prod,production,stable,release-*"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                </Form.Item>

                <Space size="large" wrap>
                  <Form.Item name="imagePruneDangling" valuePropName="checked" style={{ marginBottom: 0 }}>
                    <Checkbox>{t('Remove unused dangling (<none>) images')}</Checkbox>
                  </Form.Item>
                  <Form.Item name="imagePruneBuildCache" valuePropName="checked" style={{ marginBottom: 0 }}>
                    <Checkbox>{t('Prune unused Docker BuildKit build cache')}</Checkbox>
                  </Form.Item>
                </Space>
              </>
            ) : null}
          </Card>
        </Form>
      </Modal>

      <Drawer
        title={
          <span id={runsHeadingId}>
            {historyPipeline ? `${t('Run History')} — ${historyPipeline.name}` : t('Run History')}
          </span>
        }
        width={820}
        open={Boolean(historyPipeline)}
        onClose={() => {
          setHistoryPipeline(null);
          setRuns([]);
        }}
        extra={
          historyPipeline ? (
            <Button
              htmlType="button"
              icon={<ReloadOutlined aria-hidden="true" />}
              loading={loadingRuns}
              onClick={() => loadRuns(historyPipeline.id)}
            >
              {t('Refresh')}
            </Button>
          ) : null
        }
      >
        <div tabIndex={0} role="region" aria-labelledby={runsHeadingId} style={{ overflowX: 'auto' }}>
          <Table<PortainerGitPipelineRunRecord>
            rowKey="id"
            size="small"
            loading={loadingRuns}
            columns={runColumns}
            dataSource={runs}
            pagination={{ pageSize: 15 }}
            scroll={{ x: 'max-content' }}
            expandable={{
              expandedRowRender: (run) => (
                <Space direction="vertical" style={{ width: '100%' }} size="small">
                  <Descriptions size="small" bordered column={2}>
                    <Descriptions.Item label={t('Branch')}>{run.branch}</Descriptions.Item>
                    <Descriptions.Item label={t('Commit SHA')}>
                      <Typography.Text code>{run.commitSha}</Typography.Text>
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Started at')}>
                      {run.startedAt ? new Date(run.startedAt).toLocaleString() : '-'}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Finished at')}>
                      {run.finishedAt ? new Date(run.finishedAt).toLocaleString() : '-'}
                    </Descriptions.Item>
                    {run.appliedEnv && Object.keys(run.appliedEnv).length > 0 ? (
                      <Descriptions.Item label={t('Applied environment (masked)')} span={2}>
                        <Space size={4} wrap>
                          {Object.entries(run.appliedEnv).map(([k, v]) => (
                            <Tag key={k}>
                              {k}={v}
                            </Tag>
                          ))}
                        </Space>
                      </Descriptions.Item>
                    ) : null}
                  </Descriptions>

                  {isStageSummary(run.buildResult) ? (
                    <Alert
                      type="success"
                      message={`${t('Step 1 Build Stack')}: ${run.buildResult.stackName} (#${
                        run.buildResult.stackId
                      }) — ${(run.buildResult.durationMs / 1000).toFixed(1)}s`}
                      description={
                        run.buildResult.exitStates?.length
                          ? run.buildResult.exitStates
                              .map((c) => `${c.name || c.id}: ${c.state} (exitCode=${c.exitCode ?? 0})`)
                              .join(', ')
                          : `${t('Running containers')}: ${run.buildResult.runningCount}/${run.buildResult.totalCount}`
                      }
                    />
                  ) : null}

                  {isStageSummary(run.deployResult) ? (
                    <Alert
                      type="success"
                      message={`${t('Step 2 Runtime Deploy Stack')}: ${run.deployResult.stackName} (#${
                        run.deployResult.stackId
                      }) — ${(run.deployResult.durationMs / 1000).toFixed(1)}s`}
                      description={`${t('Running containers')}: ${run.deployResult.runningCount}/${
                        run.deployResult.totalCount
                      }`}
                    />
                  ) : null}

                  {run.cleanupResult ? (
                    <Alert
                      type="info"
                      message={t(
                        'Executed cleanup: deleted {{del}} image(s), untagged {{untag}} tag(s), reclaimed {{size}}',
                        {
                          del: run.cleanupResult.deletedImagesCount,
                          untag: run.cleanupResult.untaggedCount,
                          size: formatBytes(run.cleanupResult.totalReclaimedBytes),
                        },
                      )}
                    />
                  ) : null}

                  {run.errorMessage ? (
                    <Alert
                      type="error"
                      showIcon
                      message={t('Error message')}
                      description={
                        <pre
                          style={{
                            margin: 0,
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            maxHeight: 240,
                            overflow: 'auto',
                          }}
                        >
                          {run.errorMessage}
                        </pre>
                      }
                    />
                  ) : null}
                </Space>
              ),
            }}
          />
        </div>
      </Drawer>

      <Drawer
        open={Boolean(imagesPipeline)}
        width={980}
        title={imagesPipeline ? `${t('Docker Images')} — ${imagesPipeline.name}` : t('Docker Images')}
        onClose={() => setImagesPipeline(null)}
        destroyOnClose
      >
        {imagesPipeline ? <PortainerImagesPanel fixedPipeline={imagesPipeline} /> : null}
      </Drawer>

      <PipelineRunLogsDrawer
        open={Boolean(logsTarget)}
        runId={logsTarget?.runId ?? null}
        pipelineName={logsTarget?.pipelineName}
        onClose={() => setLogsTarget(null)}
      />
    </div>
  );
}

export default GitDeployPipelinesPage;
