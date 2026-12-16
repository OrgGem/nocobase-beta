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
  CloudServerOutlined,
  DatabaseOutlined,
  DownOutlined,
  ExportOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RetweetOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Space,
  Steps,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { TEST_MANAGER_RESOURCE, TEST_RUNS_COLLECTION, TEST_SUITES_COLLECTION } from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type {
  PipelineMonitorPayload,
  TestBlockCommonProps,
  TestRunRecord,
  TestRunVerdict,
  TestSuiteRecord,
  TestTenantRecord,
} from '../types';
import { RunHistory } from './RunHistory';
import { RunPreviewModal, type RunScope } from './RunPreviewModal';
import { RunDetailDrawer } from './RunDetailDrawer';
import {
  errorText,
  formatDateTime,
  formatDuration,
  resolveWorkflowExecutionHref,
  testSettingsHref,
  unwrapBody,
} from './utils';
import { canRerunFailedRun, isRunActive, renderVerdictTag } from './verdict';

export { renderVerdictTag } from './verdict';

interface CustomRunValues {
  suiteId?: number;
  gitBranch?: string;
  gitCommitSha?: string;
  gitCommitMessage?: string;
  mrIid?: number;
}

interface MonitorProps extends TestBlockCommonProps {
  workbench?: boolean;
  initialRunId?: number;
}

