// SPDX-License-Identifier: Apache-2.0

import { Plugin, type Application } from '@nocobase/server';
import type { ResourcerActionContext } from '@nocobase/resourcer';
import path from 'path';
import {
  ElasticsearchDataSource,
  getElasticsearchConnectionOptions,
  normalizeElasticsearchCollectionNames,
  resolveAuthMode,
  resolveTlsMode,
} from './data-source/ElasticsearchDataSource';
import type { ElasticsearchDataSourceOptions } from './data-source/ElasticsearchDataSource';

const MAX_COLLECTIONS_COUNT = 500;

type DataSourceValues = {
  key?: string;
  type?: string;
  options?: ElasticsearchDataSourceOptions;
  collections?: unknown;
  addAllCollections?: boolean;
};

type ActionContext = ResourcerActionContext & {
  action?: {
    actionName?: string;
    resourceName?: string;
    params?: {
      actionName?: string;
      resourceName?: string;
      values?: DataSourceValues;
      filterByTk?: string;
      associatedIndex?: string;
    };
  };
  request: {
    body?: unknown;
  };
  body?: unknown;
  db: {
    getRepository: (name: string) => {
      findByTargetKey?: (key: string) => Promise<{ get: (name: string) => unknown } | null>;
      destroy: (options: { filter: Record<string, unknown> }) => Promise<unknown>;
    };
  };
  logger?: Application['logger'];
  throw: (status: number, message: string) => void;
};

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

export function mergeStoredElasticsearchSecrets(
  existingRaw: ElasticsearchDataSourceOptions | undefined,
  incoming: ElasticsearchDataSourceOptions,
): ElasticsearchDataSourceOptions {
  const merged: ElasticsearchDataSourceOptions = { ...incoming };
  delete merged.hasPassword;
  delete merged.hasApiKey;
  delete merged.hasBearerToken;
  delete merged.hasCaCert;

  if (existingRaw) {
    const authMode = resolveAuthMode(merged);
    if (authMode === 'basic' && !hasNonEmptyString(merged.password) && hasNonEmptyString(existingRaw.password)) {
      merged.password = existingRaw.password;
    }
    if (authMode === 'apiKey' && !hasNonEmptyString(merged.apiKey) && hasNonEmptyString(existingRaw.apiKey)) {
      merged.apiKey = existingRaw.apiKey;
    }
    if (authMode === 'bearer' && !hasNonEmptyString(merged.bearerToken) && hasNonEmptyString(existingRaw.bearerToken)) {
      merged.bearerToken = existingRaw.bearerToken;
    }

    const tlsMode = resolveTlsMode(merged);
    if (tlsMode === 'caCert' && !hasNonEmptyString(merged.caCert) && hasNonEmptyString(existingRaw.caCert)) {
      merged.caCert = existingRaw.caCert;
    }
  }

  merged.rejectUnauthorized = resolveTlsMode(merged) !== 'skip';
  return merged;
}

function normalizeSubmittedOptions(
  values: DataSourceValues,
  existingOptions?: ElasticsearchDataSourceOptions,
): ElasticsearchDataSourceOptions {
  const rawOptions = getElasticsearchConnectionOptions(values.options || {});
  const options = mergeStoredElasticsearchSecrets(existingOptions, rawOptions);
  const addAllCollections =
    typeof values.addAllCollections === 'boolean' ? values.addAllCollections : options.addAllCollections !== false;

  if (addAllCollections === false) {
    return {
      ...options,
      addAllCollections: false,
      selectedCollections: normalizeElasticsearchCollectionNames(values.collections || options.selectedCollections),
    };
  }

  const { selectedCollections, ...rest } = options;
  return {
    ...rest,
    addAllCollections: true,
  };
}

export class PluginDataSourceElasticsearchServer extends Plugin {
  async beforeLoad() {
    await this.db.import({ directory: path.resolve(__dirname, 'collections') });
    this.app.dataSourceManager.factory.register('elasticsearch', ElasticsearchDataSource);
  }

