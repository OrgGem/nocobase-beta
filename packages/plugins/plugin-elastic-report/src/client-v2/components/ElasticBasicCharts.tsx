/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Button, Card, Empty, Space, Statistic, Table, Tooltip, Typography, theme } from 'antd';
import React, { useId, useState } from 'react';
import type { ReportHistogramBucket, ReportSeriesPoint, ReportVisualizationType } from '../../shared/types';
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
  metricValue: number | null;
  metricLabel: string;
  totalHits: number;
  onSelectBucket?: (bucketKey: string) => void;
}

export const ElasticBasicChart: React.FC<ElasticBasicChartProps> = ({
  title,
  visualization,
  series,
  metricValue,
  metricLabel,
  totalHits,
  onSelectBucket,
}) => {
  const t = useT();
  const { token } = theme.useToken();
  const svgTitleId = useId();
  const [showTableAlt, setShowTableAlt] = useState(false);

  if (visualization === 'metric') {
    return (
      <Card bordered={false} style={{ textAlign: 'center', padding: '16px 8px' }}>
        <Statistic
          title={metricLabel || title}
          value={metricValue ?? 0}
          valueStyle={{ fontSize: 36, fontWeight: 600, color: token.colorPrimary }}
        />
        <Text type="secondary" style={{ fontSize: 12 }}>
          {t('Hits')}: {totalHits.toLocaleString()}
        </Text>
      </Card>
    );
  }

  if (!series.length) {
    return <Empty description={t('No matching documents')} />;
  }

  const maxVal = Math.max(1, ...series.map((p) => Math.abs(p.value)));
  const svgWidth = 760;
  const svgHeight = 260;
  const padLeft = 56;
  const padRight = 24;
  const padTop = 20;
  const padBottom = 46;
  const plotW = svgWidth - padLeft - padRight;
  const plotH = svgHeight - padTop - padBottom;

  const renderCartesian = () => {
    const ticks = [0, 0.25, 0.5, 0.75, 1];
    if (visualization === 'bar') {
      const gap = Math.min(16, Math.max(4, Math.floor(plotW / (series.length * 4))));
      const barW = Math.max(8, (plotW - gap * (series.length + 1)) / series.length);
      return (
        <svg
          role="img"
          aria-labelledby={svgTitleId}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          style={{ width: '100%', height: 260, display: 'block' }}
        >
          <title id={svgTitleId}>{`${title} - ${metricLabel}`}</title>
          {ticks.map((ratio) => {
            const y = padTop + plotH - ratio * plotH;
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
                  {formatCompactNumber(ratio * maxVal)}
                </text>
              </g>
            );
          })}
          {series.map((item, idx) => {
            const h = Math.max(2, (Math.max(0, item.value) / maxVal) * plotH);
            const x = padLeft + gap + idx * (barW + gap);
            const y = padTop + plotH - h;
            const showLabel = series.length <= 12 || idx % Math.ceil(series.length / 8) === 0;
            return (
              <g key={`${item.key}-${idx}`}>
                <Tooltip title={`${item.label}: ${item.value.toLocaleString()} (${t('Hits')}: ${item.count})`}>
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={h}
                    rx={3}
                    fill={PALETTE[idx % PALETTE.length]}
                    style={{ cursor: onSelectBucket ? 'pointer' : 'default' }}
                    onClick={() => onSelectBucket?.(item.key)}
                  />
                </Tooltip>
                {showLabel && (
                  <text
                    x={x + barW / 2}
                    y={padTop + plotH + 18}
                    textAnchor="middle"
                    fontSize={11}
                    fill={token.colorTextSecondary}
                  >
                    {truncateLabel(item.label, 12)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      );
    }

    const stepX = series.length > 1 ? plotW / (series.length - 1) : plotW / 2;
    const points = series.map((item, idx) => {
      const x = series.length > 1 ? padLeft + idx * stepX : padLeft + plotW / 2;
      const y = padTop + plotH - (Math.max(0, item.value) / maxVal) * plotH;
      return { x, y, item, idx };
    });
    const linePath = points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');
    const areaPath =
      points.length > 0
        ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(
            1,
          )} L ${points[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
        : '';

    return (
      <svg
        role="img"
        aria-labelledby={svgTitleId}
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        style={{ width: '100%', height: 260, display: 'block' }}
      >
        <title id={svgTitleId}>{`${title} - ${metricLabel}`}</title>
        {ticks.map((ratio) => {
          const y = padTop + plotH - ratio * plotH;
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
                {formatCompactNumber(ratio * maxVal)}
              </text>
            </g>
          );
        })}
        {visualization === 'area' && areaPath && <path d={areaPath} fill={token.colorPrimary} fillOpacity={0.18} />}
        {linePath && <path d={linePath} fill="none" stroke={token.colorPrimary} strokeWidth={2.5} />}
        {points.map(({ x, y, item, idx }) => {
          const showLabel = series.length <= 10 || idx % Math.ceil(series.length / 7) === 0;
          return (
            <g key={`${item.key}-${idx}`}>
              <Tooltip title={`${item.label}: ${item.value.toLocaleString()}`}>
                <circle
                  cx={x}
                  cy={y}
                  r={4}
                  fill={token.colorBgContainer}
                  stroke={token.colorPrimary}
                  strokeWidth={2}
                  style={{ cursor: onSelectBucket ? 'pointer' : 'default' }}
                  onClick={() => onSelectBucket?.(item.key)}
                />
              </Tooltip>
              {showLabel && (
                <text x={x} y={padTop + plotH + 18} textAnchor="middle" fontSize={11} fill={token.colorTextSecondary}>
                  {truncateLabel(item.label, 12)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    );
  };

  const renderPie = () => {
    const totalValue = Math.max(
      1,
      series.reduce((acc, item) => acc + Math.max(0, item.value), 0),
    );
    const cx = 130;
    const cy = 120;
    const radius = 92;
    let cumulativeAngle = -Math.PI / 2;

    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 24 }}>
        <svg
          role="img"
          aria-labelledby={svgTitleId}
          viewBox="0 0 260 240"
          style={{ width: 240, height: 220, flexShrink: 0 }}
        >
          <title id={svgTitleId}>{`${title} - ${metricLabel}`}</title>
          {series.map((item, idx) => {
            const val = Math.max(0, item.value);
            const angle = (val / totalValue) * Math.PI * 2;
            const startAngle = cumulativeAngle;
            const endAngle = cumulativeAngle + angle;
            cumulativeAngle = endAngle;

            if (series.length === 1 || angle >= Math.PI * 2 - 0.001) {
              return (
                <Tooltip key={item.key} title={`${item.label}: ${item.value.toLocaleString()} (100%)`}>
                  <circle cx={cx} cy={cy} r={radius} fill={PALETTE[0]} />
                </Tooltip>
              );
            }

            const x1 = cx + radius * Math.cos(startAngle);
            const y1 = cy + radius * Math.sin(startAngle);
            const x2 = cx + radius * Math.cos(endAngle);
            const y2 = cy + radius * Math.sin(endAngle);
            const largeArc = angle > Math.PI ? 1 : 0;
            const pathData = `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(
              2,
            )} A ${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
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
    <figure style={{ margin: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <figcaption style={{ fontSize: 12, color: token.colorTextSecondary }}>
          {metricLabel} · {t('Hits')}: {totalHits.toLocaleString()}
        </figcaption>
        <Button size="small" type="link" onClick={() => setShowTableAlt((prev) => !prev)}>
          {showTableAlt ? t('Show chart') : t('Show data table')}
        </Button>
      </div>
      {showTableAlt ? (
        <Table
          size="small"
          rowKey="key"
          pagination={false}
          dataSource={series}
          columns={[
            { title: t('Bucket Field'), dataIndex: 'label', key: 'label' },
            { title: metricLabel || t('Value'), dataIndex: 'value', key: 'value' },
            { title: t('Hits'), dataIndex: 'count', key: 'count' },
          ]}
        />
      ) : visualization === 'pie' ? (
        renderPie()
      ) : (
        renderCartesian()
      )}
    </figure>
  );
};