export const TestPipelineMonitorView: React.FC<MonitorProps> = ({
  workbench,
  initialRunId,
  tenantKey: lockedTenantKey,
  branchFilter,
  autoRefreshSec = 15,
}) => {
  const { api, t, app } = useTestManagerRuntime();
  const [tenants, setTenants] = useState<TestTenantRecord[]>([]);
  const [selectedTenantKey, setSelectedTenantKey] = useState<string>(lockedTenantKey || '');
  const [monitor, setMonitor] = useState<PipelineMonitorPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [entry] = useState(() => {
    const params = new URLSearchParams(
      workbench && !lockedTenantKey && typeof window !== 'undefined' ? window.location.search : '',
    );
    return { tenantId: Number(params.get('tenantId')), runId: initialRunId || Number(params.get('testRunId')) || null };
  });
  const [detailRunId, setDetailRunId] = useState<number | null>(entry.runId);
  const [scope, setScope] = useState<RunScope | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [tenantError, setTenantError] = useState('');
  const latestRequest = useRef(0);
  const [customOpen, setCustomOpen] = useState(false);
  const [suites, setSuites] = useState<TestSuiteRecord[]>([]);
  const [customForm] = Form.useForm<CustomRunValues>();

  const effectiveTenantKey = lockedTenantKey || selectedTenantKey;

  const loadTenants = useCallback(async () => {
    try {
      const resp = await api.request<{ data?: TestTenantRecord[] }>({
        url: `${TEST_MANAGER_RESOURCE}:listAccessibleTenants`,
        method: 'get',
      });
      const list = unwrapBody<TestTenantRecord[]>(resp) || [];
      setTenants(list);
      if (!lockedTenantKey && list.length > 0) {
        let tenantId = entry.tenantId;
        if (entry.runId && !tenantId) {
          const linked = await api.request<{ data?: TestRunRecord }>({
            url: `${TEST_RUNS_COLLECTION}:get`,
            method: 'get',
            params: { filterByTk: entry.runId },
          });
          tenantId = unwrapBody<TestRunRecord>(linked)?.tenantId;
          if (!tenantId) throw new Error(t('Run unavailable for this tenant.'));
        }
        const initial = tenantId ? list.find((item) => item.id === tenantId) : list[0];
        if (!initial) throw new Error(t('Run unavailable for this tenant.'));
        setSelectedTenantKey(initial.key);
      }
    } catch (reason) {
      setTenantError(errorText(reason));
    }
  }, [api, entry, lockedTenantKey, t]);

  const loadMonitor = useCallback(async () => {
    if (!effectiveTenantKey) return;
    const requestId = ++latestRequest.current;
    setLoading(true);
    try {
      const resp = await api.request<{ data?: PipelineMonitorPayload }>({
        url: `${TEST_MANAGER_RESOURCE}:getPipelineMonitor`,
        method: 'get',
        params: {
          ...(effectiveTenantKey ? { tenantKey: effectiveTenantKey } : {}),
          ...(branchFilter ? { branchFilter } : {}),
        },
      });
      if (requestId === latestRequest.current) setMonitor(unwrapBody<PipelineMonitorPayload>(resp));
    } catch (error) {
      if (requestId === latestRequest.current) message.error(errorText(error));
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, [api, branchFilter, effectiveTenantKey]);

  useEffect(() => {
    loadTenants().catch(() => undefined);
  }, [loadTenants]);

  useEffect(() => {
    loadMonitor().catch(() => undefined);
  }, [loadMonitor]);

  useEffect(() => {
    if (!autoRefreshSec || autoRefreshSec < 5) return undefined;
    const interval = setInterval(() => {
      loadMonitor().catch(() => undefined);
    }, autoRefreshSec * 1_000);
    return () => clearInterval(interval);
  }, [autoRefreshSec, loadMonitor]);

  const tenant = monitor?.tenant?.key === effectiveTenantKey ? monitor.tenant : null;
  const selectRun = (id: number | null, tenantId = tenant?.id) => {
    setDetailRunId(id);
    if (workbench && !lockedTenantKey && /\/test-manager\/workbench\/?$/.test(window.location.pathname)) {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set('testRunId', String(id));
      else url.searchParams.delete('testRunId');
      if (tenantId) url.searchParams.set('tenantId', String(tenantId));
      window.history.replaceState(window.history.state, '', url);
    }
  };
  const pRun = monitor?.latestPortainerRun;
  const tRun = monitor?.latestTestRun;

  const runAction = async (busyKey: string, action: string, data: Record<string, unknown>, successText: string) => {
    setActionBusy(busyKey);
    try {
      const response = await api.request<{ data?: { id: number } }>({
        url: `${TEST_MANAGER_RESOURCE}:${action}`,
        method: 'post',
        data,
      });
      if (action === 'rerunFailed') {
        const id = unwrapBody<{ id: number }>(response)?.id;
        if (id) {
          selectRun(id);
          setHistoryKey(id);
        }
      }
      message.success(successText);
      await loadMonitor();
      return true;
    } catch (error) {
      message.error(errorText(error));
      return false;
    } finally {
      setActionBusy(null);
    }
  };

  const defaultBranch = () => branchFilter || pRun?.branch || tenant?.gitBranch || undefined;

  const handleTriggerRun = (smokeOnly: boolean) => {
    if (!tenant) return;
    setScope({ smokeOnly, gitBranch: defaultBranch(), gitCommitSha: pRun?.commitSha || undefined });
  };

  const openCustomRun = async () => {
    if (!tenant) return;
    customForm.resetFields();
    customForm.setFieldsValue({ gitBranch: defaultBranch(), gitCommitSha: pRun?.commitSha || undefined });
    setCustomOpen(true);
    try {
      const resp = await api.request<{ data?: TestSuiteRecord[] }>({
        url: `${TEST_SUITES_COLLECTION}:list`,
        method: 'get',
        params: { filter: { tenantId: tenant.id, enabled: true }, pageSize: 200 },
      });
      setSuites(unwrapBody<TestSuiteRecord[]>(resp) || []);
    } catch {
      setSuites([]);
    }
  };

  const submitCustomRun = async () => {
    if (!tenant) return;
    const values = await customForm.validateFields();
    setScope({ ...values, smokeOnly: false });
    setCustomOpen(false);
  };

  const cancelRun = (run: TestRunRecord) =>
    runAction(`cancel-${run.id}`, 'cancelRun', { runId: run.id }, t('Run canceled'));
  const rerunFailed = (run: TestRunRecord) =>
    runAction(`rerun-${run.id}`, 'rerunFailed', { runId: run.id }, t('Test run queued via workflow'));

  const activeStepIndex = useMemo(() => {
    if (!tRun) return pRun?.state === 'succeeded' ? 2 : 0;
    switch (tRun.stage) {
      case 'preparing_schema':
        return 2;
      case 'running_e2e':
      case 'waiting_callback':
      case 'evaluating_diff':
        return 3;
      case 'completed':
        return 4;
      default:
        return 1;
    }
  }, [pRun?.state, tRun]);

  const recentRuns = useMemo(() => monitor?.recentRuns || [], [monitor?.recentRuns]);
  const detailRun = useMemo(() => {
    if (!detailRunId) return null;
    return recentRuns.find((r) => r.id === detailRunId) ?? (tRun?.id === detailRunId ? tRun : null);
  }, [detailRunId, recentRuns, tRun]);

  const columns: ColumnsType<TestRunRecord> = [
    {
      title: '#',
      dataIndex: 'id',
      width: 70,
      render: (id: number) => <Typography.Link onClick={() => setDetailRunId(id)}>#{id}</Typography.Link>,
    },
    {
      title: t('Git Commit'),
      key: 'commit',
      render: (_, row) => (
        <Space size={4} wrap>
          <BranchesOutlined />
          <Typography.Text code>{row.gitBranch || 'default'}</Typography.Text>
          {row.mrIid ? <Tag color="purple">!{row.mrIid}</Tag> : null}
          {row.gitCommitSha ? <Typography.Text type="secondary">{row.gitCommitSha.slice(0, 7)}</Typography.Text> : null}
          {row.reportFormat && row.reportFormat !== 'native' ? <Tag>{row.reportFormat}</Tag> : null}
        </Space>
      ),
    },
    {
      title: t('Trigger'),
      key: 'trigger',
      width: 190,
      render: (_, row) => (
        <Space direction="vertical" size={0}>
          <Space size={4}>
            <Tag color="blue">{row.triggerSource}</Tag>
            {row.triggeredByUser ? <Typography.Text type="secondary">{row.triggeredByUser}</Typography.Text> : null}
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {formatDateTime(row.createdAt)} · {formatDuration(row.durationMs ?? row.summaryMetrics?.durationMs)}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('E2E & Unit Gate'),
      key: 'metrics',
      render: (_, row) => {
        const m = row.summaryMetrics;
        const snap = row.environmentSnapshot as { baselineApproval?: { state?: string } } | null | undefined;
        if (!m) return <Typography.Text type="secondary">{row.stage}</Typography.Text>;
        return (
          <Space size={6} wrap>
            <Tag color="green">
              {m.passed} {t('pass')}
            </Tag>
            {m.flaky > 0 ? (
              <Tag color="purple">
                {m.flaky} {t('flaky')}
              </Tag>
            ) : null}
            {m.diffMismatch > 0 ? (
              <Tag color="gold">
                {m.diffMismatch} {t('diff')}
              </Tag>
            ) : null}
            {m.failed > 0 ? (
              <Tag color="red">
                {m.failed} {t('fail')}
              </Tag>
            ) : null}
            <Typography.Text type="secondary">{m.passRate != null ? `${m.passRate}%` : '—'}</Typography.Text>
            {snap?.baselineApproval?.state === 'approved' ? <Tag color="cyan">{t('QA Approved')}</Tag> : null}
          </Space>
        );
      },
    },
    {
      title: t('Verdict'),
      dataIndex: 'verdict',
      width: 190,
      render: (verdict: TestRunVerdict, row) => (
        <Space size={4} wrap>
          {renderVerdictTag(verdict)}
          {row.verdictReasonCode && row.verdictReasonCode !== 'ALL_REQUIRED_PASSED' ? (
            <Tag>{row.verdictReasonCode}</Tag>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 110,
      render: (_, row) => (
        <Space size={2}>
          <Tooltip title={t('Details')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Details')}
              icon={<EyeOutlined />}
              onClick={() => setDetailRunId(row.id)}
            />
          </Tooltip>
          {row.executionId != null ? (
            <Tooltip title={`${t('Workflow Execution')} #${row.executionId}`}>
              <Button
                size="small"
                type="text"
                aria-label={`${t('Workflow Execution')} #${row.executionId}`}
                icon={<ExportOutlined />}
                href={resolveWorkflowExecutionHref(row.executionId, app)}
                target="_blank"
                rel="noopener noreferrer"
              />
            </Tooltip>
          ) : null}
          {isRunActive(row.verdict) ? (
            <Popconfirm title={t('Cancel this run?')} onConfirm={() => cancelRun(row)}>
              <Tooltip title={t('Cancel run')}>
                <Button
                  size="small"
                  type="text"
                  danger
                  aria-label={t('Cancel run')}
                  icon={<StopOutlined />}
                  loading={actionBusy === `cancel-${row.id}`}
                />
              </Tooltip>
            </Popconfirm>
          ) : null}
          {canRerunFailedRun(row.verdict) ? (
            <Tooltip title={t('Re-run Failed Cases')}>
              <Button
                size="small"
                type="text"
                aria-label={t('Re-run Failed Cases')}
                icon={<RetweetOutlined />}
                loading={actionBusy === `rerun-${row.id}`}
                onClick={() => rerunFailed(row)}
              />
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
  ];

  return (
    <Card
      size={workbench ? 'small' : 'default'}
      aria-label={workbench ? t('Runs & Diff Workbench') : t('Test Pipeline Monitor')}
      title={
        <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
          <Space>
            <CloudServerOutlined />
            <span>{workbench ? t('Testing and releases') : t('Latest Commit & Deploy Gate')}</span>
            {tenant && (!workbench || lockedTenantKey) ? <Tag color="blue">{tenant.name}</Tag> : null}
          </Space>
          <Space wrap>
            {!lockedTenantKey && tenants.length > 0 ? (
              <Select
                aria-label={t('Select Tenant')}
                style={{ minWidth: 180 }}
                value={effectiveTenantKey || undefined}
                placeholder={t('Select Tenant')}
                options={tenants.map((item) => ({
                  label: `${item.name} (${item.postgresSchema})`,
                  value: item.key,
                }))}
                onChange={(val) => {
                  setTenantError('');
                  setSelectedTenantKey(val);
                  selectRun(null, tenants.find((item) => item.key === val)?.id);
                  setMonitor(null);
                  setScope(null);
                }}
              />
            ) : null}
            <Dropdown.Button
              type="primary"
              disabled={!tenant?.enabled || Boolean(actionBusy)}
              icon={<DownOutlined />}
              onClick={() => handleTriggerRun(true)}
              menu={{
                items: [
                  { key: 'all', icon: <PlayCircleOutlined />, label: t('Dispatch All Suites') },
                  { key: 'custom', icon: <BranchesOutlined />, label: t('Custom run…') },
                ],
                onClick: ({ key }) => {
                  if (key === 'all') handleTriggerRun(false);
                  if (key === 'custom') {
                    openCustomRun().catch(() => undefined);
                  }
                },
              }}
            >
              <PlayCircleOutlined /> {t('New test run')}
            </Dropdown.Button>
            {!workbench && tRun && canRerunFailedRun(tRun.verdict) ? (
              <Button
                danger
                icon={<RetweetOutlined />}
                loading={actionBusy === `rerun-${tRun.id}`}
                onClick={() => rerunFailed(tRun)}
              >
                {t('Re-run Failed Cases')}
              </Button>
            ) : null}
            {workbench && tenant && !lockedTenantKey && (
              <Button href={testSettingsHref('suites', { tenantId: tenant.id }, app)}>
                {t('Suites, Cases & Datasets')}
              </Button>
            )}
            <Popconfirm
              title={t('Reset & Seed Tenant DB')}
              description={t('All data in the tenant test schema is replaced with the dataset seeds.')}
              disabled={!tenant || !tenant.schemaInitialized}
              onConfirm={() => {
                if (tenant) {
                  runAction(
                    'seed',
                    'resetAndSeedTenant',
                    { tenantId: tenant.id },
                    t('Tenant test database reset and seeded'),
                  );
                }
              }}
            >
              <Button
                icon={<DatabaseOutlined />}
                loading={actionBusy === 'seed'}
                disabled={!tenant || !tenant.schemaInitialized}
              >
                {t('Reset & Seed Tenant DB')}
              </Button>
            </Popconfirm>
            <Button
              aria-label={t('Refresh')}
              icon={<ReloadOutlined spin={loading} />}
              onClick={() => {
                loadMonitor().catch(() => undefined);
              }}
            />
          </Space>
        </Flex>
      }
    >
      {scope && tenant && (
        <RunPreviewModal
          tenant={tenant}
          scope={scope}
          onClose={() => setScope(null)}
          onQueued={(id) => {
            setScope(null);
            selectRun(id);
            setHistoryKey(id);
            message.success(t('Run #{{id}} queued', { id }));
            loadMonitor().catch(() => undefined);
          }}
        />
      )}
      {tenantError ? (
        <Alert type="error" showIcon message={tenantError} />
      ) : !tenant ? (
        <Empty description={t('Select or configure a Test Tenant to display live pipeline telemetry.')} />
      ) : workbench && monitor ? (
        <RunHistory
          key={`${tenant.id}-${historyKey}`}
          tenant={tenant}
          monitor={monitor}
          selectedId={detailRunId}
          onSelect={selectRun}
          busy={actionBusy}
          onCancelRun={cancelRun}
          onRerunFailed={rerunFailed}
        />
      ) : (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          {!tenant.schemaInitialized ? (
            <Alert
              type="warning"
              showIcon
              message={t('The tenant schema is not initialized yet. Initialize it before running tests.')}
            />
          ) : null}
          <Steps
            size="small"
            current={activeStepIndex}
            status={
              tRun?.verdict === 'failed' || tRun?.verdict === 'error'
                ? 'error'
                : tRun?.verdict === 'running'
                  ? 'process'
                  : 'finish'
            }
            items={[
              {
                title: t('Git Commit'),
                description: (
                  <div>
                    <Typography.Text code>
                      {(tRun?.gitCommitSha || pRun?.commitSha || 'HEAD').slice(0, 7)}
                    </Typography.Text>{' '}
                    <Typography.Text type="secondary">
                      ({tRun?.gitBranch || pRun?.branch || tenant.gitBranch || 'main'})
                    </Typography.Text>
                  </div>
                ),
              },
              {
                title: t('Portainer Build & Deploy'),
                description: pRun ? (
                  <Space size={4}>
                    <Tag color={pRun.state === 'succeeded' ? 'success' : 'processing'}>{pRun.state}</Tag>
                    {pRun.healthy ? <Tag color="cyan">healthy</Tag> : null}
                  </Space>
                ) : (
                  <Typography.Text type="secondary">{t('Standby')}</Typography.Text>
                ),
              },
              {
                title: t('Schema & Seed'),
                description: (
                  <Space size={4}>
                    <Tag color={tenant.schemaInitialized ? 'geekblue' : 'default'}>{tenant.postgresSchema}</Tag>
                  </Space>
                ),
              },
              {
                title: t('E2E & Unit Gate'),
                description: tRun ? (
                  <Typography.Text type="secondary">
                    {tRun.summaryMetrics
                      ? `${tRun.summaryMetrics.passed}/${tRun.summaryMetrics.total} (${
                          tRun.summaryMetrics.passRate != null ? `${tRun.summaryMetrics.passRate}%` : '—'
                        })`
                      : tRun.stage}
                  </Typography.Text>
                ) : (
                  <Typography.Text type="secondary">-</Typography.Text>
                ),
              },
              {
                title: t('Verdict'),
                description: tRun ? (
                  <Typography.Link onClick={() => setDetailRunId(tRun.id)}>
                    {renderVerdictTag(tRun.verdict)}
                  </Typography.Link>
                ) : (
                  renderVerdictTag(undefined)
                ),
              },
            ]}
          />

          {tRun?.errorMessage ? <Alert type="error" showIcon message={tRun.errorMessage} /> : null}

          {tRun?.aiTriageSummary ? (
            <Alert
              type={tRun.aiTriageSummary.classification === 'baseline_change' ? 'warning' : 'info'}
              showIcon
              message={`${t('AI Failure Triage')}: ${tRun.aiTriageSummary.classification} (${Math.round(
                tRun.aiTriageSummary.confidence * 100,
              )}%)`}
              description={
                <Space direction="vertical" size={2}>
                  <Typography.Text>{tRun.aiTriageSummary.rootCause}</Typography.Text>
                  <Typography.Text type="secondary">{tRun.aiTriageSummary.suggestedAction}</Typography.Text>
                </Space>
              }
            />
          ) : null}

          <Table<TestRunRecord>
            rowKey="id"
            size="small"
            pagination={false}
            loading={loading}
            columns={columns}
            dataSource={recentRuns}
            locale={{ emptyText: t('No test runs recorded for this tenant yet.') }}
          />
        </Space>
      )}

      <Drawer
        open={customOpen}
        width="min(840px, 92vw)"
        title={t('Custom run')}
        onClose={() => setCustomOpen(false)}
        extra={
          <Space>
            <Button onClick={() => setCustomOpen(false)}>{t('Cancel')}</Button>
            <Button
              type="primary"
              loading={actionBusy === 'custom'}
              onClick={() => {
                submitCustomRun().catch(() => undefined);
              }}
            >
              {t('Review scope')}
            </Button>
          </Space>
        }
      >
        <Form form={customForm} layout="vertical">
          <Form.Item name="suiteId" label={t('Suite')} tooltip={t('Leave empty to run every enabled suite.')}>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t('All suites')}
              options={suites.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id }))}
            />
          </Form.Item>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="gitBranch" label={t('Git Branch')}>
              <Input placeholder="staging" />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="gitCommitSha" label={t('Commit SHA')}>
              <Input placeholder="9f8e7d6c" />
            </Form.Item>
          </Flex>
          <Flex gap={12}>
            <Form.Item style={{ flex: 2 }} name="gitCommitMessage" label={t('Commit Message')}>
              <Input />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="mrIid" label={t('Merge Request')}>
              <InputNumber style={{ width: '100%' }} min={1} prefix="!" />
            </Form.Item>
          </Flex>
        </Form>
      </Drawer>

      {!workbench && (
        <RunDetailDrawer
          run={detailRun}
          tenantKey={tenant?.key}
          busy={actionBusy}
          onClose={() => setDetailRunId(null)}
          onCancelRun={(run) => {
            cancelRun(run).catch(() => undefined);
          }}
          onRerunFailed={(run) => {
            rerunFailed(run).catch(() => undefined);
          }}
        />
      )}
    </Card>
  );
};
