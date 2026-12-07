/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';

import { Chart, ChartType, RenderProps } from '@nocobase/plugin-data-visualization/client-v2';
import { Empty, Flex, Tag, Timeline, Tooltip, Typography } from 'antd';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';

import { useT, tExpr } from '../locale';
import {
  booleanConfig,
  clampLimit,
  fieldConfig,
  getDimensionField,
  getFallbackTextField,
  numberConfig,
  resolveSemanticColor,
  selectConfig,
} from './utils';

dayjs.extend(relativeTime);

const { Text } = Typography;

export type TimelineItemData = {
  id: string;
  label?: string;
  fullDate?: string;
  relativeDate?: string;
  title: string;
  description?: string;
  color?: string;
  tagLabel?: string;
  tagColor?: string;
  meta?: string;
};

type TimelineChartProps = {
  items: TimelineItemData[];
  totalCount: number;
  mode?: 'left' | 'alternate' | 'right';
  labelFormat?: string;
  showRelativeHint?: boolean;
};

const TimelineChartComponent = React.forwardRef<HTMLDivElement, TimelineChartProps>(
  ({ items, totalCount, mode = 'left', labelFormat, showRelativeHint = true }, ref) => {
    const t = useT();

    if (!items.length) {
      return (
        <div ref={ref}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No data')} />
        </div>
      );
    }

    const hasLabels = items.some((item) => Boolean(item.label));
    const effectiveMode = hasLabels ? mode : undefined;

    const renderedItems = items.map((item) => {
      const labelNode = item.label ? (
        showRelativeHint && item.fullDate && labelFormat === 'relative' ? (
          <Tooltip title={item.fullDate}>
            <span>{item.label}</span>
          </Tooltip>
        ) : (
          item.label
        )
      ) : undefined;

      return {
        key: item.id,
        label: labelNode,
        color: item.color,
        children: (
          <div style={{ paddingBottom: 4 }}>
            <Flex align="center" gap={6} wrap="wrap">
              <Text strong>{item.title}</Text>
              {item.tagLabel ? (
                <Tag color={item.tagColor} style={{ marginInlineEnd: 0 }}>
                  {item.tagLabel}
                </Tag>
              ) : null}
            </Flex>
            {item.description ? (
              <Text type="secondary" style={{ display: 'block', marginTop: 2, fontSize: 13 }}>
                {item.description}
              </Text>
            ) : null}
            {item.meta || (showRelativeHint && labelFormat !== 'relative' && item.relativeDate) ? (
              <Flex gap={8} wrap="wrap" style={{ marginTop: 2 }}>
                {item.meta ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {item.meta}
                  </Text>
                ) : null}
                {showRelativeHint && labelFormat !== 'relative' && item.relativeDate ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {item.relativeDate}
                  </Text>
                ) : null}
              </Flex>
            ) : null}
          </div>
        ),
      };
    });

    return (
      <div ref={ref}>
        {totalCount > items.length ? (
          <Flex justify="flex-end" style={{ marginBottom: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {items.length} / {totalCount}
            </Text>
          </Flex>
        ) : null}
        <div style={{ maxHeight: 360, overflowY: 'auto', paddingTop: 4, paddingRight: 4 }}>
          <Timeline mode={effectiveMode} items={renderedItems} />
        </div>
      </div>
    );
  },
);

TimelineChartComponent.displayName = 'TimelineChartComponent';

const FALLBACK_TITLE = '—';
const DEFAULT_FORMAT = 'YYYY-MM-DD HH:mm';

