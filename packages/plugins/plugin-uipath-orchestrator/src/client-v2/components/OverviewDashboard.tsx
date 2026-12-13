// SPDX-License-Identifier: Apache-2.0

/**
 * Overview & Issues Dashboard — clickable KPI triage cards + unified 3-source incident feed (Jobs, Queues, Logs)
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Drawer,
  Empty,
  Row,
  Segmented,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import {
  BellOutlined,
  BugOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  RobotOutlined,
  UnorderedListOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useRequest } from 'ahooks';
import { useApp } from '@nocobase/client-v2';
import { CorrelationTracePanel } from '../CorrelationTracePanel';
import { useCurrentInstance } from '../context/InstanceContext';
import { toUiPathArray, useUiPathRequest } from '../hooks/useUiPathRequest';
import { useT } from '../locale';
import { getListRows } from '../utils/apiResponse';
import { dateToOData } from '../utils/odataFilters';
import { extractWebhookSummary, normalizeErrorSignature, type TraceTargetLike } from '../utils/traceUtils';

type StatsMap = Record<string, number | string | undefined>;
type CountStatRow = { title?: string; Title?: string; count?: number; Count?: number };
type UiPathRow = Record<string, unknown>;

type DashboardData = {
  jobsStats?: StatsMap | CountStatRow[] | null;
  sessionsStats?: StatsMap | CountStatRow[] | null;
  countStats?: StatsMap | CountStatRow[] | null;
  licenseStats?: unknown;
  recentFaultedJobs?: unknown;
  faultedJobsCount?: number;
  recentFailedQueueItems?: unknown;
  failedQueueItemsCount?: number;
  queueBacklogCount?: number;
  recentErrorLogs?: unknown;
  errorLogsCount?: number;
  errorLogs24h?: number | string | null;
  queueDefinitions?: unknown;
};

export type IssueSourceKind = 'job' | 'queue' | 'log';

export interface UnifiedIssueRow {
  rowKey: string;
  source: IssueSourceKind;
  badgeLabel: string;
  badgeColor: string;
  timestamp: string;
  timestampMs: number;
  target: string;
  summary: string;
  machine: string;
  traceTarget:
    | { kind: 'job'; id?: string | number; jobKey?: string }
    | { kind: 'queueItem'; id: string | number }
    | { kind: 'log'; log: UiPathRow };
}

export interface GroupedIssueRow extends UnifiedIssueRow {
  occurrences: number;
  firstTimestamp: string;
  items: UnifiedIssueRow[];
}

export function groupSimilarIssues(issues: UnifiedIssueRow[]): GroupedIssueRow[] {
  const groups = new Map<string, GroupedIssueRow>();

  for (const issue of issues) {
    const targetPrefix = issue.source === 'queue' ? issue.target.split(' · ')[0] : issue.target;
    const signature = normalizeErrorSignature(issue.summary);
    const key = `${issue.source}|${issue.badgeLabel}|${targetPrefix.toLowerCase()}|${signature}`;
    const existing = groups.get(key);

    if (!existing) {
      groups.set(key, {
        ...issue,
        rowKey: `group-${key}`,
        occurrences: 1,
        firstTimestamp: issue.timestamp,
        items: [issue],
      });
    } else {
      existing.occurrences += 1;
      existing.items.push(issue);
      if (issue.timestampMs > existing.timestampMs) {
        existing.timestamp = issue.timestamp;
        existing.timestampMs = issue.timestampMs;
        existing.traceTarget = issue.traceTarget;
        existing.target = issue.target;
        existing.machine = issue.machine;
      }
      if (
        issue.timestamp &&
        (!existing.firstTimestamp || Date.parse(issue.timestamp) < Date.parse(existing.firstTimestamp))
      ) {
        existing.firstTimestamp = issue.timestamp;
      }
    }
  }

  return Array.from(groups.values()).sort((a, b) => b.timestampMs - a.timestampMs);
}

function toStatsMap(raw?: StatsMap | CountStatRow[] | null): StatsMap | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const mapped: StatsMap = {};
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const key = item.title ?? item.Title;
      const count = item.count ?? item.Count;
      if (typeof key === 'string' && key && typeof count === 'number') {
        mapped[key] = count;
      }
    }
    return mapped;
  }
  return typeof raw === 'object' ? raw : null;
}

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return fallback;
}

function formatQueueExceptionBadge(item: UiPathRow): { label: string; color: string } {
  const exType = String(item.ProcessingExceptionType || '');
  if (exType === 'ApplicationException') return { label: 'Queue AppEx', color: 'red' };
  if (exType === 'BusinessException') return { label: 'Queue BizEx', color: 'orange' };
  const status = String(item.Status || 'Failed');
  if (status === 'Abandoned') return { label: 'Queue Abandoned', color: 'gold' };
  return { label: 'Queue Failed', color: 'red' };
}

export function buildUnifiedIssues(input: {
  jobs: UiPathRow[];
  queueItems: UiPathRow[];
  logs: UiPathRow[];
  queueNames: Map<number, string>;
}): UnifiedIssueRow[] {
  const rows: UnifiedIssueRow[] = [];

  for (const job of input.jobs) {
    const id = job.Id as string | number | undefined;
    const key = typeof job.Key === 'string' ? job.Key : undefined;
    const state = String(job.State || 'Faulted');
    const ts = String(job.EndTime || job.StartTime || job.CreationTime || '');
    const tsMs = ts ? Date.parse(ts) || 0 : 0;
    rows.push({
      rowKey: `job-${String(id ?? key ?? ts)}`,
      source: 'job',
      badgeLabel: state === 'Stopped' ? 'Job Stopped' : 'Job Faulted',
      badgeColor: state === 'Stopped' ? 'orange' : 'red',
      timestamp: ts,
      timestampMs: tsMs,
      target: String(job.ReleaseName || key || id || '-'),
      summary: String(job.Info || state),
      machine: String(job.HostMachineName || '-'),
      traceTarget: { kind: 'job', id, jobKey: key },
    });
  }

  for (const item of input.queueItems) {
    const id = item.Id as string | number | undefined;
    if (id === undefined) continue;
    const badge = formatQueueExceptionBadge(item);
    const ts = String(item.EndProcessing || item.StartProcessing || item.CreationTime || '');
    const tsMs = ts ? Date.parse(ts) || 0 : 0;
    const qDefId = toNumber(item.QueueDefinitionId, 0);
    const qName = (qDefId && input.queueNames.get(qDefId)) || (qDefId ? `#${qDefId}` : '');
    const ref = item.Reference ? String(item.Reference) : `#${String(id)}`;
    const procEx =
      item.ProcessingException && typeof item.ProcessingException === 'object'
        ? (item.ProcessingException as Record<string, unknown>)
        : null;
    const reason = String(procEx?.Reason || procEx?.Details || item.ProcessingExceptionType || item.Status || '-');
    rows.push({
      rowKey: `queue-${String(id)}`,
      source: 'queue',
      badgeLabel: badge.label,
      badgeColor: badge.color,
      timestamp: ts,
      timestampMs: tsMs,
      target: qName ? `${qName} · ${ref}` : ref,
      summary: reason,
      machine: String(item.RobotName || (item.Robot as Record<string, unknown> | undefined)?.Name || '-'),
      traceTarget: { kind: 'queueItem', id },
    });
  }

  for (const log of input.logs) {
    const id = log.Id as string | number | undefined;
    const level = String(log.Level || 'Error');
    const ts = String(log.TimeStamp || '');
    const tsMs = ts ? Date.parse(ts) || 0 : 0;
    rows.push({
      rowKey: `log-${String(id ?? `${ts}-${String(log.JobKey || '')}`)}`,
      source: 'log',
      badgeLabel: level === 'Fatal' ? 'Log Fatal' : 'Log Error',
      badgeColor: level === 'Fatal' ? 'magenta' : 'red',
      timestamp: ts,
      timestampMs: tsMs,
      target: String(log.ProcessName || log.JobKey || '-'),
      summary: String(log.Message || '-'),
      machine: String(log.HostMachineName || log.MachineName || log.RobotName || '-'),
      traceTarget: { kind: 'log', log },
    });
  }

  return rows.sort((a, b) => b.timestampMs - a.timestampMs);
}

const kpiButtonStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  padding: 0,
  border: 'none',
  background: 'transparent',
  textAlign: 'left',
  cursor: 'pointer',
};

export const OverviewDashboard: React.FC = () => {
  const t = useT();
  const api = useApp().apiClient;
  const {
    instanceId,
    folderId,
    folderKey,
    folderPath,
    folderReady,
    dateRange,
    refreshTick,
    setIssueCounts,
    navigateToTab,
  } = useCurrentInstance();
  const [sourceFilter, setSourceFilter] = useState<'all' | IssueSourceKind>('all');
  const [groupSimilar, setGroupSimilar] = useState(false);
  const [tracingTarget, setTracingTarget] = useState<{ label: string; target: TraceTargetLike } | null>(null);

  const from = dateToOData(dateRange?.[0]);
  const to = dateToOData(dateRange?.[1]);
  const { data, loading, error } = useUiPathRequest('uipathStats', 'dashboard', {
    from,
    to,
  });
  const dashboard = data && typeof data === 'object' ? (data as DashboardData) : null;

  const { data: webhookData } = useRequest(
    () =>
      api.resource('uipathWebhookEvents').list({
        pageSize: 10,
        sort: ['-createdAt'],
        filter: { instanceId },
      }),
    { ready: !!instanceId, refreshDeps: [instanceId, refreshTick] },
  );
  const recentWebhooks = useMemo(() => getListRows<UiPathRow>(webhookData), [webhookData]);

  const jobsStats = useMemo(() => toStatsMap(dashboard?.jobsStats), [dashboard?.jobsStats]);
  const sessionsStats = useMemo(() => {
    const raw = toStatsMap(dashboard?.sessionsStats);
    if (!raw) return null;
    return {
      ...raw,
      Total:
        raw.Total ??
        ['Available', 'Busy', 'Disconnected', 'Unresponsive'].reduce(
          (sum, key) => sum + (typeof raw[key] === 'number' ? raw[key] : 0),
          0,
        ),
    };
  }, [dashboard?.sessionsStats]);

  const recentFaultedJobs = useMemo(() => toUiPathArray<UiPathRow>(dashboard?.recentFaultedJobs), [dashboard]);
  const recentFailedQueueItems = useMemo(
    () => toUiPathArray<UiPathRow>(dashboard?.recentFailedQueueItems),
    [dashboard],
  );
  const recentErrorLogs = useMemo(() => toUiPathArray<UiPathRow>(dashboard?.recentErrorLogs), [dashboard]);

  const queueNames = useMemo(() => {
    const map = new Map<number, string>();
    for (const def of toUiPathArray<UiPathRow>(dashboard?.queueDefinitions)) {
      const id = toNumber(def.Id, 0);
      if (id && typeof def.Name === 'string' && def.Name) {
        map.set(id, def.Name);
      }
    }
    return map;
  }, [dashboard?.queueDefinitions]);

  const faultedJobsCount =
    dashboard?.faultedJobsCount !== undefined
      ? toNumber(dashboard.faultedJobsCount, recentFaultedJobs.length)
      : toNumber(jobsStats?.Faulted, 0) + toNumber(jobsStats?.Stopped, 0);
  const failedQueueItemsCount =
    dashboard?.failedQueueItemsCount !== undefined
      ? toNumber(dashboard.failedQueueItemsCount, recentFailedQueueItems.length)
      : recentFailedQueueItems.length;
  const errorLogsCount =
    dashboard?.errorLogsCount !== undefined
      ? toNumber(dashboard.errorLogsCount, recentErrorLogs.length)
      : toNumber(dashboard?.errorLogs24h, recentErrorLogs.length);
  const queueBacklogCount = toNumber(dashboard?.queueBacklogCount, 0);

  useEffect(() => {
    if (!dashboard) return;
    setIssueCounts({
      jobs: faultedJobsCount,
      queues: failedQueueItemsCount,
      logs: errorLogsCount,
    });
  }, [dashboard, errorLogsCount, failedQueueItemsCount, faultedJobsCount, setIssueCounts]);

  const allIssues = useMemo(
    () =>
      buildUnifiedIssues({
        jobs: recentFaultedJobs,
        queueItems: recentFailedQueueItems,
        logs: recentErrorLogs,
        queueNames,
      }),
    [queueNames, recentErrorLogs, recentFailedQueueItems, recentFaultedJobs],
  );

  const visibleIssues = useMemo(
    () => (sourceFilter === 'all' ? allIssues : allIssues.filter((item) => item.source === sourceFilter)),
    [allIssues, sourceFilter],
  );

  const displayedIssues = useMemo<GroupedIssueRow[]>(() => {
    if (groupSimilar) {
      return groupSimilarIssues(visibleIssues);
    }
    return visibleIssues.map((item) => ({
      ...item,
      occurrences: 1,
      firstTimestamp: item.timestamp,
      items: [item],
    }));
  }, [groupSimilar, visibleIssues]);

  if (loading && !dashboard) return <Spin tip={t('Loading dashboard...')} />;
  if (error) return <Alert type="error" showIcon message={t('Failed')} description={error.message} />;
  if (!dashboard) return <Typography.Text type="secondary">{t('No data')}</Typography.Text>;

  const robotIssues = toNumber(sessionsStats?.Disconnected, 0) + toNumber(sessionsStats?.Unresponsive, 0);

  return (
    <div>
      {/* Clickable Triage KPI Cards */}
      <Row gutter={[12, 12]}>
        <Col xs={12} sm={8} lg={4}>
          <button
            type="button"
            style={kpiButtonStyle}
            onClick={() => navigateToTab('jobs', { jobQuickFilter: 'issues' })}
            aria-label={`${t('Faulted / Stopped Jobs')}: ${faultedJobsCount}`}
          >
            <Card size="small" hoverable>
              <Statistic
                title={t('Faulted / Stopped Jobs')}
                value={faultedJobsCount}
                prefix={<CloseCircleOutlined aria-hidden="true" />}
                valueStyle={{ color: faultedJobsCount > 0 ? '#cf1322' : undefined }}
              />
            </Card>
          </button>
        </Col>
        <Col xs={12} sm={8} lg={4}>
          <button
            type="button"
            style={kpiButtonStyle}
            onClick={() => navigateToTab('queues', { queueQuickFilter: 'failed' })}
            aria-label={`${t('Failed Queue Items')}: ${failedQueueItemsCount}`}
          >
            <Card size="small" hoverable>
              <Statistic
                title={t('Failed Queue Items')}
                value={failedQueueItemsCount}
                prefix={<ExclamationCircleOutlined aria-hidden="true" />}
                valueStyle={{ color: failedQueueItemsCount > 0 ? '#cf1322' : undefined }}
              />
            </Card>
          </button>
        </Col>
        <Col xs={12} sm={8} lg={4}>
          <button
            type="button"
            style={kpiButtonStyle}
            onClick={() => navigateToTab('logs', { logQuickFilter: 'errors' })}
            aria-label={`${t('Error & Fatal Logs')}: ${errorLogsCount}`}
          >
            <Card size="small" hoverable>
              <Statistic
                title={t('Error & Fatal Logs')}
                value={errorLogsCount}
                prefix={<WarningOutlined aria-hidden="true" />}
                valueStyle={{ color: errorLogsCount > 0 ? '#cf1322' : undefined }}
              />
            </Card>
          </button>
        </Col>
        <Col xs={12} sm={8} lg={4}>
          <button
            type="button"
            style={kpiButtonStyle}
            onClick={() => navigateToTab('jobs', { jobQuickFilter: 'running' })}
            aria-label={`${t('Running Jobs')}: ${jobsStats?.Running ?? '-'}`}
          >
            <Card size="small" hoverable>
              <Statistic
                title={t('Running Jobs')}
                value={jobsStats?.Running ?? '-'}
                prefix={<ClockCircleOutlined aria-hidden="true" />}
                valueStyle={{ color: '#1677ff' }}
                suffix={
                  toNumber(jobsStats?.Pending, 0) > 0 ? (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      / {jobsStats?.Pending} {t('Pending')}
                    </Typography.Text>
                  ) : undefined
                }
              />
            </Card>
          </button>
        </Col>
        <Col xs={12} sm={8} lg={4}>
          <button
            type="button"
            style={kpiButtonStyle}
            onClick={() => navigateToTab('queues', { queueQuickFilter: 'active' })}
            aria-label={`${t('Queue Backlog')}: ${queueBacklogCount}`}
          >
            <Card size="small" hoverable>
              <Statistic
                title={t('Queue Backlog')}
                value={queueBacklogCount}
                prefix={<UnorderedListOutlined aria-hidden="true" />}
                valueStyle={{ color: queueBacklogCount > 0 ? '#1677ff' : undefined }}
              />
            </Card>
          </button>
        </Col>
        <Col xs={12} sm={8} lg={4}>
          <button
            type="button"
            style={kpiButtonStyle}
            onClick={() => navigateToTab('admin', { adminTab: 'robots' })}
            aria-label={`${t('Robot Sessions')}: ${sessionsStats?.Total ?? '-'}`}
          >
            <Card size="small" hoverable>
              <Statistic
                title={t('Robot Sessions')}
                value={sessionsStats?.Total ?? '-'}
                prefix={<RobotOutlined aria-hidden="true" />}
                valueStyle={{ color: robotIssues > 0 ? '#d46b08' : '#389e0d' }}
              />
            </Card>
          </button>
        </Col>
      </Row>

      {/* Unified Active Issues Feed (Jobs + Queues + Logs) */}
      <Card
        title={
          <Space>
            <BugOutlined aria-hidden="true" />
            <span>{t('Recent Issues (Jobs, Queues & Logs)')}</span>
            {groupSimilar && visibleIssues.length > displayedIssues.length ? (
              <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                ({displayedIssues.length} {t('unique')} / {visibleIssues.length})
              </Typography.Text>
            ) : null}
          </Space>
        }
        size="small"
        style={{ marginTop: 16 }}
        extra={
          <Space wrap size="small">
            <Space size={6}>
              <Switch
                aria-label={t('Group similar errors')}
                size="small"
                checked={groupSimilar}
                onChange={setGroupSimilar}
              />
              <span style={{ fontSize: 12 }}>{t('Group similar')}</span>
            </Space>
            <Segmented
              aria-label={t('Filter issues by source')}
              size="small"
              value={sourceFilter}
              onChange={(val) => setSourceFilter(val as 'all' | IssueSourceKind)}
              options={[
                { label: `${t('All')} (${allIssues.length})`, value: 'all' },
                { label: `${t('Jobs')} (${recentFaultedJobs.length})`, value: 'job' },
                { label: `${t('Queues')} (${recentFailedQueueItems.length})`, value: 'queue' },
                { label: `${t('Logs')} (${recentErrorLogs.length})`, value: 'log' },
              ]}
            />
          </Space>
        }
      >
        {displayedIssues.length ? (
          <Table
            dataSource={displayedIssues}
            rowKey="rowKey"
            size="small"
            loading={loading}
            expandable={{
              expandedRowRender: (rec: GroupedIssueRow) => (
                <Space direction="vertical" size="small" style={{ width: '100%' }}>
                  <pre
                    style={{
                      margin: 0,
                      padding: 8,
                      background: '#fff2f0',
                      border: '1px solid #ffccc7',
                      borderRadius: 4,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      maxHeight: 220,
                      overflow: 'auto',
                      fontSize: 12,
                    }}
                  >
                    {rec.summary}
                  </pre>
                  {rec.occurrences > 1 ? (
                    <Table
                      size="small"
                      pagination={false}
                      rowKey="rowKey"
                      dataSource={rec.items}
                      columns={[
                        {
                          title: t('Time'),
                          dataIndex: 'timestamp',
                          width: 175,
                          render: (ts: string) => (ts ? new Date(ts).toLocaleString() : '-'),
                        },
                        { title: t('Process / Queue'), dataIndex: 'target', ellipsis: true },
                        { title: t('Machine / Robot'), dataIndex: 'machine', width: 150, ellipsis: true },
                        {
                          title: t('Actions'),
                          width: 90,
                          render: (_: unknown, item: UnifiedIssueRow) => (
                            <Button
                              size="small"
                              type="link"
                              aria-label={`${t('Trace')} ${item.target}`}
                              onClick={() => setTracingTarget({ label: item.target, target: item.traceTarget })}
                            >
                              {t('Trace')}
                            </Button>
                          ),
                        },
                      ]}
                    />
                  ) : null}
                </Space>
              ),
            }}
            pagination={{ pageSize: 15, hideOnSinglePage: true }}
            columns={[
              {
                title: t('Source'),
                dataIndex: 'badgeLabel',
                width: 175,
                render: (label: string, rec: GroupedIssueRow) => (
                  <Space size={4}>
                    <Tag color={rec.badgeColor}>{t(label)}</Tag>
                    {rec.occurrences > 1 ? <Badge count={`×${rec.occurrences}`} color="#cf1322" /> : null}
                  </Space>
                ),
              },
              {
                title: t('Time'),
                dataIndex: 'timestamp',
                width: 175,
                render: (ts: string) => (ts ? new Date(ts).toLocaleString() : '-'),
              },
              {
                title: t('Process / Queue'),
                dataIndex: 'target',
                width: 220,
                ellipsis: true,
              },
              {
                title: t('Error Summary'),
                dataIndex: 'summary',
                ellipsis: true,
                render: (text: string) => (
                  <Typography.Text
                    type="danger"
                    style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {text}
                  </Typography.Text>
                ),
              },
              {
                title: t('Machine / Robot'),
                dataIndex: 'machine',
                width: 150,
                ellipsis: true,
              },
              {
                title: t('Actions'),
                width: 96,
                render: (_: unknown, rec: GroupedIssueRow) => (
                  <Button
                    size="small"
                    type="link"
                    aria-label={`${t('Trace')} ${rec.target}`}
                    onClick={() => setTracingTarget({ label: rec.target, target: rec.traceTarget })}
                  >
                    {t('Trace')}
                  </Button>
                ),
              },
            ]}
          />
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <Space>
                <CheckCircleOutlined style={{ color: '#52c41a' }} aria-hidden="true" />
                <span>{t('No recent issues detected in this window')}</span>
              </Space>
            }
          />
        )}
      </Card>

      {/* Realtime Webhook Events Feed (local NocoBase DB, instant) */}
      {recentWebhooks.length > 0 && (
        <Card
          title={
            <Space>
              <BellOutlined aria-hidden="true" />
              <span>{t('Realtime Webhook Events')}</span>
              <Badge count={recentWebhooks.length} color="#1677ff" />
            </Space>
          }
          size="small"
          style={{ marginTop: 16 }}
          extra={
            <Button
              size="small"
              type="link"
              onClick={() => navigateToTab('admin', { adminTab: 'alerts', alertSubTab: 'webhooks' })}
            >
              {t('View all webhooks')}
            </Button>
          }
        >
          <Table
            dataSource={recentWebhooks}
            rowKey="id"
            size="small"
            pagination={false}
            columns={[
              {
                title: t('Event'),
                dataIndex: 'eventType',
                width: 210,
                render: (eventType: string, rec: UiPathRow) => {
                  const info = extractWebhookSummary(rec);
                  return <Tag color={info.isFailure ? 'red' : 'blue'}>{eventType || '-'}</Tag>;
                },
              },
              {
                title: t('Time'),
                dataIndex: 'createdAt',
                width: 175,
                render: (ts: string) => (ts ? new Date(ts).toLocaleString() : '-'),
              },
              {
                title: t('Process / Queue'),
                width: 200,
                ellipsis: true,
                render: (_: unknown, rec: UiPathRow) => extractWebhookSummary(rec).target,
              },
              {
                title: t('Error Summary'),
                ellipsis: true,
                render: (_: unknown, rec: UiPathRow) => {
                  const info = extractWebhookSummary(rec);
                  return (
                    <Typography.Text
                      type={info.isFailure ? 'danger' : undefined}
                      style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {info.summary}
                    </Typography.Text>
                  );
                },
              },
              {
                title: t('Actions'),
                width: 96,
                render: (_: unknown, rec: UiPathRow) => {
                  const info = extractWebhookSummary(rec);
                  return info.traceTarget ? (
                    <Button
                      size="small"
                      type="link"
                      aria-label={`${t('Trace')} ${info.target}`}
                      onClick={() =>
                        info.traceTarget && setTracingTarget({ label: info.target, target: info.traceTarget })
                      }
                    >
                      {t('Trace')}
                    </Button>
                  ) : (
                    '-'
                  );
                },
              },
            ]}
          />
        </Card>
      )}

      {/* Compact Robot Sessions Breakdown */}
      {sessionsStats && (
        <Card title={t('Robot Sessions')} size="small" style={{ marginTop: 16 }}>
          <Row gutter={16}>
            <Col xs={12} sm={6}>
              <Statistic
                title={t('Available')}
                value={sessionsStats.Available ?? '-'}
                valueStyle={{ color: '#389e0d' }}
              />
            </Col>
            <Col xs={12} sm={6}>
              <Statistic title={t('Busy')} value={sessionsStats.Busy ?? '-'} valueStyle={{ color: '#1677ff' }} />
            </Col>
            <Col xs={12} sm={6}>
              <Statistic
                title={t('Disconnected')}
                value={sessionsStats.Disconnected ?? '-'}
                valueStyle={{ color: toNumber(sessionsStats.Disconnected, 0) > 0 ? '#cf1322' : undefined }}
              />
            </Col>
            <Col xs={12} sm={6}>
              <Statistic
                title={t('Unresponsive')}
                value={sessionsStats.Unresponsive ?? '-'}
                valueStyle={{ color: toNumber(sessionsStats.Unresponsive, 0) > 0 ? '#d46b08' : undefined }}
              />
            </Col>
          </Row>
        </Card>
      )}

      <Drawer
        title={tracingTarget ? `${t('Execution Trace')} — ${tracingTarget.label}` : t('Execution Trace')}
        open={Boolean(tracingTarget)}
        onClose={() => setTracingTarget(null)}
        width={920}
      >
        {tracingTarget ? (
          <CorrelationTracePanel
            target={tracingTarget.target as React.ComponentProps<typeof CorrelationTracePanel>['target']}
            instanceId={instanceId}
            folderId={folderId}
            folderKey={folderKey}
            folderPath={folderPath}
            folderReady={folderReady}
            onCloseDrawer={() => setTracingTarget(null)}
          />
        ) : null}
      </Drawer>
    </div>
  );
};