  async load() {
    this.app.resourceManager.define({
      name: 'external-elasticsearch',
      actions: {
        testConnection: async (resourceContext, next) => {
          const ctx = resourceContext as ActionContext;
          const payload = (ctx.action?.params?.values || ctx.request.body || {}) as ElasticsearchDataSourceOptions & {
            key?: string;
          };
          const existingOpts = await this.readExistingOptions(
            ctx,
            typeof payload.key === 'string' ? payload.key : undefined,
          );
          const connectionOptions = mergeStoredElasticsearchSecrets(
            existingOpts,
            getElasticsearchConnectionOptions(payload),
          );

          try {
            await ElasticsearchDataSource.testConnection(connectionOptions);
            ctx.body = { success: true };
          } catch (error) {
            ctx.throw(400, getErrorMessage(error));
          }

          await next();
        },
        readIndices: async (resourceContext, next) => {
          const ctx = resourceContext as ActionContext;
          const payload = (ctx.action?.params?.values || ctx.request.body || {}) as ElasticsearchDataSourceOptions & {
            key?: string;
          };
          const existingOpts = await this.readExistingOptions(
            ctx,
            typeof payload.key === 'string' ? payload.key : undefined,
          );
          const connectionOptions = mergeStoredElasticsearchSecrets(
            existingOpts,
            getElasticsearchConnectionOptions(payload),
          );

          try {
            ctx.body = await ElasticsearchDataSource.readIndices(connectionOptions);
          } catch (error) {
            ctx.throw(400, getErrorMessage(error));
          }

          await next();
        },
      },
      only: ['testConnection', 'readIndices'],
    });

    this.app.resourceManager.use(async (resourceContext, next) => {
      const ctx = resourceContext as ActionContext;
      const { actionName, resourceName, params } = ctx.action || {};

      if (resourceName !== 'dataSources' || !['create', 'update'].includes(actionName || '')) {
        await next();
        return;
      }

      const values = params?.values;
      if (!values) {
        await next();
        return;
      }

      const isElasticsearch =
        values.type === 'elasticsearch' ||
        (actionName === 'update' && (await this.isElasticsearchDataSource(ctx, params?.filterByTk)));

      if (!isElasticsearch || !values.options) {
        await next();
        return;
      }

      const existingOptions =
        actionName === 'update' ? await this.readExistingOptions(ctx, params?.filterByTk) : undefined;
      const options = normalizeSubmittedOptions(values, existingOptions);
      values.options = options;
      delete values.collections;
      delete values.addAllCollections;

      const dsName = actionName === 'update' ? params?.filterByTk : values.key;
      const tempDs = this.app.dataSourceManager.factory.create('elasticsearch', {
        name: dsName,
        ...options,
      }) as ElasticsearchDataSource;

      tempDs.setLogger(
        (ctx.logger || this.app.logger) as unknown as Parameters<ElasticsearchDataSource['setLogger']>[0],
      );

      try {
        if (options.addAllCollections === false) {
          const selectedCollections = normalizeElasticsearchCollectionNames(options.selectedCollections);
          if (selectedCollections.length > 0) {
            await tempDs.loadTables(ctx, selectedCollections);
          }
        } else {
          const allIndices = await tempDs.readTables();
          if (allIndices.length > MAX_COLLECTIONS_COUNT) {
            throw new Error(
              `The number of collections exceeds the limit of ${MAX_COLLECTIONS_COUNT}. ` +
                'Please remove some collections before adding new ones.',
            );
          }
        }
      } catch (error) {
        this.app.logger.error('[Elasticsearch] Failed to process collections during create/update:', error);
        throw error;
      } finally {
        await tempDs.close();
      }

      await next();
    });

    this.app.resourceManager.use(async (resourceContext, next) => {
      const ctx = resourceContext as ActionContext;
      const resourceName = ctx.action?.resourceName || ctx.action?.params?.resourceName;
      const actionName = ctx.action?.actionName || ctx.action?.params?.actionName;
      const dataSourceKey = ctx.action?.params?.associatedIndex;

      if (resourceName !== 'dataSources.collections' || actionName !== 'destroy' || !dataSourceKey) {
        await next();
        return;
      }

      const dataSource = this.app.dataSourceManager.dataSources.get(dataSourceKey);

      if (!(dataSource instanceof ElasticsearchDataSource)) {
        await next();
        return;
      }

      const collectionName = ctx.action?.params?.filterByTk;
      if (!collectionName) {
        await next();
        return;
      }

      await ctx.db.getRepository('dataSourcesCollections').destroy({
        filter: {
          name: collectionName,
          dataSourceKey,
        },
      });

      await ctx.db.getRepository('dataSourcesFields').destroy({
        filter: {
          collectionName,
          dataSourceKey,
        },
      });

      dataSource.collectionManager.removeCollection(collectionName);
      ctx.body = { success: true };
    });

    this.app.acl.registerSnippet({
      name: 'pm.data-source-manager.elasticsearch',
      actions: ['external-elasticsearch:*'],
    });
  }

  private async readExistingOptions(
    ctx: ActionContext,
    filterByTk?: string,
  ): Promise<ElasticsearchDataSourceOptions | undefined> {
    if (!filterByTk) {
      return undefined;
    }

    try {
      const dataSourcesRepo = ctx.db.getRepository('dataSources');
      const model = await dataSourcesRepo.findByTargetKey?.(filterByTk);
      if (model?.get('type') !== 'elasticsearch') {
        return undefined;
      }
      return getElasticsearchConnectionOptions(model.get('options'));
    } catch {
      return undefined;
    }
  }

  private async isElasticsearchDataSource(ctx: ActionContext, filterByTk?: string): Promise<boolean> {
    if (!filterByTk) {
      return false;
    }

    try {
      const dataSourcesRepo = ctx.db.getRepository('dataSources');
      const model = await dataSourcesRepo.findByTargetKey?.(filterByTk);
      return model?.get('type') === 'elasticsearch';
    } catch {
      return false;
    }
  }
}

export default PluginDataSourceElasticsearchServer;
