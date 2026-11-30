// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import { ALERT_RULE_TYPES, DPM_LOG_COLLECTIONS, INTERNAL_TABLE_PATTERN, LOG_CONFIG_KEYS } from '../constants/logs';
import type { AlertTriggerPort } from '../services/alert.service';
import type { LogConfigService } from '../services/log-config.service';
import type { LogReaderService } from '../services/log-reader.service';
import { isSqlDatabase, type CollectionManagerLike, type DataSourceEntryLike } from '../utils/datasource';
import { getActiveRequestTraceContext, isInternalLogWrite, runInternalLogWrite } from '../utils/request-context';

const QUERY_TIMED_FLAG = Symbol('dpmQueryTimed');
const SEQUELIZE_HOOKED_FLAG = Symbol('dpmSequelizeHooked');
const REPO_WRAPPED_FLAG = Symbol('dpmRepoWrapped');
const NON_DATA_SQL_PATTERN =
  /^(BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|SAVEPOINT|RELEASE\s+SAVEPOINT|PRAGMA\b|SET\s+)/i;

export interface SlowQueryMemoryEntry {
  reqId?: string;
  dataSourceKey: string;
  dialect: string;
  collectionName?: string;
  sqlText: string;
  sqlFingerprint: string;
  durationMs: number;
  thresholdMs: number;
  username?: string;
  path?: string;
  createdAt: string;
}

interface SequelizeHookable {
  [SEQUELIZE_HOOKED_FLAG]?: boolean;
  getDialect?: () => string;
  addHook?: (name: string, fn: (options: unknown, query?: unknown) => void) => void;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

export function normalizeSqlFingerprint(sql: string): string {
  return sql
    .replace(/'(?:''|[^'])*'/g, '?')
    .replace(/\b\d+(?:\.\d+)?\b/g, '?')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function extractSqlText(options: unknown, query: unknown): { sqlText: string; collectionName?: string } {
  const optRec = isRecord(options) ? options : {};
  const queryRec = isRecord(query) ? query : {};
  const modelRec = isRecord(optRec.model) ? optRec.model : undefined;
  const collectionName = typeof modelRec?.name === 'string' ? modelRec.name : undefined;

  const candidates = [
    optRec.sql,
    queryRec.sql,
    queryRec.query,
    typeof query === 'string' ? query : undefined,
    optRec.query,
    optRec.originalQuery,
    optRec.raw,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return { sqlText: candidate.replace(/\s+/g, ' ').trim(), collectionName };
    }
  }

  if (typeof optRec.type === 'string' && collectionName) {
    return { sqlText: `${optRec.type} ${collectionName}`, collectionName };
  }
  return { sqlText: 'SQL Query', collectionName };
}

export class SlowQueryMonitor {
  private app: Application;
  private configService: LogConfigService;
  private readerService: LogReaderService;
  private alertService?: AlertTriggerPort;
  private recentBuffer: SlowQueryMemoryEntry[] = [];
  private persistChain: Promise<void> = Promise.resolve();
  private pendingWrites = 0;
  private stopped = false;

  constructor(
    app: Application,
    configService: LogConfigService,
    readerService: LogReaderService,
    alertService?: AlertTriggerPort,
  ) {
    this.app = app;
    this.configService = configService;
    this.readerService = readerService;
    this.alertService = alertService;
  }

  setAlertService(alertService: AlertTriggerPort): void {
    this.alertService = alertService;
  }

  getRecentSlowQueries(dataSourceKey?: string, limit = 20): SlowQueryMemoryEntry[] {
    const filtered =
      !dataSourceKey || dataSourceKey === '__all__'
        ? this.recentBuffer
        : this.recentBuffer.filter((item) => item.dataSourceKey === dataSourceKey);
    return filtered.slice(0, limit);
  }

  install(): void {
    const mainSequelize = this.app.db?.sequelize as unknown as SequelizeHookable | undefined;
    if (mainSequelize) {
      this.attachSequelizeHooks('main', mainSequelize);
    }

    const manager = this.app.dataSourceManager;
    if (manager && typeof manager.afterAddDataSource === 'function') {
      manager.afterAddDataSource((ds) => {
        const entry = ds as unknown as DataSourceEntryLike;
        const dsKey = entry.name || 'external';
        const dbCandidate = entry.collectionManager?.db;
        if (isSqlDatabase(dbCandidate)) {
          this.attachSequelizeHooks(dsKey, dbCandidate.sequelize as unknown as SequelizeHookable);
        } else if (entry.collectionManager) {
          this.attachNonSqlCollectionInstrumentation(dsKey, entry.collectionManager);
        }
      });
    }
  }

