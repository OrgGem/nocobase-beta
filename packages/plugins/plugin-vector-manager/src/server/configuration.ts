/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type Database from '@nocobase/database';
import { ConnectionService } from './connection';
import { isPlainObject, validateYamlSyntax, VectorManagerError } from './domain';
import {
  exportConfigVersion,
  getConfigurationState,
  importHistoryBatch,
  reconcileHistory,
  restoreConfigVersion,
  saveConfigVersion,
} from './store';

export const PRIVATE_COLLECTIONS = new Set([
  'vectorManagerSettings',
  'vectorManagerLogs',
  'vectorManagerConfigs',
  'vectorManagerAudits',
]);

export const CONFIG_ACTIONS = [
  'connection',
  'testConnection',
  'saveConnection',
  'config',
  'validateConfig',
  'saveConfig',
  'restoreConfig',
  'exportConfig',
  'importHistory',
  'reconcileHistory',
].map((name) => `vectorManager:${name}`);

// Runs before ACL so denied requests cannot bypass resource boundaries or leave credentials/YAML in action logs.
export async function protectConfigurationInputs(ctx: Context, next: () => Promise<void>) {
  const rootResource = ctx.action?.resourceName?.split('.')[0] ?? '';
  if (PRIVATE_COLLECTIONS.has(rootResource)) {
    ctx.throw(403);
  }
  if (
    ctx.action?.resourceName === 'vectorManager' &&
    CONFIG_ACTIONS.includes(`vectorManager:${ctx.action.actionName}`)
  ) {
    const values = ctx.action.params?.values;
    if (isPlainObject(values)) {
      ctx.state.vectorManagerValues = { ...values };
      for (const key of ['password', 'ingestToken', 'yaml']) {
        if (key in values) values[key] = '[REDACTED]';
      }
    }
  }
  await next();
}

export function createConfigurationHandlers(
  connection: ConnectionService,
  db: Database,
  t: (key: string) => string,
  apiPrefix = '/api',
) {
  function action(
    method: 'GET' | 'POST',
    run: (values: Record<string, unknown>, actor: string, ctx: Context) => Promise<unknown>,
  ) {
    return async (ctx: Context, next: () => Promise<void>) => {
      if (ctx.method !== method) ctx.throw(405, t('Method not allowed'));
      const actor = ctx.state.currentUser?.id;
      if (!actor) ctx.throw(401, t('Authentication required'));
      const rawValues: unknown = ctx.state.vectorManagerValues ?? ctx.action.params?.values ?? {};
      const values = isPlainObject(rawValues) ? rawValues : {};
      try {
        ctx.body = await run(values, String(actor), ctx);
      } catch (error) {
        if (error instanceof VectorManagerError) ctx.throw(error.status, t(error.message));
        throw error;
      } finally {
        delete ctx.state.vectorManagerValues;
      }
      await next();
    };
  }

  return {
    connection: action('GET', () => connection.describe(apiPrefix)),
    testConnection: action('POST', (values) => connection.test(values)),
    saveConnection: action('POST', (values, actor) => connection.save(values, actor, apiPrefix)),
    config: action('GET', () => getConfigurationState(db)),
    validateConfig: action('POST', async (values) => validateYamlSyntax(values.yaml)),
    saveConfig: action('POST', (values, actor) => saveConfigVersion(db, values, actor)),
    restoreConfig: action('POST', (values, actor) => restoreConfigVersion(db, values, actor)),
    exportConfig: action('GET', (_values, _actor, ctx) =>
      exportConfigVersion(db, isPlainObject(ctx.action.params) ? ctx.action.params : {}),
    ),
    importHistory: action('POST', (values, actor) => importHistoryBatch(db, values, actor)),
    reconcileHistory: action('POST', (values) => reconcileHistory(db, values)),
  };
}
