/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  DEFAULT_PAGE_SIZE,
  HIGHLIGHT_POST_TAG,
  HIGHLIGHT_PRE_TAG,
  MAX_RESULT_WINDOW,
  MAX_TERMS_BUCKETS,
  MAX_UI_PAGE_SIZE,
} from '../../shared/constants';
import type {
  BucketAggType,
  CalendarIntervalOption,
  EsFieldCapability,
  FilterOperator,
  MetricAggType,
  ReportExecutionResult,
  ReportFilterItem,
  ReportHistogramBucket,
  ReportRowHit,
  ReportRuntimeOverrides,
  ReportSeriesPoint,
  ReportSortItem,
  ReportSpec,
  ReportTimeRange,
  ReportVisualizationType,
  ScalarFilterValue,
  TimeRangePreset,
} from '../../shared/types';

const VALID_VISUALIZATIONS: ReadonlySet<ReportVisualizationType> = new Set([
  'table',
  'bar',
  'line',
  'area',
  'pie',
  'metric',
]);

const VALID_OPERATORS: ReadonlySet<FilterOperator> = new Set([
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
]);

const VALID_PRESETS: ReadonlySet<TimeRangePreset> = new Set([
  'last_15m',
  'last_1h',
  'last_24h',
  'last_7d',
  'last_30d',
  'last_90d',
  'all',
  'custom',
]);

const VALID_METRICS: ReadonlySet<MetricAggType> = new Set(['count', 'sum', 'avg', 'min', 'max', 'cardinality']);
const VALID_BUCKETS: ReadonlySet<BucketAggType> = new Set(['date_histogram', 'terms']);
const VALID_INTERVALS: ReadonlySet<CalendarIntervalOption> = new Set([
  'auto',
  '1m',
  '5m',
  '15m',
  '1h',
  '1d',
  '1w',
  '1M',
]);

const PRESET_TO_ES_EXPR: Record<Exclude<TimeRangePreset, 'all' | 'custom'>, string> = {
  last_15m: 'now-15m',
  last_1h: 'now-1h',
  last_24h: 'now-24h',
  last_7d: 'now-7d',
  last_30d: 'now-30d',
  last_90d: 'now-90d',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp(num: number, min: number, max: number): number {
  if (!Number.isFinite(num)) return min;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function toScalarValue(raw: unknown): ScalarFilterValue | undefined {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'boolean') return raw;
  return undefined;
}

function coerceLiteral(raw: string, fieldMeta?: EsFieldCapability): ScalarFilterValue {
  const trimmed = raw.trim();
  if (fieldMeta) {
    if (fieldMeta.type === 'boolean') {
      if (trimmed.toLowerCase() === 'true') return true;
      if (trimmed.toLowerCase() === 'false') return false;
    }
    if (
      ['long', 'integer', 'short', 'byte', 'double', 'float', 'half_float', 'scaled_float'].includes(fieldMeta.type)
    ) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  if (trimmed.toLowerCase() === 'true') return true;
  if (trimmed.toLowerCase() === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return trimmed;
}

export function buildFieldCapabilityMap(fields?: EsFieldCapability[] | null): Map<string, EsFieldCapability> {
  const map = new Map<string, EsFieldCapability>();
  if (!Array.isArray(fields)) return map;
  for (const field of fields) {
    if (field && typeof field.name === 'string' && field.name.trim()) {
      map.set(field.name.trim(), field);
    }
  }
  return map;
}

export function resolveAggregatableField(fieldName: string, fieldMap: Map<string, EsFieldCapability>): string {
  const clean = fieldName.trim();
  const meta = fieldMap.get(clean);
  if (!meta) return clean;
  if (meta.aggregatable) return clean;
  if (meta.keywordSubfield) return meta.keywordSubfield;
  const candidate = `${clean}.keyword`;
  if (fieldMap.get(candidate)?.aggregatable) return candidate;
  return clean;
}

function resolveUnmappedSortType(fieldName: string, fieldMap: Map<string, EsFieldCapability>): string | undefined {
  const meta = fieldMap.get(fieldName);
  if (!meta) return undefined;
  switch (meta.type) {
    case 'date':
    case 'date_nanos':
      return 'date';
    case 'long':
    case 'integer':
    case 'short':
    case 'byte':
      return 'long';
    case 'double':
    case 'float':
    case 'half_float':
    case 'scaled_float':
      return 'double';
    case 'boolean':
      return 'boolean';
    case 'keyword':
    case 'constant_keyword':
    case 'wildcard':
      return 'keyword';
    default:
      return undefined;
  }
}

export function normalizeReportFilters(raw: unknown): ReportFilterItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ReportFilterItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const field = typeof entry.field === 'string' ? entry.field.trim() : '';
    const operator = typeof entry.operator === 'string' ? (entry.operator as FilterOperator) : 'eq';
    if (!field || !VALID_OPERATORS.has(operator)) continue;

    let value: ScalarFilterValue | ScalarFilterValue[] | undefined;
    if (Array.isArray(entry.value)) {
      const arr = entry.value.map(toScalarValue).filter((v): v is ScalarFilterValue => v !== undefined);
      value = arr;
    } else if (typeof entry.value === 'string' && (operator === 'in' || operator === 'not_in')) {
      value = entry.value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    } else {
      value = toScalarValue(entry.value);
    }

    const valueTo = toScalarValue(entry.valueTo);
    items.push({
      ...(typeof entry.id === 'string' && entry.id ? { id: entry.id } : {}),
      field,
      operator,
      ...(value !== undefined ? { value } : {}),
      ...(valueTo !== undefined ? { valueTo } : {}),
      enabled: entry.enabled !== false,
    });
  }
  return items;
}

export function normalizeReportSort(raw: unknown): ReportSortItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ReportSortItem[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.trim()) {
      const trimmed = entry.trim();
      if (trimmed.startsWith('-')) {
        items.push({ field: trimmed.slice(1), order: 'desc' });
      } else {
        items.push({ field: trimmed, order: 'asc' });
      }
      continue;
    }
    if (!isRecord(entry)) continue;
    const field = typeof entry.field === 'string' ? entry.field.trim() : '';
    if (!field) continue;
    const order = entry.order === 'asc' ? 'asc' : 'desc';
    items.push({ field, order });
  }
  return items;
}

