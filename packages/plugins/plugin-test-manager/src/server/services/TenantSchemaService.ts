/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type Application from '@nocobase/server';
import { QueryTypes, Sequelize } from 'sequelize';
import {
  EPHEMERAL_SCHEMA_PREFIX,
  EXTERNAL_POSTGRES_TYPE,
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANT_MIGRATION_STATES_COLLECTION,
  TEST_TENANTS_COLLECTION,
} from '../../shared/constants';
import { assertIsolatedTestSchemaName, assertValidPgIdentifier, isPlainRecord, quotePgIdent } from '../../shared/diff';
import type {
  DbTableAssertionSpec,
  DbTableSeedSpec,
  SavedPostgresSourceSummary,
  TestDatasetRecord,
  TestTenantRecord,
} from '../../shared/types';
import type { TenantMetadataStoreService } from './TenantMetadataStoreService';

export interface TenantDbExecutor {
  dialect: 'postgres' | 'sqlite' | 'other';
  sequelize: Sequelize;
  ownConnection: boolean;
}

export type CustomSequelizeResolver = (tenant: TestTenantRecord) => Promise<TenantDbExecutor>;

export interface RawPostgresOptions {
  host?: string;
  port?: number | string;
  database?: string;
  schema?: string;
  username?: string;
  password?: string;
  ssl?: boolean;
  sslCa?: string;
}

const RESERVED_METADATA_TABLES = new Set<string>([
  TEST_TENANTS_COLLECTION,
  TEST_TENANT_MIGRATION_STATES_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_RUNS_COLLECTION,
  TEST_CASE_RESULTS_COLLECTION,
]);

function parsePort(raw: unknown): number {
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : 5432;
}

export class TenantSchemaService {
  private customResolver: CustomSequelizeResolver | null = null;
  private metadataStore: TenantMetadataStoreService | null = null;

  constructor(private readonly app: Application) {}

  attachMetadataStore(store: TenantMetadataStoreService): void {
    this.metadataStore = store;
  }

  setCustomSequelizeResolver(resolver: CustomSequelizeResolver | null): void {
    this.customResolver = resolver;
  }

  hasCustomSequelizeResolver(): boolean {
    return this.customResolver !== null;
  }

  hasDataSourcesCollection(): boolean {
    try {
      return Boolean(this.app.db.getCollection('dataSources'));
    } catch {
      return false;
    }
  }

  async listSavedPostgresSources(): Promise<SavedPostgresSourceSummary[]> {
    if (!this.hasDataSourcesCollection()) {
      return [];
    }
    const repo = this.app.db.getRepository('dataSources');
    const rows = (await repo.find({
      filter: { type: EXTERNAL_POSTGRES_TYPE },
    })) as Model[];
    const results: SavedPostgresSourceSummary[] = [];
    for (const row of rows) {
      const key = String(row.get('key') || '').trim();
      const options = row.get('options');
      if (!key || !isPlainRecord(options)) continue;
      const host = typeof options.host === 'string' ? options.host.trim() : '';
      const username = typeof options.username === 'string' ? options.username.trim() : '';
      if (!host || !username) continue;
      results.push({
        key,
        displayName: String(row.get('displayName') || key),
        host,
        port: parsePort(options.port),
        database: typeof options.database === 'string' ? options.database.trim() : '',
        schema: typeof options.schema === 'string' && options.schema.trim() ? options.schema.trim() : 'public',
        username,
        ssl: Boolean(options.ssl),
      });
    }
    return results;
  }

