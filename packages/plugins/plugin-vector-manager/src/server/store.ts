/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomUUID } from 'node:crypto';
import type Database from '@nocobase/database';
import { col, fn, Op, QueryTypes, Transaction, where } from 'sequelize';
import {
  compilePipelineSpecToYaml,
  createDefaultPipelineSpec,
  parseYamlToPipelineSpec,
  PipelineSpec,
} from '../shared/pipeline';
import type { AgentSyncStatus, ConfigEditorMode } from '../shared/types';
import type {
  ConnectionRecordWriteValues,
  ConnectionStore,
  HeartbeatRecordValues,
  StoredConnection,
  StoredConnectionRecord,
} from './connection';
import {
  compileAndValidatePipeline,
  configHash,
  DEFAULT_CONNECTION_ID,
  DEFAULT_ENVIRONMENT,
  DEFAULT_VECTOR_YAML,
  isPlainObject,
  LOG_LEVELS,
  LogLevel,
  normalizeConnectionId,
  normalizeEnvironmentName,
  normalizeEvent,
  parseIngestPayload,
  parseLogQuery,
  redact,
  validateYamlSyntax,
  VectorManagerError,
} from './domain';

const UUID_PATTERN = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const LEGACY_STATUSES = new Set(['applied', 'rolled_back', 'rollback_failed', 'recovery_required', 'recovered']);

function safeGetModel(db: Database, name: string) {
  if (typeof db.getCollection === 'function' && !db.getCollection(name)) {
    return null;
  }
  try {
    return db.getModel(name) || null;
  } catch {
    return null;
  }
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function parseMetadataRecord(value: unknown): Record<string, string> {
  let candidate: unknown = value;
  if (typeof value === 'string') {
    try {
      candidate = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!isPlainObject(candidate)) return {};
  return Object.fromEntries(
    Object.entries(candidate)
      .filter(([, item]) => item !== undefined && item !== null)
      .map(([key, item]) => [key, String(item)]),
  );
}

function parsePipelineSpecColumn(value: unknown): PipelineSpec | null {
  if (!value) return null;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return isPlainObject(parsed) ? (parsed as unknown as PipelineSpec) : null;
    } catch {
      return null;
    }
  }
  return isPlainObject(value) ? (value as unknown as PipelineSpec) : null;
}

function mapConnectionRow(raw: Record<string, unknown>): StoredConnectionRecord {
  return {
    id: String(raw.id),
    name: String(raw.name || raw.id),
    environment: String(raw.environment || DEFAULT_ENVIRONMENT),
    mode: raw.mode === 'outbound' ? 'outbound' : 'direct',
    apiUrl: raw.apiUrl !== undefined && raw.apiUrl !== null ? String(raw.apiUrl) : null,
    metricsUrl: raw.metricsUrl !== undefined && raw.metricsUrl !== null ? String(raw.metricsUrl) : null,
    encryptedIngestToken:
      raw.encryptedIngestToken !== undefined && raw.encryptedIngestToken !== null
        ? String(raw.encryptedIngestToken)
        : null,
    tokenHash: raw.tokenHash !== undefined && raw.tokenHash !== null ? String(raw.tokenHash) : null,
    retentionDays: typeof raw.retentionDays === 'number' ? raw.retentionDays : Number(raw.retentionDays || 7),
    enabled: raw.enabled === undefined || raw.enabled === null ? true : Boolean(raw.enabled),
    publishedRevision:
      raw.publishedRevision !== undefined && raw.publishedRevision !== null ? Number(raw.publishedRevision) : null,
    publishedHash: raw.publishedHash ? String(raw.publishedHash) : null,
    reportedHash: raw.reportedHash ? String(raw.reportedHash) : null,
    reportedVectorVersion: raw.reportedVectorVersion ? String(raw.reportedVectorVersion) : null,
    syncStatus: (['never', 'pending', 'synced', 'failed'].includes(String(raw.syncStatus))
      ? String(raw.syncStatus)
      : 'never') as AgentSyncStatus,
    lastHeartbeatAt: (raw.lastHeartbeatAt as Date | string | null | undefined) ?? null,
    lastIngestAt: (raw.lastIngestAt as Date | string | null | undefined) ?? null,
    lastSyncError: raw.lastSyncError ? String(raw.lastSyncError) : null,
    revision: Number(raw.revision || 0),
    updatedBy: raw.updatedBy ? String(raw.updatedBy) : null,
  };
}

