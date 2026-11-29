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
}

export type BucketAggType = 'date_histogram' | 'terms';
export type MetricAggType = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'cardinality';
export type CalendarIntervalOption = 'auto' | '1m' | '5m' | '15m' | '1h' | '1d' | '1w' | '1M';

export interface ReportChartConfig {
  bucketType?: BucketAggType;
  bucketField?: string;
  calendarInterval?: CalendarIntervalOption;
  topN?: number;
  metricType?: MetricAggType;
  metricField?: string;
  metricLabel?: string;
  showHistogram?: boolean;
}

export interface ReportSpec {
  query?: string;
  queryMode?: 'kql' | 'simple';
  filters?: ReportFilterItem[];
  sort?: ReportSortItem[];
  timeRange?: ReportTimeRange;
  columns?: string[];
  pageSize?: number;
  visualization: ReportVisualizationType;
  chart?: ReportChartConfig;
  allowInteractiveControls?: boolean;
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
}

export interface EsDataViewRecord {
  id: ID;
  title: string;
  dataSourceKey: string;
  indexPattern: string;
  timeField?: string | null;
  description?: string | null;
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
  createdAt?: string;
  updatedAt?: string;
}

export interface ReportRuntimeOverrides {
  query?: string;
  filters?: ReportFilterItem[];
  sort?: ReportSortItem[];
  timeRange?: ReportTimeRange;
  page?: number;
  pageSize?: number;
  searchAfter?: Array<string | number | boolean | null>;
}

export interface ReportRowHit {
  _id: string;
  _index: string;
  _score?: number | null;
  _sort?: Array<string | number | boolean | null>;
  source: Record<string, unknown>;
  highlights?: Record<string, string[]>;
}

export interface ReportSeriesPoint {
  key: string;
  label: string;
  value: number;
  count: number;
}

export interface ReportHistogramBucket {
  key: string;
  timestamp?: number;
  count: number;
}

export interface ReportExecutionResult {
  total: number;
  totalRelation: 'eq' | 'gte';
  tookMs: number;
  visualization: ReportVisualizationType;
  rows: ReportRowHit[];
  columns: string[];
  nextSearchAfter?: Array<string | number | boolean | null>;
  series: ReportSeriesPoint[];
  histogram: ReportHistogramBucket[];
  metricValue: number | null;
  metricLabel: string;
  compiledDsl: Record<string, unknown>;
}
