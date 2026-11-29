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
import {
  buildFieldCapabilityMap,
  compileKqlToQueryDsl,
  compileSearchRequest,
  normalizeReportSpec,
  parseSearchResponse,
} from '../services/ReportQueryCompiler';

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
    expect(body.sort).toEqual([{ 'service.keyword': { order: 'asc', unmapped_type: 'keyword' } }]);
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
});
