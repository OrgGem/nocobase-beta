/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type { EntityId, ExportSelection, ImportOptions, MigrationBundle, TransportConfig } from '../../shared/types';
import { CHANNELS, RUN_DIRECTIONS, type MigrationChannel } from '../../shared/constants';
import type { PluginMigrationManagerServer } from '../plugin';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function extractRequestPayload(ctx: Context): Record<string, unknown> {
  const params = (ctx.action?.params ?? {}) as Record<string, unknown>;
  const reqBody = (ctx.request?.body ?? {}) as unknown;
  const query = (ctx.request?.query ?? {}) as Record<string, unknown>;

  if (isPlainRecord(params.data) && Object.keys(params.data).length > 0) {
    return { ...query, ...params.data };
  }
  if (isPlainRecord(reqBody) && isPlainRecord(reqBody.data) && Object.keys(reqBody.data).length > 0) {
    return { ...query, ...reqBody.data };
  }
  if (isPlainRecord(params.values) && Object.keys(params.values).length > 0) {
    return { ...query, ...params.values };
  }
  if (isPlainRecord(reqBody) && Object.keys(reqBody).length > 0) {
    return { ...query, ...reqBody };
  }
  return { ...query, ...params };
}

function resolveBundleOrTransport(payload: Record<string, unknown>): {
  bundle: MigrationBundle | null;
  transport: TransportConfig | null;
} {
  if (isPlainRecord(payload.transport) && typeof payload.transport.channel === 'string') {
    return { bundle: null, transport: payload.transport as unknown as TransportConfig };
  }
  if (isPlainRecord(payload.bundle)) {
    return { bundle: payload.bundle as unknown as MigrationBundle, transport: null };
  }
  if (
    Array.isArray(payload.collections) ||
    Array.isArray(payload.workflows) ||
    Array.isArray(payload.uiSchemas) ||
    Array.isArray(payload.flowModels) ||
    Array.isArray(payload.desktopRoutes)
  ) {
    return { bundle: payload as unknown as MigrationBundle, transport: null };
  }
  return { bundle: null, transport: null };
}

function logAndFail(ctx: Context, error: unknown, status = 400): void {
  const message = String((error as Error)?.message || error || 'Operation failed');
  ctx.logger?.error?.('[plugin-migration-manager] action error', { message });
  ctx.status = status;
  ctx.body = {
    success: false,
    errors: [{ message }],
    message,
  };
}

