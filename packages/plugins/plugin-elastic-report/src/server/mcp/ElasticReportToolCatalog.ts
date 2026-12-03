/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import type { ID, ReportRuntimeOverrides } from '../../shared/types';
import {
  assertAuthenticated,
  assertCanAccessDataView,
  assertCanAccessReport,
  assertCanManageReports,
  canAccessDataView,
  canAccessReport,
  canManageReports,
  normalizeRoleList,
} from '../acl-guard';
import {
  extractCurrentUserId,
  extractServerUserContext,
  type ElasticReportService,
} from '../services/ElasticReportService';

export interface ElasticReportToolDefinition {
  name: string;
  title: string;
  description: string;
  defaultPermission: 'ALLOW' | 'ASK';
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>, ctx?: Partial<Context>) => Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireId(value: unknown, fieldName: string): ID {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) return value.trim();
  throw new Error(`"${fieldName}" is required`);
}

export function createElasticReportToolCatalog(
  app: Application,
  reportService: ElasticReportService,
): ElasticReportToolDefinition[] {
  return [
    {
      name: 'es_list_connections',
      title: 'List Elasticsearch Connections',
      description:
        'List Elasticsearch data source connections configured in NocoBase (via plugin-data-source-elasticsearch) and optionally list matching indices for a connection.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        properties: {
          dataSourceKey: {
            type: 'string',
            description: 'Optional Elasticsearch dataSourceKey to also fetch matching index names.',
          },
          indexPattern: {
            type: 'string',
            description: 'Optional wildcard pattern when listing indices (default "*").',
          },
        },
      },
      async execute(args, ctx) {
        assertCanManageReports(app, ctx);
        const connections = await reportService.listConnections();
        const dsKey = typeof args.dataSourceKey === 'string' ? args.dataSourceKey.trim() : '';
        if (!dsKey) {
          return { connections };
        }
        const pattern =
          typeof args.indexPattern === 'string' && args.indexPattern.trim() ? args.indexPattern.trim() : '*';
        const indices = await reportService.listIndices(dsKey, pattern);
        return { connections, dataSourceKey: dsKey, indices };
      },
    },
    {
      name: 'es_list_data_views',
      title: 'List Elasticsearch Data Views',
      description:
        'List configured Elasticsearch Data Views (index patterns + time fields) used as the foundation for Kibana-style reports.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        properties: {},
      },
      async execute(_args, ctx) {
        assertAuthenticated(ctx);
        const dataViews = await reportService.listDataViews();
        return {
          dataViews: dataViews.filter((dv) => canAccessDataView(app, ctx, dv)),
        };
      },
    },
    {
      name: 'es_upsert_data_view',
      title: 'Create or Update Elasticsearch Data View',
      description:
        'Create or update an Elasticsearch Data View over an existing Elasticsearch dataSourceKey and indexPattern (e.g. "logs-*", "orders-*"), automatically introspecting field capabilities via _field_caps.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        required: ['title', 'dataSourceKey', 'indexPattern'],
        properties: {
          id: {
            type: ['number', 'string'],
            description: 'Optional existing dataViewId to update.',
          },
          title: {
            type: 'string',
            description: 'Human-readable Data View title.',
          },
          dataSourceKey: {
            type: 'string',
            description: 'Key of an Elasticsearch connection from es_list_connections.',
          },
          indexPattern: {
            type: 'string',
            description: 'Elasticsearch index or wildcard pattern, such as "logs-*" or "events-*".',
          },
          timeField: {
            type: 'string',
            description: 'Optional primary date field (e.g. "@timestamp"). Auto-detected if omitted.',
          },
          description: {
            type: 'string',
            description: 'Optional description of the dataset.',
          },
          allowedRoles: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Optional role names allowed to access this Data View (empty means all authenticated viewers).',
          },
        },
      },
      async execute(args, ctx) {
        assertCanManageReports(app, ctx);
        const dataView = await reportService.upsertDataView(
          {
            ...(args.id !== undefined ? { id: requireId(args.id, 'id') } : {}),
            title: typeof args.title === 'string' ? args.title : '',
            dataSourceKey: typeof args.dataSourceKey === 'string' ? args.dataSourceKey : '',
            indexPattern: typeof args.indexPattern === 'string' ? args.indexPattern : '',
            timeField: typeof args.timeField === 'string' ? args.timeField : null,
            description: typeof args.description === 'string' ? args.description : null,
            ...(args.allowedRoles !== undefined ? { allowedRoles: normalizeRoleList(args.allowedRoles) } : {}),
          },
          extractCurrentUserId(ctx),
        );
        return {
          dataView,
          fieldCount: dataView.cachedFields?.length ?? 0,
        };
      },
    },
    {
      name: 'es_inspect_fields',
      title: 'Inspect Data View Field Capabilities',
      description:
        'Inspect Elasticsearch field capabilities (_field_caps) for a Data View: field types, searchable/aggregatable flags, and .keyword subfields. ALWAYS call this before previewing or saving a report so you never guess field names or sort/group on non-aggregatable text fields.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        required: ['dataViewId'],
        properties: {
          dataViewId: {
            type: ['number', 'string'],
            description: 'Target Data View ID from es_list_data_views.',
          },
          refresh: {
            type: 'boolean',
            description: 'Set true to re-fetch live _field_caps from Elasticsearch instead of cached metadata.',
          },
        },
      },
      async execute(args, ctx) {
        assertAuthenticated(ctx);
        const dataViewId = requireId(args.dataViewId, 'dataViewId');
        const refresh = args.refresh === true;
        if (refresh) {
          assertCanManageReports(app, ctx);
        } else {
          const dv = await reportService.getDataView(dataViewId);
          assertCanAccessDataView(app, ctx, dv);
        }
        const { dataView, fields } = await reportService.inspectDataViewFields(dataViewId, refresh);
        return {
          dataView: {
            id: dataView.id,
            title: dataView.title,
            dataSourceKey: dataView.dataSourceKey,
            indexPattern: dataView.indexPattern,
            timeField: dataView.timeField,
          },
          fields,
        };
      },
    },
    {
      name: 'es_preview_report',
      title: 'Preview Elasticsearch Report Query',
      description:
        'Execute a read-only preview of a Kibana-style ReportSpec (table, bar, line, area, pie, or metric) against Elasticsearch (capped at 20 sample rows) to verify total hits, aggregations, filters, KQL search, and sorting before saving.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        required: ['dataViewId', 'spec'],
        properties: {
          dataViewId: {
            type: ['number', 'string'],
            description: 'Target Data View ID.',
          },
          spec: {
            type: 'object',
            description: 'Declarative ReportSpec configuration.',
            required: ['visualization'],
            properties: {
              visualization: {
                type: 'string',
                enum: ['table', 'bar', 'line', 'area', 'pie', 'metric'],
              },
              query: {
                type: 'string',
                description: 'KQL search expression, e.g. \'status >= 500 AND service: "checkout"\'.',
              },
              queryMode: {
                type: 'string',
                enum: ['kql', 'simple'],
              },
              filters: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['field', 'operator'],
                  properties: {
                    field: { type: 'string' },
                    operator: {
                      type: 'string',
                      enum: [
                        'eq',
                        'ne',
                        'in',
                        'not_in',
                        'gt',
                        'gte',
                        'lt',
                        'lte',
                        'between',
                        'contains',
                        'exists',
                        'not_exists',
                      ],
                    },
                    value: {},
                    valueTo: {},
                  },
                },
              },
              lockedFilters: {
                type: 'array',
                description:
                  'Mandatory server-enforced filters (e.g. tenant or department isolation) that viewer interactive overrides can never remove or replace.',
                items: {
                  type: 'object',
                  required: ['field', 'operator'],
                  properties: {
                    field: { type: 'string' },
                    operator: {
                      type: 'string',
                      enum: [
                        'eq',
                        'ne',
                        'in',
                        'not_in',
                        'gt',
                        'gte',
                        'lt',
                        'lte',
                        'between',
                        'contains',
                        'exists',
                        'not_exists',
                      ],
                    },
                    value: {},
                    valueTo: {},
                  },
                },
              },
              sort: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['field', 'order'],
                  properties: {
                    field: { type: 'string' },
                    order: { type: 'string', enum: ['asc', 'desc'] },
                  },
                },
              },
              timeRange: {
                type: 'object',
                properties: {
                  preset: {
                    type: 'string',
                    enum: ['last_15m', 'last_1h', 'last_24h', 'last_7d', 'last_30d', 'last_90d', 'all', 'custom'],
                  },
                  from: { type: 'string' },
                  to: { type: 'string' },
                },
              },
              columns: {
                type: 'array',
                items: { type: 'string' },
              },
              pageSize: {
                type: 'number',
              },
              chart: {
                type: 'object',
                properties: {
                  bucketType: { type: 'string', enum: ['date_histogram', 'terms'] },
                  bucketField: { type: 'string' },
                  calendarInterval: {
                    type: 'string',
                    enum: ['auto', '1m', '5m', '15m', '1h', '1d', '1w', '1M'],
                  },
                  topN: { type: 'number' },
                  metricType: {
                    type: 'string',
                    enum: ['count', 'sum', 'avg', 'min', 'max', 'cardinality', 'p50', 'p95', 'p99'],
                  },
                  metricField: { type: 'string' },
                  metricLabel: { type: 'string' },
                  showHistogram: { type: 'boolean' },
                  splitSeriesField: { type: 'string' },
                  splitSeriesTopN: { type: 'number' },
                  stackMode: { type: 'string', enum: ['none', 'stacked', 'percent'] },
                  comparePreviousPeriod: { type: 'boolean' },
                },
              },
              fieldFormats: {
                type: 'object',
                description:
                  'Optional map of fieldName -> format ("duration_ms" | "bytes" | "percent" | "number" | "status_badge" | "url").',
              },
              allowInteractiveControls: { type: 'boolean' },
              allowExport: { type: 'boolean' },
            },
          },
        },
      },
      async execute(args, ctx) {
        assertCanManageReports(app, ctx);
        const dataViewId = requireId(args.dataViewId, 'dataViewId');
        const { dataView, result } = await reportService.previewReport({
          dataViewId,
          spec: isRecord(args.spec) ? args.spec : { visualization: 'table' },
          forMcp: true,
          userContext: extractServerUserContext(ctx),
        });
        return {
          dataView: {
            id: dataView.id,
            title: dataView.title,
            indexPattern: dataView.indexPattern,
          },
          total: result.total,
          totalRelation: result.totalRelation,
          tookMs: result.tookMs,
          ...(result.timedOut ? { timedOut: true } : {}),
          ...(result.shards ? { shards: result.shards } : {}),
          ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
          visualization: result.visualization,
          columns: result.columns,
          sampleRows: result.rows.slice(0, 10),
          series: result.series,
          ...(result.seriesKeys ? { seriesKeys: result.seriesKeys } : {}),
          histogram: result.histogram,
          metricValue: result.metricValue,
          ...(result.previousMetricValue !== undefined ? { previousMetricValue: result.previousMetricValue } : {}),
          ...(result.deltaPercent !== undefined ? { deltaPercent: result.deltaPercent } : {}),
          metricLabel: result.metricLabel,
          compiledDsl: result.compiledDsl,
        };
      },
    },
    {
      name: 'es_save_report',
      title: 'Create or Update Saved Elasticsearch Report',
      description:
        'Create or update a Saved Elasticsearch Report so users can immediately add an "Elastic Report" block on any NocoBase page and select this report.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        required: ['title', 'dataViewId', 'spec'],
        properties: {
          id: {
            type: ['number', 'string'],
            description: 'Optional existing report ID when updating a report.',
          },
          title: {
            type: 'string',
            description: 'Clear report title displayed in the Elastic Report block picker.',
          },
          description: {
            type: 'string',
            description: 'Optional summary explaining what this report measures or filters.',
          },
          dataViewId: {
            type: ['number', 'string'],
            description: 'Target Data View ID.',
          },
          published: {
            type: 'boolean',
            description:
              'Publish for selection in blocks. Defaults to true for new reports. Omit to retain the current state on update.',
          },
          allowedRoles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional role names allowed to view/run this report (empty means all authenticated viewers).',
          },
          spec: {
            type: 'object',
            description: 'Validated ReportSpec object (same schema as es_preview_report.spec).',
          },
        },
      },
      async execute(args, ctx) {
        assertCanManageReports(app, ctx);
        const saved = await reportService.saveReport(
          {
            ...(args.id !== undefined ? { id: requireId(args.id, 'id') } : {}),
            title: typeof args.title === 'string' ? args.title : '',
            ...(typeof args.description === 'string' ? { description: args.description } : {}),
            dataViewId: requireId(args.dataViewId, 'dataViewId'),
            ...(typeof args.published === 'boolean' ? { published: args.published } : {}),
            ...(args.allowedRoles !== undefined ? { allowedRoles: normalizeRoleList(args.allowedRoles) } : {}),
            spec: isRecord(args.spec) ? args.spec : { visualization: 'table' },
          },
          extractCurrentUserId(ctx),
        );
        return {
          report: saved,
          usageHint: app.i18n.t(saved.published ? 'Published report ready for blocks' : 'Draft saved in Settings', {
            ns: 'plugin-elastic-report',
          }),
        };
      },
    },
    {
      name: 'es_list_reports',
      title: 'List Saved Elasticsearch Reports',
      description:
        'List Saved Elasticsearch Reports (or filter by title keyword) to inspect or refine existing reports.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        properties: {
          search: {
            type: 'string',
            description: 'Optional keyword to filter reports by title.',
          },
          reportId: {
            type: ['number', 'string'],
            description: 'Optional specific reportId to retrieve full report spec.',
          },
        },
      },
      async execute(args, ctx) {
        assertAuthenticated(ctx);
        const isManager = canManageReports(app, ctx);
        if (args.reportId !== undefined && args.reportId !== null && String(args.reportId).trim() !== '') {
          const report = await reportService.getReport(requireId(args.reportId, 'reportId'));
          const dataView = report.dataView ?? (await reportService.getDataView(report.dataViewId));
          assertCanAccessReport(app, ctx, report, dataView);
          return { report };
        }
        const reports = await reportService.listReports({
          publishedOnly: !isManager,
          search: typeof args.search === 'string' ? args.search : undefined,
        });
        return {
          reports: reports.filter((r) => canAccessReport(app, ctx, r, r.dataView)),
        };
      },
    },
    {
      name: 'es_analyze_report',
      title: 'Execute & Analyze Saved Elasticsearch Report (Viewer-Safe)',
      description:
        "Execute a published Saved Elasticsearch Report under the caller's effective NocoBase role and mandatory server lockedFilters, optionally narrowing with KQL or timeRange overrides, to summarize anomalies, top buckets, KPI deltas, or sample logs.",
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        required: ['reportId'],
        properties: {
          reportId: {
            type: ['number', 'string'],
            description: 'ID of the Saved Report from es_list_reports.',
          },
          query: {
            type: 'string',
            description: 'Optional KQL override when the report allows interactive controls.',
          },
          timePreset: {
            type: 'string',
            enum: ['last_15m', 'last_1h', 'last_24h', 'last_7d', 'last_30d', 'last_90d', 'all'],
            description: 'Optional time preset override.',
          },
        },
      },
      async execute(args, ctx) {
        assertAuthenticated(ctx);
        const reportId = requireId(args.reportId, 'reportId');
        const report = await reportService.getReport(reportId);
        const dataView = report.dataView ?? (await reportService.getDataView(report.dataViewId));
        assertCanAccessReport(app, ctx, report, dataView);

        const overrides: ReportRuntimeOverrides = {};
        if (typeof args.query === 'string') {
          overrides.query = args.query;
        }
        if (typeof args.timePreset === 'string' && args.timePreset.trim()) {
          overrides.timeRange = {
            preset: args.timePreset as NonNullable<ReportRuntimeOverrides['timeRange']>['preset'],
          };
        }

        const { result } = await reportService.runSavedReport({
          reportId,
          overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
          requirePublished: false,
          forMcp: true,
          userContext: extractServerUserContext(ctx),
        });

        return {
          report: {
            id: report.id,
            title: report.title,
            visualization: report.visualization,
            dataViewTitle: dataView.title,
            indexPattern: dataView.indexPattern,
          },
          total: result.total,
          totalRelation: result.totalRelation,
          tookMs: result.tookMs,
          ...(result.warnings ? { warnings: result.warnings } : {}),
          metricLabel: result.metricLabel,
          metricValue: result.metricValue,
          ...(result.previousMetricValue !== undefined ? { previousMetricValue: result.previousMetricValue } : {}),
          ...(result.deltaPercent !== undefined ? { deltaPercent: result.deltaPercent } : {}),
          series: result.series.slice(0, 15),
          ...(result.seriesKeys ? { seriesKeys: result.seriesKeys } : {}),
          histogram: result.histogram.slice(0, 24),
          sampleRows: result.rows.slice(0, 15).map((r) => r.source),
        };
      },
    },
    {
      name: 'es_create_dashboard_bundle',
      title: 'Create Multi-Panel Elasticsearch Dashboard Bundle',
      description:
        'Create a coordinated set of Saved Elasticsearch Reports (e.g. KPI with previous-period delta, trend line/area chart, stacked/grouped breakdown bar chart, and Discover table) sharing common Data View, lockedFilters, and allowedRoles, ready to combine with an Elastic Filter Bar on a NocoBase page.',
      defaultPermission: 'ALLOW',
      inputSchema: {
        type: 'object',
        required: ['dataViewId', 'panels'],
        properties: {
          dataViewId: {
            type: ['number', 'string'],
            description: 'Target Data View ID.',
          },
          allowedRoles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional role names applied to every report in the bundle.',
          },
          lockedFilters: {
            type: 'array',
            description: 'Optional mandatory server-enforced filters applied to every report in the bundle.',
            items: {
              type: 'object',
              required: ['field', 'operator'],
              properties: {
                field: { type: 'string' },
                operator: { type: 'string' },
                value: {},
                valueTo: {},
              },
            },
          },
          panels: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            items: {
              type: 'object',
              required: ['title', 'spec'],
              properties: {
                title: { type: 'string' },
                description: { type: 'string' },
                spec: { type: 'object' },
              },
            },
          },
        },
      },
      async execute(args, ctx) {
        assertCanManageReports(app, ctx);
        const dataViewId = requireId(args.dataViewId, 'dataViewId');
        const panels = Array.isArray(args.panels) ? args.panels : [];
        if (panels.length === 0 || panels.length > 8) {
          throw new Error('"panels" must contain between 1 and 8 report definitions');
        }
        const sharedRoles = args.allowedRoles !== undefined ? normalizeRoleList(args.allowedRoles) : undefined;
        const sharedLockedFilters = Array.isArray(args.lockedFilters) ? args.lockedFilters : undefined;
        const userId = extractCurrentUserId(ctx);

        const createdReports = [];
        for (const panel of panels) {
          if (!isRecord(panel)) continue;
          const rawSpec: Record<string, unknown> = isRecord(panel.spec)
            ? { ...panel.spec }
            : { visualization: 'table' };
          if (sharedLockedFilters && !Array.isArray(rawSpec.lockedFilters)) {
            rawSpec.lockedFilters = sharedLockedFilters;
          }
          const saved = await reportService.saveReport(
            {
              title: typeof panel.title === 'string' ? panel.title : 'Dashboard Panel',
              description: typeof panel.description === 'string' ? panel.description : null,
              dataViewId,
              published: true,
              ...(sharedRoles !== undefined ? { allowedRoles: sharedRoles } : {}),
              spec: rawSpec,
            },
            userId,
          );
          createdReports.push({
            id: saved.id,
            title: saved.title,
            visualization: saved.visualization,
          });
        }

        return {
          createdCount: createdReports.length,
          reports: createdReports,
          usageHint:
            'Add an "Elastic Filter Bar" block at the top of a NocoBase /v/ page, then add an "Elastic Report" block for each created report so all panels cross-filter together.',
        };
      },
    },
  ];
}
