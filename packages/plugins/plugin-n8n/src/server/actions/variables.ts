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

function handleError(ctx: Context, error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  ctx.status = 400;
  ctx.body = { errors: [{ message }] };
}

function isUnlicensedFeatureError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /n8n API error (403|404)/i.test(error.message);
}

export function createVariableActions(plugin: PluginN8nServer) {
  return {
    list: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params as { instanceId?: number | string };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.listVariables();
      } catch (error) {
        if (isUnlicensedFeatureError(error)) {
          ctx.body = { data: [] };
        } else {
          handleError(ctx, error);
        }
      }
      await next();
    },

    create: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, values } = ctx.action.params as {
          instanceId?: number | string;
          values: { key: string; value: string; type?: string };
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.createVariable(values);
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    update: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk, values } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk: string;
          values: { key?: string; value?: string };
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.updateVariable(filterByTk, values);
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    destroy: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk: string;
        };
        const client = await plugin.getApiClient(instanceId);
        await client.deleteVariable(filterByTk);
        ctx.body = { success: true };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },
  };
}