export function createDatabaseConnectionStore(db: Database): ConnectionStore {
  return {
    async read(): Promise<StoredConnection | null> {
      const model = safeGetModel(db, 'vectorManagerSettings');
      if (!model) return null;
      return (await model.findByPk('main', { raw: true })) as unknown as StoredConnection | null;
    },
    async write(expectedRevision, values, requestId): Promise<boolean> {
      const settingsModel = safeGetModel(db, 'vectorManagerSettings');
      if (!settingsModel) return false;
      const auditModel = db.getModel('vectorManagerAudits');
      return db.sequelize.transaction(async (transaction) => {
        await settingsModel.findOrCreate({
          where: { id: 'main' },
          defaults: { id: 'main', revision: 0 },
          transaction,
        });
        const [updatedCount] = await settingsModel.update(values, {
          where: { id: 'main', revision: expectedRevision },
          transaction,
        });
        if (updatedCount !== 1) return false;
        await auditModel.create(
          {
            requestId: requestId || randomUUID(),
            connectionId: DEFAULT_CONNECTION_ID,
            actor: values.updatedBy,
            operation: 'connection.save',
            status: 'saved',
            detail: `connection=${DEFAULT_CONNECTION_ID} revision=${values.revision}`,
            createdAt: new Date(),
          },
          { transaction },
        );
        return true;
      });
    },
    async listConnections(): Promise<StoredConnectionRecord[]> {
      const connModel = safeGetModel(db, 'vectorManagerConnections');
      if (!connModel) return [];
      const rows = (await connModel.findAll({
        order: [
          ['environment', 'ASC'],
          ['id', 'ASC'],
        ],
        raw: true,
      })) as unknown as Array<Record<string, unknown>>;
      return rows.map(mapConnectionRow);
    },
    async readConnection(id: string): Promise<StoredConnectionRecord | null> {
      const connModel = safeGetModel(db, 'vectorManagerConnections');
      if (!connModel) return null;
      const row = (await connModel.findByPk(id, { raw: true })) as unknown as Record<string, unknown> | null;
      return row ? mapConnectionRow(row) : null;
    },
    async writeConnection(
      id: string,
      expectedRevision: number,
      values: ConnectionRecordWriteValues,
      requestId?: string,
    ): Promise<boolean> {
      const connModel = safeGetModel(db, 'vectorManagerConnections');
      const settingsModel = safeGetModel(db, 'vectorManagerSettings');
      if (!settingsModel) return false;
      const auditModel = db.getModel('vectorManagerAudits');
      if (!connModel) {
        if (id !== DEFAULT_CONNECTION_ID) return false;
        return this.write(
          expectedRevision,
          {
            apiUrl: values.apiUrl || '',
            metricsUrl: values.metricsUrl || '',
            encryptedIngestToken: values.encryptedIngestToken,
            revision: values.revision,
            updatedBy: values.updatedBy,
          },
          requestId,
        );
      }

      const now = new Date();
      return db.sequelize.transaction(async (transaction) => {
        const existing = (await connModel.findByPk(id, {
          raw: true,
          transaction,
        })) as unknown as Record<string, unknown> | null;

        if (!existing) {
          let initialRevision = 0;
          if (id === DEFAULT_CONNECTION_ID && settingsModel) {
            const legacyMain = (await settingsModel.findByPk('main', {
              raw: true,
              transaction,
            })) as unknown as Record<string, unknown> | null;
            initialRevision = Number(legacyMain?.revision || 0);
          }
          if (expectedRevision !== initialRevision) {
            return false;
          }
          await connModel.create(
            {
              id,
              ...values,
              syncStatus: 'never',
              createdAt: now,
              updatedAt: now,
            },
            { transaction },
          );
        } else {
          const [updatedCount] = await connModel.update(
            {
              ...values,
              updatedAt: now,
            },
            {
              where: { id, revision: expectedRevision },
              transaction,
            },
          );
          if (updatedCount !== 1) return false;
        }

        // Keep legacy `vectorManagerSettings(id='main')` mirrored for `default` connection rollback safety.
        if (id === DEFAULT_CONNECTION_ID && settingsModel) {
          await settingsModel.findOrCreate({
            where: { id: 'main' },
            defaults: { id: 'main', revision: 0 },
            transaction,
          });
          await settingsModel.update(
            {
              apiUrl: values.apiUrl,
              metricsUrl: values.metricsUrl,
              encryptedIngestToken: values.encryptedIngestToken,
              retentionDays: values.retentionDays,
              revision: values.revision,
              updatedBy: values.updatedBy,
            },
            { where: { id: 'main' }, transaction },
          );
        }

        await auditModel.create(
          {
            requestId: requestId || randomUUID(),
            connectionId: id,
            actor: values.updatedBy,
            operation: 'connection.save',
            status: 'saved',
            detail: `connection=${id} env=${values.environment} mode=${values.mode} revision=${values.revision}`,
            createdAt: now,
          },
          { transaction },
        );
        return true;
      });
    },
    async deleteConnection(id: string, actor: string, requestId?: string): Promise<boolean> {
      const connModel = safeGetModel(db, 'vectorManagerConnections');
      const configModel = safeGetModel(db, 'vectorManagerConfigs');
      const auditModel = db.getModel('vectorManagerAudits');
      if (!connModel || id === DEFAULT_CONNECTION_ID) return false;
      const now = new Date();
      return db.sequelize.transaction(async (transaction) => {
        const deleted = await connModel.destroy({ where: { id }, transaction });
        if (!deleted) return false;
        // Demote any previously published revisions so recreating the same agent slug cannot inherit stale configs.
        if (configModel) {
          await configModel.update(
            { status: 'saved' },
            { where: { connectionId: id, status: 'published' }, transaction },
          );
        }
        await auditModel.create(
          {
            requestId: requestId || randomUUID(),
            connectionId: id,
            actor,
            operation: 'connection.delete',
            status: 'succeeded',
            detail: `connection=${id}`,
            createdAt: now,
          },
          { transaction },
        );
        return true;
      });
    },
    async touchConnectionIngest(id: string, now: Date): Promise<void> {
      const connModel = safeGetModel(db, 'vectorManagerConnections');
      if (!connModel) return;
      await connModel.update({ lastIngestAt: now }, { where: { id } });
    },
    async recordHeartbeat(id: string, values: HeartbeatRecordValues): Promise<void> {
      const connModel = safeGetModel(db, 'vectorManagerConnections');
      if (!connModel) return;
      await db.sequelize.transaction(async (transaction) => {
        const [existing] = await connModel.findOrCreate({
          where: { id },
          defaults: {
            id,
            name: id === DEFAULT_CONNECTION_ID ? 'Default Vector Agent' : id,
            environment: DEFAULT_ENVIRONMENT,
            mode: 'direct',
            enabled: true,
            syncStatus: 'never',
            revision: 0,
            createdAt: values.now,
            updatedAt: values.now,
          },
          transaction,
        });
        const publishedHash = existing.get('publishedHash') ? String(existing.get('publishedHash')) : null;
        let syncStatus: AgentSyncStatus = 'never';
        if (values.status === 'failed') {
          syncStatus = 'failed';
        } else if (publishedHash && values.reportedHash) {
          syncStatus = publishedHash === values.reportedHash ? 'synced' : 'pending';
        } else if (publishedHash) {
          syncStatus = 'pending';
        }
        await connModel.update(
          {
            reportedHash: values.reportedHash,
            reportedVectorVersion: values.reportedVectorVersion,
            syncStatus,
            lastHeartbeatAt: values.now,
            lastSyncError: values.lastSyncError,
            updatedAt: values.now,
          },
          { where: { id }, transaction },
        );
      });
    },
  };
}

export async function ingestLogBatch(
  db: Database,
  rawBody: string,
  now = new Date(),
  scope: { connectionId?: string; environment?: string } = {},
): Promise<{ accepted: number; inserted: number }> {
  const { accepted, events } = parseIngestPayload(rawBody, now);
  if (events.length === 0) {
    return { accepted, inserted: 0 };
  }
  const connectionId = scope.connectionId || DEFAULT_CONNECTION_ID;
  const environment = scope.environment || DEFAULT_ENVIRONMENT;
  const model = db.getModel('vectorManagerLogs');
  try {
    const inserted = await db.sequelize.transaction(async (transaction) => {
      const eventIds = events.map((item) => item.eventId);
      const existingRows = (await model.findAll({
        attributes: ['eventId'],
        where: { eventId: { [Op.in]: eventIds } },
        raw: true,
        transaction,
      })) as unknown as Array<{ eventId: string }>;
      const existingIds = new Set(existingRows.map((row) => String(row.eventId)));
      const newEvents = events
        .filter((item) => !existingIds.has(item.eventId))
        .map((item) => ({
          ...item,
          connectionId,
          environment,
        }));
      if (newEvents.length === 0) return 0;

      if (db.sequelize.getDialect() === 'postgres') {
        const created = await model.bulkCreate(newEvents as unknown as Array<Record<string, unknown>>, {
          ignoreDuplicates: true,
          returning: ['id'],
          transaction,
        });
        return created.filter((row) => row.get('id') !== null && row.get('id') !== undefined).length;
      }
      await model.bulkCreate(newEvents as unknown as Array<Record<string, unknown>>, {
        ignoreDuplicates: true,
        transaction,
      });
      return newEvents.length;
    });
    return { accepted, inserted };
  } catch {
    throw new VectorManagerError(503, 'Log storage unavailable');
  }
}

