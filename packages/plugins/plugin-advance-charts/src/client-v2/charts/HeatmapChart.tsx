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
import { Empty, Flex, Typography, theme } from 'antd';

import { useT, tExpr } from '../locale';
import {
  aggregateValues,
  booleanConfig,
  fieldConfig,
  fieldLabel,
  formatMetric,
  formatNumber,
  getContrastTextColor,
  getDimensionField,
  getMeasureField,
  getSecondDimensionField,
  hasNumericValue,
  HEATMAP_PALETTES,
  HeatmapPaletteKey,
  inputConfig,
  interpolateColorScale,
  parseColorRange,
  selectConfig,
  toNumber,
} from './utils';

const { Text } = Typography;

type HeatmapAggregation = 'sum' | 'avg' | 'max' | 'min' | 'count';
type HeatmapShape = 'point' | 'rounded' | 'circle';

type HeatmapCell = {
  x: string;
  y: string;
  value: number;
  count: number;
};

type HeatmapChartProps = {
  title?: string;
  unit?: string;
  precision?: number;
  compact?: boolean;
  shape: HeatmapShape;
  palette: string[];
  showValues?: boolean;
  showSummary?: boolean;
  xCategories: string[];
  yCategories: string[];
  cells: HeatmapCell[];
  stats: {
    min: number;
    max: number;
    avg: number;
    total: number;
  };
};

const SHAPE_OPTIONS: { label: string; value: HeatmapShape }[] = [
  { label: 'Square', value: 'point' },
  { label: 'Rounded', value: 'rounded' },
  { label: 'Circle', value: 'circle' },
];

const PALETTE_OPTIONS: { label: string; value: HeatmapPaletteKey }[] = [
  { label: 'Blue', value: 'blue' },
  { label: 'Green', value: 'green' },
  { label: 'Warm', value: 'warm' },
  { label: 'Purple', value: 'purple' },
  { label: 'Diverging', value: 'diverging' },
];

const AGGREGATION_OPTIONS: { label: string; value: HeatmapAggregation }[] = [
  { label: 'Sum', value: 'sum' },
  { label: 'Average', value: 'avg' },
  { label: 'Max', value: 'max' },
  { label: 'Min', value: 'min' },
  { label: 'Count', value: 'count' },
];

