// SPDX-License-Identifier: Apache-2.0

import crypto from 'node:crypto';
import type { Application } from '@nocobase/server';
import { ALERT_RULE_TYPES, DPM_LOG_COLLECTIONS, LOG_CONFIG_KEYS } from '../constants/logs';
import type { AlertTriggerPort } from '../services/alert.service';
import type { LogConfigService } from '../services/log-config.service';
import type { LogReaderService } from '../services/log-reader.service';
import { requestTraceStorage, runInternalLogWrite } from '../utils/request-context';

const AUDIT_HANDLED_FLAG = Symbol('dpmAuditHandled');
const MAX_NORMALIZE_DEPTH = 8;

const EXCLUDED_COLLECTIONS = new Set<string>([
  DPM_LOG_COLLECTIONS.CONFIGS,
  DPM_LOG_COLLECTIONS.AUDIT_LOGS,
  DPM_LOG_COLLECTIONS.SLOW_QUERIES,
  DPM_LOG_COLLECTIONS.ALERT_RULES,
  DPM_LOG_COLLECTIONS.ALERT_LOGS,
  DPM_LOG_COLLECTIONS.AI_RECORDS,
  DPM_LOG_COLLECTIONS.BACKUPS,
  'databasePlusManagerSettings',
  'databasePlusManager',
  'appObservabilityBuckets',
  'appObservabilitySettings',
  'appObservabilityAlerts',
  'pm',
  'applicationPlugins',
  'app',
  'migrations',
  'uiSchemas',
  'uiSchemaTemplates',
  'desktopRoutes',
  'themeConfig',
]);

const AUDITED_ACTIONS = new Set<string>([
  'create',
  'update',
  'destroy',
  'set',
  'add',
  'remove',
  'toggle',
  'batchCreate',
  'batchUpdate',
  'batchDestroy',
  'firstOrCreate',
  'updateOrCreate',
]);

const SELF_AUDITED_DPM_ACTIONS = new Set<string>([
  'saveSettings',
  'addIndex',
  'removeIndex',
  'logsClearFile',
  'logsDeleteFile',
  'logsUpdateConfigs',
  'logsClean',
  'logsCleanBatch',
  'logsCleanTable',
  'logsTestAlert',
  'logsSyncExternalStorage',
  'logsDeleteBackup',
  'logsRestoreBackup',
]);

const SENSITIVE_KEY_FRAGMENTS = [
  'password',
  'passwd',
  'secret',
  'token',
  'privatekey',
  'authorization',
  'credential',
  'apikey',
  'accesskey',
];

interface AuditActionContext {
  [AUDIT_HANDLED_FLAG]?: boolean;
  reqId?: string;
  method?: string;
  path?: string;
  status?: number;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  res?: { getHeader?: (name: string) => unknown };
  params?: Record<string, unknown>;
  body?: unknown;
  state?: {
    reqId?: string;
    dataSourceKey?: string;
    currentUser?: {
      id?: number | string;
      username?: string;
      nickname?: string;
      email?: string;
    };
  };
  dataSource?: {
    name?: string;
    collectionManager?: {
      getCollection?: (name: string) => unknown;
      getRepository?: (name: string, sourceId?: unknown) => unknown;
    };
  };
  db?: {
    getCollection?: (name: string) => unknown;
    getRepository?: (name: string, sourceId?: unknown) => unknown;
  };
  action?: {
    resourceName?: string;
    collectionName?: string;
    actionName?: string;
    sourceId?: unknown;
    params?: {
      filterByTk?: unknown;
      filter?: unknown;
      values?: unknown;
      dataSource?: unknown;
      [key: string]: unknown;
    };
  };
  get?: (header: string) => string | undefined;
}

interface ReadableRepoLike {
  findOne?: (opts: Record<string, unknown>) => Promise<unknown>;
}

