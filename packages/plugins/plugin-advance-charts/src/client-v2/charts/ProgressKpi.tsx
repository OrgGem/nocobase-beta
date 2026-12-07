// SPDX-License-Identifier: Apache-2.0

import React from 'react';

import { Chart, ChartType, RenderProps } from '@nocobase/plugin-data-visualization/client-v2';
import { Empty, Flex, Progress, Space, Tag, Typography } from 'antd';

import { useT, tExpr } from '../locale';
import {
  booleanConfig,
  clampLimit,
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
  selectConfig,
  toNumber,
} from './utils';

const { Text } = Typography;

type ProgressStatus = 'success' | 'exception' | 'active' | 'normal';
type ProgressType = 'line' | 'circle' | 'dashboard';

type ProgressRowItem = {
  id: string;
  label: string;
  value: number;
  target: number;
  percent: number;
  actualPercent: number;
};

type ProgressKpiProps = {
  title?: string;
  percent: number;
  actualPercent: number;
  value: number;
  target: number;
  hasValue: boolean;
  showTarget: boolean;
  showBreakdown: boolean;
  showRemaining: boolean;
  type: ProgressType;
  status?: ProgressStatus;
  strokeColor?: string;
  showInfo: boolean;
  prefix?: string;
  suffix?: string;
  precision?: number;
  compact?: boolean;
  warningPercent: number;
  successPercent: number;
  items: ProgressRowItem[];
};

const DEFAULT_TARGET = 100;

const resolveAutoColor = (actualPercent: number, warningPercent: number, successPercent: number): string => {
  if (actualPercent >= successPercent) return '#52c41a';
  if (actualPercent >= warningPercent) return '#faad14';
  return '#1677ff';
};

const resolveProgressStatus = (
  status: ProgressStatus | undefined,
  type: ProgressType,
  actualPercent: number,
  strokeColor?: string,
): ProgressStatus | undefined => {
  if (status) {
    // Ant Design only animates `active` on `line` progress bars.
    return status === 'active' && type !== 'line' ? 'normal' : status;
  }
  if (strokeColor) {
    return undefined;
  }
  if (actualPercent >= 100) return 'success';
  if (actualPercent >= 50 && type === 'line') return 'active';
  return undefined;
};

