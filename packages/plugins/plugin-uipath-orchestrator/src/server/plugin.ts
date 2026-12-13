// SPDX-License-Identifier: Apache-2.0

/**
 * UiPath Orchestrator Plugin — Server
 *
 * Architecture follows plugin-n8n pattern:
 * - Collections for persistent data (instances, folders cache, alert rules, webhook events, audit logs)
 * - Resource actions as proxy to UiPath Orchestrator API
 * - Background polling for dashboard metrics (with distributed cache lock)
 * - Webhook receiver for realtime events
 * - AI tools integration (optional)
 * - ACL snippet for permission control
 * - Secret masking middleware
 */

import { Plugin } from '@nocobase/server';
import { resolve } from 'path';
import { DEFAULT_UIPATH_SCOPES, UiPathApiClient } from './services/UiPathApiClient';
import type { UiPathInstanceConfig, FolderContext, DashboardSnapshot } from './services/types';

import { createInstanceActions } from './actions/instances';
import { createFolderActions } from './actions/folders';
import { createJobActions } from './actions/jobs';
import { createRobotLogActions } from './actions/robotLogs';
import { createQueueActions } from './actions/queues';
import { createProcessActions } from './actions/processes';
import { createAssetActions } from './actions/assets';
import {
  createStatsActions,
  normalizeCountStats,
  normalizeSessionsStats,
  resolveMetricValueFromSnapshot,
} from './actions/stats';
import { createTriggerActions } from './actions/triggers';
import { createCorrelationActions } from './actions/correlations';
import { createProcessMonitorActions } from './actions/processMonitor';
import {
  createUsersActions,
  createRobotActions,
  createMachineActions,
  createSessionActions,
} from './actions/usersRobots';
import { createCustomApiActions } from './actions/customApi';
import { createUiPathTools } from './tools/uipath-tools';
import { UiPathWebhookVerifier } from './services/UiPathWebhookVerifier';
import { runWithDistributedLock } from './services/ha-lock';

// ─── Cache for dashboard snapshots ─────────────────────────────────
const MAX_SNAPSHOT_HISTORY = 60; // ~30 min at 30s interval

export class PluginUiPathOrchestratorServer extends Plugin {
  declare app: any;
  get db(): any {
    return super.db;
  }
  get name(): string {
    return this.options.name;
  }
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private clientCache = new Map<number, UiPathApiClient>();

  // ─── API Client Factory ────────────────────────────────────────────

  async getApiClient(instanceId?: number | string): Promise<UiPathApiClient> {
    const repo = this.db.getRepository('uipathInstances');
    let instance: any;

    const hasExplicitInstanceId = instanceId !== undefined && instanceId !== null && instanceId !== '';

    if (hasExplicitInstanceId) {
      const explicitId = Number(instanceId);
      if (!Number.isFinite(explicitId)) {
        throw new Error(`Invalid UiPath instance ID: ${instanceId}`);
      }
      instance = await repo.findOne({ filter: { id: explicitId } });
      if (!instance) {
        throw new Error(`UiPath instance not found: ${instanceId}`);
      }
    }
    if (!instance) {
      instance = await repo.findOne({ filter: { isDefault: true, enabled: true } });
    }
    if (!instance) {
      instance = await repo.findOne({ filter: { enabled: true } });
    }
    if (!instance) {
      throw new Error('No UiPath instance configured. Please add an instance first.');
    }

    const id = Number(instance.get('id'));

    // Check client cache
    const cachedClient = this.clientCache.get(id);
    if (cachedClient) {
      return cachedClient;
    }

    const config: UiPathInstanceConfig = {
      id,
      name: instance.get('name') as string,
      deploymentType: (instance.get('deploymentType') as 'cloud' | 'onPrem') || 'cloud',
      baseUrl: instance.get('baseUrl') as string,
      accountLogicalName: instance.get('accountLogicalName') as string,
      tenantLogicalName: instance.get('tenantLogicalName') as string,
      tenantName: instance.get('tenantName') as string,
      apiBaseUrl: instance.get('apiBaseUrl') as string,
      tokenUrl: instance.get('tokenUrl') as string,
      clientId: instance.get('clientId') as string,
      clientSecret: instance.get('clientSecret') as string,
      scopes: (instance.get('scopes') as string) || DEFAULT_UIPATH_SCOPES,
      defaultFolderId: instance.get('defaultFolderId') as number,
      defaultFolderKey: instance.get('defaultFolderKey') as string,
      defaultFolderPath: instance.get('defaultFolderPath') as string,
      ignoreSsl: instance.get('ignoreSsl') as boolean,
    };

    const client = new UiPathApiClient(config);
    this.clientCache.set(id, client);
    return client;
  }

