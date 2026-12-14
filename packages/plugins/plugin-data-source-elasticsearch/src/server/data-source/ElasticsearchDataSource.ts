// SPDX-License-Identifier: Apache-2.0

import { Client } from '@elastic/elasticsearch';
import type { ClientOptions } from '@elastic/elasticsearch';
import { DataSource } from '@nocobase/data-source-manager';
import type { CollectionOptions, FieldOptions, PartialCollectionOptions } from '@nocobase/data-source-manager';
import { ElasticsearchCollectionManager } from './ElasticsearchCollectionManager';

export type EsEndpointMode = 'nodes' | 'cloud';
export type EsAuthMode = 'none' | 'basic' | 'apiKey' | 'bearer';
export type EsTlsMode = 'verify' | 'caFingerprint' | 'caCert' | 'skip';

export type ElasticsearchDataSourceOptions = {
  name?: string;
  endpointMode?: EsEndpointMode;
  nodes?: string;
  cloudId?: string;
  authMode?: EsAuthMode;
  username?: string;
  password?: string;
  apiKey?: string;
  bearerToken?: string;
  tlsMode?: EsTlsMode;
  caFingerprint?: string;
  caCert?: string;
  tlsServerName?: string;
  rejectUnauthorized?: boolean;
  requestTimeoutMs?: number;
  maxRetries?: number;
  compression?: boolean;
  indexPattern?: string;
  addAllCollections?: boolean;
  selectedCollections?: string[];
  options?: ElasticsearchDataSourceOptions;
  [key: string]: unknown;
};

type ElasticsearchIndexInfo = {
  name: string;
};

type ElasticsearchFieldMapping = {
  type?: string;
  [key: string]: unknown;
};

type ElasticsearchLocalData = Record<string, PartialCollectionOptions | undefined>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function normalizeElasticsearchCollectionNames(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const names = value
    .map((item) => {
      if (typeof item === 'string') {
        return item.trim();
      }

      if (!isRecord(item)) {
        return '';
      }

      if (item.selected === false) {
        return '';
      }

      return toOptionalString(item.name) || toOptionalString(item.value) || '';
    })
    .filter(Boolean);

  return [...new Set(names)];
}

export function getElasticsearchConnectionOptions(options?: unknown): ElasticsearchDataSourceOptions {
  if (!isRecord(options)) {
    return {};
  }

  if (typeof options.nodes === 'string') {
    return options as ElasticsearchDataSourceOptions;
  }

  if (isRecord(options.options)) {
    return options.options as ElasticsearchDataSourceOptions;
  }

  return options as ElasticsearchDataSourceOptions;
}

function mapEsType(esType: string): Pick<FieldOptions, 'type' | 'interface' | 'uiSchema'> {
  switch (esType) {
    case 'text':
    case 'keyword':
    case 'constant_keyword':
    case 'wildcard':
      return { type: 'string', interface: 'input', uiSchema: { type: 'string', 'x-component': 'Input' } };

    case 'long':
    case 'integer':
    case 'short':
    case 'byte':
      return { type: 'integer', interface: 'integer', uiSchema: { type: 'number', 'x-component': 'InputNumber' } };

    case 'double':
    case 'float':
    case 'half_float':
    case 'scaled_float':
      return { type: 'float', interface: 'number', uiSchema: { type: 'number', 'x-component': 'InputNumber' } };

    case 'boolean':
      return { type: 'boolean', interface: 'checkbox', uiSchema: { type: 'boolean', 'x-component': 'Checkbox' } };

    case 'date':
    case 'date_nanos':
      return { type: 'date', interface: 'datetime', uiSchema: { type: 'string', 'x-component': 'DatePicker' } };

    case 'object':
    case 'nested':
    case 'flattened':
      return { type: 'json', interface: 'json', uiSchema: { type: 'string', 'x-component': 'Input.TextArea' } };

    case 'ip':
    case 'geo_point':
    case 'geo_shape':
      return { type: 'string', interface: 'input', uiSchema: { type: 'string', 'x-component': 'Input' } };

    default:
      return { type: 'string', interface: 'input', uiSchema: { type: 'string', 'x-component': 'Input' } };
  }
}

function normaliseApiKey(raw: string): string {
  const trimmed = raw.trim();

  if (trimmed.includes(':')) {
    return Buffer.from(trimmed).toString('base64');
  }

  return trimmed;
}

export function normalizeCaFingerprint(raw: string): string {
  const cleaned = raw.replace(/[\s:]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) {
    throw new Error('Invalid CA SHA-256 fingerprint: expected 64 hexadecimal characters');
  }
  return cleaned;
}

