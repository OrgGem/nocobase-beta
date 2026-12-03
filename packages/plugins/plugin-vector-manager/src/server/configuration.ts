/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import { ConnectionService } from './connection';
import { ControllerError } from './controller';

export const CONFIG_ACTIONS = [
  'connection',
  'testConnection',
  'saveConnection',
  'config',
  'validateConfig',
  'applyConfig',
  'rollbackConfig',
].map((name) => `vectorManager:${name}`);

// Runs before ACL so denied requests cannot leave pasted YAML or credentials in response action logs either.
export async function protectConfigurationInputs(ctx: Context, next: () => Promise<void>) {
  if (ctx.action?.resourceName?.split('.')[0] === 'vectorManagerSettings') ctx.throw(403);
  if (
    ctx.action?.resourceName === 'vectorManager' &&
    CONFIG_ACTIONS.includes(`vectorManager:${ctx.action.actionName}`)
  ) {
    const values = ctx.action.params.values;
    if (values && typeof values === 'object' && !Array.isArray(values)) {
      ctx.state.vectorManagerValues = { ...values };
      for (const key of ['password', 'yaml']) {
        if (key in values) values[key] = '[REDACTED]';
      }
    }
  }
  await next();
}

export function createConfigurationHandlers(connection: ConnectionService, t: (key: string) => string) {
  function action(method: string, run: (values: Record<string, unknown>, actor: string) => Promise<unknown>) {
    return async (ctx: Context, next: () => Promise<void>) => {
      if (ctx.method !== method) ctx.throw(405, t('Method not allowed'));
      const actor = ctx.state.currentUser?.id;
      if (!actor) ctx.throw(401, t('Authentication required'));
      const values: Record<string, unknown> = ctx.state.vectorManagerValues || ctx.action.params.values || {};
      try {
        ctx.body = await run(values, String(actor));
      } catch (error) {
        if (error instanceof ControllerError) ctx.throw(error.status, t(error.message));
        throw error;
      } finally {
        delete ctx.state.vectorManagerValues;
      }
      await next();
    };
  }
  return {
    connection: action('GET', () => connection.describe()),
    testConnection: action('POST', (values) => connection.test(values)),
    saveConnection: action('POST', (values, actor) => connection.save(values, actor)),
    config: action('GET', async () => (await connection.client()).request('/config')),
    validateConfig: action('POST', async (values) =>
      (await connection.client()).request('/config/validate', '', {
        yaml: values.yaml,
      }),
    ),
    applyConfig: action('POST', async (values, actor) =>
      (await connection.client()).request('/config/apply', '', {
        yaml: values.yaml,
        baseHash: values.baseHash,
        requestId: values.requestId,
        actor,
      }),
    ),
    rollbackConfig: action('POST', async (values, actor) =>
      (await connection.client()).request('/config/rollback', '', {
        revision: values.revision,
        baseHash: values.baseHash,
        requestId: values.requestId,
        actor,
      }),
    ),
  };
}
