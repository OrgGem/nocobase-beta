// SPDX-License-Identifier: Apache-2.0

import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  Card,
  Row,
  Col,
  Statistic,
  Tag,
  Button,
  Alert,
  Select,
  Space,
  Typography,
  Segmented,
  Empty,
  Spin,
  Tooltip,
  message,
} from 'antd';
import {
  ReloadOutlined,
  HeartOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  QuestionCircleOutlined,
  CloudSyncOutlined,
  DesktopOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { isAbortError, runN8nSequentialRequest, useN8nAutoRefresh, useN8nRequest } from '../hooks/useN8nRequest';
import { useCurrentInstance } from '../context/InstanceContext';
import { useT } from '../locale';
import { formatDuration, formatVersionLabel, getApiErrorMessage, unwrapListPayload } from './utils';

interface Snapshot {
  timestamp: string;
  healthStatus?: string;
  healthLatency?: number;
  previewStatus?: string;
  previewLatency?: number;
  heapUsed?: number;
  heapTotal?: number;
  memoryRss?: number;
  externalMemory?: number;
  eventLoopLag?: number;
  eventLoopP99?: number;
  activeHandles?: number;
  openFds?: number;
  cpu?: number;
  cpuRate?: number;
  queueWaiting?: number;
  queueActive?: number;
  queueCompleted?: number;
  queueFailed?: number;
  queueThroughput?: number;
  queueFailRate?: number;
  activeWorkflows?: number;
  workflowExecCount?: number;
  workflowExecFailedCount?: number;
  workflowExecRate?: number;
  workflowFailRate?: number;
  httpRequestsTotal?: number;
  httpErrorsTotal?: number;
  httpRequestRate?: number;
  httpErrorRate?: number;
  aiToolCallsTotal?: number;
  aiTokensTotal?: number;
  aiCostUsdTotal?: number;
  aiActiveRuns?: number;
}

const HEALTH_MAP: Record<string, { color: string; icon: React.ReactNode }> = {
  healthy: { color: 'success', icon: <CheckCircleOutlined /> },
  unhealthy: { color: 'error', icon: <CloseCircleOutlined /> },
  unknown: { color: 'default', icon: <QuestionCircleOutlined /> },
};

const formatMB = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;
const formatMs = (sec: number) => `${(sec * 1000).toFixed(1)} ms`;
const formatPerMin = (perSec: number) => `${(Number(perSec || 0) * 60).toFixed(1)}`;
const formatTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function LineChart({
  title,
  series,
  snapshots,
  formatVal,
  height = 170,
}: {
  title: string;
  series: { key: keyof Snapshot; label: string; color: string }[];
  snapshots: Snapshot[];
  formatVal: (v: number) => string;
  height?: number;
}) {
  const t = useT();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (snapshots.length === 0) {
    return (
      <Card size="small" title={title}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No history data')} />
      </Card>
    );
  }

  const w = 520;
  const h = height;
  const pad = { top: 14, right: 16, bottom: 16, left: 48 };
  const pw = w - pad.left - pad.right;
  const ph = h - pad.top - pad.bottom;

  let maxVal = 0;
  for (const s of snapshots) {
    for (const sr of series) {
      const v = Number(s[sr.key]) || 0;
      if (v > maxVal) maxVal = v;
    }
  }
  maxVal = maxVal * 1.15 || 1;

  const toX = (i: number) => pad.left + (snapshots.length > 1 ? (i / (snapshots.length - 1)) * pw : pw / 2);
  const toY = (v: number) => pad.top + ph - (v / maxVal) * ph;

  const firstTime = formatTime(snapshots[0].timestamp);
  const midTime = snapshots.length > 2 ? formatTime(snapshots[Math.floor(snapshots.length / 2)].timestamp) : '';
  const lastTime = snapshots.length > 1 ? formatTime(snapshots[snapshots.length - 1].timestamp) : '';

  const hoveredSnap = hoverIdx !== null && snapshots[hoverIdx] ? snapshots[hoverIdx] : null;

  return (
    <Card
      size="small"
      title={title}
      extra={
        <Space size={10} wrap>
          {series.map((s) => {
            const latest = Number(snapshots[snapshots.length - 1]?.[s.key]) || 0;
            return (
              <span key={String(s.key)} style={{ fontSize: 12 }}>
                <span
                  style={{
                    display: 'inline-block',
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: s.color,
                    marginRight: 4,
                  }}
                />
                {s.label}: <strong>{formatVal(latest)}</strong>
              </span>
            );
          })}
        </Space>
      }
    >
      <div style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
          {[0, 0.5, 1].map((f) => {
            const y = pad.top + ph * (1 - f);
            return (
              <g key={f}>
                <line x1={pad.left} y1={y} x2={w - pad.right} y2={y} stroke="#f0f0f0" strokeDasharray="3,3" />
                <text x={pad.left - 6} y={y + 3} textAnchor="end" fontSize="10" fill="#8c8c8c">
                  {formatVal(maxVal * f)}
                </text>
              </g>
            );
          })}
          {series.map((sr) => {
            const pts = snapshots.map((s, i) => `${toX(i)},${toY(Number(s[sr.key]) || 0)}`).join(' ');
            const last = snapshots[snapshots.length - 1];
            return (
              <g key={String(sr.key)}>
                {snapshots.length > 1 && <polyline fill="none" stroke={sr.color} strokeWidth="2" points={pts} />}
                <circle cx={toX(snapshots.length - 1)} cy={toY(Number(last[sr.key]) || 0)} r="3.5" fill={sr.color} />
              </g>
            );
          })}
          {snapshots.map((s, i) => {
            const cx = toX(i);
            return (
              <Tooltip
                key={`${s.timestamp}-${i}`}
                title={`${formatTime(s.timestamp)} — ${series
                  .map((sr) => `${sr.label}: ${formatVal(Number(s[sr.key]) || 0)}`)
                  .join(', ')}`}
              >
                <rect
                  x={cx - Math.max(4, pw / Math.max(snapshots.length * 2, 12))}
                  y={pad.top}
                  width={Math.max(8, pw / Math.max(snapshots.length, 6))}
                  height={ph}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                />
              </Tooltip>
            );
          })}
          {hoveredSnap && hoverIdx !== null && (
            <line
              x1={toX(hoverIdx)}
              y1={pad.top}
              x2={toX(hoverIdx)}
              y2={pad.top + ph}
              stroke="#d9d9d9"
              strokeDasharray="2,2"
            />
          )}
        </svg>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            paddingLeft: 44,
            paddingRight: 12,
            marginTop: 2,
            fontSize: 11,
            color: '#8c8c8c',
          }}
        >
          <span>{firstTime}</span>
          {midTime ? <span>{midTime}</span> : null}
          {lastTime ? <span>{lastTime}</span> : null}
        </div>
      </div>
    </Card>
  );
}

