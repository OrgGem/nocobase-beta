/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MockServer } from '@nocobase/test';
import {
  capPayload,
  matchesHeaderFilter,
  MAX_LOG_PAYLOAD_BYTES,
  pruneExpiredLogs,
  sanitizeHeadersForLog,
  writeRequestLog,
} from '../services/request-logger';
import { createTestApp, ensureTestPartner, loginAgent } from './helpers';

function extractRows(res: { body: unknown }): Record<string, unknown>[] {
  const body = res.body as { data?: unknown } | undefined;
  const data = body?.data;
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (data && typeof data === 'object' && Array.isArray((data as { rows?: unknown[] }).rows)) {
    return (data as { rows: Record<string, unknown>[] }).rows;
  }
  return [];
}

async function insertLog(app: MockServer, requestId: string, createdAt: Date) {
  await writeRequestLog(app.db, {
    requestId,
    status: 'ok',
    httpStatus: 200,
    startedAt: createdAt,
    finishedAt: createdAt,
    durationMs: 1,
  });
  // Sequelize strips createdAt from model.update() values, so backdate via the query interface.
  const model = app.db.getCollection('apiRequestLogs').model;
  const tableName = model.getTableName();
  await app.db.sequelize
    .getQueryInterface()
    .bulkUpdate(
      typeof tableName === 'string' ? tableName : tableName.tableName,
      { createdAt: createdAt.toISOString() },
      { requestId },
    );
}

describe('request-logger & apiRequestLogs:list metadata filters', () => {
  let app: MockServer;
  let agent: Awaited<ReturnType<typeof loginAgent>>;
  let partnerAId: number;
  let partnerBId: number;

  beforeAll(async () => {
    app = await createTestApp();
    agent = await loginAgent(app);
    partnerAId = await ensureTestPartner(app);
    const partnerB = await app.db.getRepository('apiPartners').create({
      values: { name: 'partner-b-lookup', enabled: true },
    });
    partnerBId = Number(partnerB.get('id'));
  }, 300000);

  afterAll(async () => {
    await app?.destroy();
  });

  it('writeRequestLog persists an entry with headers and searchable text', async () => {
    const reqHeaders = sanitizeHeadersForLog({
      'X-Correlation-Id': 'trace-alpha-001',
      'X-API-Key': 'apim_super_secret',
      Authorization: 'Bearer secret-jwt',
      'Content-Type': 'application/json',
    });
    const respHeaders = sanitizeHeadersForLog({
      'X-Upstream-Node': 'edge-vn-01',
      'Set-Cookie': 'sid=secret',
    });

    await writeRequestLog(app.db, {
      requestId: 'req-write-1',
      routeName: 'orders-inbound',
      direction: 'inbound',
      method: 'POST',
      path: '/api/apim/inbound/orders',
      partnerId: partnerAId,
      clientIp: '10.20.30.40',
      status: 'ok',
      httpStatus: 200,
      upstreamStatus: 200,
      attempt: 1,
      requestBytes: 10,
      responseBytes: 20,
      requestHeaders: reqHeaders,
      responseHeaders: respHeaders,
      startedAt: new Date(),
      finishedAt: new Date(),
      durationMs: 5,
    });
    const row = await app.db.getRepository('apiRequestLogs').findOne({ filter: { requestId: 'req-write-1' } });
    expect(row).toBeTruthy();
    expect(row?.get('routeName')).toBe('orders-inbound');
    expect(row?.get('durationMs')).toBe(5);
    const storedReq = row?.get('requestHeaders') as Record<string, string>;
    const storedResp = row?.get('responseHeaders') as Record<string, string>;
    expect(storedReq['x-correlation-id']).toBe('trace-alpha-001');
    expect(storedReq['x-api-key']).toBe('••••••••');
    expect(storedReq.authorization).toBe('••••••••');
    expect(storedResp['x-upstream-node']).toBe('edge-vn-01');
    expect(storedResp['set-cookie']).toBe('••••••••');
  });

  it('filters apiRequestLogs:list by headerName, headerValue, shorthand, routeName, direction, method, path, and partner', async () => {
    await writeRequestLog(app.db, {
      requestId: 'req-filter-a',
      routeName: 'payments-webhook',
      direction: 'inbound',
      method: 'PUT',
      path: '/api/apim/inbound/v2/payments',
      partnerId: partnerAId,
      clientIp: '192.168.1.10',
      status: 'ok',
      httpStatus: 201,
      requestHeaders: sanitizeHeadersForLog({
        'x-tenant-code': 'acme-vn',
        'x-other-header': 'beta-value',
      }),
      responseHeaders: sanitizeHeadersForLog({
        'x-backend-region': 'ap-southeast-1',
      }),
      startedAt: new Date(),
      finishedAt: new Date(),
      durationMs: 12,
    });

    await writeRequestLog(app.db, {
      requestId: 'req-filter-b',
      routeName: 'payments-sync-out',
      direction: 'outbound',
      method: 'GET',
      path: '/api/apim/outbound/payments-sync-out',
      partnerId: partnerBId,
      clientIp: '172.16.0.5',
      status: 'rejected',
      httpStatus: 403,
      requestHeaders: sanitizeHeadersForLog({
        'x-tenant-code': 'beta-value',
        'x-other-header': 'acme-vn',
      }),
      startedAt: new Date(),
      finishedAt: new Date(),
      durationMs: 3,
    });

    // 1. Exact headerName + headerValue pairing must NOT cross-match across separate headers.
    const pairRes = await agent.resource('apiRequestLogs').list({
      headerName: 'X-Tenant-Code',
      headerValue: 'acme',
    });
    expect(pairRes.status).toBe(200);
    const pairRows = extractRows(pairRes);
    expect(pairRows.map((r) => r.requestId)).toContain('req-filter-a');
    expect(pairRows.map((r) => r.requestId)).not.toContain('req-filter-b');
    // Internal search column must never leak to API responses.
    expect(pairRows[0].headersSearchText).toBeUndefined();

    // 2. Shorthand "Header-Name: value" inside headerValue alone.
    const shorthandRes = await agent.resource('apiRequestLogs').list({
      headerValue: 'x-backend-region: ap-southeast',
    });
    expect(shorthandRes.status).toBe(200);
    expect(extractRows(shorthandRes).map((r) => r.requestId)).toEqual(['req-filter-a']);

    // 3. Combined metadata filters: partnerId + direction + method + path ($includes) + httpStatus.
    const metaRes = await agent.resource('apiRequestLogs').list({
      filter: {
        partnerId: partnerBId,
        direction: 'outbound',
        method: 'GET',
        path: { $includes: 'payments-sync' },
        httpStatus: 403,
      },
    });
    expect(metaRes.status).toBe(200);
    const metaRows = extractRows(metaRes);
    expect(metaRows.map((r) => r.requestId)).toEqual(['req-filter-b']);
  });

  it('pruneExpiredLogs removes only rows older than the retention window', async () => {
    const now = Date.now();
    await insertLog(app, 'req-old', new Date(now - 40 * 24 * 60 * 60 * 1000)); // 40 days old
    await insertLog(app, 'req-new', new Date(now - 1 * 24 * 60 * 60 * 1000)); // 1 day old

    const removed = await pruneExpiredLogs(app.db, 30);
    expect(removed).toBeGreaterThanOrEqual(1);

    const repo = app.db.getRepository('apiRequestLogs');
    expect(await repo.findOne({ filter: { requestId: 'req-old' } })).toBeNull();
    expect(await repo.findOne({ filter: { requestId: 'req-new' } })).toBeTruthy();
  });
});