  private attachSequelizeHooks(dataSourceKey: string, sequelize: SequelizeHookable): void {
    if (!sequelize || typeof sequelize.addHook !== 'function' || sequelize[SEQUELIZE_HOOKED_FLAG]) {
      return;
    }
    sequelize[SEQUELIZE_HOOKED_FLAG] = true;

    const dialect = typeof sequelize.getDialect === 'function' ? sequelize.getDialect() : 'sql';
    const queryStartTimes = new WeakMap<object, number>();

    sequelize.addHook('beforeQuery', (options: unknown) => {
      if (this.stopped || isInternalLogWrite()) return;
      if (isRecord(options)) {
        queryStartTimes.set(options, Date.now());
      }
    });

    sequelize.addHook('afterQuery', (options: unknown, query: unknown) => {
      if (this.stopped || isInternalLogWrite() || !isRecord(options)) return;
      const marked = options as Record<symbol, unknown>;
      if (marked[QUERY_TIMED_FLAG]) return;

      const startTime = queryStartTimes.get(options);
      if (!startTime) return;
      queryStartTimes.delete(options);
      marked[QUERY_TIMED_FLAG] = true;

      const durationMs = Date.now() - startTime;
      const { sqlText, collectionName } = extractSqlText(options, query);
      if (
        !sqlText ||
        sqlText === 'SQL Query' ||
        NON_DATA_SQL_PATTERN.test(sqlText) ||
        INTERNAL_TABLE_PATTERN.test(sqlText) ||
        (collectionName && INTERNAL_TABLE_PATTERN.test(collectionName))
      ) {
        return;
      }

      const traceCtx = getActiveRequestTraceContext();
      if (dataSourceKey !== 'main' && this.configService.getBoolean(LOG_CONFIG_KEYS.SQL_LOGGING, true, dataSourceKey)) {
        const timestamp = new Date().toISOString();
        const reqTag = traceCtx?.reqId ? ` reqId=${traceCtx.reqId}` : '';
        const userTag = traceCtx?.username ? ` username=${traceCtx.username}` : '';
        const logLine = `${timestamp} [debug] [${dataSourceKey}:${dialect}]${reqTag}${userTag} cost=${durationMs}ms sql=${sqlText.slice(
          0,
          2000,
        )}`;
        this.readerService.appendDataSourceLog(dataSourceKey, 'sql', logLine).catch(() => undefined);
      }

      if (!this.configService.getBoolean(LOG_CONFIG_KEYS.SLOW_QUERY_ENABLED, true, dataSourceKey)) {
        return;
      }

      const thresholdMs = this.configService.getNumber(LOG_CONFIG_KEYS.SLOW_QUERY_THRESHOLD_MS, 500, dataSourceKey);
      if (durationMs < thresholdMs) {
        return;
      }

      this.recordSlowExecution({
        reqId: traceCtx?.reqId,
        dataSourceKey,
        dialect,
        collectionName: collectionName || traceCtx?.collectionName,
        sqlText,
        durationMs,
        thresholdMs,
        username: traceCtx?.username,
        path: traceCtx?.path,
      });
    });
  }

  private attachNonSqlCollectionInstrumentation(dataSourceKey: string, cm: CollectionManagerLike): void {
    if (typeof cm.getRepository !== 'function') return;
    const origGetRepository = cm.getRepository.bind(cm);
    cm.getRepository = (name: string) => {
      const repo = origGetRepository(name);
      if (isRecord(repo) && !(repo as Record<symbol, unknown>)[REPO_WRAPPED_FLAG]) {
        (repo as Record<symbol, unknown>)[REPO_WRAPPED_FLAG] = true;
        for (const method of ['find', 'findOne', 'count', 'findAndCount', 'query']) {
          const fn = repo[method];
          if (typeof fn === 'function') {
            repo[method] = async (...args: unknown[]) => {
              const start = Date.now();
              try {
                return await (fn as (...a: unknown[]) => Promise<unknown>).apply(repo, args);
              } finally {
                const durationMs = Date.now() - start;
                this.observeNonSqlCall(dataSourceKey, name, method, args[0], durationMs);
              }
            };
          }
        }
      }
      return repo;
    };
  }

