/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CheckOutlined, DiffOutlined, FileSearchOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Empty,
  Flex,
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
import type {
  DiffMismatchItem,
  TestBlockCommonProps,
  TestCaseResultRecord,
  TestRunRecord,
  TestTenantRecord,
} from '../types';
import { renderVerdictTag } from './TestPipelineMonitorView';

function unwrapBody<T>(resp: { data: { data?: T } | T }): T {
  const outer = resp.data;
  if (outer && typeof outer === 'object' && 'data' in outer && outer.data !== undefined) {
    return outer.data as T;
  }
  return outer as T;
}

function formatJsonCompact(value: unknown): string {
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export const TestDiffInspectorView: React.FC<TestBlockCommonProps> = ({ tenantKey: lockedTenantKey, branchFilter }) => {
  const { api, t } = useTestManagerRuntime();
  const [tenants, setTenants] = useState<TestTenantRecord[]>([]);
  const [selectedTenantKey, setSelectedTenantKey] = useState<string>(lockedTenantKey || '');
  const [runs, setRuns] = useState<TestRunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [onlyProblems, setOnlyProblems] = useState<boolean>(false);
  const [results, setResults] = useState<TestCaseResultRecord[]>([]);
  const [selectedResultId, setSelectedResultId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [accepting, setAccepting] = useState(false);

  const effectiveTenantKey = lockedTenantKey || selectedTenantKey;
  const activeTenant = useMemo(
    () => tenants.find((item) => item.key === effectiveTenantKey) ?? null,
    [effectiveTenantKey, tenants],
  );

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
      // Ignore initial error
    }
  }, [api, lockedTenantKey, selectedTenantKey]);

  const loadRunsForTenant = useCallback(async () => {
    if (!activeTenant) {
      setRuns([]);
      return;
    }
    try {
      const filter: Record<string, unknown> = {
        tenantId: activeTenant.id,
        runKind: { $in: ['test_suite', null] },
      };
      if (branchFilter?.trim()) {
        filter.gitBranch = branchFilter.trim();
      }
      const resp = await api.request<{ data?: TestRunRecord[] }>({
        url: `${TEST_RUNS_COLLECTION}:list`,
        method: 'get',
        params: {
          filter,
          sort: ['-id'],
          pageSize: 20,
        },
      });
      const list = unwrapBody<TestRunRecord[]>(resp) || [];
      setRuns(list);
      if (list.length > 0 && (!selectedRunId || !list.some((r) => r.id === selectedRunId))) {
        setSelectedRunId(list[0].id);
      } else if (list.length === 0) {
        setSelectedRunId(null);
      }
    } catch {
      setRuns([]);
    }
  }, [activeTenant, api, branchFilter, selectedRunId]);

  const loadCaseResults = useCallback(async () => {
    if (!selectedRunId && !effectiveTenantKey) {
      setResults([]);
      return;
    }
    setLoading(true);
    try {
      const resp = await api.request<{ data?: { run: TestRunRecord | null; results: TestCaseResultRecord[] } }>({
        url: `${TEST_MANAGER_RESOURCE}:listRunCaseResults`,
        method: 'get',
        params: {
          ...(selectedRunId ? { runId: selectedRunId } : { tenantKey: effectiveTenantKey }),
          onlyProblems: String(onlyProblems),
        },
      });
      const payload = unwrapBody<{ run: TestRunRecord | null; results: TestCaseResultRecord[] }>(resp);
      const nextList = payload?.results || [];
      setResults(nextList);
      if (nextList.length > 0 && (!selectedResultId || !nextList.some((r) => r.id === selectedResultId))) {
        setSelectedResultId(nextList[0].id);
      } else if (nextList.length === 0) {
        setSelectedResultId(null);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [api, effectiveTenantKey, onlyProblems, selectedResultId, selectedRunId]);

  useEffect(() => {
    loadTenants().catch(() => undefined);
  }, [loadTenants]);

  useEffect(() => {
    loadRunsForTenant().catch(() => undefined);
  }, [loadRunsForTenant]);

  useEffect(() => {
    loadCaseResults().catch(() => undefined);
  }, [loadCaseResults]);

  const activeRun = useMemo(() => runs.find((item) => item.id === selectedRunId) ?? null, [runs, selectedRunId]);
  const canApproveSelectedRunBaseline =
    !activeRun ||
    (activeRun.verdict === 'diff_mismatch' &&
      (!activeRun.verdictReasonCode || activeRun.verdictReasonCode === 'DIFF_MISMATCH_ONLY') &&
      Number(activeRun.summaryMetrics?.failed ?? 0) === 0 &&
      Number(activeRun.summaryMetrics?.flaky ?? 0) === 0);

  const activeResult = useMemo(
    () => results.find((item) => item.id === selectedResultId) ?? results[0] ?? null,
    [results, selectedResultId],
  );

  const handleAcceptBaseline = async () => {
    if (!activeResult) return;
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
      await loadCaseResults();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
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
          <Typography.Text strong>{row.caseCode}</Typography.Text>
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
              {row.diffReport?.mismatchCount} diffs
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
  ];

  const diffColumns: ColumnsType<DiffMismatchItem> = [
    {
      title: t('Layer'),
      dataIndex: 'layer',
      width: 100,
      render: (layer: string) => (
        <Tag color={layer === 'database' ? 'purple' : layer === 'output' ? 'geekblue' : 'orange'}>
          {layer.toUpperCase()}
        </Tag>
      ),
    },
    {
      title: t('Field / Table Path'),
      dataIndex: 'path',
      width: 200,
      render: (path: string) => <Typography.Text code>{path}</Typography.Text>,
    },
    {
      title: t('Reason'),
      dataIndex: 'reason',
      width: 140,
      render: (reason: string) => <Tag color="gold">{reason}</Tag>,
    },
    {
      title: t('Expected'),
      dataIndex: 'expected',
      render: (val: unknown) => (
        <pre style={{ margin: 0, fontSize: 12, maxHeight: 120, overflow: 'auto', background: '#f6ffed', padding: 6 }}>
          {formatJsonCompact(val)}
        </pre>
      ),
    },
    {
      title: t('Actual'),
      dataIndex: 'actual',
      render: (val: unknown) => (
        <pre style={{ margin: 0, fontSize: 12, maxHeight: 120, overflow: 'auto', background: '#fff2f0', padding: 6 }}>
          {formatJsonCompact(val)}
        </pre>
      ),
    },
  ];

  return (
    <Card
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
                onChange={(val) => setSelectedTenantKey(val)}
              />
            ) : null}
            <Select
              aria-label="Select Test Run"
              style={{ minWidth: 220 }}
              value={selectedRunId ?? undefined}
              placeholder="Select Run"
              options={runs.map((r) => ({
                label: `Run #${r.id} (${(r.gitCommitSha || 'HEAD').slice(0, 7)} - ${r.verdict})`,
                value: r.id,
              }))}
              onChange={(val) => setSelectedRunId(val)}
            />
            <Space size={6}>
              <Switch size="small" checked={onlyProblems} onChange={(checked) => setOnlyProblems(checked)} />
              <Typography.Text style={{ fontSize: 12 }}>
                {onlyProblems ? t('Only Failed & Diff Mismatch') : t('All Case Results')}
              </Typography.Text>
            </Space>
            <Button
              aria-label={t('Refresh')}
              icon={<ReloadOutlined spin={loading} />}
              onClick={() => {
                loadRunsForTenant()
                  .then(() => loadCaseResults())
                  .catch(() => undefined);
              }}
            />
          </Space>
        </Flex>
      }
    >
      {results.length === 0 ? (
        <Empty
          image={<FileSearchOutlined style={{ fontSize: 40, color: '#8c8c8c' }} />}
          description={t('No test runs recorded for this tenant yet.')}
        />
      ) : (
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={8}>
            <Table<TestCaseResultRecord>
              rowKey="id"
              size="small"
              loading={loading}
              pagination={{ pageSize: 8, size: 'small' }}
              columns={leftColumns}
              dataSource={results}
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
                    <Space>
                      <Typography.Text strong>{activeResult.caseCode}</Typography.Text>
                      <Typography.Text type="secondary">{activeResult.caseTitle}</Typography.Text>
                      {renderVerdictTag(activeResult.status)}
                    </Space>
                    {activeResult.datasetId &&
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
                <Tabs
                  size="small"
                  items={[
                    {
                      key: 'diff',
                      label: `${t('Expected vs Actual Diff')} (${activeResult.diffReport?.mismatchCount ?? 0})`,
                      children: (
                        <Space direction="vertical" style={{ width: '100%' }} size="middle">
                          {(activeResult.diffReport?.mismatches?.length ?? 0) > 0 ? (
                            <Table<DiffMismatchItem>
                              rowKey={(row) => `${row.layer}:${row.path}:${row.reason}`}
                              size="small"
                              pagination={false}
                              columns={diffColumns}
                              dataSource={activeResult.diffReport?.mismatches || []}
                            />
                          ) : (
                            <Alert
                              type="success"
                              showIcon
                              message="All checked output and PostgreSQL table assertions matched baseline."
                            />
                          )}

                          <Collapse
                            size="small"
                            items={[
                              {
                                key: 'actualOutput',
                                label: 'Actual Output Payload',
                                children: (
                                  <pre style={{ margin: 0, maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
                                    {formatJsonCompact(activeResult.actualOutput)}
                                  </pre>
                                ),
                              },
                              {
                                key: 'actualDb',
                                label: 'Captured PostgreSQL Schema Rows',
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
                              message={`Captured HTTP 5xx Errors: ${activeResult.artifacts?.networkErrors?.join('; ')}`}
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
                              description="No step trace attached for this case."
                            />
                          )}
                          {activeResult.artifacts?.traceUrl ? (
                            <Typography.Link href={activeResult.artifacts.traceUrl} target="_blank">
                              Download / Open Playwright Trace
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
                  ]}
                />
              </Card>
            ) : null}
          </Col>
        </Row>
      )}
    </Card>
  );
};