const ProgressKpiComponent = React.forwardRef<HTMLDivElement, ProgressKpiProps>(
  (
    {
      title,
      percent,
      actualPercent,
      value,
      target,
      hasValue,
      showTarget,
      showBreakdown,
      showRemaining,
      type = 'line',
      status,
      strokeColor,
      showInfo = true,
      prefix,
      suffix,
      precision,
      compact,
      warningPercent,
      successPercent,
      items,
    },
    ref,
  ) => {
    const t = useT();

    if (!hasValue && items.length === 0) {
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

    if (items.length > 0) {
      return (
        <div ref={ref}>
          {title ? (
            <Text type="secondary" style={{ display: 'block', marginBottom: 10 }}>
              {title}
            </Text>
          ) : null}
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            {items.map((item) => {
              const rowColor = strokeColor || resolveAutoColor(item.actualPercent, warningPercent, successPercent);
              return (
                <div key={item.id}>
                  <Flex justify="space-between" align="center" gap={8} style={{ marginBottom: 2 }}>
                    <Text strong ellipsis style={{ maxWidth: '55%' }}>
                      {item.label}
                    </Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {formatMetric(item.value, { precision, compact, prefix, suffix })} /{' '}
                      {formatMetric(item.target, { precision, compact, prefix, suffix })} (
                      {formatNumber(item.actualPercent, 1)}%)
                    </Text>
                  </Flex>
                  <Progress type="line" percent={item.percent} strokeColor={rowColor} showInfo={false} size="small" />
                </div>
              );
            })}
          </Space>
        </div>
      );
    }

    const effectiveColor =
      strokeColor || (status ? undefined : resolveAutoColor(actualPercent, warningPercent, successPercent));
    const resolvedStatus = resolveProgressStatus(status, type, actualPercent, effectiveColor);
    const delta = target - value;
    const isCentered = type === 'circle' || type === 'dashboard';
    const shouldShowMeta = showTarget || showBreakdown;

    return (
      <div ref={ref}>
        {title ? (
          <Text
            type="secondary"
            style={{ display: 'block', marginBottom: 8, textAlign: isCentered ? 'center' : 'left' }}
          >
            {title}
          </Text>
        ) : null}
        <Space direction="vertical" size={8} style={{ width: '100%', alignItems: isCentered ? 'center' : 'stretch' }}>
          <div style={isCentered ? { display: 'flex', justifyContent: 'center', width: '100%' } : undefined}>
            <Progress
              type={type}
              percent={percent}
              status={resolvedStatus}
              strokeColor={effectiveColor}
              showInfo={showInfo}
              format={() => `${formatNumber(actualPercent, actualPercent % 1 === 0 ? 0 : 1)}%`}
            />
          </div>
          {shouldShowMeta ? (
            <Flex justify={isCentered ? 'center' : 'space-between'} align="center" gap={8} wrap="wrap">
              <Text type="secondary" style={{ fontSize: 12 }}>
                {formatMetric(value, { precision, compact, prefix, suffix })} /{' '}
                {formatMetric(target, { precision, compact, prefix, suffix })}
              </Text>
              {showRemaining ? (
                <Tag color={delta <= 0 ? 'success' : 'default'} style={{ marginInlineEnd: 0 }}>
                  {delta <= 0
                    ? `${t('Exceeded')}: +${formatMetric(Math.abs(delta), { precision, compact, prefix, suffix })}`
                    : `${t('Remaining')}: ${formatMetric(delta, { precision, compact, prefix, suffix })}`}
                </Tag>
              ) : null}
            </Flex>
          ) : null}
        </Space>
      </div>
    );
  },
);

ProgressKpiComponent.displayName = 'ProgressKpiComponent';

export class ProgressKpi extends Chart {
  constructor() {
    super({
      name: 'progress-kpi',
      title: tExpr('Progress KPI Card'),
      Component: ProgressKpiComponent,
      enableAdvancedConfig: true,
      config: [
        fieldConfig('valueField', 'Value field'),
        fieldConfig('targetField', 'Target field', false),
        fieldConfig('labelField', 'Label field', false),
        inputConfig('title', 'Title'),
        numberConfig('maxValue', 'Max value', DEFAULT_TARGET),
        selectConfig(
          'type',
          'Progress type',
          [
            { label: 'Line', value: 'line' },
            { label: 'Circle', value: 'circle' },
            { label: 'Dashboard', value: 'dashboard' },
          ],
          'line',
        ),
        selectConfig(
          'status',
          'Status',
          [
            { label: 'Normal', value: '' },
            { label: 'Success', value: 'success' },
            { label: 'Exception', value: 'exception' },
            { label: 'Active', value: 'active' },
          ],
          '',
        ),
        inputConfig('strokeColor', 'Color'),
        inputConfig('prefix', 'Prefix'),
        inputConfig('suffix', 'Suffix'),
        numberConfig('limit', 'Limit', 5),
        percentNumberConfig('warningPercent', 'Warning threshold', 50),
        percentNumberConfig('successPercent', 'Success threshold', 80),
        booleanConfig('showInfo', 'Show value', true),
        booleanConfig('showRemaining', 'Show remaining', true),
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
        maxValue: DEFAULT_TARGET,
        type: 'line',
        showInfo: true,
        showRemaining: true,
        warningPercent: 50,
        successPercent: 80,
        limit: 5,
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
    const target =
      general?.targetField && hasNumericValue(row[general.targetField])
        ? toNumber(row[general.targetField])
        : toNumber(general?.maxValue, DEFAULT_TARGET);
    const actualPercent = target > 0 ? Math.max(0, Number(((value / target) * 100).toFixed(2))) : 0;
    const percent = Math.min(100, actualPercent);
    const strokeColor = isValidPlotColor(general?.strokeColor) ? general.strokeColor.trim() : undefined;

    const labelField = general?.labelField;
    const limit = clampLimit(general?.limit, 5);
    const items: ProgressRowItem[] = labelField
      ? rows.slice(0, limit).map((itemRow, index) => {
          const itemValue = toNumber(itemRow[valueField]);
          const itemTarget =
            general?.targetField && hasNumericValue(itemRow[general.targetField])
              ? toNumber(itemRow[general.targetField])
              : toNumber(general?.maxValue, DEFAULT_TARGET);
          const itemActual = itemTarget > 0 ? Math.max(0, Number(((itemValue / itemTarget) * 100).toFixed(2))) : 0;
          return {
            id: `${index}-${String(itemRow[labelField] ?? index)}`,
            label: String(itemRow[labelField] ?? '—'),
            value: itemValue,
            target: itemTarget,
            actualPercent: itemActual,
            percent: Math.min(100, itemActual),
          };
        })
      : [];

    return {
      ...general,
      title: general?.title || fieldLabel(fieldProps, valueField),
      value,
      target,
      hasValue,
      strokeColor,
      showTarget: Boolean(general?.targetField),
      showBreakdown: Boolean(general?.targetField || general?.maxValue !== undefined),
      showRemaining: general?.showRemaining !== false,
      showInfo: general?.showInfo !== false,
      type: (general?.type || 'line') as ProgressType,
      percent,
      actualPercent,
      warningPercent: toNumber(general?.warningPercent, 50),
      successPercent: toNumber(general?.successPercent, 80),
      items,
    };
  }
}
