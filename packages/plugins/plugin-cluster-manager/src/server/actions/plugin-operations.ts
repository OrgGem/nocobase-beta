// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'crypto';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { Context, Next } from '@nocobase/actions';
import type { Application, Plugin } from '@nocobase/server';
import { koaMulter as multer } from '@nocobase/utils';
import type { PluginClusterManagerServer } from '../plugin';
import {
  deployPluginTarball,
  deployPluginTarballBatch,
  globalPluginSnapshotStore,
  isRecord,
  orchestratePluginHotReload,
  PROTECTED_HOT_RELOAD_PLUGINS,
  type BatchTarballInput,
  type HotReloadMode,
  type HotReloadScope,
} from '../services/plugin-hot-reload';

interface ApplicationPluginRow {
  id?: number;
  name: string;
  packageName: string;
  version?: string;
  enabled?: boolean;
  installed?: boolean;
  builtIn?: boolean;
  displayName?: string;
  description?: string;
  keywords?: string[];
  [key: string]: unknown;
}

interface UploadedFileDescriptor {
  buffer?: Buffer;
  path?: string;
  originalname?: string;
  size?: number;
}

type UploadAwareContext = Context & {
  file?: UploadedFileDescriptor;
  files?: UploadedFileDescriptor[] | Record<string, UploadedFileDescriptor[]>;
  getCurrentLocale?: () => string;
  is?: (...types: string[]) => string | false;
  request: Context['request'] & {
    body?: Record<string, unknown>;
  };
};

const MAX_PACKAGE_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_BATCH_UPLOAD_FILES = 50;
const MAX_BATCH_TOTAL_BYTES = 500 * 1024 * 1024;

export const CLUSTER_HOT_RELOAD_COMPLETED_EVENT = 'cluster-manager:hot-reload-completed';

export function emitClusterHotReloadCompleted(
  app: Application,
  payload: { operationId: string; pluginName?: string },
): void {
  const emitter = app as unknown as { emit?: (event: string, data: Record<string, unknown>) => void };
  if (typeof emitter.emit === 'function') {
    emitter.emit(CLUSTER_HOT_RELOAD_COMPLETED_EVENT, {
      operationId: payload.operationId,
      ...(payload.pluginName ? { pluginName: payload.pluginName } : {}),
    });
  }
}

function getPayload(ctx: UploadAwareContext): Record<string, unknown> {
  if (isRecord(ctx.action?.params?.values)) {
    return ctx.action.params.values;
  }
  if (isRecord(ctx.request?.body?.values)) {
    return ctx.request.body.values;
  }
  if (isRecord(ctx.request?.body)) {
    return ctx.request.body;
  }
  return {};
}

function pluginDisplayName(plugin: ApplicationPluginRow): string {
  return plugin.displayName || plugin.name || plugin.packageName;
}

function isProtectedPlugin(plugin: ApplicationPluginRow): boolean {
  return PROTECTED_HOT_RELOAD_PLUGINS.has(plugin.name) || PROTECTED_HOT_RELOAD_PLUGINS.has(plugin.packageName);
}

async function getApplicationPlugins(ctx: Context): Promise<ApplicationPluginRow[]> {
  const repo = ctx.db.getRepository('applicationPlugins');
  const rows = await repo.find({ sort: ['name'] });
  return rows.map((row: { toJSON: () => ApplicationPluginRow }) => row.toJSON());
}

async function findPlugin(ctx: Context, requestedName?: unknown): Promise<ApplicationPluginRow> {
  const name = typeof requestedName === 'string' ? requestedName.trim() : '';
  if (!name) {
    ctx.throw(400, 'Plugin name is required.');
  }

  const plugins = await getApplicationPlugins(ctx);
  const plugin = plugins.find((item) => item.name === name || item.packageName === name);
  if (!plugin) {
    ctx.throw(404, `Plugin "${name}" was not found in applicationPlugins.`);
  }
  return plugin;
}

function getLoadedPluginInstance(app: Application, plugin: ApplicationPluginRow): Plugin | undefined {
  return (app.pm?.get?.(plugin.name) || app.pm?.get?.(plugin.packageName)) as Plugin | undefined;
}

