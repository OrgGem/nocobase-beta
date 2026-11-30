/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Button, Card, Empty, Space, Statistic, Table, Tag, Tooltip, Typography, theme } from 'antd';
import type { TableColumnsType } from 'antd';
import React, { useId, useMemo, useState } from 'react';
import type {
  ChartStackMode,
  MetricAggType,
  ReportHistogramBucket,
  ReportSeriesPoint,
  ReportVisualizationType,
} from '../../shared/types';
import { useT } from '../locale';

const { Text } = Typography;

const PALETTE = ['#1677ff', '#13c2c2', '#52c41a', '#fa8c16', '#722ed1', '#eb2f96', '#2f54eb', '#faad14'];

function formatCompactNumber(val: number): string {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

function truncateLabel(text: string, maxLen = 18): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

export interface ReportHistogramStripProps {
  buckets: ReportHistogramBucket[];
}

export const ReportHistogramStrip: React.FC<ReportHistogramStripProps> = ({ buckets }) => {
  const t = useT();
  const { token } = theme.useToken();
  const titleId = useId();

  if (!buckets.length) return null;
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const width = 720;
  const height = 68;
  const barGap = 2;
  const barWidth = Math.max(4, (width - barGap * buckets.length) / buckets.length);

  return (
    <figure style={{ margin: '0 0 12px 0' }}>
      <svg
        role="img"
        aria-labelledby={titleId}
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 68, display: 'block' }}
      >
        <title id={titleId}>{t('Date Histogram')}</title>
        {buckets.map((bucket, index) => {
          const barHeight = Math.max(bucket.count > 0 ? 3 : 1, Math.round((bucket.count / maxCount) * (height - 14)));
          const x = index * (barWidth + barGap);
          const y = height - barHeight - 2;
          return (
            <Tooltip key={`${bucket.key}-${index}`} title={`${bucket.key}: ${bucket.count}`}>
              <rect
                x={x}
                y={y}
                width={barWidth}
                height={barHeight}
                rx={2}
                fill={bucket.count > 0 ? token.colorPrimary : token.colorFillSecondary}
                opacity={0.85}
              />
            </Tooltip>
          );
        })}
      </svg>
      <figcaption
        style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: token.colorTextSecondary }}
      >
        <span>{buckets[0]?.key}</span>
        <span>{buckets[buckets.length - 1]?.key}</span>
      </figcaption>
    </figure>
  );
};

export interface ElasticBasicChartProps {
  title: string;
  visualization: Exclude<ReportVisualizationType, 'table'>;
  series: ReportSeriesPoint[];
  seriesKeys?: string[];
  stackMode?: ChartStackMode;
  metricValue: number | null;
  previousMetricValue?: number | null;
  deltaPercent?: number | null;
  metricLabel: string;
  metricType?: MetricAggType;
  totalHits: number;
  totalRelation?: 'eq' | 'gte';
  onSelectBucket?: (bucketKey: string) => void;
}