  async resolvePostgresOptions(tenant: TestTenantRecord): Promise<RawPostgresOptions> {
    const sourceKey = String(tenant.sourceConnectionKey || tenant.dataSourceKey || '').trim();
    if (!sourceKey || !this.hasDataSourcesCollection()) {
      throw new Error(`Tenant "${tenant.key}" has no saved External PostgreSQL sourceConnectionKey configured`);
    }
    const repo = this.app.db.getRepository('dataSources');
    const sourceRecord = (await repo.findOne({
      filter: { key: sourceKey, type: EXTERNAL_POSTGRES_TYPE },
    })) as Model | null;
    if (!sourceRecord) {
      throw new Error(`Saved PostgreSQL connection "${sourceKey}" does not exist`);
    }
    const raw = sourceRecord.get('options');
    if (!isPlainRecord(raw)) {
      throw new Error(`Saved PostgreSQL connection "${sourceKey}" has invalid options`);
    }
    const overrideDb =
      tenant.isolationMode === 'postgres_database' && tenant.postgresDatabase?.trim()
        ? assertValidPgIdentifier(tenant.postgresDatabase, 'database')
        : undefined;
    return {
      host: typeof raw.host === 'string' ? raw.host.trim() : '',
      port: parsePort(raw.port),
      database: overrideDb || (typeof raw.database === 'string' ? raw.database.trim() : ''),
      schema: assertIsolatedTestSchemaName(tenant.postgresSchema),
      username: typeof raw.username === 'string' ? raw.username.trim() : '',
      password: typeof raw.password === 'string' ? raw.password : '',
      ssl: Boolean(raw.ssl),
      sslCa: typeof raw.sslCa === 'string' ? raw.sslCa : undefined,
    };
  }

  async acquireExecutor(tenant: TestTenantRecord): Promise<TenantDbExecutor> {
    if (this.customResolver) {
      return this.customResolver(tenant);
    }

    const dsKey = String(tenant.dataSourceKey || '').trim();
    if (dsKey && this.app.dataSourceManager) {
      const existingDs = this.app.dataSourceManager.get(dsKey) as
        | { collectionManager?: { db?: { sequelize?: Sequelize } } }
        | undefined;
      const existingSeq = existingDs?.collectionManager?.db?.sequelize;
      if (existingSeq) {
        const dialectName = existingSeq.getDialect();
        return {
          dialect: dialectName === 'postgres' ? 'postgres' : dialectName === 'sqlite' ? 'sqlite' : 'other',
          sequelize: existingSeq,
          ownConnection: false,
        };
      }
    }

    const pgOpts = await this.resolvePostgresOptions(tenant);
    if (!pgOpts.host || !pgOpts.database || !pgOpts.username) {
      throw new Error(`Incomplete PostgreSQL connection parameters for tenant "${tenant.key}"`);
    }

    const dialectOptions: Record<string, unknown> = {};
    if (pgOpts.ssl) {
      dialectOptions.ssl = pgOpts.sslCa
        ? { rejectUnauthorized: true, ca: pgOpts.sslCa }
        : { rejectUnauthorized: false };
    }

    const sequelize = new Sequelize({
      dialect: 'postgres',
      host: pgOpts.host,
      port: parsePort(pgOpts.port),
      database: pgOpts.database,
      username: pgOpts.username,
      password: pgOpts.password,
      schema: pgOpts.schema,
      logging: false,
      dialectOptions,
      pool: { max: 2, min: 0, idle: 5_000 },
    });

    return {
      dialect: 'postgres',
      sequelize,
      ownConnection: true,
    };
  }

  private async releaseExecutor(executor: TenantDbExecutor): Promise<void> {
    if (executor.ownConnection) {
      await executor.sequelize.close();
    }
  }

  private qualifyTable(dialect: TenantDbExecutor['dialect'], schema: string, table: string): string {
    const cleanTable = quotePgIdent(table, 'table');
    if (dialect === 'postgres') {
      const cleanSchema = quotePgIdent(assertIsolatedTestSchemaName(schema), 'schema');
      return `${cleanSchema}.${cleanTable}`;
    }
    return cleanTable;
  }

