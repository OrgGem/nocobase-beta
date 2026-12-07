/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';

import { ArrowDownOutlined, ArrowUpOutlined, MinusOutlined } from '@ant-design/icons';
import { Chart, ChartType, RenderProps } from '@nocobase/plugin-data-visualization/client-v2';
import { Empty, Flex, Progress, Statistic, Tag, Tooltip, Typography } from 'antd';

import { useT, tExpr } from '../locale';
import {
  AggregationMode,
  aggregateValues,
  computeDelta,
  fieldConfig,
  fieldLabel,
  formatMetric,
  formatNumber,
  getMeasureField,
  hasNumericValue,
  inputConfig,
  isSafeLink,
  isValidPlotColor,
  numberConfig,
  selectConfig,
  booleanConfig,
  toNumber,
} from './utils';

const { Text } = Typography;

type ComparisonInfo = {
  baseline: number;
  diff: number;
  percent: number | null;
  direction: 'up' | 'down' | 'flat';
  label?: string;
};

type TargetInfo = {
  target: number;
  percent: number;
  actualPercent: number;
  label?: string;
};

type AdvancedStatisticProps = {
  title?: string;
  value?: unknown;
  hasValue?: boolean;
  prefix?: string;
  suffix?: string;
  precision?: number;
  compact?: boolean;
  color?: string;
  link?: string;
  secondaryText?: string;
  aggregation?: AggregationMode;
  rowCount?: number;
  comparison?: ComparisonInfo | null;
  invertTrendColor?: boolean;
  targetInfo?: TargetInfo | null;
};

const AGGREGATION_OPTIONS: { label: string; value: AggregationMode }[] = [
  { label: 'First', value: 'first' },
  { label: 'Last', value: 'last' },
  { label: 'Sum', value: 'sum' },
  { label: 'Average', value: 'avg' },
  { label: 'Min', value: 'min' },
  { label: 'Max', value: 'max' },
  { label: 'Count', value: 'count' },
];