  /** Invalidate client cache for an instance (e.g., after credential update or destroy). */
  invalidateClientCache(instanceId: number, broadcast = true) {
    const existing = this.clientCache.get(instanceId);
    this.clientCache.delete(instanceId);
    if (existing) {
      existing.close().catch(() => {});
    }
    if (broadcast) {
      this.app.syncMessageManager?.publish?.('uipath:invalidateClient', { instanceId }).catch?.(() => {});
    }
  }

  async getDefaultInstanceId(): Promise<number | null> {
    const repo = this.db.getRepository('uipathInstances');
    const inst = await repo.findOne({ filter: { isDefault: true, enabled: true } });
    return inst ? Number(inst.get('id')) : null;
  }

  // ─── Audit Logging ─────────────────────────────────────────────────

  async auditLog(
    ctx: any,
    entry: {
      action: string;
      resourceType: string;
      resourceId: string;
      instanceId: number;
      folder?: FolderContext;
      details?: any;
      status?: string;
      errorMessage?: string;
    },
  ) {
    try {
      const user = ctx.state?.currentUser;
      await this.db.getRepository('uipathAuditLogs').create({
        values: {
          instanceId: entry.instanceId,
          userId: user?.id,
          userName: user?.nickname || user?.username || 'system',
          action: entry.action,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          folderId: entry.folder?.folderId,
          folderName: entry.folder?.folderPath,
          details: entry.details,
          status: entry.status || 'success',
          errorMessage: entry.errorMessage,
        },
      });
    } catch (err) {
      this.app.logger.debug(`[plugin-uipath] Audit log error: ${err}`);
    }
  }

  // ─── Webhook Event Handler ─────────────────────────────────────────

  onWebhookEvent(instanceId: number, eventType: string, _payload: any) {
    // Log event type for debugging and monitoring
    this.app.logger.info(`[plugin-uipath] Webhook event: ${eventType} for instance ${instanceId}`);
    this.app.logger.debug(`[plugin-uipath] Webhook payload: ${JSON.stringify(_payload).slice(0, 500)}`);
    // Invalidate relevant cache on webhook event
    const cacheKey = `uipath-dashboard:${instanceId}`;
    this.app.cache.del(cacheKey).catch(() => {});
  }

  // ─── Plugin Lifecycle ──────────────────────────────────────────────