  private observeNonSqlCall(
    dataSourceKey: string,
    collectionName: string,
    method: string,
    rawOptions: unknown,
    durationMs: number,
  ): void {
    const traceCtx = getActiveRequestTraceContext();
    const filterPreview =
      isRecord(rawOptions) && isRecord(rawOptions.filter) ? JSON.stringify(rawOptions.filter).slice(0, 400) : '{}';
    const statement = `${collectionName}.${method}(filter=${filterPreview})`;

    if (this.configService.getBoolean(LOG_CONFIG_KEYS.SQL_LOGGING, true, dataSourceKey)) {
      const reqTag = traceCtx?.reqId ? ` reqId=${traceCtx.reqId}` : '';
      const logLine = `${new Date().toISOString()} [debug] [${dataSourceKey}]${reqTag} cost=${durationMs}ms op=${statement}`;
      this.readerService.appendDataSourceLog(dataSourceKey, 'sql', logLine).catch(() => undefined);
    }

    if (!this.configService.getBoolean(LOG_CONFIG_KEYS.SLOW_QUERY_ENABLED, true, dataSourceKey)) {
      return;
    }
    const thresholdMs = this.configService.getNumber(LOG_CONFIG_KEYS.SLOW_QUERY_THRESHOLD_MS, 500, dataSourceKey);
    if (durationMs < thresholdMs) return;

    this.recordSlowExecution({
      reqId: traceCtx?.reqId,
      dataSourceKey,
      dialect: 'non-sql',
      collectionName,
      sqlText: statement,
      durationMs,
      thresholdMs,
      username: traceCtx?.username,
      path: traceCtx?.path,
    });
  }

  public recordSlowExecution(input: {
    reqId?: string;
    dataSourceKey: string;
    dialect: string;
    collectionName?: string;
    sqlText: string;
    durationMs: number;
    thresholdMs: number;
    username?: string;
    path?: string;
  }): void {
    const entry: SlowQueryMemoryEntry = {
      reqId: input.reqId,
      dataSourceKey: input.dataSourceKey,
      dialect: input.dialect,
      collectionName: input.collectionName,
      sqlText: input.sqlText.slice(0, 4000),
      sqlFingerprint: normalizeSqlFingerprint(input.sqlText),
      durationMs: input.durationMs,
      thresholdMs: input.thresholdMs,
      username: input.username,
      path: input.path,
      createdAt: new Date().toISOString(),
    };

    this.recentBuffer.unshift(entry);
    if (this.recentBuffer.length > 100) {
      this.recentBuffer.pop();
    }

    if (!this.stopped && this.pendingWrites < 50) {
      const values = {
        reqId: entry.reqId || null,
        dataSourceKey: entry.dataSourceKey,
        dialect: entry.dialect,
        collectionName: entry.collectionName || null,
        sqlText: entry.sqlText,
        sqlFingerprint: entry.sqlFingerprint,
        durationMs: entry.durationMs,
        thresholdMs: entry.thresholdMs,
        username: entry.username || null,
        path: entry.path || null,
      };
      this.pendingWrites += 1;
      this.persistChain = this.persistChain
        .then(async () => {
          if (this.stopped) return;
          await runInternalLogWrite(async () => {
            const col = this.app.db?.getCollection?.(DPM_LOG_COLLECTIONS.SLOW_QUERIES) as
              | { model?: { create?: (vals: Record<string, unknown>, opts: { hooks: boolean }) => Promise<unknown> } }
              | undefined;
            if (col?.model && typeof col.model.create === 'function') {
              await col.model.create(values, { hooks: false });
              return;
            }
            const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.SLOW_QUERIES) as
              | { create?: (opts: { values: Record<string, unknown>; hooks?: boolean }) => Promise<unknown> }
              | undefined;
            if (repo && typeof repo.create === 'function') {
              await repo.create({ values, hooks: false });
            }
          });
        })
        .catch(() => undefined)
        .then(() => {
          this.pendingWrites = Math.max(0, this.pendingWrites - 1);
        });
    }

    this.alertService
      ?.checkAndTrigger(ALERT_RULE_TYPES.SLOW_SQL, {
        dataSourceKey: entry.dataSourceKey,
        title: `[Slow Query: ${entry.dataSourceKey}] ${entry.durationMs}ms (threshold ${entry.thresholdMs}ms)`,
        message: `Execution took ${entry.durationMs}ms on data source "${entry.dataSourceKey}"`,
        sql: entry.sqlText,
        durationMs: entry.durationMs,
        path: entry.path,
        user: entry.username,
      })
      .catch(() => undefined);
  }

  public async flush(): Promise<void> {
    await this.persistChain;
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    await this.persistChain;
  }
}
