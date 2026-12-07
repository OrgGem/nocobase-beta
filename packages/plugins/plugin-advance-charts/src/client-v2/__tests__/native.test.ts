// SPDX-License-Identifier: Apache-2.0

import { createMockClient } from '@nocobase/client-v2';
import NativeVisualization from '@nocobase/plugin-data-visualization/client-v2';
import { ChartBlockModel } from '../../../../@nocobase/plugin-data-visualization/src/client-v2/flow/models/ChartBlockModel';
import { describe, expect, it, vi } from 'vitest';
import PluginV1 from '../../client/plugin';
import Plugin from '../plugin';

describe('advanced chart integration with the 2.2.30 native chart model', () => {
  it('registers the chart group once and keeps native preview, rendering and event flows intact', async () => {
    const app = createMockClient();
    const native = new NativeVisualization({}, app);
    vi.spyOn(app.pm, 'get').mockReturnValue(native);
    const methods = {
      preview: ChartBlockModel.prototype.onPreview,
      render: ChartBlockModel.prototype.renderComponent,
      events: ChartBlockModel.prototype.applyEvents,
    };
    const plugin = new Plugin({}, app);
    await plugin.load();
    await plugin.load();

    const expectedTypes = [
      'advanced-charts.advanced-statistic',
      'advanced-charts.progress-kpi',
      'advanced-charts.ranked-table',
      'advanced-charts.timeline',
      'advanced-charts.sparkline-card',
      'advanced-charts.gauge',
      'advanced-charts.heatmap',
      'advanced-charts.radar',
    ];
    expectedTypes.forEach((chartType) => {
      expect(native.charts.getChart(chartType)).toBeDefined();
    });

    expect(ChartBlockModel.prototype.onPreview).toBe(methods.preview);
    expect(ChartBlockModel.prototype.renderComponent).toBe(methods.render);
    expect(ChartBlockModel.prototype.applyEvents).toBe(methods.events);

    app.flowEngine.registerModels({ ChartBlockModel });
    const model = app.flowEngine.createModel<ChartBlockModel>({ use: 'ChartBlockModel' });
    model.context.defineProperty('resource', {
      value: {
        getData: () => [
          { name: 'Alpha', group: 'North', createdAt: '2026-01-01', count: 42, total: 100 },
          { name: 'Beta', group: 'South', createdAt: '2026-01-02', count: 68, total: 100 },
          { name: 'Gamma', group: 'North', createdAt: '2026-01-03', count: 84, total: 100 },
        ],
      },
    });

    await model.applyChartOptions({
      mode: 'basic',
      query: {},
      builder: { type: 'advanced-charts.advanced-statistic', field: 'count' },
    });
    expect(model.props.chart.option.value).toBe(42);
    expect(model.props.chart.Component).toBeDefined();

    for (const chartType of expectedTypes) {
      await model.applyChartOptions({
        mode: 'basic',
        query: {},
        builder: {
          type: chartType,
          field: 'count',
          valueField: 'count',
          labelField: 'name',
          timeField: 'createdAt',
          xField: 'name',
          yField: chartType === 'advanced-charts.heatmap' ? 'group' : 'count',
        },
      });
      expect(model.props.chart.Component).toBeDefined();
      expect(() => JSON.stringify(model.props.chart.option)).not.toThrow();
    }

    vi.restoreAllMocks();
  });

  it('bridges v2 chart registration from the v1 client entry for /admin/ flow pages', async () => {
    const app = createMockClient();
    const v1LikePlugin = new NativeVisualization({}, app);
    await app.pm.add(NativeVisualization, {
      name: 'data-visualization',
      packageName: '@nocobase/plugin-data-visualization',
    });
    const originalGet = app.pm.get.bind(app.pm);
    const getSpy = vi.spyOn(app.pm, 'get').mockImplementation((target: unknown) => {
      if (target === '@nocobase/plugin-data-visualization' || target === 'data-visualization') {
        return v1LikePlugin;
      }
      return originalGet(target as typeof NativeVisualization);
    });

    // Simulate /admin/ where only the v1 alias was loaded initially and v2 class entry is absent.
    const instances = (app.pm as unknown as { pluginInstances: Map<unknown, unknown> }).pluginInstances;
    instances.delete(NativeVisualization);

    const v1Plugin = new PluginV1({}, app as unknown as ConstructorParameters<typeof PluginV1>[1]);
    await v1Plugin.load();

    const v2Registered = originalGet(NativeVisualization);
    expect(v2Registered?.charts.getChart('advanced-charts.advanced-statistic')).toBeDefined();
    expect(v2Registered?.charts.getChart('advanced-charts.radar')).toBeDefined();

    getSpy.mockRestore();
  });
});
