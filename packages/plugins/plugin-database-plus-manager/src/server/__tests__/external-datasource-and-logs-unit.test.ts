// SPDX-License-Identifier: Apache-2.0

import { PassThrough } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { computeFieldDiff, normalizeModelData, resolveAuditStatusCode } from '../middlewares/audit-log';
import { createThinkStreamSplitter } from '../services/ai-analyzer.service';
import { compressLogContext, heuristicNLToFilter, sanitizeLogText } from '../services/ai-sanitizer';
import { AlertService, isPrivateOrReservedHost } from '../services/alert.service';
import { escapeCsvCell } from '../services/audit-export.service';
import { isSafeRegexPattern, LogReaderService } from '../services/log-reader.service';
import { isCleanableLogFile, isProtectedSystemFile } from '../services/log-retention.service';
import { listConnectedDataSources, resolveDataSource } from '../utils/datasource';
import { limitRows } from '../utils/sql-safety';
import { listCollections } from '../utils/stats';
import { createTarGzStream } from '../utils/tar-stream';

describe('external datasource utilities & logs unit safeguards', () => {
  it('discovers both SQL and Non-SQL connected datasources and resolves capabilities', async () => {
    const sqlEntry = {
      displayName: 'ERP Postgres',
      collectionManager: {
        db: {
          sequelize: {
            getDialect: () => 'postgres',
            query: async () => [],
            transaction: async () => ({ rollback: async () => {} }),
            getQueryInterface: () => ({}),
          },
          getCollection: () => undefined,
          getRepository: () => undefined,
        },
      },
    };
    const esEntry = {
      displayName: 'Search ES',
      options: { type: 'elasticsearch' },
      collectionManager: {
        getCollections: () => [
          { name: 'logs_idx', options: { fields: [{ name: '_id', type: 'string', primaryKey: true }] } },
        ],
        getCollection: () => ({ name: 'logs_idx' }),
        getRepository: () => ({ find: async () => [] }),
      },
    };

    const dataSources = new Map<string, unknown>([
      ['main', sqlEntry],
      ['erp_pg', sqlEntry],
      ['search_es', esEntry],
    ]);

    const ctx = {
      app: {
        dataSourceManager: {
          dataSources: dataSources as Map<string, never>,
          get: (k: string) => dataSources.get(k) as never,
        },
      },
    };

    const listed = await listConnectedDataSources(ctx);
    expect(listed.map((d) => d.key)).toEqual(['main', 'erp_pg', 'search_es']);
    const esMeta = listed.find((d) => d.key === 'search_es');
    expect(esMeta).toMatchObject({
      isSql: false,
      dialect: 'elasticsearch',
      capabilities: { supportsSql: false, supportsIndexes: false },
    });

    const resolvedEs = resolveDataSource(ctx, 'search_es');
    expect(resolvedEs.isSql).toBe(false);
    expect(resolvedEs.collectionManager).toBeTruthy();

    const externalCols = await listCollections(esEntry.collectionManager, {
      includeSystem: false,
      dataSourceKey: 'search_es',
    });
    expect(externalCols).toHaveLength(1);
    expect(externalCols[0].name).toBe('logs_idx');
  });

  it('handles MSSQL top-level ORDER BY without invalid derived-table subquery syntax', () => {
    expect(limitRows('SELECT id, name FROM users ORDER BY id DESC', 25, 'mssql')).toBe(
      'SELECT id, name FROM users ORDER BY id DESC OFFSET 0 ROWS FETCH NEXT 25 ROWS ONLY',
    );
    expect(limitRows('SELECT id FROM (SELECT TOP 10 id FROM users ORDER BY id) sub', 25, 'mssql')).toBe(
      'SELECT TOP (25) * FROM (SELECT id FROM (SELECT TOP 10 id FROM users ORDER BY id) sub) AS __dpm',
    );
  });

  it('caps MSSQL queries that bring their own TOP or OFFSET paging', () => {
    expect(limitRows('SELECT TOP 5000000 * FROM big ORDER BY id', 25, 'mssql')).toBe(
      'SELECT TOP (25) * FROM (SELECT TOP 5000000 * FROM big ORDER BY id) AS __dpm',
    );
    expect(limitRows('SELECT DISTINCT TOP (9) id FROM big ORDER BY id', 25, 'mssql')).toBe(
      'SELECT TOP (25) * FROM (SELECT DISTINCT TOP (9) id FROM big ORDER BY id) AS __dpm',
    );
    expect(limitRows('SELECT * FROM big ORDER BY id OFFSET 0 ROWS', 25, 'mssql')).toBe(
      'SELECT TOP (25) * FROM (SELECT * FROM big ORDER BY id OFFSET 0 ROWS) AS __dpm',
    );
    // OFFSET/TOP only inside a subquery or string does not count as the caller's own paging.
    expect(limitRows("SELECT 'OFFSET 1 ROWS' AS s FROM big ORDER BY id", 25, 'mssql')).toBe(
      "SELECT 'OFFSET 1 ROWS' AS s FROM big ORDER BY id OFFSET 0 ROWS FETCH NEXT 25 ROWS ONLY",
    );
  });

  it('caps MSSQL CTE queries without nesting the CTE in a derived table', () => {
    expect(limitRows('WITH c AS (SELECT id FROM t) SELECT TOP 10 id FROM c ORDER BY id', 25, 'mssql')).toBe(
      'WITH c AS (SELECT id FROM t), __dpm AS (SELECT TOP 10 id FROM c ORDER BY id) SELECT TOP (25) * FROM __dpm',
    );
    expect(limitRows('WITH c (id) AS (SELECT id FROM t ORDER BY id OFFSET 0 ROWS) SELECT id FROM c', 25, 'mssql')).toBe(
      'WITH c (id) AS (SELECT id FROM t ORDER BY id OFFSET 0 ROWS), __dpm AS (SELECT id FROM c) SELECT TOP (25) * FROM __dpm',
    );
    expect(limitRows('with a AS (SELECT 1 AS x), b AS (SELECT x FROM a)\nselect x FROM b;', 25, 'mssql')).toBe(
      'with a AS (SELECT 1 AS x), b AS (SELECT x FROM a), __dpm AS (select x FROM b) SELECT TOP (25) * FROM __dpm',
    );
    // ORDER BY without the caller's own paging keeps the cheaper OFFSET/FETCH form.
    expect(limitRows('WITH c AS (SELECT id FROM t) SELECT id FROM c ORDER BY id', 25, 'mssql')).toBe(
      'WITH c AS (SELECT id FROM t) SELECT id FROM c ORDER BY id OFFSET 0 ROWS FETCH NEXT 25 ROWS ONLY',
    );
  });

  it('computes field diffs safely across streams, buffers, circular refs, and sensitive keys', () => {
    const streamObj = new PassThrough();
    expect(normalizeModelData(streamObj)).toBe('[Stream]');

    const circular: Record<string, unknown> = { id: 1, name: 'Alice' };
    circular.self = circular;
    const normCircular = normalizeModelData(circular) as Record<string, unknown>;
    expect(normCircular.self).toBe('[Circular]');

    const diff = computeFieldDiff(
      { id: 7, status: 'pending', apiKey: 'old-secret', unchanged: 42 },
      { id: 7, status: 'paid', apiKey: 'new-secret', unchanged: 42 },
    );
    expect(diff.diffData).toEqual({
      status: { old: 'pending', new: 'paid' },
      apiKey: { old: '******', new: '******' },
    });
  });

  it('protects Winston .audit.json files and neutralizes CSV formula injection', () => {
    expect(isProtectedSystemFile('.38af12-audit.json')).toBe(true);
    expect(isCleanableLogFile('.38af12-audit.json')).toBe(false);
    expect(isCleanableLogFile('sql_2026-12-01.log')).toBe(true);

    expect(escapeCsvCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
    expect(escapeCsvCell('hello, "world"')).toBe('"hello, ""world"""');
  });

  it('enforces SSRF host restrictions on webhook URLs', () => {
    expect(isPrivateOrReservedHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedHost('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedHost('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedHost('::ffff:192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedHost('hooks.slack.com')).toBe(false);

    const alertSvc = new AlertService({} as never);
    expect(() => alertSvc.assertSafeWebhookUrl('http://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => alertSvc.assertSafeWebhookUrl('http://localhost:8080/hook')).toThrow();
    expect(() => alertSvc.assertSafeWebhookUrl('file:///etc/passwd')).toThrow();
    expect(() => alertSvc.assertSafeWebhookUrl('https://hooks.slack.com/services/T00/B00/XX')).not.toThrow();
  });

  it('sanitizes PII/tokens, splits <think> streams, and packs valid .tar.gz archives', async () => {
    const raw =
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456 user=ops@example.com ip=203.0.113.9 password=supersecret';
    const sanitized = sanitizeLogText(raw);
    expect(sanitized.maskedCount).toBeGreaterThanOrEqual(3);
    expect(sanitized.sanitizedText).not.toContain('supersecret');
    expect(sanitized.sanitizedText).not.toContain('ops@example.com');

    const compressed = compressLogContext('2026-12-01 01:00:00 [error] Boom\n2026-12-01 01:00:01 [error] Boom\n');
    expect(compressed.deduplicatedLines).toBe(1);

    const nl = heuristicNLToFilter('errors on table orders > 800ms in 4 hours');
    expect(nl).toMatchObject({
      level: 'ERROR',
      collectionName: 'orders',
      minDurationMs: 800,
      hours: 4,
    });

    let reasoning = '';
    let content = '';
    const splitter = createThinkStreamSplitter(
      (c) => {
        content += c;
      },
      (r) => {
        reasoning += r;
      },
    );
    splitter.pushText('<thi');
    splitter.pushText('nk>step 1</th');
    splitter.pushText('ink>Final answer');
    splitter.flush();
    expect(reasoning).toBe('step 1');
    expect(content).toBe('Final answer');

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dpm-tar-'));
    const sampleFile = path.join(tmpDir, 'sample.log');
    await fsp.writeFile(sampleFile, 'hello log archive\n', 'utf8');
    const gzStream = createTarGzStream([{ archivePath: 'datasources/ext/sample.log', fullPath: sampleFile }]);
    const chunks: Buffer[] = [];
    for await (const chunk of gzStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const unzipped = zlib.gunzipSync(Buffer.concat(chunks));
    expect(unzipped.toString('utf8')).toContain('hello log archive');
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it('records the thrown error status instead of the pending Koa 404 default', () => {
    expect(resolveAuditStatusCode(201, null)).toBe(201);
    expect(resolveAuditStatusCode(404, new Error('db constraint'))).toBe(500);
    expect(resolveAuditStatusCode(404, Object.assign(new Error('bad'), { status: 400 }))).toBe(400);
    expect(resolveAuditStatusCode(404, Object.assign(new Error('x'), { statusCode: 503 }))).toBe(503);
    expect(resolveAuditStatusCode(404, Object.assign(new Error('x'), { status: 200 }))).toBe(500);
  });

  it('shares the log reader pattern limits with external previews', () => {
    expect(isSafeRegexPattern('request-[0-9]+')).toBe(true);
    expect(isSafeRegexPattern('x'.repeat(201))).toBe(false);
  });

  it('tails appended log lines without dropping or splitting any line', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dpm-tail-'));
    const reader = new LogReaderService({} as never);
    reader.getLogBasePath = () => tmpDir;
    const file = path.join(tmpDir, 'app.log');
    try {
      await fsp.writeFile(file, 'a\nb\n');
      const first = await reader.tailLog({ fileName: 'app.log' });
      expect(first.lines).toEqual(['a', 'b']);

      await fsp.appendFile(file, 'c\nd\npart');
      const second = await reader.tailLog({ fileName: 'app.log', offsetBytes: first.newOffset });
      expect(second.lines).toEqual(['c', 'd']);

      await fsp.appendFile(file, 'ial\ne\n');
      const third = await reader.tailLog({ fileName: 'app.log', offsetBytes: second.newOffset });
      expect(third.lines).toEqual(['partial', 'e']);
      expect(third.hasMore).toBe(false);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
