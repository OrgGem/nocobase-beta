// SPDX-License-Identifier: Apache-2.0

export interface DataSourceCapabilities {
  supportsSql: boolean;
  supportsIndexes: boolean;
  supportsKeyset: boolean;
  supportsAggregate: boolean;
}

export interface SqlDataSourceOption {
  key: string;
  displayName: string;
  dialect: string;
  type?: string;
  isSql?: boolean;
  status?: string;
  capabilities?: DataSourceCapabilities;
}

export interface CollectionFieldMeta {
  name: string;
  title: string;
  type: string;
  columnName: string;
  isAssociation: boolean;
  target?: string;
  primaryKey: boolean;
  allowNull: boolean;
}

export interface CollectionColumnMeta {
  name: string;
  fieldName: string;
  title: string;
  type: string;
  primaryKey: boolean;
  allowNull: boolean;
}

export interface AssociationFieldOption {
  value: string;
  label: string;
  type: string;
}

export interface CollectionSummary {
  name: string;
  title: string;
  tableName: string;
  estimatedRowCount: number | null;
  isSystem?: boolean;
  primaryKey?: string | null;
  fields?: CollectionFieldMeta[];
  columns?: CollectionColumnMeta[];
  associationFields?: AssociationFieldOption[];
}

export interface CollectionStats {
  name: string;
  tableName: string;
  tableExists: boolean;
  estimatedRowCount: number | null;
  rowCount: number | null;
  primaryKey: string | null;
  autoIncrement: { seqName?: string; currentVal: number } | null;
  columns?: CollectionColumnMeta[];
}

export interface OverviewStatisticsResult {
  collections: CollectionSummary[];
  views?: unknown[];
  dataSources?: SqlDataSourceOption[];
  currentDataSource?: string;
  isSql?: boolean;
  capabilities?: DataSourceCapabilities;
}

export interface CollectionStatisticsResult {
  collection: CollectionStats;
  tableDefinition?: unknown;
  views: unknown[];
  dataSources?: SqlDataSourceOption[];
  currentDataSource?: string;
}

export interface IndexInfo {
  name: string;
  fields?: unknown[];
  unique?: boolean;
  primary?: boolean;
  [key: string]: unknown;
}

export type IndexFieldInput = string | { attribute: string; order?: 'ASC' | 'DESC'; length?: number };

export interface AggregateMeasure {
  field: string;
  aggregation: 'sum' | 'count' | 'avg' | 'min' | 'max';
  alias?: string;
  distinct?: boolean;
}

export interface AggregateDimension {
  field: string;
  type?: string;
  alias?: string;
  format?: string;
}

export interface AggregateOrder {
  field: string;
  order: 'ASC' | 'DESC';
}

export interface SqlRunMeta {
  rowCount?: number;
  limit?: number;
  truncated?: boolean;
  dataSource?: string;
}

export type PaginationMode = 'offset' | 'keyset' | 'cursor';

export interface PaginationSettingsData {
  paginationMode: PaginationMode;
  defaultLimit?: number;
  collectionModes?: Record<string, PaginationMode>;
}

export interface ApiRequest {
  request(config: {
    url: string;
    method: string;
    data?: unknown;
    responseType?: 'blob' | 'json' | 'text';
  }): Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function unwrapResponse<T>(response: unknown): T {
  let current: unknown = response;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!isRecord(current) || !('data' in current)) break;
    current = current.data;
  }
  return current as T;
}

export function unwrapRowsResponse<TRow = Record<string, unknown>, TMeta = Record<string, unknown>>(
  response: unknown,
): { rows: TRow[]; meta: TMeta } {
  let envelope: unknown = response;
  if (isRecord(envelope) && isRecord(envelope.data) && ('data' in envelope.data || 'rows' in envelope.data)) {
    envelope = envelope.data;
  }

  if (isRecord(envelope)) {
    if (Array.isArray(envelope.data)) {
      const meta = isRecord(envelope.meta) ? envelope.meta : {};
      return { rows: envelope.data as TRow[], meta: meta as TMeta };
    }
    if (Array.isArray(envelope.rows)) {
      const { rows, ...rest } = envelope;
      return { rows: rows as TRow[], meta: rest as TMeta };
    }
  }

  if (Array.isArray(envelope)) {
    return { rows: envelope as TRow[], meta: {} as TMeta };
  }

  return { rows: [], meta: {} as TMeta };
}

export function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

const rowKeyMap = new WeakMap<object, string>();
let rowKeyCounter = 0;

export function getRowKey(row: object): string {
  const existing = rowKeyMap.get(row);
  if (existing) return existing;
  rowKeyCounter += 1;
  const key = `dpm_row_${rowKeyCounter}`;
  rowKeyMap.set(row, key);
  return key;
}

export function formatIndexField(field: unknown): string {
  if (typeof field === 'string') return field;
  if (isRecord(field)) {
    const name = String(field.attribute ?? field.name ?? field.field ?? '');
    if (!name) return '';
    const lengthPart = typeof field.length === 'number' ? `(${field.length})` : '';
    const orderPart = typeof field.order === 'string' && field.order ? ` ${field.order}` : '';
    return `${name}${lengthPart}${orderPart}`;
  }
  return String(field ?? '');
}

export function fetchStatistics(
  api: ApiRequest,
  collection: string,
  options?: { dataSource?: string; includeSystem?: boolean; exact?: boolean },
) {
  return api.request({
    url: 'databasePlusManager:statistics',
    method: 'post',
    data: {
      collection,
      ...(options?.dataSource ? { dataSource: options.dataSource } : {}),
      ...(options?.includeSystem !== undefined ? { includeSystem: options.includeSystem } : {}),
      ...(options?.exact !== undefined ? { exact: options.exact } : {}),
    },
  });
}

export function fetchIndexes(api: ApiRequest, tableName: string, dataSource?: string) {
  return api.request({
    url: 'databasePlusManager:listIndexes',
    method: 'post',
    data: { tableName, ...(dataSource ? { dataSource } : {}) },
  });
}

export function createIndex(
  api: ApiRequest,
  params: { tableName: string; name: string; fields: IndexFieldInput[]; unique?: boolean; dataSource?: string },
) {
  return api.request({
    url: 'databasePlusManager:addIndex',
    method: 'post',
    data: {
      tableName: params.tableName,
      name: params.name,
      fields: params.fields,
      ...(params.unique ? { unique: true } : {}),
      ...(params.dataSource ? { dataSource: params.dataSource } : {}),
    },
  });
}

export function dropIndex(api: ApiRequest, tableName: string, indexName: string, dataSource?: string) {
  return api.request({
    url: 'databasePlusManager:removeIndex',
    method: 'post',
    data: { tableName, indexName, ...(dataSource ? { dataSource } : {}) },
  });
}

export function runSql(api: ApiRequest, sql: string, options?: { limit?: number; dataSource?: string }) {
  return api.request({
    url: 'databasePlusManager:runSql',
    method: 'post',
    data: {
      sql,
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      ...(options?.dataSource ? { dataSource: options.dataSource } : {}),
    },
  });
}

export function runAggregate(api: ApiRequest, params: Record<string, unknown>) {
  return api.request({ url: 'databasePlusManager:aggregate', method: 'post', data: params });
}
