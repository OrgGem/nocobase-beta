/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type { PluginN8nServer } from '../plugin';

// Static bundled credential types — /api/v1/credential-types does not exist in n8n API
// eslint-disable-next-line @typescript-eslint/no-require-imports
const credentialTypes = require('../data/credential-types.json') as unknown;

function handleError(ctx: Context, error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  ctx.status = 400;
  ctx.body = { errors: [{ message }] };
}

function isUnlicensedFeatureError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /n8n API error (403|404)/i.test(error.message);
}

export function createCredentialActions(plugin: PluginN8nServer) {
  return {
    list: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params as { instanceId?: number | string };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.listCredentials();
      } catch (error) {
        if (isUnlicensedFeatureError(error)) {
          ctx.body = { data: [] };
        } else {
          handleError(ctx, error);
        }
      }
      await next();
    },

    listTypes: async (ctx: Context, next: Next) => {
      ctx.body = credentialTypes;
      await next();
    },

    schema: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        if (!filterByTk) {
          throw new Error('Credential type name (filterByTk) is required.');
        }
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.getCredentialSchema(String(filterByTk));
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    create: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, values } = ctx.action.params as {
          instanceId?: number | string;
          values?: Record<string, unknown>;
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.createCredential(values ?? {});
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    update: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk, values } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
          values?: Record<string, unknown>;
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.updateCredential(String(filterByTk || ''), values ?? {});
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    destroy: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const client = await plugin.getApiClient(instanceId);
        await client.deleteCredential(String(filterByTk || ''));
        ctx.body = { success: true };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },
  };
}
