/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { resolveRunnerConfig, rewriteDockerLoopbackUrl } from '../config';
import { NocoBaseRunnerClient } from '../nocobase-client';
import { runPlaywrightOrchestrator } from '../orchestrator';
import {
  buildPlaywrightFilterFromManifest,
  mapPlaywrightJsonToIngestCases,
  NOCOBASE_EVIDENCE_CONTENT_TYPE,
} from '../report-mapper';
import type {
  ExternalIngestRunPayload,
  HttpFetchFn,
  NocoBaseEvidencePayload,
  PlaywrightJsonReport,
  PlaywrightJsonResult,
  TestRunManifest,
} from '../types';

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

describe('config & Docker URL normalization', () => {
  it('rewrites localhost callback/manifest URLs to internal Docker NocoBase service origin', () => {
    const rewritten = rewriteDockerLoopbackUrl(
      'http://localhost:13000/api/testManager:getRunManifest?runId=88&groupId=launcher%3Acluster_ephemeral',
      'http://nocobase-app:13000',
    );
    assert.equal(
      rewritten,
      'http://nocobase-app:13000/api/testManager:getRunManifest?runId=88&groupId=launcher%3Acluster_ephemeral',
    );

    const externalUntouched = rewriteDockerLoopbackUrl(
      'https://qa.example.com/api/testManager:ingestResults',
      'http://nocobase-app:13000',
    );
    assert.equal(externalUntouched, 'https://qa.example.com/api/testManager:ingestResults');
  });

  it('defaults waitMode to callback when NOCOBASE_REPORT_URL + TEST_RUN_ID exist, else container_exit_zero', () => {
    const ciCfg = resolveRunnerConfig(
      [],
      {
        TEST_RUN_ID: '105',
        RUNNER_GROUP_ID: 'launcher:cluster_ephemeral',
        RUNNER_ATTEMPT: '2',
        NOCOBASE_INTERNAL_URL: 'http://app-main:13000',
        NOCOBASE_MANIFEST_URL: 'http://127.0.0.1:13000/api/testManager:getRunManifest?runId=105',
        NOCOBASE_REPORT_URL: 'http://127.0.0.1:13000/api/testManager:ingestResults',
        NOCOBASE_REPORT_TOKEN: 'tmcb_v2.claims.sig',
      },
      PROJECT_ROOT,
    );

    assert.equal(ciCfg.waitMode, 'callback');
    assert.equal(ciCfg.attempt, 2);
    assert.equal(ciCfg.groupId, 'launcher:cluster_ephemeral');
    assert.equal(ciCfg.manifestUrl, 'http://app-main:13000/api/testManager:getRunManifest?runId=105');
    assert.equal(ciCfg.reportUrl, 'http://app-main:13000/api/testManager:ingestResults');

    const localCfg = resolveRunnerConfig([], {}, PROJECT_ROOT);
    assert.equal(localCfg.waitMode, 'container_exit_zero');
  });
});

