// SPDX-License-Identifier: Apache-2.0

import { resolve } from 'node:path';
import { Plugin } from '@nocobase/server';
import settings from './collections/database-plus-manager-settings';
import {
  cursorPaginationAction,
  loadStoredPaginationSettings,
  resetPaginationSettingsCache,
  default as resource,
} from './resources/database-plus-manager';

const PAGINATION_ACL_SNIPPET = 'pm.plugin-database-plus-manager';
const CURSOR_ACL_SNIPPET = 'pm.plugin-database-plus-manager.cursor';

function isCursorMode(value: unknown): value is 'keyset' | 'cursor' {
  return value === 'keyset' || value === 'cursor';
}

export async function listPaginationOverride(ctx, next) {
  const params = ctx.action?.params || {};
  if (
    params.paginate === false ||
    params.paginate === 'false' ||
    ctx.action.resourceName.includes('.') ||
    ctx.action.sourceId != null
  ) {
    await next();
    return;
  }

  let effectiveMode = params.paginationMode;
  let defaultLimit: number | undefined;
  if (effectiveMode === 'auto' || effectiveMode === 'default') {
    const stored = await loadStoredPaginationSettings(ctx.db);
    effectiveMode = stored.collectionModes[ctx.action.resourceName] ?? stored.paginationMode;
    defaultLimit = stored.defaultLimit;
  }

  if (!isCursorMode(effectiveMode)) {
    await next();
    return;
  }

  ctx.action.params = {
    ...params,
    paginationMode: effectiveMode,
    ...(params.limit === undefined && defaultLimit !== undefined ? { limit: defaultLimit } : {}),
  };
  await cursorPaginationAction(ctx, async () => undefined);
}

export class PluginDatabasePlusManagerServer extends Plugin {
  async beforeLoad() {
    resetPaginationSettingsCache();
    this.db.addMigrations({
      namespace: 'plugin-database-plus-manager',
      directory: resolve(__dirname, 'migrations'),
      context: { plugin: this },
    });
  }

  async load() {
    this.app.resourceManager.define(resource);
    this.app.acl.allow('databasePlusManager', 'cursor', 'loggedIn');
    this.app.acl.registerSnippet({
      name: CURSOR_ACL_SNIPPET,
      actions: ['databasePlusManager:cursor'],
    });
    this.app.acl.registerSnippet({
      name: PAGINATION_ACL_SNIPPET,
      actions: [
        'databasePlusManager:getSettings',
        'databasePlusManager:saveSettings',
        'databasePlusManager:cursor',
        'databasePlusManager:statistics',
        'databasePlusManager:listIndexes',
        'databasePlusManager:addIndex',
        'databasePlusManager:removeIndex',
        'databasePlusManager:runSql',
        'databasePlusManager:aggregate',
      ],
    });
    this.app.resourceManager.registerPreActionHandler('list', listPaginationOverride, {
      after: 'acl',
    });
    this.db.collection(settings);
  }

  async install() {
    const repo = this.db.getRepository('databasePlusManagerSettings');
    if (!(await repo.findOne())) {
      await repo.create({ values: { paginationMode: 'offset', defaultLimit: 50, collectionModes: {} } });
    }
  }
}

export default PluginDatabasePlusManagerServer;
