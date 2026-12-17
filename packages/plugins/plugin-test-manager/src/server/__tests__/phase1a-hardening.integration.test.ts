/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomBytes } from 'node:crypto';
import { Database } from '@nocobase/database';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { Sequelize } from 'sequelize';
import { parse } from 'yaml';
import { renderCandidateStack } from '../services/compose-candidate';
import {
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_RESOURCE,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANT_MIGRATION_STATES_COLLECTION,
  TEST_TENANTS_COLLECTION,
} from '../../shared/constants';
import PluginTestManagerServer from '../plugin';
import {
  parseCtrfReport,
  parseJUnitXmlReport,
  parsePlaywrightJsonReport,
  ReportParseError,
} from '../services/ReportParserService';

function createMetadataFixture(app: MockServer) {
  const schema = `test_ci_meta_${randomBytes(8).toString('hex')}`;
  const postgres = app.db.sequelize.getDialect() === 'postgres';
  const db = postgres
    ? new Database({
        dialect: 'postgres',
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT || 5432),
        database: process.env.DB_DATABASE,
        username: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        schema,
        define: { schema },
        logging: false,
      })
    : new Database({ dialect: 'sqlite', storage: ':memory:', logging: false });
  return {
    db,
    schema,
    async dispose() {
      try {
        if (postgres) await db.sequelize.dropSchema(schema, {});
      } finally {
        await db.close();
      }
    },
  };
}

async function waitForCondition(predicate: () => Promise<boolean>, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 60);
    });
  }
  throw new Error('Timed out waiting for async condition');
}

