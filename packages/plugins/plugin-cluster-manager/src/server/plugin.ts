/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import * as os from 'os';
import path from 'path';
import { tasksActions } from './actions/tasks';
import { workflowActions } from './actions/workflow-executions';
import { redisActions } from './actions/redis-monitor';
import { aclCacheActions, createAclCacheMiddleware } from './actions/acl-cache';
import { clusterActions, readLocalLogs } from './actions/cluster-nodes';
import { getRedisClient } from './utils/redis';
import { getLocalNodeId, isWorkerMode } from './utils/node';
import { eventQueueActions } from './actions/event-queue-monitor';
import { lockActions } from './actions/lock-monitor';
import { cacheMonitorActions } from './actions/cache-monitor';
import { RedisPubSubAdapter } from './adapters/redis-pubsub-adapter';
import { RedisEventQueueAdapter } from './adapters/redis-event-queue-adapter';
import { RedisNodeRegistry } from './adapters/redis-node-registry';
import { RedisLockAdapter } from './adapters/redis-lock-adapter';
import { pluginOperationsActions } from './actions/plugin-operations';
import { packageManagerActions } from './actions/package-manager';
import { PackageManager } from './services/package-manager';
import { createListMetaCacheMiddleware } from './middlewares/listMetaCacheMiddleware';
import { registerCacheHooks } from './hooks/cacheInvalidationHooks';
import { collectLocalDoctorSnapshot, doctorActions } from './actions/doctor';
import { RedisWorkerIdAllocator } from './adapters/redis-worker-id-allocator';
import { healthActions, resetReadinessProbeCache, type ReadinessLifecycleState } from './actions/health';
import { createIdempotencyMiddleware } from './middlewares/idempotencyMiddleware';
import {
  executeLocalHotReload,
  globalPluginSnapshotStore,
  HOT_RELOAD_PUBSUB_CHANNEL,
  installHotReloadListenerTracking,
  isRecord,
  recordNodeHotReloadAck,
  type HotReloadPubSubCommand,
} from './services/plugin-hot-reload';

let restartInProgress = false;
let lastHandledRestartId = '';

function onReinitializable(app: unknown, eventName: string, listener: (...args: unknown[]) => unknown): void {
  (listener as unknown as Record<string, unknown>)._reinitializable = true;
  (app as { on: (ev: string, fn: (...a: unknown[]) => unknown) => void }).on(eventName, listener);
}

export class PluginClusterManagerServer extends Plugin {
  public nodeRegistry: RedisNodeRegistry;
  public workerIdAllocator: RedisWorkerIdAllocator | null = null;
  public readinessState: ReadinessLifecycleState = {
    afterStartAt: null,
    draining: false,
    drainReason: null,
    drainStartedAt: null,
  };

  public markDraining(reason: string): void {
    if (!this.readinessState.draining) {
      this.readinessState.draining = true;
      this.readinessState.drainReason = reason;
      this.readinessState.drainStartedAt = Date.now();
    }
    resetReadinessProbeCache(this.app);
  }

  private getPreStopDrainMs(): number {
    if (process.env.VITEST) return 0;
    const isWorker =
      isWorkerMode(process.env.WORKER_MODE) ||
      process.env.APP_ROLE === 'worker' ||
      process.env.APP_ROLE === 'sandbox' ||
      process.env.SKILL_HUB_SANDBOX === 'true';
    if (isWorker) return 0;
    const raw = process.env.CLUSTER_PRE_STOP_DRAIN_MS;
    if (raw === undefined || raw === '') return 8_000;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 8_000;
    return Math.min(Math.floor(parsed), 30_000);
  }

  async afterAdd() {
    // NocoBase asks workerIdAllocator for the Snowflake worker ID immediately
    // after the application-level beforeLoad event. Registering here guarantees
    // the Redis adapter exists before that allocation happens on every node.
    const workerRedisUrl = process.env.WORKER_ID_REDIS_URL || process.env.REDIS_URL;
    const allocatorState = this.app.workerIdAllocator as unknown as { adapter?: unknown };
    if (allocatorState.adapter) {
      this.app.logger.info('[ClusterManager] Worker ID allocator already registered; keeping the existing adapter.');
    } else if (workerRedisUrl) {
      this.workerIdAllocator = new RedisWorkerIdAllocator(workerRedisUrl, this.app.name, this.app.logger);
      this.app.workerIdAllocator.setAdapter(this.workerIdAllocator);
    } else {
      this.app.logger.warn(
        '[ClusterManager] WORKER_ID_REDIS_URL/REDIS_URL is missing; HA worker ID allocation is unavailable.',
      );
    }
  }