async function getLoadedPluginInfo(
  app: Application,
  plugin: ApplicationPluginRow,
  locale: string,
): Promise<Partial<ApplicationPluginRow>> {
  const instance = getLoadedPluginInstance(app, plugin);
  if (!instance) {
    return {};
  }

  try {
    const json = await instance.toJSON({ locale, withOutOpenFile: true });
    return isRecord(json) ? (json as Partial<ApplicationPluginRow>) : {};
  } catch {
    const pkgJson =
      isRecord(instance.options) && isRecord(instance.options.packageJson) ? instance.options.packageJson : {};
    return {
      name: instance.name,
      packageName:
        typeof instance.options?.packageName === 'string' ? instance.options.packageName : plugin.packageName,
      displayName: typeof pkgJson.displayName === 'string' ? pkgJson.displayName : undefined,
      description: typeof pkgJson.description === 'string' ? pkgJson.description : undefined,
    };
  }
}

async function getPackageInfo(
  app: Application,
  plugin: ApplicationPluginRow,
  locale: string,
): Promise<Partial<ApplicationPluginRow>> {
  const loadedInfo = await getLoadedPluginInfo(app, plugin, locale);
  if (loadedInfo.displayName || loadedInfo.description) {
    return loadedInfo;
  }

  try {
    const pmCtor = app.pm?.constructor as unknown as {
      getPackageJson?: (pkgName: string) => Promise<Record<string, unknown>>;
    };
    const pkgJson = (await pmCtor?.getPackageJson?.(plugin.packageName)) || {};
    const localizedName = pkgJson[`displayName.${locale}`];
    const localizedDesc = pkgJson[`description.${locale}`];
    return {
      displayName:
        typeof localizedName === 'string'
          ? localizedName
          : typeof pkgJson.displayName === 'string'
            ? pkgJson.displayName
            : plugin.name,
      description:
        typeof localizedDesc === 'string'
          ? localizedDesc
          : typeof pkgJson.description === 'string'
            ? pkgJson.description
            : '',
      keywords: Array.isArray(pkgJson.keywords)
        ? pkgJson.keywords.filter((item): item is string => typeof item === 'string')
        : [],
    };
  } catch {
    return {};
  }
}

function normalizeHotReloadMode(raw: unknown): HotReloadMode {
  if (raw === 'client-only' || raw === 'server-hot-swap') {
    return raw;
  }
  return 'auto';
}

function normalizeHotReloadScope(raw: unknown): HotReloadScope {
  return raw === 'local' ? 'local' : 'cluster';
}

function parseBooleanFlag(value: unknown, defaultValue: boolean): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }
  }
  return defaultValue;
}

function hasUploadedPayload(item?: UploadedFileDescriptor): item is UploadedFileDescriptor {
  return Boolean(item && (item.path || item.buffer?.byteLength));
}

function extractUploadedFiles(ctx: UploadAwareContext): UploadedFileDescriptor[] {
  const collected: UploadedFileDescriptor[] = [];
  if (hasUploadedPayload(ctx.file)) {
    collected.push(ctx.file);
  }
  if (Array.isArray(ctx.files)) {
    for (const item of ctx.files) {
      if (hasUploadedPayload(item)) {
        collected.push(item);
      }
    }
  } else if (isRecord(ctx.files)) {
    for (const group of Object.values(ctx.files)) {
      if (Array.isArray(group)) {
        for (const item of group) {
          if (hasUploadedPayload(item)) {
            collected.push(item);
          }
        }
      }
    }
  }
  return collected;
}