describe('plugin-test-manager v0.6.0 Phase 1A Hardening: 2-DB safety, parser accuracy, zero false-green & callback v2', () => {
  it('pins only the declared service, its replicas and the application database schema', () => {
    const source = [
      'services:',
      '  api:',
      '    image: orders:old',
      '    environment: [KEEP=yes, DB_SCHEMA=wrong]',
      '    deploy: { replicas: 2 }',
      '  sidecar:',
      '    image: proxy:stable',
    ].join('\n');
    const artifact = { serviceName: 'api', imageRef: 'orders:build', repoDigest: `orders@sha256:${'a'.repeat(64)}` };
    const rendered = renderCandidateStack(source, [artifact], { schema: 'tm_ci_orders_91', runId: 91 });
    expect(rendered.replicas).toEqual({ api: 2 });
    expect(parse(rendered.content).services).toEqual({
      api: {
        image: artifact.repoDigest,
        pull_policy: 'always',
        deploy: { replicas: 2 },
        environment: ['KEEP=yes', 'DB_SCHEMA=tm_ci_orders_91', 'PG_SCHEMA=tm_ci_orders_91', 'TEST_RUN_ID=91'],
      },
      sidecar: { image: 'proxy:stable' },
    });
    expect(() => renderCandidateStack(source, [artifact, artifact])).toThrow(/exactly one/);
    expect(() => renderCandidateStack(source, [{ ...artifact, serviceName: 'missing' }])).toThrow(/exactly one/);
  });

  describe('Parser edge-case regressions (JUnit file paths, CTRF failed+flaky, Playwright expectedStatus)', () => {
    it('parses JUnit XML testcases containing forward slashes in file/classname and nested testsuites without dropping cases', () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
        <testsuites>
          <testsuite name="RootSuite" file="packages/plugins/orders/test/root.spec.ts">
            <testsuite name="NestedOrdersSuite" file="packages/plugins/orders/src/cancel/order-cancel.spec.ts">
              <testcase file="packages/plugins/orders/src/cancel/order-cancel.spec.ts" classname="api/v2/orders" name="handles ratio a/b &amp; x &gt; y" time="0.085" />
              <testcase file="packages/plugins/orders/src/cancel/refund.spec.ts" name="rejects duplicate refund" time="0.02">
                <failure message="Expected 409/Conflict">Stack line 1</failure>
              </testcase>
            </testsuite>
          </testsuite>
        </testsuites>`;

      const parsed = parseJUnitXmlReport(xml);
      expect(parsed.cases).toHaveLength(2);
      expect(parsed.cases[0]).toMatchObject({
        filePath: 'packages/plugins/orders/src/cancel/order-cancel.spec.ts',
        caseTitle: 'handles ratio a/b & x > y',
        status: 'passed',
        durationMs: 85,
      });
      expect(parsed.cases[1]).toMatchObject({
        filePath: 'packages/plugins/orders/src/cancel/refund.spec.ts',
        status: 'failed',
        errorMessage: 'Expected 409/Conflict',
      });

      expect(() => parseJUnitXmlReport('<testsuite name="Broken"><testcase name="unclosed">')).toThrow(
        ReportParseError,
      );
    });

    it('keeps CTRF final failures as failed even when flaky=true or retries > 0', () => {
      const parsed = parseCtrfReport({
        results: {
          tool: { name: 'vitest' },
          tests: [
            {
              name: 'hard failure marked flaky by reporter',
              status: 'failed',
              flaky: true,
              retries: 2,
              message: 'AssertionError: 500 !== 200',
            },
            {
              name: 'true flaky recovery on retry',
              status: 'passed',
              flaky: true,
              retries: 1,
            },
          ],
        },
      });

      expect(parsed.cases).toHaveLength(2);
      expect(parsed.cases[0].status).toBe('failed');
      expect(parsed.cases[1].status).toBe('flaky');
    });

    it('interprets Playwright expectedStatus="failed" (test.fail()) accurately for expected vs unexpected outcomes', () => {
      const parsed = parsePlaywrightJsonReport({
        suites: [
          {
            title: 'known-bug.spec.ts',
            file: 'e2e/known-bug.spec.ts',
            specs: [
              {
                title: 'known failing feature stays failed as expected',
                ok: true,
                tests: [
                  {
                    projectName: 'chromium',
                    expectedStatus: 'failed',
                    status: 'expected',
                    results: [{ status: 'failed', duration: 210 }],
                  },
                ],
              },
              {
                title: 'known failing feature unexpectedly passes',
                ok: false,
                tests: [
                  {
                    projectName: 'chromium',
                    expectedStatus: 'failed',
                    status: 'unexpected',
                    results: [{ status: 'passed', duration: 150 }],
                  },
                ],
              },
            ],
          },
        ],
      });

      expect(parsed.cases).toHaveLength(2);
      expect(parsed.cases[0].status).toBe('passed');
      expect(parsed.cases[1].status).toBe('failed');
      expect(parsed.cases[1].errorMessage).toContain('expectedStatus="failed"');
    });
  });

  describe('2-DB migration integrity, outbox crash recovery, zero false-green & versioned callback v2', () => {
    let app: MockServer;
    let sutSqlite: Sequelize;

    beforeEach(async () => {
      sutSqlite = new Sequelize('sqlite::memory:', { logging: false });
      app = await getApp({
        acl: true,
        skipSupervisor: true,
        plugins: ['error-handler', [PluginTestManagerServer, { name: 'plugin-test-manager' }]],
      });
      await app.db.sync();
      await app.emitAsync('afterStart', app);

      const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
      plugin.tenantSchemaService.setCustomSequelizeResolver(async () => ({
        dialect: 'sqlite',
        sequelize: sutSqlite,
        ownConnection: false,
      }));
    });

    afterEach(async () => {
      await app?.destroy();
      await sutSqlite?.close();
    });

    it('keeps a QA stack exclusively leased until the owning run releases it or the lease expires', async () => {
      const { e2eRunnerService: runner } = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
      const stack = { instanceId: 1, endpointId: 4, stackId: 8 };
      const { leaseKey } = await runner.acquireQaStackLease({ ...stack, runId: 91 });
      await runner.releaseQaStackLease(92);
      await runner.renewQaStackLease(91);
      const abort = new AbortController();
      const pending = runner.acquireQaStackLease({ ...stack, runId: 92, signal: abort.signal });
      const timer = setTimeout(() => abort.abort(), 150);
      try {
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      } finally {
        clearTimeout(timer);
      }
      await app.db.getModel('testQaStackLeases').update({ expiresAt: new Date(0) }, { where: { leaseKey } });
      await runner.acquireQaStackLease({ ...stack, runId: 92 });
      await expect(runner.renewQaStackLease(91)).rejects.toThrow(/expired/);
      await runner.releaseQaStackLease(91);
      await runner.renewQaStackLease(92);
      await runner.releaseQaStackLease(92);
    });

    it('versions catalog edits with an atomic revision and rejects outdated editors', async () => {
      const datasets = app.db.getRepository(TEST_DATASETS_COLLECTION);
      const revisions = app.db.getRepository(TEST_DATASET_REVISIONS_COLLECTION);
      const dataset = await datasets.create({
        values: { tenantId: 1, name: 'Orders', expectedOutput: { version: 1 } },
      });
      const id = Number(dataset.get('id'));
      const revisionFilter = { filter: { datasetId: id } };
      await datasets.update({ filterByTk: id, values: { name: 'Renamed' } });
      await datasets.update({ filterByTk: id, values: { baselineVersion: 1, expectedOutput: { version: 2 } } });
      expect((await datasets.findOne({ filterByTk: id }))?.get('baselineVersion')).toBe(2);
      expect(await revisions.count(revisionFilter)).toBe(1);
      expect((await revisions.findOne(revisionFilter))?.toJSON()).toMatchObject({
        baselineVersion: 2,
        previousExpectedOutput: { version: 1 },
        newExpectedOutput: { version: 2 },
      });
      await expect(
        datasets.update({ filterByTk: id, values: { baselineVersion: 1, expectedOutput: { version: 3 } } }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        app.db.sequelize.transaction(async (transaction) => {
          await datasets.update({ filterByTk: id, values: { diffRules: { numericTolerance: 0.1 } }, transaction });
          expect(await revisions.count({ ...revisionFilter, transaction })).toBe(2);
          throw new Error('Rollback edit');
        }),
      ).rejects.toThrow('Rollback edit');
      expect(await revisions.count(revisionFilter)).toBe(1);
      expect((await datasets.findOne({ filterByTk: id }))?.toJSON()).toMatchObject({
        baselineVersion: 2,
        expectedOutput: { version: 2 },
      });
    });

    it('halts tenant metadata migration on target conflict/error without deleting main DB source rows, then completes after conflict resolution', async () => {
      const { db: extDb, schema, dispose } = createMetadataFixture(app);
      try {
        const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
        plugin.workflowService.metadataStore.setCustomMetadataDbResolver(async () => extDb);

        const tenantModel = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
          values: {
            key: 'safe_mig_tenant',
            name: 'Safe Migration Tenant',
            enabled: true,
            isolationMode: 'postgres_schema',
            postgresSchema: schema,
            schemaInitialized: true,
            externalStoreVerified: false,
          },
        });
        const tenantId = Number(tenantModel.get('id'));

        const srcSuite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
          values: {
            tenantId,
            key: 'core-api',
            name: 'Core API Suite',
            kind: 'api',
            runnerMode: 'webhook_ingest',
            enabled: true,
          },
        });
        const suiteId = Number(srcSuite.get('id'));
        const insertSuiteData = async (db: Database, sourceSuiteId: number, code: string) => {
          const datasets = db.getRepository(TEST_DATASETS_COLLECTION);
          const dataset = await datasets.create({ values: { tenantId, name: code } });
          const datasetId = Number(dataset.get('id'));
          await datasets.update({ filterByTk: datasetId, values: { expectedOutput: { code } } });
          const revision = await db.getRepository(TEST_DATASET_REVISIONS_COLLECTION).findOne({
            filter: { tenantId, datasetId, baselineVersion: 2 },
          });
          const links = { tenantId, suiteId: sourceSuiteId, datasetId };
          const testCase = await db.getRepository(TEST_CASES_COLLECTION).create({
            values: { ...links, code, title: code },
          });
          const caseId = Number(testCase.get('id'));
          const result = await db.getRepository(TEST_CASE_RESULTS_COLLECTION).create({
            values: { ...links, runId: 1, caseId, caseCode: code, caseTitle: code },
          });
          return { datasetId, caseId, resultId: Number(result.get('id')), revisionId: Number(revision?.get('id')) };
        };
        const original = await insertSuiteData(app.db, suiteId, 'core-api.list');

        // Identical ID, key and name but a different persisted execution setting must block cutover.
        const tenantSnapshot = tenantModel.toJSON();
        await plugin.workflowService.metadataStore.auditTenantStoreIntegrity(tenantId);
        await extDb.getRepository(TEST_SUITES_COLLECTION).create({
          values: {
            id: suiteId,
            tenantId,
            key: 'core-api',
            name: 'Core API Suite',
            kind: 'api',
            runnerMode: 'webhook_ingest',
            enabled: false,
          },
        });

        await expect(plugin.workflowService.metadataStore.syncAndMigrateTenantStore(tenantSnapshot)).rejects.toThrow(
          /conflicting/i,
        );

        // Source row in main DB MUST still be intact and externalStoreVerified MUST remain false!
        expect(await app.db.getRepository(TEST_SUITES_COLLECTION).count({ filter: { tenantId } })).toBe(1);
        const freshTenantAfterFail = await app.db
          .getRepository(TEST_TENANTS_COLLECTION)
          .findOne({ filterByTk: tenantId });
        expect(freshTenantAfterFail?.get('externalStoreVerified')).toBe(false);

        const cpRow = await app.db.getRepository(TEST_TENANT_MIGRATION_STATES_COLLECTION).findOne({
          filter: { tenantId, collectionName: TEST_SUITES_COLLECTION },
        });
        expect(cpRow?.get('status')).toBe('conflict');

        // Resolve conflict in target DB and re-run migration -> cutover succeeds and cleans verified source row
        await extDb.getRepository(TEST_SUITES_COLLECTION).destroy({ filterByTk: suiteId });
        if (!freshTenantAfterFail) {
          throw new Error('Expected freshTenantAfterFail to exist');
        }
        const retrySync = await plugin.workflowService.metadataStore.syncAndMigrateTenantStore(
          freshTenantAfterFail.toJSON(),
        );
        expect(retrySync.externalStoreActive).toBe(true);
        expect(await app.db.getRepository(TEST_SUITES_COLLECTION).count({ filter: { tenantId } })).toBe(0);
        expect(await extDb.getRepository(TEST_SUITES_COLLECTION).count({ filter: { tenantId } })).toBe(1);

        const audit = await plugin.workflowService.metadataStore.auditTenantStoreIntegrity(tenantId);
        expect(audit.healthy).toBe(true);
        expect(audit.externalStoreVerified).toBe(true);
        const suites = extDb.getRepository(TEST_SUITES_COLLECTION);
        const inserted = await suites.create({ values: { tenantId, key: 'another-api', name: 'Another API' } });
        expect(Number(inserted.get('id'))).toBeGreaterThan(suiteId);
        const next = await insertSuiteData(extDb, Number(inserted.get('id')), 'another-api.list');
        expect(next.datasetId).toBeGreaterThan(original.datasetId);
        expect(next.caseId).toBeGreaterThan(original.caseId);
        expect(next.resultId).toBeGreaterThan(original.resultId);
        expect(next.revisionId).toBeGreaterThan(original.revisionId);
        if (extDb.sequelize.getDialect() === 'postgres') {
          const qualified = extDb.utils.quoteTable(extDb.getModel(TEST_SUITES_COLLECTION).getTableName());
          await extDb.sequelize.query("SELECT setval(pg_get_serial_sequence(:qualified, 'id'), 1, false)", {
            replacements: { qualified },
          });
          const store = plugin.workflowService.metadataStore;
          expect((await store.auditTenantStoreIntegrity(tenantId)).healthy).toBe(false);
          await store.syncAndMigrateTenantStore(tenantSnapshot);
          const repaired = await suites.create({ values: { tenantId, key: 'repaired-api', name: 'Repaired API' } });
          expect(Number(repaired.get('id'))).toBeGreaterThan(Number(inserted.get('id')));
          expect((await store.auditTenantStoreIntegrity(tenantId)).healthy).toBe(true);
        }
      } finally {
        await dispose();
      }
    });

    it('recovers unmaterialized 2-DB outbox run across transient external DB outage with a single complete run history', async () => {
      const { db: extDb, schema, dispose } = createMetadataFixture(app);
      try {
        const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
        let simulateExtOutage = false;
        plugin.workflowService.metadataStore.setCustomMetadataDbResolver(async () => {
          if (simulateExtOutage) {
            throw new Error('ECONNRESET simulated external Postgres blip');
          }
          return extDb;
        });

        const rootUser = await app.db.getRepository('users').findOne();
        const adminAgent = app.agent();
        if (rootUser) await adminAgent.login(rootUser);

        const tenantModel = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
          values: {
            key: 'outbox_recovery_qa',
            name: 'Outbox Recovery QA',
            enabled: true,
            isolationMode: 'postgres_schema',
            postgresSchema: schema,
            schemaInitialized: false,
            callbackToken: 'legacy-obs-token',
          },
        });
        const tenantId = Number(tenantModel.get('id'));

        await adminAgent.resource(TEST_MANAGER_RESOURCE).initTenantSchema({ values: { tenantId } });

        const suiteRes = await adminAgent.resource(TEST_SUITES_COLLECTION).create({
          values: {
            tenantId,
            key: 'recovery-suite',
            name: 'Recovery Suite',
            kind: 'api',
            runnerMode: 'webhook_ingest',
            enabled: true,
          },
        });
        await adminAgent.resource(TEST_CASES_COLLECTION).create({
          values: {
            tenantId,
            suiteId: Number(suiteRes.body.data.id),
            code: 'TC-REC-01',
            title: 'Recovered outbox run check',
            enabled: true,
          },
        });

        // Pause workflow execution momentarily to simulate crash right between main DB commit & external DB write
        const wfPlugin = app.pm.get('workflow') as unknown as { serving: () => boolean };
        const origServing = wfPlugin.serving.bind(wfPlugin);
        wfPlugin.serving = () => false;
        simulateExtOutage = true;

        let enqueuedId = 0;
        try {
          const queued = await plugin.workflowService.enqueueRun({
            tenantId,
            triggerSource: 'manual',
            gitBranch: 'main',
            gitCommitSha: '1234567890abcdef1234567890abcdef12345678',
          });
          enqueuedId = queued.id;
        } finally {
          simulateExtOutage = false;
          wfPlugin.serving = origServing;
        }

        // Before recovery: outbox row holds pendingRunSpec on main DB, extDb has 0 runs
        const rawOutbox = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: enqueuedId });
        expect(rawOutbox?.get('materializedAt')).toBeNull();
        expect(rawOutbox?.get('pendingRunSpec')).toBeTruthy();
        expect(await extDb.getRepository(TEST_RUNS_COLLECTION).count({ filter: { id: enqueuedId } })).toBe(0);

        // Worker reconcile() materializes the exact same runId into extDb, clears pendingRunSpec, and starts the workflow!
        if (!rawOutbox) {
          throw new Error('Expected rawOutbox row to exist');
        }
        await rawOutbox.update({ createdAt: new Date(Date.now() - 60_000) }, { silent: true });
        await plugin.workflowService.reconcile();

        await waitForCondition(async () => {
          const extRun = await extDb.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: enqueuedId });
          return extRun?.get('stage') === 'waiting_callback';
        });

        await plugin.workflowService.ingestExternalResults({
          runId: enqueuedId,
          cases: [{ caseCode: 'TC-REC-01', status: 'passed', durationMs: 25 }],
          finished: true,
        });

        await waitForCondition(async () => {
          const extRun = await extDb.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: enqueuedId });
          return extRun?.get('stage') === 'completed';
        });

        expect(
          await extDb.getRepository(TEST_RUNS_COLLECTION).count({ filter: { tenantId, runKind: 'test_suite' } }),
        ).toBe(1);
        const recoveredExtRun = await extDb.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: enqueuedId });
        expect(recoveredExtRun?.get('verdict')).toBe('passed');
        const cleanedOutbox = await app.db.getRepository(TEST_RUNS_COLLECTION).findOne({ filterByTk: enqueuedId });
        expect(cleanedOutbox?.get('pendingRunSpec')).toBeNull();
        expect(cleanedOutbox?.get('materializedAt')).toBeTruthy();
      } finally {
        await dispose();
      }
    });

    it('rejects empty runs, all-skipped runs, missing required cases, and unconfigured starter submit-results nodes; enforces v2 scoped callbacks, multi-group reverse order, idempotency & conflicts', async () => {
      const plugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
      const rootUser = await app.db.getRepository('users').findOne();
      const adminAgent = app.agent();
      if (rootUser) await adminAgent.login(rootUser);

      const tenantModel = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
        values: {
          key: 'strict_gate_qa',
          name: 'Strict Gate QA',
          enabled: true,
          isolationMode: 'postgres_schema',
          postgresSchema: 'test_strict_gate',
          schemaInitialized: true,
          autoDiscoverCases: true,
          callbackToken: 'legacy-static-secret',
        },
      });
      const tenantId = Number(tenantModel.get('id'));
      const tenant = tenantModel.toJSON();

      // 1. Unconfigured starter runner workflow MUST fail with SYNTHETIC_RESULTS_FORBIDDEN (never fake green!)
      const starterWf = await plugin.workflowService.initRunnerWorkflow({ tenantId });
      const starterSuite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key: 'starter-wf-suite',
          name: 'Starter WF Suite',
          kind: 'api',
          runnerMode: 'workflow_dispatch',
          executionWorkflowKey: starterWf.workflowKey,
          enabled: true,
        },
      });
      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(starterSuite.get('id')),
          code: 'TC-STARTER-01',
          title: 'Must not pass synthetically',
          enabled: true,
        },
      });

      const starterRun = await plugin.workflowService.enqueueRun({
        tenantId,
        suiteId: Number(starterSuite.get('id')),
        triggerSource: 'ci_gate',
      });
      await waitForCondition(async () => {
        const r = await plugin.workflowService.getRunById(starterRun.id);
        return r?.stage === 'completed';
      });
      const starterSettled = await plugin.workflowService.getRunById(starterRun.id);
      expect(starterSettled?.verdict).toBe('error');
      expect(starterSettled?.verdictReasonCode).toBe('SYNTHETIC_RESULTS_FORBIDDEN');
      expect(starterSettled?.summaryMetrics?.passRate).toBeNull();

      // Disable starter suite and create two required passive suites (2 runner groups)
      await starterSuite.update({ enabled: false });

      const groupASuite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key: 'api-group-a',
          name: 'API Group A',
          kind: 'api',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });
      const groupBSuite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key: 'e2e-group-b',
          name: 'E2E Group B',
          kind: 'e2e_ui',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });

      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(groupASuite.get('id')),
          code: 'TC-GRP-A1',
          title: 'Required API Case A1',
          enabled: true,
        },
      });
      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(groupBSuite.get('id')),
          code: 'TC-GRP-B1',
          title: 'Required E2E Case B1',
          enabled: true,
        },
      });

      // 2. All-skipped run -> verdict='error', reasonCode='ALL_CASES_SKIPPED', passRate=null
      const skippedRun = await plugin.workflowService.enqueueRun({
        tenantId,
        suiteId: Number(groupASuite.get('id')),
        triggerSource: 'ci_gate',
      });
      await waitForCondition(
        async () => (await plugin.workflowService.getRunById(skippedRun.id))?.stage === 'waiting_callback',
      );
      await plugin.workflowService.ingestExternalResults({
        runId: skippedRun.id,
        cases: [{ caseCode: 'TC-GRP-A1', status: 'skipped' }],
        finished: true,
      });
      await waitForCondition(
        async () => (await plugin.workflowService.getRunById(skippedRun.id))?.stage === 'completed',
      );
      const skippedSettled = await plugin.workflowService.getRunById(skippedRun.id);
      expect(skippedSettled?.verdict).toBe('error');
      expect(skippedSettled?.verdictReasonCode).toBe('ALL_CASES_SKIPPED');
      expect(skippedSettled?.summaryMetrics?.passRate).toBeNull();

      // Overview KPI latestPassRate is null when latest completed run had 0 executed cases
      const overviewAfterSkipped = await adminAgent.resource(TEST_MANAGER_RESOURCE).getReportOverview({ tenantId });
      expect(overviewAfterSkipped.status).toBe(200);
      expect(overviewAfterSkipped.body.data.kpis.latestPassRate).toBeNull();
      expect(overviewAfterSkipped.body.data.kpis.totalCasesExecuted).toBe(0);
      expect(overviewAfterSkipped.body.data.kpis.passRateDelta).toBeNull();
      expect(overviewAfterSkipped.body.data.suiteBreakdown).toContainEqual(
        expect.objectContaining({
          suiteKey: 'api-group-a',
          lastStatus: 'skipped',
          skippedCases: 1,
          passedCases: 0,
          failedCases: 0,
          flakyCases: 0,
        }),
      );
      expect(overviewAfterSkipped.body.data.commitTrend.at(-1)).toMatchObject({
        runId: skippedRun.id,
        skipped: 1,
        passed: 0,
        failed: 0,
        flaky: 0,
      });

      // 3. Missing required case -> verdict='error', reasonCode='MISSING_REQUIRED_CASES'
      const partialRun = await plugin.workflowService.enqueueRun({
        tenantId,
        triggerSource: 'ci_gate',
      });
      await waitForCondition(
        async () => (await plugin.workflowService.getRunById(partialRun.id))?.stage === 'waiting_callback',
      );
      await plugin.workflowService.ingestExternalResults({
        runId: partialRun.id,
        groupId: 'ingest:api-group-a',
        cases: [{ caseCode: 'TC-GRP-A1', status: 'passed' }],
        groupFinished: true,
      });
      await plugin.workflowService.ingestExternalResults({
        runId: partialRun.id,
        groupId: 'ingest:e2e-group-b',
        cases: [{ caseCode: 'UNDECLARED-EXTRA', status: 'passed' }],
        groupFinished: true,
      });
      await waitForCondition(
        async () => (await plugin.workflowService.getRunById(partialRun.id))?.stage === 'completed',
      );
      const partialSettled = await plugin.workflowService.getRunById(partialRun.id);
      expect(partialSettled?.verdict).toBe('error');
      expect(partialSettled?.verdictReasonCode).toBe('MISSING_REQUIRED_CASES');

      // 4. Scoped v2 callback contract: two groups in reverse order + replay idempotency + conflict + late callback
      const gatedRun = await plugin.workflowService.enqueueRun({
        tenantId,
        triggerSource: 'ci_gate',
        requireScopedToken: true,
      });
      await waitForCondition(
        async () => (await plugin.workflowService.getRunById(gatedRun.id))?.stage === 'waiting_callback',
      );

      // Legacy static token MUST be rejected when requireScopedToken=true
      const legacyRejected = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', 'legacy-static-secret')
        .send({
          runId: gatedRun.id,
          groupId: 'ingest:e2e-group-b',
          reportId: 'rep-b-1',
          sequence: 1,
          groupFinished: true,
          cases: [{ caseCode: 'TC-GRP-B1', status: 'passed' }],
        });
      expect(legacyRejected.status).toBe(401);

      const manifestA = await adminAgent.resource(TEST_MANAGER_RESOURCE).issueRunnerManifest({
        values: { runId: gatedRun.id, groupId: 'ingest:api-group-a' },
      });
      expect(manifestA.status).toBe(200);
      expect(manifestA.body.data.cases).toMatchObject([{ caseCode: 'TC-GRP-A1' }]);
      const tokenGroupA = manifestA.body.data.scopedCallbackToken;
      expect(tokenGroupA).toBeTruthy();
      const tokenGroupB = await plugin.workflowService.mintScopedCallbackToken({
        tenant,
        runId: gatedRun.id,
        groupId: 'ingest:e2e-group-b',
        attempt: 1,
      });

      // Group A token cannot submit for Group B
      const crossGroupRejected = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenGroupA)
        .send({
          runId: gatedRun.id,
          groupId: 'ingest:e2e-group-b',
          reportId: 'rep-b-1',
          sequence: 1,
          groupFinished: true,
          cases: [{ caseCode: 'TC-GRP-B1', status: 'passed' }],
        });
      expect(crossGroupRejected.status).toBe(401);

      const invalidReport = {
        runId: gatedRun.id,
        groupId: 'ingest:api-group-a',
        attempt: 1,
        reportId: 'rejected',
        sequence: 1,
        groupFinished: true,
        cases: [{ caseCode: 'TC-GRP-A1', status: 'passed' as const }],
      };
      await expect(plugin.workflowService.ingestExternalResults({ ...invalidReport, sequence: 2 })).rejects.toThrow(
        /does not follow/,
      );
      await expect(
        plugin.workflowService.ingestExternalResults({
          ...invalidReport,
          cases: [...invalidReport.cases, { caseCode: 'TC-GRP-B1', status: 'passed' }],
        }),
      ).rejects.toThrow(/outside the assigned group/);
      expect(await app.db.getRepository(TEST_CASE_RESULTS_COLLECTION).count({ filter: { runId: gatedRun.id } })).toBe(
        0,
      );
      expect((await plugin.workflowService.getRunById(gatedRun.id))?.ingestReceipts ?? []).toHaveLength(0);

      // Group B reports FIRST (reverse order) -> run MUST remain in waiting_callback!
      const groupBResp = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenGroupB)
        .send({
          runId: gatedRun.id,
          groupId: 'ingest:e2e-group-b',
          reportId: 'rep-b-1',
          sequence: 1,
          groupFinished: true,
          cases: [{ caseCode: 'TC-GRP-B1', status: 'passed', durationMs: 120 }],
        });
      expect(groupBResp.status).toBe(200);
      expect((await plugin.workflowService.getRunById(gatedRun.id))?.stage).toBe('waiting_callback');

      // Exact replay of rep-b-1 returns 200 idempotently without duplicating testCaseResults
      const replaySameResp = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenGroupB)
        .send({
          runId: gatedRun.id,
          groupId: 'ingest:e2e-group-b',
          reportId: 'rep-b-1',
          sequence: 1,
          groupFinished: true,
          cases: [{ caseCode: 'TC-GRP-B1', status: 'passed', durationMs: 120 }],
        });
      expect(replaySameResp.status).toBe(200);
      expect(await app.db.getRepository(TEST_CASE_RESULTS_COLLECTION).count({ filter: { runId: gatedRun.id } })).toBe(
        1,
      );

      // Conflicting payload under same reportId 'rep-b-1' returns 409 Conflict
      const replayConflictResp = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenGroupB)
        .send({
          runId: gatedRun.id,
          groupId: 'ingest:e2e-group-b',
          reportId: 'rep-b-1',
          sequence: 1,
          groupFinished: true,
          cases: [{ caseCode: 'TC-GRP-B1', status: 'failed', durationMs: 120 }],
        });
      expect(replayConflictResp.status).toBe(409);

      // Group A reports SECOND -> all groups finished & all required cases present -> run settles to passed!
      const groupAResp = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenGroupA)
        .send({
          runId: gatedRun.id,
          groupId: 'ingest:api-group-a',
          reportId: 'rep-a-1',
          sequence: 1,
          groupFinished: true,
          cases: [{ caseCode: 'TC-GRP-A1', status: 'passed', durationMs: 45 }],
        });
      expect(groupAResp.status).toBe(200);

      await waitForCondition(async () => (await plugin.workflowService.getRunById(gatedRun.id))?.stage === 'completed');
      const finalGated = await plugin.workflowService.getRunById(gatedRun.id);
      expect(finalGated?.verdict).toBe('passed');
      expect(finalGated?.verdictReasonCode).toBe('ALL_REQUIRED_PASSED');
      expect(finalGated?.summaryMetrics?.passRate).toBe(100);

      // Late new report after run closed -> 409 Conflict!
      const lateReportResp = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenGroupA)
        .send({
          runId: gatedRun.id,
          groupId: 'ingest:api-group-a',
          reportId: 'rep-a-late-2',
          sequence: 2,
          groupFinished: true,
          cases: [{ caseCode: 'TC-GRP-A1', status: 'failed' }],
        });
      expect(lateReportResp.status).toBe(409);
    });
  });
});
