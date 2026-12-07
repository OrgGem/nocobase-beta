// SPDX-License-Identifier: Apache-2.0

import React, { useMemo } from 'react';

import { Chart, ChartType, RenderProps } from '@nocobase/plugin-data-visualization/client-v2';
import { Empty, Flex, Table, Tag, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';

import { useT, tExpr } from '../locale';
import {
  booleanConfig,
  clampLimit,
  DataRow,
  fieldConfig,
  fieldLabel,
  formatMetric,
  formatNumber,
  getDimensionField,
  getMeasureField,
  hasNumericValue,
  inputConfig,
  numberConfig,
  selectConfig,
  sortRows,
  toNumber,
} from './utils';

const { Text } = Typography;

type RankedRow = DataRow & {
  __rank: number;
  __share?: number;
};

type RankedTableProps = {
  rows: RankedRow[];
  labelField?: string;
  labelTitle?: string;
  valueField?: string;
  valueTitle?: string;
  extraField?: string;
  extraTitle?: string;
  secondaryValueField?: string;
  secondaryValueTitle?: string;
  totalValue: number;
  maxValue: number;
  avgValue: number;
  totalCount: number;
  showRank?: boolean;
  showBar?: boolean;
  showShare?: boolean;
  showSummary?: boolean;
  compact?: boolean;
  prefix?: string;
  suffix?: string;
  precision?: number;
  compactNumber?: boolean;
  height?: number;
};

const PODIUM_STYLES: Array<{ color: string; background: string; borderColor: string }> = [
  { color: '#ad6800', background: '#fffbe6', borderColor: '#ffe58f' },
  { color: '#475569', background: '#f1f5f9', borderColor: '#cbd5e1' },
  { color: '#9a3412', background: '#ffedd5', borderColor: '#fdba74' },
];

const RankedTableComponent = React.forwardRef<HTMLDivElement, RankedTableProps>(
  (
    {
      rows,
      labelField,
      labelTitle,
      valueField,
      valueTitle,
      extraField,
      extraTitle,
      secondaryValueField,
      secondaryValueTitle,
      totalValue,
      maxValue,
      avgValue,
      totalCount,
      showRank = true,
      showBar = true,
      showShare = true,
      showSummary = true,
      compact = true,
      prefix,
      suffix,
      precision,
      compactNumber = false,
      height = 320,
    },
    ref,
  ) => {
    const t = useT();
    const { token } = theme.useToken();

    const columns = useMemo<ColumnsType<RankedRow>>(() => {
      const cols: ColumnsType<RankedRow> = [];

      if (showRank) {
        cols.push({
          title: '#',
          dataIndex: '__rank',
          width: 56,
          align: 'center',
          render: (rank: number) => {
            const podium = PODIUM_STYLES[rank - 1];
            if (podium) {
              return (
                <Tag
                  style={{
                    marginInlineEnd: 0,
                    fontWeight: 600,
                    color: podium.color,
                    backgroundColor: podium.background,
                    borderColor: podium.borderColor,
                  }}
                >
                  {rank}
                </Tag>
              );
            }
            return <Text type="secondary">{rank}</Text>;
          },
        });
      }

      if (labelField) {
        cols.push({
          title: labelTitle || labelField,
          dataIndex: labelField,
          ellipsis: true,
          render: (val: unknown) => (val === undefined || val === null || val === '' ? '—' : String(val)),
        });
      }

      if (valueField) {
        cols.push({
          title: valueTitle || valueField,
          dataIndex: valueField,
          align: 'right',
          sorter: (a, b) => toNumber(a[valueField]) - toNumber(b[valueField]),
          render: (val: unknown, record) => {
            const numeric = toNumber(val);
            const barWidth = maxValue > 0 ? Math.max(0, Math.min(100, (numeric / maxValue) * 100)) : 0;
            const shareText = showShare && record.__share !== undefined ? `${formatNumber(record.__share, 1)}%` : null;
            return (
              <div style={{ minWidth: showBar ? 120 : undefined }}>
                <Flex justify="flex-end" align="baseline" gap={6}>
                  <Text strong>{formatMetric(val, { precision, compact: compactNumber, prefix, suffix })}</Text>
                  {shareText ? (
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      ({shareText})
                    </Text>
                  ) : null}
                </Flex>
                {showBar ? (
                  <div
                    style={{
                      marginTop: 4,
                      height: 4,
                      borderRadius: 2,
                      backgroundColor: token.colorFillSecondary,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${barWidth}%`,
                        height: '100%',
                        borderRadius: 2,
                        backgroundColor: token.colorPrimary,
                      }}
                    />
                  </div>
                ) : null}
              </div>
            );
          },
        });
      }

      if (secondaryValueField) {
        cols.push({
          title: secondaryValueTitle || secondaryValueField,
          dataIndex: secondaryValueField,
          align: 'right',
          sorter: (a, b) => toNumber(a[secondaryValueField]) - toNumber(b[secondaryValueField]),
          render: (val: unknown) => formatMetric(val, { precision, compact: compactNumber, prefix, suffix }),
        });
      }

      if (extraField) {
        cols.push({
          title: extraTitle || extraField,
          dataIndex: extraField,
          ellipsis: true,
          render: (val: unknown) => (val === undefined || val === null || val === '' ? '—' : String(val)),
        });
      }

      return cols;
    }, [
      compactNumber,
      extraField,
      extraTitle,
      labelField,
      labelTitle,
      maxValue,
      precision,
      prefix,
      secondaryValueField,
      secondaryValueTitle,
      showBar,
      showRank,
      showShare,
      suffix,
      token.colorFillSecondary,
      token.colorPrimary,
      valueField,
      valueTitle,
    ]);

    if (rows.length === 0) {
      return (
        <div ref={ref}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No data')} />
        </div>
      );
    }

    return (
      <div ref={ref}>
        <Table<RankedRow>
          rowKey={(record) => `${record.__rank}-${String(labelField ? record[labelField] ?? '' : '')}`}
          size={compact ? 'small' : 'middle'}
          pagination={false}
          columns={columns}
          dataSource={rows}
          scroll={rows.length > 6 && height ? { y: height } : undefined}
        />
        {showSummary ? (
          <Flex
            justify="space-between"
            align="center"
            wrap="wrap"
            gap={12}
            style={{
              marginTop: 8,
              paddingTop: 8,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              {rows.length} / {totalCount}
            </Text>
            <Flex gap={16} wrap="wrap">
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t('Total')}:{' '}
                <Text strong>{formatMetric(totalValue, { precision, compact: compactNumber, prefix, suffix })}</Text>
              </Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t('Avg')}:{' '}
                <Text strong>{formatMetric(avgValue, { precision, compact: compactNumber, prefix, suffix })}</Text>
              </Text>
            </Flex>
          </Flex>
        ) : null}
      </div>
    );
  },
);

RankedTableComponent.displayName = 'RankedTableComponent';

export class RankedTable extends Chart {
  constructor() {
    super({
      name: 'ranked-table',
      title: tExpr('Ranked Table'),
      Component: RankedTableComponent,
      config: [
        fieldConfig('labelField', 'Label field'),
        fieldConfig('valueField', 'Value field'),
        fieldConfig('secondaryValueField', 'Compare field', false),
        fieldConfig('extraField', 'Extra field', false),
        numberConfig('limit', 'Limit', 10),
        selectConfig(
          'sortOrder',
          'Sort',
          [
            { label: 'Descending', value: 'descend' },
            { label: 'Ascending', value: 'ascend' },
          ],
          'descend',
        ),
        inputConfig('prefix', 'Prefix'),
        inputConfig('suffix', 'Suffix'),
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
        booleanConfig('showRank', 'Show rank', true),
        booleanConfig('showBar', 'Show bar', true),
        booleanConfig('showShare', 'Show share', true),
        booleanConfig('showSummary', 'Show summary', true),
        booleanConfig('compact', 'Compact', true),
        booleanConfig('compactNumber', 'Compact format', false),
      ],
    });
  }

  init: ChartType['init'] = (fields, { measures, dimensions }) => ({
    general: {
      labelField: getDimensionField(fields, dimensions),
      valueField: getMeasureField(fields, measures),
      limit: 10,
      sortOrder: 'descend',
      showRank: true,
      showBar: true,
      showShare: true,
      showSummary: true,
      compact: true,
      compactNumber: false,
      precision: 0,
    },
  });

  getProps({ data, general, fieldProps }: RenderProps) {
    const source = Array.isArray(data) ? data : [];
    const labelField = general?.labelField;
    const valueField = general?.valueField;
    const extraField = general?.extraField;
    const secondaryValueField = general?.secondaryValueField;
    const limit = clampLimit(general?.limit, 10);

    const sortedAll = sortRows(source, valueField, general?.sortOrder || 'descend');
    const numericAll = sortedAll
      .map((row) => row?.[valueField])
      .filter(hasNumericValue)
      .map((value) => toNumber(value));
    const totalValue = numericAll.reduce((acc, value) => acc + value, 0);
    const avgValue = numericAll.length > 0 ? totalValue / numericAll.length : 0;

    const sliced = sortedAll.slice(0, limit);
    const maxValue = sliced.reduce((max, row) => Math.max(max, Math.abs(toNumber(row?.[valueField]))), 0);

    const rows: RankedRow[] = sliced.map((row, index) => {
      const numeric = toNumber(row?.[valueField]);
      const share = totalValue > 0 ? Number(((numeric / totalValue) * 100).toFixed(1)) : undefined;
      return {
        ...row,
        __rank: index + 1,
        __share: share,
      };
    });

    return {
      ...general,
      rows,
      labelField,
      labelTitle: fieldLabel(fieldProps, labelField),
      valueField,
      valueTitle: fieldLabel(fieldProps, valueField),
      extraField,
      extraTitle: fieldLabel(fieldProps, extraField),
      secondaryValueField,
      secondaryValueTitle: fieldLabel(fieldProps, secondaryValueField),
      totalValue,
      maxValue,
      avgValue,
      totalCount: source.length,
      showRank: general?.showRank !== false,
      showBar: general?.showBar !== false,
      showShare: general?.showShare !== false,
      showSummary: general?.showSummary !== false,
      compact: general?.compact !== false,
      height: 320,
    };
  }
}
