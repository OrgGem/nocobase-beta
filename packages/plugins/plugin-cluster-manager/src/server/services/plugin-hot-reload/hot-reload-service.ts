// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'crypto';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { Application, Plugin } from '@nocobase/server';
import { importModule } from '@nocobase/utils';
import type { RedisNodeRegistry } from '../../adapters/redis-node-registry';
import { getLocalNodeId, getLocalRole, getNodeRoleFrom } from '../../utils/node';
import { getRedisClient } from '../../utils/redis';
import {
  evictPackageUrlsCache,
  evictPluginManagerStaticCaches,
  evictPluginPackageJsonCache,
  evictPluginRequireCache,
  touchClientBundlesForHashBust,
} from './cache-evictor';
import {
  computePluginFingerprints,
  ensureNodeModulesSymlinkToStorage,
  globalPluginSnapshotStore,
  PluginSnapshotStore,
  PROTECTED_HOT_RELOAD_PLUGINS,
  resolveInstalledPluginDir,
} from './fingerprint-inspector';
import {
  isHotReloadablePlugin,
  isRecord,
  type HotReloadExecutionSummary,
  type HotReloadMetadata,
  type HotReloadMode,
  type HotReloadPubSubCommand,
  type HotReloadScope,
  type NodeHotReloadAck,
  type ReloadTier,
} from './types';

export const HOT_RELOAD_PUBSUB_CHANNEL = 'cluster-manager:plugin-hot-reload';
export const HOT_RELOAD_ACK_PREFIX = 'cluster-manager:plugin-hot-reload:ack:';
const CLUSTER_ACK_TIMEOUT_MS = 15_000;
const CLUSTER_ACK_POLL_MS = 200;

type EmitterLike = {
  removeListener: (eventName: string, listener: (...args: unknown[]) => void) => unknown;
};

type TrackedListenerEntry = {
  emitter: EmitterLike;
  eventName: string;
  listener: (...args: unknown[]) => void;
};

const activePluginMutexes = new Set<string>();
const trackedAppListeners = new WeakMap<object, TrackedListenerEntry[]>();
const installedTrackingApps = new WeakSet<object>();

