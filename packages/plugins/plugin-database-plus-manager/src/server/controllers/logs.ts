// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import { ALL_DATASOURCES_KEY, DPM_LOG_COLLECTIONS, type LogStorageMode } from '../constants/logs';
import type { SlowQueryMonitor } from '../middlewares/slow-query';
import type { AIAnalyzerService } from '../services/ai-analyzer.service';
import { heuristicNLToFilter } from '../services/ai-sanitizer';
import type { AlertService } from '../services/alert.service';
import type { AuditExportService } from '../services/audit-export.service';
import type { LogConfigService } from '../services/log-config.service';
import type { LogExternalStorageService } from '../services/log-external-storage.service';
import type { LogReaderService } from '../services/log-reader.service';
import type { LogRetentionService } from '../services/log-retention.service';
import type { LogsDashboardService } from '../services/logs-dashboard.service';
import type { TraceService } from '../services/trace.service';
import { readParam } from '../utils/params';

export interface LogsRuntimeServices {
  configService: LogConfigService;
  readerService: LogReaderService;
  retentionService: LogRetentionService;
  externalStorageService: LogExternalStorageService;
  slowQueryMonitor: SlowQueryMonitor;
  traceService: TraceService;
  dashboardService: LogsDashboardService;
  auditExportService: AuditExportService;
  alertService: AlertService;
  aiAnalyzerService: AIAnalyzerService;
}

const LOGS_RUNTIME_SYMBOL = Symbol.for('dpm.logsRuntime');
const runtimeByName = new Map<string, LogsRuntimeServices>();

export function registerLogsRuntime(app: Application, services: LogsRuntimeServices): void {
  (app as unknown as Record<symbol, LogsRuntimeServices>)[LOGS_RUNTIME_SYMBOL] = services;
  runtimeByName.set(app.name || 'main', services);
}

export function getLogsRuntime(app: unknown): LogsRuntimeServices | undefined {
  if (app && typeof app === 'object') {
    const bySymbol = (app as Record<symbol, LogsRuntimeServices | undefined>)[LOGS_RUNTIME_SYMBOL];
    if (bySymbol) return bySymbol;

    const pm = (app as { pm?: { get?: (name: string) => unknown } }).pm;
    if (typeof pm?.get === 'function') {
      const pluginInstance = (pm.get('plugin-database-plus-manager') || pm.get('database-plus-manager')) as
        | { logsRuntime?: LogsRuntimeServices }
        | undefined;
      if (pluginInstance?.logsRuntime) return pluginInstance.logsRuntime;
    }

    const appName = (app as { name?: string }).name;
    if (typeof appName === 'string' && runtimeByName.has(appName)) {
      return runtimeByName.get(appName);
    }
  }
  return runtimeByName.get('main');
}

interface ActionCtx {
  app: Application;
  body?: unknown;
  withoutDataWrapping?: boolean;
  query?: Record<string, unknown>;
  request?: { body?: unknown; query?: Record<string, unknown> };
  action?: { actionName?: string; params?: Record<string, unknown> };
  set: (header: string, value: string) => void;
  attachment: (filename: string) => void;
  throw: (status: number, message?: string) => never;
}

// NocoBase resourcer merges `{ resourceName, actionName: '<endpoint>' }` into `ctx.action.params`
// after `ctx.query`, overwriting any `actionName` filter passed via query string and populating
// `ctx.action.params.actionName` even when no filter was requested. Read explicit caller sources first.
function readAuditActionParam(ctx: ActionCtx): string | undefined {
  const explicitAlias = readParam<string>(ctx, 'auditAction');
  if (typeof explicitAlias === 'string' && explicitAlias.trim()) {
    return explicitAlias.trim();
  }

  const endpointAction = ctx.action?.actionName;
  const params = ctx.action?.params;
  const valuesObj =
    params && typeof params.values === 'object' && params.values !== null
      ? (params.values as Record<string, unknown>)
      : undefined;
  const bodyObj =
    ctx.request?.body && typeof ctx.request.body === 'object'
      ? (ctx.request.body as Record<string, unknown>)
      : undefined;
  const rawQuery = ctx.query ?? ctx.request?.query;

  for (const source of [valuesObj, bodyObj, rawQuery]) {
    const val = source?.actionName;
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }

  const paramVal = params?.actionName;
  if (typeof paramVal === 'string' && paramVal.trim() && paramVal !== endpointAction) {
    return paramVal.trim();
  }
  return undefined;
}

