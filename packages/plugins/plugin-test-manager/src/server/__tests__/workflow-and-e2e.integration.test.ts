/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DataSource } from '@nocobase/data-source-manager';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { Sequelize } from 'sequelize';
import {
  EXTERNAL_POSTGRES_TYPE,
  MANAGED_WORKFLOW_KEY,
  PORTAINER_INSTANCES_COLLECTION,
  PORTAINER_PIPELINE_RUNS_COLLECTION,
  SECRET_MASK,
  TEST_CASES_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_RESOURCE,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANTS_COLLECTION,
  WORKFLOW_STAGE_INSTRUCTIONS,
} from '../../shared/constants';
import PluginTestManagerServer from '../plugin';

class StubExternalPostgresDataSource extends DataSource {
  static async testConnection() {
    return true;
  }

  createCollectionManager() {
    return {
      sync: async () => undefined,
      setDataSource: () => undefined,
      getCollections: () => [],
      registerFieldTypes: () => undefined,
      registerFieldInterfaces: () => undefined,
      registerCollectionTemplates: () => undefined,
      registerModels: () => undefined,
      registerRepositories: () => undefined,
    } as never;
  }

  async load() {
    return undefined;
  }
}

async function waitForCondition(predicate: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 80);
    });
  }
  throw new Error('Timed out waiting for async workflow condition');
}

async function waitForRunSettled(targetApp: MockServer, runId: number): Promise<void> {
  await waitForCondition(async () => {
    const r = await targetApp.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: runId });
    if (r?.get('stage') !== 'completed') return false;
    const pendingExecs = await targetApp.db.getRepository('executions').count({
      filter: { status: 0 },
    });
    return pendingExecs === 0;
  });
}

