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
import {
  compileAndValidatePipeline,
  DEFAULT_CONNECTION_ID,
  isPlainObject,
  normalizeConnectionId,
  validateYamlSyntax,
  VectorManagerError,
} from './domain';
import {
  cloneConfigVersion,
  exportConfigVersion,
  getConfigurationState,
  importHistoryBatch,
  publishConfigVersion,
  reconcileHistory,
  restoreConfigVersion,
  saveConfigVersion,
} from './store';

export const PRIVATE_COLLECTIONS = new Set([
  'vectorManagerConnections',
  'vectorManagerSettings',
  'vectorManagerLogs',
  'vectorManagerConfigs',
  'vectorManagerAudits',
]);

export const CONFIG_ACTIONS = [
  'connections',
  'connection',
  'testConnection',
  'saveConnection',
  'deleteConnection',
  'config',
  'compilePipeline',
  'validateConfig',
  'saveConfig',
  'publishConfig',
  'cloneConfig',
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
      for (const key of ['password', 'ingestToken', 'yaml', 'pipelineSpec']) {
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
    connections: action('GET', async () => ({ rows: await connection.listConnections(apiPrefix) })),
    connection: action('GET', (_values, _actor, ctx) => {
      const params = isPlainObject(ctx.action?.params) ? ctx.action.params : {};
      const connId = normalizeConnectionId(params.connectionId, DEFAULT_CONNECTION_ID);
      return connection.describe(apiPrefix, connId);
    }),
    testConnection: action('POST', (values) => connection.test(values)),
    saveConnection: action('POST', (values, actor) => connection.save(values, actor, apiPrefix)),
    deleteConnection: action('POST', (values, actor) => connection.deleteConnection(values, actor)),
    config: action('GET', (_values, _actor, ctx) =>
      getConfigurationState(db, isPlainObject(ctx.action?.params) ? ctx.action.params : {}),
    ),
    compilePipeline: action('POST', async (values) => {
      const compiled = compileAndValidatePipeline(values.pipelineSpec);
      return { valid: true, yaml: compiled.yaml, hash: compiled.hash };
    }),
    validateConfig: action('POST', async (values) => {
      if (values.configMode === 'builder' && values.pipelineSpec !== undefined && values.pipelineSpec !== null) {
        const compiled = compileAndValidatePipeline(values.pipelineSpec);
        return { valid: true, hash: compiled.hash, yaml: compiled.yaml };
      }
      return validateYamlSyntax(values.yaml);
    }),
    saveConfig: action('POST', (values, actor) => saveConfigVersion(db, values, actor)),
    publishConfig: action('POST', (values, actor) => publishConfigVersion(db, values, actor)),
    cloneConfig: action('POST', (values, actor) => cloneConfigVersion(db, values, actor)),
    restoreConfig: action('POST', (values, actor) => restoreConfigVersion(db, values, actor)),
    exportConfig: action('GET', (_values, _actor, ctx) =>
      exportConfigVersion(db, isPlainObject(ctx.action.params) ? ctx.action.params : {}),
    ),
    importHistory: action('POST', (values, actor) => importHistoryBatch(db, values, actor)),
    reconcileHistory: action('POST', (values) => reconcileHistory(db, values)),
  };
}