export function resolveEndpointMode(options: ElasticsearchDataSourceOptions): EsEndpointMode {
  if (options.endpointMode === 'cloud' || options.endpointMode === 'nodes') {
    return options.endpointMode;
  }
  return toOptionalString(options.cloudId) ? 'cloud' : 'nodes';
}

export function resolveAuthMode(options: ElasticsearchDataSourceOptions): EsAuthMode {
  if (
    options.authMode === 'none' ||
    options.authMode === 'basic' ||
    options.authMode === 'apiKey' ||
    options.authMode === 'bearer'
  ) {
    return options.authMode;
  }
  if (toOptionalString(options.bearerToken)) return 'bearer';
  if (toOptionalString(options.apiKey)) return 'apiKey';
  if (toOptionalString(options.username)) return 'basic';
  return 'none';
}

export function resolveTlsMode(options: ElasticsearchDataSourceOptions): EsTlsMode {
  if (
    options.tlsMode === 'verify' ||
    options.tlsMode === 'caFingerprint' ||
    options.tlsMode === 'caCert' ||
    options.tlsMode === 'skip'
  ) {
    return options.tlsMode;
  }
  if (toOptionalString(options.caFingerprint)) return 'caFingerprint';
  if (toOptionalString(options.caCert)) return 'caCert';
  if (options.rejectUnauthorized === false) return 'skip';
  return 'verify';
}

export function buildClientOptions(options: ElasticsearchDataSourceOptions): ClientOptions {
  const endpointMode = resolveEndpointMode(options);
  const authMode = resolveAuthMode(options);
  const tlsMode = resolveTlsMode(options);

  const clientOpts: ClientOptions = {};

  if (endpointMode === 'cloud') {
    const cloudId = toOptionalString(options.cloudId);
    if (!cloudId) {
      throw new Error('Elastic Cloud ID is required when endpoint mode is cloud');
    }
    clientOpts.cloud = { id: cloudId };
  } else {
    const nodes = (options.nodes || 'http://localhost:9200')
      .split(',')
      .map((node) => node.trim())
      .filter(Boolean);
    clientOpts.nodes = nodes;
  }

  if (authMode === 'bearer') {
    const bearer = toOptionalString(options.bearerToken);
    if (bearer) {
      clientOpts.auth = { bearer };
    }
  } else if (authMode === 'apiKey') {
    const apiKey = toOptionalString(options.apiKey);
    if (apiKey) {
      clientOpts.auth = { apiKey: normaliseApiKey(apiKey) };
    }
  } else if (authMode === 'basic') {
    const username = toOptionalString(options.username);
    if (username) {
      clientOpts.auth = {
        username,
        password: options.password || '',
      };
    }
  }

  const servername = toOptionalString(options.tlsServerName);
  if (tlsMode === 'caFingerprint') {
    const fp = toOptionalString(options.caFingerprint);
    if (fp) {
      clientOpts.caFingerprint = normalizeCaFingerprint(fp);
      // Required by @elastic/elasticsearch UndiciConnection so self-signed ES 8.x CA chains reach isCaFingerprintMatch()
      clientOpts.tls = {
        rejectUnauthorized: false,
        ...(servername ? { servername } : {}),
      };
    } else if (servername) {
      clientOpts.tls = { servername };
    }
  } else if (tlsMode === 'caCert') {
    const ca = toOptionalString(options.caCert);
    clientOpts.tls = {
      ...(ca ? { ca } : {}),
      rejectUnauthorized: true,
      ...(servername ? { servername } : {}),
    };
  } else if (tlsMode === 'skip') {
    clientOpts.tls = {
      rejectUnauthorized: false,
      ...(servername ? { servername } : {}),
    };
  } else if (servername) {
    clientOpts.tls = {
      rejectUnauthorized: true,
      servername,
    };
  }

  if (
    typeof options.requestTimeoutMs === 'number' &&
    Number.isFinite(options.requestTimeoutMs) &&
    options.requestTimeoutMs >= 1000
  ) {
    clientOpts.requestTimeout = Math.min(300000, Math.trunc(options.requestTimeoutMs));
  }
  if (typeof options.maxRetries === 'number' && Number.isFinite(options.maxRetries) && options.maxRetries >= 0) {
    clientOpts.maxRetries = Math.min(10, Math.trunc(options.maxRetries));
  }
  if (options.compression === true) {
    clientOpts.compression = true;
  }

  return clientOpts;
}

