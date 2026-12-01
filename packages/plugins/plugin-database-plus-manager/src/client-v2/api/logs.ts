// SPDX-License-Identifier: Apache-2.0

import { unwrapResponse, unwrapRowsResponse, type ApiRequest } from './database-plus';

export const ALL_DATASOURCES_VALUE = '__all__';

export interface LogsDashboardSummary {
  totalLogFiles: number;
  totalDiskBytes: number;
  totalDiskFormatted: string;
  todayAuditCount: number;
  todayErrorCount: number;
  todayAlertCount: number;
  todaySlowCount: number;
  totalAuditCount: number;
}

export interface LogsDashboardData {
  dataSourceKey: string;
  summary: LogsDashboardSummary;
  trend: Array<{ date: string; requests: number; errors: number; audits: number }>;
  categoryStats: Array<{ name: string; value: number; formatted: string }>;
  topSlowQueries: SlowQueryRecord[];
  topUsers: Array<{ username: string; count: number }>;
  topCollections: Array<{ collection: string; dataSourceKey: string; count: number }>;
}

export interface LogFileItem {
  name: string;
  relativePath: string;
  sizeBytes: number;
  sizeFormatted: string;
  mtime: string;
  mtimeMs: number;
  category: string;
  dataSourceKey: string;
}

export interface ReadLogLinesResult {
  lines: string[];
  totalMatched: number;
  totalSize: number;
  truncated?: boolean;
}

export interface TailLogResult {
  lines: string[];
  newOffset: number;
  hasMore: boolean;
  fileSize: number;
}

export interface SlowQueryRecord {
  id?: number | string;
  reqId?: string;
  dataSourceKey: string;
  dialect: string;
  collectionName?: string;
  sqlText: string;
  sqlFingerprint?: string;
  durationMs: number;
  thresholdMs: number;
  username?: string;
  path?: string;
  createdAt: string;
}

export interface AuditLogRecord {
  id: number | string;
  reqId: string;
  dataSourceKey: string;
  userId?: string | null;
  userUsername?: string;
  userNickname?: string;
  ip?: string;
  userAgent?: string;
  method?: string;
  path?: string;
  collectionName?: string;
  actionName?: string;
  recordId?: string | null;
  params?: Record<string, unknown> | null;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  diff?: Record<string, { old: unknown; new: unknown }> | null;
  statusCode?: number;
  durationMs?: number;
  errorMessage?: string | null;
  createdAt?: string;
}

export interface PaginatedRecords<T> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TraceSummaryItem {
  reqId: string;
  dataSourceKey: string;
  method: string;
  path: string;
  collectionName: string;
  actionName: string;
  username: string;
  statusCode: number;
  durationMs: number;
  createdAt: string;
}

export interface TraceTimelineEvent {
  type: 'inbound' | 'sql' | 'audit' | 'system' | 'error' | 'outbound';
  time: string;
  timestamp: number;
  durationMs?: number;
  dataSourceKey?: string;
  title: string;
  detail?: string;
  extra?: Record<string, unknown>;
}

export interface TraceDetailResult {
  reqId: string;
  found: boolean;
  summary: {
    dataSourceKey?: string;
    method?: string;
    path?: string;
    collectionName?: string;
    actionName?: string;
    username?: string;
    userId?: string | number;
    ip?: string;
    statusCode?: number;
    durationMs?: number;
    startTime?: string;
    isError?: boolean;
    errorMessage?: string;
  };
  timeline: TraceTimelineEvent[];
  rawLogs: Array<{ file: string; line: string; time?: string; level?: string; dataSourceKey?: string }>;
}

export interface LogConfigsResponse {
  effective: Record<string, string>;
  overrides: Record<string, string>;
  scope: string;
}

export interface StorageStatsResponse {
  fileStats: {
    totalFiles: number;
    totalSizeBytes: number;
    totalSizeFormatted: string;
    categories: Record<string, { count: number; sizeBytes: number; formatted: string }>;
  };
  dbStats: {
    totalRows: number;
    estimatedSizeBytes: number;
    estimatedSizeFormatted: string;
    tables: Array<{
      collection: string;
      count: number;
      estimatedSizeBytes: number;
      estimatedFormatted: string;
    }>;
  };
  totalSizeBytes: number;
  totalSizeFormatted: string;
  retentionDays: number;
}