export function isPluginHotReloadInProgress(): boolean {
  return activePluginMutexes.size > 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function deleteRegistryKeys(registryCandidate: unknown, keys: readonly string[] | undefined): number {
  if (!keys || keys.length === 0 || !isRecord(registryCandidate)) {
    return 0;
  }
  const internalMap = registryCandidate.map;
  if (!(internalMap instanceof Map)) {
    return 0;
  }
  let removed = 0;
  for (const key of keys) {
    if (internalMap.delete(key)) {
      removed += 1;
    }
  }
  return removed;
}

export function cleanupDeclaredRegistries(app: Application, meta: HotReloadMetadata): void {
  const appRecord = app as unknown as Record<string, unknown>;

  if (meta.registeredAiTools?.length) {
    const aiMgr = isRecord(appRecord.aiManager) ? appRecord.aiManager : undefined;
    const toolsMgr = aiMgr && isRecord(aiMgr.toolsManager) ? aiMgr.toolsManager : undefined;
    if (toolsMgr) {
      deleteRegistryKeys(toolsMgr.tools, meta.registeredAiTools);
    }
  }

  if (meta.registeredLlmProviders?.length) {
    const aiPlugin = (app.pm.get('ai') || app.pm.get('@nocobase/plugin-ai')) as unknown;
    const pluginAiMgr = isRecord(aiPlugin) && isRecord(aiPlugin.aiManager) ? aiPlugin.aiManager : undefined;
    if (pluginAiMgr) {
      deleteRegistryKeys(pluginAiMgr.llmProviders, meta.registeredLlmProviders);
    }
  }

  if (meta.registeredStorageTypes?.length) {
    const fmPlugin = (app.pm.get('file-manager') || app.pm.get('@nocobase/plugin-file-manager')) as unknown;
    if (isRecord(fmPlugin)) {
      deleteRegistryKeys(fmPlugin.storageTypes, meta.registeredStorageTypes);
    }
  }

  if (meta.registeredWorkflowInstructions?.length) {
    const wfPlugin = (app.pm.get('workflow') || app.pm.get('@nocobase/plugin-workflow')) as unknown;
    if (isRecord(wfPlugin)) {
      deleteRegistryKeys(wfPlugin.instructions, meta.registeredWorkflowInstructions);
    }
  }
}

function detachTrackedAppListeners(pluginInstance: object): void {
  const entries = trackedAppListeners.get(pluginInstance);
  if (!entries) {
    return;
  }
  for (const { emitter, eventName, listener } of entries) {
    emitter.removeListener(eventName, listener);
  }
  trackedAppListeners.delete(pluginInstance);
}

function wrapEmitterForTracking<T extends object>(emitter: T, recorded: TrackedListenerEntry[]): T {
  return new Proxy(emitter, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && (prop === 'on' || prop === 'once' || prop === 'addListener')) {
        return (eventName: string, listener: (...args: unknown[]) => void) => {
          (listener as unknown as Record<string, unknown>)._reinitializable = true;
          recorded.push({ emitter: target as unknown as EmitterLike, eventName, listener });
          return (target[prop as keyof T] as unknown as (ev: string, fn: (...a: unknown[]) => void) => unknown).call(
            target,
            eventName,
            listener,
          );
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function createTrackedAppProxy(app: Application, recorded: TrackedListenerEntry[]): Application {
  let wrappedDb: unknown;
  let wrappedDbSource: unknown;
  const appProxy = wrapEmitterForTracking(app, recorded);
  return new Proxy(appProxy, {
    get(target, prop, receiver) {
      if (prop === 'db') {
        const rawDb = Reflect.get(app, 'db', app);
        if (isRecord(rawDb) && typeof rawDb.removeListener === 'function') {
          if (wrappedDbSource !== rawDb) {
            wrappedDbSource = rawDb;
            wrappedDb = wrapEmitterForTracking(rawDb, recorded);
          }
          return wrappedDb;
        }
        return rawDb;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

export function attachTrackedAppProxy(app: Application, pluginInstance: object): Application {
  const recorded: TrackedListenerEntry[] = [];
  const scopedApp = createTrackedAppProxy(app, recorded);
  (pluginInstance as { app?: Application }).app = scopedApp;
  trackedAppListeners.set(pluginInstance, recorded);
  return scopedApp;
}

// Wraps HotReloadablePlugin instances at boot (before PluginManager runs load()) so the very first hot-swap can
// detach listeners registered during initial startup.
export function installHotReloadListenerTracking(app: Application): void {
  if (!isRecord(app) || installedTrackingApps.has(app)) {
    return;
  }
  installedTrackingApps.add(app);

  const maybeTrackPlugin = (candidate: unknown) => {
    if (!isHotReloadablePlugin(candidate) || trackedAppListeners.has(candidate)) {
      return;
    }
    const rec = candidate as unknown as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name : '';
    const pkgName = isRecord(rec.options) && typeof rec.options.packageName === 'string' ? rec.options.packageName : '';
    if (PROTECTED_HOT_RELOAD_PLUGINS.has(name) || PROTECTED_HOT_RELOAD_PLUGINS.has(pkgName)) {
      return;
    }
    attachTrackedAppProxy(app, candidate);
  };

  const getPluginsFn = isRecord(app.pm)
    ? (app.pm as unknown as { getPlugins?: () => Map<unknown, unknown> }).getPlugins
    : undefined;
  if (typeof getPluginsFn === 'function') {
    for (const plugin of getPluginsFn.call(app.pm).values()) {
      maybeTrackPlugin(plugin);
    }
  }

  const onBeforeLoadPlugin = (plugin: unknown) => {
    maybeTrackPlugin(plugin);
  };
  (onBeforeLoadPlugin as unknown as Record<string, unknown>)._reinitializable = true;
  if (typeof (app as unknown as { on?: (ev: string, fn: (p: unknown) => void) => void }).on === 'function') {
    (app as unknown as { on: (ev: string, fn: (p: unknown) => void) => void }).on(
      'beforeLoadPlugin',
      onBeforeLoadPlugin,
    );
  }
}

async function readDiskPackageJson(packageDir: string): Promise<Record<string, unknown>> {
  const raw = await fsp.readFile(path.join(packageDir, 'package.json'), 'utf8');
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : {};
}

type PluginCtor = new (app: Application, options?: Record<string, unknown>) => Plugin;

async function resolveFreshPluginConstructor(packageName: string, packageDir: string): Promise<PluginCtor> {
  const pkgJson = await readDiskPackageJson(packageDir);
  const mainEntry =
    typeof pkgJson.main === 'string' && pkgJson.main.trim() ? pkgJson.main.trim() : 'dist/server/index.js';
  const candidateMain = path.resolve(packageDir, mainEntry);

  let loaded: unknown;
  try {
    // Resolve from the verified storage/package directory first so a pre-existing node_modules directory cannot shadow it.
    loaded = await importModule(candidateMain);
  } catch {
    loaded = await importModule(packageName);
  }

  if (typeof loaded === 'function') {
    return loaded as PluginCtor;
  }
  if (isRecord(loaded) && typeof loaded.default === 'function') {
    return loaded.default as PluginCtor;
  }
  throw new Error(`Resolved module for "${packageName}" did not export a Plugin constructor.`);
}

export async function executeLocalHotReload(
  app: Application,
  params: {
    name: string;
    packageName: string;
    resolvedTier: 'client-only' | 'server-hot-swap' | 'stage-symlink';
    snapshotStore?: PluginSnapshotStore;
    moduleLoader?: (packageName: string, packageDir: string) => Promise<PluginCtor>;
  },
): Promise<NodeHotReloadAck> {
  const startedAt = Date.now();
  const nodeId = getLocalNodeId(app);
  const hostname = os.hostname();
  const role = getLocalRole();
  const store = params.snapshotStore || globalPluginSnapshotStore;
  const mutexKey = params.packageName || params.name;

  if (activePluginMutexes.has(mutexKey)) {
    return {
      nodeId,
      hostname,
      role,
      status: 'blocked',
      durationMs: Date.now() - startedAt,
      message: `Another hot-reload operation is already in progress for "${mutexKey}".`,
    };
  }

  activePluginMutexes.add(mutexKey);
  try {
    if (params.resolvedTier === 'stage-symlink') {
      if (role === 'sandbox') {
        return {
          nodeId,
          hostname,
          role,
          status: 'skipped',
          executedTier: 'stage-symlink',
          durationMs: Date.now() - startedAt,
          message: `Skipped symlink staging on sandbox node.`,
        };
      }
      const linked = await ensureNodeModulesSymlinkToStorage(params.packageName).catch(() => false);
      if (!linked) {
        return {
          nodeId,
          hostname,
          role,
          status: 'failed',
          executedTier: 'stage-symlink',
          restartRecommended: true,
          durationMs: Date.now() - startedAt,
          message: `Shared storage/plugins directory for "${params.packageName}" was not found on ${hostname}.`,
        };
      }
      evictPluginManagerStaticCaches(app.pm.constructor, params.name, params.packageName);
      return {
        nodeId,
        hostname,
        role,
        status: 'reloaded',
        executedTier: 'stage-symlink',
        durationMs: Date.now() - startedAt,
        message: `Linked staged plugin "${params.packageName}" on ${hostname}.`,
      };
    }

    if (params.resolvedTier === 'client-only' && role !== 'app') {
      return {
        nodeId,
        hostname,
        role,
        status: 'skipped',
        executedTier: 'client-only',
        durationMs: Date.now() - startedAt,
        message: `Skipped client bundle refresh on ${role} node.`,
      };
    }

    await ensureNodeModulesSymlinkToStorage(params.packageName).catch(() => false);
    const pkgDir = await resolveInstalledPluginDir(params.packageName, params.name);
    if (!pkgDir) {
      return {
        nodeId,
        hostname,
        role,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        message: `Package directory for "${params.packageName}" was not found on node ${hostname}.`,
      };
    }

    const existingPlugin = (app.pm.get(params.name) || app.pm.get(params.packageName)) as Plugin | undefined;
    const prevVersion =
      store.get(params.packageName)?.fingerprint.version ||
      (isRecord(existingPlugin?.options) && typeof existingPlugin?.options.version === 'string'
        ? existingPlugin.options.version
        : undefined);

    if (params.resolvedTier === 'client-only') {
      await touchClientBundlesForHashBust(pkgDir);
      const evictedUrls = evictPackageUrlsCache(params.packageName);
      const evictedPkgJson = await evictPluginPackageJsonCache(pkgDir, params.packageName);
      evictPluginManagerStaticCaches(app.pm.constructor, params.name, params.packageName);

      const diskFp = await computePluginFingerprints(pkgDir);
      if (existingPlugin && isRecord(existingPlugin.options)) {
        existingPlugin.options.version = diskFp.version;
        existingPlugin.options.packageJson = await readDiskPackageJson(pkgDir);
      }
      store.set({
        name: params.name,
        packageName: params.packageName,
        loadedAt: new Date().toISOString(),
        fingerprint: diskFp,
      });

      return {
        nodeId,
        hostname,
        role,
        status: 'reloaded',
        executedTier: 'client-only',
        previousVersion: prevVersion,
        currentVersion: diskFp.version,
        evictedCacheEntries: evictedUrls + evictedPkgJson,
        durationMs: Date.now() - startedAt,
        message: `Refreshed client bundle URLs and package metadata on ${hostname}.`,
      };
    }

    // Tier 2: Single-plugin in-memory server hot-swap
    if (!existingPlugin || !existingPlugin.enabled) {
      return {
        nodeId,
        hostname,
        role,
        status: 'skipped',
        executedTier: 'server-hot-swap',
        durationMs: Date.now() - startedAt,
        message: `Plugin "${params.name}" is not currently loaded/enabled on ${hostname}.`,
      };
    }

    if (!isHotReloadablePlugin(existingPlugin)) {
      return {
        nodeId,
        hostname,
        role,
        status: 'blocked',
        durationMs: Date.now() - startedAt,
        restartRecommended: true,
        message: `Plugin "${params.name}" does not implement HotReloadablePlugin contract on ${hostname}.`,
      };
    }

    const diskFingerprint = await computePluginFingerprints(pkgDir);
    const baseline = store.get(params.packageName);
    if (baseline && baseline.fingerprint.schemaHash !== diskFingerprint.schemaHash) {
      return {
        nodeId,
        hostname,
        role,
        status: 'blocked',
        durationMs: Date.now() - startedAt,
        restartRecommended: true,
        message: `Collection or migration changes detected on ${hostname}; Rolling Restart is required.`,
      };
    }

    const OldCtor = existingPlugin.constructor as typeof Plugin;
    const backupOptions = isRecord(existingPlugin.options) ? { ...existingPlugin.options } : {};
    const pmInternal = app.pm as unknown as {
      pluginInstances: Map<typeof Plugin, Plugin>;
      pluginAliases: Map<string, Plugin>;
    };

    await existingPlugin.beforeHotReload();
    detachTrackedAppListeners(existingPlugin);
    cleanupDeclaredRegistries(app, existingPlugin.hotReloadMeta);

    pmInternal.pluginInstances.delete(OldCtor);
    pmInternal.pluginAliases.delete(params.name);
    pmInternal.pluginAliases.delete(params.packageName);

    const evictedRequire = await evictPluginRequireCache(pkgDir, params.packageName);
    const evictedUrls = evictPackageUrlsCache(params.packageName);
    evictPluginManagerStaticCaches(app.pm.constructor, params.name, params.packageName);
    await touchClientBundlesForHashBust(pkgDir);

    let newInstance: Plugin | undefined;
    let NewCtor: PluginCtor | undefined;

    try {
      const freshPkgJson = await readDiskPackageJson(pkgDir);
      const nextOptions: Record<string, unknown> = {
        ...backupOptions,
        name: params.name,
        packageName: params.packageName,
        packageJson: freshPkgJson,
        version: typeof freshPkgJson.version === 'string' ? freshPkgJson.version : diskFingerprint.version,
        enabled: true,
        hotReloading: true,
      };

      const loader = params.moduleLoader || resolveFreshPluginConstructor;
      NewCtor = await loader(params.packageName, pkgDir);

      const recordedListeners: TrackedListenerEntry[] = [];
      const scopedApp = createTrackedAppProxy(app, recordedListeners);
      newInstance = new NewCtor(scopedApp, nextOptions);
      trackedAppListeners.set(newInstance, recordedListeners);

      pmInternal.pluginInstances.set(NewCtor as unknown as typeof Plugin, newInstance);
      pmInternal.pluginAliases.set(params.name, newInstance);
      pmInternal.pluginAliases.set(params.packageName, newInstance);

      await newInstance.afterAdd();
      await newInstance.beforeLoad();
      const loadAiCandidate = (newInstance as unknown as { loadAI?: () => Promise<void> }).loadAI;
      if (typeof loadAiCandidate === 'function') {
        await loadAiCandidate.call(newInstance);
      }
      await newInstance.load();
      newInstance.state.loaded = true;

      store.set({
        name: params.name,
        packageName: params.packageName,
        loadedAt: new Date().toISOString(),
        fingerprint: diskFingerprint,
      });

      return {
        nodeId,
        hostname,
        role,
        status: 'reloaded',
        executedTier: 'server-hot-swap',
        previousVersion: prevVersion,
        currentVersion: diskFingerprint.version,
        evictedCacheEntries: evictedRequire + evictedUrls,
        durationMs: Date.now() - startedAt,
        message: `Hot-swapped server and client runtime for "${params.name}" on ${hostname}.`,
      };
    } catch (reloadErr: unknown) {
      const errMsg = reloadErr instanceof Error ? reloadErr.message : String(reloadErr);
      app.logger.error(`[ClusterManager] Hot-swap failed for "${params.name}", attempting rollback: ${errMsg}`);

      if (newInstance) {
        detachTrackedAppListeners(newInstance);
      }
      if (NewCtor) {
        pmInternal.pluginInstances.delete(NewCtor as unknown as typeof Plugin);
      }

      // Restore previous instance on a tracked app proxy so a later retry can cleanly detach rollback listeners.
      attachTrackedAppProxy(app, existingPlugin);
      pmInternal.pluginInstances.set(OldCtor, existingPlugin);
      pmInternal.pluginAliases.set(params.name, existingPlugin);
      pmInternal.pluginAliases.set(params.packageName, existingPlugin);
      try {
        await existingPlugin.beforeLoad();
        await existingPlugin.load();
      } catch (rollbackErr: unknown) {
        const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
        app.logger.error(`[ClusterManager] Rollback load() also failed for "${params.name}": ${rbMsg}`);
      }

      return {
        nodeId,
        hostname,
        role,
        status: 'failed',
        executedTier: 'server-hot-swap',
        previousVersion: prevVersion,
        durationMs: Date.now() - startedAt,
        restartRecommended: true,
        message: `Hot-swap failed and rolled back on ${hostname}: ${errMsg}`,
      };
    }
  } finally {
    activePluginMutexes.delete(mutexKey);
  }
}

export async function recordNodeHotReloadAck(
  app: Application,
  requestId: string,
  ack: NodeHotReloadAck,
): Promise<void> {
  const redis = getRedisClient(app);
  if (!redis || !requestId) {
    return;
  }
  const key = `${HOT_RELOAD_ACK_PREFIX}${requestId}:${ack.nodeId}`;
  await redis.sendCommand(['SET', key, JSON.stringify(ack), 'EX', '60']);
}

export async function orchestratePluginHotReload(params: {
  app: Application;
  nodeRegistry?: RedisNodeRegistry | null;
  name: string;
  packageName: string;
  dbVersion?: string;
  mode?: HotReloadMode;
  scope?: HotReloadScope;
  snapshotStore?: PluginSnapshotStore;
}): Promise<HotReloadExecutionSummary> {
  const {
    app,
    nodeRegistry,
    name,
    packageName,
    dbVersion,
    mode = 'auto',
    scope = 'cluster',
    snapshotStore = globalPluginSnapshotStore,
  } = params;
  const requestId = randomUUID();
  const loadedInstance = app.pm.get(name) || app.pm.get(packageName);

  const inspection = await snapshotStore.inspectPlugin({
    name,
    packageName,
    dbVersion,
    loadedInstance,
  });

  if (inspection.protected) {
    return {
      success: false,
      requestId,
      name,
      packageName,
      requestedMode: mode,
      resolvedTier: 'rolling-restart',
      pendingChanges: inspection.pendingChanges,
      restartRequired: true,
      fallbackReason: inspection.blockedReason,
      nodes: [],
    };
  }

  if (inspection.pendingChanges === 'schema-changed') {
    return {
      success: false,
      requestId,
      name,
      packageName,
      requestedMode: mode,
      resolvedTier: 'rolling-restart',
      pendingChanges: 'schema-changed',
      restartRequired: true,
      fallbackReason: inspection.blockedReason,
      nodes: [],
    };
  }

  let effectiveTier: ReloadTier;
  if (mode === 'client-only') {
    effectiveTier = 'client-only';
  } else if (mode === 'server-hot-swap') {
    effectiveTier = inspection.hotReloadContractSupported ? 'server-hot-swap' : 'rolling-restart';
  } else {
    // mode === 'auto'
    if (inspection.pureClientPlugin || inspection.pendingChanges === 'client-only') {
      effectiveTier = 'client-only';
    } else if (inspection.hotReloadContractSupported) {
      effectiveTier = 'server-hot-swap';
    } else if (inspection.pendingChanges === 'none') {
      effectiveTier = 'client-only';
    } else {
      effectiveTier = 'rolling-restart';
    }
  }

  if (effectiveTier === 'rolling-restart') {
    return {
      success: false,
      requestId,
      name,
      packageName,
      requestedMode: mode,
      resolvedTier: 'rolling-restart',
      pendingChanges: inspection.pendingChanges,
      restartRequired: true,
      fallbackReason:
        inspection.blockedReason ||
        `Plugin "${name}" modifies stateful server hooks without HotReloadablePlugin support; execute a Rolling Restart instead.`,
      nodes: [],
    };
  }

  const localNodeId = getLocalNodeId(app);
  const pubSub = (
    app as unknown as { pubSubManager?: { adapter?: unknown; publish: (ch: string, msg: string) => Promise<void> } }
  ).pubSubManager;
  const redis = getRedisClient(app);

  const localAck = await executeLocalHotReload(app, {
    name,
    packageName,
    resolvedTier: effectiveTier,
    snapshotStore,
  });

  // Update version column in applicationPlugins when disk version changed
  if (localAck.status === 'reloaded' && localAck.currentVersion) {
    try {
      const repo = app.db.getRepository('applicationPlugins');
      await repo.update({
        filter: { name },
        values: { version: localAck.currentVersion },
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      app.logger.warn(`[ClusterManager] Could not update applicationPlugins version for "${name}": ${msg}`);
    }
  }

  const canBroadcastCluster =
    scope === 'cluster' && Boolean(pubSub?.adapter) && Boolean(redis) && Boolean(nodeRegistry);
  if (!canBroadcastCluster || !pubSub || !redis || !nodeRegistry) {
    return {
      success: localAck.status === 'reloaded' || localAck.status === 'skipped',
      requestId,
      name,
      packageName,
      requestedMode: mode,
      resolvedTier: effectiveTier,
      pendingChanges: 'none',
      restartRequired: Boolean(localAck.restartRecommended),
      nodes: [localAck],
    };
  }

  await recordNodeHotReloadAck(app, requestId, localAck);

  const clusterNodes = await nodeRegistry.getNodes();
  const expectedPeerIds = clusterNodes
    .filter((n: Record<string, unknown>) => {
      const id = String(n.id || '');
      if (!id || id === localNodeId) {
        return false;
      }
      const peerRole = getNodeRoleFrom({
        workerMode: typeof n.workerMode === 'string' ? n.workerMode : undefined,
        appRole: typeof n.appRole === 'string' ? n.appRole : undefined,
        isSandbox: Boolean(n.isSandbox),
      });
      if (effectiveTier === 'client-only' && peerRole !== 'app') {
        return false;
      }
      return peerRole !== 'sandbox';
    })
    .map((n: Record<string, unknown>) => String(n.id));

  if (expectedPeerIds.length === 0) {
    return {
      success: localAck.status === 'reloaded' || localAck.status === 'skipped',
      requestId,
      name,
      packageName,
      requestedMode: mode,
      resolvedTier: effectiveTier,
      pendingChanges: 'none',
      restartRequired: Boolean(localAck.restartRecommended),
      nodes: [localAck],
    };
  }

  const command: HotReloadPubSubCommand = {
    requestId,
    name,
    packageName,
    resolvedTier: effectiveTier,
    coordinatorNodeId: localNodeId,
  };
  await pubSub.publish(HOT_RELOAD_PUBSUB_CHANNEL, JSON.stringify(command));

  const collectedAcks = new Map<string, NodeHotReloadAck>([[localNodeId, localAck]]);
  const deadline = Date.now() + CLUSTER_ACK_TIMEOUT_MS;

  while (Date.now() < deadline && collectedAcks.size < expectedPeerIds.length + 1) {
    for (const peerId of expectedPeerIds) {
      if (collectedAcks.has(peerId)) {
        continue;
      }
      const rawAck = await redis.sendCommand(['GET', `${HOT_RELOAD_ACK_PREFIX}${requestId}:${peerId}`]);
      if (typeof rawAck === 'string' && rawAck) {
        try {
          const parsed = JSON.parse(rawAck) as NodeHotReloadAck;
          collectedAcks.set(peerId, parsed);
        } catch {
          // Ignore malformed ack
        }
      }
    }
    if (collectedAcks.size < expectedPeerIds.length + 1) {
      await sleep(CLUSTER_ACK_POLL_MS);
    }
  }

  for (const peerId of expectedPeerIds) {
    if (!collectedAcks.has(peerId)) {
      collectedAcks.set(peerId, {
        nodeId: peerId,
        hostname: peerId,
        role: 'app',
        status: 'failed',
        durationMs: CLUSTER_ACK_TIMEOUT_MS,
        restartRecommended: true,
        message: `Timed out waiting for hot-reload acknowledgment from node ${peerId}.`,
      });
    }
  }

  const nodes = [...collectedAcks.values()];
  const hasFailure = nodes.some((n) => n.status === 'failed' || n.status === 'blocked');
  const restartRequired = nodes.some((n) => Boolean(n.restartRecommended));

  return {
    success: !hasFailure,
    requestId,
    name,
    packageName,
    requestedMode: mode,
    resolvedTier: effectiveTier,
    pendingChanges: hasFailure ? inspection.pendingChanges : 'none',
    restartRequired,
    fallbackReason: hasFailure ? 'One or more cluster nodes failed or blocked hot-reload.' : undefined,
    nodes,
  };
}

// Broadcasts symlink creation to peer HA nodes when a brand-new plugin is staged so `pm:enable` works cluster-wide
// when storage/plugins is shared, or surfaces restartRequired when peer nodes cannot see the unpacked directory.
export async function orchestratePluginStageSymlink(params: {
  app: Application;
  nodeRegistry?: RedisNodeRegistry | null;
  name: string;
  packageName: string;
}): Promise<{ allPeersLinked: boolean; multiNodeUnverified: boolean; nodes: NodeHotReloadAck[] }> {
  const { app, nodeRegistry, name, packageName } = params;
  const localAck = await executeLocalHotReload(app, {
    name,
    packageName,
    resolvedTier: 'stage-symlink',
  });
  if (!nodeRegistry) {
    return { allPeersLinked: localAck.status === 'reloaded', multiNodeUnverified: false, nodes: [localAck] };
  }

  const localNodeId = getLocalNodeId(app);
  const clusterNodes = await nodeRegistry.getNodes();
  const expectedPeerIds = clusterNodes
    .filter((n: Record<string, unknown>) => {
      const id = String(n.id || '');
      if (!id || id === localNodeId || n.status === 'offline') {
        return false;
      }
      const peerRole = getNodeRoleFrom({
        workerMode: typeof n.workerMode === 'string' ? n.workerMode : undefined,
        appRole: typeof n.appRole === 'string' ? n.appRole : undefined,
        isSandbox: Boolean(n.isSandbox),
      });
      return peerRole !== 'sandbox';
    })
    .map((n: Record<string, unknown>) => String(n.id));

  if (expectedPeerIds.length === 0) {
    return { allPeersLinked: localAck.status === 'reloaded', multiNodeUnverified: false, nodes: [localAck] };
  }

  const pubSub = (
    app as unknown as { pubSubManager?: { adapter?: unknown; publish: (ch: string, msg: string) => Promise<void> } }
  ).pubSubManager;
  const redis = getRedisClient(app);
  if (!pubSub?.adapter || !redis) {
    return { allPeersLinked: false, multiNodeUnverified: true, nodes: [localAck] };
  }

  const requestId = randomUUID();
  await recordNodeHotReloadAck(app, requestId, localAck);
  const command: HotReloadPubSubCommand = {
    requestId,
    name,
    packageName,
    resolvedTier: 'stage-symlink',
    coordinatorNodeId: localNodeId,
  };
  await pubSub.publish(HOT_RELOAD_PUBSUB_CHANNEL, JSON.stringify(command));

  const collectedAcks = new Map<string, NodeHotReloadAck>([[localNodeId, localAck]]);
  const deadline = Date.now() + CLUSTER_ACK_TIMEOUT_MS;
  while (Date.now() < deadline && collectedAcks.size < expectedPeerIds.length + 1) {
    for (const peerId of expectedPeerIds) {
      if (collectedAcks.has(peerId)) continue;
      const rawAck = await redis.sendCommand(['GET', `${HOT_RELOAD_ACK_PREFIX}${requestId}:${peerId}`]);
      if (typeof rawAck === 'string' && rawAck) {
        try {
          collectedAcks.set(peerId, JSON.parse(rawAck) as NodeHotReloadAck);
        } catch {
          // Ignore malformed ack
        }
      }
    }
    if (collectedAcks.size < expectedPeerIds.length + 1) {
      await sleep(CLUSTER_ACK_POLL_MS);
    }
  }

  for (const peerId of expectedPeerIds) {
    if (!collectedAcks.has(peerId)) {
      collectedAcks.set(peerId, {
        nodeId: peerId,
        hostname: peerId,
        role: 'app',
        status: 'failed',
        executedTier: 'stage-symlink',
        durationMs: CLUSTER_ACK_TIMEOUT_MS,
        restartRecommended: true,
        message: `Timed out waiting for symlink acknowledgment from node ${peerId}.`,
      });
    }
  }

  const nodes = [...collectedAcks.values()];
  const allPeersLinked = nodes.every((n) => n.status === 'reloaded' || n.status === 'skipped');
  return { allPeersLinked, multiNodeUnverified: false, nodes };
}
