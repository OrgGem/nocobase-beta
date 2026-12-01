// SPDX-License-Identifier: Apache-2.0

import { getLoggerFilePath } from '@nocobase/logger';
import type { Application } from '@nocobase/server';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  ALL_DATASOURCES_KEY,
  CLEANABLE_DPM_COLLECTIONS,
  DPM_LOG_COLLECTIONS,
  LOG_CONFIG_KEYS,
} from '../constants/logs';
import { scheduleDistributedInterval } from '../utils/ha-lock';
import { createTarGzStream, type TarEntrySource } from '../utils/tar-stream';
import type { LogConfigService } from './log-config.service';
import type { LogExternalStorageService } from './log-external-storage.service';
import { formatBytes, sanitizeDataSourceSegment } from './log-reader.service';

// Never touch Winston daily-rotate-file state files (.audit.json) or OS lock files
export function isProtectedSystemFile(fileName: string): boolean {
  if (!fileName) return true;
  const base = path.basename(fileName).toLowerCase();
  if (
    base === '.audit.json' ||
    base === 'audit.json' ||
    base.endsWith('-audit.json') ||
    base.endsWith('.audit.json') ||
    /^\.?([a-f0-9]+-)?audit\.json$/i.test(base)
  ) {
    return true;
  }
  return base === '.ds_store' || base === 'thumbs.db' || base.endsWith('.tmp') || base.endsWith('.lock');
}

export function isCleanableLogFile(fileName: string): boolean {
  if (isProtectedSystemFile(fileName)) return false;
  const base = path.basename(fileName).toLowerCase();
  return base.endsWith('.log') || base.endsWith('.txt') || base.endsWith('.gz');
}

export function parseAffectedRows(queryResult: unknown): number {
  if (!queryResult) return 0;
  const [results, metadata] = Array.isArray(queryResult) ? queryResult : [queryResult, null];

  for (const candidate of [metadata, results]) {
    if (typeof candidate === 'number') return candidate;
    if (candidate && typeof candidate === 'object') {
      const rec = candidate as Record<string, unknown>;
      if (typeof rec.rowCount === 'number') return rec.rowCount;
      if (typeof rec.affectedRows === 'number') return rec.affectedRows;
    }
  }
  return 0;
}

function quoteIdent(dialect: string, name: string): string {
  return dialect === 'mysql' || dialect === 'mariadb' ? `\`${name}\`` : `"${name}"`;
}

export class LogRetentionService {
  private app: Application;
  private configService: LogConfigService;
  private externalStorageService?: LogExternalStorageService;
  private schedulerTimer: NodeJS.Timeout | null = null;

  constructor(app: Application, configService: LogConfigService) {
    this.app = app;
    this.configService = configService;
  }

  setExternalStorageService(service: LogExternalStorageService): void {
    this.externalStorageService = service;
  }

  getLogBasePath(): string {
    return getLoggerFilePath(this.app.name || 'main');
  }

  private resolveWhitelistedTableName(collectionName: string): string | null {
    if (!CLEANABLE_DPM_COLLECTIONS.has(collectionName)) return null;
    const col = this.app.db?.getCollection?.(collectionName) as
      | { model?: { tableName?: string }; tableName?: () => string }
      | undefined;
    if (!col) return null;
    const raw =
      (typeof col.tableName === 'function' ? col.tableName() : undefined) || col.model?.tableName || collectionName;
    return /^[A-Za-z0-9_$]+$/.test(raw) ? raw : null;
  }

  startScheduler(): void {
    this.stopScheduler();
    const enabled = this.configService.getBoolean(LOG_CONFIG_KEYS.AUTO_CLEAN_ENABLED, true);
    if (!enabled) return;

    const intervalMinutes = Math.max(
      15,
      this.configService.getNumber(LOG_CONFIG_KEYS.AUTO_CLEAN_INTERVAL_MINUTES, 360),
    );
    const intervalMs = intervalMinutes * 60 * 1000;

    this.schedulerTimer = scheduleDistributedInterval(
      this.app,
      'logs-retention-cleanup',
      async () => {
        const result = await this.cleanLogs();
        if (result.deletedCount > 0 || result.dbDeletedCount > 0) {
          this.app.logger?.info?.(
            `[dpm-logs] HA scheduled cleanup removed ${result.deletedCount} files (${result.freedFormatted}) and ${result.dbDeletedCount} DB rows`,
          );
        }
      },
      intervalMs,
    );
  }

  stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  async cleanLogs(dataSourceKey?: string): Promise<{
    deletedCount: number;
    freedBytes: number;
    freedFormatted: string;
    dbDeletedCount: number;
    details: string[];
  }> {
    const basePath = this.getLogBasePath();
    const retentionDays = this.configService.getNumber(LOG_CONFIG_KEYS.RETENTION_DAYS, 15, dataSourceKey);
    const maxDiskMb = this.configService.getNumber(LOG_CONFIG_KEYS.MAX_DISK_SIZE_MB, 2048);
    const maxAuditRows = this.configService.getNumber(LOG_CONFIG_KEYS.MAX_AUDIT_ROWS, 50_000);
    const maxDiskBytes = maxDiskMb * 1024 * 1024;
    const now = Date.now();
    const expireMs = retentionDays * 24 * 60 * 60 * 1000;
    const filterByDs = Boolean(dataSourceKey && dataSourceKey !== ALL_DATASOURCES_KEY);

    let deletedCount = 0;
    let freedBytes = 0;
    const details: string[] = [];
    const fileList: Array<{ fullPath: string; relName: string; size: number; mtimeMs: number }> = [];

    // Run configured external storage backup/offload before purging expired local logs
    if (this.externalStorageService) {
      try {
        const extSync = await this.externalStorageService.syncAndOffload({ dataSource: dataSourceKey });
        if (extSync.executed) {
          deletedCount += extSync.purgedLocalFiles;
          details.push(...extSync.details);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.app.logger?.warn?.(`[dpm-logs] External storage sync before retention failed: ${msg}`);
      }
    }

    const targetScanRoot =
      filterByDs && dataSourceKey && dataSourceKey !== 'main'
        ? path.join(basePath, 'datasources', sanitizeDataSourceSegment(dataSourceKey))
        : basePath;

    const scan = async (dir: string, rel = ''): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relName = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (filterByDs && dataSourceKey === 'main' && relName === 'datasources') {
            continue;
          }
          await scan(fullPath, relName);
        } else if (entry.isFile() && isCleanableLogFile(entry.name)) {
          try {
            const stat = await fsp.stat(fullPath);
            fileList.push({ fullPath, relName, size: stat.size, mtimeMs: stat.mtimeMs });
          } catch {
            // Skip vanished file
          }
        }
      }
    };

    await scan(targetScanRoot);

    const remainingFiles: typeof fileList = [];
    for (const file of fileList) {
      if (retentionDays > 0 && now - file.mtimeMs > expireMs) {
        try {
          await fsp.unlink(file.fullPath);
          deletedCount += 1;
          freedBytes += file.size;
          details.push(`Expired log file removed: ${file.relName} (${formatBytes(file.size)})`);
        } catch (err: unknown) {
          const code = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
          if (code === 'EBUSY' || code === 'EPERM') {
            await fsp.truncate(file.fullPath, 0);
            deletedCount += 1;
            freedBytes += file.size;
            details.push(`Expired active log file truncated: ${file.relName}`);
          }
        }
      } else {
        remainingFiles.push(file);
      }
    }

    let currentTotal = remainingFiles.reduce((acc, item) => acc + item.size, 0);
    if (!filterByDs && maxDiskBytes > 0 && currentTotal > maxDiskBytes) {
      remainingFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const file of remainingFiles) {
        if (currentTotal <= maxDiskBytes) break;
        try {
          await fsp.unlink(file.fullPath);
          deletedCount += 1;
          freedBytes += file.size;
          currentTotal -= file.size;
          details.push(`Quota-exceeded log file removed: ${file.relName}`);
        } catch (err: unknown) {
          const code = err && typeof err === 'object' ? (err as { code?: string }).code : undefined;
          if (code === 'EBUSY' || code === 'EPERM') {
            await fsp.truncate(file.fullPath, 0);
            deletedCount += 1;
            freedBytes += file.size;
            currentTotal -= file.size;
            details.push(`Quota-exceeded active log file truncated: ${file.relName}`);
          }
        }
      }
    }

    const dbClean = await this.cleanDatabaseLogs(retentionDays, maxAuditRows, dataSourceKey);
    details.push(...dbClean.details);

    return {
      deletedCount,
      freedBytes,
      freedFormatted: formatBytes(freedBytes),
      dbDeletedCount: dbClean.totalDeleted,
      details,
    };
  }

  async cleanDatabaseLogs(
    retentionDays = 15,
    maxAuditRows = 50_000,
    dataSourceKey?: string,
  ): Promise<{ totalDeleted: number; details: string[] }> {
    let totalDeleted = 0;
    const details: string[] = [];
    const sequelize = this.app.db?.sequelize;
    if (!sequelize) return { totalDeleted, details };

    const dialect = sequelize.getDialect?.() || 'postgres';
    const q = (name: string) => quoteIdent(dialect, name);
    const days = Math.max(0, Number(retentionDays) || 0);
    const expireDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const filterByDs = Boolean(dataSourceKey && dataSourceKey !== ALL_DATASOURCES_KEY);
    const dsClause = filterByDs ? ` AND ${q('dataSourceKey')} = :dsKey` : '';

    for (const collectionName of CLEANABLE_DPM_COLLECTIONS) {
      const tableName = this.resolveWhitelistedTableName(collectionName);
      if (!tableName) continue;

      try {
        if (days > 0) {
          const res = await sequelize.query(
            `DELETE FROM ${q(tableName)} WHERE ${q('createdAt')} < :expireDate${dsClause}`,
            {
              replacements: { expireDate, ...(filterByDs ? { dsKey: dataSourceKey } : {}) },
            },
          );
          const deleted = parseAffectedRows(res);
          if (deleted > 0) {
            totalDeleted += deleted;
            details.push(`Removed ${deleted} expired rows from ${collectionName}`);
          }
        }

        if (!filterByDs && collectionName === DPM_LOG_COLLECTIONS.AUDIT_LOGS && maxAuditRows > 0) {
          const [countRows] = (await sequelize.query(`SELECT COUNT(*) AS total FROM ${q(tableName)}`)) as [
            Array<Record<string, unknown>>,
            unknown,
          ];
          const currentCount = Number(countRows?.[0]?.total ?? countRows?.[0]?.count ?? 0);
          const excess = currentCount - maxAuditRows;
          if (excess > 0) {
            if (dialect === 'mysql' || dialect === 'mariadb') {
              await sequelize.query(
                `DELETE FROM ${q(tableName)} ORDER BY ${q('createdAt')} ASC LIMIT ${Math.floor(excess)}`,
              );
            } else {
              await sequelize.query(
                `DELETE FROM ${q(tableName)} WHERE ${q('id')} IN (SELECT ${q('id')} FROM ${q(tableName)} ORDER BY ${q(
                  'createdAt',
                )} ASC LIMIT ${Math.floor(excess)})`,
              );
            }
            totalDeleted += excess;
            details.push(`Trimmed ${excess} excess audit rows exceeding cap (${maxAuditRows})`);
          }
        }
      } catch {
        // Ignore individual table cleanup failures
      }
    }

    return { totalDeleted, details };
  }

  async cleanBatch(options: {
    collectionName?: string;
    days?: number;
    limit?: number;
    dataSource?: string;
  }): Promise<{ remainingCount: number }> {
    const collectionName = options.collectionName || DPM_LOG_COLLECTIONS.AUDIT_LOGS;
    const tableName = this.resolveWhitelistedTableName(collectionName);
    if (!tableName) {
      throw Object.assign(new Error(`Collection "${collectionName}" is not allowed to be cleaned`), { status: 400 });
    }

    const sequelize = this.app.db?.sequelize;
    if (!sequelize) return { remainingCount: 0 };

    const dialect = sequelize.getDialect?.() || 'postgres';
    const q = (name: string) => quoteIdent(dialect, name);
    const batchLimit = Math.min(50_000, Math.max(500, Math.trunc(Number(options.limit) || 20_000)));
    const daysVal =
      typeof options.days === 'number' && Number.isFinite(options.days) && options.days > 0 ? options.days : null;
    const expireDate = daysVal !== null ? new Date(Date.now() - daysVal * 24 * 60 * 60 * 1000) : null;
    const filterByDs = Boolean(options.dataSource && options.dataSource !== ALL_DATASOURCES_KEY);

    const conditions: string[] = [];
    const replacements: Record<string, unknown> = {};
    if (expireDate) {
      conditions.push(`${q('createdAt')} < :expireDate`);
      replacements.expireDate = expireDate;
    }
    if (filterByDs) {
      conditions.push(`${q('dataSourceKey')} = :dsKey`);
      replacements.dsKey = options.dataSource;
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    try {
      if (conditions.length > 0) {
        if (dialect === 'mysql' || dialect === 'mariadb') {
          await sequelize.query(`DELETE FROM ${q(tableName)} ${whereClause} LIMIT ${batchLimit}`, { replacements });
        } else {
          await sequelize.query(
            `DELETE FROM ${q(tableName)} WHERE ${q('id')} IN (SELECT ${q('id')} FROM ${q(
              tableName,
            )} ${whereClause} LIMIT ${batchLimit})`,
            { replacements },
          );
        }
      } else {
        await sequelize.query(`DELETE FROM ${q(tableName)}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.app.logger?.warn?.(`[dpm-logs] cleanBatch warning: ${msg}`);
    }

    const remainingCount = await this.countCleanableRows(collectionName, options.days, options.dataSource);
    return { remainingCount };
  }

  async countCleanableRows(collectionName: string, days?: number, dataSourceKey?: string): Promise<number> {
    if (!CLEANABLE_DPM_COLLECTIONS.has(collectionName)) return 0;
    const repo = this.app.db?.getRepository?.(collectionName) as
      | { count?: (opts?: Record<string, unknown>) => Promise<number> }
      | undefined;
    if (!repo?.count) return 0;

    const filter: Record<string, unknown> = {};
    if (dataSourceKey && dataSourceKey !== ALL_DATASOURCES_KEY) {
      filter.dataSourceKey = dataSourceKey;
    }
    if (typeof days === 'number' && Number.isFinite(days) && days > 0) {
      filter.createdAt = { $lt: new Date(Date.now() - days * 24 * 60 * 60 * 1000) };
    }
    try {
      return await repo.count({ filter });
    } catch {
      return 0;
    }
  }

  async getStorageStats(dataSourceKey?: string) {
    const basePath = this.getLogBasePath();
    const filterByDs = Boolean(dataSourceKey && dataSourceKey !== ALL_DATASOURCES_KEY);
    const safeDs = filterByDs && dataSourceKey ? sanitizeDataSourceSegment(dataSourceKey) : '';

    let totalFiles = 0;
    let totalFileBytes = 0;
    const categories = {
      requestLogs: { count: 0, sizeBytes: 0, formatted: '0 B' },
      systemLogs: { count: 0, sizeBytes: 0, formatted: '0 B' },
      sqlLogs: { count: 0, sizeBytes: 0, formatted: '0 B' },
      otherLogs: { count: 0, sizeBytes: 0, formatted: '0 B' },
    };

    const scan = async (dir: string, rel = ''): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await scan(fullPath, relPath);
        } else if (entry.isFile() && isCleanableLogFile(entry.name)) {
          if (filterByDs) {
            const belongsToDs =
              dataSourceKey === 'main'
                ? !relPath.startsWith('datasources/') || relPath.startsWith('datasources/main/')
                : relPath.startsWith(`datasources/${safeDs}/`);
            if (!belongsToDs) continue;
          }
          try {
            const stat = await fsp.stat(fullPath);
            totalFiles += 1;
            totalFileBytes += stat.size;
            const lower = entry.name.toLowerCase();
            if (lower.startsWith('request')) {
              categories.requestLogs.count += 1;
              categories.requestLogs.sizeBytes += stat.size;
            } else if (lower.startsWith('system')) {
              categories.systemLogs.count += 1;
              categories.systemLogs.sizeBytes += stat.size;
            } else if (lower.startsWith('sql')) {
              categories.sqlLogs.count += 1;
              categories.sqlLogs.sizeBytes += stat.size;
            } else {
              categories.otherLogs.count += 1;
              categories.otherLogs.sizeBytes += stat.size;
            }
          } catch {
            // Skip disappeared file
          }
        }
      }
    };

    await scan(basePath);
    categories.requestLogs.formatted = formatBytes(categories.requestLogs.sizeBytes);
    categories.systemLogs.formatted = formatBytes(categories.systemLogs.sizeBytes);
    categories.sqlLogs.formatted = formatBytes(categories.sqlLogs.sizeBytes);
    categories.otherLogs.formatted = formatBytes(categories.otherLogs.sizeBytes);

    const tableDefs = [
      { collection: DPM_LOG_COLLECTIONS.AUDIT_LOGS, avgBytes: 280 },
      { collection: DPM_LOG_COLLECTIONS.SLOW_QUERIES, avgBytes: 340 },
      { collection: DPM_LOG_COLLECTIONS.ALERT_LOGS, avgBytes: 360 },
      { collection: DPM_LOG_COLLECTIONS.AI_RECORDS, avgBytes: 1200 },
    ];

    let totalDbRows = 0;
    let totalDbBytes = 0;
    const tables: Array<{
      collection: string;
      count: number;
      estimatedSizeBytes: number;
      estimatedFormatted: string;
    }> = [];

    for (const def of tableDefs) {
      const count = await this.countCleanableRows(def.collection, undefined, dataSourceKey);
      const est = count * def.avgBytes;
      totalDbRows += count;
      totalDbBytes += est;
      tables.push({
        collection: def.collection,
        count,
        estimatedSizeBytes: est,
        estimatedFormatted: formatBytes(est),
      });
    }

    return {
      fileStats: {
        totalFiles,
        totalSizeBytes: totalFileBytes,
        totalSizeFormatted: formatBytes(totalFileBytes),
        categories,
      },
      dbStats: {
        totalRows: totalDbRows,
        estimatedSizeBytes: totalDbBytes,
        estimatedSizeFormatted: formatBytes(totalDbBytes),
        tables,
      },
      totalSizeBytes: totalFileBytes + totalDbBytes,
      totalSizeFormatted: formatBytes(totalFileBytes + totalDbBytes),
      retentionDays: this.configService.getNumber(LOG_CONFIG_KEYS.RETENTION_DAYS, 15, dataSourceKey),
    };
  }

  private async resolveSafeArchiveSource(basePath: string, relativeName: string): Promise<TarEntrySource | null> {
    let normalized = relativeName.trim();
    if (!normalized) return null;
    try {
      normalized = decodeURIComponent(normalized);
    } catch {
      // Keep raw string
    }
    normalized = normalized.replace(/^[\\/]+/, '');
    const resolved = path.resolve(basePath, normalized);
    if (resolved === basePath || !resolved.startsWith(basePath + path.sep)) {
      return null;
    }
    if (isProtectedSystemFile(resolved) || !/\.(log|txt)$/i.test(resolved)) {
      return null;
    }

    try {
      const [realEntry, realBase] = await Promise.all([fsp.realpath(resolved), fsp.realpath(basePath)]);
      if (realEntry === realBase || !realEntry.startsWith(realBase + path.sep)) {
        return null;
      }
      const stat = await fsp.stat(realEntry);
      if (!stat.isFile()) return null;
      return {
        archivePath: path.relative(basePath, resolved).replace(/\\/g, '/'),
        fullPath: realEntry,
      };
    } catch {
      return null;
    }
  }

  async createArchiveStream(fileNames?: string[], dataSourceKey?: string): Promise<Readable> {
    const basePath = path.resolve(this.getLogBasePath());
    const entries: TarEntrySource[] = [];

    if (fileNames && fileNames.length > 0) {
      for (const f of fileNames) {
        const verified = await this.resolveSafeArchiveSource(basePath, f);
        if (verified) entries.push(verified);
      }
    } else {
      const filterByDs = Boolean(dataSourceKey && dataSourceKey !== ALL_DATASOURCES_KEY);
      const safeDs = filterByDs && dataSourceKey ? sanitizeDataSourceSegment(dataSourceKey) : '';

      const collectAll = async (dir: string, rel = ''): Promise<void> => {
        let items: fs.Dirent[];
        try {
          items = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const item of items) {
          const relName = rel ? `${rel}/${item.name}` : item.name;
          if (item.isDirectory()) {
            await collectAll(path.join(dir, item.name), relName);
          } else if (item.isFile() && !isProtectedSystemFile(item.name) && /\.(log|txt)$/i.test(item.name)) {
            if (filterByDs) {
              const matchDs =
                dataSourceKey === 'main'
                  ? !relName.startsWith('datasources/') || relName.startsWith('datasources/main/')
                  : relName.startsWith(`datasources/${safeDs}/`);
              if (!matchDs) continue;
            }
            const verified = await this.resolveSafeArchiveSource(basePath, relName);
            if (verified) entries.push(verified);
          }
        }
      };
      await collectAll(basePath);
    }

    if (entries.length === 0) {
      throw Object.assign(new Error('No valid log files available for archive'), { status: 400 });
    }

    return createTarGzStream(entries);
  }
}
