/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Database } from '@nocobase/database';
import WorkflowPlugin, { Instruction } from '@nocobase/plugin-workflow';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { Sequelize } from 'sequelize';
import {
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_ACL_SNIPPET,
  TEST_MANAGER_RESOURCE,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANTS_COLLECTION,
  WORKFLOW_STAGE_INSTRUCTIONS,
} from '../../shared/constants';
import PluginTestManagerServer from '../plugin';
import {
  normalizeExternalIngestPayload,
  parseCtrfReport,
  parseJUnitXmlReport,
  parsePlaywrightJsonReport,
} from '../services/ReportParserService';

async function waitForCondition(predicate: () => Promise<boolean>, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 60);
    });
  }
  throw new Error('Timed out waiting for async test-manager workflow condition');
}

describe('plugin-test-manager CI parsers, ephemeral schema, superseded runs & flaky guard (v0.4.0)', () => {
  describe('ReportParserService unit checks', () => {
    it('parses CTRF JSON reports including flaky retry and artifacts', () => {
      const parsed = parseCtrfReport({
        reportFormat: 'CTRF',
        results: {
          tool: { name: 'vitest' },
          tests: [
            { name: 'validates cart total', suite: 'CartService', status: 'passed', duration: 42 },
            { name: 'retries transient payment', suite: 'PaymentService', status: 'passed', retries: 1, duration: 180 },
            {
              name: 'rejects negative quantity',
              filePath: 'src/cart.test.ts',
              status: 'failed',
              duration: 15,
              message: 'Expected 400 but got 200',
              trace: 'Error: Expected 400\n    at src/cart.test.ts:28:12',
              stdout: ['debug line 1'],
            },
          ],
        },
      });

      expect(parsed.format).toBe('ctrf');
      expect(parsed.cases).toHaveLength(3);
      expect(parsed.cases[0].status).toBe('passed');
      expect(parsed.cases[1].status).toBe('flaky');
      expect(parsed.cases[2].status).toBe('failed');
      expect(parsed.cases[2].errorMessage).toContain('Expected 400');
      expect(parsed.cases[2].artifacts?.logs).toEqual(['debug line 1']);
    });

    it('parses Playwright JSON nested suites, flaky outcomes, and trace attachments', () => {
      const parsed = parsePlaywrightJsonReport({
        suites: [
          {
            title: 'checkout.spec.ts',
            file: 'e2e/checkout.spec.ts',
            suites: [
              {
                title: 'Checkout Flow',
                specs: [
                  {
                    title: 'completes order',
                    ok: true,
                    tests: [
                      {
                        projectName: 'chromium',
                        status: 'flaky',
                        results: [
                          { status: 'failed', duration: 500 },
                          {
                            status: 'passed',
                            duration: 620,
                            attachments: [
                              { name: 'screenshot', contentType: 'image/png', path: '/artifacts/shot.png' },
                              { name: 'trace', contentType: 'application/zip', path: '/artifacts/trace.zip' },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      });

      expect(parsed.format).toBe('playwright_json');
      expect(parsed.cases).toHaveLength(1);
      expect(parsed.cases[0].status).toBe('flaky');
      expect(parsed.cases[0].suiteKind).toBe('e2e_ui');
      expect(parsed.cases[0].durationMs).toBe(1120);
      expect(parsed.cases[0].artifacts?.screenshots).toEqual(['/artifacts/shot.png']);
      expect(parsed.cases[0].artifacts?.traceUrl).toBe('/artifacts/trace.zip');
    });

    it('parses JUnit XML with failure, skipped, CDATA, and XML entities', () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
        <testsuites>
          <testsuite name="OrdersApiSuite" tests="3" failures="1" skipped="1">
            <testcase classname="orders.create" name="creates valid &amp; taxed order" time="0.125" />
            <testcase classname="orders.cancel" name="blocks shipped cancellation" time="0.044">
              <failure message="HTTP 500 &lt;Internal&gt;"><![CDATA[AssertionError: expected 409 got 500
    at packages/plugins/orders/cancel.ts:51:9]]></failure>
            </testcase>
            <testcase classname="orders.export" name="exports csv" time="0.001">
              <skipped message="Feature flag disabled" />
            </testcase>
          </testsuite>
        </testsuites>`;

      const autoDetected = normalizeExternalIngestPayload({ xml });
      expect(autoDetected.format).toBe('junit_xml');
      expect(autoDetected.cases).toHaveLength(3);
      expect(autoDetected.cases[0]).toMatchObject({
        caseTitle: 'creates valid & taxed order',
        status: 'passed',
        durationMs: 125,
      });
      expect(autoDetected.cases[1]).toMatchObject({
        status: 'failed',
        errorMessage: 'HTTP 500 <Internal>',
      });
      expect(autoDetected.cases[1].stackTrace).toContain('packages/plugins/orders/cancel.ts:51:9');
      expect(autoDetected.cases[2].status).toBe('skipped');

      const direct = parseJUnitXmlReport(xml);
      expect(direct.cases).toHaveLength(3);
    });
  });

  describe('Integration: auto-discovery, ephemeral schema cleanup, superseded runs & flaky retry', () => {
    let app: MockServer;
    let sqliteDb: Sequelize;

    beforeEach(async () => {
      sqliteDb = new Sequelize('sqlite::memory:', { logging: false });
      app = await getApp({
        acl: true,
        skipSupervisor: true,
        plugins: ['error-handler', [PluginTestManagerServer, { name: 'plugin-test-manager' }]],
      });

      await app.db.sync();
      await app.emitAsync('afterStart', app);
      const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
      plugin.tenantSchemaService.setCustomSequelizeResolver(async () => ({
        sequelize: sqliteDb,
        dialect: 'sqlite',
        ownConnection: false,
      }));
    });

    afterEach(async () => {
      if (app) await app.destroy();
      if (sqliteDb) await sqliteDb.close();
    });

    it('requires real UI evidence and keeps a flaky outcome when the same case also differs from baseline', async () => {
      const service = (app.pm.get('plugin-test-manager') as PluginTestManagerServer).workflowService;
      const tenant = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
        values: {
          key: 'orders_evidence',
          name: 'Evidence',
          postgresSchema: 'test_orders_evidence',
          enabled: true,
          schemaInitialized: true,
        },
      });
      const tenantId = Number(tenant.get('id'));
      const suite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: { tenantId, key: 'orders', name: 'Orders', kind: 'api', runnerMode: 'webhook_ingest', enabled: true },
      });
      const dataset = await app.db.getRepository(TEST_DATASETS_COLLECTION).create({
        values: {
          tenantId,
          name: 'Missing order',
          expectedOutput: { error: 'Missing order' },
          diffRules: { expectedHttpStatus: 404 },
        },
      });
      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(suite.get('id')),
          datasetId: Number(dataset.get('id')),
          enabled: true,
          code: 'orders.missing',
          title: 'Missing order',
          requiredLayers: ['output', 'ui'],
          endpointPath: '/orders/missing',
        },
      });
      const exercise = async (status: 'flaky' | 'passed', action: string, error: string) => {
        const run = await service.enqueueRun({ tenantId, triggerSource: 'manual' });
        await waitForCondition(async () => (await service.getRunById(run.id))?.stage === 'waiting_callback');
        const manifest = await service.getRunManifest(run.id);
        expect(manifest.cases[0].expectedHttpStatus).toBe(404);
        await service.ingestExternalResults({
          runId: run.id,
          cases: [
            {
              caseCode: 'orders.missing',
              status,
              actualOutput: { error },
              artifacts: { steps: [{ index: 1, action, name: 'Check order', passed: true, durationMs: 30 }] },
            },
          ],
          finished: true,
        });
        await waitForCondition(async () => (await service.getRunById(run.id))?.stage === 'completed');
        const [result] = await service.listCaseResultsForRun(run.id);
        return { run: await service.getRunById(run.id), result };
      };

      const apiOnly = await exercise('passed', 'api', 'Missing order');
      expect(apiOnly.run).toMatchObject({ verdict: 'error', verdictReasonCode: 'MISSING_LAYER_EVIDENCE' });
      expect(apiOnly.result).toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('ui') });
      const flaky = await exercise('flaky', 'click', 'Not found');
      expect(flaky.result).toMatchObject({ status: 'flaky', diffReport: { matched: false } });
      expect(flaky.run).toMatchObject({
        verdict: 'diff_mismatch',
        verdictReasonCode: 'FLAKY_RECOVERED',
        summaryMetrics: { flaky: 1, passed: 0, passRate: 0 },
      });
      await expect(service.approveAllRunBaselines(flaky.run.id, 'qa')).rejects.toMatchObject({
        code: 'BASELINE_FLAKY_RUN_REJECTED',
      });
      expect((await exercise('passed', 'assert', 'Missing order')).run?.verdict).toBe('passed');
    });

    it('waits on zero-catalog git_mr run, auto-discovers JUnit XML cases, derives & drops ephemeral schema, and cancels superseded PR runs', async () => {
      const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
      const dropSpy = vi.spyOn(plugin.tenantSchemaService, 'dropEphemeralSchema');

      const tenantModel = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
        values: {
          key: 'ci_orders',
          name: 'CI Orders Tenant',
          enabled: true,
          isolationMode: 'postgres_schema',
          postgresSchema: 'test_ci_orders',
          ddlSql: 'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, code TEXT);',
          schemaInitialized: true,
          ephemeralSchemaPerRun: true,
          autoDiscoverCases: true,
          cancelSupersededRuns: true,
          callbackToken: 'super-secret-ci-token-12345',
        },
      });
      const tenantId = Number(tenantModel.get('id'));

      // Run #1 on MR !42
      const run1 = await plugin.workflowService.enqueueRun({
        tenantId,
        triggerSource: 'git_mr',
        gitBranch: 'feature/cart',
        gitCommitSha: '11111111aaaa',
        mrIid: 42,
      });
      expect(run1.ephemeralSchemaName).toBe(`tm_ci_ci_orders_${run1.id}`);

      await waitForCondition(async () => {
        const check = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: run1.id });
        return check?.get('stage') === 'waiting_callback';
      });

      // Manifest exposes the per-run ephemeral schema
      const manifestResp = await app
        .agent()
        .get(`/${TEST_MANAGER_RESOURCE}:getRunManifest?runId=${run1.id}`)
        .set('x-test-callback-token', 'super-secret-ci-token-12345');
      expect(manifestResp.status).toBe(200);
      expect(manifestResp.body.data.postgresSchema).toBe(`tm_ci_ci_orders_${run1.id}`);

      // Push newer commit #2 on the same MR !42 -> automatically cancels Run #1
      const run2 = await plugin.workflowService.enqueueRun({
        tenantId,
        triggerSource: 'git_mr',
        gitBranch: 'feature/cart',
        gitCommitSha: '22222222bbbb',
        mrIid: 42,
      });

      const canceledRun1 = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: run1.id });
      expect(canceledRun1?.get('verdict')).toBe('canceled');

      await waitForCondition(async () => {
        const check = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: run2.id });
        return check?.get('stage') === 'waiting_callback';
      });

      // Ingest JUnit XML over public callback endpoint for Run #2
      const junitPayload = `<testsuite name="CartUnit"><testcase classname="cart" name="adds sku" time="0.03" /></testsuite>`;
      const ingestResp = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', 'super-secret-ci-token-12345')
        .send({
          runId: run2.id,
          xml: junitPayload,
          finished: true,
        });
      expect(ingestResp.status).toBe(200);

      await waitForCondition(async () => {
        const check = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: run2.id });
        return check?.get('stage') === 'completed';
      });

      const finishedRun2 = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: run2.id });
      expect(finishedRun2?.get('verdict')).toBe('passed');
      expect(finishedRun2?.get('reportFormat')).toBe('junit_xml');
      expect(dropSpy).toHaveBeenCalledWith(expect.objectContaining({ id: tenantId }), `tm_ci_ci_orders_${run2.id}`);

      // Auto-discovered suite & case persisted
      const discoveredCases = await app.db.getRepository(TEST_CASES_COLLECTION).find({ filter: { tenantId } });
      expect(discoveredCases.length).toBeGreaterThanOrEqual(1);
    });

    it('auto-retries failed workflow case when flakyAutoRetryCount=2 and upgrades parent verdict to passed (flaky)', async () => {
      const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;

      const tenantModel = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
        values: {
          key: 'flaky_guard_tenant',
          name: 'Flaky Guard Tenant',
          enabled: true,
          isolationMode: 'postgres_schema',
          postgresSchema: 'test_flaky_guard',
          schemaInitialized: true,
          flakyAutoRetryCount: 2,
        },
      });
      const tenantId = Number(tenantModel.get('id'));

      // Create a runner workflow that fails twice and recovers on the final permitted retry
      let invocationCount = 0;
      const wfPlugin = app.pm.get<WorkflowPlugin>('workflow');
      class MockFlakyStepInstruction extends Instruction {
        async run(
          _node: unknown,
          _prev: unknown,
          processor: { execution: { context: { data?: { runId?: number } } } },
        ) {
          invocationCount += 1;
          const runId = Number(processor.execution.context?.data?.runId || 0);
          await plugin.workflowService.ingestExternalResults(
            {
              runId,
              cases: [
                {
                  caseCode: 'TC-FLAKY-01',
                  status: invocationCount < 3 ? 'failed' : 'passed',
                  errorMessage: invocationCount < 3 ? 'Transient socket hang up' : undefined,
                },
              ],
              finished: true,
            },
            { waitDownstream: false },
          );
          return { status: 1, result: { attempt: invocationCount } };
        }
      }
      wfPlugin.registerInstruction('mock-flaky-step', new MockFlakyStepInstruction(wfPlugin));

      const runnerFlow = await app.db.getRepository('workflows').create({
        values: {
          key: 'tm-runner-flaky-test',
          current: true,
          title: 'Flaky Runner',
          type: 'collection',
          sync: false,
          enabled: false,
          config: {
            collection: TEST_RUNS_COLLECTION,
            mode: 1,
            condition: { workflowKey: { $eq: 'tm-runner-flaky-test' } },
          },
        },
      });
      await runnerFlow.createNode({
        type: 'mock-flaky-step',
        title: 'Flaky Step',
        config: {},
      });
      await runnerFlow.update({ enabled: true });

      const suiteModel = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key: 'flaky-suite',
          name: 'Flaky Suite',
          kind: 'api',
          runnerMode: 'workflow_dispatch',
          executionWorkflowKey: 'tm-runner-flaky-test',
          enabled: true,
        },
      });
      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(suiteModel.get('id')),
          code: 'TC-FLAKY-01',
          title: 'Transient API check',
          runnerMode: 'workflow_dispatch',
          enabled: true,
        },
      });

      const initialRun = await plugin.workflowService.enqueueRun({
        tenantId,
        triggerSource: 'ci_gate',
        gitBranch: 'main',
        gitCommitSha: 'abcdef123456',
      });

      await waitForCondition(async () => {
        const refreshed = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: initialRun.id });
        return refreshed?.get('verdict') === 'passed' && invocationCount === 3;
      });

      const settledParent = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: initialRun.id });
      const summary = settledParent?.get('summaryMetrics') as { flaky?: number; failed?: number };
      expect(settledParent?.get('verdict')).toBe('passed');
      expect(settledParent?.get('verdictReasonCode')).toBe('FLAKY_RECOVERED');
      expect(settledParent?.get('environmentSnapshot')).toMatchObject({ flakyRetryPending: false });
      expect(summary.flaky).toBe(1);
      expect(summary.failed).toBe(0);

      // Verify ACL enforcement on approveRunBaselines for non-admin role vs granted role,
      // AND verify baseline approval rejects flaky/non-diff runs (409) while accepting pure diff_mismatch runs (200)
      await app.db.getRepository('roles').create({ values: { name: 'viewer_only' } });
      await app.db.getRepository('roles').create({
        values: { name: 'qa_lead', snippets: [TEST_MANAGER_ACL_SNIPPET] },
      });
      const viewerUser = await app.db.getRepository('users').create({
        values: { username: 'viewer1', roles: ['viewer_only'] },
      });
      const qaLeadUser = await app.db.getRepository('users').create({
        values: { username: 'qalead1', roles: ['qa_lead'] },
      });

      const dsModel = await app.db.getRepository(TEST_DATASETS_COLLECTION).create({
        values: {
          tenantId,
          name: 'Sample DS',
          expectedOutput: { version: 1 },
          baselineVersion: 1,
        },
      });

      const viewerAgent = app.agent();
      await viewerAgent.login(viewerUser);
      const denied = await viewerAgent
        .resource(TEST_MANAGER_RESOURCE)
        .approveRunBaselines({ values: { runId: initialRun.id } });
      expect(denied.status).toBe(403);

      const qaLeadAgent = app.agent();
      await qaLeadAgent.login(qaLeadUser);
      const rejectedNonDiff = await qaLeadAgent
        .resource(TEST_MANAGER_RESOURCE)
        .approveRunBaselines({ values: { runId: initialRun.id } });
      expect(rejectedNonDiff.status).toBe(409);

      // Create a pure diff_mismatch case & run and verify qa_lead can approve its baseline while keeping historical verdict='diff_mismatch'
      const diffSuite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key: 'diff-only-suite',
          name: 'Diff Only Suite',
          kind: 'api',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });
      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(diffSuite.get('id')),
          datasetId: Number(dsModel.get('id')),
          code: 'TC-PURE-DIFF-01',
          title: 'Pure baseline diff check',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });
      const diffRun = await plugin.workflowService.enqueueRun({
        tenantId,
        suiteId: Number(diffSuite.get('id')),
        triggerSource: 'manual',
      });
      await waitForCondition(async () => {
        const r = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: diffRun.id });
        return r?.get('stage') === 'waiting_callback';
      });
      await plugin.workflowService.ingestExternalResults({
        runId: diffRun.id,
        cases: [{ caseCode: 'TC-PURE-DIFF-01', status: 'passed', actualOutput: { version: 2 } }],
        finished: true,
      });
      await waitForCondition(async () => {
        const r = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: diffRun.id });
        return r?.get('stage') === 'completed';
      });

      const allowed = await qaLeadAgent
        .resource(TEST_MANAGER_RESOURCE)
        .approveRunBaselines({ values: { runId: diffRun.id } });
      expect(allowed.status).toBe(200);
      expect(allowed.body.data.updatedDatasets).toBe(1);
      expect(allowed.body.data.run.verdict).toBe('diff_mismatch');
      expect(WORKFLOW_STAGE_INSTRUCTIONS.submitResults).toBe('test-manager-submit-results');
    });

    it('migrates catalog and stores full run/case history in external tenant Database while keeping workflow execution on main DB', async () => {
      const extMetadataDb = new Database({
        dialect: 'sqlite',
        storage: ':memory:',
        logging: false,
      });

      try {
        const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
        plugin.workflowService.metadataStore.setCustomMetadataDbResolver(async () => extMetadataDb);

        const rootUser = await app.db.getRepository('users').findOne();
        const adminAgent = app.agent();
        if (rootUser) {
          await adminAgent.login(rootUser);
        }

        // 1. Create uninitialized tenant + legacy catalog rows on main DB
        const tenantModel = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
          values: {
            key: 'ext_store_qa',
            name: 'External Store QA Tenant',
            enabled: true,
            isolationMode: 'postgres_schema',
            postgresSchema: 'test_ext_store_qa',
            ddlSql: 'CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY, amount NUMERIC);',
            schemaInitialized: false,
            callbackToken: 'ext-store-cb-token',
          },
        });
        const tenantId = Number(tenantModel.get('id'));

        const legacySuite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
          values: {
            tenantId,
            key: 'billing-smoke',
            name: 'Billing Smoke Suite',
            kind: 'api',
            runnerMode: 'webhook_ingest',
            tags: ['smoke'],
            enabled: true,
          },
        });
        const suiteId = Number(legacySuite.get('id'));

        const legacyDataset = await app.db.getRepository(TEST_DATASETS_COLLECTION).create({
          values: {
            tenantId,
            name: 'Invoice Baseline v1',
            expectedOutput: { total: 100 },
            baselineVersion: 1,
          },
        });
        const datasetId = Number(legacyDataset.get('id'));

        await app.db.getRepository(TEST_CASES_COLLECTION).create({
          values: {
            tenantId,
            suiteId,
            datasetId,
            code: 'TC-EXT-01',
            title: 'Verify invoice total',
            enabled: true,
          },
        });

        // 2. Initialize tenant schema -> migrates catalog from main DB into extMetadataDb
        const initRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).initTenantSchema({
          values: { tenantId },
        });
        expect(initRes.status).toBe(200);
        expect(initRes.body.data.managementExternalStore).toBe(true);

        // Main DB catalog tables must be completely empty for this tenant
        expect(await app.db.getRepository(TEST_SUITES_COLLECTION).count({ filter: { tenantId } })).toBe(0);
        expect(await app.db.getRepository(TEST_DATASETS_COLLECTION).count({ filter: { tenantId } })).toBe(0);
        expect(await app.db.getRepository(TEST_CASES_COLLECTION).count({ filter: { tenantId } })).toBe(0);

        // External DB holds the migrated catalog
        expect(await extMetadataDb.getRepository(TEST_SUITES_COLLECTION).count({ filter: { tenantId } })).toBe(1);
        expect(await extMetadataDb.getRepository(TEST_DATASETS_COLLECTION).count({ filter: { tenantId } })).toBe(1);
        expect(await extMetadataDb.getRepository(TEST_CASES_COLLECTION).count({ filter: { tenantId } })).toBe(1);

        // 3. Standard NocoBase REST CRUD on testCases/testSuites transparently routes to extMetadataDb
        const createCaseRes = await adminAgent.resource(TEST_CASES_COLLECTION).create({
          values: {
            tenantId,
            suiteId,
            code: 'TC-EXT-02',
            title: 'Created directly in external tenant store',
            enabled: true,
          },
        });
        expect(createCaseRes.status).toBe(200);
        expect(await app.db.getRepository(TEST_CASES_COLLECTION).count({ filter: { tenantId } })).toBe(0);
        expect(await extMetadataDb.getRepository(TEST_CASES_COLLECTION).count({ filter: { tenantId } })).toBe(2);

        const listSuitesRes = await adminAgent.resource(TEST_SUITES_COLLECTION).list({
          filter: { tenantId },
        });
        expect(listSuitesRes.status).toBe(200);
        expect(listSuitesRes.body.data).toHaveLength(1);
        expect(listSuitesRes.body.data[0].key).toBe('billing-smoke');

        // 4. Trigger test run -> Workflow executes on main DB while full run & case history live in extMetadataDb
        const triggerRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).triggerRun({
          values: {
            tenantId,
            smokeOnly: true,
            gitBranch: 'feature/ext-db',
            gitCommitSha: '998877665544',
            gitCommitMessage: 'Move test history to external datasource',
          },
        });
        expect(triggerRes.status).toBe(200);
        const runId = Number(triggerRes.body.data.id);

        await waitForCondition(async () => {
          const extRun = await extMetadataDb.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: runId });
          return extRun?.get('stage') === 'waiting_callback';
        });

        // Ingest results with a baseline mismatch (actual total 125 vs expected 100)
        const ingestRes = await app
          .agent()
          .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
          .set('x-test-callback-token', 'ext-store-cb-token')
          .send({
            runId,
            cases: [
              {
                caseCode: 'TC-EXT-01',
                status: 'passed',
                durationMs: 35,
                actualOutput: { total: 125 },
              },
              {
                caseCode: 'TC-EXT-02',
                status: 'passed',
                durationMs: 18,
              },
            ],
            finished: true,
          });
        expect(ingestRes.status).toBe(200);

        await waitForCondition(async () => {
          const extRun = await extMetadataDb.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: runId });
          return extRun?.get('stage') === 'completed';
        });

        // Verify main DB keeps ONLY the thin workflow pointer (null heavy JSON fields) and ZERO testCaseResults
        const mainOutboxRun = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: runId });
        expect(mainOutboxRun).toBeTruthy();
        expect(mainOutboxRun?.get('executionId')).toBeTruthy();
        expect(mainOutboxRun?.get('verdict')).toBe('diff_mismatch');
        expect(mainOutboxRun?.get('summaryMetrics')).toBeNull();
        expect(mainOutboxRun?.get('environmentSnapshot')).toBeNull();
        expect(mainOutboxRun?.get('gitCommitMessage')).toBeNull();
        expect(await app.db.getRepository(TEST_CASE_RESULTS_COLLECTION).count({ filter: { runId } })).toBe(0);

        // Verify extMetadataDb holds full run history + all case results
        const extFullRun = await extMetadataDb.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: runId });
        expect(extFullRun?.get('gitCommitMessage')).toBe('Move test history to external datasource');
        expect(extFullRun?.get('summaryMetrics')).toMatchObject({
          total: 2,
          passed: 1,
          diffMismatch: 1,
        });
        expect(await extMetadataDb.getRepository(TEST_CASE_RESULTS_COLLECTION).count({ filter: { runId } })).toBe(2);

        // 5. Reporting, Diff Inspector, and Accept Baseline operate seamlessly against extMetadataDb
        const monitorRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).getPipelineMonitor({ tenantId });
        expect(monitorRes.status).toBe(200);
        expect(monitorRes.body.data.latestTestRun.summaryMetrics.total).toBe(2);

        const overviewRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).getReportOverview({ tenantId });
        expect(overviewRes.status).toBe(200);
        expect(overviewRes.body.data.kpis.totalCasesExecuted).toBe(2);

        const caseResultsRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).listRunCaseResults({
          runId,
          onlyProblems: 'true',
        });
        expect(caseResultsRes.status).toBe(200);
        expect(caseResultsRes.body.data.results).toHaveLength(1);
        const mismatchResultId = Number(caseResultsRes.body.data.results[0].id);

        const acceptRes = await adminAgent.resource(TEST_MANAGER_RESOURCE).acceptBaseline({
          values: { resultId: mismatchResultId, runId, tenantId },
        });
        expect(acceptRes.status).toBe(200);
        expect(acceptRes.body.data.expectedOutput).toEqual({ total: 125 });
        expect(acceptRes.body.data.baselineVersion).toBe(2);
      } finally {
        await extMetadataDb.close();
      }
    });
  });
});