interface CollectionWithFieldsLike {
  getField?: (name: string) => { type?: string } | undefined;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!isRecord(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function isStreamLike(val: unknown): boolean {
  if (!isRecord(val)) return false;
  if (typeof val.pipe === 'function' && typeof val.on === 'function') return true;
  if (typeof val.getReader === 'function' || typeof val.pipeTo === 'function') return true;
  return Buffer.isBuffer(val);
}

export function isSensitiveKey(key: string): boolean {
  const normalized = String(key)
    .toLowerCase()
    .replace(/[\s_-]/g, '');
  return SENSITIVE_KEY_FRAGMENTS.some((frag) => normalized.includes(frag));
}

export function normalizeModelData(data: unknown, isRoot = true, depth = 0, seen?: WeakSet<object>): unknown {
  if (data === null || data === undefined) return null;
  if (depth > MAX_NORMALIZE_DEPTH) return '[Max Depth]';
  if (typeof data !== 'object') return typeof data === 'function' ? undefined : data;

  if (isStreamLike(data)) return '[Stream]';
  if (Buffer.isBuffer(data)) return `[Buffer ${data.length} bytes]`;
  if (ArrayBuffer.isView(data)) return `[Binary ${data.byteLength} bytes]`;

  if (data instanceof Date || Object.prototype.toString.call(data) === '[object Date]') {
    const time = (data as Date).getTime();
    return Number.isNaN(time) ? null : (data as Date).toISOString();
  }

  const visited = seen ?? new WeakSet<object>();
  if (visited.has(data)) return '[Circular]';
  visited.add(data);

  const obj = data as Record<string, unknown>;
  if (typeof obj.toJSON === 'function') {
    try {
      const json = (obj.toJSON as () => unknown)();
      if (json === data) return '[Stream]';
      return normalizeModelData(json, isRoot, depth + 1, visited);
    } catch {
      return '[Unserializable]';
    }
  }

  if (isRecord(obj.dataValues)) {
    return normalizeModelData(obj.dataValues, isRoot, depth + 1, visited);
  }

  if (!Array.isArray(obj) && isPlainObject(obj) && obj.data !== undefined && obj.id === undefined) {
    return normalizeModelData(obj.data, isRoot, depth + 1, visited);
  }

  if (Array.isArray(data)) {
    if (
      isRoot &&
      (data.length === 1 || (data.length === 2 && typeof data[1] === 'boolean')) &&
      isRecord(data[0]) &&
      ('id' in data[0] || 'dataValues' in data[0] || typeof data[0].get === 'function')
    ) {
      return normalizeModelData(data[0], false, depth + 1, visited);
    }
    return data.map((item) => normalizeModelData(item, false, depth + 1, visited));
  }

  if (!isPlainObject(obj)) {
    const ctorName = obj.constructor?.name || 'Object';
    return `[${ctorName}]`;
  }

  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('_') || k === 'uniqno' || k === 'isNewRecord' || k === 'isMaster' || typeof v === 'function') {
      continue;
    }
    clean[k] = normalizeModelData(v, false, depth + 1, visited);
  }
  return clean;
}

export function sanitizeAndTruncate(val: unknown, maxStrLen = 300, depth = 0, seen?: WeakSet<object>): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === 'number' || typeof val === 'boolean') return val;

  if (typeof val === 'string') {
    if (
      val.startsWith('data:image/') ||
      (val.length > 500 && /^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)?$/.test(val.slice(0, 100)))
    ) {
      return `[Base64 Media Data (${val.length} chars)]`;
    }
    if (val.length > maxStrLen) {
      return `${val.slice(0, maxStrLen)}... [Total ${val.length} chars]`;
    }
    return val;
  }

  if (depth > 3) return '[Object/Array]';
  if (isStreamLike(val)) return '[Stream]';
  if (Buffer.isBuffer(val)) return `[Buffer ${val.length} bytes]`;

  if (typeof val !== 'object') return String(val);

  const visited = seen ?? new WeakSet<object>();
  if (visited.has(val)) return '[Circular]';

  if (Array.isArray(val)) {
    visited.add(val);
    if (val.length > 10) {
      const sliced = val.slice(0, 10).map((item) => sanitizeAndTruncate(item, maxStrLen, depth + 1, visited));
      sliced.push(`... [Total ${val.length} items]`);
      return sliced;
    }
    return val.map((item) => sanitizeAndTruncate(item, maxStrLen, depth + 1, visited));
  }

  const rec = val as Record<string, unknown>;
  if (!isPlainObject(rec) && typeof rec.toJSON !== 'function') {
    return `[${rec.constructor?.name || 'Object'}]`;
  }

  visited.add(rec);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(rec)) {
    out[key] = isSensitiveKey(key) ? '******' : sanitizeAndTruncate(rec[key], maxStrLen, depth + 1, visited);
  }
  return out;
}

