/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import { HIGHLIGHT_POST_TAG, HIGHLIGHT_PRE_TAG } from '../../shared/constants';
import type { EsFieldCapability } from '../../shared/types';
import { buildEsClientOptions, inferConnectionModes } from '../services/ElasticsearchConnectionService';
import { escapeCsvCell } from '../services/ReportExportService';
import {
  KqlSyntaxError,
  buildFieldCapabilityMap,
  compileKqlToQueryDsl,
  compileSearchRequest,
  normalizeReportSpec,
  parseSearchResponse,
  resolveServerLockedFilters,
} from '../services/ReportQueryCompiler';
import { evaluateThreshold } from '../workflow/ElasticReportQueryInstruction';

const SAMPLE_FIELDS: EsFieldCapability[] = [
  { name: '@timestamp', type: 'date', searchable: true, aggregatable: true },
  {
    name: 'service',
    type: 'text',
    searchable: true,
    aggregatable: false,
    keywordSubfield: 'service.keyword',
  },
  {
    name: 'service.keyword',
    type: 'keyword',
    searchable: true,
    aggregatable: true,
    isSubfield: true,
  },
  { name: 'status', type: 'integer', searchable: true, aggregatable: true },
  { name: 'latency_ms', type: 'double', searchable: true, aggregatable: true },
];