  async beforeLoad() {
    installHotReloadListenerTracking(this.app);
    // Core skips workerIdAllocator.getWorkerId() on soft-restart when _instanceId is already set, after disposeServices() released the lease.
    if (this.workerIdAllocator && !this.workerIdAllocator.getStatus().healthy) {
      const workerId = await this.workerIdAllocator.getWorkerId();
      this.app.setInstanceId(workerId);
    }
    await this.db.import({ directory: path.resolve(__dirname, 'collections') });
  }

  async load() {
    // Fix NocoBase core strategy resource permission check crash:
    // Attachments collection has "createdBy: true" options but lacks explicit 'createdById' metadata field registration.
    // When non-root roles upload attachments, core ACL merges 'own' filters (createdById) and calls checkFilterParams,
    // which throws a NoPermissionError because getField('createdById') returns undefined.
    // Registering 'createdById' explicitly as a metadata field on the attachments collection prevents this check from crashing.
    this.db.extendCollection({
      name: 'attachments',
      fields: [
        {
          type: 'bigInt',
          name: 'createdById',
        },
      ],
    });

    this.nodeRegistry = new RedisNodeRegistry(this.app);

    onReinitializable(this.app, 'afterStart', () => {
      this.readinessState = {
        afterStartAt: Date.now(),
        draining: false,
        drainReason: null,
        drainStartedAt: null,
      };
      resetReadinessProbeCache(this.app);
      this.nodeRegistry?.start();
      globalPluginSnapshotStore.captureAllEnabled(this.app).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.app.logger.warn(`[ClusterManager] Failed to capture initial plugin snapshots: ${msg}`);
      });

      // Automatically install packages on boot for worker / sandbox nodes
      const isWorker =
        isWorkerMode(process.env.WORKER_MODE) ||
        process.env.APP_ROLE === 'worker' ||
        process.env.APP_ROLE === 'sandbox' ||
        process.env.SKILL_HUB_SANDBOX === 'true';
      if (isWorker) {
        setTimeout(async () => {
          try {
            const repo = this.app.db.getRepository('workerPackagesConfigs');
            if (!repo) return;
            let config = await repo.findOne();
            if (!config) {
              // Create a mock config so PackageManager runs and populates Redis status
              config = { get: () => undefined };
            }
            if (config) {
              this.app.logger.info('[ClusterManager] Auto-installing configured packages on worker boot...');

              const { packagesFromConfig } = require('../shared/packages');

              const configured = packagesFromConfig({
                aptPackages: config.get('aptPackages'),
                pythonPackages: config.get('pythonPackages'),
                npmPackages: config.get('npmPackages'),
              });

              let custom = { python: [], node: [], npm: [] };
              try {
                const customRaw = config.get('customPackages');
                if (customRaw) custom = typeof customRaw === 'string' ? JSON.parse(customRaw) : customRaw;
              } catch (err) {
                // ignore
              }

              const unique = (arr: any[]) => Array.from(new Set(arr.filter(Boolean)));

              const packages = {
                apt: unique([...(configured.apt || [])]),
                npm: unique([...(configured.npm || []), ...(custom.node || []), ...(custom.npm || [])]),
                python: unique([...(configured.python || []), ...(custom.python || [])]),
              };

              const pm = new PackageManager(this.app);
              await pm.executeInstall({
                targetRole: 'all', // executeInstall will filter internally based on current role
                packages,
                registryConfig: {
                  aptMirrorUrl: config.get('aptMirrorUrl'),
                  npmRegistryUrl: config.get('npmRegistryUrl'),
                  pypiIndexUrl: config.get('pypiIndexUrl'),
                },
              });
            }
          } catch (err: any) {
            this.app.logger.error(`[ClusterManager] Failed to auto-install packages on boot: ${err.message}`);
          }
        }, 5000); // Wait 5 seconds after boot to ensure system stability before heavy installs
      }
    });

    onReinitializable(this.app, 'beforeReload', () => {
      this.readinessState.afterStartAt = null;
      resetReadinessProbeCache(this.app);
    });

    onReinitializable(this.app, 'beforeDestroy', async () => {
      const wasDraining = this.readinessState.draining;
      this.markDraining('beforeDestroy');
      const drainMs = this.getPreStopDrainMs();
      if (!wasDraining && drainMs > 0) {
        this.app.logger.info(
          `[ClusterManager] Entering pre-stop drain on ${os.hostname()} for ${drainMs}ms so HAProxy removes this node cleanly...`,
        );
        await new Promise((resolve) => setTimeout(resolve, drainMs));
      }
    });

    onReinitializable(this.app, 'beforeStop', () => {
      this.readinessState.afterStartAt = null;
      this.markDraining('beforeStop');
      this.nodeRegistry?.stop();
    });

    // Workflow hook to trace executing node
    this.app.db.on('executions.afterSave', async (model: any) => {
      if (isWorkerMode(process.env.WORKER_MODE)) {
        const id = model.get('id');
        const redis = getRedisClient(this.app);
        if (id && redis) {
          const appName = process.env.APP_NAME || (this.app as any).name || 'main';
          const nodeName = appName === os.hostname() ? appName : `${appName} (${os.hostname()})`;
          redis.sendCommand(['SET', `cluster-manager:exec-node:${id}`, nodeName, 'EX', '86400']).catch(() => {});
        }
      }
    });

    // Register Redis PubSub adapter if URL is configured and no adapter already set
    this.registerPubSubAdapter();
    await this.registerEventQueueAdapter();

    // Register missing Redis Lock adapter if running bare open-source core
    const lockMgr = this.app.lockManager as any;
    if (lockMgr && lockMgr.registry && !lockMgr.registry.get('redis') && !lockMgr.adapters.get('redis')) {
      lockMgr.registerAdapter('redis', {
        Adapter: RedisLockAdapter,
        options: {
          app: this.app,
          url: process.env.LOCK_ADAPTER_REDIS_URL || process.env.REDIS_URL,
        },
      });
      this.app.logger.info('[ClusterManager] Polyfilled RedisLockAdapter as an active distributed lock provider');
    }

    // Listen to remote restart commands and log requests
    const pubSub = (this.app as any).pubSubManager;
    if (pubSub) {
      const myNodeId = getLocalNodeId(this.app);

      // ── Log request handler: ONLY the targeted node receives this via dynamic channel ──
      pubSub.subscribe(`cluster-manager:log-request:${myNodeId}`, async (msg: string) => {
        try {
          const { requestId, targetNodeId, lines } = JSON.parse(msg);

          const redis = getRedisClient(this.app);
          if (!redis || !requestId) return;

          const logData = await readLocalLogs(this.app, lines || 200);
          const responseKey = `cluster-manager:log-response:${requestId}`;
          await redis.sendCommand(['SET', responseKey, JSON.stringify(logData), 'EX', '30']);
          this.app.logger.debug(`[ClusterManager] Served log request ${requestId} for ${targetNodeId}`);
        } catch (err: any) {
          this.app.logger.error(`[ClusterManager] Error handling log request: ${err.message}`);
        }
      });

      pubSub.subscribe(`cluster-manager:doctor-collect:${myNodeId}`, async (msg: string) => {
        const redis = getRedisClient(this.app);
        let requestId = '';
        try {
          const parsed = typeof msg === 'string' ? JSON.parse(msg) : msg;
          requestId = parsed.requestId;
          if (!redis || !requestId) return;

          const snapshot = await collectLocalDoctorSnapshot(this.app, {
            runId: parsed.runId,
            sinceMs: parsed.sinceMs,
            untilMs: parsed.untilMs,
            maxLines: parsed.maxLines,
          });
          await redis.sendCommand([
            'SET',
            `cluster-manager:doctor-response:${requestId}`,
            JSON.stringify(snapshot),
            'EX',
            '90',
          ]);
          this.app.logger.debug(`[ClusterManager] Served doctor snapshot request ${requestId}`);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.app.logger.error(`[ClusterManager] Error handling doctor snapshot request: ${message}`);
          if (redis && requestId) {
            const fallback = {
              nodeId: getLocalNodeId(this.app),
              collectedAt: new Date().toISOString(),
              error: message,
            };
            await redis
              .sendCommand([
                'SET',
                `cluster-manager:doctor-response:${requestId}`,
                JSON.stringify(fallback),
                'EX',
                '90',
              ])
              .catch(() => {});
          }
        }
      });
      // Package installation handler. PubSub delivers this to every node, and PackageManager
      // filters by the requested target role before executing anything locally.
      pubSub.subscribe('cluster-manager.install-packages', async (payload: any) => {
        try {
          const parsed = typeof payload === 'string' ? JSON.parse(payload) : payload;
          const packageManager = new PackageManager(this.app);
          await packageManager.executeInstall(parsed);
        } catch (err: any) {
          this.app.logger.error(`[ClusterManager] Error handling package install request: ${err.message}`);
        }
      });

      pubSub.subscribe(HOT_RELOAD_PUBSUB_CHANNEL, async (msg: string) => {
        try {
          const raw: unknown = typeof msg === 'string' ? JSON.parse(msg) : msg;
          if (!isRecord(raw)) {
            return;
          }
          const cmd = raw as unknown as HotReloadPubSubCommand;
          const localId = getLocalNodeId(this.app);
          if (!cmd.requestId || !cmd.name || !cmd.packageName || cmd.coordinatorNodeId === localId) {
            return;
          }
          const ack = await executeLocalHotReload(this.app, {
            name: cmd.name,
            packageName: cmd.packageName,
            resolvedTier: cmd.resolvedTier,
          });
          await recordNodeHotReloadAck(this.app, cmd.requestId, ack);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.app.logger.error(`[ClusterManager] Error handling plugin hot-reload message: ${message}`);
        }
      });

      pubSub.subscribe('cluster-manager:restart', (msg: unknown) => {
        try {
          let target = '';
          let mode = 'hard';
          let targetNodeId = '';
          let restartId = '';

          if (isRecord(msg)) {
            target = String(msg.hostname || msg.target || '');
            targetNodeId = String(msg.targetNodeId || '');
            mode = String(msg.mode || 'hard');
            restartId = String(msg.restartId || '');
          } else if (typeof msg === 'string') {
            if (msg.startsWith('{')) {
              const parsed = JSON.parse(msg) as Record<string, unknown>;
              target = String(parsed.hostname || parsed.target || '');
              targetNodeId = String(parsed.targetNodeId || '');
              mode = String(parsed.mode || 'hard');
              restartId = String(parsed.restartId || '');
            } else {
              target = msg;
            }
          }

          const myNodeId = getLocalNodeId(this.app);
          const shouldRestart = targetNodeId ? targetNodeId === myNodeId : target === os.hostname() || target === '*';
          if (shouldRestart) {
            if (restartInProgress || (restartId && restartId === lastHandledRestartId)) {
              return;
            }
            restartInProgress = true;
            if (restartId) {
              lastHandledRestartId = restartId;
            }
            this.markDraining(`${mode}-restart`);
            const drainMs = Math.max(this.getPreStopDrainMs(), 1_000);
            this.app.logger.warn(
              `[ClusterManager] Received ${mode} restart command for node ${os.hostname()}; draining readiness for ${drainMs}ms before restart...`,
            );
            const timer = setTimeout(() => {
              const runRestart = async () => {
                try {
                  if (mode === 'soft') {
                    this.app.logger.warn(`[ClusterManager] Triggering NocoBase Soft Restart...`);
                    await this.app.restart();
                  } else {
                    this.app.logger.warn(`[ClusterManager] Shutting down Node.js process for Hard Restart...`);
                    const forceExit = setTimeout(() => process.exit(1), 15_000);
                    forceExit.unref?.();
                    await this.app.stop();
                    process.exit(1);
                  }
                } catch (err: unknown) {
                  const reason = err instanceof Error ? err.message : String(err);
                  this.app.logger.error(`[ClusterManager] ${mode} restart failed on ${os.hostname()}: ${reason}`);
                } finally {
                  restartInProgress = false;
                }
              };
              runRestart().catch(() => {});
            }, drainMs);
            timer.unref?.();
          }
        } catch {
          this.app.logger.error(`[ClusterManager] Parse error for restart message`);
        }
      });
    }

    // Task management (reads asyncTasks table)
    this.app.resourcer.define({
      name: 'clusterManager',
      actions: {
        ...tasksActions,
        health: healthActions.liveness,
      },
    });
    this.app.acl.allow('clusterManager', 'health', 'public');

    // Workflow execution management (reads executions + jobs tables)
    this.app.resourcer.define({
      name: 'clusterManagerWorkflow',
      actions: workflowActions,
    });

    // Redis live metrics
    this.app.resourcer.define({
      name: 'clusterManagerRedis',
      actions: redisActions,
    });

    // ACL cache management
    this.app.resourcer.define({
      name: 'clusterManagerAclCache',
      actions: aclCacheActions,
    });

    // Cluster nodes & health
    this.app.resourcer.define({
      name: 'clusterManagerCluster',
      actions: clusterActions,
    });

    // Time-boxed diagnostic sessions and report download
    this.app.resourcer.define({
      name: 'clusterManagerDoctor',
      actions: doctorActions,
    });

    // Event queue monitoring
    this.app.resourcer.define({
      name: 'clusterManagerQueue',
      actions: eventQueueActions,
    });

    // Distributed lock monitoring
    this.app.resourcer.define({
      name: 'clusterManagerLock',
      actions: lockActions,
    });

    // Cache manager monitoring
    this.app.resourcer.define({
      name: 'clusterManagerCacheMgr',
      actions: cacheMonitorActions,
    });

    this.app.resourcer.define({
      name: 'clusterManagerHealth',
      actions: healthActions,
    });
    // Both probes must be reachable without auth: load balancers and the
    // docker healthcheck call readiness/liveness without a session token.
    this.app.acl.allow('clusterManagerHealth', 'liveness', 'public');
    this.app.acl.allow('clusterManagerHealth', 'readiness', 'public');

    // Package manager (installs apt/npm/python packages across nodes via PubSub)
    this.app.resourcer.define({
      name: 'workerPackages',
      actions: packageManagerActions,
    });

    // Plugin operations (batch deploy, hot-reload, force disable/remove application plugin records)
    this.app.resourcer.define({
      name: 'clusterManagerPlugins',
      actions: pluginOperationsActions,
    });

    // Install ACL cache middleware inside the ACL chain so cached permissions are not overwritten.
    const aclCacheMiddleware = createAclCacheMiddleware(this.app);
    (this.app as any).acl.use(aclCacheMiddleware, {
      tag: 'aclCache',
      before: 'core',
      after: 'allow-manager',
    });

    // Install collections:listMeta resource cache middleware after setCurrentRole
    const listMetaCacheMiddleware = createListMetaCacheMiddleware(this.app);
    this.app.resourcer.use(listMetaCacheMiddleware, {
      tag: 'listMetaCache',
      after: 'setCurrentRole',
    });

    // Register DB hooks for invalidating cache versions
    registerCacheHooks(this.app);

    // Must run after auth + ACL: keys are scoped by currentUser, and a replayed response skips next().
    this.app.resourcer.use(createIdempotencyMiddleware(this.app), {
      tag: 'clusterManagerIdempotency',
      after: 'acl',
    });

    // Admin-only access
    this.app.acl.registerSnippet({
      name: `pm.${this.name}`,
      actions: [
        'clusterManager:*',
        'clusterManagerWorkflow:*',
        'clusterManagerRedis:*',
        'clusterManagerAclCache:*',
        'clusterManagerCluster:*',
        'clusterManagerDoctor:*',
        'clusterManagerQueue:*',
        'clusterManagerLock:*',
        'clusterManagerCacheMgr:*',
        'workerPackages:*',
        'clusterManagerPlugins:*',
      ],
    });
  }

  private registerPubSubAdapter() {
    const url = process.env.PUBSUB_ADAPTER_REDIS_URL || process.env.REDIS_URL;
    if (!url) {
      this.app.logger.info(
        '[cluster-manager] PUBSUB_ADAPTER_REDIS_URL/REDIS_URL not set, skipping Redis PubSub adapter',
      );
      return;
    }

    // Don't override if another plugin already set an adapter
    const existingAdapter = (this.app.pubSubManager as any).adapter;
    if (existingAdapter) {
      this.app.logger.info('[cluster-manager] PubSub adapter already registered, skipping');
      return;
    }

    const adapter = new RedisPubSubAdapter(url, this.app.logger, this.app);
    this.app.pubSubManager.setAdapter(adapter);
    this.app.logger.info('[cluster-manager] Redis PubSub adapter registered');
  }

  private async registerEventQueueAdapter() {
    const enabled = process.env.QUEUE_ADAPTER === 'redis' || Boolean(process.env.QUEUE_ADAPTER_REDIS_URL);
    if (!enabled) {
      return;
    }

    const url = process.env.QUEUE_ADAPTER_REDIS_URL || process.env.REDIS_URL;
    if (!url) {
      this.app.logger.warn('[cluster-manager] QUEUE_ADAPTER=redis but QUEUE_ADAPTER_REDIS_URL/REDIS_URL is not set');
      return;
    }

    const eventQueue = this.app.eventQueue as any;
    const existingAdapter = eventQueue?.adapter;
    const existingName = existingAdapter?.constructor?.name;
    if (existingAdapter && existingName !== 'MemoryEventQueueAdapter') {
      this.app.logger.info(`[cluster-manager] EventQueue adapter already registered (${existingName}), skipping`);
      return;
    }

    const adapter = new RedisEventQueueAdapter({ app: this.app, url });
    const wasConnected = Boolean(eventQueue?.isConnected?.());
    if (wasConnected) {
      await eventQueue.close();
    }
    eventQueue.setAdapter(adapter);
    if (wasConnected) {
      await eventQueue.connect();
    }
    this.app.logger.info('[cluster-manager] Redis EventQueue adapter registered');
  }
}

export default PluginClusterManagerServer;
