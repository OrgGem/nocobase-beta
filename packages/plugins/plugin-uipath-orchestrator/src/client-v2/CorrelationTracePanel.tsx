/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { traceLogFields } from '../shared/traceLogFields';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Descriptions,
  Empty,
  Input,
  Segmented,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd';
import { CheckOutlined, CopyOutlined, ExportOutlined, FileSearchOutlined, RightOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { useCurrentInstance } from './context/InstanceContext';
import { namespace } from './locale';
import { formatDuration } from './utils/odataFilters';
import {
  buildBugReportMarkdown,
  copyTextToClipboard,
  extractRootCauseSummary,
  formatTargetLabel,
  isErrorLevel,
  isWarnOrHigher,
  parseRawLogJson,
  type UiPathRecord,
} from './utils/traceUtils';

type CorrelationConfidence = 'high' | 'medium' | 'low';
type TraceLogFilter = 'all' | 'errors' | 'warnPlus';

type Candidate = {
  record: UiPathRecord;
  confidence: CorrelationConfidence;
  reason: string;
};

type TraceTarget =
  | { kind: 'queueItem'; id: string | number; label?: string }
  | { kind: 'job'; id?: string | number; jobKey?: string; label?: string }
  | { kind: 'log'; log: UiPathRecord; label?: string };

type ProcessingAttempt = {
  record: UiPathRecord;
  jobKey?: string;
  jobId?: number;
  window?: { start: string; end: string };
};

type TraceData = {
  queueItem?: UiPathRecord;
  job?: UiPathRecord | null;
  log?: UiPathRecord;
  jobs?: Candidate[];
  queueItems?: Candidate[];
  logs?: UiPathRecord[];
  contextLogs?: UiPathRecord[];
  nearbyLogs?: UiPathRecord[];
  processingAttempts?: ProcessingAttempt[];
  processingWindow?: { start: string; end: string; bufferSeconds?: number } | null;
  runtimeWindow?: { start: string; end: string } | null;
  limits?: Record<string, { returned: number; limit: number; truncated: boolean; failed?: boolean }>;
  diagnostics?: string[];
};

export interface CorrelationTracePanelProps {
  target: TraceTarget;
  instanceId?: string | number | null;
  folderId?: string | number | null;
  folderKey?: string | null;
  folderPath?: string | null;
  folderReady: boolean;
  onCloseDrawer?: () => void;
}

const LOG_LEVEL_COLORS: Record<string, string> = {
  Fatal: 'magenta',
  Error: 'red',
  Warn: 'orange',
  Info: 'blue',
  Trace: 'default',
};

const STATE_COLORS: Record<string, string> = {
  Faulted: 'red',
  Failed: 'red',
  Stopped: 'orange',
  Abandoned: 'gold',
  Retried: 'orange',
  Running: 'blue',
  InProgress: 'processing',
  Successful: 'green',
};

function unwrapActionResponse(response: unknown): TraceData {
  let current = response;
  for (let depth = 0; depth < 3 && current && typeof current === 'object'; depth += 1) {
    const record = current as UiPathRecord;
    if ('data' in record && record.data !== undefined) {
      current = record.data;
      continue;
    }
    if ('body' in record && record.body !== undefined) {
      current = record.body;
      continue;
    }
    break;
  }
  return (current && typeof current === 'object' ? current : {}) as TraceData;
}

function translate(app: ReturnType<typeof useApp>, key: string): string {
  return app.i18n.t(key, { ns: [namespace, 'client'] }) as string;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function getId(record: UiPathRecord): string | number | undefined {
  const id = record.Id;
  return typeof id === 'string' || typeof id === 'number' ? id : undefined;
}

function formatTime(value: unknown): string {
  return typeof value === 'string' && value ? new Date(value).toLocaleString() : '-';
}

function confidenceTag(confidence: CorrelationConfidence, t: (key: string) => string) {
  const definition = {
    high: { color: 'green', label: t('Confirmed') },
    medium: { color: 'blue', label: t('Likely') },
    low: { color: 'gold', label: t('Possible') },
  }[confidence];
  return <Tag color={definition.color}>{definition.label}</Tag>;
}

function targetParams(target: TraceTarget): { action: string; params: UiPathRecord } {
  if (target.kind === 'queueItem') return { action: 'fromQueueItem', params: { queueItemId: target.id } };
  if (target.kind === 'job') return { action: 'fromJob', params: { jobId: target.id, jobKey: target.jobKey } };
  const log = target.log;
  return {
    action: 'fromLog',
    params: {
      logId: getId(log),
      timeStamp: typeof log.TimeStamp === 'string' ? log.TimeStamp : undefined,
      jobKey: typeof log.JobKey === 'string' ? log.JobKey : undefined,
      ...traceLogFields(log),
    },
  };
}

function renderExpandedLogDetail(record: UiPathRecord, t: (key: string) => string) {
  const rawJson = parseRawLogJson(record);
  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Descriptions size="small" column={2} bordered>
        <Descriptions.Item label={t('Process')}>{String(record.ProcessName || '-')}</Descriptions.Item>
        <Descriptions.Item label={t('Robot')}>{String(record.RobotName || '-')}</Descriptions.Item>
        <Descriptions.Item label={t('Machine')}>
          {String(record.HostMachineName || record.MachineName || '-')}
        </Descriptions.Item>
        <Descriptions.Item label={t('Job Key')}>{String(record.JobKey || '-')}</Descriptions.Item>
      </Descriptions>
      <div>
        <Typography.Text strong>{t('Message')}</Typography.Text>
        <pre
          style={{
            marginTop: 4,
            marginBottom: 0,
            padding: 8,
            background: isErrorLevel(record.Level) ? '#fff2f0' : '#fafafa',
            border: '1px solid #f0f0f0',
            borderRadius: 4,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: 220,
            overflow: 'auto',
            fontSize: 12,
          }}
        >
          {String(record.Message || '-')}
        </pre>
      </div>
      {rawJson ? (
        <div>
          <Typography.Text strong>{t('Raw Message JSON')}</Typography.Text>
          <pre
            style={{
              marginTop: 4,
              marginBottom: 0,
              padding: 8,
              background: '#fafafa',
              border: '1px solid #f0f0f0',
              borderRadius: 4,
              maxHeight: 240,
              overflow: 'auto',
              fontSize: 12,
            }}
          >
            {JSON.stringify(rawJson, null, 2)}
          </pre>
        </div>
      ) : null}
    </Space>
  );
}

export const CorrelationTracePanel: React.FC<CorrelationTracePanelProps> = ({
  target,
  instanceId,
  folderId,
  folderKey,
  folderPath,
  folderReady,
  onCloseDrawer,
}) => {
  const app = useApp();
  const api = app.apiClient;
  const { navigateToTab } = useCurrentInstance();
  const t = (key: string) => translate(app, key);
  const [currentTarget, setCurrentTarget] = useState<TraceTarget>(target);
  const [history, setHistory] = useState<Array<{ target: TraceTarget; label: string }>>([]);
  const [data, setData] = useState<TraceData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [logLevelFilter, setLogLevelFilter] = useState<TraceLogFilter>('all');
  const [logSearch, setLogSearch] = useState('');
  const [selectedAttemptIdx, setSelectedAttemptIdx] = useState<number | 'all'>('all');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [copyStatusText, setCopyStatusText] = useState('');
  const copyTimerRef = useRef<number | null>(null);
  const lastCopyStatusRef = useRef('');

  useEffect(() => {
    setCurrentTarget(target);
    setHistory([]);
    setLogLevelFilter('all');
    setLogSearch('');
    setSelectedAttemptIdx('all');
  }, [target]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const request = useMemo(() => targetParams(currentTarget), [currentTarget]);

  useEffect(() => {
    if (!instanceId || !folderReady) {
      setData(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    api
      .request({
        url: `uipathCorrelations:${request.action}`,
        params: { instanceId, folderId, folderKey, folderPath, ...request.params },
      })
      .then((response: unknown) => {
        if (active) setData(unwrapActionResponse(response));
      })
      .catch((nextError: unknown) => {
        if (active) setError(nextError instanceof Error ? nextError : new Error(String(nextError)));
      })
      .finally(() => {
        if (active) setLoading(false);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, folderId, folderKey, folderPath, folderReady, instanceId, request]);

  const currentLabel = useMemo(() => formatTargetLabel(currentTarget, data), [currentTarget, data]);
  const rootCause = useMemo(() => extractRootCauseSummary(data, currentTarget), [data, currentTarget]);

  const logs = useMemo(() => asArray<UiPathRecord>(data?.logs), [data?.logs]);
  const contextLogs = useMemo(
    () => asArray<UiPathRecord>(data?.contextLogs?.length ? data.contextLogs : data?.nearbyLogs),
    [data?.contextLogs, data?.nearbyLogs],
  );
  const attempts = useMemo(() => asArray<ProcessingAttempt>(data?.processingAttempts), [data?.processingAttempts]);

  const filteredStrictLogs = useMemo(() => {
    const query = logSearch.trim().toLowerCase();
    const attempt = typeof selectedAttemptIdx === 'number' ? attempts[selectedAttemptIdx] : undefined;
    const attemptStartMs = attempt?.window?.start ? Date.parse(attempt.window.start) : Number.NaN;
    const attemptEndMs = attempt?.window?.end ? Date.parse(attempt.window.end) : Number.NaN;

    return logs.filter((row) => {
      if (logLevelFilter === 'errors' && !isErrorLevel(row.Level)) return false;
      if (logLevelFilter === 'warnPlus' && !isWarnOrHigher(row.Level)) return false;
      if (attempt) {
        if (attempt.jobKey && row.JobKey && String(row.JobKey) !== attempt.jobKey) return false;
        const tsMs = typeof row.TimeStamp === 'string' ? Date.parse(row.TimeStamp) : Number.NaN;
        if (!Number.isNaN(attemptStartMs) && !Number.isNaN(tsMs) && tsMs < attemptStartMs) return false;
        if (!Number.isNaN(attemptEndMs) && !Number.isNaN(tsMs) && tsMs > attemptEndMs) return false;
      }
      if (query) {
        const hay = `${String(row.Message || '')} ${String(row.ProcessName || '')} ${String(
          row.RawMessage || '',
        )}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [attempts, logLevelFilter, logSearch, logs, selectedAttemptIdx]);

  const errorLogCount = useMemo(() => logs.filter((row) => isErrorLevel(row.Level)).length, [logs]);
  const warnPlusCount = useMemo(() => logs.filter((row) => isWarnOrHigher(row.Level)).length, [logs]);

  const trace = (nextTarget: TraceTarget) => {
    setHistory((current) => [...current, { target: currentTarget, label: currentLabel }]);
    setCurrentTarget(nextTarget);
    setLogLevelFilter('all');
    setLogSearch('');
    setSelectedAttemptIdx('all');
  };

  const jumpHistory = (index: number) => {
    const entry = history[index];
    if (!entry) return;
    setHistory((current) => current.slice(0, index));
    setCurrentTarget(entry.target);
    setLogLevelFilter('all');
    setLogSearch('');
    setSelectedAttemptIdx('all');
  };

  const handleCopyBugReport = async () => {
    if (!data) return;
    const markdown = buildBugReportMarkdown({
      target: currentTarget,
      data,
      folderPath,
      rootCause,
    });
    const ok = await copyTextToClipboard(markdown);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    let nextMessage = ok ? t('Copied') : t('Copy failed');
    if (nextMessage === lastCopyStatusRef.current) {
      nextMessage += '\u00A0';
    }
    lastCopyStatusRef.current = nextMessage;
    setCopyState(ok ? 'copied' : 'failed');
    setCopyStatusText(nextMessage);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      setCopyStatusText('');
    }, 2200);
  };

  const primaryJob = data?.job || data?.jobs?.[0]?.record || null;
  const primaryQueue = data?.queueItem || data?.queueItems?.[0]?.record || null;
  const primaryJobKey =
    (typeof primaryJob?.Key === 'string' && primaryJob.Key) ||
    (currentTarget.kind === 'job' && currentTarget.jobKey) ||
    (currentTarget.kind === 'log' && typeof currentTarget.log.JobKey === 'string' && currentTarget.log.JobKey) ||
    undefined;

  const handleOpenInLogs = () => {
    if (primaryJobKey) {
      navigateToTab('logs', { logJobKey: primaryJobKey, logQuickFilter: 'all' });
    } else if (primaryQueue?.Reference || primaryQueue?.Id !== undefined) {
      navigateToTab('logs', { logQueueItem: String(primaryQueue.Reference || primaryQueue.Id) });
    }
    onCloseDrawer?.();
  };

  if (loading) {
    return (
      <div style={{ padding: 24, textAlign: 'center' }}>
        <Spin size="large" />
      </div>
    );
  }
  if (error) return <Alert type="error" showIcon message={t('Failed to load trace')} description={error.message} />;
  if (!data) return <Empty description={t('No trace data')} />;

  const limits = Object.values(data.limits || {}).filter((limit) => limit.truncated);
  const traceWindow = data.processingWindow || data.runtimeWindow;
  const candidateColumns = (kind: 'job' | 'queue') => [
    {
      title: t('Match'),
      width: 105,
      render: (_: unknown, candidate: Candidate) => confidenceTag(candidate.confidence, t),
    },
    {
      title: kind === 'job' ? t('Job') : t('Queue Item'),
      render: (_: unknown, candidate: Candidate) => {
        const record = candidate.record;
        const label = String(
          kind === 'job' ? record.ReleaseName || record.Key || record.Id : record.Reference || record.Key || record.Id,
        );
        const stateOrStatus = String(kind === 'job' ? record.State || '' : record.Status || '');
        return (
          <Space size={6}>
            <span>{label}</span>
            {stateOrStatus ? <Tag color={STATE_COLORS[stateOrStatus]}>{stateOrStatus}</Tag> : null}
          </Space>
        );
      },
    },
    {
      title: t('Reason'),
      dataIndex: 'reason',
      render: (reason: string) => <Typography.Text type="secondary">{t(reason)}</Typography.Text>,
    },
    {
      title: t('Actions'),
      width: 115,
      render: (_: unknown, candidate: Candidate) => {
        const record = candidate.record;
        const id = getId(record);
        if (kind === 'job') {
          return (
            <Button
              size="small"
              disabled={id === undefined && typeof record.Key !== 'string'}
              onClick={() =>
                trace({ kind: 'job', id, jobKey: typeof record.Key === 'string' ? record.Key : undefined })
              }
            >
              {t('Trace Job')}
            </Button>
          );
        }
        return (
          <Button
            size="small"
            disabled={id === undefined}
            onClick={() => id !== undefined && trace({ kind: 'queueItem', id })}
          >
            {t('Trace Queue')}
          </Button>
        );
      },
    },
  ];

  const logColumns = [
    { title: t('Time'), dataIndex: 'TimeStamp', width: 165, render: formatTime },
    {
      title: t('Level'),
      dataIndex: 'Level',
      width: 82,
      render: (level: string) => <Tag color={LOG_LEVEL_COLORS[level] || 'default'}>{level}</Tag>,
    },
    {
      title: t('Message'),
      dataIndex: 'Message',
      ellipsis: true,
      render: (msg: string, record: UiPathRecord) => (
        <Typography.Text
          type={isErrorLevel(record.Level) ? 'danger' : undefined}
          style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        >
          {msg || '-'}
        </Typography.Text>
      ),
    },
    {
      title: t('Actions'),
      width: 100,
      render: (_: unknown, record: UiPathRecord) => (
        <Button size="small" disabled={getId(record) === undefined} onClick={() => trace({ kind: 'log', log: record })}>
          {t('Trace Log')}
        </Button>
      ),
    },
  ];

  const payloadItems: Array<{ key: string; label: string; children: React.ReactNode }> = [];
  if (data.queueItem?.SpecificContent || data.queueItem?.ProcessingException) {
    payloadItems.push({
      key: 'queue-payload',
      label: t('Queue Payload & Exception'),
      children: (
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          {data.queueItem.ProcessingException ? (
            <div>
              <Typography.Text strong type="danger">
                {t('Exception')}
              </Typography.Text>
              <pre
                style={{
                  marginTop: 4,
                  padding: 8,
                  background: '#fff2f0',
                  borderRadius: 4,
                  fontSize: 12,
                  maxHeight: 200,
                  overflow: 'auto',
                }}
              >
                {JSON.stringify(data.queueItem.ProcessingException, null, 2)}
              </pre>
            </div>
          ) : null}
          {data.queueItem.SpecificContent ? (
            <div>
              <Typography.Text strong>{t('Specific Content')}</Typography.Text>
              <pre
                style={{
                  marginTop: 4,
                  padding: 8,
                  background: '#fafafa',
                  borderRadius: 4,
                  fontSize: 12,
                  maxHeight: 200,
                  overflow: 'auto',
                }}
              >
                {JSON.stringify(data.queueItem.SpecificContent, null, 2)}
              </pre>
            </div>
          ) : null}
        </Space>
      ),
    });
  }
  if (data.job?.InputArguments || data.job?.OutputArguments) {
    payloadItems.push({
      key: 'job-args',
      label: t('Job Input / Output Arguments'),
      children: (
        <Descriptions column={1} bordered size="small">
          <Descriptions.Item label={t('Input Args')}>
            <pre style={{ maxHeight: 160, overflow: 'auto', fontSize: 12, margin: 0 }}>
              {String(data.job.InputArguments || '-')}
            </pre>
          </Descriptions.Item>
          <Descriptions.Item label={t('Output Args')}>
            <pre style={{ maxHeight: 160, overflow: 'auto', fontSize: 12, margin: 0 }}>
              {String(data.job.OutputArguments || '-')}
            </pre>
          </Descriptions.Item>
        </Descriptions>
      ),
    });
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {/* Breadcrumb Trail + Action Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <nav aria-label={t('Trace Trail')}>
          <ol
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              listStyle: 'none',
              margin: 0,
              padding: 0,
            }}
          >
            {history.map((item, idx) => (
              <li key={`${item.label}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Button type="link" size="small" style={{ padding: 0 }} onClick={() => jumpHistory(idx)}>
                  {item.label}
                </Button>
                <RightOutlined style={{ fontSize: 10, color: '#999' }} aria-hidden="true" />
              </li>
            ))}
            <li aria-current="location">
              <Typography.Text strong>{currentLabel}</Typography.Text>
            </li>
          </ol>
        </nav>

        <Space size="small" wrap>
          {(primaryJobKey || primaryQueue) && (
            <Button size="small" icon={<ExportOutlined aria-hidden="true" />} onClick={handleOpenInLogs}>
              {t('Open in Logs')}
            </Button>
          )}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Button
              size="small"
              icon={copyState === 'copied' ? <CheckOutlined aria-hidden="true" /> : <CopyOutlined aria-hidden="true" />}
              onClick={handleCopyBugReport}
            >
              {t('Copy Bug Report')}
            </Button>
            <span
              role="status"
              style={{
                fontSize: 12,
                color: copyState === 'failed' ? '#cf1322' : '#389e0d',
                opacity: copyStatusText ? 1 : 0,
                transition: 'opacity 150ms',
              }}
            >
              {copyStatusText}
            </span>
          </span>
        </Space>
      </div>

      {/* Pinned Root Cause Summary Banner */}
      {rootCause ? (
        <Alert
          type={rootCause.severity}
          showIcon
          message={rootCause.headline}
          description={
            rootCause.detail ? (
              <pre
                style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  maxHeight: 140,
                  overflow: 'auto',
                  fontSize: 12,
                }}
              >
                {rootCause.detail}
              </pre>
            ) : undefined
          }
          action={
            errorLogCount > 0 && currentTarget.kind !== 'log' ? (
              <Button size="small" danger onClick={() => setLogLevelFilter('errors')}>
                {t('Show Errors')} ({errorLogCount})
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {/* Visual Execution Chain Strip */}
      {(primaryJob || primaryQueue || traceWindow) && (
        <Card size="small" styles={{ body: { padding: '10px 12px' } }}>
          <Space wrap size="small" align="center">
            {primaryJob ? (
              <Button
                size="small"
                type={currentTarget.kind === 'job' ? 'primary' : 'default'}
                onClick={() =>
                  currentTarget.kind !== 'job' &&
                  trace({
                    kind: 'job',
                    id: getId(primaryJob),
                    jobKey: typeof primaryJob.Key === 'string' ? primaryJob.Key : undefined,
                  })
                }
              >
                <Space size={4}>
                  <span>{String(primaryJob.ReleaseName || primaryJob.Key || primaryJob.Id)}</span>
                  {primaryJob.State ? (
                    <Tag color={STATE_COLORS[String(primaryJob.State)]} style={{ marginInlineEnd: 0 }}>
                      {String(primaryJob.State)}
                    </Tag>
                  ) : null}
                  {primaryJob.StartTime ? (
                    <span>
                      ·{' '}
                      {formatDuration(
                        String(primaryJob.StartTime),
                        typeof primaryJob.EndTime === 'string' ? primaryJob.EndTime : undefined,
                        primaryJob.State === 'Running',
                      )}
                    </span>
                  ) : null}
                </Space>
              </Button>
            ) : null}
            {primaryJob && primaryQueue ? (
              <RightOutlined style={{ fontSize: 11, color: '#999' }} aria-hidden="true" />
            ) : null}
            {primaryQueue ? (
              <Button
                size="small"
                type={currentTarget.kind === 'queueItem' ? 'primary' : 'default'}
                onClick={() => {
                  const id = getId(primaryQueue);
                  if (currentTarget.kind !== 'queueItem' && id !== undefined) {
                    trace({ kind: 'queueItem', id });
                  }
                }}
              >
                <Space size={4}>
                  <span>{String(primaryQueue.Reference || `Queue #${String(primaryQueue.Id ?? '')}`)}</span>
                  {primaryQueue.Status ? (
                    <Tag color={STATE_COLORS[String(primaryQueue.Status)]} style={{ marginInlineEnd: 0 }}>
                      {String(primaryQueue.Status)}
                    </Tag>
                  ) : null}
                </Space>
              </Button>
            ) : null}
            {(primaryJob || primaryQueue) && logs.length > 0 ? (
              <RightOutlined style={{ fontSize: 11, color: '#999' }} aria-hidden="true" />
            ) : null}
            {logs.length > 0 ? (
              <Tag color={errorLogCount > 0 ? 'red' : 'blue'}>
                <FileSearchOutlined aria-hidden="true" /> {logs.length} {t('Logs')}
                {errorLogCount > 0 ? ` · ${errorLogCount} ${t('Errors')}` : ''}
              </Tag>
            ) : null}
            {traceWindow ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {formatTime(traceWindow.start)} – {formatTime(traceWindow.end)}
              </Typography.Text>
            ) : null}
          </Space>
        </Card>
      )}

      {data.diagnostics?.map((diagnostic) => (
        <Alert key={diagnostic} type="warning" showIcon message={t(diagnostic)} />
      ))}
      {Object.values(data.limits || {}).some((status) => status.failed) && (
        <Alert type="warning" showIcon message={t('Some trace queries failed. Results may be incomplete.')} />
      )}
      {limits.length ? (
        <Alert
          type="warning"
          showIcon
          message={t('Results limited')}
          description={limits.map((limit) => `${limit.returned}/${limit.limit}`).join(', ')}
        />
      ) : null}

      {/* Interactive Processing Attempts Filter */}
      {attempts.length ? (
        <Card size="small" title={t('Processing Attempts')} styles={{ body: { padding: '8px 12px' } }}>
          <Space wrap size="small">
            <Button
              size="small"
              type={selectedAttemptIdx === 'all' ? 'primary' : 'default'}
              onClick={() => setSelectedAttemptIdx('all')}
            >
              {t('All Attempts')} ({attempts.length})
            </Button>
            {attempts.map((attempt, index) => (
              <Button
                key={`${attempt.jobId || attempt.jobKey || index}`}
                size="small"
                type={selectedAttemptIdx === index ? 'primary' : 'default'}
                onClick={() => setSelectedAttemptIdx(index)}
              >
                {`${t('Attempt')} ${index + 1}`} {attempt.window ? `(${formatTime(attempt.window.start)})` : ''}
              </Button>
            ))}
          </Space>
        </Card>
      ) : null}

      {data.jobs?.length ? (
        <Table
          size="small"
          rowKey={(candidate) => String(getId(candidate.record) || candidate.record.Key)}
          columns={candidateColumns('job')}
          dataSource={data.jobs}
          pagination={false}
        />
      ) : null}
      {data.queueItems?.length ? (
        <Table
          size="small"
          rowKey={(candidate) => String(getId(candidate.record) || candidate.record.Key)}
          columns={candidateColumns('queue')}
          dataSource={data.queueItems}
          pagination={false}
        />
      ) : null}

      {currentTarget.kind === 'log' ? (
        <Card size="small" title={t('Selected Log')}>
          {renderExpandedLogDetail(currentTarget.log, t)}
        </Card>
      ) : (
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              marginBottom: 8,
            }}
          >
            <Typography.Title level={5} style={{ margin: 0 }}>
              {t('Strict Execution Logs')}
            </Typography.Title>
            <Space size="small" wrap>
              <Segmented
                aria-label={t('Filter trace logs by level')}
                size="small"
                value={logLevelFilter}
                onChange={(val) => setLogLevelFilter(val as TraceLogFilter)}
                options={[
                  { label: `${t('All')} (${logs.length})`, value: 'all' },
                  { label: `${t('Errors only')} (${errorLogCount})`, value: 'errors' },
                  { label: `${t('Warn+')} (${warnPlusCount})`, value: 'warnPlus' },
                ]}
              />
              <Input.Search
                aria-label={t('Search in trace logs')}
                size="small"
                placeholder={t('Search in trace...')}
                value={logSearch}
                onChange={(event) => setLogSearch(event.target.value)}
                allowClear
                style={{ width: 200 }}
              />
            </Space>
          </div>
          {filteredStrictLogs.length ? (
            <Table
              size="small"
              rowKey={(record) => String(getId(record) || `${record.TimeStamp}-${record.Message}`)}
              columns={logColumns}
              dataSource={filteredStrictLogs}
              expandable={{
                expandedRowRender: (record) => renderExpandedLogDetail(record, t),
              }}
              pagination={{ pageSize: 20, hideOnSinglePage: true }}
              scroll={{ y: 340 }}
            />
          ) : (
            <Empty description={t('No logs found for this transaction window')} />
          )}
        </div>
      )}

      {payloadItems.length > 0 ? <Collapse size="small" items={payloadItems} /> : null}

      {contextLogs.length ? (
        <Collapse
          size="small"
          items={[
            {
              key: 'context',
              label: `${t('Context Logs')} (${contextLogs.length})`,
              children: (
                <Table
                  size="small"
                  rowKey={(record) => String(getId(record) || `${record.TimeStamp}-${record.Message}`)}
                  columns={logColumns}
                  dataSource={contextLogs}
                  expandable={{
                    expandedRowRender: (record) => renderExpandedLogDetail(record, t),
                  }}
                  pagination={{ pageSize: 20, hideOnSinglePage: true }}
                  scroll={{ y: 260 }}
                />
              ),
            },
          ]}
        />
      ) : null}
    </Space>
  );
};