const HeatmapChartComponent = React.forwardRef<HTMLDivElement, HeatmapChartProps>(
  (
    {
      title,
      unit = '',
      precision,
      compact,
      shape = 'point',
      palette,
      showValues = true,
      showSummary = true,
      xCategories,
      yCategories,
      cells,
      stats,
    },
    ref,
  ) => {
    const t = useT();
    const { token } = theme.useToken();
    const [hoveredCell, setHoveredCell] = useState<{ x: string; y: string } | null>(null);

    if (xCategories.length === 0 || yCategories.length === 0 || cells.length === 0) {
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

    const cellMap = new Map<string, HeatmapCell>();
    const rowTotals = new Map<string, number>();
    cells.forEach((cell) => {
      cellMap.set(`${cell.y}:::${cell.x}`, cell);
      rowTotals.set(cell.y, (rowTotals.get(cell.y) ?? 0) + cell.value);
    });

    const span = stats.max - stats.min;
    const activeCell = hoveredCell ? cellMap.get(`${hoveredCell.y}:::${hoveredCell.x}`) : undefined;
    const activeRowTotal = activeCell ? rowTotals.get(activeCell.y) ?? 0 : 0;

    return (
      <div ref={ref}>
        {title ? (
          <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
            {title}
          </Text>
        ) : null}

        <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
          <table
            role="grid"
            aria-label={title || 'Heatmap'}
            style={{
              borderCollapse: 'separate',
              borderSpacing: 3,
              width: '100%',
              minWidth: Math.max(240, xCategories.length * 48 + 90),
            }}
          >
            <thead>
              <tr>
                <th style={{ width: 96 }} />
                {xCategories.map((xCat) => {
                  const isColActive = hoveredCell?.x === xCat;
                  return (
                    <th
                      key={xCat}
                      style={{
                        fontSize: 11,
                        fontWeight: isColActive ? 700 : 500,
                        color: isColActive ? token.colorPrimary : token.colorTextSecondary,
                        textAlign: 'center',
                        padding: '2px 4px',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {xCat}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {yCategories.map((yCat) => {
                const isRowActive = hoveredCell?.y === yCat;
                return (
                  <tr key={yCat}>
                    <th
                      scope="row"
                      style={{
                        fontSize: 11,
                        fontWeight: isRowActive ? 700 : 500,
                        color: isRowActive ? token.colorPrimary : token.colorTextSecondary,
                        textAlign: 'right',
                        paddingRight: 8,
                        whiteSpace: 'nowrap',
                        maxWidth: 120,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={yCat}
                    >
                      {yCat}
                    </th>
                    {xCategories.map((xCat) => {
                      const cell = cellMap.get(`${yCat}:::${xCat}`);
                      const ratio = cell ? (span > 0 ? (cell.value - stats.min) / span : 0.65) : 0;
                      const fillColor = cell ? interpolateColorScale(ratio, palette) : token.colorFillQuaternary;
                      const textColor = cell ? getContrastTextColor(fillColor) : token.colorTextQuaternary;
                      const isHovered = hoveredCell?.x === xCat && hoveredCell?.y === yCat;
                      const formatted = cell ? `${formatNumber(cell.value, precision, compact)}${unit}` : '—';

                      if (shape === 'circle') {
                        const circleDiameter = cell ? Math.round(14 + ratio * 18) : 8;
                        return (
                          <td
                            key={`${yCat}-${xCat}`}
                            style={{
                              height: 38,
                              textAlign: 'center',
                              verticalAlign: 'middle',
                              borderRadius: 4,
                              outline: isHovered ? `2px solid ${token.colorPrimary}` : undefined,
                              cursor: cell ? 'pointer' : 'default',
                            }}
                            tabIndex={cell ? 0 : undefined}
                            aria-label={`${yCat} × ${xCat}: ${formatted}`}
                            onMouseEnter={() => cell && setHoveredCell({ x: xCat, y: yCat })}
                            onMouseLeave={() => setHoveredCell(null)}
                            onFocus={() => cell && setHoveredCell({ x: xCat, y: yCat })}
                            onBlur={() => setHoveredCell(null)}
                          >
                            <div
                              style={{
                                width: circleDiameter,
                                height: circleDiameter,
                                margin: '0 auto',
                                borderRadius: '50%',
                                backgroundColor: fillColor,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 10,
                                fontWeight: 600,
                                color: textColor,
                              }}
                            >
                              {showValues && cell && circleDiameter >= 22 ? formatted : null}
                            </div>
                          </td>
                        );
                      }

                      return (
                        <td
                          key={`${yCat}-${xCat}`}
                          tabIndex={cell ? 0 : undefined}
                          aria-label={`${yCat} × ${xCat}: ${formatted}`}
                          onMouseEnter={() => cell && setHoveredCell({ x: xCat, y: yCat })}
                          onMouseLeave={() => setHoveredCell(null)}
                          onFocus={() => cell && setHoveredCell({ x: xCat, y: yCat })}
                          onBlur={() => setHoveredCell(null)}
                          style={{
                            height: 36,
                            minWidth: 44,
                            padding: '2px 4px',
                            textAlign: 'center',
                            verticalAlign: 'middle',
                            backgroundColor: fillColor,
                            color: textColor,
                            borderRadius: shape === 'rounded' ? 8 : 3,
                            fontSize: 11,
                            fontWeight: 600,
                            outline: isHovered ? `2px solid ${token.colorText}` : undefined,
                            cursor: cell ? 'pointer' : 'default',
                          }}
                        >
                          {showValues && cell ? formatted : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {activeCell ? (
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
            <Text strong>
              {activeCell.y} × {activeCell.x}
            </Text>
            <Flex gap={12} wrap="wrap">
              <Text strong>{formatMetric(activeCell.value, { precision, compact, suffix: unit })}</Text>
              {activeRowTotal > 0 ? (
                <Text type="secondary">
                  {formatNumber((activeCell.value / activeRowTotal) * 100, 1)}% {t('of row')}
                </Text>
              ) : null}
              {stats.total > 0 ? (
                <Text type="secondary">
                  {formatNumber((activeCell.value / stats.total) * 100, 1)}% {t('of total')}
                </Text>
              ) : null}
            </Flex>
          </Flex>
        ) : null}

        <Flex justify="space-between" align="center" wrap="wrap" gap={12} style={{ marginTop: 8 }}>
          <Flex align="center" gap={6}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {formatMetric(stats.min, { precision, compact, suffix: unit })}
            </Text>
            <div
              style={{
                width: 88,
                height: 8,
                borderRadius: 4,
                background: `linear-gradient(to right, ${palette.join(', ')})`,
              }}
            />
            <Text type="secondary" style={{ fontSize: 11 }}>
              {formatMetric(stats.max, { precision, compact, suffix: unit })}
            </Text>
          </Flex>

          {showSummary ? (
            <Flex gap={12} wrap="wrap">
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t('Avg')}: {formatMetric(stats.avg, { precision, compact, suffix: unit })}
              </Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t('Total')}: {formatMetric(stats.total, { precision, compact, suffix: unit })}
              </Text>
            </Flex>
          ) : null}
        </Flex>
      </div>
    );
  },
);

HeatmapChartComponent.displayName = 'HeatmapChartComponent';

// Heatmap fills the gap left when a query has two categorical dimensions instead of a single series.
export class HeatmapChart extends Chart {
  constructor() {
    super({
      name: 'heatmap',
      title: tExpr('Heatmap'),
      Component: HeatmapChartComponent,
      enableAdvancedConfig: true,
      config: [
        fieldConfig('xField', 'Category field'),
        fieldConfig('yField', 'Row field'),
        fieldConfig('valueField', 'Value field'),
        inputConfig('title', 'Title'),
        inputConfig('unit', 'Unit'),
        selectConfig('aggregation', 'Aggregation', AGGREGATION_OPTIONS, 'sum'),
        selectConfig('shape', 'Shape', SHAPE_OPTIONS, 'point'),
        selectConfig('colorScheme', 'Color scheme', PALETTE_OPTIONS, 'blue'),
        inputConfig('colorRange', 'Custom color range'),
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
        booleanConfig('showValues', 'Show values', true),
        booleanConfig('showSummary', 'Show summary', true),
        booleanConfig('compact', 'Compact format', false),
      ],
    });
  }

  init: ChartType['init'] = (fields, { dimensions, measures }) => ({
    general: {
      xField: getDimensionField(fields, dimensions),
      yField: getSecondDimensionField(fields, dimensions),
      valueField: getMeasureField(fields, measures),
      title: '',
      unit: '',
      aggregation: 'sum',
      shape: 'point',
      colorScheme: 'blue',
      precision: 0,
      showValues: true,
      showSummary: true,
      compact: false,
    },
  });

  getProps({ data, general, fieldProps }: RenderProps) {
    const source = Array.isArray(data) ? data : [];
    const xField = general?.xField;
    const yField = general?.yField;
    const valueField = general?.valueField;
    const aggregation: HeatmapAggregation = general?.aggregation || 'sum';

    const xCategories: string[] = [];
    const yCategories: string[] = [];
    const xSet = new Set<string>();
    const ySet = new Set<string>();
    const buckets = new Map<string, { x: string; y: string; values: number[] }>();

    source.forEach((row) => {
      const x = String(row?.[xField] ?? '');
      const y = String(row?.[yField] ?? '');
      if (!x && !y && !hasNumericValue(row?.[valueField])) {
        return;
      }
      if (!xSet.has(x)) {
        xSet.add(x);
        xCategories.push(x);
      }
      if (!ySet.has(y)) {
        ySet.add(y);
        yCategories.push(y);
      }
      const key = `${y}:::${x}`;
      const existing = buckets.get(key) ?? { x, y, values: [] };
      existing.values.push(toNumber(row?.[valueField]));
      buckets.set(key, existing);
    });

    const cells: HeatmapCell[] = Array.from(buckets.values()).map((bucket) => ({
      x: bucket.x,
      y: bucket.y,
      value: aggregateValues(bucket.values, aggregation) ?? 0,
      count: bucket.values.length,
    }));

    const values = cells.map((cell) => cell.value);
    const min = values.length ? Math.min(...values) : 0;
    const max = values.length ? Math.max(...values) : 0;
    const total = values.reduce((acc, value) => acc + value, 0);
    const avg = values.length ? total / values.length : 0;

    const paletteKey = (general?.colorScheme || 'blue') as HeatmapPaletteKey;
    const customRange = parseColorRange(general?.colorRange);
    const palette = customRange || [...(HEATMAP_PALETTES[paletteKey] || HEATMAP_PALETTES.blue)];

    return {
      ...general,
      title: general?.title || fieldLabel(fieldProps, valueField),
      unit: general?.unit || '',
      shape: (general?.shape || 'point') as HeatmapShape,
      palette,
      showValues: general?.showValues !== false,
      showSummary: general?.showSummary !== false,
      xCategories,
      yCategories,
      cells,
      stats: { min, max, avg, total },
    };
  }
}