describe('sanitizeHeadersForLog & matchesHeaderFilter', () => {
  it('masks sensitive credential headers and preserves normal metadata headers', () => {
    const out = sanitizeHeadersForLog({
      Authorization: 'Bearer secret',
      'X-API-Key': 'apim_123',
      Cookie: 'a=b',
      'X-Partner-Id': 'p-42',
    });
    expect(out).toEqual({
      authorization: '••••••••',
      'x-api-key': '••••••••',
      cookie: '••••••••',
      'x-partner-id': 'p-42',
    });
  });

  it('matches literal colons (URLs) in header values as well as Name: Value shorthand', () => {
    const entry = {
      requestHeaders: { referer: 'https://portal.partner.example/orders', 'x-env': 'prod' },
      responseHeaders: { 'content-type': 'application/json; charset=utf-8' },
    };
    expect(matchesHeaderFilter(entry, '', 'https://portal.partner.example')).toBe(true);
    expect(matchesHeaderFilter(entry, 'referer', 'portal.partner')).toBe(true);
    expect(matchesHeaderFilter(entry, '', 'x-env: prod')).toBe(true);
    expect(matchesHeaderFilter(entry, 'x-env', 'staging')).toBe(false);
  });
});

describe('capPayload', () => {
  it('returns null for an empty buffer', () => {
    expect(capPayload(Buffer.alloc(0))).toBeNull();
  });

  it('returns base64 for a buffer within the limit', () => {
    const buf = Buffer.from('hello world');
    expect(capPayload(buf)).toBe(buf.toString('base64'));
  });

  it('returns null when the buffer exceeds MAX_LOG_PAYLOAD_BYTES', () => {
    const buf = Buffer.alloc(MAX_LOG_PAYLOAD_BYTES + 1);
    expect(capPayload(buf)).toBeNull();
  });

  it('returns base64 when the buffer is exactly at the limit', () => {
    const buf = Buffer.alloc(MAX_LOG_PAYLOAD_BYTES, 0x41);
    expect(capPayload(buf)).toBe(buf.toString('base64'));
  });
});
