/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDocument } from 'yaml';
import type { Context } from '@nocobase/actions';
import Database from '@nocobase/database';
import connectionsCollection from '../collections/vector-manager-connections';
import settingsCollection from '../collections/vector-manager-settings';
import logsCollection from '../collections/vector-manager-logs';
import configsCollection from '../collections/vector-manager-configs';
import auditsCollection from '../collections/vector-manager-audits';
import { createDefaultPipelineSpec, createS3SinkPreset } from '../../shared/pipeline';
import { ConnectionService } from '../connection';
import { compileAndValidatePipeline, VectorManagerError } from '../domain';
import MultiConnectionPipelineMigration from '../migrations/20261209000000-multi-connection-pipeline';
import { createHandlers } from '../plugin';
import {
  cloneConfigVersion,
  createDatabaseConnectionStore,
  getConfigurationState,
  publishConfigVersion,
  runRetentionCleanup,
  saveConfigVersion,
} from '../store';

vi.mock('@nocobase/server', () => ({
  Plugin: class {},
  Migration: class {
    db: Database;
    sequelize: Database['sequelize'];
    queryInterface: ReturnType<Database['sequelize']['getQueryInterface']>;
    constructor(ctx: { db: Database }) {
      this.db = ctx.db;
      this.sequelize = ctx.db.sequelize;
      this.queryInterface = ctx.db.sequelize.getQueryInterface();
    }
  },
}));

async function setupMultiAgentDb() {
  const db = new Database({ dialect: 'sqlite', storage: ':memory:', logging: false });
  db.collection(connectionsCollection);
  db.collection(settingsCollection);
  db.collection(logsCollection);
  db.collection(configsCollection);
  db.collection(auditsCollection);
  await db.sync();
  return db;
}

