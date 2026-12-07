/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useId, useState } from 'react';

import { ArrowDownOutlined, ArrowUpOutlined, MinusOutlined } from '@ant-design/icons';
import { Chart, ChartType, RenderProps } from '@nocobase/plugin-data-visualization/client-v2';
import { Empty, Flex, Statistic, Tag, Typography, theme } from 'antd';

import { useT, tExpr } from '../locale';
import {
  booleanConfig,
  CHART_PALETTE,
  computeDelta,
  fieldConfig,
  fieldLabel,
  formatMetric,
  formatNumber,
  getDimensionField,
  getMeasureField,
  hasNumericValue,
  inputConfig,
  numberConfig,
  resolvePlotColor,
  selectConfig,
  toNumber,
} from './utils';

const { Text } = Typography;

export type SparklinePoint = {
  x: string;
  y: number;
  extra?: number;
};

type SparklineShape = 'Tiny.Line' | 'Tiny.Area' | 'Tiny.Column' | 'Tiny.Ring';

type SparklineCardProps = {
  title?: string;
  primaryLabel?: string;
  extraLabel?: string;
  value: number;
  hasValue: boolean;
  prefix?: string;
  suffix?: string;
  precision?: number;
  compact?: boolean;
  plotType: SparklineShape;
  color: string;
  extraColor: string;
  smooth?: boolean;
  showTrend?: boolean;
  showStats?: boolean;
  showMinMaxMarkers?: boolean;
  points: SparklinePoint[];
  ringPercent: number;
  stats: {
    min: number;
    max: number;
    avg: number;
    minIndex: number;
    maxIndex: number;
  };
  trend?: {
    diff: number;
    percent: number | null;
    direction: 'up' | 'down' | 'flat';
  } | null;
};

const PLOT_OPTIONS: { label: string; value: SparklineShape }[] = [
  { label: 'Line', value: 'Tiny.Line' },
  { label: 'Area', value: 'Tiny.Area' },
  { label: 'Column', value: 'Tiny.Column' },
  { label: 'Ring', value: 'Tiny.Ring' },
];