export function computeFieldDiff(
  before: unknown,
  after: unknown,
): {
  diffData: Record<string, { old: unknown; new: unknown }> | null;
  diffKeys: Set<string>;
  normalizedBefore: unknown;
  normalizedAfter: unknown;
} {
  if (isStreamLike(before) || isStreamLike(after)) {
    return { diffData: null, diffKeys: new Set(), normalizedBefore: null, normalizedAfter: null };
  }

  const normalizedBefore = normalizeModelData(before);
  const normalizedAfter = normalizeModelData(after);
  const diffData: Record<string, { old: unknown; new: unknown }> = {};
  const diffKeys = new Set<string>();

  if (
    isRecord(normalizedBefore) &&
    !Array.isArray(normalizedBefore) &&
    isRecord(normalizedAfter) &&
    !Array.isArray(normalizedAfter)
  ) {
    const allKeys = new Set([...Object.keys(normalizedBefore), ...Object.keys(normalizedAfter)]);
    for (const k of allKeys) {
      if (k === 'updatedAt' || k === 'createdAt' || k.startsWith('_')) continue;
      const bNorm = normalizedBefore[k] === undefined ? null : normalizedBefore[k];
      const aNorm = normalizedAfter[k] === undefined ? null : normalizedAfter[k];
      if (JSON.stringify(bNorm) !== JSON.stringify(aNorm)) {
        diffKeys.add(k);
        diffData[k] = {
          old: isSensitiveKey(k) ? '******' : sanitizeAndTruncate(bNorm),
          new: isSensitiveKey(k) ? '******' : sanitizeAndTruncate(aNorm),
        };
      }
    }
  }

  return {
    diffData: Object.keys(diffData).length > 0 ? diffData : null,
    diffKeys,
    normalizedBefore,
    normalizedAfter,
  };
}

function extractLeanData(data: unknown, diffKeys?: Set<string>, depth = 0): unknown {
  if (!isRecord(data)) return data;
  if (depth > 2) return '[Object/Array]';
  if (isStreamLike(data)) return '[Stream]';
  if (Array.isArray(data)) {
    return data.slice(0, 20).map((item) => extractLeanData(item, diffKeys, depth + 1));
  }

  const keepKeys = new Set(['id', 'createdAt', 'updatedAt', ...(diffKeys ? [...diffKeys] : [])]);
  const keysToExtract = diffKeys && diffKeys.size > 0 ? [...keepKeys] : Object.keys(data).slice(0, 20);
  const out: Record<string, unknown> = {};

  for (const k of keysToExtract) {
    if (k in data) {
      out[k] = isSensitiveKey(k) ? '******' : sanitizeAndTruncate(data[k]);
    }
  }
  return out;
}

function resolveTargetDataSourceKey(ctx: AuditActionContext): string {
  if (typeof ctx.dataSource?.name === 'string' && ctx.dataSource.name) {
    return ctx.dataSource.name;
  }
  const headerDs = ctx.get?.('x-data-source');
  if (typeof headerDs === 'string' && headerDs.trim()) {
    return headerDs.trim();
  }
  const paramDs = ctx.action?.params?.dataSource;
  if (typeof paramDs === 'string' && paramDs.trim() && paramDs !== '__all__') {
    return paramDs.trim();
  }
  return 'main';
}

