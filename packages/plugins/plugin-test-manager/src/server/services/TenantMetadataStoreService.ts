/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash } from 'node:crypto';
import { Database, type CollectionOptions, type Model, type Repository } from '@nocobase/database';
import type Application from '@nocobase/server';
import { QueryTypes, type Transaction } from 'sequelize';
import {
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANT_MIGRATION_STATES_COLLECTION,
  TEST_TENANTS_COLLECTION,
} from '../../shared/constants';
import { assertIsolatedTestSchemaName, isPlainRecord, quotePgIdent } from '../../shared/diff';
import type { TestTenantRecord } from '../../shared/types';
import testCaseResultsCollection from '../collections/test-case-results';
import testCasesCollection from '../collections/test-cases';
import testDatasetRevisionsCollection from '../collections/test-dataset-revisions';
import testDatasetsCollection from '../collections/test-datasets';
import testRunsCollection from '../collections/test-runs';
import testSuitesCollection from '../collections/test-suites';
import { assertSafeTargetUrl } from './E2ERunnerService';
import { registerDatasetEdits, unregisterDatasetEdits } from './dataset-baseline';
import type { TenantSchemaService } from './TenantSchemaService';

export type CustomTenantMetadataDbResolver = (tenant: TestTenantRecord) => Promise<Database | null>;

interface LockHandleLike {
  runExclusive<T>(fn: () => Promise<T>, ttlMs?: number): Promise<T>;
}

interface LockManagerLike {
  tryAcquire(key: string, timeoutMs?: number): Promise<LockHandleLike | null>;
}

interface CachedTenantStore {
  key: string;
  db: Database;
  ownInstance: boolean;
  syncPromise: Promise<void> | null;
  synced: boolean;
}

export class TenantMigrationConflictError extends Error {
  public readonly status = 409;
  public readonly code = 'TENANT_MIGRATION_CONFLICT';

  constructor(
    message: string,
    public readonly conflictDetail: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TenantMigrationConflictError';
  }
}

const MIGRATION_BATCH_SIZE = 100;

const TENANT_MANAGED_COLLECTIONS: CollectionOptions[] = [
  testSuitesCollection,
  testDatasetsCollection,
  testDatasetRevisionsCollection,
  testCasesCollection,
  testRunsCollection,
  testCaseResultsCollection,
];

const PURE_EXTERNAL_MIGRATED_COLLECTIONS: string[] = [
  TEST_SUITES_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_CASE_RESULTS_COLLECTION,
];

const ALL_MIGRATED_COLLECTIONS: string[] = [...PURE_EXTERNAL_MIGRATED_COLLECTIONS, TEST_RUNS_COLLECTION];

export const TENANT_EXTERNAL_COLLECTION_NAMES = new Set<string>(ALL_MIGRATED_COLLECTIONS);

const VOLATILE_DIGEST_FIELDS = new Set(['createdAt', 'updatedAt']);

function stableCanonicalize(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (val instanceof Date) return JSON.stringify(val.toISOString());
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return `[${val.map((item) => stableCanonicalize(item)).join(',')}]`;
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableCanonicalize(obj[k])}`).join(',')}}`;
}

function computeRecordDigest(colName: string, json: Record<string, unknown>): string {
  // Compare every persisted business field, including nested evidence and dataset revisions.
  // PostgreSQL returns BIGINTs as strings while SQLite returns numbers.
  const definition = TENANT_MANAGED_COLLECTIONS.find((collection) => collection.name === colName);
  if (!definition?.fields) throw new Error(`Unknown tenant collection ${colName}`);
  const payload: Record<string, unknown> = {};
  for (const field of Object.values(definition.fields)) {
    if (!field.name || VOLATILE_DIGEST_FIELDS.has(field.name)) continue;
    const value = json[field.name];
    if (value == null) continue;
    payload[field.name] = field.type === 'bigInt' ? String(value) : value;
  }
  return createHash('sha256').update(stableCanonicalize(payload), 'utf8').digest('hex');
}

function isThinOutboxRunRow(json: Record<string, unknown>): boolean {
  return (
    json.summaryMetrics == null &&
    json.environmentSnapshot == null &&
    json.aiTriageSummary == null &&
    json.gitCommitMessage == null &&
    json.frozenManifest == null &&
    json.pendingRunSpec == null &&
    json.ingestReceipts == null &&
    json.onlyCaseIds == null &&
    json.errorMessage == null
  );
}