export class TimelineChart extends Chart {
  constructor() {
    super({
      name: 'timeline',
      title: tExpr('Timeline'),
      Component: TimelineChartComponent,
      config: [
        fieldConfig('timeField', 'Time field'),
        fieldConfig('titleField', 'Title field', false),
        fieldConfig('descriptionField', 'Description field', false),
        fieldConfig('colorField', 'Color field', false),
        fieldConfig('tagField', 'Tag field', false),
        fieldConfig('metaField', 'Meta field', false),
        numberConfig('limit', 'Limit', 20),
        selectConfig(
          'sortOrder',
          'Sort',
          [
            { label: 'Newest first', value: 'descend' },
            { label: 'Oldest first', value: 'ascend' },
          ],
          'descend',
        ),
        selectConfig(
          'labelFormat',
          'Date format',
          [
            { label: 'Date and time', value: 'YYYY-MM-DD HH:mm' },
            { label: 'Date only', value: 'YYYY-MM-DD' },
            { label: 'Relative time', value: 'relative' },
          ],
          'YYYY-MM-DD HH:mm',
        ),
        selectConfig(
          'mode',
          'Layout mode',
          [
            { label: 'Left', value: 'left' },
            { label: 'Alternate', value: 'alternate' },
            { label: 'Right', value: 'right' },
          ],
          'left',
        ),
        booleanConfig('showRelativeHint', 'Show relative time hint', true),
      ],
    });
  }

  init: ChartType['init'] = (fields, { dimensions }) => {
    const timeField = getDimensionField(fields, dimensions);
    return {
      general: {
        timeField,
        titleField: getFallbackTextField(fields, timeField),
        sortOrder: 'descend',
        labelFormat: 'YYYY-MM-DD HH:mm',
        mode: 'left',
        limit: 20,
        showRelativeHint: true,
      },
    };
  };

  getProps({ data, general }: RenderProps) {
    const rows = Array.isArray(data) ? data : [];
    const timeField = general?.timeField;
    const sorted = [...rows].sort((a, b) => {
      const av = dayjs(a?.[timeField]).valueOf();
      const bv = dayjs(b?.[timeField]).valueOf();
      if (Number.isNaN(av) && Number.isNaN(bv)) return 0;
      if (Number.isNaN(av)) return 1;
      if (Number.isNaN(bv)) return -1;
      return general?.sortOrder === 'ascend' ? av - bv : bv - av;
    });

    const limit = clampLimit(general?.limit, 20);
    const labelFormat = general?.labelFormat || DEFAULT_FORMAT;
    const items: TimelineItemData[] = sorted.slice(0, limit).map((row, index) => {
      const date = dayjs(row?.[timeField]);
      const validDate = date.isValid();
      const label = validDate ? (labelFormat === 'relative' ? date.fromNow() : date.format(labelFormat)) : undefined;
      const rawTitle = general?.titleField ? row?.[general.titleField] : undefined;
      const title =
        rawTitle !== undefined && rawTitle !== null && String(rawTitle).trim() !== ''
          ? String(rawTitle)
          : FALLBACK_TITLE;

      const rawDescription = general?.descriptionField ? row?.[general.descriptionField] : undefined;
      const description =
        rawDescription !== undefined && rawDescription !== null && String(rawDescription).trim() !== ''
          ? String(rawDescription)
          : undefined;

      const rawTag = general?.tagField ? row?.[general.tagField] : undefined;
      const tagLabel =
        rawTag !== undefined && rawTag !== null && String(rawTag).trim() !== '' ? String(rawTag) : undefined;

      const rawMeta = general?.metaField ? row?.[general.metaField] : undefined;
      const meta =
        rawMeta !== undefined && rawMeta !== null && String(rawMeta).trim() !== '' ? String(rawMeta) : undefined;

      return {
        id: `${index}-${label ?? 'undated'}-${title}`,
        label,
        fullDate: validDate ? date.format(DEFAULT_FORMAT) : undefined,
        relativeDate: validDate ? date.fromNow() : undefined,
        title,
        description,
        color: general?.colorField ? resolveSemanticColor(row?.[general.colorField]) : undefined,
        tagLabel,
        tagColor: tagLabel ? resolveSemanticColor(tagLabel) : undefined,
        meta,
      };
    });

    return {
      ...general,
      items,
      totalCount: rows.length,
      labelFormat,
      mode: general?.mode || 'left',
      showRelativeHint: general?.showRelativeHint !== false,
    };
  }
}
