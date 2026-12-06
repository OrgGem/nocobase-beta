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
  CloudServerOutlined,
  DatabaseOutlined,
  ExclamationCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RetweetOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Alert, Button, Card, Empty, Flex, Select, Space, Steps, Table, Tag, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TEST_MANAGER_RESOURCE } from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type {
  PipelineMonitorPayload,
  TestBlockCommonProps,
  TestRunRecord,
  TestRunVerdict,
  TestTenantRecord,
} from '../types';

function unwrapBody<T>(resp: { data: { data?: T } | T }): T {
  const outer = resp.data;
  if (outer && typeof outer === 'object' && 'data' in outer && outer.data !== undefined) {
    return outer.data as T;
  }
  return outer as T;
}

export function renderVerdictTag(verdict?: TestRunVerdict | string | null): React.ReactNode {
  switch (verdict) {
    case 'passed':
      return (
        <Tag color="success" icon={<CheckCircleOutlined />}>
          PASSED
        </Tag>
      );
    case 'diff_mismatch':
      return (
        <Tag color="warning" icon={<ExclamationCircleOutlined />}>
          DIFF MISMATCH
        </Tag>
      );
    case 'failed':
    case 'error':
      return (
        <Tag color="error" icon={<CloseCircleOutlined />}>
          {String(verdict).toUpperCase()}
        </Tag>
      );
    case 'running':
      return (
        <Tag color="processing" icon={<SyncOutlined spin />}>
          RUNNING
        </Tag>
      );
    case 'canceled':
      return <Tag color="default">CANCELED</Tag>;
    case 'queued':
      return <Tag color="default">QUEUED</Tag>;
    default:
      return <Tag>IDLE</Tag>;
  }
}