  async initTenantSchema(tenantId: number): Promise<{
    tenantKey: string;
    dataSourceKey: string;
    schema: string;
    ddlApplied: boolean;
  }> {
    const tenantRepo = this.app.db.getRepository(TEST_TENANTS_COLLECTION);
    const tenantModel = (await tenantRepo.findOne({ filterByTk: tenantId })) as Model | null;
    if (!tenantModel) {
      throw new Error(`Test tenant #${tenantId} not found`);
    }
    const tenant = tenantModel.toJSON() as TestTenantRecord;
    const cleanSchema = assertIsolatedTestSchemaName(tenant.postgresSchema);
    const cleanTenantKey = assertValidPgIdentifier(tenant.key, 'tenant key');
    const targetDataSourceKey =
      tenant.dataSourceKey && tenant.dataSourceKey.trim()
        ? assertValidPgIdentifier(tenant.dataSourceKey, 'dataSourceKey')
        : `pg_qa_${cleanTenantKey}`;

    const executor = await this.acquireExecutor(tenant);
    let ddlApplied = false;
    try {
      await executor.sequelize.transaction(async (transaction) => {
        if (executor.dialect === 'postgres') {
          await executor.sequelize.query(`CREATE SCHEMA IF NOT EXISTS ${quotePgIdent(cleanSchema, 'schema')}`, {
            transaction,
          });
          await executor.sequelize.query(`SET LOCAL search_path TO ${quotePgIdent(cleanSchema, 'schema')}`, {
            transaction,
          });
        }
        if (typeof tenant.ddlSql === 'string' && tenant.ddlSql.trim()) {
          const statements = tenant.ddlSql
            .split(';')
            .map((stmt) => stmt.trim())
            .filter(Boolean);
          for (const stmt of statements) {
            await executor.sequelize.query(stmt, { transaction });
          }
          ddlApplied = statements.length > 0;
        }
      });
    } finally {
      await this.releaseExecutor(executor);
    }

    // Register or update the tenant's External PostgreSQL datasource entry when sourceConnectionKey is used and postgres-external type is registered
    const externalPgTypeRegistered = Boolean(
      (
        this.app.dataSourceManager as unknown as { factory?: { getClass?: (type: string) => unknown } } | undefined
      )?.factory?.getClass?.(EXTERNAL_POSTGRES_TYPE),
    );
    if (tenant.sourceConnectionKey && this.hasDataSourcesCollection() && externalPgTypeRegistered) {
      const pgOpts = await this.resolvePostgresOptions(tenant);
      const dsRepo = this.app.db.getRepository('dataSources');
      const existingDsRecord = (await dsRepo.findOne({
        filter: { key: targetDataSourceKey },
      })) as Model | null;
      const dsValues = {
        key: targetDataSourceKey,
        displayName: `[QA] ${tenant.name}`,
        type: EXTERNAL_POSTGRES_TYPE,
        enabled: true,
        options: {
          host: pgOpts.host,
          port: pgOpts.port,
          database: pgOpts.database,
          schema: cleanSchema,
          username: pgOpts.username,
          password: pgOpts.password,
          ssl: pgOpts.ssl,
          addAllCollections: true,
          autoDiscover: true,
          ...(pgOpts.sslCa ? { sslCa: pgOpts.sslCa } : {}),
        },
      };
      if (existingDsRecord) {
        await existingDsRecord.update(dsValues);
      } else {
        await dsRepo.create({ values: dsValues });
      }
    }

    await tenantModel.update({
      postgresSchema: cleanSchema,
      dataSourceKey: targetDataSourceKey,
      schemaInitialized: true,
      lastSchemaSyncAt: new Date().toISOString(),
    });

    const updatedTenant = tenantModel.toJSON() as TestTenantRecord;
    let externalStoreActive = false;
    if (this.metadataStore) {
      const storeSync = await this.metadataStore.syncAndMigrateTenantStore(updatedTenant);
      externalStoreActive = storeSync.externalStoreActive;
    }

    const activeDs = this.app.dataSourceManager?.get(targetDataSourceKey) as { load?: () => Promise<void> } | undefined;
    if (typeof activeDs?.load === 'function') {
      await activeDs.load().catch(() => undefined);
    }

    return {
      tenantKey: tenant.key,
      dataSourceKey: targetDataSourceKey,
      schema: cleanSchema,
      ddlApplied,
      ...(externalStoreActive ? { managementExternalStore: true } : {}),
    };
  }