function requireRuntime(ctx: ActionCtx): LogsRuntimeServices {
  const rt = getLogsRuntime(ctx.app);
  if (!rt) {
    ctx.throw(500, 'Logs runtime is not initialized');
  }
  return rt;
}

function toPlainRow(row: unknown): Record<string, unknown> {
  if (row && typeof row === 'object') {
    const obj = row as { toJSON?: () => Record<string, unknown>; get?: () => unknown };
    if (typeof obj.toJSON === 'function') return obj.toJSON();
    if (typeof obj.get === 'function') {
      const plain = obj.get();
      if (plain && typeof plain === 'object') return plain as Record<string, unknown>;
    }
    return { ...(row as Record<string, unknown>) };
  }
  return {};
}

export const logsActions = {
  async logsDashboard(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    await rt.slowQueryMonitor.flush();
    const dataSource = readParam<string>(ctx, 'dataSource') || ALL_DATASOURCES_KEY;
    ctx.body = await rt.dashboardService.getOverview(dataSource);
    await next();
  },

  async logsFiles(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource') || ALL_DATASOURCES_KEY;
    const includeShared = readParam<unknown>(ctx, 'includeShared', true);
    ctx.body = await rt.readerService.listFiles(dataSource, includeShared !== false && includeShared !== 'false');
    await next();
  },

  async logsReadLines(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const fileName = readParam<string>(ctx, 'fileName');
    if (!fileName) {
      ctx.throw(400, 'fileName is required');
    }
    const lines = Number(readParam<unknown>(ctx, 'lines', 500)) || 500;
    const keyword = readParam<string>(ctx, 'keyword');
    const level = readParam<string>(ctx, 'level');
    const isRegexRaw = readParam<unknown>(ctx, 'isRegex', false);
    const reverseRaw = readParam<unknown>(ctx, 'reverse', false);

    ctx.body = await rt.readerService.readLogLines({
      fileName,
      lines,
      keyword,
      level,
      isRegex: isRegexRaw === true || isRegexRaw === 'true',
      reverse: reverseRaw === true || reverseRaw === 'true',
    });
    await next();
  },

  async logsTail(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const fileName = readParam<string>(ctx, 'fileName');
    if (!fileName) {
      ctx.throw(400, 'fileName is required');
    }
    const offsetBytes = Number(readParam<unknown>(ctx, 'offsetBytes', 0)) || 0;
    const maxBytes = Number(readParam<unknown>(ctx, 'maxBytes', 256 * 1024)) || 256 * 1024;
    ctx.body = await rt.readerService.tailLog({ fileName, offsetBytes, maxBytes });
    await next();
  },

  async logsClearFile(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const fileName = readParam<string>(ctx, 'fileName');
    if (!fileName) {
      ctx.throw(400, 'fileName is required');
    }
    await rt.readerService.clearFile(fileName);
    ctx.body = { ok: true };
    await next();
  },

  async logsDeleteFile(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const fileName = readParam<string>(ctx, 'fileName');
    if (!fileName) {
      ctx.throw(400, 'fileName is required');
    }
    await rt.readerService.deleteFile(fileName);
    ctx.body = { ok: true };
    await next();
  },

  async logsDownload(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const rawFiles = readParam<unknown>(ctx, 'files');
    const dataSource = readParam<string>(ctx, 'dataSource');
    const fileList = Array.isArray(rawFiles)
      ? rawFiles.map(String).filter(Boolean)
      : typeof rawFiles === 'string' && rawFiles.trim()
        ? rawFiles
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

    ctx.withoutDataWrapping = true;
    ctx.attachment(`dpm_logs_${Date.now()}.tar.gz`);
    ctx.set('Content-Type', 'application/gzip');
    ctx.body = await rt.retentionService.createArchiveStream(fileList, dataSource);
    await next();
  },

  async logsSlowQueries(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    await rt.slowQueryMonitor.flush();
    const dataSource = readParam<string>(ctx, 'dataSource') || ALL_DATASOURCES_KEY;
    const collectionName = readParam<string>(ctx, 'collectionName')?.trim();
    const keyword = readParam<string>(ctx, 'keyword')?.trim();
    const minDurationMs = Number(readParam<unknown>(ctx, 'minDurationMs', 0)) || 0;
    const page = Math.max(1, Math.trunc(Number(readParam<unknown>(ctx, 'page', 1)) || 1));
    const pageSize = Math.min(200, Math.max(1, Math.trunc(Number(readParam<unknown>(ctx, 'pageSize', 20)) || 20)));

    const repo = ctx.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.SLOW_QUERIES) as
      | { findAndCount?: (opts: Record<string, unknown>) => Promise<[unknown[], number]> }
      | undefined;

    if (!repo?.findAndCount) {
      const mem = rt.slowQueryMonitor.getRecentSlowQueries(dataSource, pageSize);
      ctx.body = { rows: mem, total: mem.length, page: 1, pageSize };
      await next();
      return;
    }

    const clauses: Array<Record<string, unknown>> = [];
    if (dataSource !== ALL_DATASOURCES_KEY) {
      clauses.push({ dataSourceKey: dataSource });
    }
    if (collectionName) {
      clauses.push({ collectionName: { $includes: collectionName } });
    }
    if (keyword) {
      clauses.push({ sqlText: { $includes: keyword } });
    }
    if (minDurationMs > 0) {
      clauses.push({ durationMs: { $gte: minDurationMs } });
    }

    const filter = clauses.length === 0 ? {} : clauses.length === 1 ? clauses[0] : { $and: clauses };
    const [rows, total] = await repo.findAndCount({
      filter,
      sort: ['-createdAt', '-id'],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    ctx.body = {
      rows: rows.map(toPlainRow),
      total: Number(total || 0),
      page,
      pageSize,
    };
    await next();
  },

  async logsAuditList(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    ctx.body = await rt.auditExportService.listAuditLogs({
      dataSource: readParam<string>(ctx, 'dataSource'),
      collectionName: readParam<string>(ctx, 'collectionName'),
      actionName: readAuditActionParam(ctx),
      username: readParam<string>(ctx, 'username'),
      reqId: readParam<string>(ctx, 'reqId'),
      statusCategory: readParam<'all' | 'success' | 'error'>(ctx, 'statusCategory'),
      startDate: readParam<string>(ctx, 'startDate'),
      endDate: readParam<string>(ctx, 'endDate'),
      page: Number(readParam<unknown>(ctx, 'page', 1)) || 1,
      pageSize: Number(readParam<unknown>(ctx, 'pageSize', 20)) || 20,
    });
    await next();
  },

  async logsAuditExport(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const format = readParam<string>(ctx, 'format') === 'json' ? 'json' : 'csv';
    const exported = await rt.auditExportService.exportAuditLogs({
      dataSource: readParam<string>(ctx, 'dataSource'),
      collectionName: readParam<string>(ctx, 'collectionName'),
      actionName: readAuditActionParam(ctx),
      username: readParam<string>(ctx, 'username'),
      reqId: readParam<string>(ctx, 'reqId'),
      statusCategory: readParam<'all' | 'success' | 'error'>(ctx, 'statusCategory'),
      startDate: readParam<string>(ctx, 'startDate'),
      endDate: readParam<string>(ctx, 'endDate'),
      format,
      limit: Number(readParam<unknown>(ctx, 'limit', 2000)) || 2000,
    });

    ctx.withoutDataWrapping = true;
    ctx.attachment(exported.filename);
    ctx.set('Content-Type', exported.contentType);
    ctx.body = exported.content;
    await next();
  },

  async logsRecentTraces(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    const limit = Number(readParam<unknown>(ctx, 'limit', 30)) || 30;
    ctx.body = await rt.traceService.getRecentTraces(dataSource, limit);
    await next();
  },

  async logsTrace(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const reqId = readParam<string>(ctx, 'reqId');
    if (!reqId) {
      ctx.throw(400, 'reqId is required');
    }
    ctx.body = await rt.traceService.getTrace(reqId);
    await next();
  },

  async logsGetConfigs(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    ctx.body = rt.configService.getAll(dataSource);
    await next();
  },

  async logsUpdateConfigs(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    const configs = readParam<Record<string, unknown>>(ctx, 'configs');
    if (!configs || typeof configs !== 'object' || Array.isArray(configs)) {
      ctx.throw(400, 'configs object is required');
    }
    await rt.configService.updateAll(configs, dataSource);
    ctx.body = rt.configService.getAll(dataSource);
    await next();
  },

  async logsResetConfigs(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    if (!dataSource || dataSource === ALL_DATASOURCES_KEY) {
      ctx.throw(400, 'A specific dataSource is required to reset overrides');
    }
    await rt.configService.resetScopedOverrides(dataSource);
    ctx.body = rt.configService.getAll(dataSource);
    await next();
  },

  async logsStorageStats(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    ctx.body = await rt.retentionService.getStorageStats(dataSource);
    await next();
  },

  async logsClean(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    ctx.body = await rt.retentionService.cleanLogs(dataSource);
    await next();
  },

  async logsCleanCount(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const collectionName = readParam<string>(ctx, 'collectionName') || DPM_LOG_COLLECTIONS.AUDIT_LOGS;
    const daysRaw = readParam<unknown>(ctx, 'days');
    const days = daysRaw !== undefined && daysRaw !== null && daysRaw !== '' ? Number(daysRaw) : undefined;
    const dataSource = readParam<string>(ctx, 'dataSource');
    const totalCount = await rt.retentionService.countCleanableRows(collectionName, days, dataSource);
    ctx.body = { totalCount };
    await next();
  },

  async logsCleanBatch(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const collectionName = readParam<string>(ctx, 'collectionName') || DPM_LOG_COLLECTIONS.AUDIT_LOGS;
    const daysRaw = readParam<unknown>(ctx, 'days');
    const days = daysRaw !== undefined && daysRaw !== null && daysRaw !== '' ? Number(daysRaw) : undefined;
    const limit = Number(readParam<unknown>(ctx, 'limit', 20_000)) || 20_000;
    const dataSource = readParam<string>(ctx, 'dataSource');
    ctx.body = await rt.retentionService.cleanBatch({ collectionName, days, limit, dataSource });
    await next();
  },

  async logsListAlertRules(ctx: ActionCtx, next: () => Promise<unknown>) {
    requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    const repo = ctx.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_RULES) as
      | { find?: (opts: Record<string, unknown>) => Promise<unknown[]> }
      | undefined;
    if (!repo?.find) {
      ctx.body = [];
      await next();
      return;
    }
    const filter =
      dataSource && dataSource !== ALL_DATASOURCES_KEY
        ? { $or: [{ dataSourceKey: dataSource }, { dataSourceKey: ALL_DATASOURCES_KEY }] }
        : {};
    const rows = await repo.find({ filter, sort: ['-id'] });
    ctx.body = rows.map(toPlainRow);
    await next();
  },

  async logsSaveAlertRule(ctx: ActionCtx, next: () => Promise<unknown>) {
    requireRuntime(ctx);
    const repo = ctx.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_RULES) as
      | {
          create?: (opts: { values: Record<string, unknown> }) => Promise<unknown>;
          update?: (opts: { filterByTk: number | string; values: Record<string, unknown> }) => Promise<unknown>;
        }
      | undefined;
    if (!repo?.create || !repo?.update) {
      ctx.throw(500, 'Alert rules repository unavailable');
    }

    const id = readParam<number | string>(ctx, 'id');
    const name = readParam<string>(ctx, 'name')?.trim();
    const type = readParam<string>(ctx, 'type')?.trim();
    const channelType = readParam<string>(ctx, 'channelType')?.trim();
    if (!name || !type || !channelType) {
      ctx.throw(400, 'name, type, and channelType are required');
    }

    const values: Record<string, unknown> = {
      name,
      dataSourceKey: readParam<string>(ctx, 'dataSourceKey') || ALL_DATASOURCES_KEY,
      type,
      condition: readParam<Record<string, unknown>>(ctx, 'condition') || {},
      channelType,
      channelConfig: readParam<Record<string, unknown>>(ctx, 'channelConfig') || {},
      silenceMinutes: Number(readParam<unknown>(ctx, 'silenceMinutes', 5)),
      enabled: readParam<unknown>(ctx, 'enabled', true) !== false,
      aiSummaryEnabled: Boolean(readParam<unknown>(ctx, 'aiSummaryEnabled', false)),
      aiSummaryConfig: readParam<Record<string, unknown>>(ctx, 'aiSummaryConfig') || {},
      workflowKey: readParam<string>(ctx, 'workflowKey') || null,
    };

    if (id !== undefined && id !== null && id !== '') {
      await repo.update({ filterByTk: id, values });
      ctx.body = { id, ...values };
    } else {
      const created = await repo.create({ values });
      ctx.body = toPlainRow(created);
    }
    await next();
  },

  async logsDeleteAlertRule(ctx: ActionCtx, next: () => Promise<unknown>) {
    requireRuntime(ctx);
    const id = readParam<number | string>(ctx, 'id');
    if (id === undefined || id === null || id === '') {
      ctx.throw(400, 'id is required');
    }
    const repo = ctx.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_RULES) as
      | { destroy?: (opts: { filterByTk: number | string }) => Promise<unknown> }
      | undefined;
    if (repo?.destroy) {
      await repo.destroy({ filterByTk: id });
    }
    ctx.body = { ok: true };
    await next();
  },

  async logsTestAlert(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const result = await rt.alertService.testAlert({
      name: readParam<string>(ctx, 'name'),
      dataSourceKey: readParam<string>(ctx, 'dataSourceKey'),
      channelType: readParam<string>(ctx, 'channelType'),
      channelConfig: readParam<Record<string, unknown>>(ctx, 'channelConfig') || {},
    });
    ctx.body = result;
    await next();
  },

  async logsListAlertLogs(ctx: ActionCtx, next: () => Promise<unknown>) {
    requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    const limit = Math.min(200, Math.max(1, Number(readParam<unknown>(ctx, 'limit', 50)) || 50));
    const repo = ctx.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_LOGS) as
      | { find?: (opts: Record<string, unknown>) => Promise<unknown[]> }
      | undefined;
    if (!repo?.find) {
      ctx.body = [];
      await next();
      return;
    }
    const filter = dataSource && dataSource !== ALL_DATASOURCES_KEY ? { dataSourceKey: dataSource } : {};
    const rows = await repo.find({ filter, sort: ['-createdAt', '-id'], limit });
    ctx.body = rows.map(toPlainRow);
    await next();
  },

  async logsAiMeta(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    ctx.body = await rt.aiAnalyzerService.getMetadata();
    await next();
  },

  async logsAiAnalyze(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    ctx.body = await rt.aiAnalyzerService.analyze({
      logText: readParam<string>(ctx, 'logText') || '',
      dataSourceKey: readParam<string>(ctx, 'dataSource'),
      collectionName: readParam<string>(ctx, 'collectionName'),
      recordType: readParam<'error' | 'slow_sql' | 'audit' | 'trace'>(ctx, 'recordType'),
      reqId: readParam<string>(ctx, 'reqId'),
      employeeName: readParam<string>(ctx, 'employeeName'),
      llmSelection: readParam<{ llmService?: string; model?: string }>(ctx, 'llmSelection'),
      sanitize: readParam<boolean>(ctx, 'sanitize'),
      forceHeuristic: Boolean(readParam<unknown>(ctx, 'forceHeuristic', false)),
    });
    await next();
  },

  async logsAiHistory(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const dataSource = readParam<string>(ctx, 'dataSource');
    const limit = Number(readParam<unknown>(ctx, 'limit', 30)) || 30;
    ctx.body = await rt.aiAnalyzerService.listHistory(dataSource, limit);
    await next();
  },

  async logsDeleteAiRecord(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const id = readParam<number | string>(ctx, 'id');
    if (id === undefined || id === null || id === '') {
      ctx.throw(400, 'id is required');
    }
    await rt.aiAnalyzerService.deleteRecord(id);
    ctx.body = { ok: true };
    await next();
  },

  async logsNlFilter(ctx: ActionCtx, next: () => Promise<unknown>) {
    const query = readParam<string>(ctx, 'query') || '';
    ctx.body = heuristicNLToFilter(query);
    await next();
  },

  async logsStorageOptions(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    ctx.body = await rt.externalStorageService.listAvailableStorages();
    await next();
  },

  async logsTestStorage(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const storageName = readParam<string>(ctx, 'storageName');
    if (!storageName || !storageName.trim()) {
      ctx.throw(400, 'storageName is required');
    }
    const subPath = readParam<string>(ctx, 'subPath');
    ctx.body = await rt.externalStorageService.testStorageConnection(storageName, subPath);
    await next();
  },

  async logsSyncExternalStorage(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    await rt.slowQueryMonitor.flush();
    const dataSource = readParam<string>(ctx, 'dataSource');
    const modeOverride = readParam<LogStorageMode>(ctx, 'modeOverride');
    const storageNameOverride = readParam<string>(ctx, 'storageNameOverride');
    const includeActiveRaw = readParam<unknown>(ctx, 'includeActiveToday', false);
    const includeFilesRaw = readParam<unknown>(ctx, 'includeFiles', true);
    const hotHoursRaw = readParam<unknown>(ctx, 'hotHoursOverride');

    ctx.body = await rt.externalStorageService.syncAndOffload({
      dataSource,
      modeOverride,
      storageNameOverride,
      includeActiveToday: includeActiveRaw === true || includeActiveRaw === 'true',
      includeFiles: includeFilesRaw !== false && includeFilesRaw !== 'false',
      hotHoursOverride:
        hotHoursRaw !== undefined && hotHoursRaw !== null && hotHoursRaw !== '' ? Number(hotHoursRaw) : undefined,
    });
    await next();
  },

  async logsListBackups(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    ctx.body = await rt.externalStorageService.listBackups({
      dataSource: readParam<string>(ctx, 'dataSource'),
      backupType: readParam<string>(ctx, 'backupType'),
      storageName: readParam<string>(ctx, 'storageName'),
      page: Number(readParam<unknown>(ctx, 'page', 1)) || 1,
      pageSize: Number(readParam<unknown>(ctx, 'pageSize', 20)) || 20,
    });
    await next();
  },

  async logsPreviewBackup(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const id = readParam<number | string>(ctx, 'id');
    if (id === undefined || id === null || id === '') {
      ctx.throw(400, 'id is required');
    }
    const lines = Number(readParam<unknown>(ctx, 'lines', 200)) || 200;
    const keyword = readParam<string>(ctx, 'keyword');
    const isRegexRaw = readParam<unknown>(ctx, 'isRegex', false);
    ctx.body = await rt.externalStorageService.previewBackupLines(id, {
      lines,
      keyword,
      isRegex: isRegexRaw === true || isRegexRaw === 'true',
    });
    await next();
  },

  async logsDownloadBackup(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const id = readParam<number | string>(ctx, 'id');
    if (id === undefined || id === null || id === '') {
      ctx.throw(400, 'id is required');
    }
    const { stream, filename, contentType } = await rt.externalStorageService.downloadBackupStream(id);
    ctx.withoutDataWrapping = true;
    ctx.attachment(filename);
    ctx.set('Content-Type', contentType);
    ctx.body = stream;
    await next();
  },

  async logsDeleteBackup(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const id = readParam<number | string>(ctx, 'id');
    if (id === undefined || id === null || id === '') {
      ctx.throw(400, 'id is required');
    }
    await rt.externalStorageService.deleteBackup(id);
    ctx.body = { ok: true };
    await next();
  },

  async logsRestoreBackup(ctx: ActionCtx, next: () => Promise<unknown>) {
    const rt = requireRuntime(ctx);
    const id = readParam<number | string>(ctx, 'id');
    if (id === undefined || id === null || id === '') {
      ctx.throw(400, 'id is required');
    }
    ctx.body = await rt.externalStorageService.restoreDbBackup(id);
    await next();
  },
};
