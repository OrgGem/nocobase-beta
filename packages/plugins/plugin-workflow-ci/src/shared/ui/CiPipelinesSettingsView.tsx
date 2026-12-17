/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  BranchesOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  FileTextOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  StopOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Empty,
  Flex,
  Form,
  Grid,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Segmented,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CI_MANAGER_RESOURCE, CI_PIPELINES_COLLECTION } from '../constants';
import { useWorkflowCiRuntime, type TranslateFn } from '../runtime-context';
import type {
  CiApprovalState,
  CiDeployOutcome,
  CiGateRunPage,
  CiGateRunRecord,
  CiGateRunState,
  CiPipelineRecord,
} from '../types';
import { GateReviewPanel } from './GateReviewPanel';
import { resolveTestRunHref, resolveWorkflowExecutionHref } from './workflowRoutes';

interface CiMetaPayload {
  clusterRunnerAvailable?: boolean;
  tenants: Array<{ id: number; key: string; name: string }>;
  gitRepos: Array<{ id: number; name: string }>;
  portainerInstances: Array<{ id: number; name: string }>;
  portainerPipelines: Array<{ id: number; name: string; deployEnabled?: boolean }>;
  agentLoopPatterns: Array<{ id: number; key: string; name: string }>;
  users: Array<{ id: number; username: string; nickname: string }>;
}

function unwrapBody<T>(resp: { data: { data?: T } | T }): T {
  const outer = resp.data;
  if (outer && typeof outer === 'object' && 'data' in outer && outer.data !== undefined) {
    return outer.data as T;
  }
  return outer as T;
}

function renderGateStateTag(t: TranslateFn, state: CiGateRunState | string): React.ReactNode {
  const progress: Record<string, string> = {
    running_ci: t('Running tests'),
    triaging: t('Investigating'),
    publishing_feedback: t('Posting results'),
    promoting_deploy: t('Applying changes'),
  };
  switch (state) {
    case 'succeeded':
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          {t('Succeeded')}
        </Tag>
      );
    case 'waiting_approval':
      return <Tag color="warning">{t('Waiting for QA')}</Tag>;
    case 'failed':
      return (
        <Tag color="error" icon={<CloseCircleOutlined />}>
          {t('Failed or blocked')}
        </Tag>
      );
    case 'canceled':
      return <Tag>{t('Canceled')}</Tag>;
    case 'queued':
      return <Tag>{t('Queued')}</Tag>;
    default:
      return (
        <Tag color="processing" icon={<SyncOutlined spin />}>
          {progress[state] || state}
        </Tag>
      );
  }
}

function renderVerdictAxisTag(t: TranslateFn, verdict?: string | null, reasonCode?: string | null): React.ReactNode {
  if (!verdict) return <Tag>—</Tag>;
  if (reasonCode === 'FLAKY_RECOVERED')
    return (
      <Tag color="warning" style={{ whiteSpace: 'normal' }}>
        {verdict === 'diff_mismatch' ? t('Flaky with baseline changes') : t('Passed on retry')}
      </Tag>
    );
  const labels: Record<string, string> = {
    passed: t('Passed'),
    failed: t('Failed'),
    diff_mismatch: t('Baseline changes'),
    error: t('Error'),
    canceled: t('Canceled'),
  };
  const color =
    verdict === 'passed'
      ? 'success'
      : verdict === 'diff_mismatch'
        ? 'warning'
        : verdict === 'canceled'
          ? 'default'
          : 'error';
  return (
    <Space size={4} wrap>
      <Tag color={color}>{labels[verdict] || verdict}</Tag>
      {reasonCode && reasonCode !== 'ALL_REQUIRED_PASSED' && reasonCode !== 'DIFF_MISMATCH_ONLY' ? (
        <Tag>{reasonCode}</Tag>
      ) : null}
    </Space>
  );
}

function renderApprovalAxisTag(t: TranslateFn, state?: CiApprovalState | string | null): React.ReactNode {
  const s = state || 'not_required';
  switch (s) {
    case 'applying':
      return <Tag color="processing">{t('Applying approval')}</Tag>;
    case 'approved':
      return <Tag color="success">{t('Approved')}</Tag>;
    case 'pending':
      return <Tag color="warning">{t('Waiting for QA')}</Tag>;
    case 'invalidated':
      return <Tag color="volcano">{t('Expired')}</Tag>;
    case 'rejected':
      return <Tag color="error">{t('Rejected')}</Tag>;
    default:
      return <Tag>{t('Not required')}</Tag>;
  }
}

function renderDeployAxisTag(t: TranslateFn, outcome?: CiDeployOutcome | string | null): React.ReactNode {
  const o = outcome || 'not_applicable';
  switch (o) {
    case 'deployed':
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          {t('Deployed')}
        </Tag>
      );
    case 'rolled_back':
      return (
        <Tag color="orange" icon={<RollbackOutlined />}>
          {t('Rolled back')}
        </Tag>
      );
    case 'ops_intervention_required':
      return (
        <Tag color="red" icon={<StopOutlined />}>
          {t('Needs operations support')}
        </Tag>
      );
    case 'blocked':
      return <Tag color="error">{t('Blocked')}</Tag>;
    case 'failed':
      return <Tag color="error">{t('Deployment failed')}</Tag>;
    case 'pending':
      return (
        <Tag color="processing" icon={<SyncOutlined spin />}>
          {t('Pending')}
        </Tag>
      );
    default:
      return <Tag>{t('Test only')}</Tag>;
  }
}

