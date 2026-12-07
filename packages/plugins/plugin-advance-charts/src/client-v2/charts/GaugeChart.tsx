/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState } from 'react';

import { Chart, ChartType, RenderProps } from '@nocobase/plugin-data-visualization/client-v2';
import { Empty, Flex, Tag, Typography, theme } from 'antd';

import { useT, tExpr } from '../locale';
import {
  booleanConfig,
  fieldConfig,
  fieldLabel,
  formatMetric,
  formatNumber,
  getMeasureField,
  hasNumericValue,
  inputConfig,
  isValidPlotColor,
  numberConfig,
  percentNumberConfig,
  toNumber,
} from './utils';

const { Text } = Typography;

type GaugeStatus = 'healthy' | 'warning' | 'critical';

type GaugeChartProps = {
  title?: string;
  percent: number;
  displayValue: number;
  hasValue: boolean;
  minValue: number;
  maxValue: number;
  targetValue?: number;
  targetPercent?: number;
  unit: string;
  precision?: number;
  compact?: boolean;
  color?: string;
  showThresholds?: boolean;
  warningThreshold: number;
  dangerThreshold: number;
  invertThresholds?: boolean;
  status: GaugeStatus;
};

const START_DEG = 150;
const SWEEP_DEG = 240;

function polarToCartesian(cx: number, cy: number, radius: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, radius: number, startDeg: number, endDeg: number): string {
  const delta = Math.abs(endDeg - startDeg);
  if (delta < 0.01) {
    return '';
  }
  const start = polarToCartesian(cx, cy, radius, startDeg);
  const end = polarToCartesian(cx, cy, radius, endDeg);
  const largeArc = delta > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(
    2,
  )} ${end.y.toFixed(2)}`;
}

const buildCenterText = (percent: number) => `${Math.round(percent * 1000) / 10}%`;

const STATUS_COLORS: Record<GaugeStatus, string> = {
  healthy: '#52c41a',
  warning: '#faad14',
  critical: '#ff4d4f',
};

const GaugeChartComponent = React.forwardRef<HTMLDivElement, GaugeChartProps>(
  (
    {
      title,
      percent,
      displayValue,
      hasValue,
      minValue,
      maxValue,
      targetValue,
      targetPercent,
      unit,
      precision,
      compact,
      color,
      showThresholds = true,
      warningThreshold = 60,
      dangerThreshold = 85,
      invertThresholds = false,
      status = 'healthy',
    },
    ref,
  ) => {
    const t = useT();
    const { token } = theme.useToken();
    const [hovered, setHovered] = useState(false);

    if (!hasValue) {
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

    const activeColor = color || (showThresholds ? STATUS_COLORS[status] : '#30bf78');
    const width = 260;
    const height = 200;
    const cx = 130;
    const cy = 114;
    const radius = 78;
    const endDeg = START_DEG + SWEEP_DEG;
    const valueDeg = START_DEG + SWEEP_DEG * Math.max(0, Math.min(1, percent));

    const warnFrac = Math.max(0, Math.min(1, warningThreshold / 100));
    const dangerFrac = Math.max(warnFrac, Math.min(1, dangerThreshold / 100));
    const zone1End = START_DEG + SWEEP_DEG * warnFrac;
    const zone2End = START_DEG + SWEEP_DEG * dangerFrac;

    const pointerTip = polarToCartesian(cx, cy, radius - 18, valueDeg);
    const pointerTail = polarToCartesian(cx, cy, 12, valueDeg + 180);
    const midValue = minValue + (maxValue - minValue) / 2;

    const leftTick = polarToCartesian(cx, cy, radius + 16, START_DEG);
    const topTick = polarToCartesian(cx, cy, radius + 14, START_DEG + SWEEP_DEG / 2);
    const rightTick = polarToCartesian(cx, cy, radius + 16, endDeg);

    const statusLabel = status === 'healthy' ? t('Healthy') : status === 'warning' ? t('Warning') : t('Critical');
    const statusTagColor = status === 'healthy' ? 'success' : status === 'warning' ? 'warning' : 'error';

    const targetGap = targetValue !== undefined ? displayValue - targetValue : undefined;

    return (
      <div ref={ref}>
        <Flex justify="space-between" align="center" gap={8} style={{ marginBottom: 4 }}>
          {title ? <Text type="secondary">{title}</Text> : <span />}
          {showThresholds ? (
            <Tag color={statusTagColor} style={{ marginInlineEnd: 0 }}>
              {statusLabel}
            </Tag>
          ) : null}
        </Flex>

        <div
          style={{ display: 'flex', justifyContent: 'center', position: 'relative' }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`${title || 'Gauge'}: ${formatNumber(
              displayValue,
              precision,
              compact,
            )}${unit} (${buildCenterText(percent)})`}
            style={{ maxWidth: '100%', height: 'auto', overflow: 'visible' }}
          >
            {showThresholds ? (
              <g opacity={0.85}>
                <path
                  d={describeArc(cx, cy, radius + 13, START_DEG, zone1End)}
                  fill="none"
                  stroke={invertThresholds ? STATUS_COLORS.critical : STATUS_COLORS.healthy}
                  strokeWidth={4}
                  strokeLinecap="round"
                />
                <path
                  d={describeArc(cx, cy, radius + 13, zone1End, zone2End)}
                  fill="none"
                  stroke={STATUS_COLORS.warning}
                  strokeWidth={4}
                />
                <path
                  d={describeArc(cx, cy, radius + 13, zone2End, endDeg)}
                  fill="none"
                  stroke={invertThresholds ? STATUS_COLORS.healthy : STATUS_COLORS.critical}
                  strokeWidth={4}
                  strokeLinecap="round"
                />
              </g>
            ) : null}

            <path
              d={describeArc(cx, cy, radius, START_DEG, endDeg)}
              fill="none"
              stroke={token.colorFillSecondary}
              strokeWidth={16}
              strokeLinecap="round"
            />

            {percent > 0 ? (
              <path
                d={describeArc(cx, cy, radius, START_DEG, valueDeg)}
                fill="none"
                stroke={activeColor}
                strokeWidth={16}
                strokeLinecap="round"
              />
            ) : null}

            {targetPercent !== undefined
              ? (() => {
                  const targetDeg = START_DEG + SWEEP_DEG * Math.max(0, Math.min(1, targetPercent));
                  const innerPt = polarToCartesian(cx, cy, radius - 11, targetDeg);
                  const outerPt = polarToCartesian(cx, cy, radius + 11, targetDeg);
                  return (
                    <line
                      x1={innerPt.x}
                      y1={innerPt.y}
                      x2={outerPt.x}
                      y2={outerPt.y}
                      stroke={token.colorText}
                      strokeWidth={2.5}
                      strokeLinecap="round"
                    />
                  );
                })()
              : null}

            <line
              x1={pointerTail.x}
              y1={pointerTail.y}
              x2={pointerTip.x}
              y2={pointerTip.y}
              stroke={activeColor}
              strokeWidth={3.5}
              strokeLinecap="round"
            />
            <circle cx={cx} cy={cy} r={7} fill={activeColor} stroke={token.colorBgContainer} strokeWidth={2} />

            <text x={cx} y={cy + 36} textAnchor="middle" fill={token.colorText} fontSize={20} fontWeight={700}>
              {buildCenterText(percent)}
            </text>

            <text x={leftTick.x - 4} y={leftTick.y + 12} textAnchor="end" fill={token.colorTextSecondary} fontSize={11}>
              {formatNumber(minValue, 0, compact)}
            </text>
            <text x={topTick.x} y={topTick.y - 6} textAnchor="middle" fill={token.colorTextSecondary} fontSize={11}>
              {formatNumber(midValue, 0, compact)}
            </text>
            <text
              x={rightTick.x + 4}
              y={rightTick.y + 12}
              textAnchor="start"
              fill={token.colorTextSecondary}
              fontSize={11}
            >
              {formatNumber(maxValue, 0, compact)}
            </text>
          </svg>
        </div>

        <Flex justify="center" align="baseline" gap={6} wrap="wrap">
          <Text style={{ fontSize: 16, fontWeight: 600 }}>
            {formatNumber(displayValue, precision, compact)}
            {unit}
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            / {formatNumber(maxValue, precision, compact)}
            {unit}
          </Text>
        </Flex>

        {targetValue !== undefined ? (
          <Flex justify="center" gap={8} style={{ marginTop: 4 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('Target')}: {formatMetric(targetValue, { precision, compact, suffix: unit })}
              {targetGap !== undefined
                ? ` (${targetGap >= 0 ? '+' : ''}${formatMetric(targetGap, { precision, compact, suffix: unit })})`
                : ''}
            </Text>
          </Flex>
        ) : null}

        {hovered ? (
          <Flex
            justify="center"
            style={{
              marginTop: 6,
              padding: '2px 8px',
              borderRadius: 4,
              backgroundColor: token.colorFillQuaternary,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatNumber(displayValue, precision, compact)}
              {unit} · {buildCenterText(percent)} · [{formatNumber(minValue, 0, compact)} –{' '}
              {formatNumber(maxValue, 0, compact)}]
            </Text>
          </Flex>
        ) : null}
      </div>
    );
  },
);

GaugeChartComponent.displayName = 'GaugeChartComponent';

export class GaugeChart extends Chart {
  constructor() {
    super({
      name: 'gauge',
      title: tExpr('Gauge'),
      Component: GaugeChartComponent,
      enableAdvancedConfig: true,
      config: [
        fieldConfig('valueField', 'Value field'),
        fieldConfig('targetField', 'Target field', false),
        inputConfig('title', 'Title'),
        inputConfig('unit', 'Unit'),
        numberConfig('minValue', 'Min value', 0),
        numberConfig('maxValue', 'Max value', 100),
        numberConfig('targetValue', 'Target value'),
        inputConfig('color', 'Color'),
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
        booleanConfig('showThresholds', 'Show thresholds', true),
        percentNumberConfig('warningThreshold', 'Warning threshold', 60),
        percentNumberConfig('dangerThreshold', 'Danger threshold', 85),
        booleanConfig('invertThresholds', 'Invert trend color', false),
        booleanConfig('compact', 'Compact format', false),
      ],
    });
  }

  init: ChartType['init'] = (fields, { measures }) => {
    const valueField = getMeasureField(fields, measures);
    return {
      general: {
        valueField,
        title: '',
        unit: '',
        minValue: 0,
        maxValue: 100,
        precision: 0,
        showThresholds: true,
        warningThreshold: 60,
        dangerThreshold: 85,
        invertThresholds: false,
        compact: false,
      },
    };
  };

  getProps({ data, general, fieldProps }: RenderProps) {
    const rows = Array.isArray(data) ? data : [];
    const row = rows[0] || {};
    const valueField = general?.valueField;
    const hasValue = rows.length > 0 && hasNumericValue(row[valueField]);
    const value = toNumber(row[valueField]);
    const minValue = toNumber(general?.minValue, 0);
    const maxValue = toNumber(general?.maxValue, 100);
    const span = maxValue - minValue;
    const percent = span > 0 ? Math.min(1, Math.max(0, (value - minValue) / span)) : 0;

    const rawTarget =
      general?.targetField && hasNumericValue(row[general.targetField])
        ? toNumber(row[general.targetField])
        : hasNumericValue(general?.targetValue)
          ? toNumber(general?.targetValue)
          : undefined;
    const targetPercent =
      rawTarget !== undefined && span > 0 ? Math.min(1, Math.max(0, (rawTarget - minValue) / span)) : undefined;

    const warningThreshold = Math.max(0, Math.min(100, toNumber(general?.warningThreshold, 60)));
    const dangerThreshold = Math.max(warningThreshold, Math.min(100, toNumber(general?.dangerThreshold, 85)));
    const invertThresholds = Boolean(general?.invertThresholds);
    const pct100 = percent * 100;

    let status: GaugeStatus = 'healthy';
    if (invertThresholds) {
      status = pct100 >= dangerThreshold ? 'healthy' : pct100 >= warningThreshold ? 'warning' : 'critical';
    } else {
      status = pct100 >= dangerThreshold ? 'critical' : pct100 >= warningThreshold ? 'warning' : 'healthy';
    }

    const customColor = isValidPlotColor(general?.color) ? general.color.trim() : undefined;

    return {
      ...general,
      title: general?.title || fieldLabel(fieldProps, valueField),
      unit: general?.unit || '',
      displayValue: value,
      hasValue,
      minValue,
      maxValue,
      targetValue: rawTarget,
      targetPercent,
      percent,
      color: customColor,
      showThresholds: general?.showThresholds !== false,
      warningThreshold,
      dangerThreshold,
      invertThresholds,
      status,
    };
  }
}
