// SPDX-License-Identifier: Apache-2.0

import React, { useState } from 'react';

import { Chart, ChartType, RenderProps } from '@nocobase/plugin-data-visualization/client-v2';
import { Empty, Flex, Tag, Typography, theme } from 'antd';

import { useT, tExpr } from '../locale';
import {
  booleanConfig,
  CHART_PALETTE,
  fieldConfig,
  fieldLabel,
  formatMetric,
  formatNumber,
  getDimensionField,
  getMeasureField,
  hasNumericValue,
  inputConfig,
  isValidPlotColor,
  numberConfig,
  selectConfig,
  toNumber,
} from './utils';

const { Text } = Typography;

type RadarCoordinate = 'radar' | 'polar';

export type RadarSeriesData = {
  name: string;
  color: string;
  values: number[];
  average: number;
};

type RadarChartProps = {
  title?: string;
  unit?: string;
  precision?: number;
  compact?: boolean;
  coordinateType: RadarCoordinate;
  categories: string[];
  series: RadarSeriesData[];
  maxScale: number;
  showArea?: boolean;
  showPoints?: boolean;
  showValues?: boolean;
  showSummary?: boolean;
};

const COORDINATE_OPTIONS: { label: string; value: RadarCoordinate }[] = [
  { label: 'Radial', value: 'radar' },
  { label: 'Polar', value: 'polar' },
];

const RING_COUNT = 4;