export interface LogWireRow {
  id: string;
  connection_id: string;
  environment: string;
  timestamp: string;
  received_at: string;
  container: string;
  service: string;
  level: string;
  stream: string;
  message: string;
  metadata: Record<string, string>;
}

export async function queryLogs(
  db: Database,
  params: Record<string, unknown>,
  now = new Date(),
): Promise<{ rows: LogWireRow[]; nextCursor: string | null }> {
  const query = parseLogQuery(params, now);
  const model = db.getModel('vectorManagerLogs');
  const conditions: unknown[] = [{ timestamp: { [Op.gte]: query.from, [Op.lte]: query.to } }];
  if (query.cursor) conditions.push({ id: { [Op.lt]: query.cursor } });
  if (query.connectionId) conditions.push({ connectionId: query.connectionId });
  if (query.environment) conditions.push({ environment: query.environment });
  if (query.level) conditions.push({ level: query.level });
  if (query.service) conditions.push({ service: query.service });
  if (query.q) {
    const fnName = db.sequelize.getDialect() === 'postgres' ? 'STRPOS' : 'INSTR';
    conditions.push(where(fn(fnName, fn('LOWER', col('message')), query.q.toLowerCase()), { [Op.gt]: 0 }));
  }

  const rawRows = (await model.findAll({
    where: { [Op.and]: conditions as never },
    order: [['id', 'DESC']],
    limit: query.limit + 1,
    raw: true,
  })) as unknown as Array<Record<string, unknown>>;

  const slice = rawRows.slice(0, query.limit);
  const rows: LogWireRow[] = slice.map((row) => ({
    id: String(row.id),
    connection_id: String(row.connectionId ?? DEFAULT_CONNECTION_ID),
    environment: String(row.environment ?? DEFAULT_ENVIRONMENT),
    timestamp: toIso(row.timestamp),
    received_at: toIso(row.receivedAt),
    container: String(row.container ?? ''),
    service: String(row.service ?? ''),
    level: String(row.level ?? 'unknown'),
    stream: String(row.stream ?? 'stdout'),
    message: String(row.message ?? ''),
    metadata: parseMetadataRecord(row.metadata),
  }));

  return {
    rows,
    nextCursor: rawRows.length > query.limit && rows.length > 0 ? rows[rows.length - 1].id : null,
  };
}

