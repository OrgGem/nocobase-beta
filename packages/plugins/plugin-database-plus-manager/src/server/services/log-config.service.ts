// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import {
  ALL_DATASOURCES_KEY,
  DEFAULT_LOG_CONFIGS,
  DPM_LOG_COLLECTIONS,
  GLOBAL_CONFIG_SCOPE,
  LOG_CONFIG_KEYS,
} from '../constants/logs';
import { getActiveRequestTraceContext } from '../utils/request-context';

interface ConfigRowLike {
  id?: number | string;
  scope?: string;
  key?: string;
  value?: string;
  get?: (field: string) => unknown;
}

interface ConfigRepoLike {
  find: (options?: Record<string, unknown>) => Promise<ConfigRowLike[]>;
  findOne: (options: { filter: Record<string, unknown> }) => Promise<ConfigRowLike | null>;
  create: (options: { values: Record<string, unknown> }) => Promise<unknown>;
  createMany: (options: { records: Array<Record<string, unknown>> }) => Promise<unknown>;
  update: (options: { filterByTk: number | string; values: Record<string, unknown> }) => Promise<unknown>;
  destroy: (options: { filter: Record<string, unknown> }) => Promise<unknown>;
}

interface LoggerTransportLike {
  level?: string;
  silent?: boolean;
  logger?: unknown;
  errorLogger?: unknown;
}

interface LoggerInstanceLike {
  level?: string;
  silent?: boolean;
  transports?: LoggerTransportLike[];
  debug?: (payload: unknown) => void;
}

interface SequelizeWithLogging {
  options?: {
    logging?: boolean | ((...args: unknown[]) => void);
  };
}

function readRowField(row: ConfigRowLike, field: 'id' | 'scope' | 'key' | 'value'): unknown {
  if (typeof row.get === 'function') {
    return row.get(field);
  }
  return row[field];
}

function normalizeScope(dataSourceKey?: string): string {
  if (!dataSourceKey || dataSourceKey === ALL_DATASOURCES_KEY || dataSourceKey === GLOBAL_CONFIG_SCOPE) {
    return GLOBAL_CONFIG_SCOPE;
  }
  return dataSourceKey.trim() || GLOBAL_CONFIG_SCOPE;
}

function isMissingTableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /no such table|doesn't exist|does not exist|relation .* does not exist/i.test(msg);
}

export class LogConfigService {
  private app: Application;
  private cache = new Map<string, string>();
  private originalSequelizeLoggers = new WeakMap<object, (...args: unknown[]) => void>();
  private onScheduleChanged?: () => void;
  private syncSubscribed = false;

  constructor(app: Application) {
    this.app = app;
    this.registerClusterSync();
  }

  private registerClusterSync(): void {
    if (this.syncSubscribed) return;
    const syncMgr = (
      this.app as unknown as {
        syncMessageManager?: {
          subscribe?: (channel: string, handler: (msg: Record<string, unknown>) => Promise<void>) => void;
        };
      }
    ).syncMessageManager;
    if (typeof syncMgr?.subscribe === 'function') {
      this.syncSubscribed = true;
      syncMgr.subscribe('plugin-database-plus-manager:configs', async () => {
        await this.reloadFromDatabase();
      });
    }
  }

