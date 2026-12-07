/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAdvancedCharts } from '../index';
import { AdvancedStatistic } from '../AdvancedStatistic';
import { GaugeChart } from '../GaugeChart';
import { HeatmapChart } from '../HeatmapChart';
import { ProgressKpi } from '../ProgressKpi';
import { RadarChart } from '../RadarChart';
import { RankedTable } from '../RankedTable';
import { SparklineCard } from '../SparklineCard';
import { TimelineChart } from '../TimelineChart';
import { formatNumber } from '../utils';

const fieldProps = {
  name: { label: 'Name' },
  count: { label: 'Count' },
  total: { label: 'Total' },
  prev: { label: 'Previous' },
  group: { label: 'Group' },
  status: { label: 'Status' },
  createdAt: { label: 'Created at' },
};

afterEach(() => {
  cleanup();
});

describe('advanced charts', () => {
  it('maps the first row metric for statistic cards and handles empty data without defaulting to zero', () => {
    const chart = new AdvancedStatistic();
    const props = chart.getProps({
      data: [{ count: 12 }],
      general: { field: 'count', precision: 0 },
      advanced: {},
      fieldProps,
    });

    expect(props.value).toBe(12);
    expect(props.hasValue).toBe(true);
    expect(props.title).toBe('Count');

    const emptyProps = chart.getProps({
      data: [],
      general: { field: 'count' },
      advanced: {},
      fieldProps,
    });
    expect(emptyProps.hasValue).toBe(false);
    expect(emptyProps.value).toBeUndefined();
  });

  it('leaves the statistic title empty on init so the field label wins', () => {
    const fields = [{ value: 'count', label: 'Count', key: 'count' }];
    const chart = new AdvancedStatistic();
    const params = chart.init(fields, { measures: [{ field: 'count' }] });

    expect(params.general.field).toBe('count');
    expect(params.general.title).toBe('');
  });

  it('supports aggregations, comparison delta, and target progress on statistic cards', () => {
    const chart = new AdvancedStatistic();
    const props = chart.getProps({
      data: [
        { count: 60, prev: 40, total: 100 },
        { count: 90, prev: 60, total: 100 },
      ],
      general: {
        field: 'count',
        aggregation: 'sum',
        compareField: 'prev',
        targetValue: 200,
      },
      advanced: {},
      fieldProps,
    });

    expect(props.value).toBe(150);
    expect(props.comparison?.baseline).toBe(100);
    expect(props.comparison?.diff).toBe(50);
    expect(props.comparison?.percent).toBe(50);
    expect(props.comparison?.direction).toBe('up');
    expect(props.targetInfo?.actualPercent).toBe(75);
  });

  it('formats numbers with thousands separators and compact notation', () => {
    expect(formatNumber(1234567)).toBe('1,234,567');
    expect(formatNumber(1234567, 0, true)).toBe('1M');
    expect(formatNumber(1234567, undefined, true)).toBe('1.23M');
    expect(formatNumber(1234.567, 2)).toBe('1,234.57');
  });

  it('calculates progress percent from value and target fields including over-achievement', () => {
    const chart = new ProgressKpi();
    const props = chart.getProps({
      data: [{ count: 125, total: 100 }],
      general: { valueField: 'count', targetField: 'total' },
      advanced: {},
      fieldProps,
    });

    expect(props.percent).toBe(100);
    expect(props.actualPercent).toBe(125);
    expect(props.value).toBe(125);
    expect(props.target).toBe(100);
  });

  it('only flags target display for progress cards when a target field is set', () => {
    const chart = new ProgressKpi();
    const withTarget = chart.getProps({
      data: [{ count: 25, total: 50 }],
      general: { valueField: 'count', targetField: 'total' },
      advanced: {},
      fieldProps,
    });
    const withoutTarget = chart.getProps({
      data: [{ count: 25 }],
      general: { valueField: 'count', maxValue: 100 },
      advanced: {},
      fieldProps,
    });

    expect(withTarget.showTarget).toBe(true);
    expect(withoutTarget.showTarget).toBe(false);
  });

  it('keeps the progress stroke unset unless a valid color is configured', () => {
    const chart = new ProgressKpi();
    const invalid = chart.getProps({
      data: [{ count: 25 }],
      general: { valueField: 'count', maxValue: 100, strokeColor: 'javascript:alert(1)' },
      advanced: {},
      fieldProps,
    });
    const valid = chart.getProps({
      data: [{ count: 25 }],
      general: { valueField: 'count', maxValue: 100, strokeColor: '#1677ff' },
      advanced: {},
      fieldProps,
    });

    expect(invalid.strokeColor).toBeUndefined();
    expect(valid.strokeColor).toBe('#1677ff');
  });

  it('sorts ranked table rows, computes share/totals, and clamps limits', () => {
    const chart = new RankedTable();
    const props = chart.getProps({
      data: [
        { name: 'B', count: 5 },
        { name: 'A', count: 10 },
        { name: 'C', count: 5 },
      ],
      general: { labelField: 'name', valueField: 'count', limit: 2, sortOrder: 'descend', showRank: true },
      advanced: {},
      fieldProps,
    });

    expect(props.rows.map((row) => row.name)).toEqual(['A', 'B']);
    expect(props.rows.map((row) => row.__rank)).toEqual([1, 2]);
    expect(props.rows.map((row) => row.__share)).toEqual([50, 25]);
    expect(props.totalValue).toBe(20);
    expect(props.totalCount).toBe(3);

    const zeroLimit = chart.getProps({
      data: [{ name: 'A', count: 9 }],
      general: { labelField: 'name', valueField: 'count', limit: 0 },
      advanced: {},
      fieldProps,
    });
    expect(zeroLimit.rows).toEqual([]);

    const negativeLimit = chart.getProps({
      data: [{ name: 'A', count: 9 }],
      general: { labelField: 'name', valueField: 'count', limit: -3 },
      advanced: {},
      fieldProps,
    });
    expect(negativeLimit.rows).toEqual([]);
  });

  it('sorts timeline items by date, maps semantic status colors, and formats labels', () => {
    const chart = new TimelineChart();
    const props = chart.getProps({
      data: [
        { createdAt: 'not-a-date', name: 'Broken', status: 'Failed' },
        { createdAt: '2026-01-01 00:00:00', name: 'Old', status: 'Pending' },
        { createdAt: '2026-02-01 12:30:00', name: 'New', status: 'Completed' },
      ],
      general: {
        timeField: 'createdAt',
        titleField: 'name',
        colorField: 'status',
        tagField: 'status',
        sortOrder: 'descend',
        labelFormat: 'YYYY-MM-DD',
      },
      advanced: {},
      fieldProps,
    });

    expect(props.items[0].label).toBe('2026-02-01');
    expect(props.items[0].color).toBe('#52c41a');
    expect(props.items[0].tagLabel).toBe('Completed');
    expect(props.items[1].color).toBe('#faad14');
    expect(props.items[2].label).toBeUndefined();
    expect(props.items[2].color).toBe('#ff4d4f');
  });

  it('sorts sparkline values by date, computes stats/trend, and normalizes ring percent', () => {
    const chart = new SparklineCard();
    const props = chart.getProps({
      data: [
        { createdAt: 'not-a-date', count: 99 },
        { createdAt: '2026-02-01', count: 20 },
        { createdAt: '2026-01-01', count: 10 },
      ],
      general: { xField: 'createdAt', yField: 'count' },
      advanced: {},
      fieldProps,
    });

    expect(props.points.map((p) => p.y)).toEqual([10, 20, 99]);
    expect(props.points[0].x).toBe('2026-01-01');
    expect(props.value).toBe(99);
    expect(props.stats.min).toBe(10);
    expect(props.stats.max).toBe(99);

    const ringProps = chart.getProps({
      data: [
        { createdAt: '2026-01-01', count: 25 },
        { createdAt: '2026-02-01', count: 50 },
      ],
      general: { xField: 'createdAt', yField: 'count', shape: 'Tiny.Ring', maxValue: 100 },
      advanced: {},
      fieldProps,
    });

    expect(ringProps.plotType).toBe('Tiny.Ring');
    expect(ringProps.ringPercent).toBe(0.5);
  });

  it('clamps gauge values, supports thresholds/targets, and leaves init title empty', () => {
    const chart = new GaugeChart();
    const initParams = chart.init([{ value: 'count', label: 'Count', key: 'count' }], {
      measures: [{ field: 'count' }],
    });
    expect(initParams.general.title).toBe('');

    const zeroMax = chart.getProps({
      data: [{ count: 10 }],
      general: { valueField: 'count', maxValue: 0 },
      advanced: {},
      fieldProps,
    });
    expect(zeroMax.percent).toBe(0);
    expect(zeroMax.displayValue).toBe(10);

    const normal = chart.getProps({
      data: [{ count: 90, total: 80 }],
      general: {
        valueField: 'count',
        targetField: 'total',
        maxValue: 100,
        warningThreshold: 60,
        dangerThreshold: 85,
      },
      advanced: {},
      fieldProps,
    });
    expect(normal.percent).toBe(0.9);
    expect(normal.status).toBe('critical');
    expect(normal.targetValue).toBe(80);
    expect(normal.targetPercent).toBe(0.8);
  });

  it('aggregates duplicate heatmap cells, picks second dimension on init, and parses colorRange', () => {
    const chart = new HeatmapChart();
    const initParams = chart.init(
      [
        { value: 'createdAt', label: 'Created at', key: 'createdAt' },
        { value: 'group', label: 'Group', key: 'group' },
        { value: 'count', label: 'Count', key: 'count' },
      ],
      { dimensions: [{ field: 'createdAt' }, { field: 'group' }], measures: [{ field: 'count' }] },
    );
    expect(initParams.general.xField).toBe('createdAt');
    expect(initParams.general.yField).toBe('group');
    expect(initParams.general.valueField).toBe('count');

    const props = chart.getProps({
      data: [
        { name: 'A', createdAt: '2026-01-01', count: 3 },
        { name: 'A', createdAt: '2026-01-01', count: 4 },
        { name: 'B', createdAt: '2026-01-02', count: 10 },
      ],
      general: {
        xField: 'createdAt',
        yField: 'name',
        valueField: 'count',
        aggregation: 'sum',
        colorRange: '#fff, #000',
      },
      advanced: {},
      fieldProps,
    });

    expect(props.cells).toEqual([
      { x: '2026-01-01', y: 'A', value: 7, count: 2 },
      { x: '2026-01-02', y: 'B', value: 10, count: 1 },
    ]);
    expect(props.palette).toEqual(['#fff', '#000']);
    expect(props.stats.total).toBe(17);
  });

  it('maps single and multi-series radar data cleanly', () => {
    const chart = new RadarChart();
    const props = chart.getProps({
      data: [
        { name: 'Speed', count: 80, group: 'Team A' },
        { name: 'Quality', count: 90, group: 'Team A' },
        { name: 'Speed', count: 60, group: 'Team B' },
        { name: 'Quality', count: 95, group: 'Team B' },
      ],
      general: { xField: 'name', yField: 'count', seriesField: 'group', coordinateType: 'radar' },
      advanced: {},
      fieldProps,
    });

    expect(props.categories).toEqual(['Speed', 'Quality']);
    expect(props.series).toHaveLength(2);
    expect(props.series[0]).toMatchObject({ name: 'Team A', values: [80, 90], average: 85 });
    expect(props.series[1]).toMatchObject({ name: 'Team B', values: [60, 95], average: 77.5 });
  });

  it('returns JSON-serializable props and supports React forwardRef across all 8 chart components', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const charts = createAdvancedCharts();
    const sampleData = [
      {
        name: 'Alpha',
        group: 'North',
        status: 'Completed',
        createdAt: '2026-01-01 10:00:00',
        count: 42,
        total: 100,
        prev: 30,
      },
      {
        name: 'Beta',
        group: 'South',
        status: 'Pending',
        createdAt: '2026-01-02 12:00:00',
        count: 68,
        total: 100,
        prev: 50,
      },
      {
        name: 'Gamma',
        group: 'North',
        status: 'Failed',
        createdAt: '2026-01-03 15:00:00',
        count: 84,
        total: 100,
        prev: 70,
      },
    ];
    const fields = Object.entries(fieldProps).map(([key, meta]) => ({
      key,
      value: key,
      label: meta.label,
    }));

    charts.forEach((chart) => {
      const initGeneral =
        chart.init?.(fields, {
          dimensions: [{ field: 'name' }, { field: 'group' }],
          measures: [{ field: 'count' }],
        })?.general || {};
      const props = chart.getProps({
        data: sampleData,
        general: initGeneral,
        advanced: {},
        fieldProps,
      });

      expect(() => JSON.stringify(props)).not.toThrow();

      const ref = React.createRef<HTMLDivElement>();
      const { container, unmount } = render(React.createElement(chart.Component, { ...props, ref }));
      expect(ref.current).not.toBeNull();
      expect(container.querySelector('.ant-card')).toBeNull();
      unmount();

      const emptyProps = chart.getProps({
        data: [],
        general: initGeneral,
        advanced: {},
        fieldProps,
      });
      const emptyRender = render(React.createElement(chart.Component, emptyProps));
      expect(emptyRender.getAllByText('No data').length).toBeGreaterThan(0);
      expect(emptyRender.container.querySelector('.ant-card')).toBeNull();
      emptyRender.unmount();
    });

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('renders interactive SparklineCard hover readout, Heatmap cell breakdown, and Radar legend toggle', () => {
    const sparkline = new SparklineCard();
    const sparkProps = sparkline.getProps({
      data: [
        { createdAt: '2026-01-01', count: 10, prev: 8 },
        { createdAt: '2026-01-02', count: 25, prev: 15 },
      ],
      general: { xField: 'createdAt', yField: 'count', extraField: 'prev', shape: 'Tiny.Area' },
      advanced: {},
      fieldProps,
    });
    const sparkView = render(React.createElement(sparkline.Component, sparkProps));
    const pointBtn = sparkView.getByRole('button', { name: '2026-01-01: 10' });
    fireEvent.mouseEnter(pointBtn);
    expect(sparkView.getByText('2026-01-01')).toBeTruthy();
    sparkView.unmount();

    const heatmap = new HeatmapChart();
    const heatProps = heatmap.getProps({
      data: [
        { createdAt: 'Mon', group: 'API', count: 40 },
        { createdAt: 'Tue', group: 'API', count: 60 },
      ],
      general: { xField: 'createdAt', yField: 'group', valueField: 'count', shape: 'circle' },
      advanced: {},
      fieldProps,
    });
    const heatView = render(React.createElement(heatmap.Component, heatProps));
    const cell = heatView.getByLabelText('API × Mon: 40');
    fireEvent.mouseEnter(cell);
    expect(heatView.getByText('API × Mon')).toBeTruthy();
    heatView.unmount();

    const radar = new RadarChart();
    const radarProps = radar.getProps({
      data: [
        { name: 'Speed', count: 80, group: 'A' },
        { name: 'Cost', count: 70, group: 'A' },
        { name: 'Safety', count: 90, group: 'A' },
        { name: 'Speed', count: 60, group: 'B' },
        { name: 'Cost', count: 85, group: 'B' },
        { name: 'Safety', count: 75, group: 'B' },
      ],
      general: { xField: 'name', yField: 'count', seriesField: 'group', title: 'Team Radar' },
      advanced: {},
      fieldProps,
    });
    render(React.createElement(radar.Component, radarProps));
    expect(screen.getByText('Team Radar')).toBeTruthy();
    const legendBtn = screen.getByRole('button', { name: 'B' });
    fireEvent.click(legendBtn);
    expect(legendBtn.getAttribute('aria-pressed')).toBe('false');
  });
});