const AdvancedStatisticComponent = React.forwardRef<HTMLDivElement, AdvancedStatisticProps>(
  (
    {
      title,
      value,
      hasValue = true,
      prefix,
      suffix,
      precision,
      compact,
      color,
      link,
      secondaryText,
      rowCount = 0,
      comparison,
      invertTrendColor = false,
      targetInfo,
    },
    ref,
  ) => {
    const t = useT();

    if (!hasValue && rowCount === 0) {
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

    const displayValue = hasValue ? formatNumber(value, precision, compact) : '—';
    const validColor = isValidPlotColor(color) ? color.trim() : undefined;

    const renderComparison = () => {
      if (!comparison) return null;
      const { direction, diff, percent, baseline, label } = comparison;
      let tagColor: 'success' | 'error' | 'default' = 'default';
      if (direction === 'up') {
        tagColor = invertTrendColor ? 'error' : 'success';
      } else if (direction === 'down') {
        tagColor = invertTrendColor ? 'success' : 'error';
      }

      const icon =
        direction === 'up' ? <ArrowUpOutlined /> : direction === 'down' ? <ArrowDownOutlined /> : <MinusOutlined />;
      const signedDiff = `${diff > 0 ? '+' : ''}${formatMetric(diff, { precision, compact, prefix, suffix })}`;
      const percentText = percent !== null ? `${percent > 0 ? '+' : ''}${formatNumber(percent, 1)}%` : null;

      return (
        <Tooltip title={`${label || t('Baseline')}: ${formatMetric(baseline, { precision, compact, prefix, suffix })}`}>
          <Tag color={tagColor} icon={icon} style={{ marginInlineEnd: 0 }}>
            {percentText ? `${percentText} (${signedDiff})` : signedDiff}
          </Tag>
        </Tooltip>
      );
    };

    const content = (
      <div>
        <Flex align="flex-start" justify="space-between" gap={8} wrap="wrap">
          <Statistic
            title={title}
            value={displayValue}
            prefix={hasValue ? prefix : undefined}
            suffix={hasValue ? suffix : undefined}
            valueStyle={validColor ? { color: validColor } : undefined}
          />
          {renderComparison()}
        </Flex>

        {targetInfo ? (
          <div style={{ marginTop: 8 }}>
            <Flex justify="space-between" align="center" gap={8}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {targetInfo.label || t('Target')}:{' '}
                {formatMetric(targetInfo.target, { precision, compact, prefix, suffix })}
              </Text>
              <Text strong style={{ fontSize: 12 }}>
                {formatNumber(targetInfo.actualPercent, 1)}%
              </Text>
            </Flex>
            <Progress
              percent={targetInfo.percent}
              size="small"
              showInfo={false}
              strokeColor={validColor}
              status={targetInfo.actualPercent >= 100 && !validColor ? 'success' : 'normal'}
            />
          </div>
        ) : null}

        {secondaryText ? (
          <Text type="secondary" style={{ display: 'block', marginTop: 6, fontSize: 12 }}>
            {secondaryText}
          </Text>
        ) : null}
      </div>
    );

    if (!link) {
      return <div ref={ref}>{content}</div>;
    }

    return (
      <div ref={ref}>
        <a href={link} target="_blank" rel="noreferrer" style={{ display: 'block', textDecoration: 'none' }}>
          {content}
        </a>
      </div>
    );
  },
);

AdvancedStatisticComponent.displayName = 'AdvancedStatisticComponent';

export class AdvancedStatistic extends Chart {
  constructor() {
    super({
      name: 'advanced-statistic',
      title: tExpr('Advanced Statistic Card'),
      Component: AdvancedStatisticComponent,
      enableAdvancedConfig: true,
      config: [
        fieldConfig('field', 'Metric field'),
        selectConfig('aggregation', 'Aggregation', AGGREGATION_OPTIONS, 'first'),
        fieldConfig('compareField', 'Compare field', false),
        fieldConfig('targetField', 'Target field', false),
        numberConfig('targetValue', 'Target value'),
        inputConfig('title', 'Title'),
        inputConfig('prefix', 'Prefix'),
        inputConfig('suffix', 'Suffix'),
        inputConfig('color', 'Color'),
        inputConfig('link', 'Link'),
        inputConfig('secondaryText', 'Secondary text'),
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
        booleanConfig('compact', 'Compact format', false),
        booleanConfig('showComparison', 'Show comparison', false),
        booleanConfig('invertTrendColor', 'Invert trend color', false),
      ],
    });
  }

  init: ChartType['init'] = (fields, { measures }) => {
    // `field` is a chart-field config, so it is validated against the query and can be pruned; the
    // title is only a fallback shown above the value, so it must not shadow the real field label.
    const field = getMeasureField(fields, measures);
    return {
      general: {
        field,
        aggregation: 'first',
        title: '',
        precision: 0,
        compact: false,
        showComparison: false,
        invertTrendColor: false,
      },
    };
  };

  getProps({ data, general, fieldProps }: RenderProps) {
    const rows = Array.isArray(data) ? data : [];
    const field = general?.field;
    const aggregation: AggregationMode = general?.aggregation || 'first';
    const numericValues = rows
      .map((row) => row?.[field])
      .filter(hasNumericValue)
      .map((val) => toNumber(val));

    const aggregated = aggregation === 'count' ? rows.length : aggregateValues(numericValues, aggregation);
    const hasValue = aggregated !== null && (aggregation !== 'count' || rows.length > 0);
    const primaryValue = hasValue ? aggregated : undefined;

    let comparison: ComparisonInfo | null = null;
    const compareField = general?.compareField;
    if (hasValue && typeof primaryValue === 'number') {
      if (compareField) {
        const compareValues = rows
          .map((row) => row?.[compareField])
          .filter(hasNumericValue)
          .map((val) => toNumber(val));
        const baseline = aggregateValues(compareValues, aggregation === 'count' ? 'first' : aggregation);
        if (baseline !== null) {
          comparison = {
            baseline,
            ...computeDelta(primaryValue, baseline),
            label: fieldLabel(fieldProps, compareField),
          };
        }
      } else if (general?.showComparison && rows.length >= 2 && hasNumericValue(rows[1]?.[field])) {
        const baseline = toNumber(rows[1]?.[field]);
        comparison = {
          baseline,
          ...computeDelta(primaryValue, baseline),
        };
      }
    }

    let targetInfo: TargetInfo | null = null;
    const targetField = general?.targetField;
    const row0 = rows[0] || {};
    const rawTarget = targetField && hasNumericValue(row0[targetField]) ? toNumber(row0[targetField]) : undefined;
    const fallbackTarget = hasNumericValue(general?.targetValue) ? toNumber(general?.targetValue) : undefined;
    const resolvedTarget = rawTarget ?? fallbackTarget;

    if (hasValue && typeof primaryValue === 'number' && resolvedTarget !== undefined && resolvedTarget > 0) {
      const actualPercent = Math.max(0, Number(((primaryValue / resolvedTarget) * 100).toFixed(2)));
      targetInfo = {
        target: resolvedTarget,
        actualPercent,
        percent: Math.min(100, actualPercent),
        label: targetField ? fieldLabel(fieldProps, targetField) : undefined,
      };
    }

    const validColor = isValidPlotColor(general?.color) ? general.color.trim() : undefined;

    return {
      ...general,
      title: general?.title || fieldLabel(fieldProps, field),
      value: primaryValue,
      hasValue,
      rowCount: rows.length,
      color: validColor,
      comparison,
      targetInfo,
      link: isSafeLink(general?.link) ? general.link.trim() : undefined,
    };
  }
}
