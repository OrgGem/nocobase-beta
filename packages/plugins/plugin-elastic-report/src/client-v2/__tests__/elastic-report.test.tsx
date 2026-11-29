/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HIGHLIGHT_POST_TAG, HIGHLIGHT_PRE_TAG } from '../../shared/constants';

const mocks = vi.hoisted(() => {
  const request = vi.fn();
  const apiClient = { request };
  const registerModelLoaders = vi.fn();
  const addMenuItem = vi.fn();
  const addPageTabItem = vi.fn();
  const setPluginSettingsLink = vi.fn();

  class MockBlockModel {
    props: Record<string, unknown> = {};
    static definedMeta: Record<string, unknown> | undefined;
    static registeredFlows: Record<string, unknown>[] = [];

    static define(meta: Record<string, unknown>) {
      this.definedMeta = meta;
    }

    static registerFlow(flow: Record<string, unknown>) {
      this.registeredFlows.push(flow);
    }

    setProps(next: Record<string, unknown>) {
      this.props = { ...this.props, ...next };
    }
  }

  class MockPlugin {
    options: Record<string, unknown>;
    flowEngine = { registerModelLoaders };
    pluginSettingsManager = {
      addMenuItem,
      addPageTabItem,
      setPluginSettingsLink,
    };

    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
    }

    t(key: string) {
      return key;
    }
  }

  return {
    request,
    apiClient,
    registerModelLoaders,
    addMenuItem,
    addPageTabItem,
    setPluginSettingsLink,
    MockBlockModel,
    MockPlugin,
  };
});

vi.mock('@nocobase/client-v2', () => ({
  BlockModel: mocks.MockBlockModel,
  Plugin: mocks.MockPlugin,
  Application: class {},
  useApp: () => ({
    apiClient: mocks.apiClient,
  }),
}));

vi.mock('@nocobase/flow-engine', () => ({
  tExpr: (key: string) => key,
  useFlowEngine: () => ({
    context: {
      t: (key: string) => key,
    },
  }),
}));

import { ElasticBasicChart } from '../components/ElasticBasicCharts';
import { ElasticReportBlock } from '../components/ElasticReportBlock';
import { HighlightText } from '../components/HighlightText';
import { ElasticReportBlockModel } from '../models/ElasticReportBlockModel';
import { PluginElasticReportClient } from '../plugin';