export const ElasticBasicChart: React.FC<ElasticBasicChartProps> = ({
  title,
  visualization,
  series,
  seriesKeys,
  stackMode = 'none',
  metricValue,
  previousMetricValue,
  deltaPercent,
  metricLabel,
  metricType,
  totalHits,
  totalRelation = 'eq',
  onSelectBucket,
}) => {
  const t = useT();
  const { token } = theme.useToken();
  const svgTitleId = useId();
  const [showTableAlt, setShowTableAlt] = useState(false);

  const activeSeriesKeys = useMemo(() => (seriesKeys && seriesKeys.length > 0 ? seriesKeys : []), [seriesKeys]);
  const hasMultiSeries = activeSeriesKeys.length > 0 && visualization !== 'pie' && visualization !== 'metric';

  const altTableColumns: TableColumnsType<ReportSeriesPoint> = useMemo(() => {
    const base: TableColumnsType<ReportSeriesPoint> = [{ title: t('Bucket Field'), dataIndex: 'label', key: 'label' }];
    if (hasMultiSeries) {
      for (const sKey of activeSeriesKeys) {
        base.push({
          title: sKey,
          key: `series-${sKey}`,
          render: (_: unknown, row: ReportSeriesPoint) => {
            const sub = row.breakdown?.find((b) => b.seriesKey === sKey);
            return sub ? sub.value.toLocaleString() : '0';
          },
        });
      }
    } else {
      base.push({ title: metricLabel || t('Value'), dataIndex: 'value', key: 'value' });
    }
    base.push({ title: t('Hits'), dataIndex: 'count', key: 'count' });
    return base;
  }, [activeSeriesKeys, hasMultiSeries, metricLabel, t]);

  if (visualization === 'metric') {
    const isTruncatedCount =
      totalRelation === 'gte' && (metricType === 'count' || metricType === undefined || metricValue === totalHits);
    return (
      <Card variant="borderless" style={{ textAlign: 'center', padding: '16px 8px' }}>
        <Statistic
          title={metricLabel || title}
          value={metricValue ?? 0}
          prefix={isTruncatedCount ? '≥ ' : undefined}
          valueStyle={{ fontSize: 36, fontWeight: 600, color: token.colorPrimary }}
        />
        {deltaPercent !== undefined && deltaPercent !== null && (
          <div style={{ marginTop: 6 }}>
            <Tag color={deltaPercent > 0 ? 'geekblue' : deltaPercent < 0 ? 'cyan' : 'default'}>
              {deltaPercent > 0 ? `▲ +${deltaPercent}%` : deltaPercent < 0 ? `▼ ${deltaPercent}%` : '0%'}
            </Tag>
            {previousMetricValue !== undefined && previousMetricValue !== null && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t('vs previous period')}: {previousMetricValue.toLocaleString()}
              </Text>
            )}
          </div>
        )}
        <div style={{ marginTop: 4 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('Hits')}: {totalHits.toLocaleString()}
            {totalRelation === 'gte' ? '+' : ''}
          </Text>
        </div>
      </Card>
    );
  }

  if (!series.length) {
    return <Empty description={t('No matching documents')} />;
  }

  const svgWidth = 760;
  const svgHeight = 260;
  const padLeft = 56;
  const padRight = 24;
  const padTop = 20;
  const padBottom = 46;
  const plotW = svgWidth - padLeft - padRight;
  const plotH = svgHeight - padTop - padBottom;

  const isPercentStack = hasMultiSeries && stackMode === 'percent';
  const isStacked = hasMultiSeries && (stackMode === 'stacked' || stackMode === 'percent');

  const computedMaxVal = (() => {
    if (isPercentStack) return 100;
    if (isStacked) {
      return Math.max(
        1,
        ...series.map((pt) => (pt.breakdown ?? []).reduce((acc, sub) => acc + Math.max(0, sub.value), 0)),
      );
    }
    if (hasMultiSeries) {
      return Math.max(1, ...series.flatMap((pt) => (pt.breakdown ?? []).map((sub) => Math.abs(sub.value))));
    }
    return Math.max(1, ...series.map((p) => Math.abs(p.value)));
  })();

  const renderCartesian = () => {
    const ticks = [0, 0.25, 0.5, 0.75, 1];
    if (visualization === 'bar') {
      const gap = Math.max(6, Math.min(20, Math.floor(plotW / (series.length * 4))));
      const barW = Math.max(8, (plotW - gap * (series.length + 1)) / series.length);
      return (
        <svg
          role="img"
          aria-labelledby={svgTitleId}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          style={{ width: '100%', height: svgHeight, display: 'block' }}
        >
          <title id={svgTitleId}>{`${title} — ${metricLabel}`}</title>
          {ticks.map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            const tickLabel = isPercentStack
              ? `${Math.round(ratio * 100)}%`
              : formatCompactNumber(computedMaxVal * ratio);
            return (
              <g key={`grid-${ratio}`}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={svgWidth - padRight}
                  y2={y}
                  stroke={token.colorSplit}
                  strokeDasharray="3 3"
                />
                <text x={padLeft - 8} y={y + 4} textAnchor="end" fontSize={11} fill={token.colorTextSecondary}>
                  {tickLabel}
                </text>
              </g>
            );
          })}
          {series.map((pt, idx) => {
            const groupX = padLeft + gap + idx * (barW + gap);
            const showLabel = series.length <= 12 || idx % Math.ceil(series.length / 8) === 0;

            if (hasMultiSeries) {
              const bucketSum = Math.max(
                0.0001,
                (pt.breakdown ?? []).reduce((sum, b) => sum + Math.max(0, b.value), 0),
              );
              if (isStacked) {
                let cumulativeH = 0;
                return (
                  <g key={`${pt.key}-${idx}`}>
                    {activeSeriesKeys.map((sKey, sIdx) => {
                      const subVal = Math.max(0, pt.breakdown?.find((b) => b.seriesKey === sKey)?.value ?? 0);
                      const normRatio = isPercentStack ? subVal / bucketSum : subVal / computedMaxVal;
                      const segH = Math.max(0, normRatio * plotH);
                      const segY = padTop + plotH - cumulativeH - segH;
                      cumulativeH += segH;
                      if (segH <= 0) return null;
                      const tooltipVal = isPercentStack
                        ? `${sKey}: ${subVal.toLocaleString()} (${((subVal / bucketSum) * 100).toFixed(1)}%)`
                        : `${sKey}: ${subVal.toLocaleString()}`;
                      return (
                        <Tooltip key={sKey} title={`${pt.label} · ${tooltipVal}`}>
                          <rect
                            x={groupX}
                            y={segY}
                            width={barW}
                            height={segH}
                            fill={PALETTE[sIdx % PALETTE.length]}
                            style={{ cursor: onSelectBucket ? 'pointer' : 'default' }}
                            onClick={() => onSelectBucket?.(pt.key)}
                          />
                        </Tooltip>
                      );
                    })}
                    {showLabel && (
                      <text
                        x={groupX + barW / 2}
                        y={svgHeight - 16}
                        textAnchor="middle"
                        fontSize={11}
                        fill={token.colorTextSecondary}
                      >
                        {truncateLabel(pt.label, 14)}
                      </text>
                    )}
                  </g>
                );
              }

              // Grouped side-by-side bars
              const subBarW = Math.max(3, (barW - (activeSeriesKeys.length - 1) * 2) / activeSeriesKeys.length);
              return (
                <g key={`${pt.key}-${idx}`}>
                  {activeSeriesKeys.map((sKey, sIdx) => {
                    const subVal = Math.max(0, pt.breakdown?.find((b) => b.seriesKey === sKey)?.value ?? 0);
                    const segH = Math.max(subVal > 0 ? 2 : 0, (subVal / computedMaxVal) * plotH);
                    const subX = groupX + sIdx * (subBarW + 2);
                    const subY = padTop + plotH - segH;
                    return (
                      <Tooltip key={sKey} title={`${pt.label} · ${sKey}: ${subVal.toLocaleString()}`}>
                        <rect
                          x={subX}
                          y={subY}
                          width={subBarW}
                          height={segH}
                          rx={2}
                          fill={PALETTE[sIdx % PALETTE.length]}
                          style={{ cursor: onSelectBucket ? 'pointer' : 'default' }}
                          onClick={() => onSelectBucket?.(pt.key)}
                        />
                      </Tooltip>
                    );
                  })}
                  {showLabel && (
                    <text
                      x={groupX + barW / 2}
                      y={svgHeight - 16}
                      textAnchor="middle"
                      fontSize={11}
                      fill={token.colorTextSecondary}
                    >
                      {truncateLabel(pt.label, 14)}
                    </text>
                  )}
                </g>
              );
            }

            const h = Math.max(2, (Math.max(0, pt.value) / computedMaxVal) * plotH);
            const y = padTop + plotH - h;
            const color = PALETTE[idx % PALETTE.length];
            return (
              <g key={`${pt.key}-${idx}`}>
                <Tooltip title={`${pt.label}: ${pt.value.toLocaleString()} (${pt.count} docs)`}>
                  <rect
                    x={groupX}
                    y={y}
                    width={barW}
                    height={h}
                    rx={3}
                    fill={color}
                    style={{ cursor: onSelectBucket ? 'pointer' : 'default' }}
                    onClick={() => onSelectBucket?.(pt.key)}
                  />
                </Tooltip>
                {showLabel && (
                  <text
                    x={groupX + barW / 2}
                    y={svgHeight - 16}
                    textAnchor="middle"
                    fontSize={11}
                    fill={token.colorTextSecondary}
                  >
                    {truncateLabel(pt.label, 14)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      );
    }

    // Line or Area chart (single-series or multi-series)
    const stepX = series.length > 1 ? plotW / (series.length - 1) : 0;

    if (hasMultiSeries) {
      return (
        <svg
          role="img"
          aria-labelledby={svgTitleId}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          style={{ width: '100%', height: svgHeight, display: 'block' }}
        >
          <title id={svgTitleId}>{`${title} — ${metricLabel}`}</title>
          {ticks.map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            return (
              <g key={`grid-${ratio}`}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={svgWidth - padRight}
                  y2={y}
                  stroke={token.colorSplit}
                  strokeDasharray="3 3"
                />
                <text x={padLeft - 8} y={y + 4} textAnchor="end" fontSize={11} fill={token.colorTextSecondary}>
                  {formatCompactNumber(computedMaxVal * ratio)}
                </text>
              </g>
            );
          })}
          {activeSeriesKeys.map((sKey, sIdx) => {
            const color = PALETTE[sIdx % PALETTE.length];
            const pts = series.map((pt, idx) => {
              const x = series.length > 1 ? padLeft + idx * stepX : padLeft + plotW / 2;
              const val = Math.max(0, pt.breakdown?.find((b) => b.seriesKey === sKey)?.value ?? 0);
              const y = padTop + plotH - (val / computedMaxVal) * plotH;
              return { x, y, val, pt };
            });
            const polylineStr = pts.map((c) => `${c.x},${c.y}`).join(' ');
            const areaStr =
              pts.length > 0
                ? `M ${pts[0].x},${padTop + plotH} ` +
                  pts.map((c) => `L ${c.x},${c.y}`).join(' ') +
                  ` L ${pts[pts.length - 1].x},${padTop + plotH} Z`
                : '';
            return (
              <g key={sKey}>
                {visualization === 'area' && areaStr && <path d={areaStr} fill={color} opacity={0.16} />}
                <polyline fill="none" stroke={color} strokeWidth={2.2} points={polylineStr} />
                {pts.map((c, idx) => (
                  <Tooltip key={`${sKey}-${idx}`} title={`${c.pt.label} · ${sKey}: ${c.val.toLocaleString()}`}>
                    <circle cx={c.x} cy={c.y} r={3.5} fill={color} />
                  </Tooltip>
                ))}
              </g>
            );
          })}
          {series.map((pt, idx) => {
            const showLabel = series.length <= 8 || idx % Math.ceil(series.length / 6) === 0;
            if (!showLabel) return null;
            const x = series.length > 1 ? padLeft + idx * stepX : padLeft + plotW / 2;
            return (
              <text
                key={`lbl-${idx}`}
                x={x}
                y={svgHeight - 16}
                textAnchor="middle"
                fontSize={11}
                fill={token.colorTextSecondary}
              >
                {truncateLabel(pt.label, 16)}
              </text>
            );
          })}
        </svg>
      );
    }

    const coords = series.map((pt, idx) => {
      const x = series.length > 1 ? padLeft + idx * stepX : padLeft + plotW / 2;
      const y = padTop + plotH - (Math.max(0, pt.value) / computedMaxVal) * plotH;
      return { x, y, pt };
    });
    const polylinePoints = coords.map((c) => `${c.x},${c.y}`).join(' ');
    const areaPath =
      coords.length > 0
        ? `M ${coords[0].x},${padTop + plotH} ` +
          coords.map((c) => `L ${c.x},${c.y}`).join(' ') +
          ` L ${coords[coords.length - 1].x},${padTop + plotH} Z`
        : '';

    return (
      <svg
        role="img"
        aria-labelledby={svgTitleId}
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        style={{ width: '100%', height: svgHeight, display: 'block' }}
      >
        <title id={svgTitleId}>{`${title} — ${metricLabel}`}</title>
        {ticks.map((ratio) => {
          const y = padTop + plotH * (1 - ratio);
          return (
            <g key={`grid-${ratio}`}>
              <line
                x1={padLeft}
                y1={y}
                x2={svgWidth - padRight}
                y2={y}
                stroke={token.colorSplit}
                strokeDasharray="3 3"
              />
              <text x={padLeft - 8} y={y + 4} textAnchor="end" fontSize={11} fill={token.colorTextSecondary}>
                {formatCompactNumber(computedMaxVal * ratio)}
              </text>
            </g>
          );
        })}
        {visualization === 'area' && areaPath && <path d={areaPath} fill={token.colorPrimary} opacity={0.18} />}
        <polyline fill="none" stroke={token.colorPrimary} strokeWidth={2.5} points={polylinePoints} />
        {coords.map((c, idx) => {
          const showLabel = series.length <= 8 || idx % Math.ceil(series.length / 6) === 0;
          return (
            <g key={`${c.pt.key}-${idx}`}>
              <Tooltip title={`${c.pt.label}: ${c.pt.value.toLocaleString()}`}>
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={4}
                  fill={token.colorPrimary}
                  style={{ cursor: onSelectBucket ? 'pointer' : 'default' }}
                  onClick={() => onSelectBucket?.(c.pt.key)}
                />
              </Tooltip>
              {showLabel && (
                <text x={c.x} y={svgHeight - 16} textAnchor="middle" fontSize={11} fill={token.colorTextSecondary}>
                  {truncateLabel(c.pt.label, 16)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    );
  };

  const renderPie = () => {
    const totalValue = series.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1;
    const cx = 130;
    const cy = 120;
    const r = 95;
    let cumulativeAngle = -Math.PI / 2;

    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 24 }}>
        <svg role="img" aria-labelledby={svgTitleId} viewBox="0 0 260 240" style={{ width: 260, height: 240 }}>
          <title id={svgTitleId}>{`${title} — ${metricLabel}`}</title>
          {series.map((item, idx) => {
            const val = Math.max(0, item.value);
            const sliceAngle = (val / totalValue) * Math.PI * 2;
            const startAngle = cumulativeAngle;
            const endAngle = cumulativeAngle + sliceAngle;
            cumulativeAngle = endAngle;

            const x1 = cx + r * Math.cos(startAngle);
            const y1 = cy + r * Math.sin(startAngle);
            const x2 = cx + r * Math.cos(endAngle);
            const y2 = cy + r * Math.sin(endAngle);
            const largeArc = sliceAngle > Math.PI ? 1 : 0;
            const pathData =
              series.length === 1
                ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
                : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
            const pct = ((val / totalValue) * 100).toFixed(1);

            return (
              <Tooltip key={`${item.key}-${idx}`} title={`${item.label}: ${item.value.toLocaleString()} (${pct}%)`}>
                <path
                  d={pathData}
                  fill={PALETTE[idx % PALETTE.length]}
                  stroke={token.colorBgContainer}
                  strokeWidth={1.5}
                  style={{ cursor: onSelectBucket ? 'pointer' : 'default' }}
                  onClick={() => onSelectBucket?.(item.key)}
                />
              </Tooltip>
            );
          })}
        </svg>
        <div style={{ flex: 1, minWidth: 200 }}>
          <Space direction="vertical" size={6} style={{ width: '100%' }}>
            {series.map((item, idx) => {
              const pct = ((Math.max(0, item.value) / totalValue) * 100).toFixed(1);
              return (
                <div
                  key={`legend-${item.key}-${idx}`}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13 }}
                >
                  <Space size={8}>
                    <span
                      aria-hidden="true"
                      style={{
                        display: 'inline-block',
                        width: 10,
                        height: 10,
                        borderRadius: 2,
                        backgroundColor: PALETTE[idx % PALETTE.length],
                      }}
                    />
                    <Text ellipsis style={{ maxWidth: 220 }}>
                      {item.label}
                    </Text>
                  </Space>
                  <Text strong>
                    {item.value.toLocaleString()} ({pct}%)
                  </Text>
                </div>
              );
            })}
          </Space>
        </div>
      </div>
    );
  };

  return (
    <figure style={{ margin: 0, width: '100%', maxWidth: '100%', minWidth: 0 }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          marginBottom: 8,
        }}
      >
        <figcaption style={{ fontSize: 12, color: token.colorTextSecondary }}>
          {metricLabel} · {t('Hits')}: {totalHits.toLocaleString()}
          {totalRelation === 'gte' ? '+' : ''}
        </figcaption>
        <Space wrap size={12}>
          {hasMultiSeries &&
            activeSeriesKeys.map((sKey, sIdx) => (
              <span key={sKey} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                <span
                  aria-hidden="true"
                  style={{
                    display: 'inline-block',
                    width: 10,
                    height: 10,
                    borderRadius: 2,
                    backgroundColor: PALETTE[sIdx % PALETTE.length],
                  }}
                />
                <span>{sKey}</span>
              </span>
            ))}
          <Button size="small" type="link" onClick={() => setShowTableAlt((prev) => !prev)}>
            {showTableAlt ? t('Show chart') : t('Show data table')}
          </Button>
        </Space>
      </div>
      {showTableAlt ? (
        <Table
          size="small"
          rowKey="key"
          pagination={false}
          scroll={{ x: 'max-content' }}
          dataSource={series}
          columns={altTableColumns}
        />
      ) : visualization === 'pie' ? (
        renderPie()
      ) : (
        renderCartesian()
      )}
    </figure>
  );
};
