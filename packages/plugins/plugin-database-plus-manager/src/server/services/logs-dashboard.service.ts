// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import { QueryTypes } from 'sequelize';
import { ALL_DATASOURCES_KEY, DPM_LOG_COLLECTIONS } from '../constants/logs';
import type { SlowQueryMonitor } from '../middlewares/slow-query';
import { formatBytes, type LogReaderService } from './log-reader.service';

const DAY_MS = 24 * 60 * 60 * 1000;

interface RowLike {
  get?: (field: string) => unknown;
  [key: string]: unknown;
}

function readField(row: RowLike, key: string): unknown {
  return typeof row.get === 'function' ? row.get(key) : row[key];
}

function quoteIdent(dialect: string, name: string): string {
  return dialect === 'mysql' || dialect === 'mariadb' ? `\`${name}\`` : `"${name}"`;
}

export class LogsDashboardService {
  private app: Application;
  private readerService: LogReaderService;
  private slowQueryMonitor: SlowQueryMonitor;

  constructor(app: Application, readerService: LogReaderService, slowQueryMonitor: SlowQueryMonitor) {
    this.app = app;
    this.readerService = readerService;
    this.slowQueryMonitor = slowQueryMonitor;
  }

  private resolveSafeTableName(collectionName: string): string | null {
    const col = this.app.db?.getCollection?.(collectionName) as
      | { model?: { tableName?: string }; tableName?: () => string }
      | undefined;
    const raw =
      (typeof col?.tableName === 'function' ? col.tableName() : undefined) || col?.model?.tableName || collectionName;
    return /^[A-Za-z0-9_$]+$/.test(raw) ? raw : null;
  }

  async getOverview(dataSourceKey?: string) {
    const filterByDs = Boolean(dataSourceKey && dataSourceKey !== ALL_DATASOURCES_KEY);
    const files = await this.readerService.listFiles(dataSourceKey, false);
    const totalSizeBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const weekStart = new Date(startOfToday.getTime() - 6 * DAY_MS);
    const dialect = this.app.db?.sequelize?.getDialect?.() || 'postgres';

    let totalAuditCount = 0;
    let todayAuditCount = 0;
    let todayErrorCount = 0;
    let todayAlertCount = 0;
    let todaySlowCount = 0;
    const trendDays: Array<{ date: string; requests: number; errors: number; audits: number }> = [];
    let topUsers: Array<{ username: string; count: number }> = [];
    let topCollections: Array<{ collection: string; dataSourceKey: string; count: number }> = [];

    const auditTable = this.resolveSafeTableName(DPM_LOG_COLLECTIONS.AUDIT_LOGS);
    const sequelize = this.app.db?.sequelize;

    const auditRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AUDIT_LOGS) as
      | { count?: (opts?: Record<string, unknown>) => Promise<number> }
      | undefined;
    if (auditRepo?.count) {
      try {
        const baseFilter = filterByDs ? { dataSourceKey } : {};
        totalAuditCount = await auditRepo.count({ filter: baseFilter });
        todayAuditCount = await auditRepo.count({ filter: { ...baseFilter, createdAt: { $gte: startOfToday } } });
        todayErrorCount = await auditRepo.count({
          filter: { ...baseFilter, createdAt: { $gte: startOfToday }, statusCode: { $gte: 400 } },
        });
      } catch {
        // Ignore count fallback errors when table is not synced yet
      }
    }