function buildScopedCollectionOptions(base: CollectionOptions, schema?: string): CollectionOptions {
  if (!schema) {
    return {
      ...base,
      fields: Array.isArray(base.fields) ? base.fields.map((f) => ({ ...f })) : [],
    };
  }
  const shortSchema = schema.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 22);
  const shortCol = base.name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .slice(0, 16);
  const scopedIndexes = Array.isArray(base.indexes)
    ? base.indexes.map((idx, idxNum) => ({
        ...idx,
        name: `idx_${shortSchema}_${shortCol}_${idxNum}`,
      }))
    : undefined;

  return {
    ...base,
    schema,
    ...(scopedIndexes ? { indexes: scopedIndexes } : {}),
    fields: Array.isArray(base.fields) ? base.fields.map((f) => ({ ...f })) : [],
  };
}

export interface TenantStoreAuditReport {
  tenantId: number;
  tenantKey: string;
  externalStoreActive: boolean;
  externalStoreVerified: boolean;
  healthy: boolean;
  collections: Record<
    string,
    {
      mainCount: number;
      externalCount: number;
      checkpointStatus: string;
      conflictDetail: Record<string, unknown> | null;
    }
  >;
  orphanOutboxRunIds: number[];
  missingOutboxRunIds: number[];
}

export class TenantMetadataStoreService {
  private readonly stores = new Map<string, CachedTenantStore>();
  private readonly localTenantLocks = new Map<number, Promise<unknown>>();
  private customDbResolver: CustomTenantMetadataDbResolver | null = null;

  constructor(
    private readonly app: Application,
    private readonly tenantSchemaService: TenantSchemaService,
  ) {}

  setCustomMetadataDbResolver(resolver: CustomTenantMetadataDbResolver | null): void {
    this.customDbResolver = resolver;
  }

  canConnectExternalStore(tenant: TestTenantRecord | null | undefined): boolean {
    if (!tenant || !tenant.schemaInitialized) return false;
    if (this.customDbResolver) return true;
    if (this.tenantSchemaService.hasCustomSequelizeResolver()) return false;
    const hasKey = Boolean(
      (tenant.sourceConnectionKey && tenant.sourceConnectionKey.trim()) || tenant.dataSourceKey?.trim(),
    );
    return hasKey && this.tenantSchemaService.hasDataSourcesCollection();
  }

  usesExternalStore(tenant: TestTenantRecord | null | undefined): boolean {
    if (!tenant || tenant.externalStoreVerified !== true) return false;
    return this.canConnectExternalStore(tenant);
  }

  private async runWithTenantMigrationLock<T>(tenantId: number, work: () => Promise<T>): Promise<T> {
    const lockKey = `test-manager:tenant-migrate:${tenantId}`;
    const lockManager = (this.app as unknown as { lockManager?: LockManagerLike }).lockManager;

    const executeSeriallyInProcess = async (): Promise<T> => {
      const prev = this.localTenantLocks.get(tenantId) ?? Promise.resolve();
      const next = prev.catch(() => undefined).then(() => work());
      const settledBarrier = next
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => {
          if (this.localTenantLocks.get(tenantId) === settledBarrier) {
            this.localTenantLocks.delete(tenantId);
          }
        });
      this.localTenantLocks.set(tenantId, settledBarrier);
      return next;
    };

    if (!lockManager?.tryAcquire) {
      return executeSeriallyInProcess();
    }