describe('plugin-test-manager governance & connector integration (v0.3.0)', () => {
  let app: MockServer;
  let tenantSqliteDb: Sequelize;
  let mockHttpServer: http.Server;
  let mockBaseUrl = '';
  let portainerRedeployCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  let outboundWebhookCalls: Array<{ headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> = [];

  beforeAll(async () => {
    mockHttpServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const url = req.url || '/';

        if (url === '/hooks/external-runner' && req.method === 'POST') {
          outboundWebhookCalls.push({
            headers: req.headers,
            body: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {},
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ accepted: true }));
          return;
        }

        if (url === '/api/stacks/77' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Name: 'qa-playwright-runner', Env: [{ name: 'CI', value: '1' }] }));
          return;
        }

        if (url === '/api/stacks/77/file' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ StackFileContent: 'services:\n  pw:\n    image: mcr.microsoft.com/playwright' }));
          return;
        }

        if (url.startsWith('/api/stacks/77?endpointId=3') && req.method === 'PUT') {
          portainerRedeployCalls.push({
            url,
            body: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {},
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 77, Name: 'qa-playwright-runner' }));
          return;
        }

        if (url.startsWith('/api/endpoints/3/docker/containers/json')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([{ Id: 'cnt_pw_1', State: 'exited', Status: 'Exited (0) 1 second ago' }]));
          return;
        }

        res.writeHead(404);
        res.end('Not Found');
      });
    });

    await new Promise<void>((resolve) => {
      mockHttpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockHttpServer.address() as AddressInfo;
    mockBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      mockHttpServer.close(() => resolve());
    });
  });

  beforeEach(async () => {
    portainerRedeployCalls = [];
    outboundWebhookCalls = [];
    tenantSqliteDb = new Sequelize('sqlite::memory:', { logging: false });

    app = await getApp({
      acl: true,
      skipSupervisor: true,
      plugins: ['error-handler', [PluginTestManagerServer, { name: 'plugin-test-manager' }]],
    });

    app.dataSourceManager.factory.register(EXTERNAL_POSTGRES_TYPE, StubExternalPostgresDataSource);

    if (!app.db.hasCollection(PORTAINER_INSTANCES_COLLECTION)) {
      app.db.collection({
        name: PORTAINER_INSTANCES_COLLECTION,
        fields: [
          { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
          { name: 'name', type: 'string' },
          { name: 'baseUrl', type: 'string' },
          { name: 'apiKey', type: 'string' },
          { name: 'enabled', type: 'boolean' },
          { name: 'isDefault', type: 'boolean' },
        ],
      });
    }
    if (!app.db.hasCollection(PORTAINER_PIPELINE_RUNS_COLLECTION)) {
      app.db.collection({
        name: PORTAINER_PIPELINE_RUNS_COLLECTION,
        fields: [
          { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
          { name: 'pipelineId', type: 'bigInt' },
          { name: 'branch', type: 'string' },
          { name: 'commitSha', type: 'string' },
          { name: 'commitMessage', type: 'text' },
          { name: 'state', type: 'string' },
          { name: 'currentStage', type: 'string' },
          { name: 'deployEnabled', type: 'boolean' },
          { name: 'buildResult', type: 'json' },
          { name: 'deployResult', type: 'json' },
        ],
      });
    }

    await app.db.sync();
    await app.emitAsync('afterStart', app);

    const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
    plugin.tenantSchemaService.setCustomSequelizeResolver(async () => ({
      dialect: 'sqlite',
      sequelize: tenantSqliteDb,
      ownConnection: false,
    }));
  });

  afterEach(async () => {
    await app?.destroy();
    await tenantSqliteDb?.close();
  });

  it('previews smoke suites, rejects an empty or outdated scope and dispatches exactly the previewed cases', async () => {
    const service = (app.pm.get('plugin-test-manager') as PluginTestManagerServer).workflowService;
    const rootUser = await app.db.getRepository('users').findOne();
    const agent = app.agent();
    if (rootUser) await agent.login(rootUser);
    const tenant = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
      values: { key: 'scope', name: 'Scope', enabled: true, postgresSchema: 'qa_scope', schemaInitialized: true },
    });
    const tenantId = Number(tenant.get('id'));
    const manager = agent.resource(TEST_MANAGER_RESOURCE);
    const values = { tenantId, smokeOnly: true };
    const addSuite = async (key: string, smoke: boolean) => {
      const suite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key,
          name: key,
          tags: smoke ? ['smoke'] : [],
          kind: 'api',
          enabled: true,
          runnerMode: 'webhook_ingest',
        },
      });
      const tc = await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: { tenantId, suiteId: suite.get('id'), code: key, title: key, enabled: true },
      });
      return Number(tc.get('id'));
    };

    await addSuite('unrelated', false);
    expect((await manager.previewRun({ values })).body.data).toMatchObject({ suiteCount: 0, caseCount: 0, suites: [] });
    expect((await manager.triggerRun({ values })).status).toBe(400);
    const first = await addSuite('smoke_a', true);
    const one = (await manager.previewRun({ values })).body.data;
    expect(one).toMatchObject({ suiteCount: 1, caseCount: 1, suites: [{ key: 'smoke_a', caseCount: 1 }] });
    const second = await addSuite('smoke_b', true);
    expect((await manager.triggerRun({ values: { ...values, scopeDigest: one.scopeDigest } })).status).toBe(409);
    expect(await app.db.getRepository(TEST_RUNS_COLLECTION).count({ filter: { tenantId } })).toBe(0);

    const both = (await manager.previewRun({ values })).body.data;
    expect(both).toMatchObject({ suiteCount: 2, caseCount: 2 });
    expect(both.caseIds).toBeUndefined();
    const run = await manager.triggerRun({ values: { ...values, scopeDigest: both.scopeDigest } });
    expect(run.status).toBe(200);
    const id = Number(run.body.data.id);
    await waitForCondition(async () => (await service.getRunById(id))?.stage === 'waiting_callback');
    const saved = await service.getRunById(id);
    expect(saved?.onlyCaseIds?.map(Number).sort()).toEqual([first, second].sort());
    const suiteKeys = saved?.frozenManifest?.runnerGroups.flatMap((group) => group.suiteKeys);
    expect(suiteKeys?.sort()).toEqual(['smoke_a', 'smoke_b']);
    await service.cancelRun(id);
  });

  it('initializes tenant schema, initializes NocoBase Runner Workflow, dispatches API suite via workflow, detects DB/output diff, and approves baseline', async () => {
    await app.db.getRepository('dataSources').create({
      values: {
        key: 'pg_shared_qa',
        displayName: 'Shared QA Postgres',
        type: EXTERNAL_POSTGRES_TYPE,
        enabled: true,
        options: {
          host: '127.0.0.1',
          port: 5432,
          database: 'nocobase_qa',
          schema: 'public',
          username: 'qa_admin',
          password: 'secret_pw',
          ssl: false,
        },
      },
    });

    const rootUser = await app.db.getRepository('users').findOne();
    const adminAgent = app.agent();
    if (rootUser) {
      await adminAgent.login(rootUser);
    }

    // Anonymous call must be rejected
    const anonMonitor = await app.agent().resource(TEST_MANAGER_RESOURCE).getPipelineMonitor();
    expect(anonMonitor.status).toBe(401);

    // Create isolated tenant
    const createTenantRes = await adminAgent.resource(TEST_TENANTS_COLLECTION).create({
      values: {
        key: 'qa_checkout',
        name: 'QA Checkout Tenant',
        isolationMode: 'postgres_schema',
        sourceConnectionKey: 'pg_shared_qa',
        postgresSchema: 'test_qa_checkout',
        ddlSql: 'CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, total NUMERIC);',
        targetBaseUrl: mockBaseUrl,
        callbackToken: 'cb_secret_999',
        allowedRoles: ['qa_lead'],
      },
    });
    expect(createTenantRes.status).toBe(200);
    expect(createTenantRes.body.data.callbackToken).toBe(SECRET_MASK);
    const tenantId = Number(createTenantRes.body.data.id);

    // Initialize tenant schema via Workflow queue
    const initRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).initTenantSchema({
      values: { tenantId },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.body.data.schema).toBe('test_qa_checkout');
    expect(initRes.body.data.ddlApplied).toBe(true);

    // Initialize dedicated NocoBase Runner Workflow via API
    const wfInitRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).initRunnerWorkflow({
      values: { tenantId },
    });
    expect(wfInitRes.status).toBe(200);
    expect(wfInitRes.body.data.created).toBe(true);
    expect(wfInitRes.body.data.workflowKey).toBe('tm-runner-qa_checkout');
    const runnerWorkflowId = Number(wfInitRes.body.data.workflowId);

    // Configure the Runner Workflow's submit-results node to simulate an API Workflow returning { ok: true, appliedTotal: 140 }
    const submitNode = await app.db.getRepository('flow_nodes').findOne({
      filter: {
        workflowId: runnerWorkflowId,
        type: WORKFLOW_STAGE_INSTRUCTIONS.submitResults,
      },
    });
    expect(submitNode).toBeTruthy();
    await submitNode.update({
      config: {
        runId: '{{$context.data.runId}}',
        caseCode: 'TC-CHK-01',
        status: 'passed',
        actualOutput: JSON.stringify({ ok: true, appliedTotal: 140 }),
        finished: true,
      },
    });

    // Create dataset with seed rows + expected output + expected DB state (expecting 150 vs actual 140)
    const dsRes = await adminAgent.resource(TEST_DATASETS_COLLECTION).create({
      values: {
        tenantId,
        name: 'Checkout Order Dataset',
        seedTables: [
          {
            table: 'orders',
            truncateFirst: true,
            rows: [{ code: 'ORD-01', total: 140 }],
          },
        ],
        inputPayload: { code: 'ORD-01' },
        expectedOutput: { ok: true, appliedTotal: 150 },
        expectedDbState: [
          {
            table: 'orders',
            orderBy: 'code',
            expectedRows: [{ code: 'ORD-01', total: 150 }],
          },
        ],
        diffRules: {
          ignoreFields: ['id'],
          numericTolerance: 0.01,
        },
      },
    });
    const datasetId = Number(dsRes.body.data.id);

    const suiteRes = await adminAgent.resource(TEST_SUITES_COLLECTION).create({
      values: {
        tenantId,
        key: 'orders_api',
        name: 'Checkout Orders API Suite',
        kind: 'api',
        runnerMode: 'workflow_dispatch',
        tags: ['smoke'],
      },
    });
    const suiteId = Number(suiteRes.body.data.id);

    await adminAgent.resource(TEST_CASES_COLLECTION).create({
      values: {
        tenantId,
        suiteId,
        datasetId,
        code: 'TC-CHK-01',
        title: 'Submit order via Runner Workflow and verify DB state',
        httpMethod: 'POST',
        endpointPath: '/api/orders',
      },
    });

    // Trigger run -> delegates execution to Runner Workflow 'tm-runner-qa_checkout' -> evaluates Diff!
    const triggerRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).triggerRun({
      values: { tenantId, smokeOnly: true, gitBranch: 'staging', gitCommitSha: 'a1b2c3d4e5f6' },
    });
    expect(triggerRes.status).toBe(200);
    const runId = Number(triggerRes.body.data.id);

    await waitForRunSettled(app, runId);

    const listResultsRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).listRunCaseResults({
      runId,
      onlyProblems: 'true',
    });
    expect(listResultsRes.status).toBe(200);
    expect(listResultsRes.body.data.run.verdict).toBe('diff_mismatch');
    expect(listResultsRes.body.data.results).toHaveLength(1);

    const firstResult = listResultsRes.body.data.results[0];
    expect(firstResult.status).toBe('diff_mismatch');
    expect(firstResult.diffReport.mismatchCount).toBe(2);

    // Approve actual result as the new baseline
    const acceptRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).acceptBaseline({
      values: { resultId: firstResult.id },
    });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.baselineVersion).toBe(2);

    // Re-run: now baseline matches 140 -> verdict must be PASSED!
    const secondTrigger = await adminAgent.resource(TEST_MANAGER_RESOURCE).triggerRun({
      values: { tenantId, smokeOnly: true, gitBranch: 'staging', gitCommitSha: 'b2c3d4e5f6a7' },
    });
    const secondRunId = Number(secondTrigger.body.data.id);
    await waitForRunSettled(app, secondRunId);

    const overviewRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).getReportOverview({
      tenantKey: 'qa_checkout',
    });
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.data.kpis.latestPassRate).toBe(100);
    expect(overviewRes.body.data.commitTrend.length).toBeGreaterThanOrEqual(2);
  });

  it('distinguishes a builder exit from a successful standalone in-place deployment', async () => {
    const service = (app.pm.get('plugin-test-manager') as PluginTestManagerServer).workflowService;
    const tenant = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
      values: {
        key: 'in_place',
        name: 'Standalone',
        enabled: true,
        postgresSchema: 'qa_standalone',
        autoRunOnDeploy: true,
        portainerPipelineId: 502,
      },
    });
    const event = app.db.getModel(PORTAINER_PIPELINE_RUNS_COLLECTION).build({
      id: 99,
      pipelineId: 502,
      state: 'succeeded',
      deployEnabled: false,
      deployResult: { skipped: true },
      buildResult: { waitMode: 'container_exit_zero' },
    });
    const queue = vi
      .spyOn(service, 'enqueueRun')
      .mockResolvedValue({ id: 1 } as Awaited<ReturnType<typeof service.enqueueRun>>);
    try {
      await service.handlePortainerPipelineRunAfterSave(event);
      expect(queue).not.toHaveBeenCalled();
      event.set('buildResult', { waitMode: 'settlement' });
      await service.handlePortainerPipelineRunAfterSave(event);
      expect(queue).toHaveBeenCalledTimes(1);
      expect(queue).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: tenant.get('id'),
          triggerSource: 'portainer_deploy',
          portainerPipelineRunId: 99,
        }),
      );
    } finally {
      queue.mockRestore();
    }
  });

  it('connects via outbound webhook & Portainer stack after Portainer deploy, serves getRunManifest, and settles via ingestResults', async () => {
    await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).create({
      values: {
        name: 'Local Portainer',
        baseUrl: mockBaseUrl,
        apiKey: 'ptr_test_key',
        enabled: true,
        isDefault: true,
      },
    });

    const rootUser = await app.db.getRepository('users').findOne();
    const adminAgent = app.agent();
    if (rootUser) {
      await adminAgent.login(rootUser);
    }

    const tenantRes = await adminAgent.resource(TEST_TENANTS_COLLECTION).create({
      values: {
        key: 'qa_connector_hub',
        name: 'Connector Hub Tenant',
        postgresSchema: 'test_connector_hub',
        gitBranch: 'main',
        portainerPipelineId: 501,
        autoRunOnDeploy: true,
        targetBaseUrl: `${mockBaseUrl}/app`,
        runnerWebhookUrl: `${mockBaseUrl}/hooks/external-runner`,
        playwrightEndpointId: 3,
        playwrightStackId: 77,
        playwrightWaitMode: 'callback',
        callbackToken: 'pw_hmac_token_777',
      },
    });
    const tenantId = Number(tenantRes.body.data.id);

    const webhookSuiteRes = await adminAgent.resource(TEST_SUITES_COLLECTION).create({
      values: {
        tenantId,
        key: 'ext_api_hook',
        name: 'Outbound Webhook API Suite',
        kind: 'api',
        runnerMode: 'outbound_webhook',
        tags: ['smoke'],
      },
    });

    const pwSuiteRes = await adminAgent.resource(TEST_SUITES_COLLECTION).create({
      values: {
        tenantId,
        key: 'pw_e2e',
        name: 'Portainer Test Stack Suite',
        kind: 'e2e_ui',
        runnerMode: 'playwright_portainer',
        tags: ['smoke'],
      },
    });

    await adminAgent.resource(TEST_CASES_COLLECTION).create({
      values: {
        tenantId,
        suiteId: webhookSuiteRes.body.data.id,
        code: 'API-HOOK-01',
        title: 'External webhook API test case',
        httpMethod: 'GET',
        endpointPath: '/api/health',
      },
    });

    await adminAgent.resource(TEST_CASES_COLLECTION).create({
      values: {
        tenantId,
        suiteId: pwSuiteRes.body.data.id,
        code: 'PW-LOGIN-01',
        title: 'Portainer stack E2E check',
        playwrightGrep: '@smoke login',
      },
    });

    // Simulate Portainer Git Pipeline finishing deployment on commit deadbeef1234
    await app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).create({
      values: {
        pipelineId: 501,
        branch: 'main',
        commitSha: 'deadbeef12345678',
        commitMessage: 'feat: connector hub v0.3',
        state: 'succeeded',
        currentStage: 'done',
        deployResult: { healthy: true },
      },
    });

    let autoRunId = 0;
    await waitForCondition(async () => {
      const found = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({
        filter: { tenantId, triggerSource: 'portainer_deploy' },
      });
      if (
        found &&
        found.get('stage') === 'waiting_callback' &&
        outboundWebhookCalls.length === 1 &&
        portainerRedeployCalls.length === 1
      ) {
        autoRunId = Number(found.get('id'));
        return true;
      }
      return false;
    });

    expect(outboundWebhookCalls[0].headers['x-test-callback-token']).toBe('pw_hmac_token_777');
    expect((outboundWebhookCalls[0].body.manifest as { runId: number }).runId).toBe(autoRunId);

    const sentEnv = portainerRedeployCalls[0].body.Env as Array<{ name: string; value: string }>;
    expect(sentEnv).toEqual(
      expect.arrayContaining([
        { name: 'TEST_TENANT_KEY', value: 'qa_connector_hub' },
        { name: 'TEST_RUN_ID', value: String(autoRunId) },
        { name: 'GIT_COMMIT_SHA', value: 'deadbeef12345678' },
        { name: 'PLAYWRIGHT_GREP', value: '@smoke login' },
      ]),
    );
    expect(sentEnv.some((pair) => pair.name === 'NOCOBASE_MANIFEST_URL')).toBe(true);

    // Verify getRunManifest rejects invalid token and serves manifest with valid token
    const badManifest = await app
      .agent()
      .get(`/${TEST_MANAGER_RESOURCE}:getRunManifest?runId=${autoRunId}`)
      .set('x-test-callback-token', 'wrong_token');
    expect(badManifest.status).toBe(401);

    const validManifest = await app
      .agent()
      .get(`/${TEST_MANAGER_RESOURCE}:getRunManifest?runId=${autoRunId}`)
      .set('x-test-callback-token', 'pw_hmac_token_777');
    expect(validManifest.status).toBe(200);
    expect(validManifest.body.data.cases).toHaveLength(2);

    // Settle run via authenticated ingestResults callback
    const validIngest = await app
      .agent()
      .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
      .set('x-test-callback-token', 'pw_hmac_token_777')
      .send({
        runId: autoRunId,
        finished: true,
        cases: [
          { caseCode: 'API-HOOK-01', status: 'passed', durationMs: 95, actualOutput: { healthy: true } },
          { caseCode: 'PW-LOGIN-01', status: 'passed', durationMs: 1420, actualOutput: { pageTitle: 'Dashboard' } },
        ],
      });
    expect(validIngest.status).toBe(200);
    expect(validIngest.body.data.verdict).toBe('passed');
    expect(validIngest.body.data.stage).toBe('completed');

    await waitForRunSettled(app, autoRunId);
  });

  it('enforces pure NocoBase Workflow queue for 3-stage graph, web-only worker mode, schema/seed jobs, and stateless Portainer exit reconcile', async () => {
    const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
    const workflowPlugin = app.pm.get('workflow') as unknown as { serving: () => boolean };

    const flow = await app.db.getRepository('workflows').findOne({
      filter: { key: MANAGED_WORKFLOW_KEY, enabled: true },
    });
    expect(flow).toBeTruthy();
    const nodes = await app.db.getRepository('flow_nodes').find({
      filter: { workflowId: flow.id },
      sort: ['id'],
    });
    expect(nodes.map((n: { type: string }) => n.type)).toEqual([
      WORKFLOW_STAGE_INSTRUCTIONS.prepareEnv,
      WORKFLOW_STAGE_INSTRUCTIONS.dispatchCases,
      WORKFLOW_STAGE_INSTRUCTIONS.evaluateDiff,
    ]);

    await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).create({
      values: {
        name: 'Local Portainer',
        baseUrl: mockBaseUrl,
        apiKey: 'ptr_test_key',
        enabled: true,
        isDefault: true,
      },
    });

    const rootUser = await app.db.getRepository('users').findOne();
    const adminAgent = app.agent();
    if (rootUser) {
      await adminAgent.login(rootUser);
    }

    const tenantRes = await adminAgent.resource(TEST_TENANTS_COLLECTION).create({
      values: {
        key: 'qa_ha_queue',
        name: 'HA Queue Verification Tenant',
        postgresSchema: 'test_qa_ha_queue',
        ddlSql: 'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT);',
        playwrightEndpointId: 3,
        playwrightStackId: 77,
        playwrightWaitMode: 'container_exit_zero',
      },
    });
    const tenantId = Number(tenantRes.body.data.id);

    const initRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).initTenantSchema({
      values: { tenantId },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.body.data.queued).toBe(true);
    expect(initRes.body.data.executionId).toBeTruthy();

    const seedRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).resetAndSeedTenant({
      values: { tenantId },
    });
    expect(seedRes.status).toBe(200);
    expect(seedRes.body.data.queued).toBe(true);
    expect(seedRes.body.data.executionId).toBeTruthy();

    // Simulate web-only node (workflow.serving() === false)
    const origServing = workflowPlugin.serving.bind(workflowPlugin);
    workflowPlugin.serving = () => false;
    let webEnqueuedId = 0;
    try {
      const queuedFromWebNode = await plugin.workflowService.enqueueRun({
        tenantId,
        triggerSource: 'manual',
        gitBranch: 'main',
      });
      webEnqueuedId = queuedFromWebNode.id;
      expect(queuedFromWebNode.workflowKey).toBe(MANAGED_WORKFLOW_KEY);
      expect(queuedFromWebNode.workflowId).toBe(Number(flow.id));
    } finally {
      workflowPlugin.serving = origServing;
    }

    await waitForRunSettled(app, webEnqueuedId);

    // Verify container_exit_zero settles via stateless reconcile()
    const suiteRes = await adminAgent.resource(TEST_SUITES_COLLECTION).create({
      values: {
        tenantId,
        key: 'exit_zero_suite',
        name: 'Container Exit Zero Suite',
        kind: 'e2e_ui',
        runnerMode: 'playwright_portainer',
      },
    });
    await adminAgent.resource(TEST_CASES_COLLECTION).create({
      values: {
        tenantId,
        suiteId: suiteRes.body.data.id,
        code: 'PW-EXIT-01',
        title: 'Container exits with code 0',
      },
    });

    const exitZeroRun = await plugin.workflowService.enqueueRun({
      tenantId,
      suiteId: Number(suiteRes.body.data.id),
      triggerSource: 'manual',
    });

    await waitForCondition(async () => {
      await plugin.workflowService.reconcile();
      const r = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: exitZeroRun.id });
      if (r?.get('stage') !== 'completed' || r?.get('verdict') !== 'passed') return false;
      const pendingExecs = await app.db.getRepository('executions').count({ filter: { status: 0 } });
      return pendingExecs === 0;
    });

    // Disabling the managed workflow rejects enqueueRun with 503
    await flow.update({ enabled: false });
    await expect(plugin.workflowService.enqueueRun({ tenantId, triggerSource: 'manual' })).rejects.toThrow(/disabled/i);
    await flow.update({ enabled: true });
  });
});