export interface AlertRuleItem {
  id?: number | string;
  name: string;
  dataSourceKey: string;
  type: string;
  condition: Record<string, unknown>;
  channelType: string;
  channelConfig: Record<string, unknown>;
  silenceMinutes: number;
  enabled: boolean;
  aiSummaryEnabled?: boolean;
  aiSummaryConfig?: Record<string, unknown>;
  workflowKey?: string | null;
  lastTriggeredAt?: string;
}

export interface AlertLogItem {
  id: number | string;
  ruleId?: number | string;
  ruleName?: string;
  dataSourceKey?: string;
  channelType?: string;
  title?: string;
  content?: string;
  status?: string;
  errorMsg?: string;
  createdAt?: string;
}

export interface AIMetaResponse {
  employees: Array<{ name: string; title: string; role: string }>;
  llmServices: Array<{ llmService: string; title: string; provider: string; models: string[] }>;
}

export interface AIAnalyzeResult {
  id?: number | string;
  success: boolean;
  analyzerName: string;
  analysisReport: string;
  reasoningContent?: string;
  durationMs: number;
  engine: 'llm' | 'heuristic';
  llmService?: string;
  model?: string;
  maskedCount: number;
  maskedTypes: string[];
  schemaAttached: boolean;
}

export interface AIRecordHistoryItem {
  id: number | string;
  dataSourceKey?: string;
  recordType?: string;
  reqId?: string;
  collectionName?: string;
  analyzerName?: string;
  engine?: string;
  llmService?: string;
  model?: string;
  inputSummary?: string;
  analysisReport?: string;
  reasoningContent?: string;
  durationMs?: number;
  createdAt?: string;
}

export interface NLFilterResponse {
  level?: 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
  keyword?: string;
  collectionName?: string;
  statusCategory?: 'all' | 'success' | 'error';
  minDurationMs?: number;
  hours?: number;
}

export async function fetchLogsDashboard(api: ApiRequest, dataSource: string): Promise<LogsDashboardData> {
  const res = await api.request({ url: 'databasePlusManager:logsDashboard', method: 'post', data: { dataSource } });
  return unwrapResponse<LogsDashboardData>(res);
}

export async function fetchLogFiles(api: ApiRequest, dataSource: string, includeShared = true): Promise<LogFileItem[]> {
  const res = await api.request({
    url: 'databasePlusManager:logsFiles',
    method: 'post',
    data: { dataSource, includeShared },
  });
  return unwrapResponse<LogFileItem[]>(res) || [];
}

export async function readLogLines(
  api: ApiRequest,
  params: {
    fileName: string;
    lines?: number;
    keyword?: string;
    level?: string;
    isRegex?: boolean;
    reverse?: boolean;
  },
): Promise<ReadLogLinesResult> {
  const res = await api.request({ url: 'databasePlusManager:logsReadLines', method: 'post', data: params });
  return unwrapResponse<ReadLogLinesResult>(res);
}

export async function tailLogFile(
  api: ApiRequest,
  params: { fileName: string; offsetBytes?: number; maxBytes?: number },
): Promise<TailLogResult> {
  const res = await api.request({ url: 'databasePlusManager:logsTail', method: 'post', data: params });
  return unwrapResponse<TailLogResult>(res);
}

export async function clearLogFile(api: ApiRequest, fileName: string): Promise<void> {
  await api.request({ url: 'databasePlusManager:logsClearFile', method: 'post', data: { fileName } });
}

export async function deleteLogFile(api: ApiRequest, fileName: string): Promise<void> {
  await api.request({ url: 'databasePlusManager:logsDeleteFile', method: 'post', data: { fileName } });
}

export async function fetchSlowQueries(
  api: ApiRequest,
  params: {
    dataSource?: string;
    collectionName?: string;
    keyword?: string;
    minDurationMs?: number;
    page?: number;
    pageSize?: number;
  },
): Promise<PaginatedRecords<SlowQueryRecord>> {
  const res = await api.request({ url: 'databasePlusManager:logsSlowQueries', method: 'post', data: params });
  const { rows, meta } = unwrapRowsResponse<SlowQueryRecord, { total?: number; page?: number; pageSize?: number }>(res);
  return {
    rows,
    total: Number(meta.total ?? rows.length),
    page: Number(meta.page ?? params.page ?? 1),
    pageSize: Number(meta.pageSize ?? params.pageSize ?? 20),
  };
}

