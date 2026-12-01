/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { DATA_VIEWS_COLLECTION, REPORTS_COLLECTION, SERVICE_RESOURCE } from '../shared/constants';
import type {
  EsConnectionHealthResult,
  EsConnectionSummary,
  EsDataViewRecord,
  EsFieldCapability,
  EsReportRecord,
  ExportFormat,
  FieldTopValuesResult,
  ID,
  ReportExecutionResult,
  ReportRuntimeOverrides,
  ReportSpec,
  RoleSummary,
} from '../shared/types';

export interface ApiClientLike {
  request: (config: {
    url: string;
    method?: 'get' | 'post';
    params?: Record<string, unknown>;
    data?: Record<string, unknown>;
    responseType?: 'blob' | 'text' | 'json';
  }) => Promise<unknown>;
}

export interface McpInfoPayload {
  serverName: string;
  endpointPath: string;
  internalUrl: string;
  useUserContext: boolean;
  tools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function unwrapApiData<T>(raw: unknown): T {
  if (!isRecord(raw)) return raw as T;
  const outer = raw.data;
  if (isRecord(outer) && 'data' in outer) {
    return outer.data as T;
  }
  return (outer ?? raw) as T;
}

export async function fetchEsConnections(api: ApiClientLike): Promise<EsConnectionSummary[]> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:listConnections`,
    method: 'get',
  });
  const data = unwrapApiData<unknown>(res);
  return Array.isArray(data) ? (data as EsConnectionSummary[]) : [];
}

export async function testEsConnection(
  api: ApiClientLike,
  dataSourceKey: string,
  indexPattern = '*',
): Promise<EsConnectionHealthResult> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:testConnection`,
    method: 'post',
    data: { dataSourceKey, indexPattern },
  });
  return unwrapApiData<EsConnectionHealthResult>(res);
}

export async function fetchAvailableRoles(api: ApiClientLike): Promise<RoleSummary[]> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:listRoles`,
    method: 'get',
  });
  const data = unwrapApiData<unknown>(res);
  return Array.isArray(data) ? (data as RoleSummary[]) : [];
}

export async function fetchEsIndices(api: ApiClientLike, dataSourceKey: string, indexPattern = '*'): Promise<string[]> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:listIndices`,
    method: 'post',
    data: { dataSourceKey, indexPattern },
  });
  const data = unwrapApiData<unknown>(res);
  return Array.isArray(data) ? data.filter((v): v is string => typeof v === 'string') : [];
}

export async function fetchDataViews(api: ApiClientLike): Promise<EsDataViewRecord[]> {
  const res = await api.request({
    url: `${DATA_VIEWS_COLLECTION}:list`,
    method: 'get',
    params: { pageSize: 200, sort: ['-id'] },
  });
  const data = unwrapApiData<unknown>(res);
  return Array.isArray(data) ? (data as EsDataViewRecord[]) : [];
}

export async function saveDataView(
  api: ApiClientLike,
  payload: {
    id?: ID;
    title: string;
    dataSourceKey: string;
    indexPattern: string;
    timeField?: string | null;
    description?: string | null;
    allowedRoles?: string[];
  },
): Promise<EsDataViewRecord> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:upsertDataView`,
    method: 'post',
    data: payload as Record<string, unknown>,
  });
  return unwrapApiData<EsDataViewRecord>(res);
}

export async function removeDataView(api: ApiClientLike, id: ID): Promise<void> {
  await api.request({
    url: `${DATA_VIEWS_COLLECTION}:destroy`,
    method: 'post',
    params: { filterByTk: id },
  });
}

export async function fetchDataViewFields(
  api: ApiClientLike,
  dataViewId: ID,
  refresh = false,
): Promise<{ dataView: EsDataViewRecord; fields: EsFieldCapability[] }> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:inspectFields`,
    method: 'post',
    data: { dataViewId, refresh },
  });
  return unwrapApiData<{ dataView: EsDataViewRecord; fields: EsFieldCapability[] }>(res);
}

export async function fetchAllReports(api: ApiClientLike): Promise<EsReportRecord[]> {
  const res = await api.request({
    url: `${REPORTS_COLLECTION}:list`,
    method: 'get',
    params: { pageSize: 200, appends: ['dataView'], sort: ['-updatedAt', '-id'] },
  });
  const data = unwrapApiData<unknown>(res);
  return Array.isArray(data) ? (data as EsReportRecord[]) : [];
}