function buildSmoothPath(coords: Array<{ x: number; y: number }>, smooth: boolean): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) return `M ${coords[0].x} ${coords[0].y}`;
  if (!smooth || coords.length === 2) {
    return coords.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(2)} ${pt.y.toFixed(2)}`).join(' ');
  }
  let path = `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(
      2,
    )} ${p2.y.toFixed(2)}`;
  }
  return path;
}

const SparklineCardComponent = React.forwardRef<HTMLDivElement, SparklineCardProps>(
  (
    {
      title,
      primaryLabel,
      extraLabel,
      value,
      hasValue,
      prefix,
      suffix,
      precision,
      compact,
      plotType = 'Tiny.Line',
      color,
      extraColor,
      smooth = true,
      showTrend = true,
      showStats = true,
      showMinMaxMarkers = true,
      points,
      ringPercent,
      stats,
      trend,
    },
    ref,
  ) => {
    const t = useT();
    const { token } = theme.useToken();
    const gradientId = useId();
    const [activeIndex, setActiveIndex] = useState<number | null>(null);

    if (!hasValue || points.length === 0) {
      return (
        <div ref={ref}>
          {title ? (
            <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
              {title}
            </Text>
          ) : null}
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No data')} />
        </div>
      );
    }

    const activePoint = activeIndex !== null ? points[activeIndex] : undefined;

    const renderTrendBadge = () => {
      if (!showTrend || !trend) return null;
      const tagColor = trend.direction === 'up' ? 'success' : trend.direction === 'down' ? 'error' : 'default';
      const icon =
        trend.direction === 'up' ? (
          <ArrowUpOutlined />
        ) : trend.direction === 'down' ? (
          <ArrowDownOutlined />
        ) : (
          <MinusOutlined />
        );
      const pctText =
        trend.percent !== null
          ? `${trend.percent > 0 ? '+' : ''}${formatNumber(trend.percent, 1)}%`
          : `${trend.diff > 0 ? '+' : ''}${formatMetric(trend.diff, { precision, compact, prefix, suffix })}`;
      return (
        <Tag color={tagColor} icon={icon} style={{ marginInlineEnd: 0 }}>
          {pctText}
        </Tag>
      );
    };

    const renderRing = () => {
      const size = 84;
      const strokeWidth = 8;
      const radius = (size - strokeWidth) / 2;
      const circumference = 2 * Math.PI * radius;
      const clamped = Math.max(0, Math.min(1, ringPercent));
      const dashOffset = circumference * (1 - clamped);
      const pctDisplay = `${formatNumber(clamped * 100, 1)}%`;

      return (
        <Flex align="center" gap={16} style={{ marginTop: 4 }}>
          <svg
            width={size}
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            role="img"
            aria-label={`${title || 'Sparkline'}: ${pctDisplay}`}
            style={{ flexShrink: 0 }}
          >
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={token.colorFillSecondary}
              strokeWidth={strokeWidth}
            />
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={color}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
            <text
              x="50%"
              y="52%"
              textAnchor="middle"
              dominantBaseline="middle"
              fill={token.colorText}
              fontSize={14}
              fontWeight={600}
            >
              {pctDisplay}
            </text>
          </svg>
          <div>
            <Statistic title={title} value={formatNumber(value, precision, compact)} prefix={prefix} suffix={suffix} />
            <div style={{ marginTop: 4 }}>{renderTrendBadge()}</div>
          </div>
        </Flex>
      );
    };

    const renderCartesianSparkline = () => {
      const width = 320;
      const height = 84;
      const padX = 8;
      const padY = 10;
      const innerW = width - padX * 2;
      const innerH = height - padY * 2;

      const allValues = points.flatMap((pt) => (pt.extra !== undefined ? [pt.y, pt.extra] : [pt.y]));
      const minVal = Math.min(...allValues);
      const maxVal = Math.max(...allValues);
      const range = maxVal - minVal;

      const toY = (val: number) => {
        if (range === 0) return padY + innerH / 2;
        return padY + innerH - ((val - minVal) / range) * innerH;
      };

      const stepX = points.length > 1 ? innerW / (points.length - 1) : 0;
      const mainCoords = points.map((pt, idx) => ({
        x: points.length > 1 ? padX + idx * stepX : width / 2,
        y: toY(pt.y),
      }));

      const hasExtra = points.some((pt) => pt.extra !== undefined);
      const extraCoords = hasExtra
        ? points.map((pt, idx) => ({
            x: points.length > 1 ? padX + idx * stepX : width / 2,
            y: toY(pt.extra ?? 0),
          }))
        : [];

      const linePath = buildSmoothPath(mainCoords, smooth);
      const areaPath =
        mainCoords.length > 0
          ? `${linePath} L ${mainCoords[mainCoords.length - 1].x.toFixed(2)} ${(padY + innerH).toFixed(
              2,
            )} L ${mainCoords[0].x.toFixed(2)} ${(padY + innerH).toFixed(2)} Z`
          : '';
      const extraPath = hasExtra ? buildSmoothPath(extraCoords, smooth) : '';

      const slotWidth = innerW / Math.max(points.length, 1);

      return (
        <div style={{ position: 'relative', marginTop: 8 }}>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            width="100%"
            height={height}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${title || 'Sparkline'}: ${formatMetric(value, { precision, compact, prefix, suffix })}`}
            style={{ display: 'block', overflow: 'visible' }}
          >
            {plotType === 'Tiny.Area' ? (
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.32} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.02} />
                </linearGradient>
              </defs>
            ) : null}

            {plotType === 'Tiny.Column' ? (
              points.map((pt, idx) => {
                const baselineY = padY + innerH;
                const barBase = minVal < 0 ? toY(0) : baselineY;
                const yPos = toY(pt.y);
                const barHeight = Math.max(3, Math.abs(barBase - yPos));
                const barTop = Math.min(yPos, barBase);
                const groupWidth = Math.max(4, slotWidth * 0.72);
                const barW = hasExtra ? Math.max(2, groupWidth * 0.45) : groupWidth;
                const xStart = padX + idx * slotWidth + (slotWidth - groupWidth) / 2;
                const isActive = activeIndex === idx;

                return (
                  <g key={`${pt.x}-${idx}`}>
                    <rect
                      x={xStart}
                      y={barTop}
                      width={barW}
                      height={barHeight}
                      rx={2}
                      fill={color}
                      opacity={activeIndex === null || isActive ? 0.92 : 0.45}
                    />
                    {hasExtra && pt.extra !== undefined ? (
                      <rect
                        x={xStart + barW + 2}
                        y={Math.min(toY(pt.extra), barBase)}
                        width={barW}
                        height={Math.max(3, Math.abs(barBase - toY(pt.extra)))}
                        rx={2}
                        fill={extraColor}
                        opacity={activeIndex === null || isActive ? 0.85 : 0.4}
                      />
                    ) : null}
                  </g>
                );
              })
            ) : (
              <>
                {plotType === 'Tiny.Area' && areaPath ? <path d={areaPath} fill={`url(#${gradientId})`} /> : null}
                {extraPath ? (
                  <path
                    d={extraPath}
                    fill="none"
                    stroke={extraColor}
                    strokeWidth={1.75}
                    strokeDasharray="4 3"
                    strokeLinecap="round"
                  />
                ) : null}
                {linePath ? (
                  <path d={linePath} fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
                ) : null}

                {showMinMaxMarkers && mainCoords.length >= 2 ? (
                  <>
                    <circle
                      cx={mainCoords[stats.maxIndex]?.x}
                      cy={mainCoords[stats.maxIndex]?.y}
                      r={3}
                      fill={color}
                      stroke={token.colorBgContainer}
                      strokeWidth={1.2}
                    />
                    <circle
                      cx={mainCoords[stats.minIndex]?.x}
                      cy={mainCoords[stats.minIndex]?.y}
                      r={3}
                      fill={token.colorBgContainer}
                      stroke={color}
                      strokeWidth={1.5}
                    />
                  </>
                ) : null}

                {activeIndex !== null && mainCoords[activeIndex] ? (
                  <g>
                    <line
                      x1={mainCoords[activeIndex].x}
                      y1={padY}
                      x2={mainCoords[activeIndex].x}
                      y2={padY + innerH}
                      stroke={token.colorBorder}
                      strokeDasharray="3 3"
                    />
                    <circle
                      cx={mainCoords[activeIndex].x}
                      cy={mainCoords[activeIndex].y}
                      r={4}
                      fill={color}
                      stroke={token.colorBgContainer}
                      strokeWidth={1.5}
                    />
                    {hasExtra && extraCoords[activeIndex] ? (
                      <circle
                        cx={extraCoords[activeIndex].x}
                        cy={extraCoords[activeIndex].y}
                        r={3.5}
                        fill={extraColor}
                        stroke={token.colorBgContainer}
                        strokeWidth={1.5}
                      />
                    ) : null}
                  </g>
                ) : null}
              </>
            )}

            {points.map((pt, idx) => {
              const hitX =
                plotType === 'Tiny.Column'
                  ? padX + idx * slotWidth
                  : points.length > 1
                    ? mainCoords[idx].x - slotWidth / 2
                    : 0;
              const hitW = points.length > 1 ? slotWidth : width;
              return (
                <rect
                  key={`hit-${pt.x}-${idx}`}
                  x={Math.max(0, hitX)}
                  y={0}
                  width={Math.max(4, hitW)}
                  height={height}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${pt.x || idx + 1}: ${formatMetric(pt.y, { precision, compact, prefix, suffix })}`}
                  style={{ cursor: 'crosshair', outline: 'none' }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseLeave={() => setActiveIndex(null)}
                  onFocus={() => setActiveIndex(idx)}
                  onBlur={() => setActiveIndex(null)}
                />
              );
            })}
          </svg>

          {activePoint ? (
            <Flex
              justify="space-between"
              align="center"
              style={{
                marginTop: 4,
                padding: '2px 8px',
                borderRadius: 4,
                backgroundColor: token.colorFillQuaternary,
                fontSize: 12,
              }}
            >
              <Text type="secondary" ellipsis style={{ maxWidth: '50%' }}>
                {activePoint.x || '—'}
              </Text>
              <Flex gap={8}>
                <Text strong style={{ color }}>
                  {formatMetric(activePoint.y, { precision, compact, prefix, suffix })}
                </Text>
                {activePoint.extra !== undefined ? (
                  <Text style={{ color: extraColor }}>
                    {formatMetric(activePoint.extra, { precision, compact, prefix, suffix })}
                  </Text>
                ) : null}
              </Flex>
            </Flex>
          ) : null}

          {hasExtra ? (
            <Flex gap={12} style={{ marginTop: 4 }}>
              <Flex align="center" gap={4}>
                <span
                  style={{ width: 10, height: 3, backgroundColor: color, display: 'inline-block', borderRadius: 2 }}
                />
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {primaryLabel}
                </Text>
              </Flex>
              <Flex align="center" gap={4}>
                <span
                  style={{
                    width: 10,
                    height: 3,
                    backgroundColor: extraColor,
                    display: 'inline-block',
                    borderRadius: 2,
                  }}
                />
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {extraLabel}
                </Text>
              </Flex>
            </Flex>
          ) : null}
        </div>
      );
    };

    return (
      <div ref={ref}>
        {plotType === 'Tiny.Ring' ? (
          renderRing()
        ) : (
          <>
            <Flex justify="space-between" align="flex-start" gap={8} wrap="wrap">
              <Statistic
                title={title}
                value={formatNumber(value, precision, compact)}
                prefix={prefix}
                suffix={suffix}
              />
              {renderTrendBadge()}
            </Flex>
            {renderCartesianSparkline()}
          </>
        )}

        {showStats ? (
          <Flex
            justify="space-between"
            align="center"
            gap={8}
            wrap="wrap"
            style={{
              marginTop: 8,
              paddingTop: 6,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
              fontSize: 12,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('Min')}: {formatMetric(stats.min, { precision, compact, prefix, suffix })}
            </Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('Avg')}: {formatMetric(stats.avg, { precision, compact, prefix, suffix })}
            </Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('Max')}: {formatMetric(stats.max, { precision, compact, prefix, suffix })}
            </Text>
          </Flex>
        ) : null}
      </div>
    );
  },
);

SparklineCardComponent.displayName = 'SparklineCardComponent';

export class SparklineCard extends Chart {
  constructor() {
    super({
      name: 'sparkline-card',
      title: tExpr('Sparkline Card'),
      Component: SparklineCardComponent,
      config: [
        fieldConfig('xField', 'Date field'),
        fieldConfig('yField', 'Value field'),
        fieldConfig('extraField', 'Extra field', false),
        inputConfig('title', 'Title'),
        inputConfig('prefix', 'Prefix'),
        inputConfig('suffix', 'Suffix'),
        selectConfig('shape', 'Sparkline type', PLOT_OPTIONS, 'Tiny.Line'),
        inputConfig('color', 'Color'),
        numberConfig('maxValue', 'Max value', 100),
        {
          precision: {
            title: tExpr('Precision'),
            type: 'number',
            'x-decorator': 'FormItem',
            'x-component': 'InputNumber',
            default: 0,
            'x-component-props': {
              min: 0,
              max: 8,
            },
          },
        },
        booleanConfig('smooth', 'Smooth', true),
        booleanConfig('showTrend', 'Show trend', true),
        booleanConfig('showStats', 'Show stats', true),
        booleanConfig('showMinMaxMarkers', 'Show min/max markers', true),
        booleanConfig('compact', 'Compact format', false),
      ],
    });
  }

  init: ChartType['init'] = (fields, { measures, dimensions }) => ({
    general: {
      xField: getDimensionField(fields, dimensions),
      yField: getMeasureField(fields, measures),
      shape: 'Tiny.Line',
      maxValue: 100,
      precision: 0,
      smooth: true,
      showTrend: true,
      showStats: true,
      showMinMaxMarkers: true,
      compact: false,
    },
  });

  getProps({ data, general, fieldProps }: RenderProps) {
    const source = Array.isArray(data) ? data : [];
    const xField = general?.xField;
    const yField = general?.yField;
    const extraField = general?.extraField;

    const sortedData = xField
      ? [...source].sort((a, b) => {
          const left = new Date(String(a?.[xField] ?? '')).valueOf();
          const right = new Date(String(b?.[xField] ?? '')).valueOf();
          if (Number.isNaN(left) && Number.isNaN(right)) return 0;
          if (Number.isNaN(left)) return 1;
          if (Number.isNaN(right)) return -1;
          return left - right;
        })
      : source;

    const points: SparklinePoint[] = sortedData.map((row, index) => ({
      x: xField && row?.[xField] !== undefined && row?.[xField] !== null ? String(row[xField]) : String(index + 1),
      y: toNumber(row?.[yField]),
      ...(extraField && hasNumericValue(row?.[extraField]) ? { extra: toNumber(row[extraField]) } : {}),
    }));

    const values = points.map((pt) => pt.y);
    const hasValue = sortedData.length > 0 && sortedData.some((row) => hasNumericValue(row?.[yField]));
    const latestValue = values[values.length - 1] ?? 0;

    let min = 0;
    let max = 0;
    let avg = 0;
    let minIndex = 0;
    let maxIndex = 0;
    if (values.length > 0) {
      min = values[0];
      max = values[0];
      let sum = 0;
      values.forEach((val, idx) => {
        sum += val;
        if (val < min) {
          min = val;
          minIndex = idx;
        }
        if (val > max) {
          max = val;
          maxIndex = idx;
        }
      });
      avg = sum / values.length;
    }

    const trend = values.length >= 2 ? computeDelta(values[values.length - 1], values[values.length - 2]) : null;

    const color = resolvePlotColor(general?.color, CHART_PALETTE[0]);
    const extraColor = color.toLowerCase() === CHART_PALETTE[3].toLowerCase() ? CHART_PALETTE[4] : CHART_PALETTE[3];
    const plotType = (general?.shape || 'Tiny.Line') as SparklineShape;

    const maxValue = toNumber(general?.maxValue, 100);
    const ringPercent = maxValue > 0 ? Math.max(0, Math.min(1, latestValue / maxValue)) : 0;

    return {
      ...general,
      title: general?.title || fieldLabel(fieldProps, yField),
      primaryLabel: fieldLabel(fieldProps, yField),
      extraLabel: extraField ? fieldLabel(fieldProps, extraField) : undefined,
      value: latestValue,
      hasValue,
      plotType,
      color,
      extraColor,
      smooth: general?.smooth !== false,
      showTrend: general?.showTrend !== false,
      showStats: general?.showStats !== false,
      showMinMaxMarkers: general?.showMinMaxMarkers !== false,
      points,
      ringPercent,
      stats: { min, max, avg, minIndex, maxIndex },
      trend,
    };
  }
}