export function normalizeTimeRange(raw: unknown): ReportTimeRange | undefined {
  if (!isRecord(raw)) return undefined;
  const preset =
    typeof raw.preset === 'string' && VALID_PRESETS.has(raw.preset as TimeRangePreset)
      ? (raw.preset as TimeRangePreset)
      : 'last_24h';
  const from = typeof raw.from === 'string' && raw.from.trim() ? raw.from.trim() : undefined;
  const to = typeof raw.to === 'string' && raw.to.trim() ? raw.to.trim() : undefined;
  return {
    preset,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

export function normalizeReportSpec(raw: unknown, fallbackVisualization?: unknown): ReportSpec {
  const obj = isRecord(raw) ? raw : {};
  const visCandidate = typeof obj.visualization === 'string' ? obj.visualization : fallbackVisualization;
  const visualization: ReportVisualizationType =
    typeof visCandidate === 'string' && VALID_VISUALIZATIONS.has(visCandidate as ReportVisualizationType)
      ? (visCandidate as ReportVisualizationType)
      : 'table';

  const query = typeof obj.query === 'string' ? obj.query.trim() : '';
  const queryMode = obj.queryMode === 'simple' ? 'simple' : 'kql';
  const filters = normalizeReportFilters(obj.filters);
  const sort = normalizeReportSort(obj.sort);
  const timeRange = normalizeTimeRange(obj.timeRange);
  const columns = Array.isArray(obj.columns)
    ? obj.columns
        .filter((col): col is string => typeof col === 'string' && col.trim().length > 0)
        .map((col) => col.trim())
    : [];
  const pageSize = clamp(typeof obj.pageSize === 'number' ? obj.pageSize : DEFAULT_PAGE_SIZE, 1, MAX_UI_PAGE_SIZE);

  const rawChart = isRecord(obj.chart) ? obj.chart : {};
  const metricType: MetricAggType =
    typeof rawChart.metricType === 'string' && VALID_METRICS.has(rawChart.metricType as MetricAggType)
      ? (rawChart.metricType as MetricAggType)
      : 'count';
  const bucketType: BucketAggType | undefined =
    typeof rawChart.bucketType === 'string' && VALID_BUCKETS.has(rawChart.bucketType as BucketAggType)
      ? (rawChart.bucketType as BucketAggType)
      : undefined;
  const calendarInterval: CalendarIntervalOption =
    typeof rawChart.calendarInterval === 'string' &&
    VALID_INTERVALS.has(rawChart.calendarInterval as CalendarIntervalOption)
      ? (rawChart.calendarInterval as CalendarIntervalOption)
      : 'auto';

  return {
    query,
    queryMode,
    filters,
    sort,
    ...(timeRange ? { timeRange } : {}),
    columns,
    pageSize,
    visualization,
    chart: {
      ...(bucketType ? { bucketType } : {}),
      ...(typeof rawChart.bucketField === 'string' && rawChart.bucketField.trim()
        ? { bucketField: rawChart.bucketField.trim() }
        : {}),
      calendarInterval,
      topN: clamp(typeof rawChart.topN === 'number' ? rawChart.topN : 10, 1, MAX_TERMS_BUCKETS),
      metricType,
      ...(typeof rawChart.metricField === 'string' && rawChart.metricField.trim()
        ? { metricField: rawChart.metricField.trim() }
        : {}),
      ...(typeof rawChart.metricLabel === 'string' && rawChart.metricLabel.trim()
        ? { metricLabel: rawChart.metricLabel.trim() }
        : {}),
      showHistogram: rawChart.showHistogram !== false,
    },
    allowInteractiveControls: obj.allowInteractiveControls !== false,
  };
}

/**
 * Split a KQL expression on top-level boolean connectors (`AND` / `OR`) while
 * respecting quoted strings and nested parentheses.
 */
function splitTopLevelBoolean(input: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let quoteChar = '';
  let lastIdx = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quoteChar) {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = true;
      quoteChar = ch;
      continue;
    }
    if (ch === '(') {
      depth++;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      const prevBoundary = i === 0 || /\s/.test(input[i - 1]);
      const slice = input.slice(i, i + keyword.length);
      const nextChar = input[i + keyword.length];
      const nextBoundary = nextChar !== undefined && /\s/.test(nextChar);
      if (prevBoundary && nextBoundary && slice.toUpperCase() === keyword) {
        parts.push(input.slice(lastIdx, i).trim());
        i += keyword.length;
        lastIdx = i;
      }
    }
  }
  parts.push(input.slice(lastIdx).trim());
  return parts.filter(Boolean);
}