export async function fetchPublishedReports(api: ApiClientLike, search?: string): Promise<EsReportRecord[]> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:listPublishedReports`,
    method: 'get',
    params: search ? { search } : undefined,
  });
  const data = unwrapApiData<unknown>(res);
  return Array.isArray(data) ? (data as EsReportRecord[]) : [];
}

export async function persistReport(
  api: ApiClientLike,
  payload: {
    id?: ID;
    title: string;
    description?: string | null;
    dataViewId: ID;
    spec: ReportSpec;
    published: boolean;
    allowedRoles?: string[];
  },
): Promise<EsReportRecord> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:saveReport`,
    method: 'post',
    data: payload as unknown as Record<string, unknown>,
  });
  return unwrapApiData<EsReportRecord>(res);
}

export async function removeReport(api: ApiClientLike, id: ID): Promise<void> {
  await api.request({
    url: `${REPORTS_COLLECTION}:destroy`,
    method: 'post',
    params: { filterByTk: id },
  });
}

export async function executeReportPreview(
  api: ApiClientLike,
  dataViewId: ID,
  spec: ReportSpec,
  overrides?: ReportRuntimeOverrides,
): Promise<{ dataView: EsDataViewRecord; result: ReportExecutionResult }> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:previewReport`,
    method: 'post',
    data: {
      dataViewId,
      spec,
      ...(overrides ? { overrides } : {}),
    } as unknown as Record<string, unknown>,
  });
  return unwrapApiData<{ dataView: EsDataViewRecord; result: ReportExecutionResult }>(res);
}

export async function fetchReportMeta(
  api: ApiClientLike,
  reportId: ID,
): Promise<{ report: EsReportRecord; dataView: EsDataViewRecord; fields: EsFieldCapability[] }> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:getReportMeta`,
    method: 'get',
    params: { reportId },
  });
  return unwrapApiData<{ report: EsReportRecord; dataView: EsDataViewRecord; fields: EsFieldCapability[] }>(res);
}

export async function executeSavedReport(
  api: ApiClientLike,
  reportId: ID,
  overrides?: ReportRuntimeOverrides,
): Promise<{ report: EsReportRecord; dataView: EsDataViewRecord; result: ReportExecutionResult }> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:runReport`,
    method: 'post',
    data: {
      reportId,
      ...(overrides ? { overrides } : {}),
    },
  });
  return unwrapApiData<{ report: EsReportRecord; dataView: EsDataViewRecord; result: ReportExecutionResult }>(res);
}

export async function fetchMcpInfo(api: ApiClientLike): Promise<McpInfoPayload> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:getMcpInfo`,
    method: 'get',
  });
  return unwrapApiData<McpInfoPayload>(res);
}

export async function fetchFieldTopValues(
  api: ApiClientLike,
  params: {
    dataViewId?: ID;
    reportId?: ID;
    field: string;
    size?: number;
    overrides?: ReportRuntimeOverrides;
  },
): Promise<FieldTopValuesResult> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:inspectTopValues`,
    method: 'post',
    data: params as unknown as Record<string, unknown>,
  });
  return unwrapApiData<FieldTopValuesResult>(res);
}

export async function downloadReportExport(
  api: ApiClientLike,
  params: {
    reportId: ID;
    reportTitle?: string;
    format: ExportFormat;
    overrides?: ReportRuntimeOverrides;
    columns?: string[];
  },
): Promise<void> {
  const res = await api.request({
    url: `${SERVICE_RESOURCE}:exportReport`,
    method: 'post',
    responseType: 'blob',
    data: {
      reportId: params.reportId,
      format: params.format,
      ...(params.overrides ? { overrides: params.overrides } : {}),
      ...(params.columns && params.columns.length > 0 ? { columns: params.columns } : {}),
    },
  });

  const rawPayload = isRecord(res) && 'data' in res ? res.data : res;
  const mime = params.format === 'ndjson' ? 'application/x-ndjson;charset=utf-8' : 'text/csv;charset=utf-8';
  const blob =
    typeof Blob !== 'undefined' && rawPayload instanceof Blob
      ? rawPayload
      : new Blob([typeof rawPayload === 'string' ? rawPayload : JSON.stringify(rawPayload ?? '')], { type: mime });

  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }

  const slug =
    (params.reportTitle || `report-${String(params.reportId)}`)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'report';
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = `${slug}.${params.format}`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}