function resolveRequestRepository(
  app: Application,
  ctx: AuditActionContext,
  dataSourceKey: string,
  collectionName: string,
): { repo: ReadableRepoLike | null; collection: CollectionWithFieldsLike | null } {
  const sourceId = ctx.action?.sourceId;
  const dsCm =
    dataSourceKey !== 'main'
      ? app.dataSourceManager?.get?.(dataSourceKey)?.collectionManager ?? ctx.dataSource?.collectionManager
      : ctx.dataSource?.collectionManager;

  try {
    if (dsCm && typeof dsCm.getRepository === 'function') {
      const repo = (
        sourceId !== undefined
          ? dsCm.getRepository(collectionName, sourceId as string)
          : dsCm.getRepository(collectionName)
      ) as ReadableRepoLike | undefined;
      const col =
        typeof dsCm.getCollection === 'function'
          ? (dsCm.getCollection(collectionName) as CollectionWithFieldsLike | undefined)
          : undefined;
      if (repo) {
        return { repo, collection: col ?? null };
      }
    }
  } catch {
    // Fall through to ctx.db / app.db
  }

  try {
    if (ctx.db && typeof ctx.db.getRepository === 'function') {
      const repo = (
        sourceId !== undefined ? ctx.db.getRepository(collectionName, sourceId) : ctx.db.getRepository(collectionName)
      ) as ReadableRepoLike | undefined;
      const col =
        typeof ctx.db.getCollection === 'function'
          ? (ctx.db.getCollection(collectionName) as CollectionWithFieldsLike | undefined)
          : undefined;
      if (repo) {
        return { repo, collection: col ?? null };
      }
    }
  } catch {
    // Fall through to main app.db
  }

  if (dataSourceKey === 'main') {
    try {
      const repo = app.db?.getRepository?.(collectionName) as unknown as ReadableRepoLike | undefined;
      const col = app.db?.getCollection?.(collectionName) as unknown as CollectionWithFieldsLike | undefined;
      return { repo: repo ?? null, collection: col ?? null };
    } catch {
      return { repo: null, collection: null };
    }
  }

  return { repo: null, collection: null };
}

function resolveReqId(ctx: AuditActionContext): string {
  const headerVal = ctx.get?.('x-request-id') || ctx.headers?.['x-request-id'];
  const headerStr = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const resHeader = ctx.res?.getHeader?.('x-request-id');
  const candidate = headerStr || ctx.reqId || ctx.state?.reqId || (typeof resHeader === 'string' ? resHeader : '');
  return candidate ? String(candidate) : `req-${crypto.randomUUID()}`;
}

