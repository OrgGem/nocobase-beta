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
import { col, fn, Op, QueryTypes, where } from 'sequelize';
import type { ConnectionStore, StoredConnection } from './connection';
import {
  configHash,
  DEFAULT_VECTOR_YAML,
  isPlainObject,
  LOG_LEVELS,
  LogLevel,
  normalizeEvent,
  parseIngestPayload,
  parseLogQuery,
  redact,
  validateYamlSyntax,
  VectorManagerError,
} from './domain';

const UUID_PATTERN = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const LEGACY_STATUSES = new Set(['applied', 'rolled_back', 'rollback_failed', 'recovery_required', 'recovered']);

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

export function createDatabaseConnectionStore(db: Database): ConnectionStore {
  return {
    async read(): Promise<StoredConnection | null> {
      const model = db.getModel('vectorManagerSettings');
      if (!model) return null;
      return (await model.findByPk('main', { raw: true })) as unknown as StoredConnection | null;
    },
    async write(expectedRevision, values, requestId): Promise<boolean> {
      const settingsModel = db.getModel('vectorManagerSettings');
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
            actor: values.updatedBy,
            operation: 'connection.save',
            status: 'saved',
            detail: `revision=${values.revision}`,
            createdAt: new Date(),
          },
          { transaction },
        );
        return true;
      });
    },
  };
}