  async load() {
    // Import collections
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });

    // Register resource actions
    this.app.resourceManager.define({ name: 'uipathInstanceActions', actions: createInstanceActions(this) });
    this.app.resourceManager.define({ name: 'uipathFolders', actions: createFolderActions(this) });
    this.app.resourceManager.define({ name: 'uipathJobs', actions: createJobActions(this) });
    this.app.resourceManager.define({ name: 'uipathRobotLogs', actions: createRobotLogActions(this) });
    this.app.resourceManager.define({ name: 'uipathQueues', actions: createQueueActions(this) });
    this.app.resourceManager.define({ name: 'uipathProcesses', actions: createProcessActions(this) });
    this.app.resourceManager.define({ name: 'uipathAssets', actions: createAssetActions(this) });
    this.app.resourceManager.define({ name: 'uipathStats', actions: createStatsActions(this) });
    this.app.resourceManager.define({ name: 'uipathTriggers', actions: createTriggerActions(this) });
    this.app.resourceManager.define({ name: 'uipathUsers', actions: createUsersActions(this) });
    this.app.resourceManager.define({ name: 'uipathRobots', actions: createRobotActions(this) });
    this.app.resourceManager.define({ name: 'uipathMachines', actions: createMachineActions(this) });
    this.app.resourceManager.define({ name: 'uipathSessions', actions: createSessionActions(this) });
    this.app.resourceManager.define({ name: 'uipathCustomApi', actions: createCustomApiActions(this) });
    this.app.resourceManager.define({ name: 'uipathCorrelations', actions: createCorrelationActions(this) });
    this.app.resourceManager.define({ name: 'uipathProcessMonitor', actions: createProcessMonitorActions(this) });
    this.registerWebhookRawBodyMiddleware();

    // ACL
    this.app.acl.registerSnippet({
      name: `pm.${this.name}`,
      actions: [
        'uipathInstances:*',
        'uipathFoldersCache:*',
        'uipathAlertRules:*',
        'uipathMonitorProcesses:*',
        'uipathMonitorProcessSteps:*',
        'uipathWebhookEvents:list',
        'uipathAuditLogs:list',
        'uipathInstanceActions:testConnection',
        'uipathFolders:list',
        'uipathFolders:sync',
        'uipathFolders:setDefault',
        'uipathJobs:list',
        'uipathJobs:get',
        'uipathRobotLogs:list',
        'uipathRobotLogs:search',
        'uipathRobotLogs:count',
        'uipathRobotLogs:traceQueueItem',
        'uipathQueues:definitions',
        'uipathQueues:items',
        'uipathQueues:getItem',
        'uipathQueues:processingHistory',
        'uipathQueues:traceLogs',
        'uipathProcesses:list',
        'uipathProcesses:get',
        'uipathProcesses:getArgs',
        'uipathAssets:list',
        'uipathAssets:get',
        'uipathStats:dashboard',
        'uipathStats:jobsStats',
        'uipathStats:sessionsStats',
        'uipathStats:countStats',
        'uipathStats:licenseStats',
        'uipathTriggers:processSchedules',
        'uipathUsers:list',
        'uipathRobots:list',
        'uipathMachines:list',
        'uipathSessions:list',
        'uipathCustomApi:proxy',
        'uipathCorrelations:fromLog',
        'uipathCorrelations:fromQueueItem',
        'uipathCorrelations:fromJob',
        'uipathProcessMonitor:snapshot',
      ],
    });
    this.app.acl.allow('uipathWebhooks', 'receive', 'public');

    // Prevent masked secret placeholders from overwriting stored secrets via API updates
    const sensitiveFields = ['clientSecret', 'webhookSecret', 'esPassword'];
    const isMaskedPlaceholder = (value: unknown): boolean =>
      typeof value === 'string' && (value === '********' || value.includes('•'));

    this.app.resourceManager.use(async (ctx, next) => {
      if (ctx.action?.resourceName === 'uipathInstances' && ctx.action?.actionName === 'update') {
        const values = ctx.action.params?.values;
        if (values && typeof values === 'object') {
          for (const field of sensitiveFields) {
            if (isMaskedPlaceholder((values as Record<string, unknown>)[field])) {
              delete (values as Record<string, unknown>)[field];
            }
          }
        }
      }

      await next();

      if (ctx.action?.resourceName === 'uipathInstances' && ctx.body) {
        const strip = (item: any) => {
          if (item && typeof item === 'object') {
            for (const field of sensitiveFields) {
              if (item[field]) item[field] = '********';
              if (item.dataValues?.[field]) item.dataValues[field] = '********';
            }
          }
        };
        if (Array.isArray(ctx.body)) {
          ctx.body.forEach(strip);
        } else if (ctx.body?.data && Array.isArray(ctx.body.data)) {
          ctx.body.data.forEach(strip);
        } else if (ctx.body?.rows && Array.isArray(ctx.body.rows)) {
          ctx.body.rows.forEach(strip);
        } else {
          strip(ctx.body);
        }
      }
    });

    // Invalidate client cache when instance is updated or destroyed (including across HA nodes)
    this.db.on('uipathInstances.afterUpdate', async (model: any) => {
      this.invalidateClientCache(Number(model.get('id')));
    });
    this.db.on('uipathInstances.afterDestroy', async (model: any) => {
      this.invalidateClientCache(Number(model.get('id')));
    });
    this.app.syncMessageManager?.subscribe?.('uipath:invalidateClient', async (message: { instanceId?: number }) => {
      if (typeof message?.instanceId === 'number' && Number.isFinite(message.instanceId)) {
        this.invalidateClientCache(message.instanceId, false);
      }
    });

    // Register AI tools (graceful)
    this.registerAITools();

    // Start polling after app started
    this.app.on('afterStart', () => {
      this.startPollingCron();
    });

    this.app.on('beforeStop', () => {
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      for (const client of this.clientCache.values()) {
        client.close().catch(() => {});
      }
      this.clientCache.clear();
    });
  }

  // ─── AI Tools ──────────────────────────────────────────────────────

  private registerAITools() {
    try {
      const aiManager = (this.app as any).aiManager;
      if (!aiManager?.toolsManager) {
        this.app.logger.info('[plugin-uipath] plugin-ai not available, skipping AI tool registration.');
        return;
      }
      const tools = createUiPathTools((instanceId) => this.getApiClient(instanceId));
      aiManager.toolsManager.registerTools(tools);
      this.app.logger.info('[plugin-uipath] AI tools registered successfully.');
    } catch (error) {
      this.app.logger.warn('[plugin-uipath] Failed to register AI tools:', error);
    }
  }

  // ─── Background Polling ────────────────────────────────────────────

  private registerWebhookRawBodyMiddleware() {
    this.app.use(
      async (ctx: any, next: any) => {
        if (ctx.method !== 'POST' || !ctx.path.includes('uipathWebhooks:receive')) {
          return next();
        }

        try {
          const instanceId = ctx.query?.instanceId || ctx.request.query?.instanceId;
          if (!instanceId) {
            ctx.status = 400;
            ctx.body = { error: 'instanceId is required' };
            return;
          }

          const parsedInstanceId = Number(instanceId);
          if (!Number.isInteger(parsedInstanceId) || parsedInstanceId <= 0) {
            ctx.status = 400;
            ctx.body = { error: 'Invalid instanceId' };
            return;
          }

          const rawBody = await readRawBody(ctx);
          const payload = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {};
          const signature = ctx.get('X-UiPath-Signature') || ctx.get('x-uipath-signature');

          const instance = await this.db.getRepository('uipathInstances').findOne({
            filter: { id: parsedInstanceId, enabled: true },
          });
          if (!instance) {
            ctx.status = 404;
            ctx.body = { error: 'Instance not found' };
            return;
          }

          const secret = (instance.get('webhookSecret') as string | null)?.trim();
          if (!secret) {
            ctx.status = 403;
            ctx.body = { error: 'Webhook secret is not configured for this instance' };
            return;
          }
          if (!UiPathWebhookVerifier.verify(secret, signature || '', rawBody)) {
            ctx.status = 401;
            ctx.body = { error: 'Invalid signature' };
            return;
          }

          const eventType = UiPathWebhookVerifier.parseEventType(payload);
          const event = await this.db.getRepository('uipathWebhookEvents').create({
            values: {
              instanceId: parsedInstanceId,
              eventType,
              eventId: payload.EventId || null,
              tenantId: payload.TenantId || null,
              folderId: payload.FolderId || null,
              payload,
              status: 'pending',
            },
          });

          this.onWebhookEvent(parsedInstanceId, eventType, payload);

          // Mark as processed after successful handling
          await this.db.getRepository('uipathWebhookEvents').update({
            filter: { id: event.get('id') },
            values: { status: 'processed', processedAt: new Date() },
          });

          ctx.body = { received: true, eventType };
        } catch (error: any) {
          ctx.status = error?.statusCode || (error?.name === 'SyntaxError' ? 400 : 500);
          ctx.body = { error: error?.message || 'Webhook receive failed' };
        }
      },
      { tag: 'uipathWebhookRawBody', before: 'bodyParser' },
    );
  }

  private startPollingCron() {
    this.pollTimer = runWithDistributedLock(
      this.app,
      'uipath:poll-cron',
      async () => {
        try {
          const repo = this.db.getRepository('uipathInstances');
          const instances = await repo.find({ filter: { enabled: true, pollEnabled: true } });

          for (const instance of instances) {
            const id = Number(instance.get('id'));
            try {
              const client = await this.getApiClient(id);

              // Fetch dashboard snapshot and normalize CountStats[] arrays for alert evaluation
              const [rawJobsStats, rawSessionsStats] = await Promise.all([
                client.get('/api/Stats/GetJobsStats').catch(() => null),
                client.get('/api/Stats/GetSessionsStats').catch(() => null),
              ]);

              const snapshot: Partial<DashboardSnapshot> = {
                timestamp: Date.now(),
                jobsStats: normalizeCountStats(rawJobsStats) as unknown as DashboardSnapshot['jobsStats'],
                sessionsStats: normalizeSessionsStats(
                  rawSessionsStats,
                ) as unknown as DashboardSnapshot['sessionsStats'],
              };

              // Store in distributed cache
              const cacheKey = `uipath-dashboard:${id}`;
              const history = ((await this.app.cache.get(cacheKey)) as any[]) || [];
              history.push(snapshot);
              if (history.length > MAX_SNAPSHOT_HISTORY) {
                history.splice(0, history.length - MAX_SNAPSHOT_HISTORY);
              }
              await this.app.cache.set(cacheKey, history, 2 * 60 * 60 * 1000);

              // Evaluate alert rules
              await this.evaluateAlerts(id, snapshot);
            } catch (err) {
              this.app.logger.debug(`[plugin-uipath] Poll failed for instance ${id}: ${err}`);
            }
          }
        } catch (err) {
          this.app.logger.debug(`[plugin-uipath] Polling cron error: ${err}`);
        }
      },
      30_000, // 30s interval
    );
  }

  private async evaluateAlerts(instanceId: number, snapshot: any) {
    const repo = this.db.getRepository('uipathAlertRules');
    const rules = await repo.find({ filter: { instanceId, enabled: true } });

    for (const rule of rules) {
      const metric = rule.get('metric') as string;
      const operator = rule.get('operator') as string;
      const threshold = rule.get('threshold') as number;
      const windowMinutes = rule.get('windowMinutes') as number;
      const lastTriggered = rule.get('lastTriggeredAt') as Date | null;

      if (lastTriggered) {
        const elapsed = (Date.now() - new Date(lastTriggered).getTime()) / 60000;
        if (elapsed < windowMinutes) continue;
      }

      // Resolve metric value from snapshot
      const value = this.resolveMetricValue(metric, snapshot);
      if (value === undefined || value === null) continue;

      let breached = false;
      switch (operator) {
        case '>':
          breached = value > threshold;
          break;
        case '<':
          breached = value < threshold;
          break;
        case '>=':
          breached = value >= threshold;
          break;
        case '<=':
          breached = value <= threshold;
          break;
        case '==':
          breached = value === threshold;
          break;
      }

      if (!breached) continue;

      const alertMsg = `[UiPath Alert] ${rule.get('name')}: ${metric} ${operator} ${threshold} (current: ${value})`;
      const channel = rule.get('notifyChannel') as string;

      if (channel === 'webhook') {
        const webhookUrl = rule.get('webhookUrl') as string;
        if (webhookUrl) {
          fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              alert: rule.get('name'),
              metric,
              value,
              threshold,
              operator,
              instanceId,
              severity: rule.get('severity'),
            }),
          }).catch((err) => {
            this.app.logger.warn(`[plugin-uipath] Alert webhook failed: ${err}`);
          });
        }
      } else {
        this.app.logger.warn(alertMsg);
      }

      await repo.update({ filter: { id: rule.get('id') }, values: { lastTriggeredAt: new Date() } });
    }
  }

  private resolveMetricValue(metric: string, snapshot: unknown): number | undefined {
    return resolveMetricValueFromSnapshot(metric, snapshot);
  }

  async install() {}
}

const MAX_WEBHOOK_BODY_BYTES = 10 * 1024 * 1024;

function readRawBody(ctx: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let byteCount = 0;

    ctx.req.on('data', (chunk: Buffer) => {
      byteCount += chunk.length;
      if (byteCount > MAX_WEBHOOK_BODY_BYTES) {
        ctx.req.destroy();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    ctx.req.on('end', () => resolve(Buffer.concat(chunks)));
    ctx.req.on('error', reject);
  });
}

export default PluginUiPathOrchestratorServer;