// Stream multipart uploads to a request-scoped temp directory instead of multer's default memory storage so a 50-file
// batch cannot pin multiple gigabytes of compressed archives in Node's heap.
async function parseMultipartPackageIfPresent(ctx: UploadAwareContext, next: Next): Promise<unknown> {
  const isMultipart = Boolean(
    ctx.is?.('multipart') ||
      String(ctx.get('content-type') || '')
        .toLowerCase()
        .includes('multipart/form-data'),
  );
  if (!isMultipart) {
    return next();
  }

  const uploadTempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nocobase-pkg-upload-'));
  try {
    const upload = multer({
      storage: multer.diskStorage({
        destination: (_req: unknown, _file: unknown, cb: (error: Error | null, destination: string) => void) => {
          cb(null, uploadTempDir);
        },
        filename: (_req: unknown, _file: unknown, cb: (error: Error | null, filename: string) => void) => {
          cb(null, `${randomUUID()}.tgz`);
        },
      }),
      limits: {
        fileSize: MAX_PACKAGE_UPLOAD_BYTES,
        files: MAX_BATCH_UPLOAD_FILES,
      },
    }).any();

    return await upload(ctx, async () => {
      const files = extractUploadedFiles(ctx);
      const totalBytes = files.reduce((sum, file) => sum + (file.size || file.buffer?.byteLength || 0), 0);
      if (totalBytes > MAX_BATCH_TOTAL_BYTES) {
        ctx.throw(
          413,
          `Batch upload exceeds total size limit (${Math.round(MAX_BATCH_TOTAL_BYTES / (1024 * 1024))} MB).`,
        );
      }
      await next();
    });
  } finally {
    await fsp.rm(uploadTempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export const pluginOperationsActions = {
  async list(ctx: Context, next: Next) {
    const typedCtx = ctx as UploadAwareContext;
    const app = ctx.app as Application;
    const locale = typedCtx.getCurrentLocale?.() || 'en-US';
    const plugins = await getApplicationPlugins(ctx);

    const data = await Promise.all(
      plugins.map(async (plugin) => {
        const info = await getPackageInfo(app, plugin, locale);
        const loadedInstance = getLoadedPluginInstance(app, plugin);
        const loaded = Boolean(loadedInstance);
        const inspection = await globalPluginSnapshotStore.inspectPlugin({
          name: plugin.name,
          packageName: plugin.packageName,
          dbVersion: plugin.version,
          loadedInstance,
        });

        return {
          ...plugin,
          displayName: info.displayName || plugin.name,
          description: info.description || '',
          keywords: info.keywords || [],
          loaded,
          protected: isProtectedPlugin(plugin),
          loadedVersion: inspection.loadedVersion,
          diskVersion: inspection.diskVersion,
          reloadTier: inspection.reloadTier,
          pendingChanges: inspection.pendingChanges,
          hotReloadContractSupported: inspection.hotReloadContractSupported,
          pureClientPlugin: inspection.pureClientPlugin,
          blockedReason: inspection.blockedReason,
        };
      }),
    );

    ctx.body = {
      data,
      meta: { count: data.length },
    };
    await next();
  },

  async inspectReload(ctx: Context, next: Next) {
    const typedCtx = ctx as UploadAwareContext;
    const app = ctx.app as Application;
    const payload = getPayload(typedCtx);
    const requestedName = payload.name || payload.packageName || ctx.action.params.name || ctx.action.params.filterByTk;
    const plugin = await findPlugin(ctx, requestedName);
    const loadedInstance = getLoadedPluginInstance(app, plugin);

    const inspection = await globalPluginSnapshotStore.inspectPlugin({
      name: plugin.name,
      packageName: plugin.packageName,
      dbVersion: plugin.version,
      loadedInstance,
    });

    ctx.body = inspection;
    await next();
  },

  async hotReload(ctx: Context, next: Next) {
    const typedCtx = ctx as UploadAwareContext;
    const app = ctx.app as Application;
    const payload = getPayload(typedCtx);
    const requestedName = payload.name || payload.packageName || ctx.action.params.name || ctx.action.params.filterByTk;
    const plugin = await findPlugin(ctx, requestedName);

    if (isProtectedPlugin(plugin)) {
      ctx.throw(400, `Plugin "${pluginDisplayName(plugin)}" is protected and requires a coordinated Rolling Restart.`);
    }

    const mode = normalizeHotReloadMode(payload.mode ?? ctx.action.params.mode);
    const scope = normalizeHotReloadScope(payload.scope ?? ctx.action.params.scope);
    const clusterPlugin = app.pm.get('plugin-cluster-manager') as PluginClusterManagerServer | undefined;

    const summary = await orchestratePluginHotReload({
      app,
      nodeRegistry: clusterPlugin?.nodeRegistry ?? null,
      name: plugin.name,
      packageName: plugin.packageName,
      dbVersion: plugin.version,
      mode,
      scope,
    });

    const operationId =
      typeof (summary as { commandId?: unknown }).commandId === 'string' &&
      String((summary as { commandId?: unknown }).commandId).trim()
        ? String((summary as { commandId?: unknown }).commandId).trim()
        : `hotreload_${randomUUID()}`;

    if (scope === 'cluster' && summary.success === true) {
      emitClusterHotReloadCompleted(app, {
        operationId,
        pluginName: plugin.packageName || plugin.name,
      });
    }

    ctx.body = { ...summary, operationId };
    await next();
  },

  deployPackage: {
    middlewares: [parseMultipartPackageIfPresent],
    async handler(ctx: Context, next: Next) {
      const typedCtx = ctx as UploadAwareContext;
      const app = ctx.app as Application;
      const payload = getPayload(typedCtx);
      const uploadedFiles = extractUploadedFiles(typedCtx);

      const firstFile = uploadedFiles[0];
      let tgzBuffer: Buffer | undefined = firstFile?.buffer;
      const tgzPath = firstFile?.path;
      const uploadedName = firstFile?.originalname;
      if (!tgzBuffer && !tgzPath && typeof payload.base64Tgz === 'string' && payload.base64Tgz.trim()) {
        tgzBuffer = Buffer.from(payload.base64Tgz.trim(), 'base64');
      }

      if (!tgzPath && (!tgzBuffer || tgzBuffer.byteLength === 0)) {
        ctx.throw(400, 'A valid .tgz plugin archive file is required.');
      }

      const expectedName = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : undefined;
      const autoReload = parseBooleanFlag(payload.autoReload ?? ctx.action.params.autoReload, true);
      const reloadMode = normalizeHotReloadMode(payload.mode ?? ctx.action.params.mode);
      const clusterPlugin = app.pm.get('plugin-cluster-manager') as PluginClusterManagerServer | undefined;

      const executeDeploy = async () =>
        deployPluginTarball({
          app,
          nodeRegistry: clusterPlugin?.nodeRegistry ?? null,
          tgzBuffer,
          tgzPath,
          fileName: uploadedName,
          expectedName,
          autoReload,
          reloadMode,
        });

      const lockMgr = app.lockManager as unknown as {
        runExclusive?: <T>(key: string, fn: () => Promise<T>, ttl?: number) => Promise<T>;
      };

      const result =
        typeof lockMgr?.runExclusive === 'function'
          ? await lockMgr.runExclusive('cluster-manager:plugin-deploy', executeDeploy, 60_000)
          : await executeDeploy();

      const reloadCmdId =
        isRecord(result.reloadSummary) && typeof result.reloadSummary.commandId === 'string'
          ? result.reloadSummary.commandId.trim()
          : '';
      const operationId = reloadCmdId || `pkgdeploy_${randomUUID()}`;
      if (autoReload && result.success === true) {
        emitClusterHotReloadCompleted(app, {
          operationId,
          pluginName: result.packageName || expectedName,
        });
      }

      ctx.body = { ...result, operationId };
      await next();
    },
  },

  deployPackages: {
    middlewares: [parseMultipartPackageIfPresent],
    async handler(ctx: Context, next: Next) {
      const typedCtx = ctx as UploadAwareContext;
      const app = ctx.app as Application;
      const payload = getPayload(typedCtx);
      const uploadedFiles = extractUploadedFiles(typedCtx);

      const archives: BatchTarballInput[] = uploadedFiles.map((file, idx) => ({
        fileName: file.originalname || `package-${idx + 1}.tgz`,
        tgzBuffer: file.buffer,
        tgzPath: file.path,
      }));

      if (archives.length === 0 && Array.isArray(payload.packages)) {
        payload.packages.forEach((rawItem: unknown, idx: number) => {
          if (isRecord(rawItem) && typeof rawItem.base64Tgz === 'string' && rawItem.base64Tgz.trim()) {
            archives.push({
              fileName:
                typeof rawItem.fileName === 'string' && rawItem.fileName.trim()
                  ? rawItem.fileName.trim()
                  : `package-${idx + 1}.tgz`,
              tgzBuffer: Buffer.from(rawItem.base64Tgz.trim(), 'base64'),
            });
          }
        });
      }

      if (archives.length === 0) {
        ctx.throw(400, 'At least one .tgz plugin archive file is required.');
      }
      if (archives.length > MAX_BATCH_UPLOAD_FILES) {
        ctx.throw(400, `Batch upload cannot exceed ${MAX_BATCH_UPLOAD_FILES} archive files at once.`);
      }

      const autoReload = parseBooleanFlag(payload.autoReload ?? ctx.action.params.autoReload, true);
      const continueOnError = parseBooleanFlag(payload.continueOnError ?? ctx.action.params.continueOnError, true);
      const reloadMode = normalizeHotReloadMode(payload.mode ?? ctx.action.params.mode);
      const clusterPlugin = app.pm.get('plugin-cluster-manager') as PluginClusterManagerServer | undefined;

      const executeBatch = async () =>
        deployPluginTarballBatch({
          app,
          nodeRegistry: clusterPlugin?.nodeRegistry ?? null,
          archives,
          autoReload,
          reloadMode,
          continueOnError,
        });

      const lockMgr = app.lockManager as unknown as {
        runExclusive?: <T>(key: string, fn: () => Promise<T>, ttl?: number) => Promise<T>;
      };

      const result =
        typeof lockMgr?.runExclusive === 'function'
          ? await lockMgr.runExclusive('cluster-manager:plugin-deploy', executeBatch, 300_000)
          : await executeBatch();

      const operationId = `pkgbatch_${randomUUID()}`;
      if (autoReload && result.deployedCount > 0) {
        emitClusterHotReloadCompleted(app, {
          operationId,
          pluginName: result.executionOrder.join(','),
        });
      }

      ctx.body = { ...result, operationId };
      await next();
    },
  },

  async forceDisable(ctx: Context, next: Next) {
    const typedCtx = ctx as UploadAwareContext;
    const app = ctx.app as Application;
    const payload = getPayload(typedCtx);
    const plugin = await findPlugin(ctx, payload.name || payload.packageName || ctx.action.params.filterByTk);
    if (isProtectedPlugin(plugin)) {
      ctx.throw(400, `Plugin "${pluginDisplayName(plugin)}" is protected and cannot be disabled from Cluster Manager.`);
    }

    const repo = ctx.db.getRepository('applicationPlugins');
    await repo.update({
      filter: { name: plugin.name },
      values: { enabled: false },
    });

    const instance = getLoadedPluginInstance(app, plugin);
    if (instance) {
      instance.enabled = false;
    }

    ctx.body = {
      success: true,
      name: plugin.name,
      packageName: plugin.packageName,
      restartRequired: true,
      message: `Plugin "${pluginDisplayName(
        plugin,
      )}" was force disabled. Restart or reload the app to fully unload it.`,
    };
    await next();
  },

  async forceRemove(ctx: Context, next: Next) {
    const typedCtx = ctx as UploadAwareContext;
    const payload = getPayload(typedCtx);
    const plugin = await findPlugin(ctx, payload.name || payload.packageName || ctx.action.params.filterByTk);
    if (isProtectedPlugin(plugin)) {
      ctx.throw(400, `Plugin "${pluginDisplayName(plugin)}" is protected and cannot be removed from Cluster Manager.`);
    }

    const repo = ctx.db.getRepository('applicationPlugins');
    await repo.destroy({
      filter: { name: plugin.name },
    });

    ctx.body = {
      success: true,
      name: plugin.name,
      packageName: plugin.packageName,
      restartRequired: true,
      message: `Plugin "${pluginDisplayName(
        plugin,
      )}" was force removed from the application registry. Package files were not deleted.`,
    };
    await next();
  },
};