  deriveEphemeralSchemaName(tenantKey: string, runId: number): string {
    const cleanKey = assertValidPgIdentifier(tenantKey, 'tenant key')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .slice(0, 32);
    const candidate = `${EPHEMERAL_SCHEMA_PREFIX}${cleanKey}_${Math.trunc(Math.abs(runId))}`.slice(0, 63);
    return assertIsolatedTestSchemaName(candidate);
  }

  async initEphemeralSchemaForRun(
    tenant: TestTenantRecord,
    ephemeralSchema: string,
  ): Promise<{ schema: string; ddlApplied: boolean }> {
    const cleanSchema = assertIsolatedTestSchemaName(ephemeralSchema);
    if (!cleanSchema.startsWith(EPHEMERAL_SCHEMA_PREFIX)) {
      throw new Error(`Ephemeral schema "${cleanSchema}" must start with "${EPHEMERAL_SCHEMA_PREFIX}"`);
    }

    const executor = await this.acquireExecutor(tenant);
    let ddlApplied = false;
    try {
      await executor.sequelize.transaction(async (transaction) => {
        if (executor.dialect === 'postgres') {
          await executor.sequelize.query(`CREATE SCHEMA IF NOT EXISTS ${quotePgIdent(cleanSchema, 'schema')}`, {
            transaction,
          });
          await executor.sequelize.query(`SET LOCAL search_path TO ${quotePgIdent(cleanSchema, 'schema')}`, {
            transaction,
          });
        }
        if (typeof tenant.ddlSql === 'string' && tenant.ddlSql.trim()) {
          const statements = tenant.ddlSql
            .split(';')
            .map((stmt) => stmt.trim())
            .filter(Boolean);
          for (const stmt of statements) {
            await executor.sequelize.query(stmt, { transaction });
          }
          ddlApplied = statements.length > 0;
        }
      });
    } finally {
      await this.releaseExecutor(executor);
    }

    return { schema: cleanSchema, ddlApplied };
  }

  async dropEphemeralSchema(tenant: TestTenantRecord, ephemeralSchema: string): Promise<boolean> {
    const cleanSchema = assertIsolatedTestSchemaName(ephemeralSchema);
    if (!cleanSchema.startsWith(EPHEMERAL_SCHEMA_PREFIX) || cleanSchema === tenant.postgresSchema) {
      return false;
    }

    const executor = await this.acquireExecutor(tenant);
    try {
      if (executor.dialect === 'postgres') {
        await executor.sequelize.query(`DROP SCHEMA IF EXISTS ${quotePgIdent(cleanSchema, 'schema')} CASCADE`);
        return true;
      }
      return false;
    } finally {
      await this.releaseExecutor(executor);
    }
  }