describe('ReportQueryCompiler', () => {
  it('compiles KQL boolean, range, wildcard, exists, and phrase clauses accurately', () => {
    const fieldMap = buildFieldCapabilityMap(SAMPLE_FIELDS);

    const dsl = compileKqlToQueryDsl(
      'status >= 500 AND (service: "checkout-api" OR service: auth*) AND NOT trace_id: *',
      fieldMap,
    );

    expect(dsl).toEqual({
      bool: {
        must: [
          { range: { status: { gte: 500 } } },
          {
            bool: {
              should: [
                { match_phrase: { service: 'checkout-api' } },
                { wildcard: { 'service.keyword': { value: 'auth*', case_insensitive: true } } },
              ],
              minimum_should_match: 1,
            },
          },
          {
            bool: {
              must_not: [{ exists: { field: 'trace_id' } }],
            },
          },
        ],
      },
    });
  });

  it('resolves .keyword subfield automatically for filters and sorts on text fields', () => {
    const spec = normalizeReportSpec({
      visualization: 'table',
      query: 'timeout',
      filters: [
        { field: 'service', operator: 'eq', value: 'payment' },
        { field: 'status', operator: 'ne', value: 200 },
      ],
      sort: [{ field: 'service', order: 'asc' }],
      timeRange: { preset: 'last_1h' },
      columns: ['@timestamp', 'service', 'status'],
      pageSize: 25,
    });

    const { body } = compileSearchRequest({
      spec,
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });

    expect(body.size).toBe(25);
    expect(body.sort).toEqual([
      { 'service.keyword': { order: 'asc', unmapped_type: 'keyword' } },
      { _doc: { order: 'asc' } },
    ]);
    expect(body.query).toEqual({
      bool: {
        must: [
          {
            simple_query_string: {
              query: 'timeout',
              default_operator: 'and',
              lenient: true,
            },
          },
        ],
        filter: [
          { term: { 'service.keyword': 'payment' } },
          { range: { '@timestamp': { gte: 'now-1h', lte: 'now' } } },
        ],
        must_not: [{ term: { status: 200 } }],
      },
    });
    expect(body.aggs).toEqual({
      es_time_histogram: {
        auto_date_histogram: {
          field: '@timestamp',
          buckets: 24,
        },
      },
    });
  });

  it('supports search_after cursor pagination and chart bucket/metric aggregations', () => {
    const tableSpec = normalizeReportSpec({
      visualization: 'table',
      sort: [{ field: '@timestamp', order: 'desc' }],
    });

    const paged = compileSearchRequest({
      spec: tableSpec,
      overrides: { searchAfter: [1730000000000] },
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });
    expect(paged.body.search_after).toEqual([1730000000000]);
    expect(paged.body.from).toBeUndefined();

    const barSpec = normalizeReportSpec({
      visualization: 'bar',
      chart: {
        bucketType: 'terms',
        bucketField: 'service',
        topN: 5,
        metricType: 'avg',
        metricField: 'latency_ms',
        metricLabel: 'Avg Latency (ms)',
      },
    });

    const { body: chartBody, effectiveSpec } = compileSearchRequest({
      spec: barSpec,
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });

    expect(chartBody.size).toBe(0);
    expect(chartBody.aggs).toEqual({
      es_buckets: {
        terms: {
          field: 'service.keyword',
          size: 5,
          order: { es_metric: 'desc' },
        },
        aggs: {
          es_metric: {
            avg: { field: 'latency_ms' },
          },
        },
      },
    });

    const parsed = parseSearchResponse(
      {
        took: 7,
        hits: { total: { value: 42, relation: 'eq' }, hits: [] },
        aggregations: {
          es_buckets: {
            buckets: [
              { key: 'checkout', doc_count: 30, es_metric: { value: 123.45678 } },
              { key: 'search', doc_count: 12, es_metric: { value: 48.5 } },
            ],
          },
        },
      },
      chartBody,
      effectiveSpec,
      '@timestamp',
    );

    expect(parsed.total).toBe(42);
    expect(parsed.metricLabel).toBe('Avg Latency (ms)');
    expect(parsed.series).toEqual([
      { key: 'checkout', label: 'checkout', value: 123.4568, count: 30 },
      { key: 'search', label: 'search', value: 48.5, count: 12 },
    ]);
  });

  it('extracts document rows, cursor sort values, and safe highlight tokens', () => {
    const spec = normalizeReportSpec({ visualization: 'table', query: 'error' });
    const parsed = parseSearchResponse(
      {
        took: 3,
        hits: {
          total: { value: 1, relation: 'eq' },
          hits: [
            {
              _id: 'doc-1',
              _index: 'logs-2026.11',
              sort: [1732900000000],
              _source: {
                '@timestamp': '2026-11-30T00:00:00Z',
                message: 'Upstream error timeout',
              },
              highlight: {
                message: [`Upstream ${HIGHLIGHT_PRE_TAG}error${HIGHLIGHT_POST_TAG} timeout`],
              },
            },
          ],
        },
      },
      { query: { match_all: {} } },
      spec,
      '@timestamp',
    );

    expect(parsed.rows).toHaveLength(1);
    expect(parsed.nextSearchAfter).toEqual([1732900000000]);
    expect(parsed.columns).toEqual(['@timestamp', 'message']);
    expect(parsed.rows[0].highlights?.message?.[0]).toContain(HIGHLIGHT_PRE_TAG);
  });

  it('uses track_total_hits: true for KPI metric count and fixed_interval for 5m/15m date histograms', () => {
    const metricSpec = normalizeReportSpec({
      visualization: 'metric',
      chart: { metricType: 'count' },
    });
    const { body: metricBody } = compileSearchRequest({
      spec: metricSpec,
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });
    expect(metricBody.size).toBe(0);
    expect(metricBody.track_total_hits).toBe(true);

    const line5m = compileSearchRequest({
      spec: normalizeReportSpec({
        visualization: 'line',
        chart: { bucketType: 'date_histogram', calendarInterval: '5m' },
      }),
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });
    expect(line5m.body.aggs).toEqual({
      es_buckets: {
        date_histogram: {
          field: '@timestamp',
          fixed_interval: '5m',
          min_doc_count: 0,
        },
      },
    });

    const line15m = compileSearchRequest({
      spec: normalizeReportSpec({
        visualization: 'area',
        chart: { bucketType: 'date_histogram', calendarInterval: '15m' },
      }),
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });
    expect(line15m.body.aggs).toEqual({
      es_buckets: {
        date_histogram: {
          field: '@timestamp',
          fixed_interval: '15m',
          min_doc_count: 0,
        },
      },
    });

    const line1h = compileSearchRequest({
      spec: normalizeReportSpec({
        visualization: 'line',
        chart: { bucketType: 'date_histogram', calendarInterval: '1h' },
      }),
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });
    expect(line1h.body.aggs).toEqual({
      es_buckets: {
        date_histogram: {
          field: '@timestamp',
          calendar_interval: '1h',
          min_doc_count: 0,
        },
      },
    });
  });

  it('supports KQL field value groups and throws KqlSyntaxError on invalid KQL syntax', () => {
    const fieldMap = buildFieldCapabilityMap(SAMPLE_FIELDS);

    expect(compileKqlToQueryDsl('status: (400 OR 404)', fieldMap)).toEqual({
      bool: {
        should: [{ term: { status: 400 } }, { term: { status: 404 } }],
        minimum_should_match: 1,
      },
    });

    expect(
      compileKqlToQueryDsl('service: ("checkout-api" OR auth*) AND latency_ms: (>= 100 AND < 500)', fieldMap),
    ).toEqual({
      bool: {
        must: [
          {
            bool: {
              should: [
                { match_phrase: { service: 'checkout-api' } },
                { wildcard: { 'service.keyword': { value: 'auth*', case_insensitive: true } } },
              ],
              minimum_should_match: 1,
            },
          },
          {
            bool: {
              must: [{ range: { latency_ms: { gte: 100 } } }, { range: { latency_ms: { lt: 500 } } }],
            },
          },
        ],
      },
    });

    expect(() => compileKqlToQueryDsl('status: (400 OR', fieldMap)).toThrow(KqlSyntaxError);
    expect(() => compileKqlToQueryDsl('status: [400 TO 499]', fieldMap)).toThrow(KqlSyntaxError);
    expect(() => compileKqlToQueryDsl('service: "unclosed', fieldMap)).toThrow(KqlSyntaxError);
    expect(() => compileKqlToQueryDsl('AND status: 500', fieldMap)).toThrow(KqlSyntaxError);
    expect(() => compileKqlToQueryDsl('status:', fieldMap)).toThrow(KqlSyntaxError);
  });

  it('enforces server lockedFilters regardless of viewer overrides and surfaces timeout/shard warnings', () => {
    const spec = normalizeReportSpec({
      visualization: 'table',
      lockedFilters: [{ field: 'service', operator: 'eq', value: 'tenant-a' }],
      filters: [{ field: 'status', operator: 'gte', value: 400 }],
      timeRange: { preset: 'custom', from: '2026-11-29T00:00:00Z', to: '2026-11-30T00:00:00Z' },
    });

    const { body } = compileSearchRequest({
      spec,
      overrides: {
        query: '',
        filters: [],
        timeRange: { preset: 'custom', from: '2026-11-29T00:00:00Z', to: '2026-11-30T00:00:00Z' },
      },
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });

    expect(body.query).toEqual({
      bool: {
        filter: [
          { term: { 'service.keyword': 'tenant-a' } },
          { range: { '@timestamp': { gte: '2026-11-29T00:00:00Z', lte: '2026-11-30T00:00:00Z' } } },
        ],
      },
    });

    const partial = parseSearchResponse(
      {
        took: 950,
        timed_out: true,
        _shards: { total: 5, successful: 4, skipped: 0, failed: 1 },
        hits: { total: { value: 10000, relation: 'gte' }, hits: [] },
      },
      body,
      spec,
      '@timestamp',
    );
    expect(partial.timedOut).toBe(true);
    expect(partial.shards).toEqual({ total: 5, successful: 4, skipped: 0, failed: 1 });
    expect(partial.warnings).toHaveLength(2);
  });

  it('propagates IANA time_zone, _shard_doc PIT tie-breaker, p95 percentiles, and splitSeriesField breakdown', () => {
    const pitTable = compileSearchRequest({
      spec: normalizeReportSpec({
        visualization: 'table',
        timeRange: { preset: 'last_24h' },
      }),
      overrides: {
        timeZone: 'Asia/Ho_Chi_Minh',
      },
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
      usePit: true,
    });

    expect(pitTable.body.sort).toEqual([
      { '@timestamp': { order: 'desc', unmapped_type: 'date' } },
      { _shard_doc: { order: 'asc' } },
    ]);
    expect(pitTable.body.query).toEqual({
      bool: {
        filter: [{ range: { '@timestamp': { gte: 'now-24h', lte: 'now', time_zone: 'Asia/Ho_Chi_Minh' } } }],
      },
    });
    expect(pitTable.body.aggs).toEqual({
      es_time_histogram: {
        auto_date_histogram: {
          field: '@timestamp',
          buckets: 24,
          time_zone: 'Asia/Ho_Chi_Minh',
        },
      },
    });

    const splitChartSpec = normalizeReportSpec({
      visualization: 'bar',
      chart: {
        bucketType: 'date_histogram',
        calendarInterval: '1h',
        metricType: 'p95',
        metricField: 'latency_ms',
        splitSeriesField: 'service',
        splitSeriesTopN: 3,
        stackMode: 'stacked',
      },
    });

    const { body: splitBody, effectiveSpec } = compileSearchRequest({
      spec: splitChartSpec,
      overrides: { timeZone: 'Asia/Ho_Chi_Minh' },
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });

    expect(splitBody.aggs).toEqual({
      es_buckets: {
        date_histogram: {
          field: '@timestamp',
          calendar_interval: '1h',
          min_doc_count: 0,
          time_zone: 'Asia/Ho_Chi_Minh',
        },
        aggs: {
          es_metric: {
            percentiles: { field: 'latency_ms', percents: [95] },
          },
          es_split: {
            terms: { field: 'service.keyword', size: 3 },
            aggs: {
              es_metric: {
                percentiles: { field: 'latency_ms', percents: [95] },
              },
            },
          },
        },
      },
    });

    const parsedSplit = parseSearchResponse(
      {
        took: 6,
        hits: { total: { value: 50, relation: 'eq' }, hits: [] },
        aggregations: {
          es_buckets: {
            buckets: [
              {
                key_as_string: '2026-11-30T01:00:00+07:00',
                key: 1732903200000,
                doc_count: 50,
                es_metric: { values: { '95.0': 412.5 } },
                es_split: {
                  buckets: [
                    { key: 'checkout', doc_count: 30, es_metric: { values: { '95.0': 480.25 } } },
                    { key: 'catalog', doc_count: 20, es_metric: { values: { '95.0': 190.5 } } },
                  ],
                },
              },
            ],
          },
        },
      },
      splitBody,
      effectiveSpec,
      '@timestamp',
    );

    expect(parsedSplit.seriesKeys).toEqual(['checkout', 'catalog']);
    expect(parsedSplit.series).toEqual([
      {
        key: '1732903200000',
        label: '2026-11-30T01:00:00+07:00',
        value: 412.5,
        count: 50,
        breakdown: [
          { seriesKey: 'checkout', value: 480.25, count: 30 },
          { seriesKey: 'catalog', value: 190.5, count: 20 },
        ],
      },
    ]);
  });

  it('compiles single-call KPI comparePreviousPeriod dual-window aggregations and computes deltaPercent', () => {
    const kpiSpec = normalizeReportSpec({
      visualization: 'metric',
      timeRange: { preset: 'last_24h' },
      chart: {
        metricType: 'avg',
        metricField: 'latency_ms',
        comparePreviousPeriod: true,
      },
    });

    const { body, effectiveSpec } = compileSearchRequest({
      spec: kpiSpec,
      timeField: '@timestamp',
      fields: SAMPLE_FIELDS,
    });

    expect(body.aggs).toEqual({
      es_current_window: {
        filter: { range: { '@timestamp': { gte: 'now-24h', lte: 'now' } } },
        aggs: { es_metric: { avg: { field: 'latency_ms' } } },
      },
      es_previous_window: {
        filter: { range: { '@timestamp': { gte: 'now-48h', lt: 'now-24h' } } },
        aggs: { es_metric: { avg: { field: 'latency_ms' } } },
      },
    });

    const parsed = parseSearchResponse(
      {
        took: 4,
        hits: { total: { value: 200, relation: 'eq' }, hits: [] },
        aggregations: {
          es_current_window: { doc_count: 120, es_metric: { value: 250 } },
          es_previous_window: { doc_count: 80, es_metric: { value: 200 } },
        },
      },
      body,
      effectiveSpec,
      '@timestamp',
    );

    expect(parsed.metricValue).toBe(250);
    expect(parsed.previousMetricValue).toBe(200);
    expect(parsed.deltaPercent).toBe(25);
  });

  it('resolves server lockedFilters user tokens, neutralizes CSV formula injection, and evaluates workflow thresholds', () => {
    const resolved = resolveServerLockedFilters(
      [
        { field: 'tenant_user_id', operator: 'eq', value: '{{$user.id}}' },
        { field: 'department', operator: 'eq', value: '{{ $role }}' },
      ],
      { userId: 7, username: 'alice', role: 'finance-viewer' },
    );
    expect(resolved).toEqual([
      { field: 'tenant_user_id', operator: 'eq', value: 7, enabled: true },
      { field: 'department', operator: 'eq', value: 'finance-viewer', enabled: true },
    ]);

    expect(() =>
      resolveServerLockedFilters([{ field: 'owner_email', operator: 'eq', value: '{{$user.email}}' }], {
        userId: 7,
      }),
    ).toThrow(/Permission denied/);

    // CSV formula-injection neutralization preserves negative numbers and ECS @timestamp header while escaping =, +, -, @ formulas
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell('@SUM(A1:A5)')).toBe("'@SUM(A1:A5)");
    expect(escapeCsvCell('@timestamp', { allowAtIdentifier: true })).toBe('@timestamp');
    expect(escapeCsvCell('@SUM(A1:A5)', { allowAtIdentifier: true })).toBe("'@SUM(A1:A5)");
    expect(escapeCsvCell('-42.5')).toBe('-42.5');
    expect(escapeCsvCell(-42.5)).toBe('-42.5');
    expect(escapeCsvCell('hello, "world"')).toBe('"hello, ""world"""');

    // Workflow threshold evaluation
    expect(evaluateThreshold(15, 'gte', 10)).toBe(true);
    expect(evaluateThreshold(5, 'gte', 10)).toBe(false);
    expect(evaluateThreshold(null, 'gt', 0)).toBe(false);
  });

  it('synchronizes ES 8.x connection options (CA fingerprint, PEM, Bearer token, Cloud ID) in ElasticsearchConnectionService', () => {
    const fp = 'AA:BB:' + '11'.repeat(30);
    const opts = buildEsClientOptions({
      nodes: 'https://es8-node:9200',
      authMode: 'bearer',
      bearerToken: 'aae_token_xyz',
      tlsMode: 'caFingerprint',
      caFingerprint: fp,
      requestTimeoutMs: 25000,
      maxRetries: 4,
      compression: true,
    });
    expect(opts).toMatchObject({
      nodes: ['https://es8-node:9200'],
      auth: { bearer: 'aae_token_xyz' },
      caFingerprint: 'aabb' + '11'.repeat(30),
      tls: { rejectUnauthorized: false },
      requestTimeout: 25000,
      maxRetries: 4,
      compression: true,
    });
    expect(inferConnectionModes({ hasApiKey: true, hasCaCert: true })).toEqual({
      endpointMode: 'nodes',
      authMode: 'apiKey',
      tlsMode: 'caCert',
    });
  });
});