function resolveTableIdentifier(model: ReturnType<Database['getModel']>): {
  regclassArg: string;
  quotedSql: string;
} {
  const rawTable = model.getTableName();
  if (typeof rawTable === 'string') {
    const escaped = rawTable.replace(/"/g, '""');
    return { regclassArg: `"${escaped}"`, quotedSql: `"${escaped}"` };
  }
  const schema = rawTable.schema ? `"${String(rawTable.schema).replace(/"/g, '""')}".` : '';
  const table = `"${String(rawTable.tableName).replace(/"/g, '""')}"`;
  return { regclassArg: `${schema}${table}`, quotedSql: `${schema}${table}` };
}

export async function queryOverviewStats(
  db: Database,
  now = new Date(),
  scope: { connectionId?: string; environment?: string } = {},
): Promise<{
  summary: { total: number; errors: number; latest: string | null };
  logBytes: string;
}> {
  const model = db.getModel('vectorManagerLogs');
  const since = new Date(now.getTime() - 86400000);
  const baseWhere: Record<string, unknown> = { timestamp: { [Op.gte]: since } };
  if (scope.connectionId) baseWhere.connectionId = normalizeConnectionId(scope.connectionId);
  if (scope.environment) baseWhere.environment = normalizeEnvironmentName(scope.environment);

  const [total, errors, latestRaw] = await Promise.all([
    model.count({ where: baseWhere }),
    model.count({
      where: {
        ...baseWhere,
        level: { [Op.in]: ['error', 'fatal'] },
      },
    }),
    model.max('timestamp', { where: baseWhere }),
  ]);

  const { regclassArg, quotedSql } = resolveTableIdentifier(model);
  let logBytes = '0';
  if (db.sequelize.getDialect() === 'postgres') {
    const rows = (await db.sequelize.query('SELECT pg_total_relation_size($1::regclass)::text AS bytes', {
      bind: [regclassArg],
      type: QueryTypes.SELECT,
    })) as Array<{ bytes?: string }>;
    logBytes = String(rows[0]?.bytes ?? '0');
  } else {
    const rows = (await db.sequelize.query(
      `SELECT COALESCE(SUM(LENGTH(message) + LENGTH(COALESCE(CAST(metadata AS TEXT), '')) + 128), 0) AS bytes FROM ${quotedSql}`,
      { type: QueryTypes.SELECT },
    )) as Array<{ bytes?: number | string }>;
    logBytes = String(rows[0]?.bytes ?? '0');
  }

  return {
    summary: {
      total,
      errors,
      latest: latestRaw ? toIso(latestRaw) : null,
    },
    logBytes,
  };
}

export async function queryAudits(db: Database, params: Record<string, unknown> = {}) {
  const model = db.getModel('vectorManagerAudits');
  const whereClause: Record<string, unknown> = {};
  if (params.connectionId !== undefined && params.connectionId !== '') {
    whereClause.connectionId = normalizeConnectionId(params.connectionId);
  }
  const rows = (await model.findAll({
    where: whereClause,
    order: [['createdAt', 'DESC']],
    limit: 100,
    raw: true,
  })) as unknown as Array<Record<string, unknown>>;

  return {
    rows: rows.map((row) => ({
      request_id: String(row.requestId),
      connection_id: String(row.connectionId ?? DEFAULT_CONNECTION_ID),
      created_at: toIso(row.createdAt),
      actor: String(row.actor ?? ''),
      operation: String(row.operation ?? ''),
      status: String(row.status ?? ''),
      detail: row.detail !== null && row.detail !== undefined ? String(row.detail) : undefined,
    })),
  };
}

export async function runRetentionCleanup(
  db: Database,
  retentionDays: number,
  now = new Date(),
  batchLimit = 1000,
): Promise<number> {
  const settingsModel = safeGetModel(db, 'vectorManagerSettings');
  const logsModel = db.getModel('vectorManagerLogs');
  if (!settingsModel || !logsModel) return 0;

  const leaseClaimed = await db.sequelize.transaction(async (transaction) => {
    await settingsModel.findOrCreate({
      where: { id: 'retention' },
      defaults: { id: 'retention', revision: 0, retentionRunAt: new Date(0) },
      transaction,
    });
    const leaseCutoff = new Date(now.getTime() - 60000);
    const [updated] = await settingsModel.update(
      { retentionRunAt: now },
      {
        where: {
          id: 'retention',
          [Op.or]: [{ retentionRunAt: null }, { retentionRunAt: { [Op.lte]: leaseCutoff } }],
        } as never,
        transaction,
      },
    );
    return updated === 1;
  });

  if (!leaseClaimed) return 0;

  const connModel = safeGetModel(db, 'vectorManagerConnections');
  const customRetentions = new Map<string, number>();
  if (connModel) {
    const connRows = (await connModel.findAll({
      attributes: ['id', 'retentionDays'],
      raw: true,
    })) as unknown as Array<{ id: string; retentionDays?: number | null }>;
    for (const c of connRows) {
      const days = Number(c.retentionDays);
      if (Number.isInteger(days) && days >= 1 && days <= 365) {
        customRetentions.set(String(c.id), days);
      }
    }
  }

  let deletedTotal = 0;
  let remainingBudget = batchLimit;

  for (const [connId, days] of customRetentions.entries()) {
    if (remainingBudget <= 0) break;
    const cutoff = new Date(now.getTime() - days * 86400000);
    const expired = (await logsModel.findAll({
      attributes: ['id'],
      where: { connectionId: connId, receivedAt: { [Op.lt]: cutoff } },
      order: [['id', 'ASC']],
      limit: remainingBudget,
      raw: true,
    })) as unknown as Array<{ id: string | number }>;
    if (expired.length > 0) {
      const count = await logsModel.destroy({
        where: { id: { [Op.in]: expired.map((row) => row.id) } },
      });
      deletedTotal += count;
      remainingBudget -= expired.length;
    }
  }

  if (remainingBudget > 0) {
    const defaultCutoff = new Date(now.getTime() - retentionDays * 86400000);
    const fallbackWhere: Record<string, unknown> = { receivedAt: { [Op.lt]: defaultCutoff } };
    if (customRetentions.size > 0) {
      fallbackWhere.connectionId = { [Op.notIn]: [...customRetentions.keys()] };
    }
    const expired = (await logsModel.findAll({
      attributes: ['id'],
      where: fallbackWhere,
      order: [['id', 'ASC']],
      limit: remainingBudget,
      raw: true,
    })) as unknown as Array<{ id: string | number }>;
    if (expired.length > 0) {
      deletedTotal += await logsModel.destroy({
        where: { id: { [Op.in]: expired.map((row) => row.id) } },
      });
    }
  }

  return deletedTotal;
}

export async function getConfigurationState(db: Database, params: Record<string, unknown> = {}) {
  const connectionId = normalizeConnectionId(params.connectionId, DEFAULT_CONNECTION_ID);
  const model = db.getModel('vectorManagerConfigs');
  const connModel = safeGetModel(db, 'vectorManagerConnections');

  const [historyRows, latestActive, latestRevisionRow, connRow] = await Promise.all([
    model.findAll({
      where: { connectionId },
      order: [
        ['revision', 'DESC'],
        ['createdAt', 'DESC'],
      ],
      limit: 20,
      raw: true,
    }) as unknown as Promise<Array<Record<string, unknown>>>,
    model.findOne({
      where: { connectionId, status: { [Op.in]: ['published', 'saved'] } },
      order: [['revision', 'DESC']],
      raw: true,
    }) as unknown as Promise<Record<string, unknown> | null>,
    model.findOne({
      attributes: ['revision'],
      where: { connectionId },
      order: [['revision', 'DESC']],
      raw: true,
    }) as unknown as Promise<{ revision?: number } | null>,
    connModel
      ? (connModel.findByPk(connectionId, { raw: true }) as unknown as Promise<Record<string, unknown> | null>)
      : Promise.resolve(null),
  ]);

  const publishedRevision =
    connRow?.publishedRevision !== undefined && connRow?.publishedRevision !== null
      ? Number(connRow.publishedRevision)
      : null;
  const publishedHash = connRow?.publishedHash ? String(connRow.publishedHash) : null;
  const syncStatus: AgentSyncStatus = ['never', 'pending', 'synced', 'failed'].includes(String(connRow?.syncStatus))
    ? (String(connRow?.syncStatus) as AgentSyncStatus)
    : 'never';

  if (historyRows.length === 0) {
    const defaultSpec = createDefaultPipelineSpec({
      nocobaseIngestUri:
        connectionId === DEFAULT_CONNECTION_ID
          ? 'http://haproxy/api/vectorManager:ingestLogs'
          : `http://haproxy/api/vectorManager:ingestLogs?connectionId=${encodeURIComponent(connectionId)}`,
      defaultEnvironment: connRow?.environment ? String(connRow.environment) : DEFAULT_ENVIRONMENT,
    });
    const compiledDefaultYaml = compilePipelineSpecToYaml(defaultSpec);
    return {
      connectionId,
      configMode: 'builder' as ConfigEditorMode,
      pipelineSpec: defaultSpec,
      yaml: compiledDefaultYaml,
      hash: configHash(compiledDefaultYaml),
      revision: 0,
      status: 'draft',
      publishedRevision,
      publishedHash,
      syncStatus,
      updatedAt: null,
      updatedBy: null,
      history: [],
    };
  }

  const maxRevision = latestRevisionRow?.revision
    ? Number(latestRevisionRow.revision)
    : Number(historyRows[0].revision);
  const active = latestActive ?? historyRows[0];
  const rawYaml = String(active.yaml);
  const storedSpec = parsePipelineSpecColumn(active.pipelineSpec);
  const configMode: ConfigEditorMode = active.configMode === 'builder' && storedSpec ? 'builder' : 'raw';
  let resolvedSpec = storedSpec;
  if (!resolvedSpec) {
    try {
      resolvedSpec = parseYamlToPipelineSpec(rawYaml);
    } catch {
      resolvedSpec = null;
    }
  }

  return {
    connectionId,
    configMode,
    pipelineSpec: resolvedSpec,
    yaml: rawYaml,
    hash: String(active.hash),
    revision: maxRevision,
    status: String(active.status),
    publishedRevision,
    publishedHash,
    syncStatus,
    updatedAt: toIso(active.createdAt),
    updatedBy: String(active.actor),
    history: historyRows.map((row) => ({
      request_id: String(row.requestId),
      connection_id: String(row.connectionId ?? connectionId),
      revision: Number(row.revision),
      actor: String(row.actor),
      operation: String(row.operation),
      hash: String(row.hash),
      config_mode: (row.configMode === 'builder' ? 'builder' : 'raw') as ConfigEditorMode,
      status: String(row.status),
      created_at: toIso(row.createdAt),
    })),
  };
}

function parseRequestId(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return randomUUID();
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) {
    throw new VectorManagerError(400, 'Invalid request ID');
  }
  return raw;
}