  async seedTenantDatasets(
    tenant: TestTenantRecord,
    datasets: TestDatasetRecord[],
    schemaOverride?: string | null,
  ): Promise<{
    tablesSeeded: number;
    rowsInserted: number;
  }> {
    const cleanSchema = assertIsolatedTestSchemaName(schemaOverride || tenant.postgresSchema);
    const actionable = datasets.filter(
      (ds) => (Array.isArray(ds.seedTables) && ds.seedTables.length > 0) || Boolean(ds.seedSql?.trim()),
    );
    if (actionable.length === 0) {
      return { tablesSeeded: 0, rowsInserted: 0 };
    }

    const executor = await this.acquireExecutor(tenant);
    let tablesSeeded = 0;
    let rowsInserted = 0;
    try {
      await executor.sequelize.transaction(async (transaction) => {
        if (executor.dialect === 'postgres') {
          await executor.sequelize.query(`CREATE SCHEMA IF NOT EXISTS ${quotePgIdent(cleanSchema, 'schema')}`, {
            transaction,
          });
          await executor.sequelize.query(`SET LOCAL search_path TO ${quotePgIdent(cleanSchema, 'schema')}`, {
            transaction,
          });
        }

        for (const ds of actionable) {
          const tableSpecs: DbTableSeedSpec[] = Array.isArray(ds.seedTables) ? ds.seedTables : [];
          for (const spec of tableSpecs) {
            if (RESERVED_METADATA_TABLES.has(spec.table)) {
              throw new Error(
                `Table "${spec.table}" is a reserved Test Manager metadata table and cannot be truncated by dataset seeding`,
              );
            }
            const qualified = this.qualifyTable(executor.dialect, cleanSchema, spec.table);
            if (spec.truncateFirst !== false) {
              if (executor.dialect === 'postgres') {
                await executor.sequelize.query(`TRUNCATE TABLE ${qualified} RESTART IDENTITY CASCADE`, {
                  transaction,
                });
              } else {
                await executor.sequelize.query(`DELETE FROM ${qualified}`, { transaction });
              }
            }
            tablesSeeded += 1;
            const rows = Array.isArray(spec.rows) ? spec.rows : [];
            for (const row of rows) {
              if (!isPlainRecord(row)) continue;
              const columns = Object.keys(row);
              if (columns.length === 0) continue;
              const quotedCols = columns.map((col) => quotePgIdent(col, 'column')).join(', ');
              const bindParams: Record<string, unknown> = {};
              const placeholders = columns
                .map((col, idx) => {
                  const key = `p_${idx}`;
                  const val = row[col];
                  bindParams[key] = val !== null && typeof val === 'object' ? JSON.stringify(val) : val;
                  return `:${key}`;
                })
                .join(', ');
              await executor.sequelize.query(`INSERT INTO ${qualified} (${quotedCols}) VALUES (${placeholders})`, {
                replacements: bindParams,
                transaction,
              });
              rowsInserted += 1;
            }
          }

          if (typeof ds.seedSql === 'string' && ds.seedSql.trim()) {
            const statements = ds.seedSql
              .split(';')
              .map((s) => s.trim())
              .filter(Boolean);
            for (const stmt of statements) {
              await executor.sequelize.query(stmt, { transaction });
            }
          }
        }
      });
    } finally {
      await this.releaseExecutor(executor);
    }

    return { tablesSeeded, rowsInserted };
  }

  async captureActualDbState(
    tenant: TestTenantRecord,
    assertions: DbTableAssertionSpec[],
    schemaOverride?: string | null,
  ): Promise<Record<string, Array<Record<string, unknown>>>> {
    if (!Array.isArray(assertions) || assertions.length === 0) {
      return {};
    }
    const cleanSchema = assertIsolatedTestSchemaName(schemaOverride || tenant.postgresSchema);
    const executor = await this.acquireExecutor(tenant);
    const state: Record<string, Array<Record<string, unknown>>> = {};

    try {
      for (const spec of assertions) {
        const qualified = this.qualifyTable(executor.dialect, cleanSchema, spec.table);
        const replacements: Record<string, unknown> = {};
        const whereClauses: string[] = [];

        if (isPlainRecord(spec.where)) {
          let idx = 0;
          for (const [col, val] of Object.entries(spec.where)) {
            const quotedCol = quotePgIdent(col, 'where column');
            if (val === null) {
              whereClauses.push(`${quotedCol} IS NULL`);
            } else {
              const paramKey = `w_${idx}`;
              idx += 1;
              replacements[paramKey] = val;
              whereClauses.push(`${quotedCol} = :${paramKey}`);
            }
          }
        }

        const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
        const orderSql =
          typeof spec.orderBy === 'string' && spec.orderBy.trim()
            ? ` ORDER BY ${quotePgIdent(spec.orderBy, 'orderBy column')} ASC`
            : '';

        const rows = await executor.sequelize.query<Record<string, unknown>>(
          `SELECT * FROM ${qualified}${whereSql}${orderSql}`,
          {
            replacements,
            type: QueryTypes.SELECT,
          },
        );
        state[spec.table] = rows;
      }
    } finally {
      await this.releaseExecutor(executor);
    }

    return state;
  }
}