function triggerBrowserDownload(payload: unknown, fallbackFilename: string, mimeType: string): void {
  const raw =
    payload && typeof payload === 'object' && 'data' in (payload as Record<string, unknown>)
      ? (payload as { data: unknown }).data
      : payload;
  const blob =
    raw instanceof Blob
      ? raw
      : new Blob([typeof raw === 'string' ? raw : JSON.stringify(raw ?? '')], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fallbackFilename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}

export async function downloadLogArchive(
  api: ApiRequest,
  params: { files?: string[]; dataSource?: string },
): Promise<void> {
  const res = await api.request({
    url: 'databasePlusManager:logsDownload',
    method: 'post',
    data: params,
    responseType: 'blob',
  });
  triggerBrowserDownload(res, `dpm_logs_${Date.now()}.tar.gz`, 'application/gzip');
}

export async function fetchAuditLogs(
  api: ApiRequest,
  params: {
    dataSource?: string;
    collectionName?: string;
    actionName?: string;
    username?: string;
    reqId?: string;
    statusCategory?: 'all' | 'success' | 'error';
    startDate?: string;
    endDate?: string;
    page?: number;
    pageSize?: number;
  },
): Promise<PaginatedRecords<AuditLogRecord>> {
  const res = await api.request({
    url: 'databasePlusManager:logsAuditList',
    method: 'post',
    data: { ...params, auditAction: params.actionName },
  });
  const { rows, meta } = unwrapRowsResponse<AuditLogRecord, { total?: number; page?: number; pageSize?: number }>(res);
  return {
    rows,
    total: Number(meta.total ?? rows.length),
    page: Number(meta.page ?? params.page ?? 1),
    pageSize: Number(meta.pageSize ?? params.pageSize ?? 20),
  };
}

export async function downloadAuditExport(
  api: ApiRequest,
  params: {
    format: 'csv' | 'json';
    dataSource?: string;
    collectionName?: string;
    actionName?: string;
    username?: string;
    reqId?: string;
    statusCategory?: 'all' | 'success' | 'error';
  },
): Promise<void> {
  const res = await api.request({
    url: 'databasePlusManager:logsAuditExport',
    method: 'post',
    data: { ...params, auditAction: params.actionName },
    responseType: 'blob',
  });
  const ext = params.format === 'json' ? 'json' : 'csv';
  const mime = params.format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8';
  triggerBrowserDownload(res, `audit_logs_${Date.now()}.${ext}`, mime);
}

export async function fetchRecentTraces(api: ApiRequest, dataSource: string, limit = 30): Promise<TraceSummaryItem[]> {
  const res = await api.request({
    url: 'databasePlusManager:logsRecentTraces',
    method: 'post',
    data: { dataSource, limit },
  });
  return unwrapResponse<TraceSummaryItem[]>(res) || [];
}

export async function fetchTraceDetail(api: ApiRequest, reqId: string): Promise<TraceDetailResult> {
  const res = await api.request({ url: 'databasePlusManager:logsTrace', method: 'post', data: { reqId } });
  return unwrapResponse<TraceDetailResult>(res);
}

export async function fetchLogConfigs(api: ApiRequest, dataSource: string): Promise<LogConfigsResponse> {
  const res = await api.request({ url: 'databasePlusManager:logsGetConfigs', method: 'post', data: { dataSource } });
  return unwrapResponse<LogConfigsResponse>(res);
}

export async function saveLogConfigs(
  api: ApiRequest,
  dataSource: string,
  configs: Record<string, unknown>,
): Promise<LogConfigsResponse> {
  const res = await api.request({
    url: 'databasePlusManager:logsUpdateConfigs',
    method: 'post',
    data: { dataSource, configs },
  });
  return unwrapResponse<LogConfigsResponse>(res);
}

export async function resetScopedLogConfigs(api: ApiRequest, dataSource: string): Promise<LogConfigsResponse> {
  const res = await api.request({ url: 'databasePlusManager:logsResetConfigs', method: 'post', data: { dataSource } });
  return unwrapResponse<LogConfigsResponse>(res);
}

export async function fetchStorageStats(api: ApiRequest, dataSource: string): Promise<StorageStatsResponse> {
  const res = await api.request({ url: 'databasePlusManager:logsStorageStats', method: 'post', data: { dataSource } });
  return unwrapResponse<StorageStatsResponse>(res);
}

export async function runCleanLogs(
  api: ApiRequest,
  dataSource: string,
): Promise<{ deletedCount: number; freedFormatted: string; dbDeletedCount: number; details: string[] }> {
  const res = await api.request({ url: 'databasePlusManager:logsClean', method: 'post', data: { dataSource } });
  return unwrapResponse(res);
}

export async function runCleanBatch(
  api: ApiRequest,
  params: { collectionName: string; days?: number; limit?: number; dataSource?: string },
): Promise<{ remainingCount: number }> {
  const res = await api.request({ url: 'databasePlusManager:logsCleanBatch', method: 'post', data: params });
  return unwrapResponse<{ remainingCount: number }>(res);
}

export async function fetchAlertRules(api: ApiRequest, dataSource: string): Promise<AlertRuleItem[]> {
  const res = await api.request({
    url: 'databasePlusManager:logsListAlertRules',
    method: 'post',
    data: { dataSource },
  });
  return unwrapResponse<AlertRuleItem[]>(res) || [];
}

export async function saveAlertRule(api: ApiRequest, rule: AlertRuleItem): Promise<AlertRuleItem> {
  const res = await api.request({ url: 'databasePlusManager:logsSaveAlertRule', method: 'post', data: rule });
  return unwrapResponse<AlertRuleItem>(res);
}

export async function deleteAlertRule(api: ApiRequest, id: number | string): Promise<void> {
  await api.request({ url: 'databasePlusManager:logsDeleteAlertRule', method: 'post', data: { id } });
}

export async function testAlertRule(
  api: ApiRequest,
  rule: Partial<AlertRuleItem>,
): Promise<{ success: boolean; error?: string }> {
  const res = await api.request({ url: 'databasePlusManager:logsTestAlert', method: 'post', data: rule });
  return unwrapResponse<{ success: boolean; error?: string }>(res);
}

export async function fetchAlertLogs(api: ApiRequest, dataSource: string, limit = 50): Promise<AlertLogItem[]> {
  const res = await api.request({
    url: 'databasePlusManager:logsListAlertLogs',
    method: 'post',
    data: { dataSource, limit },
  });
  return unwrapResponse<AlertLogItem[]>(res) || [];
}

export async function fetchAiMetadata(api: ApiRequest): Promise<AIMetaResponse> {
  const res = await api.request({ url: 'databasePlusManager:logsAiMeta', method: 'post', data: {} });
  return unwrapResponse<AIMetaResponse>(res);
}

export async function runAiAnalyze(
  api: ApiRequest,
  params: {
    logText: string;
    dataSource?: string;
    collectionName?: string;
    recordType?: 'error' | 'slow_sql' | 'audit' | 'trace';
    reqId?: string;
    employeeName?: string;
    llmSelection?: { llmService?: string; model?: string };
    sanitize?: boolean;
    forceHeuristic?: boolean;
  },
): Promise<AIAnalyzeResult> {
  const res = await api.request({ url: 'databasePlusManager:logsAiAnalyze', method: 'post', data: params });
  return unwrapResponse<AIAnalyzeResult>(res);
}

export async function fetchAiHistory(api: ApiRequest, dataSource: string, limit = 30): Promise<AIRecordHistoryItem[]> {
  const res = await api.request({
    url: 'databasePlusManager:logsAiHistory',
    method: 'post',
    data: { dataSource, limit },
  });
  return unwrapResponse<AIRecordHistoryItem[]>(res) || [];
}

export async function deleteAiRecord(api: ApiRequest, id: number | string): Promise<void> {
  await api.request({ url: 'databasePlusManager:logsDeleteAiRecord', method: 'post', data: { id } });
}

export type LogStorageMode = 'local_only' | 'backup_copy' | 'offload_external';

export interface StorageEngineOption {
  id: number | string;
  name: string;
  title: string;
  type: string;
  path: string;
  isDefault: boolean;
  isLocal: boolean;
}

export interface LogBackupItem {
  id: number | string;
  backupType: 'log_file' | 'audit_jsonl' | 'slow_sql_jsonl';
  dataSourceKey: string;
  category: string;
  originalName: string;
  title: string;
  filename: string;
  extname: string;
  mimetype: string;
  storagePath: string;
  storageId: number | string | null;
  storageName: string;
  storageType: string;
  sizeBytes: number;
  sizeFormatted: string;
  uncompressedBytes: number;
  uncompressedFormatted: string;
  recordCount: number;
  sha256: string;
  storageMode: string;
  localPurged: boolean;
  sourceStartAt?: string | null;
  sourceEndAt?: string | null;
  createdAt?: string;
}

export interface SyncExternalStorageResponse {
  executed: boolean;
  mode: LogStorageMode;
  storageName: string;
  uploadedFiles: number;
  uploadedDbBatches: number;
  uploadedBytes: number;
  uploadedFormatted: string;
  purgedLocalFiles: number;
  purgedDbRows: number;
  expiredRemoteDeleted: number;
  details: string[];
}

export async function parseNaturalLanguageFilter(api: ApiRequest, query: string): Promise<NLFilterResponse> {
  const res = await api.request({ url: 'databasePlusManager:logsNlFilter', method: 'post', data: { query } });
  return unwrapResponse<NLFilterResponse>(res);
}

export async function fetchStorageOptions(
  api: ApiRequest,
): Promise<{ fileManagerAvailable: boolean; storages: StorageEngineOption[] }> {
  const res = await api.request({ url: 'databasePlusManager:logsStorageOptions', method: 'post', data: {} });
  return unwrapResponse<{ fileManagerAvailable: boolean; storages: StorageEngineOption[] }>(res);
}

export async function testExternalStorage(
  api: ApiRequest,
  params: { storageName: string; subPath?: string },
): Promise<{ success: boolean; latencyMs: number; storageType?: string; storageTitle?: string; error?: string }> {
  const res = await api.request({ url: 'databasePlusManager:logsTestStorage', method: 'post', data: params });
  return unwrapResponse(res);
}

export async function syncExternalStorage(
  api: ApiRequest,
  params: {
    dataSource?: string;
    modeOverride?: LogStorageMode;
    storageNameOverride?: string;
    includeActiveToday?: boolean;
    hotHoursOverride?: number;
  },
): Promise<SyncExternalStorageResponse> {
  const res = await api.request({
    url: 'databasePlusManager:logsSyncExternalStorage',
    method: 'post',
    data: params,
  });
  return unwrapResponse<SyncExternalStorageResponse>(res);
}

export async function fetchLogBackups(
  api: ApiRequest,
  params: {
    dataSource?: string;
    backupType?: string;
    storageName?: string;
    page?: number;
    pageSize?: number;
  },
): Promise<PaginatedRecords<LogBackupItem>> {
  const res = await api.request({ url: 'databasePlusManager:logsListBackups', method: 'post', data: params });
  const { rows, meta } = unwrapRowsResponse<LogBackupItem, { total?: number; page?: number; pageSize?: number }>(res);
  return {
    rows,
    total: Number(meta.total ?? rows.length),
    page: Number(meta.page ?? params.page ?? 1),
    pageSize: Number(meta.pageSize ?? params.pageSize ?? 20),
  };
}

export async function previewLogBackup(
  api: ApiRequest,
  params: { id: number | string; lines?: number; keyword?: string; isRegex?: boolean },
): Promise<{ backup: LogBackupItem; lines: string[]; totalMatched: number; truncated: boolean }> {
  const res = await api.request({ url: 'databasePlusManager:logsPreviewBackup', method: 'post', data: params });
  return unwrapResponse(res);
}

export async function downloadLogBackup(api: ApiRequest, id: number | string, fallbackFilename: string): Promise<void> {
  const res = await api.request({
    url: 'databasePlusManager:logsDownloadBackup',
    method: 'post',
    data: { id },
    responseType: 'blob',
  });
  const outName = fallbackFilename.endsWith('.gz') ? fallbackFilename : `${fallbackFilename}.gz`;
  triggerBrowserDownload(res, outName, 'application/gzip');
}

export async function deleteLogBackup(api: ApiRequest, id: number | string): Promise<void> {
  await api.request({ url: 'databasePlusManager:logsDeleteBackup', method: 'post', data: { id } });
}

export async function restoreLogBackup(
  api: ApiRequest,
  id: number | string,
): Promise<{ restoredCount: number; collectionName: string }> {
  const res = await api.request({ url: 'databasePlusManager:logsRestoreBackup', method: 'post', data: { id } });
  return unwrapResponse<{ restoredCount: number; collectionName: string }>(res);
}