export const TestPipelineMonitorView: React.FC<TestBlockCommonProps> = ({
  tenantKey: lockedTenantKey,
  branchFilter,
  autoRefreshSec = 15,
}) => {
  const { api, t } = useTestManagerRuntime();
  const [tenants, setTenants] = useState<TestTenantRecord[]>([]);
  const [selectedTenantKey, setSelectedTenantKey] = useState<string>(lockedTenantKey || '');
  const [monitor, setMonitor] = useState<PipelineMonitorPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const effectiveTenantKey = lockedTenantKey || selectedTenantKey;

  const loadTenants = useCallback(async () => {
    try {
      const resp = await api.request<{ data?: TestTenantRecord[] }>({
        url: `${TEST_MANAGER_RESOURCE}:listAccessibleTenants`,
        method: 'get',
      });
      const list = unwrapBody<TestTenantRecord[]>(resp) || [];
      setTenants(list);
      if (!lockedTenantKey && !selectedTenantKey && list.length > 0) {
        setSelectedTenantKey(list[0].key);
      }
    } catch {
      // Non-blocking on initial mount
    }
  }, [api, lockedTenantKey, selectedTenantKey]);

  const loadMonitor = useCallback(async () => {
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
      setMonitor(unwrapBody<PipelineMonitorPayload>(resp));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      message.error(msg);
    } finally {
      setLoading(false);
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

  const handleTriggerRun = async (smokeOnly: boolean) => {
    if (!monitor?.tenant) return;
    setActionBusy(smokeOnly ? 'smoke' : 'all');
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:triggerRun`,
        method: 'post',
        data: {
          tenantId: monitor.tenant.id,
          smokeOnly,
          gitBranch: branchFilter || monitor.latestPortainerRun?.branch || monitor.tenant.gitBranch,
          gitCommitSha: monitor.latestPortainerRun?.commitSha || undefined,
        },
      });
      message.success(t('Test run queued via workflow'));
      await loadMonitor();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setActionBusy(null);
    }
  };

  const handleRerunFailed = async () => {
    if (!monitor?.latestTestRun) return;
    setActionBusy('rerun');
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:rerunFailed`,
        method: 'post',
        data: { runId: monitor.latestTestRun.id },
      });
      message.success(t('Test run queued via workflow'));
      await loadMonitor();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setActionBusy(null);
    }
  };

  const handleResetAndSeed = async () => {
    if (!monitor?.tenant) return;
    setActionBusy('seed');
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:resetAndSeedTenant`,
        method: 'post',
        data: { tenantId: monitor.tenant.id },
      });
      message.success(t('Tenant test database reset and seeded'));
      await loadMonitor();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setActionBusy(null);
    }
  };

  const activeStepIndex = useMemo(() => {
    const latest = monitor?.latestTestRun;
    if (!latest) return monitor?.latestPortainerRun?.state === 'succeeded' ? 2 : 0;
    switch (latest.stage) {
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
  }, [monitor]);

  const tenant = monitor?.tenant;
  const pRun = monitor?.latestPortainerRun;
  const tRun = monitor?.latestTestRun;
  const canRerunFailed = Boolean(tRun && (tRun.verdict === 'failed' || tRun.verdict === 'diff_mismatch'));

  const columns: ColumnsType<TestRunRecord> = [
    {
      title: '#',
      dataIndex: 'id',
      width: 70,
      render: (id: number) => `#${id}`,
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
      title: t('E2E & Unit Gate'),
      key: 'metrics',
      render: (_, row) => {
        const m = row.summaryMetrics;
        const snap = row.environmentSnapshot as { baselineApproval?: { state?: string } } | null | undefined;
        if (!m) return <Typography.Text type="secondary">{row.stage}</Typography.Text>;
        return (
          <Space size={6} wrap>
            <Tag color="green">{m.passed} pass</Tag>
            {m.flaky > 0 ? <Tag color="purple">{m.flaky} flaky</Tag> : null}
            {m.diffMismatch > 0 ? <Tag color="gold">{m.diffMismatch} diff</Tag> : null}
            {m.failed > 0 ? <Tag color="red">{m.failed} fail</Tag> : null}
            <Typography.Text type="secondary">{m.passRate != null ? `${m.passRate}%` : '—'}</Typography.Text>
            {snap?.baselineApproval?.state === 'approved' ? <Tag color="cyan">QA Approved</Tag> : null}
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
  ];

  return (
    <Card
      aria-label={t('Test Pipeline Monitor')}
      title={
        <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
          <Space>
            <CloudServerOutlined />
            <span>{t('Latest Commit & Deploy Gate')}</span>
            {tenant ? <Tag color="blue">{tenant.name}</Tag> : null}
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
                onChange={(val) => setSelectedTenantKey(val)}
              />
            ) : null}
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={actionBusy === 'smoke'}
              disabled={!tenant}
              onClick={() => handleTriggerRun(true)}
            >
              {t('Dispatch Smoke Suites')}
            </Button>
            <Button
              icon={<PlayCircleOutlined />}
              loading={actionBusy === 'all'}
              disabled={!tenant}
              onClick={() => handleTriggerRun(false)}
            >
              {t('Dispatch All Suites')}
            </Button>
            {canRerunFailed ? (
              <Button danger icon={<RetweetOutlined />} loading={actionBusy === 'rerun'} onClick={handleRerunFailed}>
                {t('Re-run Failed Cases')}
              </Button>
            ) : null}
            <Button
              icon={<DatabaseOutlined />}
              loading={actionBusy === 'seed'}
              disabled={!tenant || !tenant.schemaInitialized}
              onClick={handleResetAndSeed}
            >
              {t('Reset & Seed Tenant DB')}
            </Button>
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
      {!tenant ? (
        <Empty description={t('Select or configure a Test Tenant to display live pipeline telemetry.')} />
      ) : (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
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
                  <Typography.Text type="secondary">Standby</Typography.Text>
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
                description: renderVerdictTag(tRun?.verdict),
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
            dataSource={monitor?.recentRuns || []}
            locale={{ emptyText: t('No test runs recorded for this tenant yet.') }}
          />
        </Space>
      )}
    </Card>
  );
};