export interface CiPipelinesSettingsViewProps {
  section?: 'all' | 'pipelines' | 'runs';
}

export const CiPipelinesSettingsView: React.FC<CiPipelinesSettingsViewProps> = ({ section = 'all' }) => {
  const { api, t, app } = useWorkflowCiRuntime();
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const compact = screens.xs === true || (screens.sm && !screens.md);
  const eventLabels = {
    pre_deploy_gate: t('Pre-deployment'),
    push: t('Push'),
    merge_request: t('Pull or merge request'),
    hot_reload_smoke: t('Smoke test'),
    manual: t('Manual run'),
  };
  const [pipelines, setPipelines] = useState<CiPipelineRecord[]>([]);
  const [{ items: gateRuns, total, pendingCount }, setRunPage] = useState<CiGateRunPage>({
    items: [],
    total: 0,
    pendingCount: 0,
  });
  const [query, setQuery] = useState<{ mine: boolean; page: number; pageSize: number; tenantId?: number }>({
    mine: false,
    page: 1,
    pageSize: 10,
  });
  const requestId = useRef(0);
  const initialLink = useRef(
    section === 'pipelines' || typeof window === 'undefined' ? null : new URLSearchParams(window.location.search),
  );
  const [meta, setMeta] = useState<CiMetaPayload>({
    tenants: [],
    gitRepos: [],
    portainerInstances: [],
    portainerPipelines: [],
    agentLoopPatterns: [],
    users: [],
  });
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingPipeline, setEditingPipeline] = useState<CiPipelineRecord | null>(null);
  const [pipelineForm] = Form.useForm();
  const clusterSelected = Form.useWatch('runnerBackend', pipelineForm) === 'cluster_ephemeral';

  const [selectedRun, setSelectedRun] = useState<CiGateRunRecord | null>(null);

  const loadAll = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true);
    try {
      const [pipeResp, runsResp, metaResp] = await Promise.all([
        api.request<{ data?: CiPipelineRecord[] }>({
          url: `${CI_PIPELINES_COLLECTION}:list`,
          method: 'get',
          params: { sort: ['id'], pageSize: 100 },
        }),
        api.request<{ data?: CiGateRunPage | CiGateRunRecord[] }>({
          url: `${CI_MANAGER_RESOURCE}:listGateRuns`,
          method: 'get',
          params: { ...query },
        }),
        api
          .request<{ data?: CiMetaPayload }>({
            url: `${CI_MANAGER_RESOURCE}:listMeta`,
            method: 'get',
          })
          .catch(() => ({
            data: {
              data: {
                tenants: [],
                gitRepos: [],
                portainerInstances: [],
                portainerPipelines: [],
                agentLoopPatterns: [],
                users: [],
              },
            },
          })),
      ]);
      if (current !== requestId.current) return;
      const parsedPipes = unwrapBody<CiPipelineRecord[]>(pipeResp);
      const parsedRuns = unwrapBody<CiGateRunPage | CiGateRunRecord[]>(runsResp);
      setPipelines(Array.isArray(parsedPipes) ? parsedPipes : []);
      const page = Array.isArray(parsedRuns)
        ? { items: parsedRuns, total: parsedRuns.length, pendingCount: parsedRuns.filter((r) => r.canApprove).length }
        : parsedRuns;
      if (query.page > 1 && !page.items.length) {
        setQuery({ ...query, page: Math.max(1, Math.ceil(page.total / query.pageSize)) });
        return;
      }
      setRunPage(page);
      const parsedMeta = unwrapBody<Partial<CiMetaPayload>>(metaResp);
      if (parsedMeta && typeof parsedMeta === 'object') {
        setMeta({
          clusterRunnerAvailable: parsedMeta.clusterRunnerAvailable === true,
          tenants: Array.isArray(parsedMeta.tenants) ? parsedMeta.tenants : [],
          gitRepos: Array.isArray(parsedMeta.gitRepos) ? parsedMeta.gitRepos : [],
          portainerInstances: Array.isArray(parsedMeta.portainerInstances) ? parsedMeta.portainerInstances : [],
          portainerPipelines: Array.isArray(parsedMeta.portainerPipelines) ? parsedMeta.portainerPipelines : [],
          agentLoopPatterns: Array.isArray(parsedMeta.agentLoopPatterns) ? parsedMeta.agentLoopPatterns : [],
          users: Array.isArray(parsedMeta.users) ? parsedMeta.users : [],
        });
      }
      const link = initialLink.current;
      if (link && (link.has('gateRunId') || link.has('testRunId'))) {
        const params: Record<string, number> = {};
        for (const name of ['gateRunId', 'pipelineId', 'testRunId']) {
          const value = Number(link.get(name));
          if (link.has(name)) {
            if (!Number.isSafeInteger(value) || value <= 0) throw new Error(t('Gate run unavailable'));
            params[name] = value;
          }
        }
        const response = await api.request<{ data?: CiGateRunRecord[] }>({
          url: `${CI_MANAGER_RESOURCE}:listGateRuns`,
          method: 'get',
          params,
        });
        if (current !== requestId.current) return;
        initialLink.current = null;
        const linked = unwrapBody<CiGateRunRecord[]>(response).find(
          (r) =>
            (!params.gateRunId || Number(r.id) === params.gateRunId) &&
            (!params.pipelineId || Number(r.pipelineId) === params.pipelineId) &&
            (!params.testRunId || Number(r.testRunId) === params.testRunId),
        );
        if (linked) setSelectedRun(linked);
        else message.warning(t('Gate run unavailable'));
      }
    } catch (error) {
      if (current === requestId.current) message.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [api, query, t]);

  useEffect(() => {
    loadAll().catch(() => undefined);
    return () => {
      requestId.current += 1;
    };
  }, [loadAll]);

  const opsSummary = useMemo(() => {
    const haltedPipelines = pipelines.filter((p) => Boolean(p.promotionHalted));
    const retryingGit = gateRuns.filter((r) => r.gitFeedbackSyncState === 'retrying');
    const pendingCleanups = gateRuns.filter(
      (r) =>
        Boolean(r.ephemeralContainerId) &&
        (r.state === 'succeeded' || r.state === 'failed' || r.state === 'canceled' || r.state === 'waiting_approval'),
    );
    return {
      haltedPipelines,
      retryingGitCount: retryingGit.length,
      pendingCleanupsCount: pendingCleanups.length,
    };
  }, [gateRuns, pipelines]);

  const openCreateModal = () => {
    setEditingPipeline(null);
    pipelineForm.resetFields();
    pipelineForm.setFieldsValue({
      enabled: true,
      branchPattern: '*',
      protectedBranchesText: 'main, master, release/*',
      triggerOnPush: true,
      triggerOnMergeRequest: true,
      pollMergeRequests: false,
      runnerBackend: 'external_ci',
      runnerTimeoutMs: 300000,
      publishCommitStatus: true,
      statusContext: 'nocobase/ci-test-manager',
      publishPrComment: true,
      enrichGitReview: true,
      deployGateMode: 'none',
      dbBackwardCompatible: false,
      enableAiTriage: true,
      smokeOnClusterHotReload: false,
    });
    setModalOpen(true);
  };

  const openEditModal = (record: CiPipelineRecord) => {
    setEditingPipeline(record);
    pipelineForm.setFieldsValue({
      ...record,
      protectedBranchesText: Array.isArray(record.protectedBranches) ? record.protectedBranches.join(', ') : '',
      qaAppServicesText: Array.isArray(record.qaAppServices) ? record.qaAppServices.join(', ') : '',
      runnerEnvJson: record.runnerEnv ? JSON.stringify(record.runnerEnv, null, 2) : '',
    });
    setModalOpen(true);
  };

  const handleSavePipeline = async () => {
    try {
      const raw = (await pipelineForm.validateFields()) as Record<string, unknown>;
      if (
        raw.enabled !== false &&
        raw.runnerBackend === 'cluster_ephemeral' &&
        (!meta.clusterRunnerAvailable || raw.deployGateMode !== 'none')
      ) {
        pipelineForm.setFields([
          {
            name: 'runnerBackend',
            errors: [
              meta.clusterRunnerAvailable
                ? t('Cluster runners support test-only pipelines.')
                : t('Cluster runner unavailable. Choose another runner.'),
            ],
          },
        ]);
        return;
      }
      const envJson = String(raw.runnerEnvJson ?? '').trim();
      let runnerEnv: Record<string, string> | null = null;
      if (envJson) {
        runnerEnv = JSON.parse(envJson) as Record<string, string>;
      }
      const protectedBranchesText = String(raw.protectedBranchesText ?? '').trim();
      const protectedBranches = protectedBranchesText
        ? protectedBranchesText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : null;
      const qaAppServicesText = String(raw.qaAppServicesText ?? '').trim();
      const qaAppServices = qaAppServicesText
        ? qaAppServicesText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : null;

      const payload: Record<string, unknown> = {
        ...raw,
        runnerEnv,
        protectedBranches,
        qaAppServices,
      };
      delete payload.runnerEnvJson;
      delete payload.protectedBranchesText;
      delete payload.qaAppServicesText;

      if (editingPipeline) {
        await api.request({
          url: `${CI_PIPELINES_COLLECTION}:update`,
          method: 'post',
          params: { filterByTk: editingPipeline.id },
          data: payload,
        });
      } else {
        await api.request({
          url: `${CI_PIPELINES_COLLECTION}:create`,
          method: 'post',
          data: payload,
        });
      }
      message.success(t('CI Pipeline saved successfully'));
      setModalOpen(false);
      await loadAll();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleDeletePipeline = async (id: number) => {
    try {
      await api.request({
        url: `${CI_PIPELINES_COLLECTION}:destroy`,
        method: 'post',
        params: { filterByTk: id },
      });
      await loadAll();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    }
  };

  const handleClearPromotionHalt = async (pipelineId: number) => {
    setBusyKey(`halt-${pipelineId}`);
    try {
      await api.request({
        url: `${CI_MANAGER_RESOURCE}:clearPromotionHalt`,
        method: 'post',
        data: { pipelineId },
      });
      message.success(t('Cleared promotion halt on pipeline'));
      await loadAll();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTriggerManual = async (pipeline: CiPipelineRecord) => {
    setBusyKey(`run-${pipeline.id}`);
    try {
      await api.request({
        url: `${CI_MANAGER_RESOURCE}:triggerGate`,
        method: 'post',
        data: { pipelineId: pipeline.id },
      });
      message.success(t('CI Gate run queued via workflow'));
      await loadAll();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const rerunReleaseBuild = async (gateRunId: number) => {
    setBusyKey(`retest-${gateRunId}`);
    try {
      await api.request({ url: `${CI_MANAGER_RESOURCE}:rerunReleaseBuild`, method: 'post', data: { gateRunId } });
      message.success(t('CI Gate run queued via workflow'));
      await loadAll();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const handlePollMrsNow = async () => {
    setBusyKey('poll-mr');
    try {
      await api.request({
        url: `${CI_MANAGER_RESOURCE}:pollNow`,
        method: 'post',
      });
      message.success(t('Polled open Merge Requests for CI changes'));
      await loadAll();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveAndPromote = async ({ id: gateRunId, manualTaskId, eventType }: CiGateRunRecord) => {
    setBusyKey(`approve-${gateRunId}`);
    try {
      await api.request({
        url: manualTaskId ? 'workflowManualTasks:submit' : `${CI_MANAGER_RESOURCE}:approveDiffAndPromote`,
        method: 'post',
        ...(manualTaskId ? { params: { filterByTk: manualTaskId } } : {}),
        data: manualTaskId ? { result: { _: 'ci-approve' } } : { gateRunId },
      });
      message.success(
        eventType === 'pre_deploy_gate'
          ? t('Baseline approved. Check the deployment outcome.')
          : t('Baselines updated.'),
      );
      setSelectedRun(null);
      await loadAll();
      return true;
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const handleRefreshClick = () => {
    loadAll().catch(() => undefined);
  };

  const pipelineColumns: ColumnsType<CiPipelineRecord> = [
    {
      title: t('Pipeline'),
      key: 'name',
      render: (_, row) => (
        <Space direction="vertical" size={2}>
          <Space size={6} wrap>
            <Typography.Text strong>{row.name}</Typography.Text>
            <Tag color={row.enabled ? 'blue' : 'default'}>{row.key}</Tag>
            {row.promotionHalted ? (
              <Tag color="red" icon={<StopOutlined />}>
                {t('PROMOTION HALTED')}
              </Tag>
            ) : null}
          </Space>
          <Typography.Text
            type="secondary"
            copyable={{ text: `/api/${CI_MANAGER_RESOURCE}:webhook?pipelineKey=${row.key}` }}
          >
            {`/api/${CI_MANAGER_RESOURCE}:webhook?pipelineKey=${row.key}`}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Runner Backend'),
      dataIndex: 'runnerBackend',
      width: 190,
      render: (val: string, row) => (
        <Space direction="vertical" size={2}>
          <Tag color="geekblue">{val}</Tag>
          {row.qaStackId ? <Tag color="cyan">{`QA Stack #${row.qaStackId}`}</Tag> : null}
        </Space>
      ),
    },
    {
      title: t('Deploy Gate'),
      dataIndex: 'deployGateMode',
      width: 200,
      render: (mode: string, row) => (
        <Space direction="vertical" size={2}>
          <Tag color={mode === 'none' ? 'default' : 'purple'} icon={<SafetyCertificateOutlined />}>
            {mode}
          </Tag>
          {Array.isArray(row.gateApproverIds) && row.gateApproverIds.length > 0 ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {`${t('Approvers')}: ${row.gateApproverIds.length}`}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('AI & Git Features'),
      key: 'features',
      render: (_, row) => (
        <Space size={4} wrap>
          {row.publishCommitStatus ? <Tag color="cyan">Commit Status</Tag> : null}
          {row.publishPrComment ? <Tag color="cyan">Sticky PR Comment</Tag> : null}
          {row.enableAiTriage ? (
            <Tag color="gold" icon={<RobotOutlined />}>
              AI Triage
            </Tag>
          ) : null}
          {row.smokeOnClusterHotReload ? <Tag color="green">Hot-Reload Smoke</Tag> : null}
        </Space>
      ),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 280,
      render: (_, row) => (
        <Space size={6} wrap>
          {row.promotionHalted ? (
            <Button
              size="small"
              danger
              loading={busyKey === `halt-${row.id}`}
              onClick={() => {
                handleClearPromotionHalt(row.id).catch(() => undefined);
              }}
            >
              {t('Clear Halt')}
            </Button>
          ) : null}
          <Button
            size="small"
            type="primary"
            icon={<PlayCircleOutlined />}
            loading={busyKey === `run-${row.id}`}
            onClick={() => {
              handleTriggerManual(row).catch(() => undefined);
            }}
          >
            {t('Run CI')}
          </Button>
          <Button size="small" icon={<EditOutlined />} aria-label={t('Edit')} onClick={() => openEditModal(row)} />
          <Popconfirm
            title={t('Delete this CI pipeline?')}
            onConfirm={() => {
              handleDeletePipeline(row.id).catch(() => undefined);
            }}
          >
            <Button size="small" danger icon={<DeleteOutlined />} aria-label={t('Delete')} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const renderActions = (row: CiGateRunRecord) => (
    <Flex gap={6} wrap="wrap">
      {row.canRerun && (
        <Button size="small" loading={busyKey === `retest-${row.id}`} onClick={() => rerunReleaseBuild(row.id)}>
          {t('Rerun full suite on this build')}
        </Button>
      )}
      <Button
        size="small"
        type={row.canApprove ? 'primary' : 'default'}
        icon={<FileTextOutlined />}
        onClick={() => setSelectedRun(row)}
      >
        {row.canApprove ? t('Review') : t('Logs & Triage')}
      </Button>
    </Flex>
  );

  const renderAxes = (row: CiGateRunRecord) => (
    <Flex
      wrap="wrap"
      gap={8}
      style={{ background: token.colorFillQuaternary, padding: 12, borderRadius: token.borderRadiusLG }}
    >
      {[
        { label: t('Test Verdict'), value: renderVerdictAxisTag(t, row.testVerdict, row.verdictReasonCode) },
        { label: t('Approval Decision'), value: renderApprovalAxisTag(t, row.approvalState) },
        { label: t('Deploy Outcome'), value: renderDeployAxisTag(t, row.deployOutcome) },
      ].map(({ label, value }) => (
        <Flex
          key={label}
          vertical={!compact}
          justify={compact ? 'space-between' : 'flex-start'}
          gap={5}
          style={{ flex: compact ? '1 1 100%' : '1 1 100px', minWidth: 0 }}
        >
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {label}
          </Typography.Text>
          <div style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{value}</div>
        </Flex>
      ))}
    </Flex>
  );

  const runColumns: ColumnsType<CiGateRunRecord> = compact
    ? [
        {
          title: t('CI Gate Runs & Approvals'),
          key: 'details',
          render: (_, row) => (
            <Flex vertical gap={8}>
              <Flex wrap="wrap" gap={8}>
                <Typography.Text strong>
                  #{row.id} · {row.branch}
                </Typography.Text>
                <Typography.Text code>{row.commitSha.slice(0, 8)}</Typography.Text>
                {row.buildRunId ? <Tag color="blue">{t('Build #{{id}}', { id: row.buildRunId })}</Tag> : null}
              </Flex>
              {renderAxes(row)}
              {renderActions(row)}
            </Flex>
          ),
        },
      ]
    : [
        {
          title: '#',
          dataIndex: 'id',
          width: 65,
          render: (id: number) => `#${id}`,
        },
        {
          title: t('Event & Branch'),
          key: 'branch',
          render: (_, row) => (
            <Space size={4} wrap>
              <Typography.Text strong>
                {pipelines.find((p) => p.id === row.pipelineId)?.name || `${t('Pipeline')} #${row.pipelineId}`}
              </Typography.Text>
              <Tag>{eventLabels[row.eventType] || row.eventType}</Tag>
              <BranchesOutlined />
              <Typography.Text code>{row.branch}</Typography.Text>
              {row.mrIid ? <Tag color="purple">!{row.mrIid}</Tag> : null}
              <Typography.Text type="secondary">{row.commitSha.slice(0, 8)}</Typography.Text>
              {row.buildRunId ? <Tag color="blue">{t('Build #{{id}}', { id: row.buildRunId })}</Tag> : null}
            </Space>
          ),
        },
        {
          title: t('Test Verdict'),
          key: 'testVerdict',
          width: 190,
          render: (_, row) => (
            <Space size={4} wrap>
              {row.testRunId ? (
                <Typography.Link
                  href={resolveTestRunHref(row.testRunId, row.tenantId, app)}
                  aria-label={t('Open test run #{{id}}', { id: row.testRunId })}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  #{row.testRunId}
                </Typography.Link>
              ) : null}
              {renderVerdictAxisTag(t, row.testVerdict, row.verdictReasonCode)}
              {row.commitStatusState === 'error' && row.testVerdict === 'passed' && (
                <Tag color="warning">{t('Git check failed')}</Tag>
              )}
            </Space>
          ),
        },
        {
          title: t('Approval Decision'),
          dataIndex: 'approvalState',
          width: 145,
          render: (st: CiApprovalState | undefined) => renderApprovalAxisTag(t, st),
        },
        {
          title: t('Deploy Outcome'),
          dataIndex: 'deployOutcome',
          width: 165,
          render: (outcome: CiDeployOutcome | undefined) => renderDeployAxisTag(t, outcome),
        },
        {
          title: t('Gate State'),
          dataIndex: 'state',
          width: 210,
          render: (st: CiGateRunState, row) => (
            <Space size={4} wrap>
              {renderGateStateTag(t, st)}
              {row.executionId != null ? (
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: 'auto' }}
                  icon={<ExportOutlined aria-hidden="true" />}
                  href={resolveWorkflowExecutionHref(row.executionId, app)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {`${t('Execution')} #${row.executionId}`}
                </Button>
              ) : null}
            </Space>
          ),
        },
        {
          title: t('Actions'),
          key: 'actions',
          width: 240,
          render: (_, row) => renderActions(row),
        },
      ];

  const renderOperationalAlerts = () => (
    <Space direction="vertical" size={8} style={{ width: '100%', marginBottom: 12 }}>
      {opsSummary.haltedPipelines.map((hp) => (
        <Alert
          key={hp.id}
          type="error"
          showIcon
          icon={<ExclamationCircleOutlined />}
          message={`${t('Promotion Halted')}: ${hp.name} (${hp.key})`}
          description={hp.promotionHaltReason || t('Ops intervention required before resuming production deployments.')}
          action={
            <Button
              size="small"
              danger
              loading={busyKey === `halt-${hp.id}`}
              onClick={() => {
                handleClearPromotionHalt(hp.id).catch(() => undefined);
              }}
            >
              {t('Clear Halt')}
            </Button>
          }
        />
      ))}
      {opsSummary.retryingGitCount > 0 || opsSummary.pendingCleanupsCount > 0 ? (
        <Flex gap={8} wrap="wrap">
          <Typography.Text type="secondary">{t('On this page')}</Typography.Text>
          {opsSummary.retryingGitCount > 0 ? (
            <Tag color="processing">{`${t('Git Feedback Retrying')}: ${opsSummary.retryingGitCount}`}</Tag>
          ) : null}
          {opsSummary.pendingCleanupsCount > 0 ? (
            <Tag color="orange">{`${t('Pending Container Cleanups')}: ${opsSummary.pendingCleanupsCount}`}</Tag>
          ) : null}
        </Flex>
      ) : null}
    </Space>
  );

  const renderPipelinesTab = () => (
    <Card
      aria-label={t('CI Pipelines & Webhooks')}
      title={t('CI Pipelines & Webhooks')}
      extra={
        <Space>
          <Button
            icon={<SyncOutlined />}
            loading={busyKey === 'poll-mr'}
            onClick={() => {
              handlePollMrsNow().catch(() => undefined);
            }}
          >
            {t('Poll Open MRs')}
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
            {t('Create CI Pipeline')}
          </Button>
          <Button aria-label={t('Refresh')} icon={<ReloadOutlined spin={loading} />} onClick={handleRefreshClick} />
        </Space>
      }
    >
      {renderOperationalAlerts()}
      <Table<CiPipelineRecord>
        rowKey="id"
        size="middle"
        loading={loading}
        columns={pipelineColumns}
        dataSource={pipelines}
        locale={{ emptyText: <Empty description={t('No CI pipelines configured yet.')} /> }}
      />
    </Card>
  );

  const renderRunsTab = () => (
    <Card
      aria-label={t('CI Gate Runs & Approvals')}
      title={t('CI Gate Runs & Approvals')}
      extra={<Button aria-label={t('Refresh')} icon={<ReloadOutlined spin={loading} />} onClick={handleRefreshClick} />}
    >
      {renderOperationalAlerts()}
      <Flex gap={12} wrap="wrap" align="center" style={{ marginBottom: 16 }}>
        <Segmented
          value={query.mine ? 'mine' : 'all'}
          options={[
            { label: t('All runs'), value: 'all' },
            { label: t('Awaiting my approval ({{count}})', { count: pendingCount }), value: 'mine' },
          ]}
          onChange={(value) => setQuery({ ...query, mine: value === 'mine', page: 1 })}
        />
        <Select
          style={{ minWidth: 200 }}
          showSearch
          optionFilterProp="label"
          allowClear
          aria-label={t('Target Test Tenant')}
          placeholder={t('All tenants')}
          value={query.tenantId}
          options={meta.tenants.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(tenantId: number | undefined) => setQuery({ ...query, tenantId, page: 1 })}
        />
        <Typography.Text type="secondary" role="status">
          {t('{{count}} runs', { count: total })}
        </Typography.Text>
      </Flex>
      <Table<CiGateRunRecord>
        rowKey="id"
        scroll={compact ? undefined : { x: 1070 }}
        showHeader={!compact}
        pagination={{
          current: query.page,
          pageSize: query.pageSize,
          total,
          showSizeChanger: true,
          onChange: (page, pageSize) => setQuery({ ...query, page, pageSize }),
        }}
        size="small"
        loading={loading}
        columns={runColumns}
        dataSource={gateRuns}
        locale={{
          emptyText: (
            <Empty description={query.mine ? t('No approvals assigned to you.') : t('No CI Gate runs executed yet.')} />
          ),
        }}
      />
    </Card>
  );

  return (
    <section aria-label={t('CI Testing & Quality Gate Workflows')}>
      {section === 'pipelines' ? renderPipelinesTab() : null}
      {section === 'runs' ? renderRunsTab() : null}
      {section === 'all' ? (
        <Tabs
          items={[
            {
              key: 'pipelines',
              label: t('CI Pipelines & Webhooks'),
              children: renderPipelinesTab(),
            },
            {
              key: 'runs',
              label: t('CI Gate Runs & Approvals'),
              children: renderRunsTab(),
            },
          ]}
        />
      ) : null}

      <Drawer
        open={modalOpen}
        width="min(1080px, 92vw)"
        title={editingPipeline ? t('Edit CI Pipeline') : t('Create CI Pipeline')}
        onClose={() => setModalOpen(false)}
        extra={
          <Space>
            <Button onClick={() => setModalOpen(false)}>{t('Cancel')}</Button>
            <Button
              type="primary"
              onClick={() => {
                handleSavePipeline().catch(() => undefined);
              }}
            >
              {t('Save')}
            </Button>
          </Space>
        }
      >
        <Form form={pipelineForm} layout="vertical">
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="key" label={t('Pipeline Key')} rules={[{ required: true }]}>
              <Input placeholder="orders-pr-ci" disabled={Boolean(editingPipeline)} />
            </Form.Item>
            <Form.Item style={{ flex: 2 }} name="name" label={t('Pipeline Name')} rules={[{ required: true }]}>
              <Input placeholder="Orders Service PR & Pre-Deploy CI Gate" />
            </Form.Item>
            <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="tenantId" label={t('Target Test Tenant')} rules={[{ required: true }]}>
              <Select
                options={meta.tenants.map((item) => ({
                  label: `${item.name} (${item.key})`,
                  value: item.id,
                }))}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="gitRepositoryId" label={t('Git Repository')}>
              <Select
                allowClear
                options={meta.gitRepos.map((repo) => ({
                  label: repo.name,
                  value: repo.id,
                }))}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="branchPattern" label={t('Branch Pattern')}>
              <Input placeholder="main, develop, feature/*" />
            </Form.Item>
          </Flex>

          <Flex gap={12} wrap="wrap">
            <Form.Item name="triggerOnPush" label={t('Trigger on Push')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="triggerOnMergeRequest" label={t('Trigger on PR / MR')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="pollMergeRequests" label={t('Poll MRs (NAT Fallback)')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item
              style={{ flex: 1, minWidth: 220 }}
              name="webhookSecret"
              label={t('Git Webhook HMAC / Token Secret')}
            >
              <Input.Password placeholder="GitHub X-Hub-Signature-256 or GitLab Token secret" />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item
              style={{ flex: 1 }}
              name="runnerBackend"
              label={t('Runner Backend')}
              extra={
                !meta.clusterRunnerAvailable
                  ? t('Cluster runner unavailable. Choose another runner.')
                  : clusterSelected
                    ? t('Cluster runners support test-only pipelines.')
                    : undefined
              }
            >
              <Select
                options={[
                  { label: t('External CI (GitHub Actions / GitLab CI Ingest)'), value: 'external_ci' },
                  { label: t('Portainer One-shot Ephemeral Container'), value: 'portainer_ephemeral' },
                  {
                    label: t('Cluster Manager Ephemeral Container / K8s'),
                    value: 'cluster_ephemeral',
                    disabled: !meta.clusterRunnerAvailable,
                  },
                  { label: t('Test Manager Default Connectors'), value: 'test_manager_default' },
                ]}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="portainerInstanceId" label={t('Portainer Instance')}>
              <Select
                allowClear
                options={meta.portainerInstances.map((inst) => ({ label: inst.name, value: inst.id }))}
              />
            </Form.Item>
            <Form.Item style={{ width: 150 }} name="portainerEndpointId" label={t('Endpoint ID')}>
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ width: 150 }} name="qaEndpointId" label={t('QA Endpoint ID')}>
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
            <Form.Item style={{ width: 150 }} name="qaStackId" label={t('QA Stack ID (Lease)')}>
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="qaAppServicesText" label={t('QA App Services (comma-separated)')}>
              <Input placeholder="app, worker" />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="runnerImage" label={t('Ephemeral Runner Docker Image')}>
              <Input placeholder="mcr.microsoft.com/playwright:v1.50.0-noble" />
            </Form.Item>
            <Form.Item style={{ width: 180 }} name="runnerNetwork" label={t('Docker Network')}>
              <Input placeholder="nocobase-net" />
            </Form.Item>
            <Form.Item style={{ width: 160 }} name="runnerTimeoutMs" label={t('Timeout (ms)')}>
              <InputNumber style={{ width: '100%' }} min={10000} step={10000} />
            </Form.Item>
          </Flex>

          <Form.Item name="runnerCommand" label={t('Ephemeral Container Command (optional)')}>
            <Input.TextArea
              rows={2}
              placeholder='npx vitest run --reporter=junit --outputFile=/tmp/junit.xml && curl -X POST "$NOCOBASE_REPORT_URL" -H "x-test-callback-token: $NOCOBASE_REPORT_TOKEN" -F "runId=$TEST_RUN_ID"'
            />
          </Form.Item>

          <Form.Item name="runnerEnvJson" label={t('Extra Runner Env JSON')}>
            <Input.TextArea rows={2} placeholder='{"NODE_ENV":"test"}' />
          </Form.Item>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="deployGateMode" label={t('Pre-Deploy Quality Gate Mode')}>
              <Select
                options={[
                  { label: t('No Runtime Promotion (CI Feedback Only)'), value: 'none' },
                  {
                    label: t('Auto-Promote Runtime Stack when Passed'),
                    value: 'gate_deploy',
                    disabled: clusterSelected,
                  },
                  {
                    label: t('Require Baseline Approval on Diff Mismatch'),
                    value: 'manual_on_diff_mismatch',
                    disabled: clusterSelected,
                  },
                ]}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="portainerPipelineId" label={t('Linked Portainer Build Pipeline')}>
              <Select
                allowClear
                options={meta.portainerPipelines.map((p) => ({
                  label: p.deployEnabled ? `${p.name} (deployEnabled=true)` : `${p.name} (Build-Only)`,
                  value: p.id,
                }))}
              />
            </Form.Item>
            <Form.Item style={{ width: 150 }} name="deployEndpointId" label={t('Prod Endpoint ID')}>
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
            <Form.Item style={{ width: 150 }} name="deployStackId" label={t('Runtime Stack ID')}>
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="gateApproverIds" label={t('Authorized QA Gate Approvers')}>
              <Select
                mode="multiple"
                allowClear
                placeholder={t('Select dedicated QA approvers (no bypass)')}
                options={meta.users.map((u) => ({
                  label: `${u.nickname} (@${u.username || u.id})`,
                  value: u.id,
                }))}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="protectedBranchesText" label={t('Protected Release Branches')}>
              <Input placeholder="main, master, release/*" />
            </Form.Item>
            <Form.Item
              name="dbBackwardCompatible"
              label={t('Auto-Rollback Safe (DB Compat)')}
              valuePropName="checked"
              extra={t(
                'Rollback also requires CI_DB_BACKWARD_COMPATIBLE=true on the build and a verified previous image. The database is never rolled back.',
              )}
            >
              <Switch />
            </Form.Item>
          </Flex>

          <Flex gap={12} wrap="wrap">
            <Form.Item name="publishCommitStatus" label={t('Publish Commit Status')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="publishPrComment" label={t('Sticky PR Comment')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="enrichGitReview" label={t('Enrich AI Git Review')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="enableAiTriage" label={t('Enable AI Triage')} valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="smokeOnClusterHotReload" label={t('Cluster Hot-Reload Smoke')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="statusContext" label={t('Commit Status Context')}>
              <Input placeholder="nocobase/ci-test-manager" />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="agentLoopPatternKey" label={t('Agent Orchestrator Loop Pattern')}>
              <Select
                allowClear
                options={meta.agentLoopPatterns.map((pat) => ({
                  label: `${pat.name} (${pat.key})`,
                  value: pat.key,
                }))}
              />
            </Form.Item>
          </Flex>
        </Form>
      </Drawer>

      <Drawer
        destroyOnClose
        open={Boolean(selectedRun)}
        width={compact ? '100vw' : 'min(1080px, 92vw)'}
        styles={{ body: { padding: compact ? 14 : 24 } }}
        title={selectedRun ? `${t('CI Gate Run')} #${selectedRun.id} (${selectedRun.commitSha.slice(0, 8)})` : ''}
        onClose={() => setSelectedRun(null)}
      >
        {selectedRun ? (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Flex vertical gap={6}>
              <Flex wrap="wrap" align="center" gap={8}>
                <Typography.Text strong>
                  {meta.tenants.find((tenant) => tenant.id === selectedRun.tenantId)?.name ||
                    `#${selectedRun.tenantId}`}
                  {' · '}
                  {pipelines.find((p) => p.id === selectedRun.pipelineId)?.name ||
                    `${t('Pipeline')} #${selectedRun.pipelineId}`}
                </Typography.Text>
                {selectedRun.buildRunId ? (
                  <Tag color="blue">{t('Build #{{id}}', { id: selectedRun.buildRunId })}</Tag>
                ) : null}
              </Flex>
              <Flex wrap="wrap" align="center" gap={6}>
                <Typography.Text type="secondary">
                  {eventLabels[selectedRun.eventType]} · {selectedRun.branch}
                </Typography.Text>
                <Typography.Text code copyable style={{ overflowWrap: 'anywhere' }}>
                  {selectedRun.commitSha}
                </Typography.Text>
              </Flex>
            </Flex>
            {renderAxes(selectedRun)}
            {selectedRun.commitStatusState === 'error' && selectedRun.logs?.includes('[QA_IMAGE_UNVERIFIED]') && (
              <Alert
                showIcon
                type="warning"
                message={t('The tested QA image could not be verified against this commit.')}
              />
            )}
            <GateReviewPanel
              key={selectedRun.id}
              gate={selectedRun}
              busy={busyKey === `approve-${selectedRun.id}`}
              onApprove={handleApproveAndPromote}
              onReload={() => {
                initialLink.current = new URLSearchParams({
                  gateRunId: String(selectedRun.id),
                  pipelineId: String(selectedRun.pipelineId),
                });
                setSelectedRun(null);
                handleRefreshClick();
              }}
            />
            {selectedRun.approvalRecord?.approvedBy ? (
              <Alert
                type="success"
                showIcon
                message={`${t('Approved by')} ${selectedRun.approvalRecord.approvedBy} (${
                  selectedRun.approvalRecord.approvedAt || ''
                })`}
              />
            ) : null}

            {selectedRun.rollbackRecord ? (
              <Alert
                type={selectedRun.rollbackRecord.rollbackSucceeded ? 'warning' : 'error'}
                showIcon
                message={
                  selectedRun.rollbackRecord.rollbackSucceeded
                    ? t('Automatic Production Rollback Verified')
                    : t('Production Rollback Skipped / Failed — Ops Intervention Required')
                }
                description={selectedRun.rollbackRecord.detail}
              />
            ) : null}

            {selectedRun.errorMessage ? <Alert type="error" showIcon message={selectedRun.errorMessage} /> : null}
            {selectedRun.triageResult ? (
              <Alert
                type={selectedRun.triageResult.classification === 'baseline_change' ? 'warning' : 'info'}
                showIcon
                message={`${t('AI Failure Triage')}: ${selectedRun.triageResult.classification} (${Math.round(
                  selectedRun.triageResult.confidence * 100,
                )}%)`}
                description={
                  <Space direction="vertical" size={4}>
                    <Typography.Text>{selectedRun.triageResult.rootCause}</Typography.Text>
                    <Typography.Text type="secondary">{selectedRun.triageResult.suggestedAction}</Typography.Text>
                    {selectedRun.triageResult.triageError ? (
                      <Typography.Text type="warning">{selectedRun.triageResult.triageError}</Typography.Text>
                    ) : null}
                  </Space>
                }
              />
            ) : null}
            <Flex wrap="wrap" align="center" gap={6}>
              {renderGateStateTag(t, selectedRun.state)}
              {selectedRun.gitFeedbackSyncState && selectedRun.gitFeedbackSyncState !== 'not_applicable' && (
                <Typography.Text type="secondary">
                  {t('Git Feedback Sync')} · {selectedRun.gitFeedbackSyncState}
                </Typography.Text>
              )}
              {selectedRun.commitStatusState && (
                <Tag color={selectedRun.commitStatusState === 'error' ? 'warning' : undefined}>
                  {selectedRun.commitStatusState}
                </Tag>
              )}
              {selectedRun.executionId && (
                <Typography.Link
                  href={resolveWorkflowExecutionHref(selectedRun.executionId, app)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExportOutlined aria-hidden="true" /> {t('Workflow Execution')} #{selectedRun.executionId}
                </Typography.Link>
              )}
            </Flex>
            <Card size="small" title={t('Execution Logs')}>
              <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12 }}>
                {selectedRun.logs || t('No logs recorded.')}
              </pre>
            </Card>
          </Space>
        ) : null}
      </Drawer>
    </section>
  );
};

export default CiPipelinesSettingsView;
