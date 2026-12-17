/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CheckOutlined, DiffOutlined, FileSearchOutlined, ReloadOutlined, SafetyOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Empty,
  Flex,
  Input,
  Popconfirm,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Timeline,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TEST_MANAGER_RESOURCE, TEST_RUNS_COLLECTION } from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type { TestBlockCommonProps, TestCaseResultRecord, TestRunRecord, TestTenantRecord } from '../types';
import { N8nExecutionEmbedCard, extractN8nExecutionRef } from './N8nExecutionEmbedCard';
import { errorText, testSettingsHref, unwrapBody } from './utils';
import { renderVerdictTag } from './verdict';

function formatJsonCompact(value: unknown): string {
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export interface TestDiffInspectorViewProps extends TestBlockCommonProps {
  /** Pin the inspector to one run (used by the run detail drawer). */
  runId?: number;
  tenantId?: number;
  refreshKey?: string;
}

export const TestDiffInspectorView: React.FC<TestDiffInspectorViewProps> = ({
  tenantKey: lockedTenantKey,
  branchFilter,
  runId: pinnedRunId,
  tenantId: pinnedTenantId,
  refreshKey,
}) => {
  const { api, t, app } = useTestManagerRuntime();
  const [tenants, setTenants] = useState<TestTenantRecord[]>([]);
  const [selectedTenantKey, setSelectedTenantKey] = useState<string>(lockedTenantKey || '');
  const [runs, setRuns] = useState<TestRunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(pinnedRunId ?? null);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [caseSearch, setCaseSearch] = useState('');
  const [results, setResults] = useState<TestCaseResultRecord[]>([]);
  const [selectedResultId, setSelectedResultId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [resultRun, setResultRun] = useState<TestRunRecord | null>(null);
  const [loadError, setLoadError] = useState('');
  const [accepting, setAccepting] = useState(false);
  const [approvingRun, setApprovingRun] = useState(false);

  const effectiveTenantKey = lockedTenantKey || selectedTenantKey;
  const activeTenant = useMemo(
    () => tenants.find((item) => item.key === effectiveTenantKey) ?? null,
    [effectiveTenantKey, tenants],
  );

  const loadTenants = useCallback(async () => {
    if (pinnedRunId) return;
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
      // Ignore initial error
    }
  }, [api, lockedTenantKey, pinnedRunId, selectedTenantKey]);

  useEffect(() => {
    loadTenants().catch(() => undefined);
  }, [loadTenants]);

  useEffect(() => {
    if (pinnedRunId || !activeTenant) return;
    let active = true;
    const filter = {
      tenantId: activeTenant.id,
      runKind: { $in: ['test_suite', null] },
      ...(branchFilter?.trim() && { gitBranch: branchFilter.trim() }),
    };
    api
      .request<{ data?: TestRunRecord[] }>({
        url: `${TEST_RUNS_COLLECTION}:list`,
        method: 'get',
        params: { filter, sort: ['-id'], pageSize: 20 },
      })
      .then((resp) => {
        if (!active) return;
        const list = unwrapBody<TestRunRecord[]>(resp) || [];
        setRuns(list);
        setSelectedRunId((id) => (list.some((r) => r.id === id) ? id : list[0]?.id ?? null));
      })
      .catch((error) => {
        if (active) setLoadError(errorText(error));
      });
    return () => {
      active = false;
    };
  }, [activeTenant, api, branchFilter, pinnedRunId, reload]);

  const runId = pinnedRunId ?? selectedRunId;
  const tenantId = pinnedTenantId ?? activeTenant?.id;
  useEffect(() => {
    if (!runId) return;
    let active = true;
    setLoadError('');
    setLoading(true);
    api
      .request<{ data?: { run: TestRunRecord | null; results: TestCaseResultRecord[] } }>({
        url: `${TEST_MANAGER_RESOURCE}:listRunCaseResults`,
        method: 'get',
        params: { runId, onlyProblems: String(onlyProblems) },
      })
      .then((resp) => {
        if (!active) return;
        const payload = unwrapBody<{ run: TestRunRecord | null; results: TestCaseResultRecord[] }>(resp);
        const run = payload?.run;
        if (!run || run.id !== runId || (tenantId && run.tenantId !== tenantId)) {
          setResultRun(null);
          setResults([]);
          return;
        }
        setResultRun(run);
        const list = payload.results.filter((item) => item.runId === runId && item.tenantId === run.tenantId);
        setResults(list);
        setSelectedResultId((id) => (list.some((r) => r.id === id) ? id : list[0]?.id ?? null));
      })
      .finally(() => {
        if (active) setLoading(false);
      })
      .catch((error) => {
        if (active) setLoadError(errorText(error));
      });
    return () => {
      active = false;
    };
  }, [api, onlyProblems, refreshKey, reload, runId, tenantId]);

  const activeRun = resultRun?.id === runId && !loadError ? resultRun : null;
  const pipelineId = activeRun?.frozenManifest?.pipelineId;
  const linked = Boolean(
    pipelineId ||
      activeRun?.triggerSource === 'ci_gate' ||
      (activeRun?.ciGateStatus && activeRun.ciGateStatus !== 'none'),
  );
  const canApproveSelectedRunBaseline =
    !loading &&
    !linked &&
    activeRun?.stage === 'completed' &&
    activeRun.verdict === 'diff_mismatch' &&
    (!activeRun.verdictReasonCode || activeRun.verdictReasonCode === 'DIFF_MISMATCH_ONLY') &&
    Number(activeRun.summaryMetrics?.failed ?? 0) === 0 &&
    Number(activeRun.summaryMetrics?.flaky ?? 0) === 0;

  const visibleResults = useMemo(() => {
    const q = caseSearch.trim().toLowerCase();
    if (!q) return results;
    return results.filter((r) => `${r.caseCode} ${r.caseTitle}`.toLowerCase().includes(q));
  }, [caseSearch, results]);

  const pageSize = 8;
  const activeIndex = Math.max(
    0,
    visibleResults.findIndex((item) => item.id === selectedResultId),
  );
  const activeResult = visibleResults[activeIndex] ?? null;
  const activeN8nRef = useMemo(() => extractN8nExecutionRef(activeRun, activeResult), [activeResult, activeRun]);

  const runHasMismatch = Boolean(
    activeRun && activeRun.verdict === 'diff_mismatch' && results.some((r) => r.status === 'diff_mismatch'),
  );

  const handleApproveRun = async () => {
    if (!activeRun || !canApproveSelectedRunBaseline) return;
    setApprovingRun(true);
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:approveRunBaselines`,
        method: 'post',
        data: { runId: activeRun.id, expectedCommitSha: activeRun.gitCommitSha || undefined },
      });
      message.success(t('All mismatched baselines in this run were approved'));
      setReload((n) => n + 1);
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setApprovingRun(false);
    }
  };

  const handleAcceptBaseline = async () => {
    if (!activeResult || !canApproveSelectedRunBaseline) return;
    setAccepting(true);
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:acceptBaseline`,
        method: 'post',
        data: {
          resultId: activeResult.id,
          runId: activeResult.runId,
          tenantId: activeResult.tenantId,
        },
      });
      message.success(t('Baseline dataset updated from actual result'));
      setReload((n) => n + 1);
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setAccepting(false);
    }
  };

  const leftColumns: ColumnsType<TestCaseResultRecord> = [
    {
      title: t('Test Cases'),
      key: 'case',
      render: (_, row) => (
        <div>
          <Button
            type="link"
            size="small"
            style={{
              paddingInline: 0,
              maxWidth: '100%',
              height: 'auto',
              whiteSpace: 'normal',
              overflowWrap: 'anywhere',
            }}
            aria-pressed={activeResult?.id === row.id}
            onClick={() => setSelectedResultId(row.id)}
          >
            {row.caseCode}
          </Button>
          <div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {row.caseTitle}
            </Typography.Text>
          </div>
        </div>
      ),
    },
    {
      title: t('Verdict'),
      dataIndex: 'status',
      width: 135,
      render: (status: string, row) => (
        <Space direction="vertical" size={2}>
          {renderVerdictTag(status)}
          {(row.diffReport?.mismatchCount ?? 0) > 0 ? (
            <Typography.Text type="warning" style={{ fontSize: 11 }}>
              {t('{{count}} diffs', { count: row.diffReport?.mismatchCount })}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
  ];

  return (
    <Card
      size="small"
      aria-label={t('Test Diff Inspector')}
      title={
        <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
          <Space>
            <DiffOutlined />
            <span>{t('Test Diff Inspector')}</span>
          </Space>
          <Space wrap>
            {!lockedTenantKey && tenants.length > 0 ? (
              <Select
                aria-label={t('Select Tenant')}
                style={{ minWidth: 170 }}
                value={effectiveTenantKey || undefined}
                options={tenants.map((item) => ({ label: item.name, value: item.key }))}
                onChange={(val) => {
                  setSelectedTenantKey(val);
                  setSelectedRunId(null);
                  setResultRun(null);
                  setRuns([]);
                  setCaseSearch('');
                }}
              />
            ) : null}
            {!pinnedRunId ? (
              <Select
                aria-label={t('Select Run')}
                style={{ minWidth: 220 }}
                value={selectedRunId ?? undefined}
                placeholder={t('Select Run')}
                options={runs.map((r) => ({
                  label: `#${r.id} (${(r.gitCommitSha || 'HEAD').slice(0, 7)} - ${r.verdict})`,
                  value: r.id,
                }))}
                onChange={(val) => {
                  setSelectedRunId(val);
                  setCaseSearch('');
                }}
              />
            ) : null}
            {linked && !pinnedRunId && activeRun && (
              <Button
                href={testSettingsHref(
                  'ci-runs',
                  { testRunId: activeRun.id, pipelineId: pipelineId ?? undefined },
                  app,
                )}
              >
                {t('Open CI Gate')}
              </Button>
            )}
            {runHasMismatch && canApproveSelectedRunBaseline ? (
              <Popconfirm
                title={t('Approve all baselines in this run?')}
                description={t(
                  'Every diff-mismatched dataset in this run takes the actual result as its new baseline.',
                )}
                onConfirm={handleApproveRun}
                disabled={!canApproveSelectedRunBaseline}
              >
                <Button
                  size="small"
                  icon={<SafetyOutlined />}
                  loading={approvingRun}
                  disabled={!canApproveSelectedRunBaseline}
                >
                  {t('Approve run baselines')}
                </Button>
              </Popconfirm>
            ) : null}
            <Space size={6}>
              <Switch
                size="small"
                aria-label={t('Only Failed & Diff Mismatch')}
                checked={onlyProblems}
                onChange={(checked) => setOnlyProblems(checked)}
              />
              <Typography.Text style={{ fontSize: 12 }}>
                {onlyProblems ? t('Only Failed & Diff Mismatch') : t('All Case Results')}
              </Typography.Text>
            </Space>
            <Button
              aria-label={t('Refresh')}
              icon={<ReloadOutlined spin={loading} />}
              onClick={() => setReload((n) => n + 1)}
            />
          </Space>
        </Flex>
      }
    >
      {loadError ? (
        <Alert type="error" message={loadError} showIcon />
      ) : !activeRun || results.length === 0 ? (
        <Empty
          image={<FileSearchOutlined style={{ fontSize: 40, color: '#8c8c8c' }} />}
          description={
            loading
              ? t('Loading results…')
              : activeRun && onlyProblems
                ? t('No failed or mismatched cases in this run.')
                : runId
                  ? t('No case results yet.')
                  : t('No test runs recorded for this tenant yet.')
          }
        />
      ) : (
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={8}>
            <Input.Search
              allowClear
              size="small"
              aria-label={t('Search cases')}
              placeholder={t('Search cases')}
              style={{ marginBottom: 8 }}
              value={caseSearch}
              onChange={(e) => {
                setCaseSearch(e.target.value);
                setSelectedResultId(null);
              }}
            />
            <Table<TestCaseResultRecord>
              rowKey="id"
              size="small"
              loading={loading}
              scroll={{ x: 235, y: 330 }}
              pagination={{
                pageSize,
                current: Math.floor(activeIndex / pageSize) + 1,
                onChange: (page) => setSelectedResultId(visibleResults[(page - 1) * pageSize]?.id ?? null),
                size: 'small',
                hideOnSinglePage: true,
                showSizeChanger: false,
              }}
              columns={leftColumns}
              dataSource={visibleResults}
              onRow={(record) => ({
                onClick: () => setSelectedResultId(record.id),
                style: {
                  cursor: 'pointer',
                  background: activeResult?.id === record.id ? '#e6f4ff' : undefined,
                },
              })}
            />
          </Col>
          <Col xs={24} lg={16}>
            {activeResult ? (
              <Card
                size="small"
                title={
                  <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
                    <Space wrap size={6} style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', paddingBlock: 6 }}>
                      <Typography.Text strong>{activeResult.caseCode}</Typography.Text>
                      <Typography.Text type="secondary">{activeResult.caseTitle}</Typography.Text>
                      {renderVerdictTag(activeResult.status)}
                    </Space>
                    {canApproveSelectedRunBaseline &&
                    activeResult.datasetId &&
                    activeResult.status === 'diff_mismatch' &&
                    (activeResult.diffReport?.mismatchCount ?? 0) > 0 ? (
                      <Popconfirm
                        title={t('Accept as New Baseline')}
                        onConfirm={handleAcceptBaseline}
                        disabled={!canApproveSelectedRunBaseline}
                      >
                        <Button
                          type="primary"
                          size="small"
                          icon={<CheckOutlined />}
                          loading={accepting}
                          disabled={!canApproveSelectedRunBaseline}
                        >
                          {t('Accept as New Baseline')}
                        </Button>
                      </Popconfirm>
                    ) : null}
                  </Flex>
                }
              >
                {activeResult.datasetId != null &&
                  activeRun.frozenManifest?.datasetBaselineVersions?.[String(activeResult.datasetId)] != null && (
                    <Tag>
                      {t('Baseline version')}{' '}
                      {activeRun.frozenManifest.datasetBaselineVersions[String(activeResult.datasetId)]}
                    </Tag>
                  )}
                <Tabs
                  tabBarGutter={14}
                  key={activeResult.id}
                  defaultActiveKey={
                    activeResult.status === 'failed' && !activeResult.diffReport?.mismatchCount
                      ? activeResult.artifacts?.steps?.length
                        ? 'steps'
                        : 'logs'
                      : 'diff'
                  }
                  size="small"
                  items={[
                    {
                      key: 'diff',
                      label: `${t('Expected vs Actual Diff')} (${activeResult.diffReport?.mismatchCount ?? 0})`,
                      children: (
                        <Space direction="vertical" style={{ width: '100%' }} size="middle">
                          {(activeResult.diffReport?.mismatches?.length ?? 0) > 0 ? (
                            activeResult.diffReport?.mismatches.map((item, index) => (
                              <div key={`${item.layer}:${item.path}:${index}`}>
                                <Flex gap={4} wrap="wrap" align="center">
                                  <Tag>{item.layer.toUpperCase()}</Tag>
                                  <Typography.Text code>{item.path}</Typography.Text>
                                  <Typography.Text type="secondary">{t(item.reason)}</Typography.Text>
                                </Flex>
                                <Row gutter={[8, 8]}>
                                  {(['expected', 'actual'] as const).map((key) => (
                                    <Col xs={24} md={12} key={key}>
                                      <Card size="small" title={key === 'expected' ? t('Expected') : t('Actual')}>
                                        <pre
                                          style={{
                                            margin: 0,
                                            maxHeight: 180,
                                            overflow: 'auto',
                                            whiteSpace: 'pre-wrap',
                                            overflowWrap: 'anywhere',
                                          }}
                                        >
                                          {formatJsonCompact(item[key])}
                                        </pre>
                                      </Card>
                                    </Col>
                                  ))}
                                </Row>
                              </div>
                            ))
                          ) : activeResult.status === 'skipped' || !activeResult.diffReport?.checkedLayers?.length ? (
                            <Alert type="info" showIcon message={t('No baseline comparison was recorded.')} />
                          ) : (
                            <Alert
                              type="success"
                              showIcon
                              message={t('All checked output and PostgreSQL table assertions matched baseline.')}
                            />
                          )}

                          <Collapse
                            size="small"
                            items={[
                              {
                                key: 'actualOutput',
                                label: t('Actual Output Payload'),
                                children: (
                                  <pre style={{ margin: 0, maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
                                    {formatJsonCompact(activeResult.actualOutput)}
                                  </pre>
                                ),
                              },
                              {
                                key: 'actualDb',
                                label: t('Captured PostgreSQL Schema Rows'),
                                children: (
                                  <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 12 }}>
                                    {formatJsonCompact(activeResult.actualDbState)}
                                  </pre>
                                ),
                              },
                            ]}
                          />
                        </Space>
                      ),
                    },
                    {
                      key: 'steps',
                      label: t('E2E Step Timeline & Artifacts'),
                      children: (
                        <Space direction="vertical" style={{ width: '100%' }} size="middle">
                          {(activeResult.artifacts?.networkErrors?.length ?? 0) > 0 ? (
                            <Alert
                              type="warning"
                              showIcon
                              message={`${t('Captured HTTP 5xx Errors')}: ${activeResult.artifacts?.networkErrors?.join(
                                '; ',
                              )}`}
                            />
                          ) : null}
                          {(activeResult.artifacts?.steps?.length ?? 0) > 0 ? (
                            <Timeline
                              items={(activeResult.artifacts?.steps || []).map((step) => ({
                                color: step.passed ? 'green' : 'red',
                                children: (
                                  <div>
                                    <Space>
                                      <Typography.Text strong>
                                        #{step.index + 1} {step.name}
                                      </Typography.Text>
                                      <Tag>{step.action}</Tag>
                                      <Typography.Text type="secondary">{step.durationMs}ms</Typography.Text>
                                    </Space>
                                    {step.detail ? (
                                      <div>
                                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                          {step.detail}
                                        </Typography.Text>
                                      </div>
                                    ) : null}
                                    {step.errorMessage ? (
                                      <div>
                                        <Typography.Text type="danger" style={{ fontSize: 12 }}>
                                          {step.errorMessage}
                                        </Typography.Text>
                                      </div>
                                    ) : null}
                                  </div>
                                ),
                              }))}
                            />
                          ) : (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description={t('No step trace attached for this case.')}
                            />
                          )}
                          {activeResult.artifacts?.traceUrl ? (
                            <Typography.Link href={activeResult.artifacts.traceUrl} target="_blank">
                              {t('Download / Open Playwright Trace')}
                            </Typography.Link>
                          ) : null}
                        </Space>
                      ),
                    },
                    {
                      key: 'logs',
                      label: t('Logs & Execution Context'),
                      children: (
                        <Space direction="vertical" style={{ width: '100%' }}>
                          {activeResult.errorMessage ? (
                            <Alert type="error" showIcon message={activeResult.errorMessage} />
                          ) : null}
                          {activeResult.stackTrace ? (
                            <pre
                              style={{
                                maxHeight: 200,
                                overflow: 'auto',
                                fontSize: 12,
                                background: '#fafafa',
                                padding: 8,
                              }}
                            >
                              {activeResult.stackTrace}
                            </pre>
                          ) : null}
                          {(activeResult.artifacts?.logs?.length ?? 0) > 0 ? (
                            <pre
                              style={{
                                maxHeight: 220,
                                overflow: 'auto',
                                fontSize: 12,
                                background: '#141414',
                                color: '#d9d9d9',
                                padding: 10,
                              }}
                            >
                              {activeResult.artifacts?.logs?.join('\n')}
                            </pre>
                          ) : null}
                        </Space>
                      ),
                    },
                    ...(activeN8nRef && !pinnedRunId
                      ? [
                          {
                            key: 'n8n',
                            label: t('n8n Execution (Readonly)'),
                            children: <N8nExecutionEmbedCard reference={activeN8nRef} height={460} />,
                          },
                        ]
                      : []),
                  ]}
                />
              </Card>
            ) : (
              <Empty description={t('No cases match the filter')} />
            )}
          </Col>
        </Row>
      )}
    </Card>
  );
};