function parseExpectedRevision(raw: unknown): number {
  if (!Number.isSafeInteger(raw) || Number(raw) < 0) {
    throw new VectorManagerError(400, 'Invalid configuration revision');
  }
  return Number(raw);
}

async function applyPublishedStateInTx(
  db: Database,
  transaction: Transaction,
  connectionId: string,
  revision: number,
  hash: string,
  now: Date,
) {
  const connModel = safeGetModel(db, 'vectorManagerConnections');
  if (!connModel) return;
  const [conn] = await connModel.findOrCreate({
    where: { id: connectionId },
    defaults: {
      id: connectionId,
      name: connectionId === DEFAULT_CONNECTION_ID ? 'Default Vector Agent' : connectionId,
      environment: DEFAULT_ENVIRONMENT,
      mode: 'direct',
      enabled: true,
      syncStatus: 'pending',
      revision: 0,
      createdAt: now,
      updatedAt: now,
    },
    transaction,
  });
  const reportedHash = conn.get('reportedHash') ? String(conn.get('reportedHash')) : null;
  const syncStatus: AgentSyncStatus = reportedHash === hash ? 'synced' : 'pending';
  await connModel.update(
    {
      publishedRevision: revision,
      publishedHash: hash,
      syncStatus,
      lastSyncError: null,
      updatedAt: now,
    },
    { where: { id: connectionId }, transaction },
  );
}

export async function saveConfigVersion(db: Database, values: Record<string, unknown>, actor: string) {
  const connectionId = normalizeConnectionId(values.connectionId, DEFAULT_CONNECTION_ID);
  const requestId = parseRequestId(values.requestId);
  const expectedRevision = parseExpectedRevision(values.expectedRevision);
  const publish = Boolean(values.publish);

  let configMode: ConfigEditorMode = 'raw';
  let pipelineSpec: PipelineSpec | null = null;
  let yaml: string;
  let hash: string;

  if (values.configMode === 'builder' && values.pipelineSpec !== undefined && values.pipelineSpec !== null) {
    const compiled = compileAndValidatePipeline(values.pipelineSpec);
    configMode = 'builder';
    pipelineSpec = compiled.spec;
    yaml = compiled.yaml;
    hash = compiled.hash;
  } else {
    const validated = validateYamlSyntax(values.yaml);
    yaml = String(values.yaml);
    hash = validated.hash;
  }

  const targetStatus = publish ? 'published' : 'saved';
  const operation = publish ? 'config.publish' : 'config.save';
  const configModel = db.getModel('vectorManagerConfigs');
  const auditModel = db.getModel('vectorManagerAudits');

  return db.sequelize.transaction(async (transaction) => {
    const existing = await configModel.findByPk(requestId, { transaction });
    if (existing) {
      if (
        String(existing.get('actor')) !== actor ||
        String(existing.get('connectionId') || DEFAULT_CONNECTION_ID) !== connectionId ||
        String(existing.get('hash')) !== hash
      ) {
        throw new VectorManagerError(409, 'Request ID conflict');
      }
      return {
        connectionId,
        requestId,
        revision: Number(existing.get('revision')),
        status: String(existing.get('status')),
        configMode,
        yaml,
        hash,
      };
    }

    const latest = await configModel.findOne({
      where: { connectionId },
      order: [['revision', 'DESC']],
      transaction,
    });
    const currentRevision = latest ? Number(latest.get('revision')) : 0;
    if (expectedRevision !== currentRevision) {
      throw new VectorManagerError(409, 'Configuration changed; reload before saving');
    }
    const baseHash = latest ? String(latest.get('hash')) : configHash(DEFAULT_VECTOR_YAML);
    const nextRevision = currentRevision + 1;
    const now = new Date();

    if (publish) {
      await configModel.update({ status: 'saved' }, { where: { connectionId, status: 'published' }, transaction });
    }

    await configModel.create(
      {
        requestId,
        connectionId,
        revision: nextRevision,
        actor,
        operation,
        baseHash,
        hash,
        configMode,
        pipelineSpec,
        yaml,
        status: targetStatus,
        createdAt: now,
      },
      { transaction },
    );

    if (publish) {
      await applyPublishedStateInTx(db, transaction, connectionId, nextRevision, hash, now);
    }

    await auditModel.create(
      {
        requestId,
        connectionId,
        actor,
        operation,
        status: targetStatus,
        detail: `connection=${connectionId} mode=${configMode} revision=${nextRevision}`,
        createdAt: now,
      },
      { transaction },
    );

    return { connectionId, requestId, revision: nextRevision, status: targetStatus, configMode, yaml, hash };
  });
}

export async function publishConfigVersion(db: Database, values: Record<string, unknown>, actor: string) {
  const connectionId = normalizeConnectionId(values.connectionId, DEFAULT_CONNECTION_ID);
  const requestId = parseRequestId(values.requestId);
  const configModel = db.getModel('vectorManagerConfigs');
  const auditModel = db.getModel('vectorManagerAudits');

  return db.sequelize.transaction(async (transaction) => {
    let target = null;
    if (typeof values.targetRequestId === 'string' && values.targetRequestId.trim()) {
      if (!UUID_PATTERN.test(values.targetRequestId)) {
        throw new VectorManagerError(400, 'Invalid target revision');
      }
      target = await configModel.findOne({
        where: { requestId: values.targetRequestId, connectionId },
        transaction,
      });
    } else if (values.revision !== undefined && values.revision !== '') {
      const rev = Number(values.revision);
      if (!Number.isSafeInteger(rev) || rev < 1) {
        throw new VectorManagerError(400, 'Invalid configuration revision');
      }
      target = await configModel.findOne({ where: { connectionId, revision: rev }, transaction });
    } else {
      target = await configModel.findOne({
        where: { connectionId },
        order: [['revision', 'DESC']],
        transaction,
      });
    }

    if (!target) {
      throw new VectorManagerError(404, 'Revision not found');
    }

    const yaml = String(target.get('yaml'));
    const { hash } = validateYamlSyntax(yaml);
    const revision = Number(target.get('revision'));
    const now = new Date();

    const targetId = String(target.get('requestId'));
    await configModel.update(
      { status: 'saved' },
      { where: { connectionId, status: 'published', requestId: { [Op.ne]: targetId } }, transaction },
    );
    await configModel.update({ status: 'published' }, { where: { requestId: targetId }, transaction });
    await applyPublishedStateInTx(db, transaction, connectionId, revision, hash, now);

    const existingAudit = await auditModel.findByPk(requestId, { transaction });
    if (!existingAudit) {
      await auditModel.create(
        {
          requestId,
          connectionId,
          actor,
          operation: 'config.publish',
          status: 'published',
          detail: `connection=${connectionId} revision=${revision}`,
          createdAt: now,
        },
        { transaction },
      );
    }

    return { connectionId, revision, hash, status: 'published' };
  });
}