const RadarChartComponent = React.forwardRef<HTMLDivElement, RadarChartProps>(
  (
    {
      title,
      unit = '',
      precision,
      compact,
      coordinateType = 'radar',
      categories,
      series,
      maxScale,
      showArea = true,
      showPoints = true,
      showValues = false,
      showSummary = true,
    },
    ref,
  ) => {
    const t = useT();
    const { token } = theme.useToken();
    const [activeAxis, setActiveAxis] = useState<number | null>(null);
    const [hiddenSeries, setHiddenSeries] = useState<string[]>([]);

    if (categories.length === 0 || series.length === 0) {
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

    const visibleSeries = series.filter((item) => !hiddenSeries.includes(item.name));
    const width = 340;
    const height = 280;
    const cx = width / 2;
    const cy = height / 2;
    const radius = 92;
    const count = categories.length;
    const effectiveMax = maxScale > 0 ? maxScale : 1;

    const getAngle = (index: number) => -Math.PI / 2 + (index * 2 * Math.PI) / count;
    const getCoord = (index: number, valueRatio: number) => {
      const angle = getAngle(index);
      const r = Math.max(0, Math.min(1, valueRatio)) * radius;
      return {
        x: cx + r * Math.cos(angle),
        y: cy + r * Math.sin(angle),
      };
    };

    const toggleSeries = (name: string) => {
      setHiddenSeries((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]));
    };

    const firstVisible = visibleSeries[0];
    let strongestIndex = 0;
    let weakestIndex = 0;
    if (firstVisible && firstVisible.values.length > 0) {
      firstVisible.values.forEach((val, idx) => {
        if (val > firstVisible.values[strongestIndex]) strongestIndex = idx;
        if (val < firstVisible.values[weakestIndex]) weakestIndex = idx;
      });
    }

    return (
      <div ref={ref}>
        {title ? (
          <Text type="secondary" style={{ display: 'block', marginBottom: 6 }}>
            {title}
          </Text>
        ) : null}

        {series.length > 1 ? (
          <Flex justify="center" gap={12} wrap="wrap" style={{ marginBottom: 4 }}>
            {series.map((item) => {
              const isHidden = hiddenSeries.includes(item.name);
              return (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => toggleSeries(item.name)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    border: 'none',
                    background: 'transparent',
                    padding: '2px 4px',
                    cursor: 'pointer',
                    opacity: isHidden ? 0.45 : 1,
                    color: token.colorText,
                    fontSize: 12,
                  }}
                  aria-pressed={!isHidden}
                >
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: '50%',
                      backgroundColor: item.color,
                      display: 'inline-block',
                    }}
                  />
                  <span style={{ textDecoration: isHidden ? 'line-through' : 'none' }}>{item.name}</span>
                </button>
              );
            })}
          </Flex>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={title || 'Radar chart'}
            style={{ maxWidth: '100%', height: 'auto', overflow: 'visible' }}
          >
            {/* Concentric grid rings */}
            {Array.from({ length: RING_COUNT }, (_, ringIdx) => {
              const ratio = (ringIdx + 1) / RING_COUNT;
              if (coordinateType === 'polar' || count < 3) {
                return (
                  <circle
                    key={`ring-${ringIdx}`}
                    cx={cx}
                    cy={cy}
                    r={radius * ratio}
                    fill="none"
                    stroke={token.colorBorderSecondary}
                    strokeDasharray={ringIdx < RING_COUNT - 1 ? '3 3' : undefined}
                  />
                );
              }
              const polygonPts = categories
                .map((_, idx) => {
                  const pt = getCoord(idx, ratio);
                  return `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`;
                })
                .join(' ');
              return (
                <polygon
                  key={`ring-${ringIdx}`}
                  points={polygonPts}
                  fill="none"
                  stroke={token.colorBorderSecondary}
                  strokeDasharray={ringIdx < RING_COUNT - 1 ? '3 3' : undefined}
                />
              );
            })}

            {/* Radial axis spokes & labels */}
            {categories.map((cat, idx) => {
              const outer = getCoord(idx, 1);
              const labelPt = getCoord(idx, 1.2);
              const angle = getAngle(idx);
              const cos = Math.cos(angle);
              const textAnchor = Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end';
              const isActive = activeAxis === idx;

              return (
                <g key={`axis-${cat}-${idx}`}>
                  <line
                    x1={cx}
                    y1={cy}
                    x2={outer.x}
                    y2={outer.y}
                    stroke={isActive ? token.colorPrimary : token.colorBorderSecondary}
                    strokeWidth={isActive ? 1.8 : 1}
                  />
                  <text
                    x={labelPt.x}
                    y={labelPt.y}
                    textAnchor={textAnchor}
                    dominantBaseline="middle"
                    fill={isActive ? token.colorPrimary : token.colorTextSecondary}
                    fontSize={11}
                    fontWeight={isActive ? 700 : 500}
                  >
                    {cat}
                  </text>
                </g>
              );
            })}

            {/* Scale ring tick labels */}
            {Array.from({ length: RING_COUNT }, (_, ringIdx) => {
              const ratio = (ringIdx + 1) / RING_COUNT;
              const tickVal = effectiveMax * ratio;
              return (
                <text
                  key={`tick-${ringIdx}`}
                  x={cx + 4}
                  y={cy - radius * ratio + 3}
                  fill={token.colorTextTertiary}
                  fontSize={9}
                >
                  {formatNumber(tickVal, 0, compact)}
                </text>
              );
            })}

            {/* Series polygons & vertices */}
            {visibleSeries.map((item) => {
              const coords = item.values.map((val, idx) => getCoord(idx, val / effectiveMax));
              const pointsAttr = coords.map((pt) => `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join(' ');

              return (
                <g key={`series-${item.name}`}>
                  {count >= 3 ? (
                    <polygon
                      points={pointsAttr}
                      fill={showArea ? item.color : 'none'}
                      fillOpacity={showArea ? 0.18 : 0}
                      stroke={item.color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                    />
                  ) : count === 2 ? (
                    <line
                      x1={coords[0].x}
                      y1={coords[0].y}
                      x2={coords[1].x}
                      y2={coords[1].y}
                      stroke={item.color}
                      strokeWidth={2.2}
                    />
                  ) : null}

                  {showPoints || count === 1
                    ? coords.map((pt, idx) => (
                        <circle
                          key={`${item.name}-pt-${idx}`}
                          cx={pt.x}
                          cy={pt.y}
                          r={activeAxis === idx ? 5 : 3.5}
                          fill={item.color}
                          stroke={token.colorBgContainer}
                          strokeWidth={1.5}
                        />
                      ))
                    : null}

                  {showValues
                    ? coords.map((pt, idx) => (
                        <text
                          key={`${item.name}-val-${idx}`}
                          x={pt.x}
                          y={pt.y - 8}
                          textAnchor="middle"
                          fill={token.colorText}
                          fontSize={10}
                          fontWeight={600}
                        >
                          {formatNumber(item.values[idx], precision, compact)}
                        </text>
                      ))
                    : null}
                </g>
              );
            })}

            {/* Interactive axis hit targets */}
            {categories.map((cat, idx) => {
              const outer = getCoord(idx, 1.05);
              const hitCenter = { x: (cx + outer.x) / 2, y: (cy + outer.y) / 2 };
              return (
                <g key={`hit-${cat}-${idx}`}>
                  <line
                    x1={cx}
                    y1={cy}
                    x2={outer.x}
                    y2={outer.y}
                    stroke="transparent"
                    strokeWidth={22}
                    tabIndex={0}
                    role="button"
                    aria-label={cat}
                    style={{ cursor: 'pointer', outline: 'none' }}
                    onMouseEnter={() => setActiveAxis(idx)}
                    onMouseLeave={() => setActiveAxis(null)}
                    onFocus={() => setActiveAxis(idx)}
                    onBlur={() => setActiveAxis(null)}
                  />
                  <circle
                    cx={hitCenter.x}
                    cy={hitCenter.y}
                    r={10}
                    fill="transparent"
                    style={{ pointerEvents: 'none' }}
                  />
                </g>
              );
            })}
          </svg>
        </div>

        {activeAxis !== null && categories[activeAxis] !== undefined ? (
          <Flex
            justify="space-between"
            align="center"
            wrap="wrap"
            gap={8}
            style={{
              marginTop: 6,
              padding: '4px 8px',
              borderRadius: 4,
              backgroundColor: token.colorFillQuaternary,
              fontSize: 12,
            }}
          >
            <Text strong>{categories[activeAxis]}</Text>
            <Flex gap={10} wrap="wrap">
              {visibleSeries.map((item) => (
                <Text key={item.name} style={{ fontSize: 12, color: item.color }}>
                  {visibleSeries.length > 1 ? `${item.name}: ` : ''}
                  <strong>{formatMetric(item.values[activeAxis], { precision, compact, suffix: unit })}</strong>
                </Text>
              ))}
            </Flex>
          </Flex>
        ) : null}

        {showSummary && visibleSeries.length > 0 ? (
          <Flex
            justify="space-between"
            align="center"
            wrap="wrap"
            gap={8}
            style={{
              marginTop: 8,
              paddingTop: 6,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            {visibleSeries.length === 1 && firstVisible ? (
              <>
                <Tag color="success" style={{ marginInlineEnd: 0 }}>
                  {t('Max')}: {categories[strongestIndex]} (
                  {formatMetric(firstVisible.values[strongestIndex], { precision, compact, suffix: unit })})
                </Tag>
                <Tag color="default" style={{ marginInlineEnd: 0 }}>
                  {t('Min')}: {categories[weakestIndex]} (
                  {formatMetric(firstVisible.values[weakestIndex], { precision, compact, suffix: unit })})
                </Tag>
              </>
            ) : (
              visibleSeries.map((item) => (
                <Text key={item.name} type="secondary" style={{ fontSize: 12 }}>
                  <span style={{ color: item.color, fontWeight: 600 }}>{item.name}</span> · {t('Avg')}:{' '}
                  {formatMetric(item.average, { precision, compact, suffix: unit })}
                </Text>
              ))
            )}
          </Flex>
        ) : null}
      </div>
    );
  },
);

RadarChartComponent.displayName = 'RadarChartComponent';

export class RadarChart extends Chart {
  constructor() {
    super({
      name: 'radar',
      title: tExpr('Radar'),
      Component: RadarChartComponent,
      enableAdvancedConfig: true,
      config: [
        fieldConfig('xField', 'Category field'),
        fieldConfig('yField', 'Value field'),
        fieldConfig('seriesField', 'Series field', false),
        inputConfig('title', 'Title'),
        inputConfig('unit', 'Unit'),
        selectConfig('coordinateType', 'Coordinate', COORDINATE_OPTIONS, 'radar'),
        numberConfig('maxValue', 'Max value'),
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
        booleanConfig('showArea', 'Show area', true),
        booleanConfig('showPoints', 'Show points', true),
        booleanConfig('showValues', 'Show values', false),
        booleanConfig('showSummary', 'Show summary', true),
        booleanConfig('compact', 'Compact format', false),
      ],
    });
  }

  init: ChartType['init'] = (fields, { measures, dimensions }) => ({
    general: {
      xField: getDimensionField(fields, dimensions),
      yField: getMeasureField(fields, measures),
      title: '',
      unit: '',
      coordinateType: 'radar',
      precision: 0,
      showArea: true,
      showPoints: true,
      showValues: false,
      showSummary: true,
      compact: false,
    },
  });

  getProps({ data, general, fieldProps }: RenderProps) {
    const source = Array.isArray(data) ? data : [];
    const xField = general?.xField;
    const yField = general?.yField;
    const seriesField = general?.seriesField;
    const defaultSeriesName = fieldLabel(fieldProps, yField) || yField || 'Series';

    const categories: string[] = [];
    const categorySet = new Set<string>();
    const seriesOrder: string[] = [];
    const seriesBuckets = new Map<string, Map<string, number>>();

    source.forEach((row) => {
      const cat = String(row?.[xField] ?? '');
      if (!cat && !hasNumericValue(row?.[yField])) {
        return;
      }
      if (!categorySet.has(cat)) {
        categorySet.add(cat);
        categories.push(cat);
      }
      const sName =
        seriesField &&
        row?.[seriesField] !== undefined &&
        row?.[seriesField] !== null &&
        String(row[seriesField]) !== ''
          ? String(row[seriesField])
          : defaultSeriesName;
      if (!seriesBuckets.has(sName)) {
        seriesBuckets.set(sName, new Map());
        seriesOrder.push(sName);
      }
      const valueMap = seriesBuckets.get(sName);
      if (valueMap) {
        valueMap.set(cat, toNumber(row?.[yField]));
      }
    });

    const singleColor = isValidPlotColor(general?.color) ? general.color.trim() : undefined;
    const series: RadarSeriesData[] = seriesOrder.map((name, idx) => {
      const map = seriesBuckets.get(name);
      const values = categories.map((cat) => map?.get(cat) ?? 0);
      const average = values.length > 0 ? values.reduce((acc, val) => acc + val, 0) / values.length : 0;
      const color = idx === 0 && singleColor ? singleColor : CHART_PALETTE[idx % CHART_PALETTE.length];
      return { name, color, values, average };
    });

    const allValues = series.flatMap((item) => item.values);
    const dataMax = allValues.length > 0 ? Math.max(...allValues) : 0;
    const configuredMax = hasNumericValue(general?.maxValue) ? toNumber(general?.maxValue) : undefined;
    const maxScale = configuredMax && configuredMax > 0 ? configuredMax : dataMax > 0 ? dataMax : 100;

    return {
      ...general,
      title: general?.title || fieldLabel(fieldProps, yField),
      unit: general?.unit || '',
      coordinateType: (general?.coordinateType || 'radar') as RadarCoordinate,
      categories,
      series,
      maxScale,
      showArea: general?.showArea !== false,
      showPoints: general?.showPoints !== false,
      showValues: Boolean(general?.showValues),
      showSummary: general?.showSummary !== false,
    };
  }
}