function mockContext(options: {
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  params?: Record<string, unknown>;
  rawBody?: string;
}) {
  const responseHeaders: Record<string, string> = {};
  const lowerHeaders = Object.fromEntries(Object.entries(options.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const ctx = {
    method: options.method,
    headers: lowerHeaders,
    req: { headers: lowerHeaders },
    state: options.rawBody !== undefined ? { vectorIngestRawBody: options.rawBody } : {},
    action: { params: options.params || {} },
    status: 200,
    body: undefined as unknown,
    withoutDataWrapping: false,
    responseHeaders,
    get(name: string) {
      return lowerHeaders[name.toLowerCase()] || '';
    },
    set(name: string, value: string) {
      responseHeaders[name.toLowerCase()] = value;
    },
    throw(status: number, message?: string) {
      throw new VectorManagerError(status, message || 'Error');
    },
  };
  return ctx as unknown as Context & { responseHeaders: Record<string, string>; status: number; body: unknown };
}

describe('Multi-environment Vector agents, 1:1 pipeline builder & ETag config sync', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('compiles visual pipeline spec (sources, app/level/text/regex VRL filters, S3 & NocoBase sinks) 1:1 to Vector YAML and blocks literal secrets', () => {
    const spec = createDefaultPipelineSpec({
      nocobaseIngestUri: 'http://nginx/api/vectorManager:ingestLogs?connectionId=prod-app-01',
    });
    spec.sources.push({
      id: 'docker_apps',
      enabled: true,
      type: 'docker_logs',
      dockerHost: 'unix:///var/run/docker.sock',
      includeLabels: ['com.docker.compose.project=app-x'],
      excludeContainers: ['nocobase-vector'],
    });
    spec.filters.push({
      id: 'critical_app_x',
      name: 'App X Errors Only',
      enabled: true,
      sourceIds: ['docker_apps'],
      appsInclude: ['app-x'],
      levels: ['warn', 'error', 'fatal'],
      textContains: 'payment',
      regexExclude: 'GET /(health|metrics)',
    });

    // Route only critical_app_x to NocoBase DB, while archiving 100% of normalized logs to S3 every 5 minutes
    spec.sinks[0].inputs = ['critical_app_x'];
    const s3Sink = createS3SinkPreset('production');
    s3Sink.bucket = 'corp-audit-logs';
    s3Sink.endpoint = 'http://minio:9000';
    s3Sink.forcePathStyle = true;
    s3Sink.batchTimeoutSecs = 300;
    spec.sinks.push(s3Sink);

    const compiled = compileAndValidatePipeline(spec);
    const parsedDoc = parseDocument(compiled.yaml).toJSON() as {
      transforms: Record<string, { condition?: string }>;
      sinks: Record<string, Record<string, unknown>>;
    };
    expect(compiled.yaml).toContain('docker_apps:');
    expect(compiled.yaml).toContain('type: docker_logs');
    expect(parsedDoc.transforms.critical_app_x.condition).toContain('includes(["app-x"], string(.service) ?? "")');
    expect(parsedDoc.transforms.critical_app_x.condition).toContain(
      '!match(string(.message) ?? "", r\'GET /(health|metrics)\')',
    );
    expect(compiled.yaml).toContain('s3_archive:');
    expect(compiled.yaml).toContain('type: aws_s3');
    expect(compiled.yaml).toContain('bucket: corp-audit-logs');
    expect(compiled.yaml).toContain('force_path_style: true');
    expect(compiled.yaml).toContain('timeout_secs: 300');
    expect(compiled.yaml).toContain('access_key_id: "${AWS_ACCESS_KEY_ID}"');

    // Literal plain-text S3 secret must be rejected
    const badSpec = structuredClone(spec);
    badSpec.sinks[1].secretKeyRef = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    expect(() => compileAndValidatePipeline(badSpec)).toThrow(/SECRET\[\.\.\.\]|ENV_VAR/);
  });

  it('isolates multiple Vector agents across environments, routes ingestion by agent token, serves ETag config pulls, and tracks heartbeats', async () => {
    const db = await setupMultiAgentDb();
    cleanups.push(() => db.close());

    const store = createDatabaseConnectionStore(db);
    const connection = new ConnectionService(
      store,
      { APP_KEY: 'k'.repeat(64) },
      vi.fn(async () => new Response('{"ok":true}', { status: 200 })) as unknown as typeof fetch,
    );
    const handlers = createHandlers({ connection, db, t: (k) => k });

    const prodToken = 'p'.repeat(64);
    const stagingToken = 's'.repeat(64);

    await connection.save(
      {
        connectionId: 'prod-app-01',
        name: 'Prod App 01',
        environment: 'production',
        mode: 'direct',
        apiUrl: 'http://10.0.0.11:8686/health',
        metricsUrl: 'http://10.0.0.11:9598/metrics',
        ingestToken: prodToken,
        retentionDays: 14,
        revision: 0,
      },
      '1',
    );

    // Outbound-only remote agent behind NAT requires no apiUrl/metricsUrl
    await connection.save(
      {
        connectionId: 'staging-app-x',
        name: 'Staging App X',
        environment: 'staging',
        mode: 'outbound',
        ingestToken: stagingToken,
        retentionDays: 2,
        revision: 0,
      },
      '1',
    );

    await expect(connection.deleteConnection({ connectionId: 'default' }, '1')).rejects.toMatchObject({ status: 400 });

    // Ingest logs using each agent's own Bearer token (without even needing a query param)
    const nowIso = new Date().toISOString();
    const prodIngestCtx = mockContext({
      method: 'POST',
      headers: { authorization: `Bearer ${prodToken}` },
      rawBody: JSON.stringify({
        event_id: '1'.repeat(64),
        timestamp: nowIso,
        service: 'orders',
        level: 'error',
        message: 'prod db timeout',
      }),
    });
    await handlers.ingestLogs(prodIngestCtx, async () => undefined);
    expect(prodIngestCtx.body).toEqual({ accepted: 1, inserted: 1 });

    const stagingIngestCtx = mockContext({
      method: 'POST',
      headers: { authorization: `Bearer ${stagingToken}` },
      rawBody: JSON.stringify({
        event_id: '2'.repeat(64),
        timestamp: nowIso,
        service: 'app-x',
        level: 'info',
        message: 'staging boot ok',
      }),
    });
    await handlers.ingestLogs(stagingIngestCtx, async () => undefined);
    expect(stagingIngestCtx.body).toEqual({ accepted: 1, inserted: 1 });

    // Filter logs by environment and connectionId
    const stagingLogsCtx = mockContext({ method: 'GET', params: { environment: 'staging' } });
    await handlers.logs(stagingLogsCtx, async () => undefined);
    const stagingLogs = stagingLogsCtx.body as {
      rows: Array<{ connection_id: string; environment: string; service: string }>;
    };
    expect(stagingLogs.rows).toHaveLength(1);
    expect(stagingLogs.rows[0]).toMatchObject({
      connection_id: 'staging-app-x',
      environment: 'staging',
      service: 'app-x',
    });

    // Save & publish Visual Pipeline for `prod-app-01`, then clone to `staging-app-x` (each gets independent revision r1!)
    const prodSpec = createDefaultPipelineSpec();
    prodSpec.sinks.push(createS3SinkPreset('production'));
    const savedProd = await saveConfigVersion(
      db,
      {
        connectionId: 'prod-app-01',
        configMode: 'builder',
        pipelineSpec: prodSpec,
        publish: true,
        expectedRevision: 0,
      },
      '1',
    );
    expect(savedProd).toMatchObject({
      connectionId: 'prod-app-01',
      revision: 1,
      status: 'published',
      configMode: 'builder',
    });

    const clonedStaging = await cloneConfigVersion(
      db,
      {
        sourceConnectionId: 'prod-app-01',
        targetConnectionId: 'staging-app-x',
        publish: false,
        expectedRevision: 0,
      },
      '1',
    );
    expect(clonedStaging).toMatchObject({
      connectionId: 'staging-app-x',
      revision: 1,
      status: 'saved',
      configMode: 'builder',
    });

    // Un-published agent receives 404 on agentConfig pull, while published agent gets 200 YAML + 304 on matching ETag
    const unpublishedPull = mockContext({
      method: 'GET',
      headers: { authorization: `Bearer ${stagingToken}` },
    });
    await expect(handlers.agentConfig(unpublishedPull, async () => undefined)).rejects.toMatchObject({ status: 404 });

    await publishConfigVersion(db, { connectionId: 'staging-app-x', revision: 1 }, '1');

    const firstPull = mockContext({
      method: 'GET',
      headers: { authorization: `Bearer ${prodToken}` },
    });
    await handlers.agentConfig(firstPull, async () => undefined);
    expect(firstPull.status).toBe(200);
    expect(firstPull.withoutDataWrapping).toBe(true);
    expect(String(firstPull.body)).toContain('type: aws_s3');
    const etag = firstPull.responseHeaders['etag'];
    expect(etag).toBe(`"${savedProd.hash}"`);

    const cachedPull = mockContext({
      method: 'GET',
      headers: { authorization: `Bearer ${prodToken}`, 'if-none-match': etag },
    });
    await handlers.agentConfig(cachedPull, async () => undefined);
    expect(cachedPull.status).toBe(304);
    expect(cachedPull.body).toBe('');

    // Agent heartbeat transitions syncStatus from `pending` -> `synced` (and `failed` when reload error reported)
    const hbOk = mockContext({
      method: 'POST',
      headers: { authorization: `Bearer ${stagingToken}` },
      params: { values: { activeHash: clonedStaging.hash, vectorVersion: '0.63.0', status: 'applied' } },
    });
    await handlers.agentHeartbeat(hbOk, async () => undefined);
    const stagingState = await connection.describe('/api', 'staging-app-x');
    expect(stagingState.syncStatus).toBe('synced');
    expect(stagingState.reportedVectorVersion).toBe('0.63.0');
    const outboundProbe = await connection.probeCurrent('staging-app-x');
    expect(outboundProbe.probe.vectorHealthy).toBe(true);

    const hbFail = mockContext({
      method: 'POST',
      headers: { authorization: `Bearer ${stagingToken}` },
      params: {
        values: { activeHash: '0'.repeat(64), status: 'failed', error: 'Permission denied on /var/log/secret.log' },
      },
    });
    await handlers.agentHeartbeat(hbFail, async () => undefined);
    const failedState = await connection.describe('/api', 'staging-app-x');
    expect(failedState.syncStatus).toBe('failed');
    expect(failedState.lastSyncError).toContain('Permission denied');

    // Per-connection retention cleanup: staging (2 days) cleans 3-day-old log while prod (14 days) keeps 3-day-old log!
    const threeDaysAgo = new Date(Date.now() - 3 * 86400000);
    await db.getModel('vectorManagerLogs').bulkCreate([
      {
        connectionId: 'staging-app-x',
        environment: 'staging',
        eventId: 'a'.repeat(64),
        timestamp: threeDaysAgo,
        receivedAt: threeDaysAgo,
        container: 'c1',
        service: 'app-x',
        level: 'info',
        stream: 'stdout',
        message: 'old staging log',
        metadata: {},
      },
      {
        connectionId: 'prod-app-01',
        environment: 'production',
        eventId: 'b'.repeat(64),
        timestamp: threeDaysAgo,
        receivedAt: threeDaysAgo,
        container: 'c2',
        service: 'orders',
        level: 'info',
        stream: 'stdout',
        message: 'retained prod log',
        metadata: {},
      },
    ]);

    const deleted = await runRetentionCleanup(db, 7, new Date());
    expect(deleted).toBe(1);
    expect(
      await db
        .getModel('vectorManagerLogs')
        .count({ where: { connectionId: 'staging-app-x', eventId: 'a'.repeat(64) } }),
    ).toBe(0);
    expect(
      await db.getModel('vectorManagerLogs').count({ where: { connectionId: 'prod-app-01', eventId: 'b'.repeat(64) } }),
    ).toBe(1);

    const cfgLoaded = await getConfigurationState(db, { connectionId: 'prod-app-01' });
    expect(cfgLoaded.configMode).toBe('builder');
    expect(cfgLoaded.pipelineSpec?.sinks).toHaveLength(2);
  });

  it('migrates legacy 0.3.2 main connection row to default connection idempotently via afterSync migration', async () => {
    const db = await setupMultiAgentDb();
    cleanups.push(() => db.close());

    await db.getModel('vectorManagerSettings').create({
      id: 'main',
      apiUrl: 'http://vector:8686/health',
      metricsUrl: 'http://vector:9598/metrics',
      retentionDays: 10,
      revision: 3,
      updatedBy: '1',
    });

    const migration = new MultiConnectionPipelineMigration({ db } as never);
    expect(migration.on).toBe('afterSync');
    await migration.up();
    await migration.up();

    const migratedDefault = await db.getModel('vectorManagerConnections').findByPk('default', { raw: true });
    expect(migratedDefault).toMatchObject({
      id: 'default',
      environment: 'production',
      apiUrl: 'http://vector:8686/health',
      metricsUrl: 'http://vector:9598/metrics',
      retentionDays: 10,
      revision: 3,
    });
  });
});
