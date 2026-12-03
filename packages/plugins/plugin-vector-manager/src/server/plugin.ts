/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Plugin } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import { ControllerClient, ControllerError } from './controller';
import { ConnectionService, StoredConnection } from './connection';
import { CONFIG_ACTIONS, createConfigurationHandlers, protectConfigurationInputs } from './configuration';

export const VIEW_ACTIONS = ['vectorManager:overview', 'vectorManager:logs', 'vectorManager:audit'];

type Handler = (ctx: Context, next: () => Promise<void>) => Promise<void>;

export function createHandlers(
  client: ControllerClient | (() => Promise<ControllerClient>),
  t: (key: string) => string,
): Record<string, Handler> {
  const resolveClient = () => (typeof client === 'function' ? client() : Promise.resolve(client));
  function read(path: '/overview' | '/logs' | '/audit'): Handler {
    return async (ctx, next) => {
      if (ctx.method !== 'GET') ctx.throw(405, t('Method not allowed'));
      const query = new URLSearchParams();
      if (path === '/logs') {
        for (const key of ['from', 'to', 'level', 'service', 'q', 'limit', 'cursor']) {
          const value: unknown = ctx.action.params[key];
          if (value !== undefined && value !== '') {
            if (typeof value !== 'string' && typeof value !== 'number') ctx.throw(400, t('Invalid log filter'));
            query.set(key, String(value));
          }
        }
      }
      try {
        const result = await (await resolveClient()).request(path, query.toString());
        ctx.body =
          path === '/overview'
            ? {
                ...(result as Record<string, unknown>),
                canControl: Boolean(ctx.can({ resource: 'vectorManager', action: 'control' })),
              }
            : result;
      } catch (error) {
        if (error instanceof ControllerError) ctx.throw(error.status, t(error.message));
        throw error;
      }
      await next();
    };
  }
  return {
    overview: read('/overview'),
    logs: read('/logs'),
    audit: read('/audit'),
    async control(ctx, next) {
      if (ctx.method !== 'POST') ctx.throw(405, t('Method not allowed'));
      const values = ctx.action.params.values as Record<string, unknown> | undefined;
      if (!values || !['start', 'stop', 'restart'].includes(String(values.operation))) {
        return ctx.throw(400, t('Invalid operation'));
      }
      if (
        typeof values.requestId !== 'string' ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(values.requestId)
      ) {
        ctx.throw(400, t('Invalid request ID'));
      }
      const actor = ctx.state.currentUser?.id;
      if (!actor) ctx.throw(401, t('Authentication required'));
      try {
        ctx.body = await (
          await resolveClient()
        ).request('/control', '', {
          operation: values.operation,
          requestId: values.requestId,
          actor: String(actor),
        });
      } catch (error) {
        if (error instanceof ControllerError) ctx.throw(error.status, t(error.message));
        throw error;
      }
      await next();
    },
  };
}

export default class PluginVectorManagerServer extends Plugin {
  async load() {
    const connection = new ConnectionService({
      read: async () =>
        this.db.getModel('vectorManagerSettings').findByPk('main', { raw: true }) as unknown as StoredConnection | null,
      write: async (revision, values) => {
        const model = this.db.getModel('vectorManagerSettings');
        await model.findOrCreate({ where: { id: 'main' }, defaults: { id: 'main', revision: 0 } });
        const [count] = await model.update(values, { where: { id: 'main', revision } });
        return count === 1;
      },
    });
    this.app.resourceManager.use((ctx, next) => protectConfigurationInputs(ctx as Context, next), {
      tag: 'vector-manager-private-input',
      before: 'acl',
    });
    this.app.resourceManager.define({
      name: 'vectorManager',
      actions: {
        ...createHandlers(
          () => connection.client(),
          (key) => String(this.t(key)),
        ),
        ...createConfigurationHandlers(connection, (key) => String(this.t(key))),
      },
    });
    this.app.acl.registerSnippet({ name: 'pm.plugin-vector-manager.access', actions: [] });
    this.app.acl.registerSnippet({ name: 'pm.plugin-vector-manager.view', actions: VIEW_ACTIONS });
    this.app.acl.registerSnippet({
      name: 'pm.plugin-vector-manager.control',
      actions: [...VIEW_ACTIONS, 'vectorManager:control'],
    });
    this.app.acl.registerSnippet({
      name: 'pm.plugin-vector-manager.configure',
      actions: [...VIEW_ACTIONS, ...CONFIG_ACTIONS],
    });
  }
}