  private broadcastClusterSync(): void {
    const syncMgr = (
      this.app as unknown as {
        syncMessageManager?: {
          publish?: (channel: string, msg: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).syncMessageManager;
    if (typeof syncMgr?.publish === 'function') {
      syncMgr.publish('plugin-database-plus-manager:configs', { ts: Date.now() }).catch(() => undefined);
    }
  }

  public async reloadFromDatabase(): Promise<void> {
    try {
      const repo = this.getRepo();
      if (!repo) return;
      const records = await repo.find();
      this.cache.clear();
      for (const rec of records) {
        const scope = String(readRowField(rec, 'scope') || GLOBAL_CONFIG_SCOPE);
        const key = String(readRowField(rec, 'key') || '');
        const rawVal = readRowField(rec, 'value');
        const value = rawVal === null || rawVal === undefined ? '' : String(rawVal);
        if (!key) continue;
        this.cache.set(this.cacheKey(scope, key), value);
      }
      this.applyLogLevel(this.get(LOG_CONFIG_KEYS.LOGGER_LEVEL, 'info'));
      this.applyAllSqlLogging();
    } catch {
      // Ignore transient cluster sync refresh errors
    }
  }

  setScheduleChangeListener(listener: () => void): void {
    this.onScheduleChanged = listener;
  }

  private cacheKey(scope: string, key: string): string {
    return `${scope}::${key}`;
  }

  private getRepo(): ConfigRepoLike | null {
    try {
      const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.CONFIGS) as unknown as ConfigRepoLike | undefined;
      return repo && typeof repo.find === 'function' ? repo : null;
    } catch {
      return null;
    }
  }

  async init(): Promise<void> {
    try {
      const repo = this.getRepo();
      if (!repo) return;

      const records = await repo.find();
      const existingGlobalKeys = new Set<string>();

      for (const rec of records) {
        const scope = String(readRowField(rec, 'scope') || GLOBAL_CONFIG_SCOPE);
        const key = String(readRowField(rec, 'key') || '');
        const rawVal = readRowField(rec, 'value');
        const value = rawVal === null || rawVal === undefined ? '' : String(rawVal);
        if (!key) continue;
        this.cache.set(this.cacheKey(scope, key), value);
        if (scope === GLOBAL_CONFIG_SCOPE) {
          existingGlobalKeys.add(key);
        }
      }

      const toCreate: Array<{ scope: string; key: string; value: string; description: string }> = [];
      for (const [key, value] of Object.entries(DEFAULT_LOG_CONFIGS)) {
        if (!existingGlobalKeys.has(key)) {
          this.cache.set(this.cacheKey(GLOBAL_CONFIG_SCOPE, key), value);
          toCreate.push({
            scope: GLOBAL_CONFIG_SCOPE,
            key,
            value,
            description: `Default setting for ${key}`,
          });
        }
      }

      if (toCreate.length > 0 && typeof repo.createMany === 'function') {
        await repo.createMany({ records: toCreate });
      }

      this.applyLogLevel(this.get(LOG_CONFIG_KEYS.LOGGER_LEVEL, 'info'));
      this.applyAllSqlLogging();
    } catch (error: unknown) {
      if (isMissingTableError(error)) return;
      const msg = error instanceof Error ? error.message : String(error);
      this.app.logger?.warn?.(`[dpm-logs] Failed to initialize log configs: ${msg}`);
    }
  }

  get(key: string, defaultValue = '', dataSourceKey?: string): string {
    const scope = normalizeScope(dataSourceKey);
    if (scope !== GLOBAL_CONFIG_SCOPE) {
      const scopedVal = this.cache.get(this.cacheKey(scope, key));
      if (scopedVal !== undefined && scopedVal !== '') {
        return scopedVal;
      }
    }
    const globalVal = this.cache.get(this.cacheKey(GLOBAL_CONFIG_SCOPE, key));
    if (globalVal !== undefined) {
      return globalVal;
    }
    const builtInDefault = (DEFAULT_LOG_CONFIGS as Record<string, string | undefined>)[key];
    return builtInDefault ?? defaultValue;
  }

  hasScopedOverride(key: string, dataSourceKey?: string): boolean {
    const scope = normalizeScope(dataSourceKey);
    if (scope === GLOBAL_CONFIG_SCOPE) return false;
    return this.cache.has(this.cacheKey(scope, key));
  }

  getBoolean(key: string, defaultValue = false, dataSourceKey?: string): boolean {
    const fallback =
      (DEFAULT_LOG_CONFIGS as Record<string, string | undefined>)[key] ?? (defaultValue ? 'true' : 'false');
    const val = this.get(key, fallback, dataSourceKey).toLowerCase();
    return val === 'true' || val === '1';
  }

  getNumber(key: string, defaultValue = 0, dataSourceKey?: string): number {
    const builtIn = (DEFAULT_LOG_CONFIGS as Record<string, string | undefined>)[key];
    const fallback = builtIn !== undefined ? Number(builtIn) : defaultValue;
    const raw = this.get(key, String(fallback), dataSourceKey);
    if (raw === '') return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  getJson<T>(key: string, defaultValue: T, dataSourceKey?: string): T {
    try {
      const raw = this.get(key, '', dataSourceKey);
      if (!raw) return defaultValue;
      return JSON.parse(raw) as T;
    } catch {
      return defaultValue;
    }
  }

  async set(key: string, value: string, dataSourceKey?: string, description?: string): Promise<void> {
    const scope = normalizeScope(dataSourceKey);
    this.cache.set(this.cacheKey(scope, key), value);

    const repo = this.getRepo();
    if (repo) {
      try {
        const existing = await repo.findOne({ filter: { scope, key } });
        const existingId = existing ? (readRowField(existing, 'id') as number | string | undefined) : undefined;
        if (existing && existingId !== undefined) {
          await repo.update({
            filterByTk: existingId,
            values: { value, ...(description ? { description } : {}) },
          });
        } else {
          await repo.create({
            values: { scope, key, value, description: description || '' },
          });
        }
      } catch (error: unknown) {
        if (!isMissingTableError(error)) {
          const msg = error instanceof Error ? error.message : String(error);
          this.app.logger?.warn?.(`[dpm-logs] Persist config ${scope}:${key} failed: ${msg}`);
        }
      }
    }

    if (key === LOG_CONFIG_KEYS.LOGGER_LEVEL && scope === GLOBAL_CONFIG_SCOPE) {
      this.applyLogLevel(value);
    } else if (key === LOG_CONFIG_KEYS.SQL_LOGGING) {
      this.applyAllSqlLogging();
    } else if (key === LOG_CONFIG_KEYS.AUTO_CLEAN_ENABLED || key === LOG_CONFIG_KEYS.AUTO_CLEAN_INTERVAL_MINUTES) {
      this.onScheduleChanged?.();
    }
  }

  async resetScopedOverrides(dataSourceKey: string): Promise<void> {
    const scope = normalizeScope(dataSourceKey);
    if (scope === GLOBAL_CONFIG_SCOPE) return;

    for (const fullKey of [...this.cache.keys()]) {
      if (fullKey.startsWith(`${scope}::`)) {
        this.cache.delete(fullKey);
      }
    }

    const repo = this.getRepo();
    if (repo) {
      try {
        await repo.destroy({ filter: { scope } });
      } catch {
        // Ignore cleanup failure when table is unavailable
      }
    }
    this.applyAllSqlLogging();
    this.broadcastClusterSync();
  }

  getAll(dataSourceKey?: string): {
    effective: Record<string, string>;
    overrides: Record<string, string>;
    scope: string;
  } {
    const scope = normalizeScope(dataSourceKey);
    const effective: Record<string, string> = {};
    const overrides: Record<string, string> = {};

    for (const [key, defVal] of Object.entries(DEFAULT_LOG_CONFIGS)) {
      effective[key] = this.get(key, defVal, scope);
      if (scope !== GLOBAL_CONFIG_SCOPE) {
        const overrideVal = this.cache.get(this.cacheKey(scope, key));
        if (overrideVal !== undefined) {
          overrides[key] = overrideVal;
        }
      }
    }

    return { effective, overrides, scope };
  }

  async updateAll(values: Record<string, unknown>, dataSourceKey?: string): Promise<void> {
    for (const [key, val] of Object.entries(values)) {
      if (val === undefined) continue;
      const strVal = typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val);
      await this.set(key, strVal, dataSourceKey);
    }
    this.broadcastClusterSync();
  }

  public applyLogLevel(level: string): void {
    const normalized = level.trim().toLowerCase();
    if (!['trace', 'debug', 'info', 'warn', 'error'].includes(normalized)) return;

    const visited = new Set<object>();
    const appRecord = this.app as unknown as Record<string, unknown>;
    const targets = [
      this.app.logger,
      appRecord._logger,
      appRecord.log,
      appRecord.requestLogger,
      appRecord._sqlLogger,
      appRecord.sqlLogger,
    ];

    for (const target of targets) {
      if (target && typeof target === 'object') {
        this.updateLoggerRecursively(target as LoggerInstanceLike, normalized, visited);
      }
    }
  }

  private updateLoggerRecursively(logger: LoggerInstanceLike, level: string, visited: Set<object>): void {
    if (!logger || typeof logger !== 'object' || visited.has(logger)) {
      return;
    }
    visited.add(logger);

    try {
      if ('level' in logger) {
        logger.level = level;
      }
    } catch {
      // Ignore read-only level descriptors on proxy wrappers
    }

    let transports: LoggerTransportLike[] | undefined;
    try {
      transports = Array.isArray(logger.transports) ? logger.transports : undefined;
    } catch {
      transports = undefined;
    }

    if (transports) {
      for (const transport of transports) {
        if (!transport || typeof transport !== 'object') continue;
        try {
          transport.level = level;
        } catch {
          // Ignore transport read-only level
        }
        if (transport.logger && typeof transport.logger === 'object') {
          this.updateLoggerRecursively(transport.logger as LoggerInstanceLike, level, visited);
        }
        if (transport.errorLogger && typeof transport.errorLogger === 'object') {
          // Keep system_error transport pinned at 'error' so non-error lines do not leak into system_error.log
          const errLogger = transport.errorLogger as LoggerInstanceLike;
          visited.add(errLogger);
        }
      }
    }

    try {
      const proto = Object.getPrototypeOf(logger) as Record<string, unknown> | null;
      if (
        proto &&
        proto !== Object.prototype &&
        proto !== Function.prototype &&
        !(proto.constructor && proto.constructor.prototype === proto) &&
        !visited.has(proto) &&
        ('transports' in proto || 'level' in proto)
      ) {
        this.updateLoggerRecursively(proto as LoggerInstanceLike, level, visited);
      }
    } catch {
      // Ignore prototype inspection errors
    }
  }

  public applyAllSqlLogging(): void {
    try {
      const mainEnabled = this.getBoolean(LOG_CONFIG_KEYS.SQL_LOGGING, true, 'main');
      const appRecord = this.app as unknown as Record<string, unknown>;
      const sqlLoggers = [appRecord._sqlLogger, appRecord.sqlLogger].filter((item): item is LoggerInstanceLike =>
        Boolean(item && typeof item === 'object'),
      );

      for (const sqlLogger of sqlLoggers) {
        sqlLogger.silent = !mainEnabled;
        if (Array.isArray(sqlLogger.transports)) {
          for (const transport of sqlLogger.transports) {
            if (transport && typeof transport === 'object') {
              transport.silent = !mainEnabled;
            }
          }
        }
      }

      const mainSequelize = this.app.db?.sequelize as unknown as SequelizeWithLogging | undefined;
      if (mainSequelize) {
        this.toggleSequelizeLogging(mainSequelize, this.app.db?.options, mainEnabled, 'main');
      }

      const dataSources = this.app.dataSourceManager?.dataSources;
      if (dataSources instanceof Map) {
        for (const [dsKey, ds] of dataSources.entries()) {
          const dsDb = (
            ds as {
              collectionManager?: { db?: { sequelize?: SequelizeWithLogging; options?: Record<string, unknown> } };
            }
          )?.collectionManager?.db;
          if (dsDb?.sequelize) {
            const dsEnabled = this.getBoolean(LOG_CONFIG_KEYS.SQL_LOGGING, true, dsKey);
            this.toggleSequelizeLogging(dsDb.sequelize, dsDb.options, dsEnabled, dsKey);
          }
        }
      }
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.app.logger?.warn?.(`[dpm-logs] Failed to toggle SQL logging: ${msg}`);
    }
  }

  private toggleSequelizeLogging(
    sequelize: SequelizeWithLogging,
    dbOptions: { logging?: unknown } | undefined,
    enabled: boolean,
    dataSourceKey: string,
  ): void {
    if (!sequelize.options) return;
    if (typeof sequelize.options.logging === 'function' && !this.originalSequelizeLoggers.has(sequelize)) {
      this.originalSequelizeLoggers.set(sequelize, sequelize.options.logging);
    }

    if (!enabled) {
      sequelize.options.logging = false;
      if (dbOptions) {
        dbOptions.logging = false;
      }
      return;
    }

    const saved = this.originalSequelizeLoggers.get(sequelize);
    const fn = saved ?? this.createFallbackSqlCallback(dataSourceKey);
    sequelize.options.logging = fn;
    if (dbOptions) {
      dbOptions.logging = fn;
    }
  }

  private createFallbackSqlCallback(dataSourceKey: string): (...args: unknown[]) => void {
    return (...args: unknown[]) => {
      const rawMsg = args[0];
      let msg =
        typeof rawMsg === 'string'
          ? rawMsg
              .replace(/[\r\n]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
          : String(rawMsg ?? '');
      if (msg.length > 2000) {
        msg = `${msg.slice(0, 2000)}...`;
      }
      const traceCtx = getActiveRequestTraceContext();
      const payload: Record<string, unknown> = {
        message: msg,
        app: this.app.name,
        dataSourceKey,
        reqId: traceCtx?.reqId,
      };
      if (typeof args[1] === 'number') {
        payload.executeTime = args[1];
      }
      const appRecord = this.app as unknown as Record<string, unknown>;
      const sqlLogger = (appRecord._sqlLogger || appRecord.sqlLogger) as LoggerInstanceLike | undefined;
      sqlLogger?.debug?.(payload);
    };
  }
}
