/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

export type ID = string | number;

export type ReportVisualizationType = 'table' | 'bar' | 'line' | 'area' | 'pie' | 'metric';

export type FilterOperator =
  | 'eq'
  | 'ne'
  | 'in'
  | 'not_in'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'contains'
  | 'exists'
  | 'not_exists';

export type ScalarFilterValue = string | number | boolean;

export interface ReportFilterItem {
  id?: string;
  field: string;
  operator: FilterOperator;
  value?: ScalarFilterValue | ScalarFilterValue[];
  valueTo?: ScalarFilterValue;
  enabled?: boolean;
}

export interface ReportSortItem {
  field: string;
  order: 'asc' | 'desc';
}

export type TimeRangePreset =
  | 'last_15m'
  | 'last_1h'
  | 'last_24h'
  | 'last_7d'
  | 'last_30d'
  | 'last_90d'
  | 'all'
  | 'custom';

export interface ReportTimeRange {
  preset: TimeRangePreset;
  from?: string;
  to?: string;
  timeZone?: string;
}

export type BucketAggType = 'date_histogram' | 'terms';
export type MetricAggType = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'cardinality' | 'p50' | 'p95' | 'p99';
export type CalendarIntervalOption = 'auto' | '1m' | '5m' | '15m' | '1h' | '1d' | '1w' | '1M';
export type ChartStackMode = 'none' | 'stacked' | 'percent';
export type FieldFormatType = 'auto' | 'duration_ms' | 'bytes' | 'percent' | 'number' | 'status_badge' | 'url';
export type AutoRefreshInterval = 0 | 10 | 30 | 60 | 300;
export type ExportFormat = 'csv' | 'ndjson';
export type ThresholdOperator = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'ne';

export interface RecordContextBinding {
  esField: string;
  recordFieldPath: string;
}

export interface DashboardFilterControlSpec {
  field: string;
  label?: string;
  dataViewId: ID;
}

export interface SharedDashboardState {
  query?: string;
  timeRange?: ReportTimeRange;
  filters: ReportFilterItem[];
  autoRefreshSec?: AutoRefreshInterval;
  refreshTick: number;
  updatedAt: number;
}

export interface FieldTopValuesResult {
  field: string;
  resolvedField: string;
  totalDocs: number;
  buckets: Array<{
    value: string;
    count: number;
    percentage: number;
  }>;
}

export type FieldTopValueBucket = FieldTopValuesResult['buckets'][number];

export interface ReportChartConfig {
  bucketType?: BucketAggType;
  bucketField?: string;
  calendarInterval?: CalendarIntervalOption;
  topN?: number;
  metricType?: MetricAggType;
  metricField?: string;
  metricLabel?: string;
  showHistogram?: boolean;
  splitSeriesField?: string;
  splitSeriesTopN?: number;
  stackMode?: ChartStackMode;
  comparePreviousPeriod?: boolean;
}

export interface ReportSpec {
  query?: string;
  queryMode?: 'kql' | 'simple';
  filters?: ReportFilterItem[];
  lockedFilters?: ReportFilterItem[];
  sort?: ReportSortItem[];
  timeRange?: ReportTimeRange;
  columns?: string[];
  fieldFormats?: Record<string, FieldFormatType>;
  contextBindings?: RecordContextBinding[];
  pageSize?: number;
  visualization: ReportVisualizationType;
  chart?: ReportChartConfig;
  allowInteractiveControls?: boolean;
  allowExport?: boolean;
}

export interface RoleSummary {
  name: string;
  title: string;
}

export interface EsFieldCapability {
  name: string;
  type: string;
  searchable: boolean;
  aggregatable: boolean;
  keywordSubfield?: string;
  isSubfield?: boolean;
}

export interface EsConnectionSummary {
  key: string;
  displayName: string;
  status?: string;
  indexPattern?: string;
  nodes?: string;
  endpointMode?: 'nodes' | 'cloud';
  authMode?: 'none' | 'basic' | 'apiKey' | 'bearer';
  tlsMode?: 'verify' | 'caFingerprint' | 'caCert' | 'skip';
  cloudConfigured?: boolean;
}

export interface EsConnectionHealthResult {
  ok: boolean;
  clusterName?: string;
  version?: string;
  limitedPrivileges?: boolean;
}

export interface EsDataViewRecord {
  id: ID;
  title: string;
  dataSourceKey: string;
  indexPattern: string;
  timeField?: string | null;
  description?: string | null;
  allowedRoles?: string[];
  cachedFields?: EsFieldCapability[] | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface EsReportRecord {
  id: ID;
  title: string;
  description?: string | null;
  dataViewId: ID;
  dataView?: EsDataViewRecord | null;
  visualization: ReportVisualizationType;
  spec: ReportSpec;
  published: boolean;
  allowedRoles?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface ReportRuntimeOverrides {
  query?: string;
  filters?: ReportFilterItem[];
  sharedFilters?: ReportFilterItem[];
  contextFilters?: ReportFilterItem[];
  sort?: ReportSortItem[];
  timeRange?: ReportTimeRange;
  timeZone?: string;
  page?: number;
  pageSize?: number;
  searchAfter?: Array<string | number | boolean | null>;
  pitId?: string;
}

export interface ReportRowHit {
  _id: string;
  _index: string;
  _score?: number | null;
  _sort?: Array<string | number | boolean | null>;
  source: Record<string, unknown>;
  highlights?: Record<string, string[]>;
}

export interface ReportSubSeriesPoint {
  seriesKey: string;
  value: number;
  count: number;
}

export interface ReportSeriesPoint {
  key: string;
  label: string;
  value: number;
  count: number;
  breakdown?: ReportSubSeriesPoint[];
}

export interface ReportHistogramBucket {
  key: string;
  timestamp?: number;
  count: number;
}

export interface ReportShardStats {
  total: number;
  successful: number;
  skipped: number;
  failed: number;
}

export interface ReportExecutionResult {
  total: number;
  totalRelation: 'eq' | 'gte';
  tookMs: number;
  timedOut?: boolean;
  shards?: ReportShardStats;
  warnings?: string[];
  visualization: ReportVisualizationType;
  rows: ReportRowHit[];
  columns: string[];
  nextSearchAfter?: Array<string | number | boolean | null>;
  pitId?: string;
  series: ReportSeriesPoint[];
  seriesKeys?: string[];
  histogram: ReportHistogramBucket[];
  metricValue: number | null;
  previousMetricValue?: number | null;
  deltaPercent?: number | null;
  metricLabel: string;
  compiledDsl: Record<string, unknown>;
}

export interface ElasticWorkflowNodeConfig {
  reportId?: ID;
  queryOverride?: string;
  timePreset?: TimeRangePreset;
  thresholdField?: 'metricValue' | 'total' | 'deltaPercent';
  thresholdOperator?: ThresholdOperator;
  thresholdValue?: number;
}