describe('plugin-elastic-report client-v2', () => {
  beforeEach(() => {
    mocks.request.mockReset();
    mocks.registerModelLoaders.mockClear();
    mocks.addMenuItem.mockClear();
    mocks.addPageTabItem.mockClear();
    mocks.setPluginSettingsLink.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('registers ElasticReportBlockModel loader and settings page on load()', async () => {
    const plugin = new PluginElasticReportClient({ name: 'plugin-elastic-report' } as never, {} as never);
    await plugin.load();

    expect(mocks.registerModelLoaders).toHaveBeenCalledWith(
      expect.objectContaining({
        ElasticReportBlockModel: expect.objectContaining({
          extends: 'BlockModel',
        }),
      }),
    );
    expect(mocks.addMenuItem).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'elastic-report',
        aclSnippet: 'pm.elastic-report',
      }),
    );
    expect(mocks.addPageTabItem).toHaveBeenCalledTimes(1);
    expect(ElasticReportBlockModel.definedMeta).toMatchObject({
      label: 'Elastic Report',
      createModelOptions: { use: 'ElasticReportBlockModel' },
    });
  });

  it('renders Elasticsearch highlights safely with <mark> without injecting raw HTML', () => {
    const text = ` Normal <img src=x onerror=alert(1)> ${HIGHLIGHT_PRE_TAG}matched term${HIGHLIGHT_POST_TAG} tail`;
    const { container } = render(<HighlightText text={text} />);

    const mark = container.querySelector('mark');
    expect(mark?.textContent).toBe('matched term');
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('renders accessible SVG bar chart and switches to data table view on demand', async () => {
    const user = userEvent.setup();
    render(
      <ElasticBasicChart
        title="Requests by Service"
        visualization="bar"
        metricLabel="Requests"
        metricValue={null}
        totalHits={42}
        series={[
          { key: 'checkout', label: 'checkout', value: 30, count: 30 },
          { key: 'catalog', label: 'catalog', value: 12, count: 12 },
        ]}
      />,
    );

    expect(screen.getByRole('img', { name: /Requests by Service/i })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show data table' }));
    expect(screen.getByText('checkout')).toBeTruthy();
    expect(screen.getByText('catalog')).toBeTruthy();
  });

  it('preserves KQL and inline-edited filter pills when server returns unchanged saved report spec', async () => {
    const user = userEvent.setup();
    const savedSpec = {
      visualization: 'table' as const,
      query: 'status >= 400',
      filters: [{ id: 'f1', field: 'service', operator: 'eq' as const, value: 'checkout-api', enabled: true }],
      timeRange: { preset: 'last_7d' as const },
      columns: ['@timestamp', 'service', 'status'],
      pageSize: 20,
      allowInteractiveControls: true,
    };

    mocks.request.mockImplementation(async (cfg: { url: string; data?: Record<string, unknown> }) => {
      if (cfg.url === 'esReportService:getReportMeta') {
        return {
          data: {
            data: {
              report: {
                id: 10,
                title: 'Gateway Error Logs (Discover Table)',
                dataViewId: 1,
                visualization: 'table',
                published: true,
                spec: { ...savedSpec },
              },
              dataView: {
                id: 1,
                title: 'Logs',
                dataSourceKey: 'es_main',
                indexPattern: 'logs-*',
                timeField: '@timestamp',
              },
              fields: [
                { name: '@timestamp', type: 'date', searchable: true, aggregatable: true },
                { name: 'service', type: 'keyword', searchable: true, aggregatable: true },
                { name: 'status', type: 'integer', searchable: true, aggregatable: true },
              ],
            },
          },
        };
      }

      if (cfg.url === 'esReportService:runReport') {
        return {
          data: {
            data: {
              report: {
                id: 10,
                title: 'Gateway Error Logs (Discover Table)',
                dataViewId: 1,
                visualization: 'table',
                published: true,
                // Real server always returns the persisted spec (with a fresh object reference), NOT overrides
                spec: {
                  ...savedSpec,
                  filters: savedSpec.filters.map((f) => ({ ...f })),
                },
              },
              dataView: {
                id: 1,
                title: 'Logs',
                dataSourceKey: 'es_main',
                indexPattern: 'logs-*',
                timeField: '@timestamp',
              },
              result: {
                total: 1,
                totalRelation: 'eq',
                tookMs: 4,
                visualization: 'table',
                columns: ['@timestamp', 'service', 'status'],
                rows: [
                  {
                    _id: 'doc-1',
                    _index: 'logs-2026',
                    source: {
                      '@timestamp': '2026-11-30T01:00:00Z',
                      service: 'gateway',
                      status: 503,
                    },
                  },
                ],
                series: [],
                histogram: [],
                metricValue: null,
                metricLabel: 'Count',
                compiledDsl: { query: { match_all: {} } },
              },
            },
          },
        };
      }
      return { data: { data: [] } };
    });

    render(<ElasticReportBlock reportId={10} showToolbar={true} />);

    await waitFor(() => {
      expect(screen.getByText('gateway')).toBeTruthy();
    });

    const searchInput = screen.getByRole('textbox', { name: 'KQL / Search Query' }) as HTMLInputElement;
    expect(searchInput.value).toBe('status >= 400');

    await user.clear(searchInput);
    await user.type(searchInput, 'status >= 500');
    await user.click(screen.getByRole('button', { name: /Search/i }));

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'esReportService:runReport',
          data: expect.objectContaining({
            reportId: 10,
            overrides: expect.objectContaining({
              query: 'status >= 500',
            }),
          }),
        }),
      );
    });
    expect(searchInput.value).toBe('status >= 500');

    // Click existing filter pill to edit its value in place
    await user.click(screen.getByRole('button', { name: 'Edit Filter: service' }));
    const valueInput = screen.getByDisplayValue('checkout-api');
    await user.clear(valueInput);
    await user.type(valueInput, 'auth-service');
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'esReportService:runReport',
          data: expect.objectContaining({
            reportId: 10,
            overrides: expect.objectContaining({
              query: 'status >= 500',
              filters: [expect.objectContaining({ field: 'service', operator: 'eq', value: 'auth-service' })],
            }),
          }),
        }),
      );
    });
    expect(screen.getByText(/service eq auth-service/)).toBeTruthy();
  });
});
