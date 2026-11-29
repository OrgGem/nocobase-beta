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
import type { ID } from '../../shared/types';
import { assertAuthenticated, assertCanManageReports, canManageReports } from '../acl-guard';
import { extractCurrentUserId, type ElasticReportService } from '../services/ElasticReportService';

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
        return { dataViews };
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
                    enum: ['count', 'sum', 'avg', 'min', 'max', 'cardinality'],
                  },
                  metricField: { type: 'string' },
                  metricLabel: { type: 'string' },
                  showHistogram: { type: 'boolean' },
                },
              },
              allowInteractiveControls: { type: 'boolean' },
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
          visualization: result.visualization,
          columns: result.columns,
          sampleRows: result.rows.slice(0, 10),
          series: result.series,
          histogram: result.histogram,
          metricValue: result.metricValue,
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
            description: 'Whether the report is published for selection in page blocks (default true).',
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
            description: typeof args.description === 'string' ? args.description : null,
            dataViewId: requireId(args.dataViewId, 'dataViewId'),
            published: args.published !== false,
            spec: isRecord(args.spec) ? args.spec : { visualization: 'table' },
          },
          extractCurrentUserId(ctx),
        );
        return {
          report: saved,
          usageHint:
            'Report saved and published. Users can open any NocoBase /v/ page, click Add Block -> Elastic Report, and select this report from the dropdown.',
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
          if (!isManager && !report.published) {
            throw new Error('Report not found');
          }
          return { report };
        }
        const reports = await reportService.listReports({
          publishedOnly: !isManager,
          search: typeof args.search === 'string' ? args.search : undefined,
        });
        return { reports };
      },
    },
  ];
}