    const handle = await lockManager.tryAcquire(lockKey, 30_000);
    if (!handle) {
      throw new Error(`Could not acquire distributed migration lock for tenant #${tenantId}`);
    }
    return handle.runExclusive(() => executeSeriallyInProcess(), 120_000);
  }

  private async ensureCollectionsAndSync(entry: CachedTenantStore, schema?: string): Promise<void> {
    if (entry.synced) return;
    if (entry.syncPromise) {
      await entry.syncPromise;
      return;
    }

    entry.syncPromise = (async () => {
      if (schema && entry.db.sequelize.getDialect() === 'postgres') {
        await entry.db.sequelize.query(`CREATE SCHEMA IF NOT EXISTS ${quotePgIdent(schema, 'schema')}`);
      }

      let addedSuites = false;
      for (const colDef of TENANT_MANAGED_COLLECTIONS) {
        if (!entry.db.getCollection(colDef.name)) {
          entry.db.collection(buildScopedCollectionOptions(colDef, schema));
          if (colDef.name === TEST_SUITES_COLLECTION) {
            addedSuites = true;
          }
        }
      }

      registerDatasetEdits(entry.db);
      if (addedSuites) {
        entry.db.on(`${TEST_SUITES_COLLECTION}.beforeSave`, async (model: Model) => {
          if (
            model.changed('runnerWebhookUrl') &&
            typeof model.get('runnerWebhookUrl') === 'string' &&
            String(model.get('runnerWebhookUrl')).trim()
          ) {
            assertSafeTargetUrl(String(model.get('runnerWebhookUrl')));
          }
        });
      }

      await entry.db.sync({
        alter: { drop: false },
        force: false,
      });
      entry.synced = true;
    })();

    try {
      await entry.syncPromise;
    } finally {
      entry.syncPromise = null;
    }
  }

  private async openExternalDbConnection(tenant: TestTenantRecord): Promise<Database> {
    if (this.customDbResolver) {
      const customDb = await this.customDbResolver(tenant);
      if (customDb) {
        const cacheKey = `custom:${tenant.id}:${tenant.postgresSchema}`;
        let cached = this.stores.get(cacheKey);
        if (!cached || cached.db !== customDb) {
          cached = {
            key: cacheKey,
            db: customDb,
            ownInstance: false,
            syncPromise: null,
            synced: false,
          };
          this.stores.set(cacheKey, cached);
        }
        const pgSchema =
          customDb.sequelize.getDialect() === 'postgres'
            ? assertIsolatedTestSchemaName(tenant.postgresSchema)
            : undefined;
        await this.ensureCollectionsAndSync(cached, pgSchema);
        return customDb;
      }
    }

    const pgOpts = await this.tenantSchemaService.resolvePostgresOptions(tenant);
    const cleanSchema = assertIsolatedTestSchemaName(tenant.postgresSchema);
    const cacheKey = `pg:${pgOpts.host}:${String(pgOpts.port || 5432)}/${pgOpts.database}?schema=${cleanSchema}&user=${
      pgOpts.username
    }`;

    let entry = this.stores.get(cacheKey);
    if (!entry) {
      const dialectOptions: Record<string, unknown> = {};
      if (pgOpts.ssl) {
        dialectOptions.ssl = pgOpts.sslCa
          ? { rejectUnauthorized: true, ca: pgOpts.sslCa }
          : { rejectUnauthorized: false };
      }

      const extDb = new Database({
        dialect: 'postgres',
        host: pgOpts.host,
        port: Number(pgOpts.port || 5432),
        database: pgOpts.database,
        username: pgOpts.username,
        password: pgOpts.password,
        schema: cleanSchema,
        logging: false,
        define: {
          schema: cleanSchema,
        },
        dialectOptions,
        pool: { max: 5, min: 0, idle: 30_000 },
      });

      entry = {
        key: cacheKey,
        db: extDb,
        ownInstance: true,
        syncPromise: null,
        synced: false,
      };
      this.stores.set(cacheKey, entry);
    }

    await this.ensureCollectionsAndSync(entry, cleanSchema);
    return entry.db;
  }

  async getTenantDb(tenant: TestTenantRecord): Promise<Database> {
    if (!this.usesExternalStore(tenant)) {
      return this.app.db;
    }
    return this.openExternalDbConnection(tenant);
  }

  async getRepo(tenant: TestTenantRecord, collectionName: string): Promise<Repository> {
    const db = await this.getTenantDb(tenant);
    return db.getRepository(collectionName);
  }

  private async postgresSequenceState(db: Database, qualified: string, transaction?: Transaction) {
    const [state] = await db.sequelize.query<{ sequence: string | null; behind: boolean }>(
      `SELECT seq AS sequence,
              COALESCE(pg_sequence_last_value(seq::regclass), 0) < COALESCE((SELECT MAX("id") FROM ${qualified}), 0) AS behind
         FROM (SELECT pg_get_serial_sequence(:qualified, 'id') AS seq) AS serial`,
      { type: QueryTypes.SELECT, replacements: { qualified }, transaction },
    );
    return state;
  }

  async bumpPostgresIdSequence(db: Database, schema: string, tableName: string): Promise<void> {
    if (db.sequelize.getDialect() !== 'postgres') return;
    // Table names are case sensitive and can include a configured prefix.
    const qualified = db.utils.quoteTable(db.getModel(tableName).getTableName());
    if (!qualified.startsWith(`${quotePgIdent(schema, 'schema')}.`)) {
      throw new Error(`Unexpected metadata schema for ${qualified}`);
    }
    await db.sequelize.transaction(async (transaction) => {
      // Serialize the MAX(id) check with inserts. Never rewind a sequence after deletes or rollbacks.
      await db.sequelize.query(`LOCK TABLE ${qualified} IN SHARE ROW EXCLUSIVE MODE`, { transaction });
      const { sequence, behind } = await this.postgresSequenceState(db, qualified, transaction);
      if (!sequence) throw new Error(`Missing PostgreSQL ID sequence for ${qualified}`);
      if (behind) {
        await db.sequelize.query(`SELECT setval(:sequence::regclass, (SELECT MAX("id") FROM ${qualified}))`, {
          replacements: { sequence },
          transaction,
        });
      }
    });
  }

  private async upsertMigrationCheckpoint(
    tenantId: number,
    targetSchema: string,
    collectionName: string,
    patch: Record<string, unknown>,
  ): Promise<Model | null> {
    let hasTable = false;
    try {
      hasTable = Boolean(this.app.db.getCollection(TEST_TENANT_MIGRATION_STATES_COLLECTION));
    } catch {
      hasTable = false;
    }
    if (!hasTable) return null;

    const repo = this.app.db.getRepository(TEST_TENANT_MIGRATION_STATES_COLLECTION);
    const existing = (await repo.findOne({
      filter: { tenantId, collectionName },
    })) as Model | null;
    if (existing) {
      await existing.update({ targetSchema, ...patch });
      return existing;
    }
    return (await repo.create({
      values: {
        tenantId,
        targetSchema,
        collectionName,
        ...patch,
      },
    })) as Model;
  }

  private async loadMigrationCheckpoint(tenantId: number, collectionName: string): Promise<Model | null> {
    try {
      if (!this.app.db.getCollection(TEST_TENANT_MIGRATION_STATES_COLLECTION)) return null;
      return (await this.app.db.getRepository(TEST_TENANT_MIGRATION_STATES_COLLECTION).findOne({
        filter: { tenantId, collectionName },
      })) as Model | null;
    } catch {
      return null;
    }
  }

  async syncAndMigrateTenantStore(tenant: TestTenantRecord): Promise<{
    externalStoreActive: boolean;
    migratedCounts: Record<string, number>;
  }> {
    const migratedCounts: Record<string, number> = {
      [TEST_SUITES_COLLECTION]: 0,
      [TEST_DATASETS_COLLECTION]: 0,
      [TEST_DATASET_REVISIONS_COLLECTION]: 0,
      [TEST_CASES_COLLECTION]: 0,
      [TEST_RUNS_COLLECTION]: 0,
      [TEST_CASE_RESULTS_COLLECTION]: 0,
    };

    if (!this.canConnectExternalStore(tenant)) {
      return { externalStoreActive: false, migratedCounts };
    }

    return this.runWithTenantMigrationLock(tenant.id, async () => {
      const extDb = await this.openExternalDbConnection(tenant);
      if (extDb === this.app.db) {
        return { externalStoreActive: false, migratedCounts };
      }

      const cleanSchema = assertIsolatedTestSchemaName(tenant.postgresSchema);
      const verifiedIdsByCollection = new Map<string, number[]>();

      // Phase 1: Batch copy & strict per-record digest verification (never delete source before 100% verification)
      for (const colName of ALL_MIGRATED_COLLECTIONS) {
        let hasMainCol = false;
        try {
          hasMainCol = Boolean(this.app.db.getCollection(colName));
        } catch {
          hasMainCol = false;
        }
        if (!hasMainCol) {
          verifiedIdsByCollection.set(colName, []);
          continue;
        }

        const mainRepo = this.app.db.getRepository(colName);
        const extRepo = extDb.getRepository(colName);
        const checkpoint = await this.loadMigrationCheckpoint(tenant.id, colName);
        const prevStatus = checkpoint ? String(checkpoint.get('status') || 'pending') : 'pending';
        const resumeFromId = prevStatus === 'copying' ? Math.max(0, Number(checkpoint?.get('lastCopiedId') || 0)) : 0;
        const priorVerifiedIds =
          prevStatus === 'copying' && Array.isArray(checkpoint?.get('verifiedSourceIds'))
            ? (checkpoint?.get('verifiedSourceIds') as unknown[])
                .map((v) => Number(v))
                .filter((n) => Number.isFinite(n) && n > 0)
            : [];

        const totalMainCount = await mainRepo.count({ filter: { tenantId: tenant.id } });
        if (totalMainCount === 0) {
          // Repair stores migrated before sequence synchronization was reliable.
          await this.bumpPostgresIdSequence(extDb, cleanSchema, colName);
          verifiedIdsByCollection.set(colName, []);
          await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
            status: 'verified',
            sourceCount: 0,
            targetVerifiedCount: 0,
            verifiedSourceIds: [],
            conflictDetail: null,
            verifiedAt: new Date().toISOString(),
          });
          continue;
        }

        await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
          status: 'copying',
          sourceCount: totalMainCount,
          conflictDetail: null,
        });

        const verifiedIds = new Set<number>(priorVerifiedIds);
        let cursorId = resumeFromId;

        // If resuming, re-verify previously recorded IDs still exist in target before advancing
        if (verifiedIds.size > 0) {
          const existingPrior = (await extRepo.find({
            filter: { id: { $in: [...verifiedIds] } },
          })) as Model[];
          if (existingPrior.length !== verifiedIds.size) {
            verifiedIds.clear();
            cursorId = 0;
          }
        }

        // eslint-disable-next-line no-constant-condition
        while (true) {
          const batchRows = (await mainRepo.find({
            filter: {
              tenantId: tenant.id,
              ...(cursorId > 0 ? { id: { $gt: cursorId } } : {}),
            },
            sort: ['id'],
            limit: MIGRATION_BATCH_SIZE,
          })) as Model[];

          if (batchRows.length === 0) break;

          const batchSourceById = new Map<number, Record<string, unknown>>();
          for (const row of batchRows) {
            const json = row.toJSON() as Record<string, unknown>;
            const id = Number(json.id);
            if (colName === TEST_RUNS_COLLECTION && json.pendingRunSpec != null) {
              throw new TenantMigrationConflictError('Pending external run must be materialized before migration', {
                collection: colName,
                recordId: id,
                reason: 'pending_materialization',
              });
            }
            batchSourceById.set(id, json);

            const existingTarget = (await extRepo.findOne({ filterByTk: id })) as Model | null;
            if (!existingTarget) {
              if (colName === TEST_RUNS_COLLECTION && isThinOutboxRunRow(json) && tenant.externalStoreVerified) {
                throw new TenantMigrationConflictError('External history missing for an existing outbox pointer', {
                  collection: colName,
                  recordId: id,
                  reason: 'missing_external_history',
                });
              }
              try {
                await extRepo.create({ values: json });
                migratedCounts[colName] += 1;
              } catch (writeErr) {
                // Re-read in case another HA node inserted the exact same record concurrently
                const racedTarget = (await extRepo.findOne({ filterByTk: id })) as Model | null;
                if (!racedTarget) {
                  const errMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);
                  const detail = {
                    collection: colName,
                    recordId: id,
                    reason: 'target_write_failed',
                    error: errMsg,
                  };
                  await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
                    status: 'conflict',
                    conflictDetail: detail,
                  });
                  throw new Error(`Failed migrating ${colName} #${id} for tenant "${tenant.key}": ${errMsg}`);
                }
              }
            }
          }

          // Re-query the full batch from target and strictly verify identity & content digest
          const batchIds = [...batchSourceById.keys()];
          const targetRows = (await extRepo.find({
            filter: { id: { $in: batchIds } },
          })) as Model[];
          const targetById = new Map<number, Record<string, unknown>>(
            targetRows.map((tr) => {
              const tj = tr.toJSON() as Record<string, unknown>;
              return [Number(tj.id), tj];
            }),
          );

          for (const [id, srcJson] of batchSourceById.entries()) {
            const tgtJson = targetById.get(id);
            if (!tgtJson) {
              const detail = {
                collection: colName,
                recordId: id,
                reason: 'missing_after_write',
              };
              await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
                status: 'conflict',
                conflictDetail: detail,
              });
              throw new TenantMigrationConflictError(
                `Target verification failed: ${colName} #${id} missing in schema "${cleanSchema}"`,
                detail,
              );
            }

            if (Number(tgtJson.tenantId) !== Number(tenant.id)) {
              const detail = {
                collection: colName,
                recordId: id,
                reason: 'cross_tenant_id_collision',
                expectedTenantId: tenant.id,
                actualTenantId: tgtJson.tenantId,
              };
              await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
                status: 'conflict',
                conflictDetail: detail,
              });
              throw new TenantMigrationConflictError(
                `Migration halted: ${colName} #${id} in "${cleanSchema}" belongs to tenant #${String(
                  tgtJson.tenantId,
                )}`,
                detail,
              );
            }

            // Allow already-stripped v0.5.0 thin outbox rows in main.testRuns when core envelope matches full target row
            if (colName === TEST_RUNS_COLLECTION && tenant.externalStoreVerified && isThinOutboxRunRow(srcJson)) {
              if (String(srcJson.runKind || 'test_suite') !== String(tgtJson.runKind || 'test_suite')) {
                const detail = {
                  collection: colName,
                  recordId: id,
                  reason: 'outbox_run_kind_mismatch',
                };
                await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
                  status: 'conflict',
                  conflictDetail: detail,
                });
                throw new TenantMigrationConflictError(
                  `Migration halted: outbox testRuns #${id} runKind differs from external target`,
                  detail,
                );
              }
              verifiedIds.add(id);
              continue;
            }

            const srcDigest = computeRecordDigest(colName, srcJson);
            const tgtDigest = computeRecordDigest(colName, tgtJson);
            if (srcDigest !== tgtDigest) {
              const detail = {
                collection: colName,
                recordId: id,
                reason: 'content_digest_conflict',
                sourceDigest: srcDigest,
                targetDigest: tgtDigest,
              };
              await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
                status: 'conflict',
                conflictDetail: detail,
              });
              throw new TenantMigrationConflictError(
                `Migration halted at conflicting ${colName} #${id} in schema "${cleanSchema}"`,
                detail,
              );
            }

            verifiedIds.add(id);
          }

          cursorId = batchIds[batchIds.length - 1];
          await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
            status: 'copying',
            lastCopiedId: cursorId,
            sourceCount: totalMainCount,
            targetVerifiedCount: verifiedIds.size,
            verifiedSourceIds: [...verifiedIds],
          });
        }

        await this.bumpPostgresIdSequence(extDb, cleanSchema, colName);
        verifiedIdsByCollection.set(colName, [...verifiedIds]);
        await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, colName, {
          status: 'verified',
          lastCopiedId: cursorId,
          sourceCount: totalMainCount,
          targetVerifiedCount: verifiedIds.size,
          verifiedSourceIds: [...verifiedIds],
          conflictDetail: null,
          verifiedAt: new Date().toISOString(),
        });
      }

      // Checkpoint IDs are only a cursor. Re-read the source under lock before deleting or
      // thinning anything, including rows copied by another worker before a restart.
      const nowIso = new Date().toISOString();
      await this.app.db.sequelize.transaction(async (transaction) => {
        const tenantRow = await this.app.db.getModel(TEST_TENANTS_COLLECTION).findByPk(tenant.id, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!tenantRow || tenantRow.get('postgresSchema') !== cleanSchema) {
          throw new TenantMigrationConflictError('Tenant store changed during migration', { tenantId: tenant.id });
        }
        for (const [colName, ids] of verifiedIdsByCollection) {
          const source = this.app.db.getModel(colName);
          if (!source && !ids.length) continue;
          const count = await source.count({ where: { tenantId: tenant.id }, transaction });
          if (count !== ids.length) {
            throw new TenantMigrationConflictError('Source changed during migration', { collection: colName });
          }
          for (let offset = 0; offset < ids.length; offset += MIGRATION_BATCH_SIZE) {
            const batch = ids.slice(offset, offset + MIGRATION_BATCH_SIZE);
            const where = { tenantId: tenant.id, id: batch };
            const rows = await source.findAll({ where, transaction, lock: transaction.LOCK.UPDATE });
            const targets = await extDb.getModel(colName).findAll({ where });
            const byId = new Map(
              targets.map((row) => [String(row.get('id')), row.toJSON() as Record<string, unknown>]),
            );
            if (rows.length !== batch.length) {
              throw new TenantMigrationConflictError('Source records changed during migration', {
                collection: colName,
              });
            }
            for (const row of rows) {
              const json = row.toJSON();
              const target = byId.get(String(json.id));
              const pointer =
                colName === TEST_RUNS_COLLECTION && tenant.externalStoreVerified && isThinOutboxRunRow(json);
              if (
                !target ||
                (pointer
                  ? String(target.runKind) !== String(json.runKind)
                  : computeRecordDigest(colName, json) !== computeRecordDigest(colName, target))
              ) {
                throw new TenantMigrationConflictError('Conflicting data detected at cutover', {
                  collection: colName,
                  recordId: json.id,
                });
              }
            }
            if (colName === TEST_RUNS_COLLECTION) {
              await source.update(
                {
                  materializedAt: nowIso,
                  pendingRunSpec: null,
                  frozenManifest: null,
                  ingestReceipts: null,
                  onlyCaseIds: null,
                  gitCommitMessage: null,
                  aiTriageSummary: null,
                  summaryMetrics: null,
                  environmentSnapshot: null,
                  errorMessage: null,
                },
                { where, transaction },
              );
            } else {
              await source.destroy({ where, transaction });
            }
          }
        }
        await tenantRow.update({ externalStoreVerified: true }, { transaction });
      });
      tenant.externalStoreVerified = true;
      for (const collectionName of verifiedIdsByCollection.keys()) {
        await this.upsertMigrationCheckpoint(tenant.id, cleanSchema, collectionName, {
          status: 'cleaned',
          cleanedAt: nowIso,
        });
      }

      // Ensure NocoBase External Data Source entry auto-discovers the tenant's management & history collections
      if (tenant.dataSourceKey && this.tenantSchemaService.hasDataSourcesCollection()) {
        const dsRepo = this.app.db.getRepository('dataSources');
        const dsRecord = (await dsRepo.findOne({ filter: { key: tenant.dataSourceKey } })) as Model | null;
        if (dsRecord) {
          const curOpts = dsRecord.get('options');
          if (isPlainRecord(curOpts) && (!curOpts.addAllCollections || !curOpts.autoDiscover)) {
            await dsRecord.update({
              options: {
                ...curOpts,
                addAllCollections: true,
                autoDiscover: true,
              },
            });
            const activeDs = this.app.dataSourceManager?.dataSources?.get(tenant.dataSourceKey) as
              | { load?: () => Promise<void> }
              | undefined;
            if (activeDs && typeof activeDs.load === 'function') {
              await activeDs.load().catch(() => undefined);
            }
          }
        }
      }

      return {
        externalStoreActive: true,
        migratedCounts,
      };
    });
  }

  async auditTenantStoreIntegrity(tenantId: number): Promise<TenantStoreAuditReport> {
    const tm = (await this.app.db
      .getRepository(TEST_TENANTS_COLLECTION)
      .findOne({ filterByTk: tenantId })) as Model | null;
    if (!tm) {
      const err = new Error(`Test tenant #${tenantId} not found`) as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    const tenant = tm.toJSON() as TestTenantRecord;
    const canConnect = this.canConnectExternalStore(tenant);
    const extDb = canConnect ? await this.openExternalDbConnection(tenant) : this.app.db;
    const externalActive = extDb !== this.app.db && Boolean(tenant.externalStoreVerified);

    const collections: TenantStoreAuditReport['collections'] = {};
    let healthy = true;

    for (const colName of ALL_MIGRATED_COLLECTIONS) {
      const mainCount = await this.app.db.getRepository(colName).count({ filter: { tenantId: tenant.id } });
      const externalCount =
        extDb !== this.app.db ? await extDb.getRepository(colName).count({ filter: { tenantId: tenant.id } }) : 0;
      const cp = await this.loadMigrationCheckpoint(tenant.id, colName);
      const cpStatus = cp ? String(cp.get('status') || 'none') : 'none';
      let conflictDetail =
        cp && isPlainRecord(cp.get('conflictDetail')) ? (cp.get('conflictDetail') as Record<string, unknown>) : null;
      if (externalActive && extDb.sequelize.getDialect() === 'postgres') {
        const qualified = extDb.utils.quoteTable(extDb.getModel(colName).getTableName());
        const { sequence, behind } = await this.postgresSequenceState(extDb, qualified);
        if (!sequence || behind) {
          healthy = false;
          conflictDetail ??= { collection: colName, reason: sequence ? 'id_sequence_behind' : 'id_sequence_missing' };
        }
      }
      if (cpStatus === 'conflict') {
        healthy = false;
      }
      if (externalActive && colName !== TEST_RUNS_COLLECTION && mainCount > 0) {
        healthy = false;
      }
      collections[colName] = {
        mainCount,
        externalCount,
        checkpointStatus: cpStatus,
        conflictDetail,
      };
    }

    const orphanOutboxRunIds: number[] = [];
    const missingOutboxRunIds: number[] = [];
    if (extDb !== this.app.db) {
      const mainRuns = (await this.app.db.getRepository(TEST_RUNS_COLLECTION).find({
        filter: { tenantId: tenant.id },
        fields: ['id', 'pendingRunSpec'],
      })) as Model[];
      const extRuns = (await extDb.getRepository(TEST_RUNS_COLLECTION).find({
        filter: { tenantId: tenant.id },
        fields: ['id'],
      })) as Model[];

      const mainIdSet = new Set(mainRuns.map((r) => Number(r.get('id'))));
      const extIdSet = new Set(extRuns.map((r) => Number(r.get('id'))));

      for (const mr of mainRuns) {
        const id = Number(mr.get('id'));
        if (!extIdSet.has(id) && mr.get('pendingRunSpec') == null) {
          orphanOutboxRunIds.push(id);
        }
      }
      for (const id of extIdSet) {
        if (!mainIdSet.has(id)) {
          missingOutboxRunIds.push(id);
        }
      }
      if (orphanOutboxRunIds.length > 0 || missingOutboxRunIds.length > 0) {
        healthy = false;
      }
    }

    return {
      tenantId: tenant.id,
      tenantKey: tenant.key,
      externalStoreActive: externalActive,
      externalStoreVerified: Boolean(tenant.externalStoreVerified),
      healthy,
      collections,
      orphanOutboxRunIds,
      missingOutboxRunIds,
    };
  }

  async syncAllInitializedTenants(): Promise<void> {
    let tenantModels: Model[] = [];
    try {
      tenantModels = (await this.app.db.getRepository(TEST_TENANTS_COLLECTION).find({
        filter: { schemaInitialized: true },
        sort: ['id'],
      })) as Model[];
    } catch {
      return;
    }

    for (const tm of tenantModels) {
      const tenant = tm.toJSON() as TestTenantRecord;
      if (!this.canConnectExternalStore(tenant)) continue;
      try {
        await this.syncAndMigrateTenantStore(tenant);
      } catch (error) {
        this.app.logger?.warn?.('[plugin-test-manager] Failed to sync external metadata store for tenant', {
          tenantKey: tenant.key,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  async findTenantOwningRecord(
    collectionName: string,
    recordId: number,
  ): Promise<{ tenant: TestTenantRecord; repo: Repository; model: Model } | null> {
    if (collectionName === TEST_RUNS_COLLECTION) {
      const outbox = (await this.app.db
        .getRepository(TEST_RUNS_COLLECTION)
        .findOne({ filterByTk: recordId })) as Model | null;
      if (outbox) {
        const tenantModel = (await this.app.db
          .getRepository(TEST_TENANTS_COLLECTION)
          .findOne({ filterByTk: Number(outbox.get('tenantId')) })) as Model | null;
        if (tenantModel) {
          const tenant = tenantModel.toJSON() as TestTenantRecord;
          const repo = await this.getRepo(tenant, TEST_RUNS_COLLECTION);
          const model = (await repo.findOne({ filterByTk: recordId })) as Model | null;
          if (model) {
            return { tenant, repo, model };
          }
        }
      }
    }

    const tenantModels = (await this.app.db.getRepository(TEST_TENANTS_COLLECTION).find({
      sort: ['id'],
    })) as Model[];

    const matches: Array<{ tenant: TestTenantRecord; repo: Repository; model: Model }> = [];
    for (const tm of tenantModels) {
      const tenant = tm.toJSON() as TestTenantRecord;
      if (!this.usesExternalStore(tenant)) continue;
      try {
        const repo = await this.getRepo(tenant, collectionName);
        const found = (await repo.findOne({ filterByTk: recordId })) as Model | null;
        if (found && Number(found.get('tenantId')) === Number(tenant.id)) {
          matches.push({ tenant, repo, model: found });
        }
      } catch {
        // Ignore unreachable tenant store while scanning
      }
    }

    if (matches.length > 1) {
      const err = new Error(
        `Ambiguous ${collectionName} #${recordId} across multiple tenant external stores; pass tenantId explicitly`,
      ) as Error & { status?: number };
      err.status = 400;
      throw err;
    }
    if (matches.length === 1) {
      return matches[0];
    }

    const mainRepo = this.app.db.getRepository(collectionName);
    const mainFound = (await mainRepo.findOne({ filterByTk: recordId })) as Model | null;
    if (mainFound) {
      const tenantId = Number(mainFound.get('tenantId'));
      const tm = (await this.app.db
        .getRepository(TEST_TENANTS_COLLECTION)
        .findOne({ filterByTk: tenantId })) as Model | null;
      if (tm) {
        return {
          tenant: tm.toJSON() as TestTenantRecord,
          repo: mainRepo,
          model: mainFound,
        };
      }
    }

    return null;
  }

  extractTenantIdFromParams(params: Record<string, unknown>): number | null {
    const direct = params.tenantId;
    if (typeof direct === 'number' || (typeof direct === 'string' && direct.trim())) {
      const n = Number(direct);
      if (Number.isFinite(n) && n > 0) return n;
    }

    const values = isPlainRecord(params.values) ? params.values : null;
    if (values && (typeof values.tenantId === 'number' || typeof values.tenantId === 'string')) {
      const n = Number(values.tenantId);
      if (Number.isFinite(n) && n > 0) return n;
    }

    let filterObj: Record<string, unknown> | null = null;
    if (typeof params.filter === 'string' && params.filter.trim()) {
      try {
        const parsed = JSON.parse(params.filter) as unknown;
        if (isPlainRecord(parsed)) filterObj = parsed;
      } catch {
        filterObj = null;
      }
    } else if (isPlainRecord(params.filter)) {
      filterObj = params.filter;
    }

    if (filterObj) {
      const ft = filterObj.tenantId;
      if (typeof ft === 'number' || typeof ft === 'string') {
        const n = Number(ft);
        if (Number.isFinite(n) && n > 0) return n;
      }
      if (isPlainRecord(ft) && (typeof ft.$eq === 'number' || typeof ft.$eq === 'string')) {
        const n = Number(ft.$eq);
        if (Number.isFinite(n) && n > 0) return n;
      }
      if (Array.isArray(filterObj.$and)) {
        for (const item of filterObj.$and) {
          if (isPlainRecord(item) && item.tenantId !== undefined) {
            const sub = this.extractTenantIdFromParams({ filter: item });
            if (sub) return sub;
          }
        }
      }
    }

    return null;
  }

  async closeAll(): Promise<void> {
    const entries = [...this.stores.values()];
    this.stores.clear();
    await Promise.allSettled(
      entries.map(async (entry) => {
        unregisterDatasetEdits(entry.db);
        if (entry.ownInstance) {
          await entry.db.close();
        }
      }),
    );
  }
}
