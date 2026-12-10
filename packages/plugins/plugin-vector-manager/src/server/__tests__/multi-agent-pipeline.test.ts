/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDocument } from 'yaml';
import type { Context } from '@nocobase/actions';
import Database from '@nocobase/database';
import connectionsCollection from '../collections/vector-manager-connections';
import settingsCollection from '../collections/vector-manager-settings';
import logsCollection from '../collections/vector-manager-logs';
import configsCollection from '../collections/vector-manager-configs';
import auditsCollection from '../collections/vector-manager-audits';
import {
  compilePipelineSpecToYaml,
  createDefaultPipelineSpec,
  createS3SinkPreset,
  parseYamlToPipelineSpec,
} from '../../shared/pipeline';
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

  it('reverse-maps arbitrary Raw Vector YAML (docker_logs, file, journald, VRL filters, custom VRL, S3/Loki/ES/Webhook & extra blocks) into PipelineSpec without losing existing config', async () => {
    const dockerTemplatePath = path.resolve(
      __dirname,
      '../../../../../../docker/production-ha/vector/vector.direct.docker.yaml',
    );
    const dockerRawYaml = fs.readFileSync(dockerTemplatePath, 'utf8');
    const dockerSpec = parseYamlToPipelineSpec(dockerRawYaml);
    expect(dockerSpec.sources).toHaveLength(1);
    expect(dockerSpec.sources[0]).toMatchObject({
      id: 'docker',
      type: 'docker_logs',
      dockerHost: 'unix:///var/run/docker.sock',
      includeLabels: ['com.docker.compose.project=nocobase-portal'],
    });
    expect(dockerSpec.sinks[0]).toMatchObject({
      id: 'nocobase_http',
      type: 'nocobase_http',
      uri: 'http://nginx/api/vectorManager:ingestLogs',
      batchTimeoutSecs: 1,
    });
    expect(dockerSpec.customRemapVrl).toBeUndefined();

    const complexRawYaml = `
timezone: Asia/Ho_Chi_Minh
data_dir: /data/vector-agent

secret:
  local:
    type: directory
    path: /etc/vector/secrets
    remove_trailing_whitespace: true
  vault_kv:
    type: exec
    command: ["/usr/local/bin/fetch-secrets"]

api:
  enabled: true
  address: 127.0.0.1:8686

sources:
  app_files:
    type: file
    include:
      - /var/log/app-x/*.log
    exclude:
      - /var/log/app-x/*.gz
    read_from: beginning
    ignore_older_secs: 600
    multiline:
      start_pattern: "^\\\\d{4}-\\\\d{2}-\\\\d{2}"
      mode: halt_before
      condition_pattern: "^\\\\d{4}-\\\\d{2}-\\\\d{2}"
      timeout_ms: 1000
  docker_prod:
    type: docker_logs
    docker_host: unix:///var/run/docker.sock
    include_labels:
      - com.docker.compose.service=payment-api
    exclude_containers:
      - vector-agent
  sys_journal:
    type: journald
    include_units:
      - nginx.service
    current_boot_only: true
  syslog_udp:
    type: syslog
    address: 0.0.0.0:5140
    mode: udp

transforms:
  app_files_tag:
    type: remap
    inputs: [app_files]
    source: |
      .vector_source_id = "app_files"
      if is_null(.service) { .service = "app-x" }
  log_envelope:
    type: remap
    inputs: [app_files_tag, docker_prod, sys_journal]
    source: |
      .event_id = sha2(encode_json([.file, .container_id, .host, .timestamp, .stream, .message]))
      .message = truncate(string!(.message), limit: 32768)
      .cluster = "vn-prod-01"
  payment_errors:
    type: filter
    inputs: [log_envelope]
    condition: |
      includes(["docker_prod"], string(.vector_source_id) ?? "") && includes(["payment-api", "app-x"], string(.service) ?? "") && !includes(["health-bot"], string(.service) ?? "") && includes(["error", "fatal"], downcase(string(.level) ?? "unknown")) && contains(string(.message) ?? "", "timeout", case_sensitive: false) && !contains(string(.message) ?? "", "ignore-me", case_sensitive: false) && match(string(.message) ?? "", r'status=5\\d{2}') && !match(string(.message) ?? "", r'GET /health') && exists(.trace_id)
  custom_enricher:
    type: remap
    inputs: [syslog_udp]
    source: '.datacenter = "dc1"'

sinks:
  nocobase_custom:
    type: http
    inputs: [payment_errors]
    uri: http://10.10.0.5:13000/api/vectorManager:ingestLogs?connectionId=prod-01
    method: post
    auth:
      strategy: bearer
      token: SECRET[local.vector_ingest]
    batch:
      max_events: 50
      max_bytes: 131072
      timeout_secs: 3
    buffer:
      type: disk
      max_size: 268435456
      when_full: block
  s3_cold:
    type: aws_s3
    inputs: [log_envelope]
    bucket: prod-archive-vn
    region: ap-southeast-1
    endpoint: https://minio.internal:9000
    force_path_style: true
    key_prefix: "archive/dt=%Y-%m-%d/"
    compression: zstd
    storage_class: STANDARD_IA
    batch:
      max_bytes: 20971520
      timeout_secs: 900
    auth:
      access_key_id: "\${AWS_ACCESS_KEY_ID}"
      secret_access_key: "\${AWS_SECRET_ACCESS_KEY}"
    buffer:
      type: memory
      max_events: 8000
      when_full: block
  loki_hot:
    type: loki
    inputs: [log_envelope]
    endpoint: http://loki.internal:3100
    compression: snappy
    labels:
      service: "{{ service }}"
      cluster: vn-prod-01
    batch:
      max_bytes: 1048576
      timeout_secs: 5
  es_audit:
    type: elasticsearch
    inputs: [payment_errors]
    endpoints:
      - http://es1.internal:9200
    bulk:
      index: audit-logs-%Y.%m.%d
    auth:
      strategy: basic
      user: "\${ES_USER}"
      password: "\${ES_PASSWORD}"
    batch:
      max_bytes: 5242880
      timeout_secs: 10
  alert_hook:
    type: http
    inputs: [payment_errors]
    uri: https://hooks.internal/alerts
    compression: gzip
    batch:
      max_events: 20
      timeout_secs: 15
  stdout_debug:
    type: console
    inputs: [custom_enricher]
    encoding:
      codec: json
`;

    const mapped = parseYamlToPipelineSpec(complexRawYaml);
    expect(mapped.dataDir).toBe('/data/vector-agent');
    expect(mapped.secretDir).toBe('/etc/vector/secrets');
    expect(mapped.api).toEqual({ enabled: true, address: '127.0.0.1:8686' });
    expect(mapped.prometheus.enabled).toBe(false);
    expect(mapped.customRemapVrl).toBe('.cluster = "vn-prod-01"');
    expect(mapped.extraTopLevel).toEqual({ timezone: 'Asia/Ho_Chi_Minh' });
    expect(mapped.extraSecrets).toHaveProperty('vault_kv');
    expect(mapped.extraSources).toHaveProperty('syslog_udp');
    expect(mapped.extraTransforms).toHaveProperty('custom_enricher');
    expect(mapped.extraSinks).toHaveProperty('stdout_debug');

    expect(mapped.sources).toHaveLength(3);
    expect(mapped.sources[0]).toMatchObject({
      id: 'app_files',
      type: 'file',
      defaultService: 'app-x',
      readFrom: 'beginning',
      include: ['/var/log/app-x/*.log'],
      exclude: ['/var/log/app-x/*.gz'],
      extraConfig: { ignore_older_secs: 600 },
    });
    expect(mapped.filters).toHaveLength(1);
    expect(mapped.filters[0]).toMatchObject({
      id: 'payment_errors',
      sourceIds: ['docker_prod'],
      appsInclude: ['payment-api', 'app-x'],
      appsExclude: ['health-bot'],
      levels: ['error', 'fatal'],
      textContains: 'timeout',
      textNotContains: 'ignore-me',
      regexMatch: 'status=5\\d{2}',
      regexExclude: 'GET /health',
      customVrlCondition: 'exists(.trace_id)',
    });
    expect(mapped.sinks).toHaveLength(5);

    const recompiled = compilePipelineSpecToYaml(mapped);
    const recompiledDoc = parseDocument(recompiled).toJSON() as Record<string, unknown>;
    expect(recompiledDoc.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(recompiled).toContain('vault_kv:');
    expect(recompiled).toContain('syslog_udp:');
    expect(recompiled).toContain('custom_enricher:');
    expect(recompiled).toContain('stdout_debug:');
    expect(recompiled).toContain('ignore_older_secs: 600');
    expect(recompiled).toContain('storage_class: STANDARD_IA');
    expect(recompiled).toContain('.cluster = "vn-prod-01"');
    expect(recompiled).toContain('exists(.trace_id)');

    // Second pass round-trip must remain structurally stable
    const secondPass = parseYamlToPipelineSpec(recompiled);
    expect(secondPass.sources.map((s) => s.id)).toEqual(['app_files', 'docker_prod', 'sys_journal']);
    expect(secondPass.filters[0]).toMatchObject(mapped.filters[0]);
    expect(secondPass.sinks.map((s) => s.id)).toEqual([
      'nocobase_custom',
      's3_cold',
      'loki_hot',
      'es_audit',
      'alert_hook',
    ]);

    // Store pre-populates reverse-mapped pipelineSpec when loading a saved `raw` revision
    const db = await setupMultiAgentDb();
    cleanups.push(() => db.close());
    await saveConfigVersion(
      db,
      { connectionId: 'default', configMode: 'raw', yaml: dockerRawYaml, expectedRevision: 0 },
      '1',
    );
    const rawState = await getConfigurationState(db, { connectionId: 'default' });
    expect(rawState.configMode).toBe('raw');
    expect(rawState.pipelineSpec?.sources[0]).toMatchObject({ id: 'docker', type: 'docker_logs' });

    // Rejects broken or non-Vector YAML cleanly without silent overwrite
    expect(() => parseYamlToPipelineSpec('broken: [')).toThrow();
    expect(() => parseYamlToPipelineSpec('just a string')).toThrow();
  });
});
