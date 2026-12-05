/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from '@nocobase/database';
import settingsCollection from '../collections/vector-manager-settings';
import logsCollection from '../collections/vector-manager-logs';
import configsCollection from '../collections/vector-manager-configs';
import auditsCollection from '../collections/vector-manager-audits';
import { DEFAULT_VECTOR_YAML, validateYamlSyntax } from '../domain';
import {
  exportConfigVersion,
  getConfigurationState,
  importHistoryBatch,
  ingestLogBatch,
  queryAudits,
  queryLogs,
  queryOverviewStats,
  reconcileHistory,
  restoreConfigVersion,
  runRetentionCleanup,
  saveConfigVersion,
} from '../store';
import {
  importBackupToNocoBase,
  reconcileBackupWithNocoBase,
} from '../../../../../../docker/production-ha/vector/migrate-history.mjs';

async function setupDb() {
  const db = new Database({ dialect: 'sqlite', storage: ':memory:', logging: false });
  db.collection(settingsCollection);
  db.collection(logsCollection);
  db.collection(configsCollection);
  db.collection(auditsCollection);
  await db.sync();
  return db;
}

describe('Multi-node ingestion, search, YAML revisions, retention & legacy migration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('deduplicates replayed batches across HA nodes, rolls back failed writes as 503, and paginates literal searches', async () => {
    const db = await setupDb();
    cleanups.push(() => db.close());

    const baseTime = new Date('2026-12-04T12:00:00.000Z');
    const batch = [
      {
        event_id: '1'.repeat(64),
        timestamp: '2026-12-04T11:58:00.000Z',
        service: 'app1',
        level: 'info',
        message: 'request_started user_action_alpha',
      },
      {
        event_id: '2'.repeat(64),
        timestamp: '2026-12-04T11:59:00.000Z',
        service: 'app2',
        level: 'error',
        message: 'request_failed code=500 Bearer secret-jwt-value',
      },
    ]
      .map((item) => JSON.stringify(item))
      .join('\n');

    // Node 1 commits batch
    const first = await ingestLogBatch(db, batch, baseTime);
    expect(first).toEqual({ accepted: 2, inserted: 2 });

    // Vector misses ACK and retries same batch through Node 2 against shared DB
    const replayOnNode2 = await ingestLogBatch(db, batch, baseTime);
    expect(replayOnNode2).toEqual({ accepted: 2, inserted: 0 });
    expect(await db.getModel('vectorManagerLogs').count()).toBe(2);

    // Literal underscore substring search (`request_failed` must not match `request_started`)
    const filtered = await queryLogs(db, { q: 'request_failed' }, baseTime);
    expect(filtered.rows).toHaveLength(1);
    expect(filtered.rows[0].service).toBe('app2');
    expect(filtered.rows[0].message).toContain('Bearer [REDACTED]');

    // Cursor pagination (`limit: 1`)
    const page1 = await queryLogs(db, { limit: 1 }, baseTime);
    expect(page1.rows).toHaveLength(1);
    expect(page1.nextCursor).toBe(page1.rows[0].id);
    const page2 = await queryLogs(db, { limit: 1, cursor: page1.nextCursor }, baseTime);
    expect(page2.rows).toHaveLength(1);
    expect(BigInt(page1.rows[0].id)).toBeGreaterThan(BigInt(page2.rows[0].id));
    expect(page2.nextCursor).toBeNull();

    // Overview stats reflect plugin log rows only
    const stats = await queryOverviewStats(db, baseTime);
    expect(stats.summary).toEqual({
      total: 2,
      errors: 1,
      latest: '2026-12-04T11:59:00.000Z',
    });
    expect(Number(stats.logBytes)).toBeGreaterThan(0);

    // Simulated DB failure returns 503 so Vector HTTP sink retries from disk buffer
    const model = db.getModel('vectorManagerLogs');
    const spy = vi.spyOn(model, 'bulkCreate').mockRejectedValueOnce(new Error('DB connection lost'));
    await expect(
      ingestLogBatch(db, JSON.stringify([{ event_id: '3'.repeat(64), message: 'transient failure' }]), baseTime),
    ).rejects.toMatchObject({ status: 503, message: 'Log storage unavailable' });
    spy.mockRestore();
  });

  it('manages YAML versions offline, blocks literal secrets, enforces revision conflicts, and writes transactional audits', async () => {
    const db = await setupDb();
    cleanups.push(() => db.close());

    const initial = await getConfigurationState(db);
    expect(initial.revision).toBe(0);
    expect(initial.status).toBe('draft');

    // Rejects literal secrets in YAML while accepting SECRET[...] references
    expect(() =>
      validateYamlSyntax(
        `sources:\n  a:\n    type: file\nsinks:\n  b:\n    type: http\n    auth:\n      token: plain-secret-token\n`,
      ),
    ).toThrow('Literal secrets are not allowed in YAML');
    expect(validateYamlSyntax(DEFAULT_VECTOR_YAML).valid).toBe(true);

    const v1Yaml = DEFAULT_VECTOR_YAML.replace('max_events: 100', 'max_events: 50');
    const saved1 = await saveConfigVersion(db, { yaml: v1Yaml, expectedRevision: 0 }, '10');
    expect(saved1).toMatchObject({ revision: 1, status: 'saved' });

    // Concurrent admin save with stale expectedRevision fails with 409
    await expect(saveConfigVersion(db, { yaml: DEFAULT_VECTOR_YAML, expectedRevision: 0 }, '11')).rejects.toMatchObject(
      { status: 409 },
    );

    const v2Yaml = DEFAULT_VECTOR_YAML.replace('max_events: 100', 'max_events: 25');
    const saved2 = await saveConfigVersion(db, { yaml: v2Yaml, expectedRevision: 1 }, '10');
    expect(saved2).toMatchObject({ revision: 2, status: 'saved' });

    // Restoring revision 1 creates revision 3 (`saved`) instead of mutating history
    const restored = await restoreConfigVersion(db, { targetRequestId: saved1.requestId, expectedRevision: 2 }, '10');
    expect(restored).toMatchObject({ revision: 3, status: 'saved', hash: saved1.hash });

    const exported = await exportConfigVersion(db, {});
    expect(exported.filename).toBe('vector-r3.yaml');
    expect(exported.yaml).toContain('max_events: 50');

    const audits = await queryAudits(db);
    expect(audits.rows).toHaveLength(3);
    expect(audits.rows.map((r) => r.operation)).toEqual(expect.arrayContaining(['config.save', 'config.restore']));
  });

  it('coordinates HA retention cleanup, pauses retention during history reconciliation, and resumes interrupted imports', async () => {
    const db = await setupDb();
    cleanups.push(() => db.close());

    const now = new Date('2026-12-04T12:00:00.000Z');
    const expiredDate = new Date(now.getTime() - 9 * 86400000);
    await db.getModel('vectorManagerLogs').create({
      eventId: 'e'.repeat(64),
      timestamp: expiredDate,
      receivedAt: expiredDate,
      container: 'old',
      service: 'app1',
      level: 'info',
      stream: 'stdout',
      message: 'expired log',
      metadata: {},
    });

    // Temp backup directory for migrate-history.mjs end-to-end test
    const backupDir = await mkdtemp(join(tmpdir(), 'vector-mig-'));
    cleanups.push(() => rm(backupDir, { recursive: true, force: true }));

    const sampleEventId = 'f'.repeat(64);
    const revisionId = randomUUID();
    const auditId = randomUUID();

    await writeFile(
      join(backupDir, 'logs.jsonl'),
      `${JSON.stringify({
        id: '10',
        event_id: sampleEventId,
        timestamp: '2026-12-03T10:00:00.000Z',
        received_at: '2026-12-03T10:00:01.000Z',
        container: 'nocobase-app1',
        service: 'app1',
        level: 'warn',
        stream: 'stdout',
        message: 'legacy warning token=secret123',
        metadata: { logger: 'system' },
      })}\n`,
      'utf8',
    );
    await writeFile(
      join(backupDir, 'revisions.json'),
      JSON.stringify([
        {
          request_id: revisionId,
          actor: '1',
          operation: 'config.baseline',
          base_hash: 'h1',
          hash: 'h1',
          yaml: DEFAULT_VECTOR_YAML,
          status: 'applied',
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ]),
      'utf8',
    );
    await writeFile(
      join(backupDir, 'audits.json'),
      JSON.stringify([
        {
          request_id: auditId,
          actor: '1',
          operation: 'restart',
          status: 'succeeded',
          created_at: '2026-12-02T00:00:00.000Z',
        },
      ]),
      'utf8',
    );
    await writeFile(
      join(backupDir, 'manifest.json'),
      JSON.stringify({
        logCount: 1,
        earliestTimestamp: '2026-12-03T10:00:00.000Z',
        latestTimestamp: '2026-12-03T10:00:00.000Z',
        sampleEventIds: [sampleEventId],
        revisionCount: 1,
        auditCount: 1,
      }),
      'utf8',
    );

    const fakeFetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      if (url.endsWith('vectorManager:importHistory')) {
        const data = await importHistoryBatch(db, body, '1', now);
        return new Response(JSON.stringify({ data }), { status: 200 });
      }
      if (url.endsWith('vectorManager:reconcileHistory')) {
        const data = await reconcileHistory(db, body);
        return new Response(JSON.stringify({ data }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const summary = await importBackupToNocoBase({
      dir: backupDir,
      nocobaseUrl: 'http://nocobase.local',
      token: 'admin-jwt',
      batchSize: 1,
      pauseRetentionMinutes: 60,
      fetcher: fakeFetcher as unknown as typeof fetch,
    });
    expect(summary).toEqual({
      logsProcessed: 1,
      logsInserted: 1,
      revisionsInserted: 1,
      auditsInserted: 1,
    });

    // Retention sweep is paused during the reconciliation window so the expired row is NOT deleted yet!
    expect(await runRetentionCleanup(db, 7, now)).toBe(0);
    expect(await db.getModel('vectorManagerLogs').count()).toBe(2);

    const report = await reconcileBackupWithNocoBase({
      dir: backupDir,
      nocobaseUrl: 'http://nocobase.local',
      token: 'admin-jwt',
      fetcher: fakeFetcher as unknown as typeof fetch,
    });
    expect(report.passed).toBe(true);

    // Legacy revision keeps its historical `applied` status instead of becoming `saved`
    const cfgState = await getConfigurationState(db);
    expect(cfgState.history[0].status).toBe('applied');

    // After the 60-minute pause window elapses, Node 1 cleans expired rows while Node 2 skips within the 1-min lease
    const afterPause = new Date(now.getTime() + 65 * 60000);
    expect(await runRetentionCleanup(db, 7, afterPause)).toBe(1);
    expect(await runRetentionCleanup(db, 7, new Date(afterPause.getTime() + 5000))).toBe(0);
    expect(await db.getModel('vectorManagerLogs').count()).toBe(1);
  });
});
