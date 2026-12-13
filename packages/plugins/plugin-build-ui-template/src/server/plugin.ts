// SPDX-License-Identifier: Apache-2.0

import { InstallOptions, Plugin } from '@nocobase/server';
import type { Context, Next } from '@nocobase/actions';
import { resolve } from 'path';
import { BUILD_UI_TEMPLATE_RUNS_COLLECTION, BUILD_UI_TEMPLATE_SPACES_COLLECTION } from '../shared/constants';
import { build } from './actions/build';
import { guardBuildUiTemplateSpaces } from './guards';
import { BuildUiTemplateWorkflowService } from './services/BuildUiTemplateWorkflowService';

interface RawColumnAttribute {
  field?: string;
  Model?: unknown;
  fieldName?: string;
  [key: string]: unknown;
}

export class PluginBuildUITemplateServer extends Plugin {
  workflowService!: BuildUiTemplateWorkflowService;

  private readonly schemaCollections = [BUILD_UI_TEMPLATE_SPACES_COLLECTION, BUILD_UI_TEMPLATE_RUNS_COLLECTION];

  private readonly handleAfterStart = async () => {
    try {
      await this.workflowService.startLifecycle();
    } catch (err) {
      this.app.logger.warn('[plugin-build-ui-template] Failed to start workflow lifecycle', err);
    }
  };

  private readonly handleBeforeStop = async () => {
    await this.workflowService?.stopLifecycle();
  };

  async beforeLoad() {
    this.workflowService = new BuildUiTemplateWorkflowService(this.app);

    this.db.addMigrations({
      namespace: this.name,
      directory: resolve(__dirname, 'migrations'),
      context: {
        plugin: this,
      },
    });
  }

  async load() {
    if (!this.workflowService) {
      this.workflowService = new BuildUiTemplateWorkflowService(this.app);
    }

    await this.db.import({
      directory: resolve(__dirname, 'collections'),
    });
    await this.ensureSchema();

    this.workflowService.registerInstruction();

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

    this.app.on('afterStart', this.handleAfterStart);
    (this.handleBeforeStop as { _reinitializable?: boolean })._reinitializable = true;
    this.app.prependListener?.('beforeStop', this.handleBeforeStop);
    this.app.on('beforeDestroy', this.handleBeforeStop);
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
          filter: { name: { $in: this.schemaCollections } },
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
    await this.cleanupListeners();
  }

  async afterDisable() {
    await this.cleanupListeners();
  }

  async beforeUnload() {
    await this.cleanupListeners();
  }

  async remove() {
    await this.cleanupListeners();
  }

  private async cleanupListeners() {
    this.app.off?.('afterStart', this.handleAfterStart);
    this.app.removeListener?.('afterStart', this.handleAfterStart);
    this.app.off?.('beforeStop', this.handleBeforeStop);
    this.app.removeListener?.('beforeStop', this.handleBeforeStop);
    this.app.off?.('beforeDestroy', this.handleBeforeStop);
    this.app.removeListener?.('beforeDestroy', this.handleBeforeStop);
    await this.workflowService?.stopLifecycle();
  }
}

export default PluginBuildUITemplateServer;