export function createMigrationActions(plugin: PluginMigrationManagerServer) {
  return {
    async list(ctx: Context, next: Next) {
      try {
        const data = await plugin.bundleService.listAvailable();
        ctx.body = data;
      } catch (err) {
        logAndFail(ctx, err, 500);
      }
      await next();
    },

    async export(ctx: Context, next: Next) {
      try {
        const payload = extractRequestPayload(ctx);
        const selection: ExportSelection = isPlainRecord(payload.selection)
          ? (payload.selection as ExportSelection)
          : {
              collections: Array.isArray(payload.collections) ? (payload.collections as string[]) : undefined,
              workflows: Array.isArray(payload.workflows) ? (payload.workflows as EntityId[]) : undefined,
              uiSchemas: Array.isArray(payload.uiSchemas) ? (payload.uiSchemas as string[]) : undefined,
              flowModels: Array.isArray(payload.flowModels) ? (payload.flowModels as string[]) : undefined,
              desktopRoutes: Array.isArray(payload.desktopRoutes ?? payload.routes)
                ? ((payload.desktopRoutes ?? payload.routes) as EntityId[])
                : undefined,
            };

        const bundle = await plugin.bundleService.exportBundle(selection);
        if (isPlainRecord(payload.transport) && payload.saveToTransport) {
          const transportCfg = payload.transport as unknown as TransportConfig;
          const artifactMeta = await plugin.transports.saveToTransport(bundle, transportCfg);
          ctx.body = { bundle, artifactMeta };
        } else {
          ctx.body = bundle;
        }
      } catch (err) {
        logAndFail(ctx, err, 400);
      }
      await next();
    },

    async validate(ctx: Context, next: Next) {
      try {
        const payload = extractRequestPayload(ctx);
        const { bundle: inlineBundle, transport } = resolveBundleOrTransport(payload);
        const targetBundle = transport ? await plugin.transports.loadFromTransport(transport) : inlineBundle;
        if (!targetBundle) {
          throw new Error('Either a migration bundle or a transport source must be provided');
        }
        const validation = await plugin.bundleService.validateBundle(targetBundle);
        ctx.body = { validation, bundle: targetBundle };
      } catch (err) {
        logAndFail(ctx, err, 400);
      }
      await next();
    },

    async import(ctx: Context, next: Next) {
      try {
        const payload = extractRequestPayload(ctx);
        const { bundle: inlineBundle, transport } = resolveBundleOrTransport(payload);
        const targetBundle = transport ? await plugin.transports.loadFromTransport(transport) : inlineBundle;
        if (!targetBundle) {
          throw new Error('Either a migration bundle or a transport source must be provided');
        }
        const rawOpts = isPlainRecord(payload.options) ? (payload.options as ImportOptions) : {};
        const result = await plugin.bundleService.importBundle(targetBundle, {
          preview: Boolean(rawOpts.preview),
          overwrite: Boolean(rawOpts.overwrite),
          preserveWorkflowEnabled: Boolean(rawOpts.preserveWorkflowEnabled),
        });
        ctx.body = result;
      } catch (err) {
        logAndFail(ctx, err, 400);
      }
      await next();
    },

    async apply(ctx: Context, next: Next) {
      try {
        await plugin.clusterSync.reloadAndBroadcast({
          collections: true,
          workflows: true,
          uiSchemas: true,
          flowModels: true,
        });
        ctx.body = {
          success: true,
          message: 'Runtime metadata synchronized.',
        };
      } catch (err) {
        logAndFail(ctx, err, 500);
      }
      await next();
    },

    async enqueueRun(ctx: Context, next: Next) {
      try {
        const payload = extractRequestPayload(ctx);
        const direction = payload.direction === RUN_DIRECTIONS.import ? RUN_DIRECTIONS.import : RUN_DIRECTIONS.export;
        const transportConfig = isPlainRecord(payload.transportConfig)
          ? (payload.transportConfig as unknown as TransportConfig)
          : ({ channel: CHANNELS.local } satisfies TransportConfig);
        const channel = (transportConfig.channel || CHANNELS.local) as MigrationChannel;
        const title = String(payload.title || `${direction.toUpperCase()} (${channel})`).trim();
        const currentUserId = (ctx.state?.currentUser as { id?: EntityId } | undefined)?.id ?? null;

        const run = await plugin.workflowService.enqueueRun({
          title,
          direction,
          channel,
          profileId: (payload.profileId as EntityId | null | undefined) ?? null,
          requireApproval: Boolean(payload.requireApproval),
          approverIds: Array.isArray(payload.approverIds) ? (payload.approverIds as EntityId[]) : [],
          selection: isPlainRecord(payload.selection) ? (payload.selection as ExportSelection) : undefined,
          transportConfig,
          importOptions: isPlainRecord(payload.importOptions) ? (payload.importOptions as ImportOptions) : undefined,
          createdById: currentUserId,
        });
        ctx.body = run;
      } catch (err) {
        logAndFail(ctx, err, 400);
      }
      await next();
    },

    async localArchives(ctx: Context, next: Next) {
      try {
        ctx.body = await plugin.transports.local.listArchives();
      } catch (err) {
        logAndFail(ctx, err, 500);
      }
      await next();
    },

    async storageTargets(ctx: Context, next: Next) {
      try {
        ctx.body = await plugin.transports.externalStorage.listTargets();
      } catch (err) {
        logAndFail(ctx, err, 500);
      }
      await next();
    },

    async storageFiles(ctx: Context, next: Next) {
      try {
        const payload = extractRequestPayload(ctx);
        if (payload.directoryId == null) {
          throw new Error('directoryId is required');
        }
        const subPath = typeof payload.subPath === 'string' ? payload.subPath : '';
        ctx.body = await plugin.transports.externalStorage.listDirectoryFiles(payload.directoryId as EntityId, subPath);
      } catch (err) {
        logAndFail(ctx, err, 400);
      }
      await next();
    },

    async gitRepositories(ctx: Context, next: Next) {
      try {
        ctx.body = await plugin.transports.git.listRepositories();
      } catch (err) {
        logAndFail(ctx, err, 500);
      }
      await next();
    },

    async gitRefs(ctx: Context, next: Next) {
      try {
        const payload = extractRequestPayload(ctx);
        if (payload.repositoryId == null) {
          throw new Error('repositoryId is required');
        }
        ctx.body = await plugin.transports.git.listRefs(payload.repositoryId as EntityId);
      } catch (err) {
        logAndFail(ctx, err, 400);
      }
      await next();
    },
  };
}