function hasBalancedOuterParens(expr: string): boolean {
  if (!expr.startsWith('(') || !expr.endsWith(')')) return false;
  let depth = 0;
  let inQuotes = false;
  let quoteChar = '';
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inQuotes) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quoteChar) inQuotes = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = true;
      quoteChar = ch;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')') {
      depth--;
      if (depth === 0 && i < expr.length - 1) return false;
    }
  }
  return depth === 0;
}

function unquote(raw: string): { value: string; wasQuoted: boolean } {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return {
      value: trimmed.slice(1, -1).replace(/\\(["'\\])/g, '$1'),
      wasQuoted: true,
    };
  }
  return { value: trimmed, wasQuoted: false };
}

/**
 * Compile a KQL-compatible search string into universal Elasticsearch Query DSL
 * so queries run reliably across ES 7.x, 8.x, 9.x, and OpenSearch.
 */
export function compileKqlToQueryDsl(
  rawQuery: string,
  fieldMap: Map<string, EsFieldCapability> = new Map(),
): Record<string, unknown> | null {
  const expr = rawQuery.trim();
  if (!expr) return null;

  if (hasBalancedOuterParens(expr)) {
    return compileKqlToQueryDsl(expr.slice(1, -1), fieldMap);
  }

  const orParts = splitTopLevelBoolean(expr, 'OR');
  if (orParts.length > 1) {
    const should = orParts
      .map((part) => compileKqlToQueryDsl(part, fieldMap))
      .filter((item): item is Record<string, unknown> => item !== null);
    if (should.length === 0) return null;
    if (should.length === 1) return should[0];
    return { bool: { should, minimum_should_match: 1 } };
  }

  const andParts = splitTopLevelBoolean(expr, 'AND');
  if (andParts.length > 1) {
    const must = andParts
      .map((part) => compileKqlToQueryDsl(part, fieldMap))
      .filter((item): item is Record<string, unknown> => item !== null);
    if (must.length === 0) return null;
    if (must.length === 1) return must[0];
    return { bool: { must } };
  }

  if (/^NOT\s+/i.test(expr)) {
    const inner = compileKqlToQueryDsl(expr.replace(/^NOT\s+/i, ''), fieldMap);
    return inner ? { bool: { must_not: [inner] } } : null;
  }

  // Range expression: field >= value, field > value, field <= value, field < value
  const rangeMatch = expr.match(/^([A-Za-z0-9_@.-]+)\s*(>=|<=|>|<)\s*(.+)$/);
  if (rangeMatch) {
    const [, rawField, op, rawVal] = rangeMatch;
    const { value } = unquote(rawVal);
    const coerced = coerceLiteral(value, fieldMap.get(rawField));
    const opKey = op === '>=' ? 'gte' : op === '<=' ? 'lte' : op === '>' ? 'gt' : 'lt';
    return { range: { [rawField]: { [opKey]: coerced } } };
  }

  // Field-value expression: field : value
  const colonMatch = expr.match(/^([A-Za-z0-9_@.-]+)\s*:\s*(.+)$/);
  if (colonMatch) {
    const [, rawField, rawVal] = colonMatch;
    const { value, wasQuoted } = unquote(rawVal);

    if (!wasQuoted && value === '*') {
      return { exists: { field: rawField } };
    }

    const fieldMeta = fieldMap.get(rawField);
    if (!wasQuoted && (value.includes('*') || value.includes('?'))) {
      const wildcardField = resolveAggregatableField(rawField, fieldMap);
      return {
        wildcard: {
          [wildcardField]: {
            value,
            case_insensitive: true,
          },
        },
      };
    }

    if (wasQuoted) {
      if (fieldMeta?.type === 'keyword' || fieldMeta?.type === 'constant_keyword') {
        return { term: { [rawField]: value } };
      }
      return { match_phrase: { [rawField]: value } };
    }

    const coerced = coerceLiteral(value, fieldMeta);
    if (typeof coerced === 'number' || typeof coerced === 'boolean') {
      return { term: { [rawField]: coerced } };
    }
    if (fieldMeta?.type === 'keyword' || fieldMeta?.type === 'constant_keyword') {
      return { term: { [rawField]: coerced } };
    }
    return { match_phrase: { [rawField]: String(coerced) } };
  }

  return {
    simple_query_string: {
      query: expr,
      default_operator: 'and',
      lenient: true,
    },
  };
}

export function compileFilterItem(
  item: ReportFilterItem,
  fieldMap: Map<string, EsFieldCapability>,
): { clause: Record<string, unknown>; negated: boolean } | null {
  if (item.enabled === false || !item.field.trim()) return null;
  const field = item.field.trim();
  const fieldMeta = fieldMap.get(field);
  const keywordField = resolveAggregatableField(field, fieldMap);

  switch (item.operator) {
    case 'exists':
      return { clause: { exists: { field } }, negated: false };
    case 'not_exists':
      return { clause: { exists: { field } }, negated: true };
    case 'eq':
    case 'ne': {
      if (item.value === undefined || Array.isArray(item.value)) return null;
      const val = typeof item.value === 'string' ? coerceLiteral(item.value, fieldMeta) : item.value;
      const useTerm = typeof val !== 'string' || fieldMeta?.aggregatable === true || keywordField !== field;
      const clause = useTerm ? { term: { [keywordField]: val } } : { match_phrase: { [field]: val } };
      return { clause, negated: item.operator === 'ne' };
    }
    case 'in':
    case 'not_in': {
      const values = Array.isArray(item.value) ? item.value : item.value !== undefined ? [item.value] : [];
      if (values.length === 0) return null;
      const normalized = values.map((v) => (typeof v === 'string' ? coerceLiteral(v, fieldMeta) : v));
      return {
        clause: { terms: { [keywordField]: normalized } },
        negated: item.operator === 'not_in',
      };
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (item.value === undefined || Array.isArray(item.value)) return null;
      const val = typeof item.value === 'string' ? coerceLiteral(item.value, fieldMeta) : item.value;
      return {
        clause: { range: { [field]: { [item.operator]: val } } },
        negated: false,
      };
    }
    case 'between': {
      const rangeBody: Record<string, ScalarFilterValue> = {};
      if (item.value !== undefined && !Array.isArray(item.value)) {
        rangeBody.gte = typeof item.value === 'string' ? coerceLiteral(item.value, fieldMeta) : item.value;
      }
      if (item.valueTo !== undefined) {
        rangeBody.lte = typeof item.valueTo === 'string' ? coerceLiteral(item.valueTo, fieldMeta) : item.valueTo;
      }
      if (Object.keys(rangeBody).length === 0) return null;
      return {
        clause: { range: { [field]: rangeBody } },
        negated: false,
      };
    }
    case 'contains': {
      if (item.value === undefined || Array.isArray(item.value)) return null;
      const rawText = String(item.value).trim();
      if (!rawText) return null;
      if (fieldMeta && !fieldMeta.aggregatable && !fieldMeta.keywordSubfield) {
        return { clause: { match_phrase: { [field]: rawText } }, negated: false };
      }
      const escaped = rawText.replace(/([*?\\])/g, '\\$1');
      return {
        clause: {
          wildcard: {
            [keywordField]: {
              value: `*${escaped}*`,
              case_insensitive: true,
            },
          },
        },
        negated: false,
      };
    }
    default:
      return null;
  }
}

export function compileTimeRange(
  timeRange: ReportTimeRange | undefined,
  timeField: string | null | undefined,
): Record<string, unknown> | null {
  const cleanField = typeof timeField === 'string' ? timeField.trim() : '';
  if (!cleanField || !timeRange || timeRange.preset === 'all') return null;

  if (timeRange.preset === 'custom') {
    const bounds: Record<string, string> = {};
    if (timeRange.from) bounds.gte = timeRange.from;
    if (timeRange.to) bounds.lte = timeRange.to;
    if (Object.keys(bounds).length === 0) return null;
    return { range: { [cleanField]: bounds } };
  }

  const expr = PRESET_TO_ES_EXPR[timeRange.preset];
  if (!expr) return null;
  return {
    range: {
      [cleanField]: {
        gte: expr,
        lte: 'now',
      },
    },
  };
}

export interface CompileSearchOptions {
  spec: ReportSpec;
  overrides?: ReportRuntimeOverrides;
  timeField?: string | null;
  fields?: EsFieldCapability[] | null;
  maxRowsCap?: number;
}

export function mergeSpecWithOverrides(
  spec: ReportSpec,
  overrides?: ReportRuntimeOverrides,
): {
  effectiveSpec: ReportSpec;
  page: number;
  pageSize: number;
  searchAfter?: Array<string | number | boolean | null>;
} {
  if (!overrides) {
    return {
      effectiveSpec: spec,
      page: 1,
      pageSize: spec.pageSize ?? DEFAULT_PAGE_SIZE,
    };
  }

  const effectiveSpec: ReportSpec = {
    ...spec,
    query: overrides.query !== undefined ? overrides.query.trim() : spec.query,
    filters: overrides.filters !== undefined ? normalizeReportFilters(overrides.filters) : spec.filters,
    sort: overrides.sort !== undefined ? normalizeReportSort(overrides.sort) : spec.sort,
    timeRange: overrides.timeRange !== undefined ? normalizeTimeRange(overrides.timeRange) : spec.timeRange,
  };

  const page = clamp(typeof overrides.page === 'number' ? overrides.page : 1, 1, 10000);
  const pageSize = clamp(
    typeof overrides.pageSize === 'number' ? overrides.pageSize : spec.pageSize ?? DEFAULT_PAGE_SIZE,
    1,
    MAX_UI_PAGE_SIZE,
  );
  const searchAfter =
    Array.isArray(overrides.searchAfter) && overrides.searchAfter.length > 0 ? overrides.searchAfter : undefined;

  return {
    effectiveSpec,
    page,
    pageSize,
    ...(searchAfter ? { searchAfter } : {}),
  };
}

export function compileSearchRequest(options: CompileSearchOptions): {
  body: Record<string, unknown>;
  effectiveSpec: ReportSpec;
} {
  const fieldMap = buildFieldCapabilityMap(options.fields);
  const { effectiveSpec, page, pageSize, searchAfter } = mergeSpecWithOverrides(options.spec, options.overrides);
  const maxCap = options.maxRowsCap ? clamp(options.maxRowsCap, 1, MAX_UI_PAGE_SIZE) : MAX_UI_PAGE_SIZE;
  const effectivePageSize = Math.min(pageSize, maxCap);
  const timeField = options.timeField?.trim() || null;

  const must: Array<Record<string, unknown>> = [];
  const filter: Array<Record<string, unknown>> = [];
  const mustNot: Array<Record<string, unknown>> = [];

  if (effectiveSpec.query && effectiveSpec.query.trim()) {
    if (effectiveSpec.queryMode === 'simple') {
      must.push({
        simple_query_string: {
          query: effectiveSpec.query.trim(),
          default_operator: 'and',
          lenient: true,
        },
      });
    } else {
      const parsedQuery = compileKqlToQueryDsl(effectiveSpec.query, fieldMap);
      if (parsedQuery) {
        must.push(parsedQuery);
      }
    }
  }

  for (const item of effectiveSpec.filters ?? []) {
    const compiled = compileFilterItem(item, fieldMap);
    if (!compiled) continue;
    if (compiled.negated) {
      mustNot.push(compiled.clause);
    } else {
      filter.push(compiled.clause);
    }
  }

  const timeClause = compileTimeRange(effectiveSpec.timeRange, timeField);
  if (timeClause) {
    filter.push(timeClause);
  }

  let queryDsl: Record<string, unknown>;
  if (must.length === 0 && filter.length === 0 && mustNot.length === 0) {
    queryDsl = { match_all: {} };
  } else {
    queryDsl = {
      bool: {
        ...(must.length > 0 ? { must } : {}),
        ...(filter.length > 0 ? { filter } : {}),
        ...(mustNot.length > 0 ? { must_not: mustNot } : {}),
      },
    };
  }

  const body: Record<string, unknown> = {
    query: queryDsl,
    track_total_hits: MAX_RESULT_WINDOW,
  };

  // Build sort clauses
  const requestedSorts =
    effectiveSpec.sort && effectiveSpec.sort.length > 0
      ? effectiveSpec.sort
      : timeField
        ? [{ field: timeField, order: 'desc' as const }]
        : [];

  if (effectiveSpec.visualization === 'table') {
    body.size = effectivePageSize;

    if (requestedSorts.length > 0) {
      body.sort = requestedSorts.map((sortItem) => {
        const targetField = resolveAggregatableField(sortItem.field, fieldMap);
        const unmappedType = resolveUnmappedSortType(targetField, fieldMap);
        return {
          [targetField]: {
            order: sortItem.order,
            ...(unmappedType ? { unmapped_type: unmappedType } : {}),
          },
        };
      });
    }

    if (searchAfter && body.sort) {
      body.search_after = searchAfter;
    } else {
      const rawFrom = (page - 1) * effectivePageSize;
      body.from = Math.min(rawFrom, Math.max(0, MAX_RESULT_WINDOW - effectivePageSize));
    }

    if (effectiveSpec.columns && effectiveSpec.columns.length > 0) {
      const sourceFields = new Set(effectiveSpec.columns);
      if (timeField) sourceFields.add(timeField);
      body._source = Array.from(sourceFields);
    }

    if (effectiveSpec.query && effectiveSpec.query.trim()) {
      body.highlight = {
        pre_tags: [HIGHLIGHT_PRE_TAG],
        post_tags: [HIGHLIGHT_POST_TAG],
        fields: { '*': {} },
        fragment_size: 160,
        number_of_fragments: 2,
      };
    }

    if (timeField && effectiveSpec.chart?.showHistogram !== false) {
      body.aggs = {
        es_time_histogram: {
          auto_date_histogram: {
            field: timeField,
            buckets: 24,
          },
        },
      };
    }
  } else if (effectiveSpec.visualization === 'metric') {
    body.size = 0;
    const metricType = effectiveSpec.chart?.metricType ?? 'count';
    const metricField = effectiveSpec.chart?.metricField?.trim();
    if (metricType !== 'count' && metricField) {
      const targetMetricField = resolveAggregatableField(metricField, fieldMap);
      body.aggs = {
        es_metric: {
          [metricType]: {
            field: targetMetricField,
          },
        },
      };
    }
  } else {
    // Chart visualizations: bar, line, area, pie
    body.size = 0;
    const chartCfg = effectiveSpec.chart ?? {};
    const defaultBucketType: BucketAggType =
      timeField && (effectiveSpec.visualization === 'line' || effectiveSpec.visualization === 'area')
        ? 'date_histogram'
        : chartCfg.bucketType ?? (timeField ? 'date_histogram' : 'terms');

    const rawBucketField =
      chartCfg.bucketField?.trim() ||
      (defaultBucketType === 'date_histogram' ? timeField : '') ||
      Array.from(fieldMap.values()).find((f) => f.aggregatable)?.name ||
      '_index';

    const bucketField = resolveAggregatableField(rawBucketField, fieldMap);
    const metricType = chartCfg.metricType ?? 'count';
    const rawMetricField = chartCfg.metricField?.trim();
    const subAggs =
      metricType !== 'count' && rawMetricField
        ? {
            es_metric: {
              [metricType]: {
                field: resolveAggregatableField(rawMetricField, fieldMap),
              },
            },
          }
        : undefined;

    if (defaultBucketType === 'date_histogram') {
      const interval = chartCfg.calendarInterval ?? 'auto';
      const bucketAgg =
        interval === 'auto'
          ? {
              auto_date_histogram: {
                field: bucketField,
                buckets: 24,
              },
            }
          : {
              date_histogram: {
                field: bucketField,
                calendar_interval: interval,
                min_doc_count: 0,
              },
            };
      body.aggs = {
        es_buckets: {
          ...bucketAgg,
          ...(subAggs ? { aggs: subAggs } : {}),
        },
      };
    } else {
      const topN = clamp(chartCfg.topN ?? 10, 1, MAX_TERMS_BUCKETS);
      body.aggs = {
        es_buckets: {
          terms: {
            field: bucketField,
            size: topN,
            ...(subAggs ? { order: { es_metric: 'desc' } } : {}),
          },
          ...(subAggs ? { aggs: subAggs } : {}),
        },
      };
    }
  }

  return { body, effectiveSpec };
}

function deriveColumns(
  rows: ReportRowHit[],
  configuredColumns: string[] | undefined,
  timeField?: string | null,
): string[] {
  if (configuredColumns && configuredColumns.length > 0) {
    return configuredColumns;
  }
  const seen = new Set<string>();
  if (timeField && rows.some((r) => timeField in r.source)) {
    seen.add(timeField);
  }
  for (const row of rows) {
    for (const key of Object.keys(row.source)) {
      if (seen.size >= 8) break;
      seen.add(key);
    }
    if (seen.size >= 8) break;
  }
  return Array.from(seen);
}

function buildDefaultMetricLabel(spec: ReportSpec): string {
  if (spec.chart?.metricLabel) return spec.chart.metricLabel;
  const metricType = spec.chart?.metricType ?? 'count';
  if (metricType === 'count') return 'Count';
  const field = spec.chart?.metricField ?? '';
  return field ? `${metricType.toUpperCase()}(${field})` : metricType.toUpperCase();
}

export function parseSearchResponse(
  rawResponse: unknown,
  compiledDsl: Record<string, unknown>,
  spec: ReportSpec,
  timeField?: string | null,
): ReportExecutionResult {
  const res = isRecord(rawResponse) ? rawResponse : {};
  const tookMs = typeof res.took === 'number' ? res.took : 0;

  const hitsContainer = isRecord(res.hits) ? res.hits : {};
  const rawTotal = hitsContainer.total;
  let total = 0;
  let totalRelation: 'eq' | 'gte' = 'eq';
  if (typeof rawTotal === 'number') {
    total = rawTotal;
  } else if (isRecord(rawTotal)) {
    total = typeof rawTotal.value === 'number' ? rawTotal.value : 0;
    totalRelation = rawTotal.relation === 'gte' ? 'gte' : 'eq';
  }

  const rawHits = Array.isArray(hitsContainer.hits) ? hitsContainer.hits : [];
  const rows: ReportRowHit[] = rawHits.filter(isRecord).map((hit) => {
    const source = isRecord(hit._source) ? hit._source : {};
    let highlights: Record<string, string[]> | undefined;
    if (isRecord(hit.highlight)) {
      highlights = {};
      for (const [hKey, hVal] of Object.entries(hit.highlight)) {
        if (Array.isArray(hVal)) {
          highlights[hKey] = hVal.filter((v): v is string => typeof v === 'string');
        }
      }
    }
    const sortArr = Array.isArray(hit.sort)
      ? hit.sort.map((s) =>
          typeof s === 'string' || typeof s === 'number' || typeof s === 'boolean' || s === null ? s : String(s),
        )
      : undefined;
    return {
      _id: typeof hit._id === 'string' ? hit._id : String(hit._id ?? ''),
      _index: typeof hit._index === 'string' ? hit._index : String(hit._index ?? ''),
      _score: typeof hit._score === 'number' ? hit._score : null,
      ...(sortArr ? { _sort: sortArr } : {}),
      source,
      ...(highlights ? { highlights } : {}),
    };
  });

  const lastRow = rows.length > 0 ? rows[rows.length - 1] : undefined;
  const nextSearchAfter = lastRow?._sort && lastRow._sort.length > 0 ? lastRow._sort : undefined;
  const columns = deriveColumns(rows, spec.columns, timeField);

  const aggs = isRecord(res.aggregations) ? res.aggregations : {};
  const histogram: ReportHistogramBucket[] = [];
  if (isRecord(aggs.es_time_histogram) && Array.isArray(aggs.es_time_histogram.buckets)) {
    for (const bucket of aggs.es_time_histogram.buckets) {
      if (!isRecord(bucket)) continue;
      const key = typeof bucket.key_as_string === 'string' ? bucket.key_as_string : String(bucket.key ?? '');
      histogram.push({
        key,
        ...(typeof bucket.key === 'number' ? { timestamp: bucket.key } : {}),
        count: typeof bucket.doc_count === 'number' ? bucket.doc_count : 0,
      });
    }
  }

  const series: ReportSeriesPoint[] = [];
  if (isRecord(aggs.es_buckets) && Array.isArray(aggs.es_buckets.buckets)) {
    for (const bucket of aggs.es_buckets.buckets) {
      if (!isRecord(bucket)) continue;
      const label = typeof bucket.key_as_string === 'string' ? bucket.key_as_string : String(bucket.key ?? '');
      const docCount = typeof bucket.doc_count === 'number' ? bucket.doc_count : 0;
      const subMetric = isRecord(bucket.es_metric) ? bucket.es_metric : undefined;
      const metricVal =
        subMetric && typeof subMetric.value === 'number' && Number.isFinite(subMetric.value)
          ? Number(subMetric.value.toFixed(4))
          : docCount;
      series.push({
        key: String(bucket.key ?? label),
        label,
        value: metricVal,
        count: docCount,
      });
    }
  }

  let metricValue: number | null = null;
  if (spec.visualization === 'metric') {
    const metricType = spec.chart?.metricType ?? 'count';
    if (metricType === 'count' || !spec.chart?.metricField) {
      metricValue = total;
    } else if (isRecord(aggs.es_metric) && typeof aggs.es_metric.value === 'number') {
      metricValue = Number.isFinite(aggs.es_metric.value) ? Number(aggs.es_metric.value.toFixed(4)) : null;
    }
  }

  return {
    total,
    totalRelation,
    tookMs,
    visualization: spec.visualization,
    rows,
    columns,
    ...(nextSearchAfter ? { nextSearchAfter } : {}),
    series,
    histogram,
    metricValue,
    metricLabel: buildDefaultMetricLabel(spec),
    compiledDsl,
  };
}