describe('manifest filter & Playwright report mapping', () => {
  it('runs full baked suite when manifest has zero catalog cases (auto-discovery mode)', () => {
    const emptyManifest: TestRunManifest = {
      runId: 12,
      tenantId: 1,
      tenantKey: 'qa',
      postgresSchema: 'tm_ci_12',
      callbackUrl: 'http://nocobase-app:13000/api/testManager:ingestResults',
      manifestUrl: 'http://nocobase-app:13000/api/testManager:getRunManifest?runId=12',
      cases: [],
    };
    const selection = buildPlaywrightFilterFromManifest({
      manifest: emptyManifest,
      selectiveFilterEnabled: true,
      projectRoot: PROJECT_ROOT,
    });
    assert.equal(selection.grep, undefined);
    assert.deepEqual(selection.specFiles, []);
  });

  it('inlines the resolved case for remote Playwright JSON ingestion when only grep matches', () => {
    const result: PlaywrightJsonResult = {
      status: 'passed',
      attachments: [{ contentType: 'image/png', path: 'receipt.png' }],
    };
    const report = {
      suites: [{ specs: [{ title: 'create order', tests: [{ results: [result] }] }] }],
    };
    const manifest: TestRunManifest = {
      runId: 14,
      tenantId: 1,
      tenantKey: 'qa',
      postgresSchema: 'tm_ci_14',
      callbackUrl: 'http://qa/report',
      manifestUrl: 'http://qa/manifest',
      cases: [
        {
          caseId: 9,
          caseCode: 'orders.create',
          title: 'Catalog order',
          suiteId: 3,
          suiteKey: 'orders',
          suiteKind: 'api',
          runnerMode: 'webhook_ingest',
          playwrightGrep: 'create order',
        },
      ],
    };
    const native = mapPlaywrightJsonToIngestCases(report, { manifest, inlineEvidence: true });
    assert.equal(result.attachments?.[0]?.path, 'receipt.png');
    assert.equal(result.attachments?.[1]?.contentType, NOCOBASE_EVIDENCE_CONTENT_TYPE);
    const body = Buffer.from(result.attachments?.[1]?.body ?? '', 'base64').toString('utf8');
    assert.deepEqual(JSON.parse(body), {
      caseCode: native.cases[0]?.caseCode,
      caseTitle: 'Catalog order',
      suiteKey: 'orders',
      suiteKind: 'api',
    });
    assert.equal(native.cases[0]?.caseCode, 'orders.create');
  });

  it('extracts multi-layer evidence, actualOutput, flaky status, and matches manifest caseCode', () => {
    const evidence: NocoBaseEvidencePayload = {
      caseCode: 'TC-SMOKE-APP-INFO',
      suiteKey: 'nocobase_api_smoke',
      suiteKind: 'api',
      actualOutput: { httpStatus: 200, hasVersion: true },
      steps: [
        {
          index: 1,
          name: 'Request GET /api/app:getInfo',
          action: 'api',
          passed: true,
          durationMs: 18,
        },
      ],
      consoleErrors: ['[console.error] benign warning'],
    };

    const sampleReport: PlaywrightJsonReport = {
      suites: [
        {
          title: 'smoke/health-and-api.spec.ts',
          file: 'smoke/health-and-api.spec.ts',
          suites: [
            {
              title: 'NocoBase Core API Smoke Suite',
              specs: [
                {
                  title: '[TC-SMOKE-APP-INFO] @smoke Verify app:getInfo returns healthy version metadata',
                  ok: true,
                  tests: [
                    {
                      projectName: 'chromium',
                      expectedStatus: 'passed',
                      status: 'flaky',
                      results: [
                        { status: 'failed', duration: 30, error: { message: 'Socket hang up' } },
                        {
                          status: 'passed',
                          duration: 25,
                          attachments: [
                            {
                              name: 'nocobase-evidence',
                              contentType: NOCOBASE_EVIDENCE_CONTENT_TYPE,
                              body: Buffer.from(JSON.stringify(evidence), 'utf8').toString('base64'),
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
        },
      ],
    };

    const mapped = mapPlaywrightJsonToIngestCases(sampleReport);
    assert.equal(mapped.cases.length, 1);
    const first = mapped.cases[0];
    assert.equal(first.caseCode, 'TC-SMOKE-APP-INFO');
    assert.equal(first.status, 'flaky');
    assert.equal(first.durationMs, 55);
    assert.deepEqual(first.actualOutput, { httpStatus: 200, hasVersion: true });
    assert.equal(first.artifacts?.steps?.length, 1);
    assert.deepEqual(first.artifacts?.consoleErrors, ['[console.error] benign warning']);
  });
});

describe('orchestrator end-to-end callback contract', () => {
  it('fails unexpected HTTP errors and redirects, and supports explicitly expected errors in API cases', async () => {
    const target = createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/orders' });
      } else {
        res.writeHead(req.url === '/orders' ? 201 : 404, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ path: req.url }));
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    try {
      const address = target.address();
      assert.ok(address && typeof address !== 'string');
      const cases = [
        { caseCode: 'orders.new', endpointPath: '/orders' },
        { caseCode: 'orders.missing', endpointPath: '/missing' },
        { caseCode: 'orders.negative', endpointPath: '/missing', expectedHttpStatus: 404 },
        { caseCode: 'orders.redirect', endpointPath: '/redirect' },
      ].map((item) => ({ ...item, suiteKind: 'api', title: item.caseCode, httpMethod: 'POST' }));
      const posts: ExternalIngestRunPayload[] = [];
      const client = new NocoBaseRunnerClient({
        fetchFn: async (_, init) => {
          if (init?.method === 'POST') posts.push(JSON.parse(String(init.body)));
          return { ok: true, status: 200, text: async () => JSON.stringify({ cases }) };
        },
      });
      const cfg = resolveRunnerConfig(
        [],
        {
          TEST_RUN_ID: '44',
          TARGET_BASE_URL: `http://127.0.0.1:${address.port}`,
          NOCOBASE_MANIFEST_URL: 'http://qa/manifest',
          NOCOBASE_REPORT_URL: 'http://qa/report',
          PLAYWRIGHT_WORKERS: '1',
        },
        PROJECT_ROOT,
      );
      const summary = await runPlaywrightOrchestrator(cfg, { client });
      assert.equal(summary.failedCases, 2);
      assert.equal(summary.passedCases, 2);
      const byCode = new Map(posts[0].cases?.map((c) => [c.caseCode, c]));
      assert.equal(byCode.get('orders.new')?.status, 'passed');
      assert.equal(byCode.get('orders.missing')?.status, 'failed');
      assert.equal(byCode.get('orders.missing')?.artifacts?.steps?.[0]?.passed, false);
      assert.match(byCode.get('orders.missing')?.errorMessage ?? '', /HTTP 404/);
      assert.equal(byCode.get('orders.negative')?.status, 'passed');
      assert.deepEqual(byCode.get('orders.negative')?.actualOutput, { path: '/missing' });
      assert.equal(byCode.get('orders.redirect')?.status, 'failed');
    } finally {
      target.close();
    }
  });

  it('fetches wrapped manifest, retries transient 503 with identical idempotent reportId, and exits 0 in callback mode on test failure', async () => {
    const submittedPayloads: ExternalIngestRunPayload[] = [];
    const seenTokens: string[] = [];
    let postCallCount = 0;

    const mockFetch: HttpFetchFn = async (url, init) => {
      seenTokens.push(init?.headers?.['x-test-callback-token'] || '');
      if (url.includes('getRunManifest')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              data: {
                version: 2,
                runId: 77,
                tenantId: 3,
                tenantKey: 'orders_qa',
                groupId: 'launcher:cluster_ephemeral',
                attempt: 1,
                targetBaseUrl: 'http://qa-app:13000',
                postgresSchema: 'tm_ci_77',
                callbackUrl: 'http://nocobase-app:13000/api/testManager:ingestResults',
                manifestUrl: 'http://nocobase-app:13000/api/testManager:getRunManifest?runId=77',
                cases: [
                  {
                    caseId: 501,
                    caseCode: 'TC-E2E-WEB-SHELL',
                    title: 'Web shell loads cleanly',
                    suiteId: 10,
                    suiteKey: 'nocobase_ui_smoke',
                    suiteKind: 'e2e_ui',
                    runnerMode: 'webhook_ingest',
                    playwrightGrep: 'TC-E2E-WEB-SHELL',
                  },
                ],
              } satisfies TestRunManifest,
            }),
        };
      }

      postCallCount += 1;
      const body = JSON.parse(String(init?.body || '{}')) as ExternalIngestRunPayload;
      submittedPayloads.push(body);
      if (postCallCount === 1) {
        return {
          ok: false,
          status: 503,
          text: async () => 'Service temporarily unavailable',
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: { id: 77, stage: 'completed' } }),
      };
    };

    const client = new NocoBaseRunnerClient({ fetchFn: mockFetch, baseRetryDelayMs: 5 });
    const cfg = resolveRunnerConfig(
      [],
      {
        TEST_RUN_ID: '77',
        RUNNER_GROUP_ID: 'launcher:cluster_ephemeral',
        RUNNER_ATTEMPT: '1',
        TEST_TENANT_KEY: 'orders_qa',
        PG_SCHEMA: 'tm_ci_77',
        NOCOBASE_MANIFEST_URL: 'http://nocobase-app:13000/api/testManager:getRunManifest?runId=77',
        NOCOBASE_REPORT_URL: 'http://nocobase-app:13000/api/testManager:ingestResults',
        NOCOBASE_REPORT_TOKEN: 'tmcb_v2.mockclaims.mocksig',
      },
      PROJECT_ROOT,
    );

    const summary = await runPlaywrightOrchestrator(cfg, {
      client,
      spawnPlaywright: async ({ env }) => {
        const outPath = String(env.PLAYWRIGHT_JSON_OUTPUT_NAME);
        const fakeReport: PlaywrightJsonReport = {
          suites: [
            {
              title: 'e2e/admin-shell.spec.ts',
              file: 'e2e/admin-shell.spec.ts',
              specs: [
                {
                  title: '[TC-E2E-WEB-SHELL] Web shell loads cleanly',
                  ok: false,
                  tests: [
                    {
                      projectName: 'chromium',
                      expectedStatus: 'passed',
                      status: 'unexpected',
                      results: [
                        {
                          status: 'failed',
                          duration: 412,
                          error: {
                            message: 'Expected HTTP 200, received 500',
                            stack: 'Error: Expected HTTP 200...',
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        };
        fs.writeFileSync(outPath, JSON.stringify(fakeReport), 'utf8');
        return { exitCode: 1, stdoutTail: '1 failed', stderrTail: '' };
      },
    });

    assert.equal(summary.targetBaseUrl, 'http://qa-app:13000');
    assert.equal(summary.totalCases, 1);
    assert.equal(summary.failedCases, 1);
    assert.equal(summary.callbackSubmitted, true);
    // Must exit 0 in callback mode once NocoBase accepts the failure report
    assert.equal(summary.processExitCode, 0);

    // Retry must reuse the exact same reportId for idempotency in TestWorkflowService
    assert.equal(submittedPayloads.length, 2);
    assert.equal(submittedPayloads[0].reportId, submittedPayloads[1].reportId);
    assert.equal(submittedPayloads[1].groupId, 'launcher:cluster_ephemeral');
    assert.equal(submittedPayloads[1].attempt, 1);
    assert.equal(submittedPayloads[1].sequence, 1);
    assert.equal(submittedPayloads[1].groupFinished, true);
    assert.equal(submittedPayloads[1].finished, true);
    assert.equal(submittedPayloads[1].cases?.[0]?.caseCode, 'TC-E2E-WEB-SHELL');
    assert.equal(submittedPayloads[1].cases?.[0]?.status, 'failed');
    assert.ok(seenTokens.every((t) => t === 'tmcb_v2.mockclaims.mocksig'));
  });
});