function rewriteIngestConnectionUri(rawUri: string, targetConnectionId: string): string {
  if (!rawUri || !rawUri.includes('vectorManager:ingestLogs')) return rawUri;
  try {
    const parsed = new URL(rawUri);
    if (targetConnectionId === DEFAULT_CONNECTION_ID) {
      parsed.searchParams.delete('connectionId');
      parsed.searchParams.delete('connection');
    } else {
      parsed.searchParams.delete('connection');
      parsed.searchParams.set('connectionId', targetConnectionId);
    }
    return parsed.toString();
  } catch {
    return rawUri;
  }
}

function rewriteClonedYaml(rawYaml: string, targetConnectionId: string): string {
  return rawYaml.replace(/https?:\/\/[^\s"'#]+vectorManager:ingestLogs[^\s"'#]*/g, (matchedUrl) =>
    rewriteIngestConnectionUri(matchedUrl, targetConnectionId),
  );
}

export async function cloneConfigVersion(db: Database, values: Record<string, unknown>, actor: string) {
  const sourceConnectionId = normalizeConnectionId(values.sourceConnectionId, '');
  const targetConnectionId = normalizeConnectionId(values.targetConnectionId, '');
  if (!sourceConnectionId || !targetConnectionId || sourceConnectionId === targetConnectionId) {
    throw new VectorManagerError(400, 'Invalid connection ID');
  }
  const sourceState = await getConfigurationState(db, { connectionId: sourceConnectionId });
  const connModel = safeGetModel(db, 'vectorManagerConnections');
  const [sourceConn, targetConn] = connModel
    ? await Promise.all([
        connModel.findByPk(sourceConnectionId, { raw: true }) as unknown as Promise<Record<string, unknown> | null>,
        connModel.findByPk(targetConnectionId, { raw: true }) as unknown as Promise<Record<string, unknown> | null>,
      ])
    : [null, null];
  const sourceEnv = sourceConn?.environment ? String(sourceConn.environment) : '';
  const targetEnv = targetConn?.environment ? String(targetConn.environment) : '';

  let clonedSpec = sourceState.pipelineSpec;
  if (clonedSpec) {
    clonedSpec = structuredClone(clonedSpec);
    for (const snk of clonedSpec.sinks) {
      if (snk.type === 'nocobase_http' && snk.uri) {
        snk.uri = rewriteIngestConnectionUri(snk.uri, targetConnectionId);
      } else if (snk.type === 'aws_s3' && snk.keyPrefix && sourceEnv && targetEnv && sourceEnv !== targetEnv) {
        snk.keyPrefix = snk.keyPrefix.replace(`env=${sourceEnv}/`, `env=${targetEnv}/`);
      }
    }
  }
  const clonedYaml = rewriteClonedYaml(sourceState.yaml, targetConnectionId);

  return saveConfigVersion(
    db,
    {
      connectionId: targetConnectionId,
      configMode: sourceState.configMode,
      pipelineSpec: clonedSpec,
      yaml: clonedYaml,
      publish: Boolean(values.publish),
      expectedRevision: values.expectedRevision,
      requestId: values.requestId,
    },
    actor,
  );
}

export async function restoreConfigVersion(db: Database, values: Record<string, unknown>, actor: string) {
  const connectionId = normalizeConnectionId(values.connectionId, DEFAULT_CONNECTION_ID);
  const requestId = parseRequestId(values.requestId);
  const expectedRevision = parseExpectedRevision(values.expectedRevision);
  const publish = Boolean(values.publish);
  const targetRequestId = values.targetRequestId;
  if (typeof targetRequestId !== 'string' || !UUID_PATTERN.test(targetRequestId)) {
    throw new VectorManagerError(400, 'Invalid target revision');
  }

  const configModel = db.getModel('vectorManagerConfigs');
  const auditModel = db.getModel('vectorManagerAudits');

  return db.sequelize.transaction(async (transaction) => {
    const existing = await configModel.findByPk(requestId, { transaction });
    if (existing) {
      if (String(existing.get('actor')) !== actor || String(existing.get('operation')) !== 'config.restore') {
        throw new VectorManagerError(409, 'Request ID conflict');
      }
      return {
        connectionId,
        requestId,
        revision: Number(existing.get('revision')),
        status: String(existing.get('status')),
        hash: String(existing.get('hash')),
      };
    }

    const target = await configModel.findOne({
      where: { requestId: targetRequestId, connectionId },
      transaction,
    });
    if (!target) {
      throw new VectorManagerError(404, 'Revision not found');
    }
    const yaml = String(target.get('yaml'));
    const { hash } = validateYamlSyntax(yaml);
    const restoredSpec = parsePipelineSpecColumn(target.get('pipelineSpec'));
    const restoredMode: ConfigEditorMode = target.get('configMode') === 'builder' && restoredSpec ? 'builder' : 'raw';

    const latest = await configModel.findOne({
      where: { connectionId },
      order: [['revision', 'DESC']],
      transaction,
    });
    const currentRevision = latest ? Number(latest.get('revision')) : 0;
    if (expectedRevision !== currentRevision) {
      throw new VectorManagerError(409, 'Configuration changed; reload before saving');
    }
    const baseHash = latest ? String(latest.get('hash')) : configHash(DEFAULT_VECTOR_YAML);
    const nextRevision = currentRevision + 1;
    const now = new Date();
    const targetStatus = publish ? 'published' : 'saved';

    if (publish) {
      await configModel.update({ status: 'saved' }, { where: { connectionId, status: 'published' }, transaction });
    }

    await configModel.create(
      {
        requestId,
        connectionId,
        revision: nextRevision,
        actor,
        operation: 'config.restore',
        baseHash,
        hash,
        configMode: restoredMode,
        pipelineSpec: restoredSpec,
        yaml,
        status: targetStatus,
        createdAt: now,
      },
      { transaction },
    );

    if (publish) {
      await applyPublishedStateInTx(db, transaction, connectionId, nextRevision, hash, now);
    }

    await auditModel.create(
      {
        requestId,
        connectionId,
        actor,
        operation: 'config.restore',
        status: targetStatus,
        detail: `connection=${connectionId} revision=${nextRevision} restoredFrom=${Number(target.get('revision'))}`,
        createdAt: now,
      },
      { transaction },
    );

    return { connectionId, requestId, revision: nextRevision, status: targetStatus, hash };
  });
}

export async function exportConfigVersion(db: Database, params: Record<string, unknown>) {
  const connectionId = normalizeConnectionId(params.connectionId, DEFAULT_CONNECTION_ID);
  const configModel = db.getModel('vectorManagerConfigs');
  let row: Record<string, unknown> | null = null;

  if (params.requestId !== undefined && params.requestId !== '') {
    if (typeof params.requestId !== 'string' || !UUID_PATTERN.test(params.requestId)) {
      throw new VectorManagerError(400, 'Invalid target revision');
    }
    row = (await configModel.findOne({
      where: { requestId: params.requestId, connectionId },
      raw: true,
    })) as unknown as Record<string, unknown> | null;
    if (!row) throw new VectorManagerError(404, 'Revision not found');
  } else if (params.revision !== undefined && params.revision !== '') {
    const rev = Number(params.revision);
    if (!Number.isSafeInteger(rev) || rev < 1) throw new VectorManagerError(400, 'Invalid configuration revision');
    row = (await configModel.findOne({
      where: { connectionId, revision: rev },
      raw: true,
    })) as unknown as Record<string, unknown> | null;
    if (!row) throw new VectorManagerError(404, 'Revision not found');
  } else {
    row = (await configModel.findOne({
      where: { connectionId },
      order: [['revision', 'DESC']],
      raw: true,
    })) as unknown as Record<string, unknown> | null;
  }

  if (!row) {
    return {
      filename: connectionId === DEFAULT_CONNECTION_ID ? 'vector.yaml' : `vector-${connectionId}.yaml`,
      yaml: DEFAULT_VECTOR_YAML,
      hash: configHash(DEFAULT_VECTOR_YAML),
      revision: 0,
      status: 'draft',
    };
  }

  const revision = Number(row.revision);
  const prefix = connectionId === DEFAULT_CONNECTION_ID ? 'vector' : `vector-${connectionId}`;
  return {
    filename: `${prefix}-r${revision}.yaml`,
    yaml: String(row.yaml),
    hash: String(row.hash),
    revision,
    status: String(row.status),
  };
}

export async function getPublishedAgentConfig(
  db: Database,
  connectionId: string,
): Promise<{ revision: number; hash: string; yaml: string } | null> {
  const id = normalizeConnectionId(connectionId);
  const configModel = db.getModel('vectorManagerConfigs');
  const connModel = safeGetModel(db, 'vectorManagerConnections');

  let targetRevision: number | null = null;
  if (connModel) {
    const conn = (await connModel.findByPk(id, { raw: true })) as unknown as Record<string, unknown> | null;
    if (conn) {
      if (conn.publishedRevision === undefined || conn.publishedRevision === null) {
        return null;
      }
      targetRevision = Number(conn.publishedRevision);
    }
  }

  const row = (await configModel.findOne({
    where:
      targetRevision !== null
        ? { connectionId: id, revision: targetRevision }
        : { connectionId: id, status: 'published' },
    order: [['revision', 'DESC']],
    raw: true,
  })) as unknown as Record<string, unknown> | null;

  if (!row) return null;
  return {
    revision: Number(row.revision),
    hash: String(row.hash),
    yaml: String(row.yaml),
  };
}

export async function importHistoryBatch(
  db: Database,
  values: Record<string, unknown>,
  actor: string,
  now = new Date(),
) {
  const connectionId = normalizeConnectionId(values.connectionId, DEFAULT_CONNECTION_ID);
  const environment = normalizeEnvironmentName(values.environment, DEFAULT_ENVIRONMENT);
  const settingsModel = safeGetModel(db, 'vectorManagerSettings');
  const logsModel = db.getModel('vectorManagerLogs');
  const configModel = db.getModel('vectorManagerConfigs');
  const auditModel = db.getModel('vectorManagerAudits');

  const pauseMinutes = values.pauseRetentionMinutes !== undefined ? Number(values.pauseRetentionMinutes) : 120;
  if (!Number.isInteger(pauseMinutes) || pauseMinutes < 0 || pauseMinutes > 1440) {
    throw new VectorManagerError(400, 'Invalid retention pause window');
  }

  const rawLogs = values.logs === undefined ? [] : values.logs;
  const rawRevisions = values.revisions === undefined ? [] : values.revisions;
  const rawAudits = values.audits === undefined ? [] : values.audits;
  if (
    !Array.isArray(rawLogs) ||
    rawLogs.length > 500 ||
    !Array.isArray(rawRevisions) ||
    rawRevisions.length > 100 ||
    !Array.isArray(rawAudits) ||
    rawAudits.length > 500
  ) {
    throw new VectorManagerError(400, 'Invalid history import batch');
  }

  const preparedLogs = rawLogs.map((item) => {
    if (!isPlainObject(item)) throw new VectorManagerError(400, 'Invalid log event');
    if (
      typeof item.event_id === 'string' &&
      /^[a-f0-9]{64}$/i.test(item.event_id) &&
      typeof item.message === 'string'
    ) {
      const ts = new Date(String(item.timestamp ?? now));
      const rx = new Date(String(item.received_at ?? item.timestamp ?? now));
      if (!Number.isFinite(ts.getTime()) || !Number.isFinite(rx.getTime())) {
        throw new VectorManagerError(400, 'Invalid log event');
      }
      const lvl = String(item.level ?? 'unknown').toLowerCase();
      return {
        connectionId,
        environment,
        eventId: item.event_id.toLowerCase(),
        timestamp: ts,
        receivedAt: rx,
        container: String(redact(String(item.container ?? ''))).slice(0, 256),
        service: String(redact(String(item.service ?? 'nocobase'))).slice(0, 256),
        level: LOG_LEVELS.includes(lvl as LogLevel) ? lvl : 'unknown',
        stream: item.stream === 'stderr' ? 'stderr' : 'stdout',
        message: String(redact(item.message)).slice(0, 32768),
        metadata: parseMetadataRecord(redact(item.metadata ?? {})),
      };
    }
    const normalized = normalizeEvent(item, now);
    if (!normalized) throw new VectorManagerError(400, 'Invalid log event');
    return {
      ...normalized,
      connectionId,
      environment,
    };
  });

  const preparedRevisions = rawRevisions.map((item) => {
    if (!isPlainObject(item)) throw new VectorManagerError(400, 'Invalid legacy revision');
    const reqId = String(item.request_id ?? '');
    if (!UUID_PATTERN.test(reqId)) throw new VectorManagerError(400, 'Invalid legacy revision');
    const yaml = String(item.yaml ?? '');
    validateYamlSyntax(yaml, { checkSecrets: false, strictTopology: false });
    const createdAt = new Date(String(item.created_at ?? now));
    if (!Number.isFinite(createdAt.getTime())) throw new VectorManagerError(400, 'Invalid legacy revision');
    const rawStatus = String(item.status ?? 'applied');
    // Preserve original deployment history status; never map legacy revisions to new `saved` drafts.
    const status = LEGACY_STATUSES.has(rawStatus) ? rawStatus : 'legacy_imported';
    return {
      requestId: reqId,
      connectionId,
      actor: String(item.actor ?? actor).slice(0, 128),
      operation: String(item.operation ?? 'config.baseline').slice(0, 128),
      baseHash: typeof item.base_hash === 'string' && item.base_hash ? item.base_hash : configHash(yaml),
      hash: typeof item.hash === 'string' && item.hash ? item.hash : configHash(yaml),
      configMode: 'raw',
      pipelineSpec: null,
      yaml,
      status,
      createdAt,
    };
  });

  const preparedAudits = rawAudits.map((item) => {
    if (!isPlainObject(item)) throw new VectorManagerError(400, 'Invalid legacy audit');
    const reqId = String(item.request_id ?? '');
    if (!UUID_PATTERN.test(reqId)) throw new VectorManagerError(400, 'Invalid legacy audit');
    const createdAt = new Date(String(item.created_at ?? now));
    if (!Number.isFinite(createdAt.getTime())) throw new VectorManagerError(400, 'Invalid legacy audit');
    return {
      requestId: reqId,
      connectionId,
      actor: String(item.actor ?? 'system').slice(0, 128),
      operation: String(item.operation ?? 'legacy').slice(0, 128),
      status: String(item.status ?? 'unknown').slice(0, 64),
      detail:
        item.detail !== undefined && item.detail !== null ? String(redact(String(item.detail))).slice(0, 1024) : null,
      createdAt,
    };
  });

  return db.sequelize.transaction(async (transaction) => {
    if (pauseMinutes > 0 && settingsModel) {
      const pauseUntil = new Date(now.getTime() + pauseMinutes * 60000);
      await settingsModel.findOrCreate({
        where: { id: 'retention' },
        defaults: { id: 'retention', revision: 0, retentionRunAt: pauseUntil },
        transaction,
      });
      await settingsModel.update({ retentionRunAt: pauseUntil }, { where: { id: 'retention' }, transaction });
    }

    let logsInserted = 0;
    if (preparedLogs.length > 0) {
      const dedupedLogs = [...new Map(preparedLogs.map((row) => [row.eventId, row])).values()];
      const existing = (await logsModel.findAll({
        attributes: ['eventId'],
        where: { eventId: { [Op.in]: dedupedLogs.map((row) => row.eventId) } },
        raw: true,
        transaction,
      })) as unknown as Array<{ eventId: string }>;
      const existingSet = new Set(existing.map((row) => String(row.eventId)));
      const missingLogs = dedupedLogs.filter((row) => !existingSet.has(row.eventId));
      if (missingLogs.length > 0) {
        await logsModel.bulkCreate(missingLogs as unknown as Array<Record<string, unknown>>, {
          ignoreDuplicates: true,
          transaction,
        });
        logsInserted = missingLogs.length;
      }
    }

    let revisionsInserted = 0;
    if (preparedRevisions.length > 0) {
      const sorted = [...preparedRevisions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const latest = await configModel.findOne({
        where: { connectionId },
        order: [['revision', 'DESC']],
        transaction,
      });
      let nextRevision = latest ? Number(latest.get('revision')) + 1 : 1;
      for (const rev of sorted) {
        const exists = await configModel.findByPk(rev.requestId, { transaction });
        if (exists) continue;
        await configModel.create({ ...rev, revision: nextRevision }, { transaction });
        nextRevision += 1;
        revisionsInserted += 1;
      }
    }

    let auditsInserted = 0;
    if (preparedAudits.length > 0) {
      const dedupedAudits = [...new Map(preparedAudits.map((row) => [row.requestId, row])).values()];
      const existing = (await auditModel.findAll({
        attributes: ['requestId'],
        where: { requestId: { [Op.in]: dedupedAudits.map((row) => row.requestId) } },
        raw: true,
        transaction,
      })) as unknown as Array<{ requestId: string }>;
      const existingSet = new Set(existing.map((row) => String(row.requestId)));
      const missingAudits = dedupedAudits.filter((row) => !existingSet.has(row.requestId));
      if (missingAudits.length > 0) {
        await auditModel.bulkCreate(missingAudits as unknown as Array<Record<string, unknown>>, {
          ignoreDuplicates: true,
          transaction,
        });
        auditsInserted = missingAudits.length;
      }
    }

    return {
      logsAccepted: preparedLogs.length,
      logsInserted,
      revisionsInserted,
      auditsInserted,
    };
  });
}

export async function reconcileHistory(db: Database, values: Record<string, unknown>) {
  const logsModel = db.getModel('vectorManagerLogs');
  const configModel = db.getModel('vectorManagerConfigs');
  const auditModel = db.getModel('vectorManagerAudits');

  const whereClause: Record<string, unknown> = {};
  if (values.connectionId !== undefined && values.connectionId !== '') {
    whereClause.connectionId = normalizeConnectionId(values.connectionId);
  }
  if (values.from !== undefined && values.from !== '' && values.to !== undefined && values.to !== '') {
    const from = new Date(String(values.from));
    const to = new Date(String(values.to));
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from > to) {
      throw new VectorManagerError(400, 'Invalid time range');
    }
    whereClause.timestamp = { [Op.gte]: from, [Op.lte]: to };
  }

  let matchedEventIds = 0;
  if (values.eventIds !== undefined) {
    if (!Array.isArray(values.eventIds) || values.eventIds.length > 500) {
      throw new VectorManagerError(400, 'Invalid reconciliation sample');
    }
    const cleanIds = values.eventIds.filter((id): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/i.test(id));
    if (cleanIds.length > 0) {
      matchedEventIds = await logsModel.count({
        where: { eventId: { [Op.in]: cleanIds.map((id) => id.toLowerCase()) } },
      });
    }
  }

  const [logCount, earliestRaw, latestRaw, configCount, auditCount] = await Promise.all([
    logsModel.count({ where: whereClause }),
    logsModel.min('timestamp', { where: whereClause }),
    logsModel.max('timestamp', { where: whereClause }),
    configModel.count(),
    auditModel.count(),
  ]);

  return {
    logCount,
    matchedEventIds,
    earliestTimestamp: earliestRaw ? toIso(earliestRaw) : null,
    latestTimestamp: latestRaw ? toIso(latestRaw) : null,
    configCount,
    auditCount,
  };
}
