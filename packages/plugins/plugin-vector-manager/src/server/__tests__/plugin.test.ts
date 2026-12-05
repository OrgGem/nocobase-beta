/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACL } from '@nocobase/acl';
import type { Context } from '@nocobase/actions';
import Database from '@nocobase/database';
import settingsCollection from '../collections/vector-manager-settings';
import logsCollection from '../collections/vector-manager-logs';
import configsCollection from '../collections/vector-manager-configs';
import auditsCollection from '../collections/vector-manager-audits';
import { ConnectionService } from '../connection';
import { createDatabaseConnectionStore } from '../store';
import PluginVectorManagerServer, { createHandlers, createIngestBodyMiddleware } from '../plugin';
import { VectorManagerError } from '../domain';

vi.mock('@nocobase/server', () => ({ Plugin: class {} }));

async function createTestDatabase() {
  const db = new Database({ dialect: 'sqlite', storage: ':memory:', logging: false });
  db.collection(settingsCollection);
  db.collection(logsCollection);
  db.collection(configsCollection);
  db.collection(auditsCollection);
  await db.sync();
  return db;
}

describe('Vector Manager ACL & action surface', () => {
  it('removes container control action, preserves read-only access for legacy control snippet, and isolates machine ingest', async () => {
    const acl = new ACL();
    let definedResource: { name: string; actions: Record<string, unknown> } | undefined;
    const allowSpy = vi.spyOn(acl, 'allow');

    const plugin = Object.create(PluginVectorManagerServer.prototype) as PluginVectorManagerServer;
    Object.assign(plugin, {
      t: (key: string) => key,
      app: {
        db: {} as Database,
        acl,
        use: vi.fn(),
        on: vi.fn(),
        resourcer: { options: { prefix: '/api' } },
        resourceManager: {
          define: vi.fn((def) => {
            definedResource = def;
          }),
          use: vi.fn(),
        },
      },
    });

    await plugin.load();

    expect(definedResource?.name).toBe('vectorManager');
    expect(definedResource?.actions).not.toHaveProperty('control');
    expect(definedResource?.actions).toHaveProperty('ingestLogs');
    expect(allowSpy).toHaveBeenCalledWith('vectorManager', 'ingestLogs', 'public');

    acl.define({ role: 'ordinary' });
    const viewer = acl.define({ role: 'viewer' });
    viewer.snippets.add('pm.plugin-vector-manager.view');
    const legacyOperator = acl.define({ role: 'operator' });
    legacyOperator.snippets.add('pm.plugin-vector-manager.control');
    const configurator = acl.define({ role: 'configurator' });
    configurator.snippets.add('pm.plugin-vector-manager.configure');

    for (const viewAction of ['overview', 'logs', 'audit']) {
      expect(acl.can({ role: 'ordinary', resource: 'vectorManager', action: viewAction })).toBeFalsy();
      expect(acl.can({ role: 'viewer', resource: 'vectorManager', action: viewAction })).toBeTruthy();
      expect(acl.can({ role: 'operator', resource: 'vectorManager', action: viewAction })).toBeTruthy();
      expect(acl.can({ role: 'configurator', resource: 'vectorManager', action: viewAction })).toBeTruthy();
    }

    expect(acl.can({ role: 'operator', resource: 'vectorManager', action: 'control' })).toBeFalsy();
    expect(acl.can({ role: 'configurator', resource: 'vectorManager', action: 'control' })).toBeFalsy();

    for (const configAction of [
      'connection',
      'testConnection',
      'saveConnection',
      'config',
      'validateConfig',
      'saveConfig',
      'restoreConfig',
      'exportConfig',
      'importHistory',
      'reconcileHistory',
    ]) {
      expect(acl.can({ role: 'ordinary', resource: 'vectorManager', action: configAction })).toBeFalsy();
      expect(acl.can({ role: 'viewer', resource: 'vectorManager', action: configAction })).toBeFalsy();
      expect(acl.can({ role: 'operator', resource: 'vectorManager', action: configAction })).toBeFalsy();
      expect(acl.can({ role: 'configurator', resource: 'vectorManager', action: configAction })).toBeTruthy();
    }
  });

  it('auto-creates the 4 NocoBase environmentVariables on plugin install and afterEnable', async () => {
    const db = await createTestDatabase();
    try {
      const createdVars = new Map<string, { type: string; value: string }>();
      const plugin = Object.create(PluginVectorManagerServer.prototype) as PluginVectorManagerServer;
      Object.assign(plugin, {
        db,
        t: (key: string) => key,
        app: {
          db: {
            getModel: (name: string) => db.getModel(name),
            getCollection: (name: string) => (name === 'environmentVariables' ? {} : db.getCollection(name)),
            getRepository: (name: string) => {
              if (name !== 'environmentVariables') return db.getRepository(name);
              return {
                collection: { existsInDb: async () => true },
                findOne: async ({ filter }: { filter?: { name?: string } }) => {
                  const found = createdVars.get(filter?.name || '');
                  return found ? { type: found.type, value: found.value } : null;
                },
                create: async ({ values }: { values: { name: string; type: string; value: string } }) => {
                  createdVars.set(values.name, { type: values.type, value: values.value });
                },
              };
            },
          },
          environment: {
            vars: {} as Record<string, string>,
            getVariables() {
              return this.vars;
            },
            setVariable(name: string, value: string) {
              this.vars[name] = value;
            },
          },
        },
      });

      await plugin.install();
      expect([...createdVars.keys()].sort()).toEqual([
        'VECTOR_API_URL',
        'VECTOR_INGEST_TOKEN',
        'VECTOR_METRICS_URL',
        'VECTOR_RETENTION_DAYS',
      ]);
      expect(createdVars.get('VECTOR_API_URL')).toEqual({ type: 'default', value: 'http://vector:8686/health' });
      expect(createdVars.get('VECTOR_METRICS_URL')).toEqual({ type: 'default', value: 'http://vector:9598/metrics' });
      expect(createdVars.get('VECTOR_RETENTION_DAYS')).toEqual({ type: 'default', value: '7' });
      const generatedToken = createdVars.get('VECTOR_INGEST_TOKEN');
      expect(generatedToken?.type).toBe('secret');
      expect(generatedToken?.value).toMatch(/^[a-f0-9]{64}$/);

      // Running afterEnable must keep the exact same generated token without overwriting
      await plugin.afterEnable();
      expect(createdVars.get('VECTOR_INGEST_TOKEN')?.value).toBe(generatedToken?.value);
    } finally {
      await db.close();
    }
  });
});