    let sqlAggSucceeded = false;
    if (sequelize && auditTable) {
      try {
        const q = (col: string) => quoteIdent(dialect, col);
        const dsWhere = filterByDs ? ` AND ${q('dataSourceKey')} = :dsKey` : '';
        const replacements: Record<string, unknown> = {
          weekStart,
          ...(filterByDs ? { dsKey: dataSourceKey } : {}),
        };

        const trendRows = (await sequelize.query(
          `SELECT ${q('createdAt')} AS t, ${q('statusCode')} AS s
           FROM ${q(auditTable)}
           WHERE ${q('createdAt')} >= :weekStart${dsWhere}
           ORDER BY ${q('createdAt')} ASC`,
          { replacements, type: QueryTypes.SELECT },
        )) as Array<{ t?: string | Date; s?: number }>;

        const buckets = new Map<number, { requests: number; errors: number }>();
        for (let i = 6; i >= 0; i -= 1) {
          buckets.set(startOfToday.getTime() - i * DAY_MS, { requests: 0, errors: 0 });
        }
        for (const row of trendRows) {
          const ts = row.t ? new Date(row.t).getTime() : NaN;
          if (!Number.isFinite(ts)) continue;
          const dayStart = new Date(ts);
          dayStart.setHours(0, 0, 0, 0);
          const bucket = buckets.get(dayStart.getTime());
          if (!bucket) continue;
          bucket.requests += 1;
          if (Number(row.s) >= 400) bucket.errors += 1;
        }
        for (const [dayTs, stat] of buckets.entries()) {
          const d = new Date(dayTs);
          trendDays.push({
            date: `${d.getMonth() + 1}/${d.getDate()}`,
            requests: stat.requests,
            errors: stat.errors,
            audits: stat.requests,
          });
        }

        const userRows = (await sequelize.query(
          `SELECT ${q('userUsername')} AS name, COUNT(*) AS c
           FROM ${q(auditTable)}
           WHERE ${q('createdAt')} >= :weekStart AND ${q('userUsername')} IS NOT NULL${dsWhere}
           GROUP BY ${q('userUsername')}
           ORDER BY c DESC LIMIT 5`,
          { replacements, type: QueryTypes.SELECT },
        )) as Array<{ name?: string; c?: number }>;

        topUsers = userRows.map((r) => ({ username: String(r.name || 'Anonymous'), count: Number(r.c || 0) }));

        const colRows = (await sequelize.query(
          `SELECT ${q('collectionName')} AS name, ${q('dataSourceKey')} AS ds, COUNT(*) AS c
           FROM ${q(auditTable)}
           WHERE ${q('createdAt')} >= :weekStart AND ${q('collectionName')} IS NOT NULL AND ${q(
             'collectionName',
           )} <> ''${dsWhere}
           GROUP BY ${q('collectionName')}, ${q('dataSourceKey')}
           ORDER BY c DESC LIMIT 5`,
          { replacements, type: QueryTypes.SELECT },
        )) as Array<{ name?: string; ds?: string; c?: number }>;

        topCollections = colRows.map((r) => ({
          collection: String(r.name || ''),
          dataSourceKey: String(r.ds || 'main'),
          count: Number(r.c || 0),
        }));

        sqlAggSucceeded = true;
      } catch {
        sqlAggSucceeded = false;
      }
    }

    if (!sqlAggSucceeded && trendDays.length === 0) {
      for (let i = 6; i >= 0; i -= 1) {
        const d = new Date(startOfToday.getTime() - i * DAY_MS);
        trendDays.push({ date: `${d.getMonth() + 1}/${d.getDate()}`, requests: 0, errors: 0, audits: 0 });
      }
    }

    try {
      const alertRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.ALERT_LOGS) as
        | { count?: (opts?: Record<string, unknown>) => Promise<number> }
        | undefined;
      if (alertRepo?.count) {
        todayAlertCount = await alertRepo.count({
          filter: {
            ...(filterByDs ? { dataSourceKey } : {}),
            createdAt: { $gte: startOfToday },
          },
        });
      }
    } catch {
      todayAlertCount = 0;
    }

    let topSlowQueries = this.slowQueryMonitor.getRecentSlowQueries(dataSourceKey, 10);
    try {
      const slowRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.SLOW_QUERIES) as
        | {
            count?: (opts?: Record<string, unknown>) => Promise<number>;
            find?: (opts?: Record<string, unknown>) => Promise<RowLike[]>;
          }
        | undefined;
      if (slowRepo?.count) {
        todaySlowCount = await slowRepo.count({
          filter: {
            ...(filterByDs ? { dataSourceKey } : {}),
            createdAt: { $gte: startOfToday },
          },
        });
      }
      if (slowRepo?.find) {
        const persisted = await slowRepo.find({
          ...(filterByDs ? { filter: { dataSourceKey } } : {}),
          sort: ['-durationMs', '-createdAt'],
          limit: 10,
        });
        if (persisted.length > 0) {
          topSlowQueries = persisted.map((row) => ({
            reqId: String(readField(row, 'reqId') || ''),
            dataSourceKey: String(readField(row, 'dataSourceKey') || 'main'),
            dialect: String(readField(row, 'dialect') || 'sql'),
            collectionName: String(readField(row, 'collectionName') || ''),
            sqlText: String(readField(row, 'sqlText') || ''),
            sqlFingerprint: String(readField(row, 'sqlFingerprint') || ''),
            durationMs: Number(readField(row, 'durationMs') || 0),
            thresholdMs: Number(readField(row, 'thresholdMs') || 500),
            username: String(readField(row, 'username') || ''),
            path: String(readField(row, 'path') || ''),
            createdAt: String(readField(row, 'createdAt') || ''),
          }));
        }
      }
    } catch {
      // Fall back to in-memory slow queries
    }

    const categoryMap: Record<string, number> = {};
    for (const file of files) {
      categoryMap[file.category] = (categoryMap[file.category] || 0) + file.sizeBytes;
    }
    const categoryStats = Object.entries(categoryMap).map(([name, value]) => ({
      name,
      value,
      formatted: formatBytes(value),
    }));

    return {
      dataSourceKey: dataSourceKey || ALL_DATASOURCES_KEY,
      summary: {
        totalLogFiles: files.length,
        totalDiskBytes: totalSizeBytes,
        totalDiskFormatted: formatBytes(totalSizeBytes),
        todayAuditCount,
        todayErrorCount,
        todayAlertCount,
        todaySlowCount,
        totalAuditCount,
      },
      trend: trendDays,
      categoryStats,
      topSlowQueries,
      topUsers,
      topCollections,
    };
  }
}
