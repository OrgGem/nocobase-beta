/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/client';
import PluginDataVisualizationClientV2 from '@nocobase/plugin-data-visualization/client-v2';

import { createAdvancedCharts } from '../client-v2/charts';
import { patchDataVisualizationChartBlock } from '../client-v2/compat/registerDataVisualizationCompat';
import models from './models';

declare global {
  interface Window {
    __nocobaseAdvanceCharts?: {
      chartTypes: unknown;
      charts: string[];
    };
  }
}

type ChartRegistryLike = PluginDataVisualizationClientV2['charts'];

type DataVisualizationPluginLike = {
  charts?: ChartRegistryLike;
};

export class PluginAdvanceChartsClient extends Plugin {
  private getDataVisualizationPlugin() {
    try {
      return (this.app.pm.get('@nocobase/plugin-data-visualization') || this.app.pm.get('data-visualization')) as
        | DataVisualizationPluginLike
        | undefined;
    } catch {
      return undefined;
    }
  }

  private addAdvancedChartsGroup(charts?: ChartRegistryLike) {
    if (!charts) {
      return false;
    }
    if (!charts.getChart('advanced-charts.advanced-statistic')) {
      charts.addGroup('advanced-charts', {
        title: String(this.t('Advanced Charts')),
        charts: createAdvancedCharts(),
        sort: -0.5,
      });
    }
    return true;
  }

  private async registerV2AdvancedCharts() {
    const pm = this.app.pm as unknown as {
      get: (target: unknown) => DataVisualizationPluginLike | undefined;
      add?: (target: unknown, opts?: Record<string, unknown>) => Promise<unknown>;
    };

    let v2Plugin = pm.get(PluginDataVisualizationClientV2);
    if (!v2Plugin && typeof pm.add === 'function') {
      await pm.add(PluginDataVisualizationClientV2, {});
      v2Plugin = pm.get(PluginDataVisualizationClientV2);
    }

    if (this.addAdvancedChartsGroup(v2Plugin?.charts)) {
      return v2Plugin?.charts;
    }
    return undefined;
  }

  private registerAdvancedCharts() {
    const dataVisualization = this.getDataVisualizationPlugin();
    if (!this.addAdvancedChartsGroup(dataVisualization?.charts)) {
      return undefined;
    }
    return dataVisualization?.charts;
  }

  async load() {
    this.flowEngine.registerModels(models);
    const v1Charts = this.registerAdvancedCharts();
    const v2Charts = await this.registerV2AdvancedCharts();
    const activeCharts = v2Charts || v1Charts;

    if (activeCharts) {
      await patchDataVisualizationChartBlock(this.flowEngine);
      if (typeof window !== 'undefined') {
        window.__nocobaseAdvanceCharts = {
          chartTypes: activeCharts.getChartTypes(),
          charts: Object.keys(activeCharts.getCharts()),
        };
      }
    }
  }
}

export default PluginAdvanceChartsClient;