function collectResolvedNames(rawResolve: unknown, out: Set<string>): void {
  const unwrapped = isRecord(rawResolve) && isRecord(rawResolve.body) ? rawResolve.body : rawResolve;
  if (!isRecord(unwrapped)) return;

  for (const bucketKey of ['indices', 'data_streams', 'aliases'] as const) {
    const arr = unwrapped[bucketKey];
    if (!Array.isArray(arr)) continue;
    for (const entry of arr) {
      if (!isRecord(entry)) continue;
      if (entry.open === false) continue;
      const name = toOptionalString(entry.name);
      if (name && !name.startsWith('.')) {
        out.add(name);
      }
    }
  }
}

async function readIndexNames(client: Client, options: ElasticsearchDataSourceOptions): Promise<string[]> {
  const indexPattern = toOptionalString(options.indexPattern) || '*';
  const names = new Set<string>();

  const [resolveOutcome, catOutcome] = await Promise.allSettled([
    typeof client.indices?.resolveIndex === 'function'
      ? client.indices.resolveIndex({ name: indexPattern })
      : Promise.resolve(null),
    client.cat.indices({
      index: indexPattern,
      format: 'json',
      h: 'index',
    }),
  ]);

  if (resolveOutcome.status === 'fulfilled' && resolveOutcome.value) {
    collectResolvedNames(resolveOutcome.value, names);
  }

  if (catOutcome.status === 'fulfilled') {
    const catBody =
      isRecord(catOutcome.value) && Array.isArray(catOutcome.value.body) ? catOutcome.value.body : catOutcome.value;
    if (Array.isArray(catBody)) {
      for (const item of catBody) {
        const idxName = isRecord(item) ? toOptionalString(item.index) : undefined;
        if (idxName && !idxName.startsWith('.')) {
          names.add(idxName);
        }
      }
    }
  }

  if (resolveOutcome.status === 'rejected' && catOutcome.status === 'rejected') {
    throw catOutcome.reason || resolveOutcome.reason;
  }

  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

export async function introspectIndex(client: Client, indexName: string): Promise<CollectionOptions> {
  const mappingResult = await client.indices.getMapping({ index: indexName });
  const mappingRoot = isRecord(mappingResult) ? mappingResult[indexName] : undefined;
  const mappings = isRecord(mappingRoot) ? mappingRoot.mappings : undefined;
  const properties = isRecord(mappings) && isRecord(mappings.properties) ? mappings.properties : {};

  const fields: FieldOptions[] = [
    {
      name: '_id',
      field: '_id',
      type: 'string',
      rawType: '_id',
      primaryKey: true,
      autoIncrement: false,
      allowNull: false,
      interface: 'input',
      uiSchema: {
        type: 'string',
        title: '_id',
        'x-component': 'Input',
        'x-read-pretty': true,
      },
    },
  ];

  for (const [fieldName, fieldMeta] of Object.entries(properties)) {
    const meta: ElasticsearchFieldMapping = isRecord(fieldMeta) ? fieldMeta : {};
    const esType = meta.type || 'object';
    const mapped = mapEsType(esType);
    const keyword = isRecord(meta.fields) && meta.fields.keyword;
    const hasKeyword = esType === 'text' && isRecord(keyword) && keyword.type === 'keyword' && keyword.index !== false;

    fields.push({
      name: fieldName,
      field: fieldName,
      rawType: esType,
      hasKeyword,
      type: mapped.type,
      interface: mapped.interface,
      allowNull: true,
      uiSchema: {
        ...mapped.uiSchema,
        title: fieldName,
      },
    });
  }

  return {
    name: indexName,
    tableName: indexName,
    title: indexName,
    fields,
    filterTargetKey: '_id',
    repository: 'elasticsearch-repo',
    timestamps: false,
    introspected: true,
    simplePaginate: true,
  };
}

function mergeFieldOptions(introspected: FieldOptions, local?: Partial<FieldOptions>): FieldOptions {
  if (!local) {
    return introspected;
  }

  return {
    ...introspected,
    ...local,
    name: introspected.name,
    field: local.field || introspected.field,
    rawType: introspected.rawType,
    hasKeyword: introspected.hasKeyword,
    type: local.type || introspected.type,
    interface: local.interface || introspected.interface,
    uiSchema: {
      ...(introspected.uiSchema || {}),
      ...(local.uiSchema || {}),
    },
  };
}

function mergeCollectionOptions(
  introspected: CollectionOptions,
  localOptions?: PartialCollectionOptions,
): CollectionOptions {
  if (!localOptions) {
    return introspected;
  }

  const localFields = Array.isArray(localOptions.fields) ? localOptions.fields : [];
  const localFieldsByName = new Map(localFields.map((field) => [field.name, field]));
  const introspectedFieldNames = new Set(introspected.fields.map((field) => field.name));
  const mergedFields = introspected.fields.map((field) => mergeFieldOptions(field, localFieldsByName.get(field.name)));
  const extraFields = localFields.filter(
    (field): field is FieldOptions => !!field.name && !introspectedFieldNames.has(field.name),
  );

  return {
    ...introspected,
    ...localOptions,
    name: introspected.name,
    tableName: introspected.tableName,
    fields: [...mergedFields, ...extraFields],
    filterTargetKey: '_id',
    repository: 'elasticsearch-repo',
    timestamps: false,
    introspected: true,
    simplePaginate: true,
  };
}

export class ElasticsearchDataSource extends DataSource {
  private get esClient(): Client {
    return (this.collectionManager as ElasticsearchCollectionManager | undefined)?.esClient;
  }

  private getConnectionOptions(options?: unknown): ElasticsearchDataSourceOptions {
    return getElasticsearchConnectionOptions(options || this.options);
  }

  createCollectionManager(options: unknown = {}) {
    const connectionOptions = this.getConnectionOptions(options);
    const clientOpts = buildClientOptions(connectionOptions);
    const esClient = new Client(clientOpts);

    return new ElasticsearchCollectionManager({
      esClient,
    });
  }

  async load(options: { localData?: ElasticsearchLocalData } = {}) {
    try {
      const connOpts = this.getConnectionOptions();
      let connected = false;
      try {
        connected = Boolean(await this.esClient.ping());
      } catch (pingErr) {
        const statusCode = isRecord(pingErr) && typeof pingErr.statusCode === 'number' ? pingErr.statusCode : undefined;
        if (statusCode !== 403) {
          throw pingErr;
        }
      }
      if (!connected) {
        // Least-privilege index-scoped ES 8.x API keys receive 403 on HEAD /; verify index read access instead
        await this.esClient.fieldCaps({
          index: toOptionalString(connOpts.indexPattern) || '*',
          fields: '@timestamp',
        });
      }
      this.logger?.info?.('[Elasticsearch] Connection established successfully');
    } catch (error) {
      this.logger?.error?.('[Elasticsearch] Failed to connect:', error);
      throw error;
    }

    try {
      const indexNames = await this.getIndexNamesForLoad();

      this.logger?.info?.(`[Elasticsearch] Loading ${indexNames.length} indices`);

      let loaded = 0;
      const total = indexNames.length;

      for (const indexName of indexNames) {
        try {
          const collectionOptions = mergeCollectionOptions(
            await introspectIndex(this.esClient, indexName),
            options.localData?.[indexName],
          );

          this.collectionManager.defineCollection(collectionOptions);
          this.markUnsupportedActions(indexName);

          loaded++;
          this.emitLoadingProgress({ total, loaded });
        } catch (error) {
          this.logger?.error?.(`[Elasticsearch] Failed to introspect index ${indexName}:`, error);
        }
      }

      this.logger?.info?.(`[Elasticsearch] Successfully loaded ${loaded}/${total} indices as collections`);
    } catch (error) {
      this.logger?.error?.('[Elasticsearch] Failed to introspect indices:', error);
      throw error;
    }
  }

  private async getIndexNamesForLoad(): Promise<string[]> {
    const connectionOptions = this.getConnectionOptions();

    if (connectionOptions.addAllCollections === false) {
      const selectedCollections = normalizeElasticsearchCollectionNames(connectionOptions.selectedCollections);
      return selectedCollections.filter((name) => !name.startsWith('.'));
    }

    return readIndexNames(this.esClient, connectionOptions);
  }

  private markUnsupportedActions(collectionName: string) {
    const collection = this.collectionManager.getCollection(collectionName);
    if (!collection) {
      return;
    }

    collection.unavailableActions = () => ['add', 'remove', 'set', 'toggle', 'firstOrCreate', 'updateOrCreate'];
  }

  async readTables(): Promise<ElasticsearchIndexInfo[]> {
    try {
      return ElasticsearchDataSource.readIndices(this.getConnectionOptions(), this.esClient);
    } catch (error) {
      this.logger?.error?.('[Elasticsearch] readTables failed:', error);
      return [];
    }
  }

  async loadTables(ctx: unknown, tables: string[]): Promise<void> {
    if (!tables?.length) {
      return;
    }

    this.logger?.info?.(`[Elasticsearch] Loading ${tables.length} specific indices:`, tables);

    for (const indexName of tables) {
      try {
        const collectionOptions = await introspectIndex(this.esClient, indexName);

        this.collectionManager.defineCollection(collectionOptions);
        this.markUnsupportedActions(indexName);

        this.logger?.debug?.(`[Elasticsearch] Loaded index ${indexName} as collection`);
      } catch (error) {
        this.logger?.error?.(`[Elasticsearch] Failed to load index ${indexName}:`, error);
        throw error;
      }
    }
  }

  publicOptions() {
    const opts = this.getConnectionOptions();
    const endpointMode = resolveEndpointMode(opts);
    const authMode = resolveAuthMode(opts);
    const tlsMode = resolveTlsMode(opts);
    return {
      endpointMode,
      nodes: opts.nodes,
      cloudId: opts.cloudId,
      authMode,
      username: opts.username,
      hasPassword: Boolean(toOptionalString(opts.password)),
      hasApiKey: Boolean(toOptionalString(opts.apiKey)),
      hasBearerToken: Boolean(toOptionalString(opts.bearerToken)),
      tlsMode,
      caFingerprint: opts.caFingerprint,
      hasCaCert: Boolean(toOptionalString(opts.caCert)),
      tlsServerName: opts.tlsServerName,
      rejectUnauthorized: tlsMode !== 'skip',
      requestTimeoutMs: opts.requestTimeoutMs,
      maxRetries: opts.maxRetries,
      compression: opts.compression === true,
      indexPattern: opts.indexPattern,
      addAllCollections: opts.addAllCollections,
      selectedCollections: opts.selectedCollections,
      isExternal: true,
    };
  }

  async close() {
    if (this.esClient) {
      await this.esClient.close();
    }
  }

  static async readIndices(
    options?: ElasticsearchDataSourceOptions,
    existingClient?: Client,
  ): Promise<ElasticsearchIndexInfo[]> {
    const connectionOptions = getElasticsearchConnectionOptions(options);
    const client = existingClient || new Client(buildClientOptions(connectionOptions));

    try {
      const indexNames = await readIndexNames(client, connectionOptions);
      return indexNames.map((name) => ({ name }));
    } finally {
      if (!existingClient) {
        await client.close();
      }
    }
  }

  static async testConnection(options?: ElasticsearchDataSourceOptions): Promise<boolean> {
    if (!options) {
      throw new Error('Connection options are required');
    }

    const endpointMode = resolveEndpointMode(options);
    if (endpointMode === 'cloud') {
      if (!toOptionalString(options.cloudId)) {
        throw new Error('Elastic Cloud ID is required');
      }
    } else if (!toOptionalString(options.nodes)) {
      throw new Error('At least one Elasticsearch node URL is required');
    }

    const clientOpts = buildClientOptions(options);
    const client = new Client(clientOpts);

    try {
      // 1. Prefer `GET /` (`client.info()`) on Elasticsearch 8.x (verifies TLS, auth, and cluster identity)
      try {
        const info = await client.info();
        const unwrappedInfo = isRecord(info) && isRecord(info.body) ? info.body : info;
        if (
          isRecord(unwrappedInfo) &&
          (toOptionalString(unwrappedInfo.cluster_name) || isRecord(unwrappedInfo.version))
        ) {
          return true;
        }
      } catch (infoErr) {
        const statusCode = isRecord(infoErr) && typeof infoErr.statusCode === 'number' ? infoErr.statusCode : undefined;
        // Least-privilege index-scoped API keys / Service tokens on ES 8.x may receive 403 on `GET /`
        if (statusCode === 403) {
          await client.fieldCaps({
            index: toOptionalString(options.indexPattern) || '*',
            fields: '@timestamp',
          });
          return true;
        }
        throw infoErr;
      }

      // 2. Fallback for minimal/mock servers where `GET /` returns `{}`
      const pingResult = await client.ping();
      if (!pingResult) {
        throw new Error('Elasticsearch cluster did not respond to ping');
      }

      try {
        const health = await client.cluster.health();
        const unwrappedHealth = isRecord(health) && isRecord(health.body) ? health.body : health;
        if (!isRecord(unwrappedHealth) || !toOptionalString(unwrappedHealth.cluster_name)) {
          throw new Error('Unable to retrieve cluster health');
        }
      } catch (healthErr) {
        const statusCode =
          isRecord(healthErr) && typeof healthErr.statusCode === 'number' ? healthErr.statusCode : undefined;
        if (statusCode === 403) {
          await client.fieldCaps({
            index: toOptionalString(options.indexPattern) || '*',
            fields: '@timestamp',
          });
          return true;
        }
        throw healthErr;
      }

      return true;
    } catch (error) {
      throw new Error(`Failed to connect to Elasticsearch: ${getErrorMessage(error)}`);
    } finally {
      await client.close();
    }
  }
}