function resolveClientIp(ctx: AuditActionContext): string {
  const xff = ctx.headers?.['x-forwarded-for'];
  const xffStr = Array.isArray(xff) ? xff[0] : xff;
  if (xffStr) {
    const first = xffStr.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = ctx.headers?.['x-real-ip'];
  const realIpStr = Array.isArray(realIp) ? realIp[0] : realIp;
  return realIpStr || ctx.ip || ctx.socket?.remoteAddress || '127.0.0.1';
}

/**
 * While an error propagates, Koa's `ctx.status` still holds its 404 default, so derive the status the way Koa's error
 * handler will: the error's own 4xx/5xx `status`/`statusCode`, otherwise 500.
 */
export function resolveAuditStatusCode(ctxStatus: number | undefined, error: unknown): number {
  if (!error) return ctxStatus || 200;
  const { status, statusCode } = (typeof error === 'object' ? error : {}) as { status?: unknown; statusCode?: unknown };
  const code = typeof status === 'number' ? status : statusCode;
  return typeof code === 'number' && code >= 400 && code <= 599 ? code : 500;
}

export function createAuditLogMiddleware(
  app: Application,
  configService: LogConfigService,
  readerService: LogReaderService,
  getAlertService: () => AlertTriggerPort | undefined,
) {
  return async function dpmAuditLogMiddleware(rawCtx: unknown, next: () => Promise<unknown>): Promise<void> {
    const ctx = rawCtx as AuditActionContext;
    if (!ctx || typeof ctx !== 'object' || ctx[AUDIT_HANDLED_FLAG]) {
      await next();
      return;
    }

    const action = ctx.action;
    if (!action) {
      await next();
      return;
    }
    ctx[AUDIT_HANDLED_FLAG] = true;

    const dataSourceKey = resolveTargetDataSourceKey(ctx);
    const reqId = resolveReqId(ctx);
    const currentUser = ctx.state?.currentUser;
    const resourceName = action.resourceName || action.collectionName || '';
    const collectionName = action.collectionName || action.resourceName || '';
    const actionName = action.actionName || '';
    const method = (ctx.method || 'GET').toUpperCase();

    const traceStore = {
      reqId,
      dataSourceKey,
      userId: currentUser?.id ?? null,
      username: currentUser?.username || currentUser?.email || 'Anonymous',
      method,
      path: ctx.path,
      collectionName,
      actionName,
    };

    await requestTraceStorage.run(traceStore, async () => {
      const auditEnabled = configService.getBoolean(LOG_CONFIG_KEYS.AUDIT_LOG_ENABLED, true, dataSourceKey);
      if (!auditEnabled) {
        await next();
        return;
      }

      const isSelfAudited = resourceName === 'databasePlusManager' && SELF_AUDITED_DPM_ACTIONS.has(actionName);

      if (!isSelfAudited) {
        if (
          resourceName === 'pm' ||
          resourceName === 'applicationPlugins' ||
          ['enable', 'disable', 'install'].includes(actionName) ||
          (collectionName && EXCLUDED_COLLECTIONS.has(collectionName)) ||
          (resourceName && EXCLUDED_COLLECTIONS.has(resourceName))
        ) {
          await next();
          return;
        }

        const excludedCollections = configService.getJson<string[]>(
          LOG_CONFIG_KEYS.AUDIT_EXCLUDE_COLLECTIONS,
          [],
          dataSourceKey,
        );
        if (
          excludedCollections.length > 0 &&
          (excludedCollections.includes(collectionName) ||
            excludedCollections.includes(resourceName) ||
            excludedCollections.includes(`${dataSourceKey}:${collectionName}`))
        ) {
          await next();
          return;
        }

        const excludedActions = configService.getJson<string[]>(
          LOG_CONFIG_KEYS.AUDIT_EXCLUDE_ACTIONS,
          [],
          dataSourceKey,
        );
        if (excludedActions.length > 0 && actionName && excludedActions.includes(actionName)) {
          await next();
          return;
        }

        const ignoreReadonlyPost = configService.getBoolean(
          LOG_CONFIG_KEYS.AUDIT_IGNORE_READONLY_POST,
          true,
          dataSourceKey,
        );
        if (ignoreReadonlyPost && method === 'POST') {
          const isReadonlyName =
            /^(list|get|find|check|sync|count|unread|search|query|export|download|filter|paginate|statistics|aggregate|runSql)/i.test(
              actionName,
            ) || /(List|Count|Meta|Mine|ByUser|Enabled|Accessible|Check|Counts|Info|Overview|Trace)$/i.test(actionName);
          if (isReadonlyName) {
            await next();
            return;
          }
        }

        const whitelist = configService.getJson<string[]>(LOG_CONFIG_KEYS.AUDIT_COLLECTIONS, [], dataSourceKey);
        if (
          whitelist.length > 0 &&
          collectionName &&
          !whitelist.includes(collectionName) &&
          !whitelist.includes(`${dataSourceKey}:${collectionName}`)
        ) {
          await next();
          return;
        }
      }

      const isWriteMethod = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
      const isAuditedAction = actionName ? AUDITED_ACTIONS.has(actionName) : false;
      if (!isSelfAudited && !isWriteMethod && !isAuditedAction) {
        await next();
        return;
      }

      const startTime = Date.now();
      const recordDiff = configService.getBoolean(LOG_CONFIG_KEYS.AUDIT_RECORD_DIFF, true, dataSourceKey);
      const zeroDiffSkip = configService.getBoolean(LOG_CONFIG_KEYS.AUDIT_ZERO_DIFF_SKIP, true, dataSourceKey);

      const valuesRec = isRecord(action.params?.values) ? action.params.values : undefined;
      const filterRec = isRecord(action.params?.filter) ? action.params.filter : undefined;
      let recordId: unknown = action.params?.filterByTk ?? valuesRec?.id ?? filterRec?.id ?? ctx.params?.id ?? null;

      const isUpdateAction =
        ['update', 'set', 'toggle', 'batchUpdate'].includes(actionName) || method === 'PUT' || method === 'PATCH';
      const isDestroyAction = ['destroy', 'batchDestroy'].includes(actionName) || method === 'DELETE';
      const isCreateAction = ['create', 'batchCreate', 'firstOrCreate'].includes(actionName);

      let beforeData: unknown = null;
      if (recordDiff && !isSelfAudited && collectionName && (isUpdateAction || isDestroyAction)) {
        try {
          const { repo, collection } = resolveRequestRepository(app, ctx, dataSourceKey, collectionName);
          if (repo?.findOne) {
            const appendsToLoad: string[] = [];
            if (collection?.getField && valuesRec) {
              for (const k of Object.keys(valuesRec)) {
                const field = collection.getField(k);
                if (
                  field?.type &&
                  ['hasMany', 'belongsToMany', 'hasOne', 'belongsTo', 'array', 'attachment', 'attachments'].includes(
                    field.type,
                  )
                ) {
                  appendsToLoad.push(k);
                }
              }
            }
            const findOptions: Record<string, unknown> = appendsToLoad.length > 0 ? { appends: appendsToLoad } : {};
            if (recordId !== null && recordId !== undefined) {
              beforeData = await repo.findOne({ ...findOptions, filterByTk: recordId });
            } else if (filterRec) {
              beforeData = await repo.findOne({ ...findOptions, filter: filterRec });
            }
            if (beforeData) {
              beforeData = normalizeModelData(beforeData);
              if (
                (recordId === null || recordId === undefined) &&
                isRecord(beforeData) &&
                beforeData.id !== undefined
              ) {
                recordId = beforeData.id;
              }
            }
          }
        } catch {
          // Pre-snapshot failure must never block business operations
        }
      }

      let caughtError: unknown = null;
      try {
        await next();
      } catch (err: unknown) {
        caughtError = err;
        throw err;
      } finally {
        const durationMs = Date.now() - startTime;
        const statusCode = resolveAuditStatusCode(ctx.status, caughtError);
        const latestUser = ctx.state?.currentUser ?? currentUser;

        let afterData: unknown = null;
        let diffData: Record<string, { old: unknown; new: unknown }> | null = null;
        let diffKeys = new Set<string>();

        if (recordDiff && !isSelfAudited && !caughtError) {
          const bodyObj = isRecord(ctx.body) ? ctx.body : undefined;
          const rawBody = bodyObj && bodyObj.data !== undefined && bodyObj.id === undefined ? bodyObj.data : ctx.body;
          const normalizedResp = normalizeModelData(rawBody);

          if (isCreateAction) {
            afterData = normalizedResp;
          } else if (isUpdateAction) {
            afterData = normalizedResp;
            const effectiveId =
              recordId ?? (isRecord(afterData) && afterData.id !== undefined ? afterData.id : undefined);
            if (
              (!isRecord(afterData) || Object.keys(afterData).length <= 2) &&
              collectionName &&
              effectiveId !== undefined &&
              effectiveId !== null
            ) {
              try {
                const { repo } = resolveRequestRepository(app, ctx, dataSourceKey, collectionName);
                if (repo?.findOne) {
                  const refreshed = await repo.findOne({ filterByTk: effectiveId });
                  if (refreshed) {
                    afterData = normalizeModelData(refreshed);
                  }
                }
              } catch {
                // Ignore post-snapshot fallback error
              }
            }
          }

          if ((recordId === null || recordId === undefined) && isRecord(afterData) && afterData.id !== undefined) {
            recordId = afterData.id;
          }

          if (beforeData || afterData) {
            const diffResult = computeFieldDiff(beforeData, afterData);
            diffData = diffResult.diffData;
            diffKeys = diffResult.diffKeys;
            beforeData = diffResult.normalizedBefore;
            afterData = diffResult.normalizedAfter;
          }
        }

        const shouldSkipZeroDiff =
          !caughtError &&
          zeroDiffSkip &&
          isUpdateAction &&
          Boolean(beforeData) &&
          Boolean(afterData) &&
          diffKeys.size === 0;

        if (!shouldSkipZeroDiff) {
          const ip = resolveClientIp(ctx);
          const uaRaw = ctx.headers?.['user-agent'];
          const userAgent = Array.isArray(uaRaw) ? uaRaw[0] || '' : uaRaw || '';
          const username = latestUser?.username || latestUser?.email || 'Anonymous';
          const nickname = latestUser?.nickname || username;
          const errMsg = caughtError
            ? caughtError instanceof Error
              ? caughtError.message
              : String(caughtError)
            : null;

          const auditValues: Record<string, unknown> = {
            reqId,
            dataSourceKey,
            userId: latestUser?.id !== undefined && latestUser?.id !== null ? String(latestUser.id) : null,
            userUsername: username,
            userNickname: nickname,
            ip,
            userAgent: userAgent.slice(0, 500),
            method,
            path: ctx.path || '',
            collectionName: collectionName || resourceName,
            actionName: actionName || method,
            recordId: recordId !== null && recordId !== undefined ? String(recordId) : null,
            params: action.params ? sanitizeAndTruncate(action.params, 300) : null,
            beforeData: beforeData ? extractLeanData(beforeData, diffKeys) : null,
            afterData: afterData ? extractLeanData(afterData, diffKeys) : null,
            diff: diffData,
            statusCode,
            durationMs,
            errorMessage: errMsg,
          };

          try {
            const auditRepo = app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AUDIT_LOGS) as
              | {
                  create?: (opts: {
                    values: Record<string, unknown>;
                    guarded?: boolean;
                    hooks?: boolean;
                  }) => Promise<unknown>;
                }
              | undefined;
            if (auditRepo?.create) {
              await runInternalLogWrite(
                () => auditRepo.create?.({ values: auditValues, guarded: false, hooks: false }),
              );
            }
          } catch (saveErr: unknown) {
            const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
            app.logger?.warn?.(`[dpm-logs] Failed to save audit log: ${msg}`);
          }

          if (dataSourceKey !== 'main') {
            const opLine = `${new Date().toISOString()} [${
              statusCode >= 500 ? 'error' : 'info'
            }] [${dataSourceKey}] reqId=${reqId} method=${method} path=${
              ctx.path || ''
            } collection=${collectionName} action=${actionName} status=${statusCode} cost=${durationMs}ms username=${username}`;
            readerService.appendDataSourceLog(dataSourceKey, 'operations', opLine).catch(() => undefined);
          }

          if (statusCode >= 500 || caughtError) {
            const stack = caughtError instanceof Error ? caughtError.stack : undefined;
            getAlertService()
              ?.checkAndTrigger(ALERT_RULE_TYPES.STATUS_5XX, {
                dataSourceKey,
                title: `[HTTP ${statusCode} on ${dataSourceKey}] ${method} ${ctx.path || ''}`,
                message: errMsg || `HTTP Status ${statusCode}`,
                statusCode,
                durationMs,
                path: ctx.path,
                method,
                ip,
                user: username,
                stack,
              })
              .catch(() => undefined);
          }
        }
      }
    });
  };
}
