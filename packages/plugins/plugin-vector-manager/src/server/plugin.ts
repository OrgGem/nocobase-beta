/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { IncomingMessage } from 'node:http';
import { Plugin } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import type Database from '@nocobase/database';
import { ConnectionService, createNocoBaseEnvBridge } from './connection';
import { CONFIG_ACTIONS, createConfigurationHandlers, protectConfigurationInputs } from './configuration';
import { authorizedBearer, isPlainObject, MAX_INGEST_BYTES, VectorManagerError } from './domain';
import {
  createDatabaseConnectionStore,
  ingestLogBatch,
  queryAudits,
  queryLogs,
  queryOverviewStats,
  runRetentionCleanup,
} from './store';

export const VIEW_ACTIONS = ['vectorManager:overview', 'vectorManager:logs', 'vectorManager:audit'];

type Handler = (ctx: Context, next: () => Promise<void>) => Promise<void>;

interface ReinitializableListener {
  (): Promise<void>;
  _reinitializable?: boolean;
}

export async function readIncomingStreamBounded(req: IncomingMessage, maxBytes = MAX_INGEST_BYTES): Promise<string> {
  const encoding = req.headers['content-encoding'];
  if (encoding && encoding !== 'identity') {
    throw new VectorManagerError(415, 'Unsupported content encoding');
  }
  const declaredLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    req.resume();
    throw new VectorManagerError(413, 'Ingest batch exceeds size limit');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) {
      req.resume();
      throw new VectorManagerError(413, 'Ingest batch exceeds size limit');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createIngestBodyMiddleware(apiPrefix: string, t: (key: string) => string) {
  const normalizedPrefix = apiPrefix.endsWith('/') ? apiPrefix.slice(0, -1) : apiPrefix;
  const targetPath = `${normalizedPrefix}/vectorManager:ingestLogs`;

  return async function vectorIngestBodyMiddleware(ctx: Context, next: () => Promise<void>) {
    if (ctx.path !== targetPath) {
      await next();
      return;
    }
    if (ctx.method !== 'POST') {
      ctx.throw(405, t('Method not allowed'));
    }
    try {
      const rawBody = await readIncomingStreamBounded(ctx.req, MAX_INGEST_BYTES);
      ctx.state.vectorIngestRawBody = rawBody;
      // Bypass koa-bodyparser and keep request.body empty so requestLogger never logs raw log batches.
      (ctx as unknown as Record<string, unknown>).disableBodyParser = true;
      (ctx.request as unknown as Record<string, unknown>).body = {};
    } catch (error) {
      if (error instanceof VectorManagerError) {
        ctx.throw(error.status, t(error.message));
      }
      throw error;
    }
    await next();
  };
}

export function createHandlers(options: {
  connection: ConnectionService;
  db: Database;
  t: (key: string) => string;
}): Record<string, Handler> {
  const { connection, db, t } = options;

  return {
    async overview(ctx, next) {
      if (ctx.method !== 'GET') ctx.throw(405, t('Method not allowed'));
      try {
        const [probeState, stats] = await Promise.all([connection.probeCurrent(), queryOverviewStats(db)]);
        ctx.body = {
          configured: probeState.configured,
          reachable: probeState.probe.reachable,
          vectorHealthy: probeState.probe.vectorHealthy,
          metricsAvailable: probeState.probe.metricsAvailable,
          metrics: probeState.probe.metrics,
          summary: stats.summary,
          logBytes: stats.logBytes,
          retentionDays: probeState.retentionDays,
        };
      } catch (error) {
        if (error instanceof VectorManagerError) ctx.throw(error.status, t(error.message));
        throw error;
      }
      await next();
    },

    async logs(ctx, next) {
      if (ctx.method !== 'GET') ctx.throw(405, t('Method not allowed'));
      try {
        const params = isPlainObject(ctx.action?.params) ? ctx.action.params : {};
        ctx.body = await queryLogs(db, params);
      } catch (error) {
        if (error instanceof VectorManagerError) ctx.throw(error.status, t(error.message));
        throw error;
      }
      await next();
    },

    async audit(ctx, next) {
      if (ctx.method !== 'GET') ctx.throw(405, t('Method not allowed'));
      try {
        ctx.body = await queryAudits(db);
      } catch (error) {
        if (error instanceof VectorManagerError) ctx.throw(error.status, t(error.message));
        throw error;
      }
      await next();
    },

    async ingestLogs(ctx, next) {
      if (ctx.method !== 'POST') ctx.throw(405, t('Method not allowed'));
      try {
        const expectedToken = await connection.currentIngestToken();
        if (!expectedToken) {
          throw new VectorManagerError(503, 'Ingest token is not configured');
        }
        const authHeader = typeof ctx.get === 'function' ? ctx.get('authorization') : ctx.req?.headers?.authorization;
        if (!authorizedBearer(authHeader, expectedToken)) {
          throw new VectorManagerError(401, 'Unauthorized');
        }
        let rawBody = ctx.state.vectorIngestRawBody;
        if (typeof rawBody !== 'string') {
          const fallbackValues = ctx.action?.params?.values;
          rawBody = fallbackValues !== undefined ? JSON.stringify(fallbackValues) : '';
        }
        ctx.body = await ingestLogBatch(db, rawBody);
      } catch (error) {
        if (error instanceof VectorManagerError) ctx.throw(error.status, t(error.message));
        throw error;
      } finally {
        delete ctx.state.vectorIngestRawBody;
      }
      await next();
    },
  };
}

export default class PluginVectorManagerServer extends Plugin {
  private retentionTimer: ReturnType<typeof setInterval> | null = null;
  private connectionService: ConnectionService | null = null;

  private stopRetentionTimer() {
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer);
      this.retentionTimer = null;
    }
  }

  private getDatabase(): Database {
    return (this.db || this.app?.db) as Database;
  }

  private getOrCreateConnection(): ConnectionService {
    if (!this.connectionService) {
      const store = createDatabaseConnectionStore(this.getDatabase());
      const envBridge = createNocoBaseEnvBridge(this.app);
      this.connectionService = new ConnectionService(store, envBridge);
    }
    return this.connectionService;
  }

  private async ensureDefaultVariables() {
    try {
      await this.getOrCreateConnection().ensureDefaultEnvVariables();
    } catch (error) {
      this.app.logger?.warn?.('vector-manager default environment variables initialization skipped', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async install() {
    await this.ensureDefaultVariables();
  }

  async afterEnable() {
    await this.ensureDefaultVariables();
  }

  async load() {
    const db = this.getDatabase();
    const store = createDatabaseConnectionStore(db);
    const connection = this.getOrCreateConnection();
    const apiPrefix = this.app.resourcer?.options?.prefix || '/api';
    const translate = (key: string) => String(this.t(key));

    if (typeof this.app.use === 'function') {
      this.app.use(createIngestBodyMiddleware(apiPrefix, translate), {
        tag: 'vector-manager-ingest-body',
        before: 'bodyParser',
      });
    }

    this.app.resourceManager.use((ctx, next) => protectConfigurationInputs(ctx as Context, next), {
      tag: 'vector-manager-private-input',
      before: 'acl',
    });

    this.app.resourceManager.define({
      name: 'vectorManager',
      actions: {
        ...createHandlers({ connection, db, t: translate }),
        ...createConfigurationHandlers(connection, db, translate, apiPrefix),
      },
    });

    // Machine-authenticated endpoint: bypass NocoBase user JWT verification; handler enforces machine Bearer token.
    this.app.acl.allow('vectorManager', 'ingestLogs', 'public');

    this.app.acl.registerSnippet({ name: 'pm.plugin-vector-manager.access', actions: [] });
    this.app.acl.registerSnippet({ name: 'pm.plugin-vector-manager.view', actions: VIEW_ACTIONS });
    // Legacy operators keep read access only and are never promoted to configuration permissions.
    this.app.acl.registerSnippet({ name: 'pm.plugin-vector-manager.control', actions: VIEW_ACTIONS });
    this.app.acl.registerSnippet({
      name: 'pm.plugin-vector-manager.configure',
      actions: [...VIEW_ACTIONS, ...CONFIG_ACTIONS],
    });

    if (typeof this.app.on === 'function') {
      const runSweep = async () => {
        try {
          const current = await store.read();
          await runRetentionCleanup(db, await connection.retentionDays(current));
        } catch (error) {
          this.app.logger?.warn?.('vector-manager retention sweep skipped', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      };

      const onAfterStart: ReinitializableListener = async () => {
        this.stopRetentionTimer();
        await this.ensureDefaultVariables();
        await runSweep();
        this.retentionTimer = setInterval(runSweep, 60000);
        this.retentionTimer.unref?.();
      };
      onAfterStart._reinitializable = true;

      const onBeforeStop: ReinitializableListener = async () => {
        this.stopRetentionTimer();
      };
      onBeforeStop._reinitializable = true;

      this.app.on('afterStart', onAfterStart);
      this.app.on('beforeStop', onBeforeStop);
    }
  }
}
