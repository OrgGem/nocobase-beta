/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigProvider } from 'antd';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HIGHLIGHT_POST_TAG, HIGHLIGHT_PRE_TAG } from '../../shared/constants';

const mocks = vi.hoisted(() => {
  const request = vi.fn();
  const apiClient = { request };
  const registerModelLoaders = vi.fn();
  const registerComponents = vi.fn();
  const addMenuItem = vi.fn();
  const addPageTabItem = vi.fn();
  const setPluginSettingsLink = vi.fn();

  class MockBlockModel {
    props: Record<string, unknown> = {};
    static definedMeta: Record<string, unknown> | undefined;
    static definedMetas: Record<string, unknown>[] = [];
    static registeredFlows: Record<string, unknown>[] = [];

    static define(meta: Record<string, unknown>) {
      this.definedMeta = meta;
      this.definedMetas.push(meta);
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
    app: Record<string, unknown>;
    flowEngine = { registerModelLoaders, getModel: vi.fn(), flowSettings: { registerComponents } };
    pluginSettingsManager = {
      addMenuItem,
      addPageTabItem,
      setPluginSettingsLink,
    };

    constructor(options: Record<string, unknown> = {}, app: Record<string, unknown> = {}) {
      this.options = options;
      this.app = app;
    }

    t(key: string) {
      return key;
    }
  }

  return {
    request,
    apiClient,
    registerModelLoaders,
    registerComponents,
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

vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: class {},
  NodeDefaultView: () => null,
}));

import { clearDashboardScope } from '../bus/DashboardFilterBus';
import { ElasticBasicChart } from '../components/ElasticBasicCharts';
import { ElasticFilterBar } from '../components/ElasticFilterBar';
import { ElasticReportBlock } from '../components/ElasticReportBlock';
import { HighlightText } from '../components/HighlightText';
import { ElasticFilterBarBlockModel } from '../models/ElasticFilterBarBlockModel';
import { ElasticReportBlockModel } from '../models/ElasticReportBlockModel';
import { PluginElasticReportClient } from '../plugin';
import { reportDestinationContext } from '../report-destination';

function renderWithoutMotion(ui: React.ReactElement) {
  return render(<ConfigProvider theme={{ token: { motion: false }, hashed: false }}>{ui}</ConfigProvider>);
}

describe('plugin-elastic-report client-v2', () => {
  beforeEach(() => {
    mocks.request.mockReset();
    mocks.registerModelLoaders.mockClear();
    mocks.addMenuItem.mockClear();
    mocks.addPageTabItem.mockClear();
    mocks.setPluginSettingsLink.mockClear();
  });

  afterEach(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    cleanup();
  });

  it('registers Report + FilterBar block loaders, settings page, and workflow instruction on load()', async () => {
    const registerInstructionGroup = vi.fn();
    const registerInstruction = vi.fn();
    const mockApp = {
      pm: {
        get: (name: string) => (name === 'workflow' ? { registerInstructionGroup, registerInstruction } : undefined),
      },
    };
    const plugin = new PluginElasticReportClient({ name: 'plugin-elastic-report' } as never, mockApp as never);
    await plugin.load();

    expect(mocks.registerComponents).toHaveBeenCalledWith({
      ElasticReportSelect: expect.any(Function),
    });
    expect(mocks.registerModelLoaders).toHaveBeenCalledWith(
      expect.objectContaining({
        ElasticReportBlockModel: expect.objectContaining({
          extends: 'BlockModel',
        }),
        ElasticFilterBarBlockModel: expect.objectContaining({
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
    expect(registerInstructionGroup).toHaveBeenCalledWith(
      'elastic-report',
      expect.objectContaining({ key: 'elastic-report' }),
    );
    expect(registerInstruction).toHaveBeenCalledWith('elastic-report-query', expect.any(Function));
    expect(ElasticReportBlockModel).toBeDefined();
    expect(ElasticFilterBarBlockModel).toBeDefined();
    expect(mocks.MockBlockModel.definedMetas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Elastic Report',
          createModelOptions: { use: 'ElasticReportBlockModel' },
        }),
        expect.objectContaining({
          label: 'Elastic Filter Bar',
          createModelOptions: { use: 'ElasticFilterBarBlockModel' },
        }),
      ]),
    );
  });

  it('attaches the chosen tab and published report from an empty page to the user message', async () => {
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    const close = vi.fn();
    const routes = [
      {
        type: 'group',
        title: 'QA',
        children: [
          {
            type: 'flowPage',
            title: 'Overview',
            schemaUid: 'single-page',
            enableTabs: false,
            children: [{ type: 'tabs', hidden: true, schemaUid: 'implicit-tab' }],
          },
          {
            type: 'flowPage',
            title: 'Sales',
            schemaUid: 'page',
            enableTabs: true,
            children: [
              { type: 'tabs', title: 'First', schemaUid: 'first' },
              { type: 'tabs', title: 'Second', schemaUid: 'second' },
            ],
          },
        ],
      },
    ];
    mocks.request.mockResolvedValue({ data: { data: [{ id: 12, title: 'Revenue', visualization: 'metric' }] } });
    const dialog = vi.fn();
    reportDestinationContext.menu.onClick({
      ctx: { t: (key: string) => key, routeRepository: { listAccessible: () => routes }, viewer: { dialog } } as never,
      contextItems: [{ type: 'elastic-report-destination', uid: 'first' }],
      onAdd,
      onRemove,
    });
    await act(async () => {
      renderWithoutMotion(dialog.mock.calls[0][0].content({ close }));
    });
    const user = userEvent.setup();
    const attach = screen.getByRole('button', { name: 'Attach destination' });
    expect(attach).toBeDisabled();
    await act(async () => {
      await user.click(screen.getByRole('combobox', { name: 'Page and tab' }));
    });
    expect(screen.getByText('QA / Overview')).toBeTruthy();
    await act(async () => {
      await user.click(screen.getByText('QA / Sales / Second'));
    });
    await act(async () => {
      await user.click(screen.getByRole('combobox', { name: 'Report' }));
    });
    await act(async () => {
      await user.click(screen.getByText('Revenue'));
    });
    await act(async () => {
      await user.click(attach);
    });
    await waitFor(() =>
      expect(onAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          uid: 'second',
          content: { pageUid: 'page', tabUid: 'second', reportId: 12 },
        }),
      ),
    );
    expect(onRemove).toHaveBeenCalledWith('first');
    expect(close).toHaveBeenCalledOnce();
  });

  it('updates the mounted report block settings on notification', async () => {
    const eventBus = new EventTarget();
    const plugin = new PluginElasticReportClient({} as never, { eventBus } as never);
    const target = { use: 'ElasticReportBlockModel', setStepParams: vi.fn(), setProps: vi.fn() };
    vi.mocked(plugin.flowEngine.getModel).mockReturnValue(target as never);
    await plugin.load();
    eventBus.dispatchEvent(
      new CustomEvent('ws:message:elastic-report:block-settings', {
        detail: { blockUid: 'selected', changes: { compact: true } },
      }),
    );
    expect(plugin.flowEngine.getModel).toHaveBeenCalledWith('selected', true);
    expect(target.setStepParams).toHaveBeenCalledWith('elasticReportBlockSettings', 'editReport', { compact: true });
    expect(target.setProps).toHaveBeenCalledWith({ compact: true });
  });

  it('renders Elasticsearch highlights safely with <mark> without injecting raw HTML', () => {
    const text = ` Normal <img src=x onerror=alert(1)> ${HIGHLIGHT_PRE_TAG}matched term${HIGHLIGHT_POST_TAG} tail`;
    const { container } = renderWithoutMotion(<HighlightText text={text} />);

    const mark = container.querySelector('mark');
    expect(mark?.textContent).toBe('matched term');
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('renders accessible SVG bar chart, switches to data table, and indicates >= on truncated KPI counts', async () => {
    const user = userEvent.setup();
    renderWithoutMotion(
      <div>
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
        />
        <ElasticBasicChart
          title="Total Errors KPI"
          visualization="metric"
          metricType="count"
          metricLabel="Error Count"
          metricValue={10000}
          totalHits={10000}
          totalRelation="gte"
          series={[]}
        />
      </div>,
    );

    expect(screen.getByRole('img', { name: /Requests by Service/i })).toBeTruthy();
    expect(screen.getByText('≥')).toBeTruthy();
    expect(screen.getByText(/Hits: 10,000\+/)).toBeTruthy();

    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Show data table' }));
    });
    expect(await screen.findByText('checkout')).toBeTruthy();
    expect(screen.getByText('catalog')).toBeTruthy();
  });

  it('preserves KQL, custom timeRange bounds on Refresh, lockedFilters, shard warnings, and edited filter pills', async () => {
    const user = userEvent.setup();
    const savedSpec = {
      visualization: 'table' as const,
      query: 'status >= 400',
      lockedFilters: [
        { id: 'lock-1', field: 'region', operator: 'eq' as const, value: 'ap-southeast-1', enabled: true },
      ],
      filters: [{ id: 'f1', field: 'service', operator: 'eq' as const, value: 'checkout-api', enabled: true }],
      timeRange: {
        preset: 'custom' as const,
        from: '2026-11-29T00:00:00Z',
        to: '2026-11-30T00:00:00Z',
      },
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
                { name: 'region', type: 'keyword', searchable: true, aggregatable: true },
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
                spec: {
                  ...savedSpec,
                  filters: savedSpec.filters.map((f) => ({ ...f })),
                  lockedFilters: savedSpec.lockedFilters.map((f) => ({ ...f })),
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
                timedOut: true,
                shards: { total: 5, successful: 4, skipped: 0, failed: 1 },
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

    await act(async () => {
      renderWithoutMotion(<ElasticReportBlock reportId={10} showToolbar={true} />);
    });

    await waitFor(() => {
      expect(screen.getByText('gateway')).toBeTruthy();
    });

    // Locked filter badge and partial shard/timeout warning alert are both rendered
    expect(screen.getByText(/region eq ap-southeast-1/)).toBeTruthy();
    expect(screen.getByText('Partial results warning')).toBeTruthy();
    expect(screen.getByText(/Failed shards: 1 \/ 5/)).toBeTruthy();

    // Clicking Refresh preserves custom timeRange { preset: 'custom', from, to }
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Refresh' }));
    });
    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'esReportService:runReport',
          data: expect.objectContaining({
            reportId: 10,
            overrides: expect.objectContaining({
              timeRange: {
                preset: 'custom',
                from: '2026-11-29T00:00:00Z',
                to: '2026-11-30T00:00:00Z',
              },
            }),
          }),
        }),
      );
    });

    const searchInput = screen.getByRole('combobox', { name: 'KQL / Search Query' }) as HTMLInputElement;
    expect(searchInput.value).toBe('status >= 400');

    await act(async () => {
      await user.clear(searchInput);
      await user.type(searchInput, 'status >= 500');
      await user.click(screen.getByRole('button', { name: /Search/i }));
    });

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
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Edit Filter: service' }));
    });
    const valueInput = await screen.findByDisplayValue('checkout-api');
    await act(async () => {
      await user.clear(valueInput);
      await user.type(valueInput, 'auth-service');
      await user.click(screen.getByRole('button', { name: 'Apply' }));
    });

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

  it('supports stacked multi-series charts, KPI delta badges, DashboardFilterBus cross-filtering, cell + filter, and fieldFormats', async () => {
    const user = userEvent.setup();
    const scopeKey = 'page-root-test:ops';
    clearDashboardScope(scopeKey);

    mocks.request.mockImplementation(async (cfg: { url: string; data?: Record<string, unknown> }) => {
      if (cfg.url === 'esReportService:getReportMeta') {
        return {
          data: {
            data: {
              report: {
                id: 21,
                title: 'Service Latency Table',
                dataViewId: 1,
                visualization: 'table',
                published: true,
                spec: {
                  visualization: 'table',
                  columns: ['@timestamp', 'service', 'status', 'latency_ms'],
                  fieldFormats: {
                    status: 'status_badge',
                    latency_ms: 'duration_ms',
                  },
                  contextBindings: [{ esField: 'customer_id', recordFieldPath: 'account.code' }],
                  allowInteractiveControls: true,
                  allowExport: true,
                },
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
                { name: 'latency_ms', type: 'double', searchable: true, aggregatable: true },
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
                id: 21,
                title: 'Service Latency Table',
                dataViewId: 1,
                visualization: 'table',
                published: true,
                spec: {
                  visualization: 'table',
                  columns: ['@timestamp', 'service', 'status', 'latency_ms'],
                  fieldFormats: {
                    status: 'status_badge',
                    latency_ms: 'duration_ms',
                  },
                  contextBindings: [{ esField: 'customer_id', recordFieldPath: 'account.code' }],
                  allowInteractiveControls: true,
                  allowExport: true,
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
                tookMs: 3,
                visualization: 'table',
                columns: ['@timestamp', 'service', 'status', 'latency_ms'],
                rows: [
                  {
                    _id: 'doc-21',
                    _index: 'logs-2026',
                    source: {
                      '@timestamp': '2026-11-30T02:00:00Z',
                      service: 'payments',
                      status: 502,
                      latency_ms: 1500,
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
      return { data: { data: { buckets: [] } } };
    });

    await act(async () => {
      renderWithoutMotion(
        <div>
          <ElasticBasicChart
            title="Stacked Latency by Service"
            visualization="bar"
            stackMode="stacked"
            seriesKeys={['checkout', 'payments']}
            metricLabel="P95 Latency"
            metricValue={null}
            totalHits={25}
            series={[
              {
                key: '10:00',
                label: '10:00',
                value: 600,
                count: 25,
                breakdown: [
                  { seriesKey: 'checkout', value: 250, count: 15 },
                  { seriesKey: 'payments', value: 350, count: 10 },
                ],
              },
            ]}
          />
          <ElasticBasicChart
            title="P95 Latency KPI"
            visualization="metric"
            metricType="p95"
            metricLabel="P95 Latency"
            metricValue={250}
            previousMetricValue={200}
            deltaPercent={25}
            totalHits={100}
            series={[]}
          />
          <ElasticFilterBar scopeKey={scopeKey} showGlobalKql={true} showGlobalTimeRange={true} />
          <ElasticReportBlock
            reportId={21}
            scopeKey={scopeKey}
            subscribeDashboardFilters={true}
            contextRecord={{ account: { code: 'ACME-01' } }}
          />
        </div>,
      );
    });

    // Formatted duration_ms (1500 -> "1.50 s") and KPI previous-period delta (+25%) are rendered
    await waitFor(() => {
      expect(screen.getByText('1.50 s')).toBeTruthy();
    });
    expect(screen.getByText(/\+25%/)).toBeTruthy();

    // Context binding filter (customer_id = ACME-01) is sent automatically
    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'esReportService:runReport',
          data: expect.objectContaining({
            reportId: 21,
            overrides: expect.objectContaining({
              contextFilters: [expect.objectContaining({ field: 'customer_id', operator: 'eq', value: 'ACME-01' })],
            }),
          }),
        }),
      );
    });

    // Global KQL from ElasticFilterBar propagates via DashboardFilterBus to ElasticReportBlock
    const kqlInputs = screen.getAllByRole('combobox', { name: 'KQL / Search Query' });
    await act(async () => {
      await user.type(kqlInputs[0], 'status >= 500');
      await user.click(screen.getByRole('button', { name: 'Apply' }));
    });

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'esReportService:runReport',
          data: expect.objectContaining({
            reportId: 21,
            overrides: expect.objectContaining({
              query: 'status >= 500',
            }),
          }),
        }),
      );
    });

    // Clicking Discover cell "+" button pushes shared cross-filter pill to ElasticFilterBar and re-queries
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Filter for value: service=payments' }));
    });

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'esReportService:runReport',
          data: expect.objectContaining({
            reportId: 21,
            overrides: expect.objectContaining({
              sharedFilters: [expect.objectContaining({ field: 'service', operator: 'eq', value: 'payments' })],
            }),
          }),
        }),
      );
    });
    expect(screen.getByText(/service eq payments/)).toBeTruthy();
  });

  it('provides guided KQL autocomplete for fields, operators, live Elasticsearch top values, and Enter-to-submit', async () => {
    const user = userEvent.setup();

    mocks.request.mockImplementation(async (cfg: { url: string; data?: Record<string, unknown> }) => {
      if (cfg.url === 'esReportService:getReportMeta') {
        return {
          data: {
            data: {
              report: {
                id: 30,
                title: 'Guided Search Report',
                dataViewId: 1,
                visualization: 'table',
                published: true,
                spec: {
                  visualization: 'table',
                  columns: ['@timestamp', 'service', 'status'],
                  allowInteractiveControls: true,
                },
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
      if (cfg.url === 'esReportService:inspectTopValues') {
        return {
          data: {
            data: {
              field: cfg.data?.field,
              resolvedField: cfg.data?.field,
              totalDocs: 50,
              buckets:
                cfg.data?.field === 'service'
                  ? [
                      { value: 'gateway', count: 32, percentage: 64 },
                      { value: 'billing-api', count: 18, percentage: 36 },
                    ]
                  : [{ value: '500', count: 20, percentage: 40 }],
            },
          },
        };
      }
      if (cfg.url === 'esReportService:runReport') {
        return {
          data: {
            data: {
              report: {
                id: 30,
                title: 'Guided Search Report',
                dataViewId: 1,
                visualization: 'table',
                published: true,
                spec: {
                  visualization: 'table',
                  columns: ['@timestamp', 'service', 'status'],
                  allowInteractiveControls: true,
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
                tookMs: 2,
                visualization: 'table',
                columns: ['@timestamp', 'service', 'status'],
                rows: [],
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

    await act(async () => {
      renderWithoutMotion(<ElasticReportBlock reportId={30} showToolbar={true} />);
    });

    const kqlCombo = await screen.findByRole('combobox', { name: 'KQL / Search Query' });

    // 1. Focus empty search input -> field suggestions appear
    await act(async () => {
      await user.click(kqlCombo);
    });
    const serviceFieldOpt = await screen.findByRole('option', { name: /service/i });

    // 2. Click `service` -> inserts `service: ` and automatically loads live top values from Elasticsearch
    await act(async () => {
      await user.click(serviceFieldOpt);
    });
    expect((kqlCombo as HTMLInputElement).value).toBe('service: ');

    const gatewayValOpt = await screen.findByRole('option', { name: /"gateway"/i });
    expect(mocks.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'esReportService:inspectTopValues',
        data: expect.objectContaining({
          reportId: 30,
          field: 'service',
          overrides: expect.objectContaining({
            query: '',
          }),
        }),
      }),
    );
    await act(async () => {
      await user.click(gatewayValOpt);
    });
    expect((kqlCombo as HTMLInputElement).value).toBe('service: "gateway" ');

    // 3. Press Enter directly without highlighting another option -> executes the search immediately
    await act(async () => {
      await user.keyboard('{Enter}');
    });

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'esReportService:runReport',
          data: expect.objectContaining({
            reportId: 30,
            overrides: expect.objectContaining({
              query: 'service: "gateway"',
            }),
          }),
        }),
      );
    });
  });
});