describe('Real HTTP middleware & NDJSON sink ingestion', () => {
  const openResources: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (openResources.length > 0) {
      const item = openResources.pop();
      if (item) await item.close();
    }
  });

  it('ingests NDJSON over real HTTP, rejects invalid tokens/encodings/batches/oversized bodies, and skips self-ingest loops', async () => {
    const db = await createTestDatabase();
    openResources.push({ close: () => db.close() });

    const ingestToken = 't'.repeat(64);
    const connection = new ConnectionService(createDatabaseConnectionStore(db), {
      VECTOR_INGEST_TOKEN: ingestToken,
      APP_KEY: 'k'.repeat(64),
    });
    const handlers = createHandlers({ connection, db, t: (k) => k });
    const rawMiddleware = createIngestBodyMiddleware('/api', (k) => k);

    let bodyParserInvoked = false;
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const ctx = {
        req,
        res,
        path: parsedUrl.pathname,
        method: req.method || 'GET',
        state: {},
        request: { body: undefined },
        action: { params: Object.fromEntries(parsedUrl.searchParams.entries()) },
        body: undefined as unknown,
        get(headerName: string) {
          const val = req.headers[headerName.toLowerCase()];
          return Array.isArray(val) ? val[0] || '' : val || '';
        },
        throw(status: number, message?: string) {
          throw new VectorManagerError(status, message || 'Error');
        },
      } as unknown as Context;

      try {
        await rawMiddleware(ctx, async () => {
          if (!(ctx as unknown as Record<string, unknown>).disableBodyParser) {
            bodyParserInvoked = true;
          }
          if (ctx.path === '/api/vectorManager:ingestLogs') {
            await handlers.ingestLogs(ctx, async () => undefined);
          } else if (ctx.path === '/api/vectorManager:logs') {
            await handlers.logs(ctx, async () => undefined);
          } else {
            throw new VectorManagerError(404, 'Not found');
          }
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ctx.body));
      } catch (error) {
        const status = error instanceof VectorManagerError ? error.status : 500;
        const message = error instanceof Error ? error.message : 'Error';
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: message }));
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    openResources.push({
      close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
    });

    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Wrong or user token rejected with 401
    const unauth = await fetch(`${baseUrl}/api/vectorManager:ingestLogs`, {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/x-ndjson' },
      body: JSON.stringify({ message: 'hello' }),
    });
    expect(unauth.status).toBe(401);
    expect(bodyParserInvoked).toBe(false);

    // 2. Non-identity Content-Encoding rejected with 415
    const compressed = await fetch(`${baseUrl}/api/vectorManager:ingestLogs`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ingestToken}`,
        'content-encoding': 'gzip',
        'content-type': 'application/x-ndjson',
      },
      body: 'raw',
    });
    expect(compressed.status).toBe(415);

    // 3. Batch > 100 events rejected with 400 before writing anything
    const tooManyLines = Array.from({ length: 101 }, (_, idx) => JSON.stringify({ message: `line-${idx}` })).join('\n');
    const overBatch = await fetch(`${baseUrl}/api/vectorManager:ingestLogs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ingestToken}`, 'content-type': 'application/x-ndjson' },
      body: tooManyLines,
    });
    expect(overBatch.status).toBe(400);

    // 4. Oversized body (> 1 MiB) rejected with 413
    const hugeBody = 'x'.repeat(1024 * 1024 + 64);
    const overBytes = await fetch(`${baseUrl}/api/vectorManager:ingestLogs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ingestToken}`, 'content-type': 'application/x-ndjson' },
      body: hugeBody,
    });
    expect(overBytes.status).toBe(413);

    // 5. Malformed 2nd line in NDJSON rejects entire batch atomically (zero partial writes)
    const malformedBatch = `${JSON.stringify({ message: 'should-not-persist' })}\n{broken-json`;
    const badJson = await fetch(`${baseUrl}/api/vectorManager:ingestLogs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ingestToken}`, 'content-type': 'application/x-ndjson' },
      body: malformedBatch,
    });
    expect(badJson.status).toBe(400);
    expect(await db.getModel('vectorManagerLogs').count()).toBe(0);

    // 6. Valid NDJSON batch with secret redaction + self-ingest loop line ignored
    const nowIso = new Date().toISOString();
    const validNdjson = [
      JSON.stringify({
        event_id: 'a'.repeat(64),
        timestamp: nowIso,
        service: 'app1',
        level: 'error',
        message: 'db failed password=super-secret-value',
      }),
      JSON.stringify({
        timestamp: nowIso,
        message: JSON.stringify({
          level: 'info',
          module: 'vectorManager',
          submodule: 'ingestLogs',
          message: 'request POST /api/vectorManager:ingestLogs',
        }),
      }),
    ].join('\n');

    const accepted = await fetch(`${baseUrl}/api/vectorManager:ingestLogs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ingestToken}`, 'content-type': 'application/x-ndjson' },
      body: validNdjson,
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ accepted: 2, inserted: 1 });

    const logsResp = await fetch(`${baseUrl}/api/vectorManager:logs?service=app1&level=error`);
    expect(logsResp.status).toBe(200);
    const logsData = (await logsResp.json()) as { rows: Array<{ message: string }> };
    expect(logsData.rows).toHaveLength(1);
    expect(logsData.rows[0].message).toContain('[REDACTED]');
    expect(logsData.rows[0].message).not.toContain('super-secret-value');
  });
});