export async function ingestLogBatch(
  db: Database,
  rawBody: string,
  now = new Date(),
): Promise<{ accepted: number; inserted: number }> {
  const { accepted, events } = parseIngestPayload(rawBody, now);
  if (events.length === 0) {
    return { accepted, inserted: 0 };
  }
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
      const newEvents = events.filter((item) => !existingIds.has(item.eventId));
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
): Promise<{
  summary: { total: number; errors: number; latest: string | null };
  logBytes: string;
}> {
  const model = db.getModel('vectorManagerLogs');
  const since = new Date(now.getTime() - 86400000);
  const [total, errors, latestRaw] = await Promise.all([
    model.count({ where: { timestamp: { [Op.gte]: since } } }),
    model.count({
      where: {
        timestamp: { [Op.gte]: since },
        level: { [Op.in]: ['error', 'fatal'] },
      },
    }),
    model.max('timestamp', { where: { timestamp: { [Op.gte]: since } } }),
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

export async function queryAudits(db: Database) {
  const model = db.getModel('vectorManagerAudits');
  const rows = (await model.findAll({
    order: [['createdAt', 'DESC']],
    limit: 100,
    raw: true,
  })) as unknown as Array<Record<string, unknown>>;

  return {
    rows: rows.map((row) => ({
      request_id: String(row.requestId),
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
  const settingsModel = db.getModel('vectorManagerSettings');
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

  const cutoff = new Date(now.getTime() - retentionDays * 86400000);
  const expired = (await logsModel.findAll({
    attributes: ['id'],
    where: { receivedAt: { [Op.lt]: cutoff } },
    order: [['id', 'ASC']],
    limit: batchLimit,
    raw: true,
  })) as unknown as Array<{ id: string | number }>;

  if (expired.length === 0) return 0;
  return logsModel.destroy({
    where: { id: { [Op.in]: expired.map((row) => row.id) } },
  });
}

export async function getConfigurationState(db: Database) {
  const model = db.getModel('vectorManagerConfigs');
  const [historyRows, latestSaved] = await Promise.all([
    model.findAll({
      order: [
        ['createdAt', 'DESC'],
        ['revision', 'DESC'],
      ],
      limit: 20,
      raw: true,
    }) as unknown as Promise<Array<Record<string, unknown>>>,
    model.findOne({
      where: { status: 'saved' },
      order: [['revision', 'DESC']],
      raw: true,
    }) as unknown as Promise<Record<string, unknown> | null>,
  ]);

  if (historyRows.length === 0) {
    return {
      yaml: DEFAULT_VECTOR_YAML,
      hash: configHash(DEFAULT_VECTOR_YAML),
      revision: 0,
      status: 'draft',
      updatedAt: null,
      updatedBy: null,
      history: [],
    };
  }

  const maxRevision = Math.max(...historyRows.map((row) => Number(row.revision)));
  const active = latestSaved ?? historyRows[0];
  return {
    yaml: String(active.yaml),
    hash: String(active.hash),
    revision: maxRevision,
    status: String(active.status),
    updatedAt: toIso(active.createdAt),
    updatedBy: String(active.actor),
    history: historyRows.map((row) => ({
      request_id: String(row.requestId),
      revision: Number(row.revision),
      actor: String(row.actor),
      operation: String(row.operation),
      hash: String(row.hash),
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

export async function saveConfigVersion(db: Database, values: Record<string, unknown>, actor: string) {
  const requestId = parseRequestId(values.requestId);
  const expectedRevision = parseExpectedRevision(values.expectedRevision);
  const { hash } = validateYamlSyntax(values.yaml);
  const yaml = String(values.yaml);

  const configModel = db.getModel('vectorManagerConfigs');
  const auditModel = db.getModel('vectorManagerAudits');

  return db.sequelize.transaction(async (transaction) => {
    const existing = await configModel.findByPk(requestId, { transaction });
    if (existing) {
      if (
        String(existing.get('actor')) !== actor ||
        String(existing.get('operation')) !== 'config.save' ||
        String(existing.get('hash')) !== hash
      ) {
        throw new VectorManagerError(409, 'Request ID conflict');
      }
      return {
        requestId,
        revision: Number(existing.get('revision')),
        status: String(existing.get('status')),
        hash,
      };
    }

    const latest = await configModel.findOne({ order: [['revision', 'DESC']], transaction });
    const currentRevision = latest ? Number(latest.get('revision')) : 0;
    if (expectedRevision !== currentRevision) {
      throw new VectorManagerError(409, 'Configuration changed; reload before saving');
    }
    const baseHash = latest ? String(latest.get('hash')) : configHash(DEFAULT_VECTOR_YAML);
    const nextRevision = currentRevision + 1;
    const now = new Date();

    await configModel.create(
      {
        requestId,
        revision: nextRevision,
        actor,
        operation: 'config.save',
        baseHash,
        hash,
        yaml,
        status: 'saved',
        createdAt: now,
      },
      { transaction },
    );
    await auditModel.create(
      {
        requestId,
        actor,
        operation: 'config.save',
        status: 'saved',
        detail: `revision=${nextRevision}`,
        createdAt: now,
      },
      { transaction },
    );

    return { requestId, revision: nextRevision, status: 'saved', hash };
  });
}

export async function restoreConfigVersion(db: Database, values: Record<string, unknown>, actor: string) {
  const requestId = parseRequestId(values.requestId);
  const expectedRevision = parseExpectedRevision(values.expectedRevision);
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
        requestId,
        revision: Number(existing.get('revision')),
        status: String(existing.get('status')),
        hash: String(existing.get('hash')),
      };
    }

    const target = await configModel.findByPk(targetRequestId, { transaction });
    if (!target) {
      throw new VectorManagerError(404, 'Revision not found');
    }
    const yaml = String(target.get('yaml'));
    const { hash } = validateYamlSyntax(yaml);

    const latest = await configModel.findOne({ order: [['revision', 'DESC']], transaction });
    const currentRevision = latest ? Number(latest.get('revision')) : 0;
    if (expectedRevision !== currentRevision) {
      throw new VectorManagerError(409, 'Configuration changed; reload before saving');
    }
    const baseHash = latest ? String(latest.get('hash')) : configHash(DEFAULT_VECTOR_YAML);
    const nextRevision = currentRevision + 1;
    const now = new Date();

    await configModel.create(
      {
        requestId,
        revision: nextRevision,
        actor,
        operation: 'config.restore',
        baseHash,
        hash,
        yaml,
        status: 'saved',
        createdAt: now,
      },
      { transaction },
    );
    await auditModel.create(
      {
        requestId,
        actor,
        operation: 'config.restore',
        status: 'saved',
        detail: `revision=${nextRevision} restoredFrom=${Number(target.get('revision'))}`,
        createdAt: now,
      },
      { transaction },
    );

    return { requestId, revision: nextRevision, status: 'saved', hash };
  });
}

export async function exportConfigVersion(db: Database, params: Record<string, unknown>) {
  const configModel = db.getModel('vectorManagerConfigs');
  let row: Record<string, unknown> | null = null;

  if (params.requestId !== undefined && params.requestId !== '') {
    if (typeof params.requestId !== 'string' || !UUID_PATTERN.test(params.requestId)) {
      throw new VectorManagerError(400, 'Invalid target revision');
    }
    row = (await configModel.findByPk(params.requestId, { raw: true })) as unknown as Record<string, unknown> | null;
    if (!row) throw new VectorManagerError(404, 'Revision not found');
  } else if (params.revision !== undefined && params.revision !== '') {
    const rev = Number(params.revision);
    if (!Number.isSafeInteger(rev) || rev < 1) throw new VectorManagerError(400, 'Invalid configuration revision');
    row = (await configModel.findOne({
      where: { revision: rev },
      raw: true,
    })) as unknown as Record<string, unknown> | null;
    if (!row) throw new VectorManagerError(404, 'Revision not found');
  } else {
    row = (await configModel.findOne({
      order: [['revision', 'DESC']],
      raw: true,
    })) as unknown as Record<string, unknown> | null;
  }

  if (!row) {
    return {
      filename: 'vector.yaml',
      yaml: DEFAULT_VECTOR_YAML,
      hash: configHash(DEFAULT_VECTOR_YAML),
      revision: 0,
      status: 'draft',
    };
  }

  const revision = Number(row.revision);
  return {
    filename: `vector-r${revision}.yaml`,
    yaml: String(row.yaml),
    hash: String(row.hash),
    revision,
    status: String(row.status),
  };
}

export async function importHistoryBatch(
  db: Database,
  values: Record<string, unknown>,
  actor: string,
  now = new Date(),
) {
  const settingsModel = db.getModel('vectorManagerSettings');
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
    return normalized;
  });

  const preparedRevisions = rawRevisions.map((item) => {
    if (!isPlainObject(item)) throw new VectorManagerError(400, 'Invalid legacy revision');
    const reqId = String(item.request_id ?? '');
    if (!UUID_PATTERN.test(reqId)) throw new VectorManagerError(400, 'Invalid legacy revision');
    const yaml = String(item.yaml ?? '');
    validateYamlSyntax(yaml, { checkSecrets: false });
    const createdAt = new Date(String(item.created_at ?? now));
    if (!Number.isFinite(createdAt.getTime())) throw new VectorManagerError(400, 'Invalid legacy revision');
    const rawStatus = String(item.status ?? 'applied');
    // Preserve original deployment history status; never map legacy revisions to new `saved` drafts.
    const status = LEGACY_STATUSES.has(rawStatus) ? rawStatus : 'legacy_imported';
    return {
      requestId: reqId,
      actor: String(item.actor ?? actor).slice(0, 128),
      operation: String(item.operation ?? 'config.baseline').slice(0, 128),
      baseHash: typeof item.base_hash === 'string' && item.base_hash ? item.base_hash : configHash(yaml),
      hash: typeof item.hash === 'string' && item.hash ? item.hash : configHash(yaml),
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
      actor: String(item.actor ?? 'system').slice(0, 128),
      operation: String(item.operation ?? 'legacy').slice(0, 128),
      status: String(item.status ?? 'unknown').slice(0, 64),
      detail:
        item.detail !== undefined && item.detail !== null ? String(redact(String(item.detail))).slice(0, 1024) : null,
      createdAt,
    };
  });

  return db.sequelize.transaction(async (transaction) => {
    if (pauseMinutes > 0) {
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
      const latest = await configModel.findOne({ order: [['revision', 'DESC']], transaction });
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
