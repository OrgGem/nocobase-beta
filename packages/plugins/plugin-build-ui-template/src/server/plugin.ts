// SPDX-License-Identifier: Apache-2.0

import { InstallOptions, Plugin } from '@nocobase/server';
import type { Context, Next } from '@nocobase/actions';
import { resolve } from 'path';
import {
  build,
  recoverInterruptedBuilds,
  registerBuildTemplateQueue,
  startBuildTemplateQueue,
  unregisterBuildTemplateQueue,
} from './actions/build';
import { guardBuildUiTemplateSpaces } from './guards';

interface RawColumnAttribute {
  field?: string;
  Model?: unknown;
  fieldName?: string;
  [key: string]: unknown;
}

export class PluginBuildUITemplateServer extends Plugin {
  private readonly schemaCollections = ['aiBuildUiTemplateSpaces'];

  async load() {
    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });
    await this.ensureSchema();

    this.app.resourceManager.registerActionHandlers({
      'aiBuildUiTemplateSpaces:build': (ctx, next) => build(ctx as unknown as Context, next as Next),
    });

    this.app.resourceManager.use((ctx, next) => guardBuildUiTemplateSpaces(ctx as unknown as Context, next as Next));

    this.app.acl.registerSnippet({
      name: 'pm.ai-build-ui-template',
      actions: [
        'aiBuildUiTemplateSpaces:create',
        'aiBuildUiTemplateSpaces:update',
        'aiBuildUiTemplateSpaces:destroy',
        'aiBuildUiTemplateSpaces:list',
        'aiBuildUiTemplateSpaces:get',
        'aiBuildUiTemplateSpaces:build',
      ],
    });

    registerBuildTemplateQueue(this.app);

    this.app.on('afterStart', async () => {
      try {
        await recoverInterruptedBuilds(this.app);
      } catch (err) {
        this.app.logger.warn('[plugin-build-ui-template] Failed to recover interrupted builds', err);
      }
      startBuildTemplateQueue(this.app);
    });

    this.app.on('beforeStop', () => {
      unregisterBuildTemplateQueue(this.app);
    });
    this.app.on('beforeDestroy', () => {
      unregisterBuildTemplateQueue(this.app);
    });
  }

  private async ensureCollectionSchema(collectionName: string) {
    const collection = this.db.getCollection(collectionName);
    if (!collection) {
      this.app.logger.warn(`[plugin-build-ui-template] Collection "${collectionName}" is not registered`);
      return;
    }

    const queryInterface = this.db.sequelize.getQueryInterface();
    const tableName = collection.getTableNameWithSchema();
    let columns: Record<string, unknown>;

    try {
      columns = (await queryInterface.describeTable(tableName)) as Record<string, unknown>;
    } catch {
      await collection.model.sync();
      columns = (await queryInterface.describeTable(tableName)) as Record<string, unknown>;
    }

    const attributes = collection.model.rawAttributes as unknown as Record<string, RawColumnAttribute>;
    for (const [attributeName, attribute] of Object.entries(attributes)) {
      const columnName = attribute.field || attributeName;
      if (columns[columnName]) {
        continue;
      }

      const columnDefinition: RawColumnAttribute = { ...attribute };
      delete columnDefinition.Model;
      delete columnDefinition.fieldName;

      await queryInterface.addColumn(tableName, columnName, columnDefinition);
      columns[columnName] = columnDefinition;
      this.app.logger.info(`[plugin-build-ui-template] Added missing column "${columnName}" to "${collectionName}"`);
    }
  }

  private async ensureSchema() {
    for (const collectionName of this.schemaCollections) {
      await this.ensureCollectionSchema(collectionName);
    }
    const collectionsRepo = this.db.getRepository('collections');
    if (collectionsRepo) {
      await collectionsRepo
        .update({
          filter: { name: 'aiBuildUiTemplateSpaces' },
          values: { hidden: true },
        })
        .catch(() => undefined);
    }
  }

  async install(_options?: InstallOptions) {
    await this.ensureSchema();
  }

  async upgrade() {
    await this.ensureSchema();
  }

  async beforeDisable() {
    unregisterBuildTemplateQueue(this.app);
  }

  async afterDisable() {
    unregisterBuildTemplateQueue(this.app);
  }

  async beforeUnload() {
    unregisterBuildTemplateQueue(this.app);
  }

  async remove() {
    unregisterBuildTemplateQueue(this.app);
  }
}

export default PluginBuildUITemplateServer;