export const MetricsPanel: React.FC<{ active?: boolean; defaultRefreshInterval?: number }> = ({
  active = true,
  defaultRefreshInterval = 0,
}) => {
  const api = useApp().apiClient;
  const { instanceId, currentInstance, refreshInstances, refreshOverview } = useCurrentInstance();
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const [range, setRange] = useState<string>('1h');
  const [refreshInterval, setRefreshInterval] = useState<number>(defaultRefreshInterval);
  const [collecting, setCollecting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const reloadingRef = useRef(false);
  const historyCtrlRef = useRef<AbortController>();

  const {
    data: health,
    loading: healthLoading,
    error: healthError,
    refresh: refreshHealth,
  } = useN8nRequest('n8nMonitoring', 'health', {}, { enabled: active });

  const {
    data: metrics,
    loading: metricsLoading,
    error: metricsError,
    refresh: refreshMetrics,
  } = useN8nRequest('n8nMonitoring', 'metrics', {}, { enabled: active });

  const [history, setHistory] = useState<Snapshot[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const fetchHistory = useCallback(
    async (options: { isReload?: boolean; force?: boolean; resetErrorBudget?: boolean } = {}): Promise<boolean> => {
      historyCtrlRef.current?.abort();
      if (!instanceId) {
        setHistory([]);
        setHistoryError(null);
        return true;
      }
      const ctrl = new AbortController();
      historyCtrlRef.current = ctrl;
      setHistoryLoading(true);
      try {
        const res = await runN8nSequentialRequest(
          api,
          JSON.stringify([instanceId, 'n8nMonitoring', 'metricsHistory', range]),
          (signal) =>
            api.request({
              url: 'n8nMonitoring:metricsHistory',
              params: { instanceId, range },
              signal,
            }),
          {
            signal: ctrl.signal,
            isReload: options.isReload,
            force: options.force,
            resetErrorBudget: options.resetErrorBudget,
            onAttemptStart: () => {
              if (!ctrl.signal.aborted) {
                setHistoryLoading(true);
              }
            },
            onAttemptError: (attemptErr) => {
              if (!ctrl.signal.aborted) {
                setHistoryLoading(false);
                setHistoryError(getApiErrorMessage(attemptErr, tRef.current('Failed to load metrics history')));
              }
            },
          },
        );
        if (!ctrl.signal.aborted) {
          setHistory(unwrapListPayload<Snapshot>(res?.data));
          setHistoryError(null);
        }
        return true;
      } catch (err: unknown) {
        if (!ctrl.signal.aborted && !isAbortError(err)) {
          setHistoryError(getApiErrorMessage(err, tRef.current('Failed to load metrics history')));
          return false;
        }
        return true;
      } finally {
        if (!ctrl.signal.aborted) {
          setHistoryLoading(false);
        }
      }
    },
    [api, instanceId, range],
  );

  useEffect(() => {
    if (!active) {
      historyCtrlRef.current?.abort();
      return undefined;
    }
    fetchHistory();
    return () => {
      historyCtrlRef.current?.abort();
    };
  }, [active, fetchHistory]);

  const runSequentialRefresh = useCallback(
    async (options: { force?: boolean; resetErrorBudget?: boolean } = {}) => {
      if (reloadingRef.current) return;
      reloadingRef.current = true;
      setReloading(true);
      try {
        const healthResult = await refreshHealth(options);
        if (healthResult === undefined) {
          throw new Error('Metrics health reload failed');
        }
        await refreshMetrics(options);
        const historyOk = await fetchHistory({ isReload: true, ...options });
        if (!historyOk) {
          throw new Error('Metrics history reload failed');
        }
        await refreshOverview(options);
      } finally {
        reloadingRef.current = false;
        setReloading(false);
      }
    },
    [refreshHealth, refreshMetrics, fetchHistory, refreshOverview],
  );

  useN8nAutoRefresh(
    active && refreshInterval > 0 && !healthError && !metricsError && !historyError,
    refreshInterval,
    () => runSequentialRefresh({ resetErrorBudget: false }),
  );

  const handleRefresh = useCallback(() => {
    runSequentialRefresh({ resetErrorBudget: true }).catch(() => {
      // Errors are surfaced via Alert banners
    });
  }, [runSequentialRefresh]);

  const handleCollectNow = useCallback(async () => {
    if (!instanceId || collecting) return;
    setCollecting(true);
    try {
      await runN8nSequentialRequest(
        api,
        JSON.stringify([instanceId, 'n8nMonitoring', 'collectNow']),
        (signal) => api.request({ url: 'n8nMonitoring:collectNow', method: 'post', params: { instanceId }, signal }),
        { isReload: true, resetErrorBudget: true, maxErrorAttempts: 1 },
      );
      message.success(tRef.current('Telemetry snapshot collected'));
      await refreshInstances({ force: true, resetErrorBudget: true });
      await runSequentialRefresh({ force: true, resetErrorBudget: true });
    } catch (err: unknown) {
      if (!isAbortError(err)) {
        message.error(getApiErrorMessage(err, tRef.current('Failed to collect snapshot')));
      }
    } finally {
      setCollecting(false);
    }
  }, [api, collecting, instanceId, refreshInstances, runSequentialRefresh]);

  if (!instanceId) {
    return (
      <Alert
        type="info"
        showIcon
        message={t('No n8n instance selected')}
        description={t('Please configure an n8n instance in the Instances tab.')}
      />
    );
  }

  const snap = metrics as Snapshot | null;
  const hStatus = (health as { status?: string } | null)?.status || snap?.healthStatus || 'unknown';
  const hBadge = HEALTH_MAP[hStatus] || HEALTH_MAP.unknown;
  const previewStatus =
    (health as { previewStatus?: string } | null)?.previewStatus ||
    snap?.previewStatus ||
    currentInstance?.lastPreviewStatus ||
    'unconfigured';

  const latestMemory = snap?.heapUsed ?? 0;
  const latestLag = snap?.eventLoopLag ?? 0;
  const latestQueueWaiting = snap?.queueWaiting ?? 0;
  const latestQueueThroughput = snap?.queueThroughput ?? 0;
  const latestExecRate = snap?.workflowExecRate ?? 0;
  const latestHttpRate = snap?.httpRequestRate ?? 0;
  const latestHttpErrRate = snap?.httpErrorRate ?? 0;
  const latestOpenFds = snap?.openFds ?? 0;
  const hasAiTelemetry =
    (snap?.aiTokensTotal ?? 0) > 0 || (snap?.aiToolCallsTotal ?? 0) > 0 || (snap?.aiActiveRuns ?? 0) > 0;

  return (
    <div>
      {(healthError || metricsError || historyError) && (
        <Alert
          type="warning"
          message={t('Could not fetch health status')}
          description={healthError?.message || metricsError?.message || historyError}
          showIcon
          style={{ marginBottom: 16 }}
        />
      )}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 16,
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <Space wrap size={8}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('System Metrics & Telemetry')}
          </Typography.Title>
          {currentInstance?.n8nVersion && (
            <Tag color="purple">n8n {formatVersionLabel(currentInstance.n8nVersion)}</Tag>
          )}
          {currentInstance?.nodeVersion && <Tag>Node {formatVersionLabel(currentInstance.nodeVersion)}</Tag>}
          {currentInstance?.instanceRole && <Tag color="cyan">{currentInstance.instanceRole}</Tag>}
          <Segmented
            size="small"
            value={range}
            onChange={(v) => setRange(String(v))}
            options={[
              { label: t('1 Hour'), value: '1h' },
              { label: t('6 Hours'), value: '6h' },
              { label: t('24 Hours'), value: '24h' },
              { label: t('7 Days'), value: '7d' },
            ]}
          />
        </Space>
        <Space wrap>
          <span style={{ fontSize: 12 }}>{t('Auto Refresh')}:</span>
          <Select
            size="small"
            aria-label={t('Auto Refresh')}
            value={refreshInterval}
            onChange={setRefreshInterval}
            options={[
              { value: 0, label: t('Off') },
              { value: 10, label: '10s' },
              { value: 30, label: '30s' },
              { value: 60, label: '1m' },
              { value: 300, label: '5m' },
            ]}
            style={{ width: 88 }}
          />
          <Button
            size="small"
            type="primary"
            ghost
            icon={<CloudSyncOutlined />}
            loading={collecting}
            onClick={handleCollectNow}
          >
            {t('Collect Now')}
          </Button>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={handleRefresh}
            loading={reloading || healthLoading || metricsLoading || historyLoading}
          >
            {t('Refresh')}
          </Button>
        </Space>
      </div>

      {/* Top KPI Cards */}
      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={6} xl={4}>
          <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
            <Statistic
              title={
                <Space size={4}>
                  <HeartOutlined />
                  <span>{t('API Health')}</span>
                </Space>
              }
              value={hStatus.toUpperCase()}
              valueRender={() => (
                <Space size={6} style={{ marginTop: 2 }}>
                  <Tag icon={hBadge.icon} color={hBadge.color}>
                    {t(hStatus)}
                  </Tag>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {formatDuration((health as { latencyMs?: number } | null)?.latencyMs || snap?.healthLatency || 0)}
                  </Typography.Text>
                </Space>
              )}
            />
          </Card>
        </Col>
        <Col xs={12} md={6} xl={4}>
          <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
            <Statistic
              title={
                <Space size={4}>
                  <DesktopOutlined />
                  <span>{t('Preview Embed')}</span>
                </Space>
              }
              value={previewStatus}
              valueRender={() => (
                <Space size={6} style={{ marginTop: 2 }}>
                  <Tag
                    color={
                      previewStatus === 'healthy' ? 'success' : previewStatus === 'unconfigured' ? 'default' : 'error'
                    }
                  >
                    {t(previewStatus)}
                  </Tag>
                  {previewStatus !== 'unconfigured' && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {formatDuration(
                        (health as { previewLatencyMs?: number } | null)?.previewLatencyMs || snap?.previewLatency || 0,
                      )}
                    </Typography.Text>
                  )}
                </Space>
              )}
            />
          </Card>
        </Col>
        <Col xs={12} md={6} xl={4}>
          <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
            <Statistic
              title={t('Heap / RSS')}
              value={latestMemory > 0 ? Math.round(latestMemory / 1048576) : 0}
              suffix="MB"
              valueStyle={{ fontSize: 20, color: '#1677ff' }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              RSS: {formatMB(snap?.memoryRss ?? 0)} · Ext: {formatMB(snap?.externalMemory ?? 0)}
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={12} md={6} xl={4}>
          <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
            <Statistic
              title={t('Event Loop & FDs')}
              value={(latestLag * 1000).toFixed(1)}
              suffix="ms"
              valueStyle={{ fontSize: 20, color: latestLag > 0.1 ? '#ff4d4f' : '#52c41a' }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {t('Open FDs')}: {latestOpenFds} · {t('Handles')}: {snap?.activeHandles ?? 0}
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={12} md={6} xl={4}>
          <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
            <Statistic
              title={t('Exec Rate / Queue')}
              value={(latestExecRate * 60).toFixed(1)}
              suffix="/min"
              valueStyle={{ fontSize: 20, color: '#722ed1' }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {t('Waiting')}: {latestQueueWaiting} · {t('Queue')}: {(latestQueueThroughput * 60).toFixed(1)}/min
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={12} md={6} xl={4}>
          <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
            <Statistic
              title={t('HTTP Traffic')}
              value={(latestHttpRate * 60).toFixed(1)}
              suffix="/min"
              valueStyle={{ fontSize: 20, color: latestHttpErrRate > 0 ? '#fa8c16' : '#13c2c2' }}
            />
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {t('HTTP Errors')}: {(latestHttpErrRate * 60).toFixed(2)}/min · {t('Active WF')}:{' '}
              {snap?.activeWorkflows ?? 0}
            </Typography.Text>
          </Card>
        </Col>
      </Row>

      {hasAiTelemetry && (
        <Alert
          type="info"
          showIcon
          icon={<RobotOutlined />}
          style={{ marginBottom: 16 }}
          message={t('n8n AI Agent Telemetry')}
          description={
            <Space size={24} wrap>
              <span>
                {t('AI Tool Calls')}: <strong>{snap?.aiToolCallsTotal ?? 0}</strong>
              </span>
              <span>
                {t('AI Tokens')}: <strong>{(snap?.aiTokensTotal ?? 0).toLocaleString()}</strong>
              </span>
              <span>
                {t('Estimated Cost')}: <strong>${(snap?.aiCostUsdTotal ?? 0).toFixed(4)}</strong>
              </span>
              <span>
                {t('Active AI Runs')}: <strong>{snap?.aiActiveRuns ?? 0}</strong>
              </span>
            </Space>
          }
        />
      )}

      {!snap && !metricsLoading ? (
        <Card>
          <Empty
            description={
              <Space direction="vertical" size={4}>
                <span>
                  {t('No metrics snapshots collected yet. Ensure background collection & /metrics are enabled on n8n.')}
                </span>
                <Button size="small" type="primary" loading={collecting} onClick={handleCollectNow}>
                  {t('Collect First Snapshot')}
                </Button>
              </Space>
            }
          />
        </Card>
      ) : (
        <Spin spinning={metricsLoading || historyLoading}>
          <Row gutter={[16, 16]}>
            <Col xs={24} lg={12}>
              <LineChart
                title={t('Memory Usage')}
                snapshots={history}
                formatVal={formatMB}
                series={[
                  { key: 'heapUsed', label: 'Heap Used', color: '#1677ff' },
                  { key: 'memoryRss', label: 'RSS', color: '#52c41a' },
                  { key: 'externalMemory', label: 'External', color: '#13c2c2' },
                ]}
              />
            </Col>
            <Col xs={24} lg={12}>
              <LineChart
                title={t('Event Loop & CPU')}
                snapshots={history}
                formatVal={formatMs}
                series={[
                  { key: 'eventLoopLag', label: 'Event Loop Lag', color: '#ff4d4f' },
                  { key: 'eventLoopP99', label: 'Event Loop P99', color: '#fa8c16' },
                ]}
              />
            </Col>
            <Col xs={24} lg={12}>
              <LineChart
                title={t('Workflow & Queue Throughput')}
                snapshots={history}
                formatVal={formatPerMin}
                series={[
                  { key: 'workflowExecRate', label: 'Workflow /min', color: '#722ed1' },
                  { key: 'queueThroughput', label: 'Queue /min', color: '#1677ff' },
                  { key: 'workflowFailRate', label: 'Fail /min', color: '#ff4d4f' },
                ]}
              />
            </Col>
            <Col xs={24} lg={12}>
              <LineChart
                title={t('HTTP Request & Error Rate')}
                snapshots={history}
                formatVal={formatPerMin}
                series={[
                  { key: 'httpRequestRate', label: 'HTTP Req/min', color: '#13c2c2' },
                  { key: 'httpErrorRate', label: 'HTTP Err/min', color: '#ff4d4f' },
                ]}
              />
            </Col>
          </Row>
        </Spin>
      )}
    </div>
  );
};
