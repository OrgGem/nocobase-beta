/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Database } from '@nocobase/database';
import { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { Sequelize } from 'sequelize';
import ScrubStackSnapshots from '../migrations/20261224000001-scrub-stack-snapshots';
import PluginTestManagerServer, {
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASET_REVISIONS_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_RESOURCE,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  type TestTenantRecord,
} from '../../../../plugin-test-manager/src/server';
import {
  AGENT_LOOP_PATTERNS_COLLECTION,
  AGENT_LOOP_RUNS_COLLECTION,
  CI_GATE_RUNS_COLLECTION,
  CI_GIT_FEEDBACK_OUTBOX_COLLECTION,
  CI_MANAGER_ACL_SNIPPET,
  CI_MANAGED_WORKFLOW_KEY,
  CI_MANAGER_RESOURCE,
  CI_PIPELINES_COLLECTION,
  GIT_ACCOUNTS_COLLECTION,
  GIT_REPOSITORIES_COLLECTION,
  GIT_REVIEW_REQUESTS_COLLECTION,
  PORTAINER_INSTANCES_COLLECTION,
  PORTAINER_PIPELINE_RUNS_COLLECTION,
  PORTAINER_PIPELINES_COLLECTION,
  SECRET_MASK,
  TEST_TENANTS_COLLECTION,
} from '../../shared/constants';
import PluginWorkflowCiServer from '../plugin';

async function waitForCondition(predicate: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 60);
    });
  }
  throw new Error('Timed out waiting for CI Gate workflow condition');
}

function readEnvValueFromContainerCreate(body: Record<string, unknown>, key: string): string {
  const envArr = Array.isArray(body.Env) ? (body.Env as string[]) : [];
  const prefix = `${key}=`;
  const entry = envArr.find((item) => typeof item === 'string' && item.startsWith(prefix));
  return entry ? entry.slice(prefix.length) : '';
}

describe('plugin-workflow-ci v0.2.0 Hardened Quality Gate, QA Lease, CAS Approval & Auto-Rollback', () => {
  let app: MockServer;
  let mockServer: http.Server;
  let mockOrigin = '';

  let githubStatuses: Array<{ sha: string; body: Record<string, unknown> }> = [];
  let githubComments: Array<{ id: number; body: string }> = [];
  let failNextGithubStatus = false;
  let remoteBranchHeads: Record<string, string> = {};
  let mergedHead = true;

  let dockerDaemonIdByEndpoint: Record<number, string> = { 3: 'ENGINE-SHARED-03', 9: 'ENGINE-OTHER-09' };
  let qaStackUpdates: Array<{ body: Record<string, unknown>; at: number }> = [];
  let createdContainers: Array<{ url: string; body: Record<string, unknown>; at: number }> = [];
  let deletedContainers: string[] = [];
  let promotedStacks: Array<{ url: string; body: Record<string, unknown> }> = [];

  let currentQaImage = 'registry/orders:initial';
  let currentQaImageId = 'sha256:0000initial00000000000000000000000000000000000000000000000000000';
  let currentProdEnv: Array<{ name: string; value: string }> = [
    { name: 'NODE_ENV', value: 'production' },
    { name: 'VERIFIED_IMAGE_TAG', value: 'lkg-000' },
  ];
  let currentProdCompose = 'services:\n  orders:\n    image: registry/orders:${VERIFIED_IMAGE_TAG}';
  let currentProdImage = 'registry/orders:lkg-000';
  let currentProdImageId = 'sha256:aaaa000000000000000000000000000000000000000000000000000000000000';
  let currentProdHealthy = true;

  let imageIdByTag: Record<string, string> = {};
  let unhealthyTags = new Set<string>();

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = parsedUrl.pathname;

        // GitHub Branch HEAD verification API
        const branchMatch = /^\/api\/v3\/repos\/org\/orders\/branches\/(.+)$/.exec(pathname);
        if (branchMatch && req.method === 'GET') {
          const branch = decodeURIComponent(branchMatch[1]);
          const sha = remoteBranchHeads[branch];
          if (!sha) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Branch not found' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: branch, protected: branch === 'main', commit: { sha } }));
          return;
        }
        const mergeMatch = /^\/api\/v3\/repos\/org\/orders\/commits\/([a-f0-9]+)\/pulls$/.exec(pathname);
        if (mergeMatch && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                merged_at: mergedHead ? '2026-12-01T00:00:00Z' : null,
                base: { ref: 'main' },
                merge_commit_sha: mergeMatch[1],
              },
            ]),
          );
          return;
        }

        // GitHub Commit Status API
        const statusMatch = /^\/api\/v3\/repos\/org\/orders\/statuses\/([a-zA-Z0-9_-]+)$/.exec(pathname);
        if (statusMatch && req.method === 'POST') {
          if (failNextGithubStatus) {
            failNextGithubStatus = false;
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Simulated GitHub 502' }));
            return;
          }
          githubStatuses.push({
            sha: statusMatch[1],
            body: JSON.parse(rawBody) as Record<string, unknown>,
          });
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ state: 'ok' }));
          return;
        }

        // GitHub PR Issue Comments list (paginated!) / create / patch
        if (pathname === '/api/v3/repos/org/orders/issues/19/comments' && req.method === 'GET') {
          const perPage = Number(parsedUrl.searchParams.get('per_page') || 30);
          const page = Number(parsedUrl.searchParams.get('page') || 1);
          const start = (page - 1) * perPage;
          const slice = githubComments.slice(start, start + perPage);
          const hasMore = start + perPage < githubComments.length;
          res.writeHead(200, {
            'Content-Type': 'application/json',
            ...(hasMore
              ? {
                  Link: `<${mockOrigin}/api/v3/repos/org/orders/issues/19/comments?per_page=${perPage}&page=${
                    page + 1
                  }>; rel="next"`,
                }
              : {}),
          });
          res.end(JSON.stringify(slice));
          return;
        }
        if (pathname === '/api/v3/repos/org/orders/issues/19/comments' && req.method === 'POST') {
          const parsed = JSON.parse(rawBody) as { body: string };
          const created = { id: 500 + githubComments.length + 1, body: parsed.body };
          githubComments.push(created);
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(created));
          return;
        }
        const patchCommentMatch = /^\/api\/v3\/repos\/org\/orders\/issues\/comments\/(\d+)$/.exec(pathname);
        if (patchCommentMatch && req.method === 'PATCH') {
          const id = Number(patchCommentMatch[1]);
          const parsed = JSON.parse(rawBody) as { body: string };
          const found = githubComments.find((c) => c.id === id);
          if (found) found.body = parsed.body;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id, body: parsed.body }));
          return;
        }

        // Portainer Docker Info API
        const infoMatch = /^\/api\/endpoints\/(\d+)\/docker\/info$/.exec(pathname);
        if (infoMatch && req.method === 'GET') {
          const ep = Number(infoMatch[1]);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ID: dockerDaemonIdByEndpoint[ep] || `ENGINE-${ep}`,
              Architecture: 'x86_64',
              OSType: 'linux',
            }),
          );
          return;
        }

        // Portainer Docker Images list (used for LKG rollback snapshot verification)
        if (pathname === '/api/endpoints/3/docker/images/json' && req.method === 'GET') {
          const items = Object.entries(imageIdByTag).map(([tag, id]) => ({
            Id: id,
            RepoTags: [`registry/orders:${tag}`],
            RepoDigests: [],
          }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(items));
          return;
        }

        // Portainer One-shot Ephemeral Container API
        if (pathname === '/api/endpoints/3/docker/containers/create' && req.method === 'POST') {
          const cid = `ephemeral_cnt_${createdContainers.length + 1}`;
          createdContainers.push({
            url: req.url || '',
            body: JSON.parse(rawBody) as Record<string, unknown>,
            at: Date.now(),
          });
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: cid }));
          return;
        }
        if (
          /^\/api\/endpoints\/3\/docker\/containers\/ephemeral_cnt_\d+\/start$/.test(pathname) &&
          req.method === 'POST'
        ) {
          res.writeHead(204);
          res.end();
          return;
        }
        if (
          /^\/api\/endpoints\/3\/docker\/containers\/ephemeral_cnt_\d+\/logs$/.test(pathname) &&
          req.method === 'GET'
        ) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(Buffer.from('Runner executed required test suite cleanly\n', 'utf8'));
          return;
        }
        if (/^\/api\/endpoints\/3\/docker\/containers\/ephemeral_cnt_\d+$/.test(pathname) && req.method === 'DELETE') {
          deletedContainers.push(req.url || '');
          res.writeHead(204);
          res.end();
          return;
        }

        // Portainer QA Stack #50 API
        if (pathname === '/api/stacks/50' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ Id: 50, Name: 'orders-qa', EndpointId: 3, Env: [{ name: 'NODE_ENV', value: 'test' }] }),
          );
          return;
        }
        if (pathname === '/api/stacks/50/file' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              StackFileContent: 'services:\n  orders:\n    image: registry/orders:${VERIFIED_IMAGE_TAG}',
            }),
          );
          return;
        }
        if (pathname === '/api/stacks/50' && req.method === 'PUT') {
          const parsed = JSON.parse(rawBody) as {
            Env?: Array<{ name: string; value: string }>;
          };
          qaStackUpdates.push({ body: parsed as unknown as Record<string, unknown>, at: Date.now() });
          const tagPair = (parsed.Env || []).find((e) => e.name === 'VERIFIED_IMAGE_TAG');
          const tag = tagPair?.value || 'latest';
          currentQaImage = `registry/orders:${tag}`;
          currentQaImageId = imageIdByTag[tag] || `sha256:unknown_${tag}`;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 50, Name: 'orders-qa' }));
          return;
        }

        // Portainer Production Runtime Stack #99 API
        if (pathname === '/api/stacks/99' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 99, Name: 'orders-production', EndpointId: 3, Env: currentProdEnv }));
          return;
        }
        if (pathname === '/api/stacks/99/file' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ StackFileContent: currentProdCompose }));
          return;
        }
        if (pathname === '/api/stacks/99' && req.method === 'PUT') {
          const parsed = JSON.parse(rawBody) as {
            StackFileContent?: string;
            Env?: Array<{ name: string; value: string }>;
          };
          promotedStacks.push({
            url: req.url || '',
            body: parsed as unknown as Record<string, unknown>,
          });
          if (typeof parsed.StackFileContent === 'string') {
            currentProdCompose = parsed.StackFileContent;
          }
          if (Array.isArray(parsed.Env)) {
            currentProdEnv = parsed.Env;
          }
          const tagPair = currentProdEnv.find((e) => e.name === 'VERIFIED_IMAGE_TAG');
          const tag = tagPair?.value || 'lkg-000';
          currentProdImage = `registry/orders:${tag}`;
          currentProdImageId = imageIdByTag[tag] || `sha256:unknown_${tag}`;
          currentProdHealthy = !unhealthyTags.has(tag);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 99, Name: 'orders-production' }));
          return;
        }

        // Portainer Containers List & Inspect for QA (#50) and Prod (#99)
        if (pathname === '/api/endpoints/3/docker/containers/json' && req.method === 'GET') {
          const filters = parsedUrl.searchParams.get('filters') || '';
          if (filters.includes('orders-qa')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify([
                {
                  Id: 'qa_orders_cnt_001',
                  Names: ['/orders-qa-orders-1'],
                  Image: currentQaImage,
                  ImageID: currentQaImageId,
                  State: 'running',
                  Status: 'Up 5 seconds (healthy)',
                  Labels: {
                    'com.docker.compose.project': 'orders-qa',
                    'com.docker.compose.service': 'orders',
                  },
                },
              ]),
            );
            return;
          }
          if (filters.includes('orders-production')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify([
                {
                  Id: 'prod_orders_cnt_001',
                  Names: ['/orders-production-orders-1'],
                  Image: currentProdImage,
                  ImageID: currentProdImageId,
                  State: currentProdHealthy ? 'running' : 'restarting',
                  Status: currentProdHealthy ? 'Up 10 seconds (healthy)' : 'Restarting (1) (unhealthy)',
                  Labels: {
                    'com.docker.compose.project': 'orders-production',
                    'com.docker.compose.service': 'orders',
                  },
                },
              ]),
            );
            return;
          }
        }
        if (pathname === '/api/endpoints/3/docker/containers/qa_orders_cnt_001/json' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: 'qa_orders_cnt_001',
              Name: '/orders-qa-orders-1',
              Image: currentQaImageId,
              Config: {
                Image: currentQaImage,
                Env: (qaStackUpdates.at(-1)?.body.Env as Array<{ name: string; value: string }>).map(
                  (pair) => `${pair.name}=${pair.value}`,
                ),
                Labels: { 'com.docker.compose.service': 'orders' },
              },
              State: { Status: 'running', Running: true, Health: { Status: 'healthy' } },
            }),
          );
          return;
        }

        res.writeHead(404);
        res.end('Not Found');
      });
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockServer.address() as AddressInfo;
    mockOrigin = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      mockServer.close(() => resolve());
    });
  });

  beforeEach(async () => {
    githubStatuses = [];
    githubComments = [];
    failNextGithubStatus = false;
    remoteBranchHeads = {};
    mergedHead = true;
    dockerDaemonIdByEndpoint = { 3: 'ENGINE-SHARED-03', 9: 'ENGINE-OTHER-09' };
    qaStackUpdates = [];
    createdContainers = [];
    deletedContainers = [];
    promotedStacks = [];

    currentQaImage = 'registry/orders:initial';
    currentQaImageId = 'sha256:0000initial00000000000000000000000000000000000000000000000000000';
    currentProdEnv = [
      { name: 'NODE_ENV', value: 'production' },
      { name: 'VERIFIED_IMAGE_TAG', value: 'lkg-000' },
    ];
    currentProdCompose = 'services:\n  orders:\n    image: registry/orders:${VERIFIED_IMAGE_TAG}';
    currentProdImage = 'registry/orders:lkg-000';
    currentProdImageId = 'sha256:aaaa000000000000000000000000000000000000000000000000000000000000';
    currentProdHealthy = true;
    imageIdByTag = {
      'lkg-000': 'sha256:aaaa000000000000000000000000000000000000000000000000000000000000',
    };
    unhealthyTags = new Set<string>();

    app = await getApp({
      acl: true,
      skipSupervisor: true,
      plugins: [
        'error-handler',
        'workflow-manual',
        [PluginTestManagerServer, { name: 'plugin-test-manager' }],
        [PluginWorkflowCiServer, { name: 'plugin-workflow-ci' }],
      ],
    });

    const ciPlugin = app.pm.get('plugin-workflow-ci') as PluginWorkflowCiServer;
    ciPlugin.containerService.rolloutPollIntervalMs = 50;
    ciPlugin.containerService.rolloutMaxWaitMs = 400;

    const ensureCollection = (name: string, fields: Array<Record<string, unknown>>) => {
      if (!app.db.hasCollection(name)) {
        app.db.collection({ name, fields: fields as never });
      }
    };

    ensureCollection(GIT_ACCOUNTS_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'provider', type: 'string' },
      { name: 'baseUrl', type: 'string' },
      { name: 'username', type: 'string' },
      { name: 'pat', type: 'string' },
    ]);
    ensureCollection(GIT_REPOSITORIES_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'name', type: 'string' },
      { name: 'repoUrl', type: 'string' },
      { name: 'gitAccountId', type: 'bigInt' },
    ]);
    ensureCollection(GIT_REVIEW_REQUESTS_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'repositoryId', type: 'bigInt' },
      { name: 'mrIid', type: 'bigInt' },
      { name: 'headSha', type: 'string' },
      { name: 'executionId', type: 'bigInt' },
      { name: 'payload', type: 'json' },
    ]);
    ensureCollection(PORTAINER_INSTANCES_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'name', type: 'string' },
      { name: 'baseUrl', type: 'string' },
      { name: 'apiKey', type: 'string' },
      { name: 'isDefault', type: 'boolean' },
      { name: 'enabled', type: 'boolean' },
    ]);
    ensureCollection(PORTAINER_PIPELINES_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'name', type: 'string' },
      { name: 'gitRepositoryId', type: 'bigInt' },
      { name: 'branch', type: 'string' },
      { name: 'lastKnownSha', type: 'string' },
      { name: 'deployEnabled', type: 'boolean' },
      { name: 'deployInstanceId', type: 'bigInt' },
      { name: 'deployEndpointId', type: 'bigInt' },
      { name: 'deployStackId', type: 'bigInt' },
    ]);
    ensureCollection(PORTAINER_PIPELINE_RUNS_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'pipelineId', type: 'bigInt' },
      { name: 'gitRepositoryId', type: 'bigInt' },
      { name: 'branch', type: 'string' },
      { name: 'commitSha', type: 'string' },
      { name: 'commitMessage', type: 'text' },
      { name: 'state', type: 'string' },
      { name: 'deployEnabled', type: 'boolean' },
      { name: 'appliedEnv', type: 'json' },
      { name: 'buildResult', type: 'json' },
      { name: 'deployResult', type: 'json' },
    ]);
    ensureCollection(AGENT_LOOP_PATTERNS_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'key', type: 'string' },
      { name: 'name', type: 'string' },
      { name: 'enabled', type: 'boolean' },
    ]);
    ensureCollection(AGENT_LOOP_RUNS_COLLECTION, [
      { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
      { name: 'rootRunId', type: 'string' },
      { name: 'runtimeVersion', type: 'string' },
      { name: 'patternId', type: 'bigInt' },
      { name: 'triggerType', type: 'string' },
      { name: 'triggerKey', type: 'string' },
      { name: 'status', type: 'string' },
      { name: 'goal', type: 'text' },
    ]);
    await app.db.sync();
    await app.emitAsync('afterStart', app);
  });

  afterEach(async () => {
    if (app) await app.destroy();
  });

  it('orchestrates PR webhook -> scoped v2 token -> paginated monotonic sticky comment -> verified Agent dispatch -> outbox retry -> never promotes production on PR', async () => {
    const tenantSutSqlite = new Sequelize('sqlite::memory:', { logging: false });
    const extMetadataDb = new Database({ dialect: 'sqlite', storage: ':memory:', logging: false });

    try {
      const tmPlugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
      tmPlugin.tenantSchemaService.setCustomSequelizeResolver(async () => ({
        dialect: app.db.sequelize.getDialect() === 'postgres' ? 'postgres' : 'sqlite',
        sequelize: app.db.sequelize.getDialect() === 'postgres' ? app.db.sequelize : tenantSutSqlite,
        ownConnection: false,
      }));
      tmPlugin.workflowService.metadataStore.setCustomMetadataDbResolver(async () => extMetadataDb);

      const gitAccount = await app.db.getRepository(GIT_ACCOUNTS_COLLECTION).create({
        values: {
          provider: 'github',
          baseUrl: mockOrigin,
          username: 'ci-bot',
          pat: 'ghp_test_token_123456',
        },
      });
      const gitRepo = await app.db.getRepository(GIT_REPOSITORIES_COLLECTION).create({
        values: {
          name: 'org/orders',
          repoUrl: `${mockOrigin}/org/orders.git`,
          gitAccountId: Number(gitAccount.get('id')),
        },
      });
      const portainerInst = await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).create({
        values: {
          name: 'Primary Portainer',
          baseUrl: mockOrigin,
          apiKey: 'ptr_key_abc',
          isDefault: true,
          enabled: true,
        },
      });
      await app.db.getRepository(AGENT_LOOP_PATTERNS_COLLECTION).create({
        values: {
          key: 'ci-failure-investigator',
          name: 'CI Failure Investigator',
          enabled: true,
        },
      });

      const reviewReq = await app.db.getRepository(GIT_REVIEW_REQUESTS_COLLECTION).create({
        values: {
          repositoryId: Number(gitRepo.get('id')),
          mrIid: 19,
          headSha: '1111222233334444555566667777888899990000',
          executionId: null,
          payload: { instructions: 'Check SQL injection safety.' },
        },
      });

      const tenant = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
        values: {
          key: 'orders_pr_ci',
          name: 'Orders PR CI',
          enabled: true,
          isolationMode: 'postgres_schema',
          postgresSchema: 'test_orders_pr_ci',
          schemaInitialized: false,
          autoDiscoverCases: true,
          callbackToken: 'cb-token-orders-999',
        },
      });
      const tenantId = Number(tenant.get('id'));
      const ds = await app.db.getRepository(TEST_DATASETS_COLLECTION).create({
        values: {
          tenantId,
          name: 'Order Create Baseline',
          expectedOutput: { status: 'created', fee: 10 },
        },
      });
      const suite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key: 'orders-api',
          name: 'Orders API',
          kind: 'api',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });
      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(suite.get('id')),
          datasetId: Number(ds.get('id')),
          code: 'OrdersSuite :: creates order',
          title: 'creates order',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });

      await tenant.update({ schemaInitialized: true });
      await tmPlugin.workflowService.metadataStore.syncAndMigrateTenantStore(tenant.toJSON() as TestTenantRecord);

      await app.db.getRepository('roles').create({
        values: { name: 'ci_admin', snippets: [CI_MANAGER_ACL_SNIPPET, 'pm.plugin-test-manager'] },
      });
      await app.db.getRepository('roles').create({
        values: { name: 'basic_dev', snippets: [] },
      });
      const adminUser = await app.db.getRepository('users').create({
        values: { username: 'ciadmin', roles: ['admin', 'ci_admin'] },
      });
      const devUser = await app.db.getRepository('users').create({
        values: { username: 'dev1', roles: ['basic_dev'] },
      });

      const adminAgent = app.agent();
      await adminAgent.login(adminUser);
      const devAgent = app.agent();
      await devAgent.login(devUser);

      // Seed 105 unrelated comments on PR #19 + an existing older sticky comment on page 2!
      for (let i = 1; i <= 105; i += 1) {
        githubComments.push({ id: i, body: `Review discussion comment #${i}` });
      }
      githubComments.push({
        id: 106,
        body: '<!-- nocobase-ci:pipeline=orders-pr-gate;pipelineId=1;mr=19;gateRun=0;sha=0000 -->\nOld CI summary',
      });

      const createPipeResp = await adminAgent.resource(CI_PIPELINES_COLLECTION).create({
        values: {
          key: 'orders-pr-gate',
          name: 'Orders PR Quality Gate',
          enabled: true,
          tenantId,
          gitRepositoryId: Number(gitRepo.get('id')),
          branchPattern: 'feature/*',
          triggerOnPush: true,
          triggerOnMergeRequest: true,
          webhookSecret: 'whsec_orders_hmac_key',
          runnerBackend: 'portainer_ephemeral',
          portainerInstanceId: Number(portainerInst.get('id')),
          portainerEndpointId: 3,
          runnerImage: 'node:22-alpine',
          runnerCommand: 'npm test',
          runnerNetwork: 'ci-net',
          publishCommitStatus: true,
          statusContext: 'nocobase/orders-ci',
          publishPrComment: true,
          enrichGitReview: true,
          deployGateMode: 'manual_on_diff_mismatch',
          deployStackId: 99,
          deployEndpointId: 3,
          enableAiTriage: true,
          agentLoopPatternKey: 'ci-failure-investigator',
          smokeOnClusterHotReload: true,
        },
      });
      expect(createPipeResp.status).toBe(200);
      expect(createPipeResp.body.data.webhookSecret).toBe(SECRET_MASK);

      // Simulate transient GitHub status 502 on initial pending status -> must queue into ciGitFeedbackOutbox!
      failNextGithubStatus = true;

      const prHeadSha = '1111222233334444555566667777888899990000';
      const webhookBody = {
        action: 'synchronize',
        number: 19,
        pull_request: {
          number: 19,
          state: 'open',
          title: 'Feat: raise order fee to 15',
          head: { ref: 'feature/fee-15', sha: prHeadSha },
          base: { ref: 'main', sha: 'base1122' },
        },
        repository: {
          full_name: 'org/orders',
          html_url: `${mockOrigin}/org/orders`,
        },
        sender: { login: 'alice' },
      };

      const validSig = `sha256=${createHmac('sha256', 'whsec_orders_hmac_key')
        .update(JSON.stringify(webhookBody), 'utf8')
        .digest('hex')}`;
      const okWebhookResp = await app
        .agent()
        .post(`/${CI_MANAGER_RESOURCE}:webhook?pipelineKey=orders-pr-gate`)
        .set('x-github-event', 'pull_request')
        .set('x-hub-signature-256', validSig)
        .send(webhookBody);
      expect(okWebhookResp.status).toBe(200);
      const gateRunId = Number(okWebhookResp.body.data.gateRunId);

      // Duplicate redelivery of the exact same PR webhook MUST deduplicate to the same gateRunId!
      const dupWebhookResp = await app
        .agent()
        .post(`/${CI_MANAGER_RESOURCE}:webhook?pipelineKey=orders-pr-gate`)
        .set('x-github-event', 'pull_request')
        .set('x-hub-signature-256', validSig)
        .send(webhookBody);
      expect(dupWebhookResp.status).toBe(200);
      expect(Number(dupWebhookResp.body.data.gateRunId)).toBe(gateRunId);

      await waitForCondition(async () => {
        const gr = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunId });
        return Boolean(gr?.get('testRunId')) && createdContainers.length === 1;
      });

      // Verify Git status 502 was recorded in ciGitFeedbackOutbox!
      expect(
        await app.db
          .getRepository(CI_GIT_FEEDBACK_OUTBOX_COLLECTION)
          .count({ filter: { gateRunId, status: 'pending' } }),
      ).toBe(1);

      const gateRow = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunId });
      const testRunId = Number(gateRow?.get('testRunId'));
      const scopedToken = readEnvValueFromContainerCreate(createdContainers[0].body, 'NOCOBASE_REPORT_TOKEN');
      expect(scopedToken.startsWith('tmcb_v2.')).toBe(true);

      // Legacy tenant-wide callback token MUST be rejected on gated pipeline!
      const legacyTokenIngest = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', 'cb-token-orders-999')
        .send({ runId: testRunId, cases: [], finished: true });
      expect(legacyTokenIngest.status).toBe(401);

      // Without active agent-loop-enqueue instruction, AiTriageService MUST NOT fabricate an agentLoopRuns row!
      const ingestResp = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', scopedToken)
        .send({
          runId: testRunId,
          reportId: 'rpt-pr-19-1',
          sequence: 1,
          groupFinished: true,
          cases: [
            {
              caseCode: 'OrdersSuite :: creates order',
              status: 'passed',
              durationMs: 95,
              actualOutput: { status: 'created', fee: 15 },
            },
          ],
          finished: true,
        });
      expect(ingestResp.status).toBe(200);

      await waitForCondition(async () => {
        const gr = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunId });
        return gr?.get('state') === 'waiting_approval';
      });

      const pausedGate = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunId });
      const triage = pausedGate?.get('triageResult') as {
        classification?: string;
        agentDispatched?: boolean;
        triageError?: string;
      };
      expect(triage.classification).toBe('baseline_change');
      expect(triage.agentDispatched).toBe(false);
      expect(await app.db.getRepository(AGENT_LOOP_RUNS_COLLECTION).count()).toBe(0);

      // Sticky comment #106 on page 2 was found across pagination and updated in-place (total still 106)!
      expect(githubComments).toHaveLength(106);
      expect(githubComments[105].body).toContain(`gateRun=${gateRunId}`);
      expect(githubComments[105].body).toContain('DIFF MISMATCH');

      // Enriched pending Git Review request on matching SHA
      const refreshedReviewReq = await app.db
        .getRepository(GIT_REVIEW_REQUESTS_COLLECTION)
        .findOne({ filterByTk: reviewReq.get('id') });
      expect(String((refreshedReviewReq?.get('payload') as { instructions?: string })?.instructions)).toContain(
        '[NocoBase CI Verdict on 11112222]',
      );

      // Non-admin developer cannot approve (403)
      const devApprove = await devAgent.resource(CI_MANAGER_RESOURCE).approveDiffAndPromote({ values: { gateRunId } });
      expect(devApprove.status).toBe(403);

      // Admin approves PR baseline -> testVerdict stays immutable ('diff_mismatch'), approvalState='approved', deployOutcome='not_applicable', NO production promote!
      const adminApprove = await adminAgent
        .resource(CI_MANAGER_RESOURCE)
        .approveDiffAndPromote({ values: { gateRunId } });
      expect(adminApprove.status).toBe(200);
      expect(adminApprove.body.data.state).toBe('succeeded');
      expect(adminApprove.body.data.testVerdict).toBe('diff_mismatch');
      expect(adminApprove.body.data.approvalState).toBe('approved');
      expect(adminApprove.body.data.deployOutcome).toBe('not_applicable');
      expect(promotedStacks).toHaveLength(0);
      expect(githubComments[105].body).toContain('DIFF MISMATCH (QA APPROVED)');
      expect(githubComments[105].body).not.toContain('✅');
      expect(adminApprove.body.data.commitStatusState).toBe('error');
      expect(githubStatuses.at(-1)?.body.state).toBe('error');

      const ciPlugin = app.pm.get('plugin-workflow-ci') as PluginWorkflowCiServer;
      const prPipelineId = Number(adminApprove.body.data.pipelineId);
      const prPipelineModel = await app.db.getRepository('ciPipelines').findOne({ filterByTk: prPipelineId });
      if (!prPipelineModel) {
        throw new Error('Expected prPipelineModel to exist');
      }
      const prPipelineJson = prPipelineModel.toJSON() as Record<string, unknown>;

      // Stale/older gateRunId MUST NOT overwrite a sticky PR comment already stamped with a newer gateRunId!
      const staleCommentAttempt = await ciPlugin.gitFeedbackService.upsertStickyPrComment({
        pipeline: prPipelineJson as never,
        gateRun: {
          ...(adminApprove.body.data as Record<string, unknown>),
          id: Math.max(0, gateRunId - 1),
          commitSha: '0000000000000000000000000000000000000000',
        } as never,
        testRun: null,
        triage: null,
        workbenchUrl: 'http://localhost:13000/v/admin/settings/test-manager',
      });
      expect(staleCommentAttempt.skippedStale).toBe(true);
      expect(githubComments[105].body).toContain(`gateRun=${gateRunId}`);

      // When agent-loop-enqueue instruction IS registered and returns a valid run.id, AiTriageService sets agentDispatched=true!
      const wfPlugin = app.pm.get('workflow') as unknown as {
        instructions: { register: (k: string, v: unknown) => void };
      };
      wfPlugin.instructions.register('agent-loop-enqueue', {
        owner: {
          triggers: {
            enqueue: async () => ({ run: { id: 77 } }),
          },
        },
      });
      const verifiedTriage = await ciPlugin.aiTriageService.analyzeFailedRun({
        pipeline: {
          ...prPipelineJson,
          aiAgentId: 9,
        } as never,
        gateRun: adminApprove.body.data,
        testRun: { id: testRunId, verdict: 'failed', summaryMetrics: { failed: 1, diffMismatch: 0 } },
      });
      expect(verifiedTriage?.agentDispatched).toBe(true);
      expect(verifiedTriage?.agentLoopRunId).toBe(77);

      // Flush pending outbox item via reconcile()
      await app.db
        .getRepository(CI_GIT_FEEDBACK_OUTBOX_COLLECTION)
        .update({ filter: { gateRunId }, values: { nextRetryAt: new Date(Date.now() - 5000).toISOString() } });
      await ciPlugin.workflowService.reconcile();
      expect(
        await app.db
          .getRepository(CI_GIT_FEEDBACK_OUTBOX_COLLECTION)
          .count({ filter: { gateRunId, status: 'delivered' } }),
      ).toBe(1);
      expect(githubStatuses.at(-1)?.body.state).toBe('error');

      // Test-only pushes still run. Only the commit whose image ran on QA can receive success.
      const branch = 'feature/fee-15';
      const gitRepositoryId = Number(gitRepo.get('id'));
      const linked = await app.db.getRepository(PORTAINER_PIPELINES_COLLECTION).create({
        values: { name: 'Feature builds', gitRepositoryId, branch, deployEnabled: false },
      });
      const portainerPipelineId = Number(linked.get('id'));
      await prPipelineModel.update({
        deployGateMode: 'none',
        portainerPipelineId,
        qaInstanceId: Number(portainerInst.get('id')),
        qaEndpointId: 3,
        qaStackId: 50,
        qaAppServices: ['orders'],
      });
      const builtSha = 'a'.repeat(40);
      const tag = 'pr-19';
      imageIdByTag[tag] = 'sha256:' + 'e'.repeat(64);
      const build = await app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).create({
        values: {
          pipelineId: portainerPipelineId,
          gitRepositoryId,
          branch,
          commitSha: builtSha,
          state: 'succeeded',
          deployEnabled: false,
          buildResult: {
            resolvedImageTag: tag,
            dockerDaemonId: 'ENGINE-SHARED-03',
            serviceArtifacts: [
              {
                serviceName: 'orders',
                imageRef: 'registry/orders:pr-19',
                repository: 'registry/orders',
                tag,
                imageConfigId: imageIdByTag[tag],
              },
            ],
          },
        },
      });
      for (const commitSha of ['b'.repeat(40), builtSha]) {
        const index = createdContainers.length;
        const run = await ciPlugin.workflowService.enqueueGateRun({
          pipelineId: prPipelineId,
          eventType: 'push',
          branch,
          commitSha,
        });
        const gates = app.db.getRepository(CI_GATE_RUNS_COLLECTION);
        await waitForCondition(async () =>
          Boolean(createdContainers[index] && (await gates.findOne({ filterByTk: run.id }))?.get('testRunId')),
        );
        const gate = await gates.findOne({ filterByTk: run.id });
        const token = readEnvValueFromContainerCreate(createdContainers[index].body, 'NOCOBASE_REPORT_TOKEN');
        const report = await app
          .agent()
          .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
          .set('x-test-callback-token', token)
          .send({
            runId: Number(gate?.get('testRunId')),
            reportId: 'push-' + commitSha,
            sequence: 1,
            groupFinished: true,
            cases: [
              {
                caseCode: 'OrdersSuite :: creates order',
                status: 'passed',
                actualOutput: { status: 'created', fee: 15 },
              },
            ],
          });
        expect(report.status).toBe(200);
        await waitForCondition(async () => (await gates.findOne({ filterByTk: run.id }))?.get('state') === 'succeeded');
        const final = await gates.findOne({ filterByTk: run.id });
        expect(final?.get('testVerdict')).toBe('passed');
        expect(final?.get('deployOutcome')).toBe('not_applicable');
        expect(final?.get('buildRunId')).toEqual(commitSha === builtSha ? build.get('id') : null);
        expect(githubStatuses.at(-1)).toMatchObject({
          sha: commitSha,
          body: { state: commitSha === builtSha ? 'success' : 'error' },
        });
        expect(promotedStacks).toHaveLength(0);
      }
    } finally {
      await extMetadataDb.close();
      await tenantSutSqlite.close();
    }
  });

  const release = it.each(['catalog edit', 'unversioned change', 'superseding commit, CAS and rollback']);
  release('enforces build-only Portainer provenance and approval with %s', async (scenario) => {
    const tenantSutSqlite = new Sequelize('sqlite::memory:', { logging: false });
    const extMetadataDb = new Database({ dialect: 'sqlite', storage: ':memory:', logging: false });

    try {
      const tmPlugin = app.pm.get('plugin-test-manager') as PluginTestManagerServer;
      tmPlugin.tenantSchemaService.setCustomSequelizeResolver(async () => ({
        dialect: app.db.sequelize.getDialect() === 'postgres' ? 'postgres' : 'sqlite',
        sequelize: app.db.sequelize.getDialect() === 'postgres' ? app.db.sequelize : tenantSutSqlite,
        ownConnection: false,
      }));
      tmPlugin.workflowService.metadataStore.setCustomMetadataDbResolver(async () => extMetadataDb);

      const gitAccount = await app.db.getRepository(GIT_ACCOUNTS_COLLECTION).create({
        values: { provider: 'github', baseUrl: mockOrigin, username: 'ci-bot', pat: 'ghp_release_token' },
      });
      const gitRepo = await app.db.getRepository(GIT_REPOSITORIES_COLLECTION).create({
        values: {
          name: 'org/orders',
          repoUrl: `${mockOrigin}/org/orders.git`,
          gitAccountId: Number(gitAccount.get('id')),
        },
      });
      const portainerInst = await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).create({
        values: {
          name: 'Release Portainer',
          baseUrl: mockOrigin,
          apiKey: 'ptr_rel_key',
          isDefault: true,
          enabled: true,
        },
      });

      const unsafeAutoDeployPipe = await app.db.getRepository(PORTAINER_PIPELINES_COLLECTION).create({
        values: {
          name: 'Unsafe Auto-Deploy Pipeline',
          gitRepositoryId: Number(gitRepo.get('id')),
          branch: 'main',
          deployEnabled: true,
        },
      });
      const buildOnlyPipe = await app.db.getRepository(PORTAINER_PIPELINES_COLLECTION).create({
        values: {
          name: 'Orders Build-Only Pipeline',
          gitRepositoryId: Number(gitRepo.get('id')),
          branch: 'main',
          deployEnabled: false,
          deployInstanceId: Number(portainerInst.get('id')),
          deployEndpointId: 3,
          deployStackId: 99,
        },
      });

      const tenant = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
        values: {
          key: 'orders_release_ci',
          name: 'Orders Release CI',
          autoRunOnDeploy: true,
          portainerPipelineId: Number(buildOnlyPipe.get('id')),
          enabled: true,
          isolationMode: 'postgres_schema',
          postgresSchema: 'test_orders_release_ci',
          ephemeralSchemaPerRun: true,
          schemaInitialized: true,
          callbackToken: 'legacy-unused',
        },
      });
      const tenantId = Number(tenant.get('id'));
      const ds = await app.db.getRepository(TEST_DATASETS_COLLECTION).create({
        values: { tenantId, name: 'Release API Baseline', expectedOutput: { version: '1.0' } },
      });
      const suite = await app.db.getRepository(TEST_SUITES_COLLECTION).create({
        values: {
          tenantId,
          key: 'release-e2e',
          name: 'Release E2E',
          kind: 'e2e',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });
      await app.db.getRepository(TEST_CASES_COLLECTION).create({
        values: {
          tenantId,
          suiteId: Number(suite.get('id')),
          datasetId: Number(ds.get('id')),
          code: 'ReleaseSuite :: health version',
          title: 'health version',
          runnerMode: 'webhook_ingest',
          enabled: true,
        },
      });
      await tmPlugin.workflowService.metadataStore.syncAndMigrateTenantStore(tenant.toJSON() as TestTenantRecord);

      await app.db.getRepository('roles').create({
        values: { name: 'ci_admin', snippets: [CI_MANAGER_ACL_SNIPPET, 'pm.plugin-test-manager'] },
      });
      await app.db.getRepository('roles').create({
        values: { name: 'qa_approver_role', snippets: [] },
      });
      const adminUser = await app.db.getRepository('users').create({
        values: { username: 'sysadmin', roles: ['admin', 'ci_admin'] },
      });
      const qaLead = await app.db.getRepository('users').create({
        values: { username: 'qalead', roles: ['qa_approver_role'] },
      });

      const adminAgent = app.agent();
      await adminAgent.login(adminUser);
      const qaAgent = app.agent();
      await qaAgent.login(qaLead);

      // 1. Linking a Portainer pipeline with deployEnabled=true MUST be rejected!
      const badPipeResp = await adminAgent.resource(CI_PIPELINES_COLLECTION).create({
        values: {
          key: 'unsafe-release-gate',
          name: 'Unsafe Release Gate',
          tenantId,
          deployGateMode: 'gate_deploy',
          portainerPipelineId: Number(unsafeAutoDeployPipe.get('id')),
        },
      });
      expect(badPipeResp.status).toBeGreaterThanOrEqual(400);

      // 2. Create hardened Release Gate Pipeline with QA Stack #50 lease & strict gateApproverIds=[qaLead.id]
      const createPipeResp = await adminAgent.resource(CI_PIPELINES_COLLECTION).create({
        values: {
          key: 'orders-release-gate',
          name: 'Orders Release Gate',
          enabled: true,
          tenantId,
          gitRepositoryId: Number(gitRepo.get('id')),
          branchPattern: 'main',
          protectedBranches: ['main'],
          runnerBackend: 'portainer_ephemeral',
          portainerInstanceId: Number(portainerInst.get('id')),
          portainerEndpointId: 3,
          qaInstanceId: Number(portainerInst.get('id')),
          qaEndpointId: 3,
          qaStackId: 50,
          qaAppServices: ['orders'],
          runnerImage: 'playwright:v1.50',
          runnerCommand: 'npx playwright test',
          portainerPipelineId: Number(buildOnlyPipe.get('id')),
          deployInstanceId: Number(portainerInst.get('id')),
          deployEndpointId: 3,
          deployStackId: 99,
          deployGateMode: 'manual_on_diff_mismatch',
          gateApproverIds: [Number(qaLead.get('id'))],
          dbBackwardCompatible: true,
        },
      });
      expect(createPipeResp.status).toBe(200);
      const releasePipelineId = Number(createPipeResp.body.data.id);

      // 3. Commit A built by Portainer -> triggers pre_deploy_gate -> updates QA Stack #50 BEFORE launching runner!
      const shaA = 'aaaa111122223333444455556666777788889999';
      const tagA = 'build-101-aaaa111';
      const imgIdA = 'sha256:1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa';
      imageIdByTag[tagA] = imgIdA;
      remoteBranchHeads.main = shaA;
      await buildOnlyPipe.update({ lastKnownSha: shaA });
      const ci = app.pm.get('plugin-workflow-ci') as PluginWorkflowCiServer;
      const proof = { gitRepositoryId: Number(gitRepo.get('id')), branch: 'main', expectedSha: shaA };
      mergedHead = false;
      expect(await ci.workflowService.gitFeedbackService.verifyMergedRelease(proof)).toBe(false);
      mergedHead = true;
      remoteBranchHeads.feature = shaA;
      expect(await ci.workflowService.gitFeedbackService.verifyMergedRelease({ ...proof, branch: 'feature' })).toBe(
        false,
      );
      expect(await ci.workflowService.gitFeedbackService.verifyMergedRelease(proof)).toBe(true);

      await app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).create({
        values: {
          pipelineId: Number(buildOnlyPipe.get('id')),
          gitRepositoryId: Number(gitRepo.get('id')),
          branch: 'main',
          commitSha: shaA,
          state: 'succeeded',
          deployEnabled: false,
          deployResult: { skipped: true },
          appliedEnv: { IMAGE_TAG: tagA, GIT_SHORT_SHA: 'aaaa111' },
          buildResult: {
            waitMode: 'settlement',
            resolvedImageTag: tagA,
            imageTagEnvName: 'IMAGE_TAG',
            dockerDaemonId: 'ENGINE-SHARED-03',
            serviceArtifacts: [
              {
                serviceName: 'orders',
                imageRef: `registry/orders:${tagA}`,
                repository: 'registry/orders',
                tag: tagA,
                imageConfigId: imgIdA,
              },
            ],
          },
        },
      });

      await waitForCondition(async () => createdContainers.length === 1);
      expect(qaStackUpdates.length).toBe(1);
      // QA stack MUST be updated & verified BEFORE runner container was created!
      expect(qaStackUpdates[0].at).toBeLessThanOrEqual(createdContainers[0].at);
      expect(JSON.stringify(qaStackUpdates[0].body)).toContain('pull_policy: never');
      expect(JSON.stringify(qaStackUpdates[0].body)).toContain('tm_ci_orders_release_ci_');

      const gateA = await app.db
        .getRepository(CI_GATE_RUNS_COLLECTION)
        .findOne({ filter: { pipelineId: releasePipelineId, commitSha: shaA } });
      const gateRunIdA = Number(gateA?.get('id'));
      const testRunIdA = Number(gateA?.get('testRunId'));
      const tokenA = readEnvValueFromContainerCreate(createdContainers[0].body, 'NOCOBASE_REPORT_TOKEN');

      // A CI-managed settlement must not also enqueue the tenant's post-deploy smoke run.
      const runsForBuild = await extMetadataDb.getRepository(TEST_RUNS_COLLECTION).find({ filter: { tenantId } });
      expect(runsForBuild.map((row) => row.get('triggerSource'))).toEqual(['ci_gate']);

      // Runner A reports baseline diff_mismatch (version: '2.0')
      const ingestA = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenA)
        .send({
          runId: testRunIdA,
          reportId: 'rpt-rel-a',
          sequence: 1,
          groupFinished: true,
          cases: [
            {
              caseCode: 'ReleaseSuite :: health version',
              status: 'passed',
              durationMs: 50,
              actualOutput: { version: '2.0' },
            },
          ],
          finished: true,
        });
      expect(ingestA.status).toBe(200);

      await waitForCondition(async () => {
        const gr = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdA });
        return gr?.get('state') === 'waiting_approval';
      });

      // Runner logs were collected into testRun BEFORE container deletion, and QA stack lease was released!
      const trA = await tmPlugin.workflowService.getRunById(testRunIdA);
      expect(JSON.stringify(trA?.environmentSnapshot)).toContain('Runner executed required test suite cleanly');
      expect(deletedContainers.length).toBeGreaterThanOrEqual(1);

      // 4. Admin user NOT in gateApproverIds=[qaLead.id] MUST be rejected (403) on both CI Gate and Test Manager endpoints!
      const adminBypassAttempt = await adminAgent
        .resource(CI_MANAGER_RESOURCE)
        .approveDiffAndPromote({ values: { gateRunId: gateRunIdA } });
      expect(adminBypassAttempt.status).toBe(403);
      const adminDirectTmAttempt = await adminAgent
        .resource(TEST_MANAGER_RESOURCE)
        .approveRunBaselines({ values: { runId: testRunIdA } });
      expect(adminDirectTmAttempt.status).toBe(403);

      if (scenario === 'catalog edit' || scenario === 'unversioned change') {
        const datasetId = Number(ds.get('id'));
        const values = { expectedOutput: { version: '3.0' } };
        const versioned = scenario === 'catalog edit';
        if (versioned) {
          const response = await adminAgent.resource(TEST_DATASETS_COLLECTION).update({
            filterByTk: datasetId,
            filter: { tenantId },
            values: { ...values, tenantId },
          });
          expect(response.status).toBe(200);
        } else {
          // Simulate a write from an older worker that did not increment the version.
          await extMetadataDb.getModel(TEST_DATASETS_COLLECTION).update(values, {
            where: { tenantId, id: datasetId },
            hooks: false,
          });
        }
        const review = await qaAgent.resource(CI_MANAGER_RESOURCE).listGateRuns({
          gateRunId: gateRunIdA,
          testRunId: testRunIdA,
        });
        expect(review.body.data[0]?.reviewCurrent).toBe(false);
        // A catalog edit racing the gate's pre-check must also fail inside the locked write.
        await expect(
          tmPlugin.workflowService.approveAllRunBaselines(testRunIdA, 'qalead', { gateRunId: gateRunIdA }),
        ).rejects.toMatchObject({ code: 'BASELINE_VERSION_STALE', status: 409 });
        const staleApproval = await qaAgent
          .resource(CI_MANAGER_RESOURCE)
          .approveDiffAndPromote({ values: { gateRunId: gateRunIdA } });
        expect(staleApproval.status).toBe(409);
        const rejectedGate = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdA });
        expect(rejectedGate?.get('approvalState')).toBe('invalidated');
        expect(rejectedGate?.get('deployOutcome')).toBe('blocked');
        expect(promotedStacks).toHaveLength(0);
        const edited = await extMetadataDb.getRepository(TEST_DATASETS_COLLECTION).findOne({ filterByTk: datasetId });
        expect(edited?.get('baselineVersion')).toBe(versioned ? 2 : 1);
        expect(edited?.get('expectedOutput')).toEqual(values.expectedOutput);
        const revisions = extMetadataDb.getRepository(TEST_DATASET_REVISIONS_COLLECTION);
        expect(await revisions.count({ filter: { tenantId, datasetId } })).toBe(versioned ? 1 : 0);
        return;
      }

      // 5. Commit B arrives on main while Commit A is waiting_approval -> Commit A is immediately INVALIDATED!
      const shaB = 'bbbb222233334444555566667777888899990000';
      const tagB = 'build-102-bbbb222';
      const imgIdB = 'sha256:2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb';
      imageIdByTag[tagB] = imgIdB;
      remoteBranchHeads.main = shaB;
      await buildOnlyPipe.update({ lastKnownSha: shaB });

      await app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).create({
        values: {
          pipelineId: Number(buildOnlyPipe.get('id')),
          gitRepositoryId: Number(gitRepo.get('id')),
          branch: 'main',
          commitSha: shaB,
          state: 'succeeded',
          deployEnabled: false,
          appliedEnv: { IMAGE_TAG: tagB, GIT_SHORT_SHA: 'bbbb222' },
          buildResult: {
            resolvedImageTag: tagB,
            imageTagEnvName: 'IMAGE_TAG',
            dockerDaemonId: 'ENGINE-SHARED-03',
            serviceArtifacts: [
              {
                serviceName: 'orders',
                imageRef: `registry/orders:${tagB}`,
                repository: 'registry/orders',
                tag: tagB,
                imageConfigId: imgIdB,
              },
            ],
          },
        },
      });

      await waitForCondition(async () => createdContainers.length === 2);
      const invalidatedA = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdA });
      expect(invalidatedA?.get('state')).toBe('canceled');
      expect(invalidatedA?.get('approvalState')).toBe('invalidated');
      expect(invalidatedA?.get('deployOutcome')).toBe('blocked');

      // QA Lead trying to approve invalidated Commit A MUST get 409 Conflict!
      const staleApproveA = await qaAgent
        .resource(CI_MANAGER_RESOURCE)
        .approveDiffAndPromote({ values: { gateRunId: gateRunIdA } });
      expect(staleApproveA.status).toBe(409);

      // 6. Commit B reports baseline diff_mismatch -> QA Lead double-clicks Approve & Promote -> CAS ensures ONLY 1 deploy!
      const gateB = await app.db
        .getRepository(CI_GATE_RUNS_COLLECTION)
        .findOne({ filter: { pipelineId: releasePipelineId, commitSha: shaB } });
      const gateRunIdB = Number(gateB?.get('id'));
      const testRunIdB = Number(gateB?.get('testRunId'));
      const tokenB = readEnvValueFromContainerCreate(createdContainers[1].body, 'NOCOBASE_REPORT_TOKEN');

      await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenB)
        .send({
          runId: testRunIdB,
          reportId: 'rpt-rel-b',
          sequence: 1,
          groupFinished: true,
          cases: [
            {
              caseCode: 'ReleaseSuite :: health version',
              status: 'passed',
              durationMs: 45,
              actualOutput: { version: '2.0' },
            },
          ],
          finished: true,
        });

      await waitForCondition(async () => {
        const gr = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdB });
        return gr?.get('state') === 'waiting_approval';
      });

      mergedHead = false;
      await expect(
        ci.workflowService.approveDiffAndPromote(gateRunIdB, {
          userId: Number(qaLead.get('id')),
          username: 'qa',
          isCiAdmin: false,
        }),
      ).rejects.toThrow(/merged commit/);
      expect(promotedStacks).toHaveLength(0);
      mergedHead = true;
      const queuedApprovals = await qaAgent
        .resource(CI_MANAGER_RESOURCE)
        .listGateRuns({ pipelineId: releasePipelineId });
      const review = await qaAgent.resource(CI_MANAGER_RESOURCE).listGateRuns({
        pipelineId: releasePipelineId,
        gateRunId: gateRunIdB,
        testRunId: testRunIdB,
      });
      expect(review.body.data).toHaveLength(1);
      expect(review.body.data[0]).toMatchObject({
        canApprove: true,
        reviewCurrent: true,
        reviewTarget: { stackId: 99 },
      });
      const otherRun = await qaAgent.resource(CI_MANAGER_RESOURCE).listGateRuns({
        gateRunId: gateRunIdA,
        testRunId: testRunIdB,
      });
      expect(otherRun.body.data).toEqual([]);
      const notAssigned = await adminAgent.resource(CI_MANAGER_RESOURCE).listGateRuns({ page: 1, mine: true });
      expect(notAssigned.body.data).toMatchObject({ total: 0, pendingCount: 0, items: [] });
      const taskId = queuedApprovals.body.data.find((run: { id: number }) => Number(run.id) === gateRunIdB)
        ?.manualTaskId;
      expect(Number(taskId)).toBeGreaterThan(0);
      const taskSubmit = { filterByTk: taskId, values: { result: { _: 'ci-approve' } } };
      const nonAssignee = await adminAgent.resource('workflowManualTasks').submit(taskSubmit);
      expect(nonAssignee.status).toBe(403);
      const [click1, click2] = await Promise.all([
        qaAgent.resource('workflowManualTasks').submit(taskSubmit),
        qaAgent.resource('workflowManualTasks').submit(taskSubmit),
      ]);
      const statuses = [click1.status, click2.status].sort();
      expect(statuses).toEqual([200, 409]);
      expect(promotedStacks).toHaveLength(1);

      const settledB = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdB });
      expect(settledB?.get('state')).toBe('succeeded');
      expect(settledB?.get('testVerdict')).toBe('diff_mismatch');
      expect(settledB?.get('approvalState')).toBe('approved');
      expect(settledB?.get('deployOutcome')).toBe('deployed');
      // The captured stack env and compose file stay on the pipeline row, not on the gate run or its job result.
      expect(settledB?.get('deployTargetSummary')).not.toHaveProperty('updatedGoodSnapshot');
      expect(settledB?.get('deployTargetSummary')).not.toHaveProperty('previousGoodSnapshot');
      const jobsB = await app.db.getRepository('jobs').find({ filter: { executionId: settledB?.get('executionId') } });
      expect(JSON.stringify(jobsB.map((job) => job.get('result')))).not.toContain('GoodSnapshot');

      // 7. Commit C passes all tests cleanly, promotes to Prod #99, but container C is unhealthy -> Auto-Rollback to Commit B!
      const shaC = 'cccc333344445555666677778888999900001111';
      const tagC = 'build-103-cccc333';
      const imgIdC = 'sha256:3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc';
      imageIdByTag[tagC] = imgIdC;
      unhealthyTags.add(tagC);
      remoteBranchHeads.main = shaC;
      await buildOnlyPipe.update({ lastKnownSha: shaC });

      await app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).create({
        values: {
          pipelineId: Number(buildOnlyPipe.get('id')),
          gitRepositoryId: Number(gitRepo.get('id')),
          branch: 'main',
          commitSha: shaC,
          state: 'succeeded',
          deployEnabled: false,
          appliedEnv: { IMAGE_TAG: tagC, GIT_SHORT_SHA: 'cccc333' },
          buildResult: {
            dbBackwardCompatible: true,
            resolvedImageTag: tagC,
            imageTagEnvName: 'IMAGE_TAG',
            dockerDaemonId: 'ENGINE-SHARED-03',
            serviceArtifacts: [
              {
                serviceName: 'orders',
                imageRef: `registry/orders:${tagC}`,
                repository: 'registry/orders',
                tag: tagC,
                imageConfigId: imgIdC,
              },
            ],
          },
        },
      });

      await waitForCondition(async () => createdContainers.length === 3);
      const gateC = await app.db
        .getRepository(CI_GATE_RUNS_COLLECTION)
        .findOne({ filter: { pipelineId: releasePipelineId, commitSha: shaC } });
      const flakyGateId = Number(gateC?.get('id'));
      const firstRunId = Number(gateC?.get('testRunId'));
      const flakyReport = await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set(
          'x-test-callback-token',
          readEnvValueFromContainerCreate(createdContainers[2].body, 'NOCOBASE_REPORT_TOKEN'),
        )
        .send({
          runId: firstRunId,
          reportId: 'flaky-rel-c',
          sequence: 1,
          groupFinished: true,
          cases: [{ caseCode: 'ReleaseSuite :: health version', status: 'flaky', actualOutput: { version: '2.5' } }],
        });
      expect(flakyReport.status).toBe(200);
      await waitForCondition(
        async () =>
          (await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: flakyGateId }))?.get(
            'deployOutcome',
          ) === 'blocked',
      );
      expect(promotedStacks).toHaveLength(1);
      const blocked = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: flakyGateId });
      expect(blocked?.get('testVerdict')).toBe('diff_mismatch');
      expect(blocked?.get('verdictReasonCode')).toBe('FLAKY_RECOVERED');
      expect(blocked?.get('approvalState')).toBe('not_required');
      expect((await ci.workflowService.fetchTestRun(firstRunId))?.summaryMetrics).toMatchObject({
        flaky: 1,
        failed: 0,
      });
      const denied = await qaAgent
        .resource(CI_MANAGER_RESOURCE)
        .approveDiffAndPromote({ values: { gateRunId: flakyGateId } });
      expect(denied.status).toBe(409);
      const replay = await adminAgent
        .resource(CI_MANAGER_RESOURCE)
        .rerunReleaseBuild({ values: { gateRunId: flakyGateId } });
      expect(replay.status).toBe(200);
      const gateRunIdC = Number(replay.body.data.id);
      expect(gateRunIdC).not.toBe(flakyGateId);
      expect(Number(replay.body.data.buildRunId)).toBe(Number(gateC?.get('buildRunId')));
      expect(Number((await ci.workflowService.rerunReleaseBuild(flakyGateId)).id)).toBe(gateRunIdC);
      await waitForCondition(async () => createdContainers.length === 4);
      const cleanC = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdC });
      const testRunIdC = Number(cleanC?.get('testRunId'));
      expect(testRunIdC).not.toBe(firstRunId);
      const tokenC = readEnvValueFromContainerCreate(createdContainers[3].body, 'NOCOBASE_REPORT_TOKEN');

      await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenC)
        .send({
          runId: testRunIdC,
          reportId: 'rpt-rel-c',
          sequence: 1,
          groupFinished: true,
          cases: [
            {
              caseCode: 'ReleaseSuite :: health version',
              status: 'passed',
              durationMs: 40,
              actualOutput: { version: '2.0' }, // Matches newly approved baseline 2.0 -> verdict='passed'!
            },
          ],
          finished: true,
        });

      await waitForCondition(async () => {
        const gr = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdC });
        return gr?.get('state') === 'failed';
      });

      const settledC = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdC });
      expect(settledC?.get('testVerdict')).toBe('passed');
      expect(settledC?.get('deployOutcome')).toBe('rolled_back');
      expect((settledC?.get('rollbackRecord') as { rollbackSucceeded?: boolean })?.rollbackSucceeded).toBe(true);
      expect(currentProdImage).toBe(`registry/orders:${tagB}`);
      expect(currentProdHealthy).toBe(true);
      if (app.db.sequelize.getDialect() === 'postgres') {
        const [schemas] = await app.db.sequelize.query('SELECT 1 FROM pg_namespace WHERE nspname IN (:schemas)', {
          replacements: { schemas: [firstRunId, testRunIdC].map((id) => `tm_ci_orders_release_ci_${id}`) },
        });
        expect(schemas).toHaveLength(0);
      }

      // 8. Commit D with dbBackwardCompatible=false fails rollout -> sets ops_intervention_required & promotionHalted=true!
      await app.db
        .getRepository(CI_PIPELINES_COLLECTION)
        .update({ filterByTk: releasePipelineId, values: { dbBackwardCompatible: false } });
      const shaD = 'dddd444455556666777788889999000011112222';
      const tagD = 'build-104-dddd444';
      const imgIdD = 'sha256:4444dddd4444dddd4444dddd4444dddd4444dddd4444dddd4444dddd4444dddd';
      imageIdByTag[tagD] = imgIdD;
      unhealthyTags.add(tagD);
      remoteBranchHeads.main = shaD;
      await buildOnlyPipe.update({ lastKnownSha: shaD });

      await app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).create({
        values: {
          pipelineId: Number(buildOnlyPipe.get('id')),
          gitRepositoryId: Number(gitRepo.get('id')),
          branch: 'main',
          commitSha: shaD,
          state: 'succeeded',
          deployEnabled: false,
          appliedEnv: { IMAGE_TAG: tagD, GIT_SHORT_SHA: 'dddd444' },
          buildResult: {
            resolvedImageTag: tagD,
            imageTagEnvName: 'IMAGE_TAG',
            dockerDaemonId: 'ENGINE-SHARED-03',
            serviceArtifacts: [
              {
                serviceName: 'orders',
                imageRef: `registry/orders:${tagD}`,
                repository: 'registry/orders',
                tag: tagD,
                imageConfigId: imgIdD,
              },
            ],
          },
        },
      });

      await waitForCondition(async () => createdContainers.length === 5);
      const gateD = await app.db
        .getRepository(CI_GATE_RUNS_COLLECTION)
        .findOne({ filter: { pipelineId: releasePipelineId, commitSha: shaD } });
      const gateRunIdD = Number(gateD?.get('id'));
      const testRunIdD = Number(gateD?.get('testRunId'));
      const tokenD = readEnvValueFromContainerCreate(createdContainers[4].body, 'NOCOBASE_REPORT_TOKEN');

      await app
        .agent()
        .post(`/${TEST_MANAGER_RESOURCE}:ingestResults`)
        .set('x-test-callback-token', tokenD)
        .send({
          runId: testRunIdD,
          reportId: 'rpt-rel-d',
          sequence: 1,
          groupFinished: true,
          cases: [
            {
              caseCode: 'ReleaseSuite :: health version',
              status: 'passed',
              durationMs: 35,
              actualOutput: { version: '2.0' },
            },
          ],
          finished: true,
        });

      await waitForCondition(async () => {
        const gr = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdD });
        return gr?.get('state') === 'failed';
      });

      const settledD = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gateRunIdD });
      expect(settledD?.get('deployOutcome')).toBe('ops_intervention_required');
      const haltedPipe = await app.db.getRepository(CI_PIPELINES_COLLECTION).findOne({ filterByTk: releasePipelineId });
      expect(haltedPipe?.get('promotionHalted')).toBe(true);

      // Admin clears promotion halt via clearPromotionHalt API
      const clearRes = await adminAgent
        .resource(CI_MANAGER_RESOURCE)
        .clearPromotionHalt({ values: { pipelineId: releasePipelineId } });
      expect(clearRes.status).toBe(200);
      expect(clearRes.body.data.promotionHalted).toBe(false);

      // 9. Cross-daemon local-tag mismatch (DOCKER_ENGINE_MISMATCH) MUST block production promotion!
      if (!settledB) {
        throw new Error('Expected settledB gate row to exist');
      }
      const ciPlugin = app.pm.get('plugin-workflow-ci') as PluginWorkflowCiServer;
      const engineMismatchRes = await ciPlugin.containerService.promoteRuntimeDeployStack({
        pipeline: clearRes.body.data,
        gateRun: {
          ...(settledB.toJSON() as Record<string, unknown>),
          commitSha: shaB,
        } as never,
        buildProvenance: {
          buildRunId: 999,
          commitSha: shaB,
          resolvedImageTag: tagB,
          imageTagEnvName: 'IMAGE_TAG',
          dockerDaemonId: 'ENGINE-DIFFERENT-99',
          serviceArtifacts: [
            {
              serviceName: 'orders',
              imageRef: `registry/orders:${tagB}`,
              repository: 'registry/orders',
              tag: tagB,
              imageConfigId: imgIdB,
              repoDigest: null,
            },
          ],
        },
      });
      expect(engineMismatchRes.promoted).toBe(false);
      expect(engineMismatchRes.deployOutcome).toBe('blocked');
      expect(engineMismatchRes.detail).toContain('DOCKER_ENGINE_MISMATCH');
    } finally {
      await extMetadataDb.close();
      await tenantSutSqlite.close();
    }
  });

  it('checks cluster capabilities and paginates approvals for the current reviewer before limiting the page', async () => {
    const ci = app.pm.get('plugin-workflow-ci') as PluginWorkflowCiServer;
    const admin = await app.db
      .getRepository('users')
      .create({ values: { username: 'review-admin', roles: ['admin'] } });
    const actor = app.agent();
    await actor.login(admin);
    const meta = await actor.resource(CI_MANAGER_RESOURCE).listMeta();
    expect(meta.body.data.clusterRunnerAvailable).toBe(false);
    const repo = app.db.getRepository(CI_PIPELINES_COLLECTION);
    const values = { name: 'QA', key: 'qa-inbox', tenantId: 1, gateApproverIds: [Number(admin.get('id'))] };
    await expect(repo.create({ values: { ...values, runnerBackend: 'cluster_ephemeral' } })).rejects.toThrow(
      /one-shot runner/,
    );
    // An administrator can always disable a previously saved configuration.
    await expect(
      ci.workflowService.assertValidPipelineConfiguration({ runnerBackend: 'cluster_ephemeral', enabled: false }),
    ).resolves.toBeUndefined();
    const pipeline = await repo.create({ values });
    const gates = app.db.getRepository(CI_GATE_RUNS_COLLECTION);
    const common = { pipelineId: pipeline.get('id'), tenantId: 1, branch: 'main', commitSha: 'abcdef' };
    const approval = await gates.create({ values: { ...common, state: 'waiting_approval', approvalState: 'pending' } });
    await gates.create({ values: Array.from({ length: 30 }, () => ({ ...common, state: 'succeeded' })) });
    const first = await actor.resource(CI_MANAGER_RESOURCE).listGateRuns({ page: 1, pageSize: 30 });
    expect(first.body.data).toMatchObject({ total: 31, pendingCount: 1 });
    expect(first.body.data.items).toHaveLength(30);
    const mine = await actor.resource(CI_MANAGER_RESOURCE).listGateRuns({ page: 1, pageSize: 10, mine: true });
    expect(mine.body.data).toMatchObject({
      total: 1,
      pendingCount: 1,
      items: [{ id: approval.get('id'), canApprove: true }],
    });
    const last = await actor.resource(CI_MANAGER_RESOURCE).listGateRuns({ page: 2, pageSize: 30 });
    expect(last.body.data.items).toHaveLength(1);
    expect(last.body.data.items[0].id).toBe(approval.get('id'));
  });

  it('keeps gate runs and settings lists away from users who are neither CI admins nor approvers', async () => {
    await app.db.getRepository('roles').create({ values: { name: 'plain_member', snippets: [] } });
    const users = app.db.getRepository('users');
    const approver = await users.create({ values: { username: 'gate-approver', roles: ['plain_member'] } });
    const outsider = await users.create({ values: { username: 'outsider', roles: ['plain_member'] } });
    const pipelines = app.db.getRepository(CI_PIPELINES_COLLECTION);
    const mine = await pipelines.create({
      values: { name: 'Mine', key: 'mine', tenantId: 1, gateApproverIds: [Number(approver.get('id'))] },
    });
    const other = await pipelines.create({ values: { name: 'Other', key: 'other', tenantId: 1 } });
    const gates = app.db.getRepository(CI_GATE_RUNS_COLLECTION);
    const common = { tenantId: 1, branch: 'main', commitSha: 'abcdef', state: 'succeeded' };
    await gates.create({ values: { ...common, pipelineId: mine.get('id') } });
    await gates.create({ values: { ...common, pipelineId: other.get('id') } });

    const approverAgent = app.agent();
    await approverAgent.login(approver);
    const outsiderAgent = app.agent();
    await outsiderAgent.login(outsider);

    expect((await approverAgent.resource(CI_MANAGER_RESOURCE).listMeta()).status).toBe(403);
    const visible = await approverAgent.resource(CI_MANAGER_RESOURCE).listGateRuns({ page: 1 });
    expect(visible.body.data).toMatchObject({ total: 1, items: [{ pipelineId: mine.get('id') }] });
    const hidden = await outsiderAgent.resource(CI_MANAGER_RESOURCE).listGateRuns({ page: 1 });
    expect(hidden.body.data).toMatchObject({ total: 0, items: [] });
    const probed = await outsiderAgent
      .resource(CI_MANAGER_RESOURCE)
      .listGateRuns({ pipelineId: Number(mine.get('id')) });
    expect(probed.body.data).toEqual([]);
  });

  it('times out the deploy phase from approval and fails approvals whose workflow is gone', async () => {
    const ci = app.pm.get('plugin-workflow-ci') as PluginWorkflowCiServer;
    const flow = await app.db
      .getRepository('workflows')
      .findOne({ filter: { key: CI_MANAGED_WORKFLOW_KEY, enabled: true } });
    expect(flow?.get('options')).not.toHaveProperty('timeout');

    const pipeline = await app.db
      .getRepository(CI_PIPELINES_COLLECTION)
      .create({ values: { name: 'Timing', key: 'timing', tenantId: 1 } });
    const gates = app.db.getRepository(CI_GATE_RUNS_COLLECTION);
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const common = { pipelineId: pipeline.get('id'), tenantId: 1, branch: 'main', commitSha: 'abcdef' };
    const justApproved = await gates.create({
      values: {
        ...common,
        state: 'promoting_deploy',
        startedAt: hourAgo,
        approvalRecord: { approvedAt: new Date().toISOString() },
      },
    });
    const stuck = await gates.create({ values: { ...common, state: 'promoting_deploy', startedAt: hourAgo } });
    const orphaned = await gates.create({
      values: { ...common, state: 'waiting_approval', approvalState: 'pending', pendingJobId: 123 },
    });

    const later = Date.now() + 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await ci.workflowService.reconcile();
    } finally {
      clock.mockRestore();
    }

    const stateOf = async (row: { get(key: string): unknown }) =>
      (await gates.findOne({ filterByTk: row.get('id') as number }))?.get('state');
    expect(await stateOf(justApproved)).toBe('promoting_deploy');
    expect(await stateOf(stuck)).toBe('failed');
    expect(await stateOf(orphaned)).toBe('failed');
    expect((await gates.findOne({ filterByTk: orphaned.get('id') as number }))?.get('approvalState')).toBe(
      'invalidated',
    );
  });

  it('rejects approval with 409 without mutating baselines when the workflow execution has ended', async () => {
    const ci = app.pm.get('plugin-workflow-ci') as PluginWorkflowCiServer;
    const flow = await app.db
      .getRepository('workflows')
      .findOne({ filter: { key: CI_MANAGED_WORKFLOW_KEY, enabled: true } });
    const execution = await app.db.getRepository('executions').create({
      values: { workflowId: flow?.get('id'), status: EXECUTION_STATUS.CANCELED },
    });
    const waitNode = await app.db.getRepository('flow_nodes').findOne({
      filter: { workflowId: flow?.get('id'), key: 'ci_wait_approval' },
    });
    const job = await app.db.getRepository('jobs').create({
      values: { id: 900001, executionId: execution.get('id'), nodeId: waitNode?.get('id'), status: JOB_STATUS.PENDING },
    });
    const tenant = await app.db.getRepository(TEST_TENANTS_COLLECTION).create({
      values: {
        key: 'expired_approval_tenant',
        name: 'Expired Approval Tenant',
        postgresSchema: 'test_expired_approval',
      },
    });
    const pipeline = await app.db.getRepository(CI_PIPELINES_COLLECTION).create({
      values: {
        name: 'Expired approval',
        key: 'expired-approval',
        tenantId: tenant.get('id'),
        deployGateMode: 'manual_on_diff_mismatch',
      },
    });
    const testRun = await app.db.getRepository(TEST_RUNS_COLLECTION).create({
      values: {
        tenantId: tenant.get('id'),
        verdict: 'diff_mismatch',
        summaryMetrics: { total: 1, executed: 1, failed: 0, flaky: 0, diffMismatch: 1 },
        environmentSnapshot: {},
      },
    });
    const gate = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).create({
      values: {
        pipelineId: pipeline.get('id'),
        tenantId: tenant.get('id'),
        testRunId: testRun.get('id'),
        branch: 'main',
        commitSha: 'deadbeef1234',
        state: 'waiting_approval',
        approvalState: 'pending',
        executionId: execution.get('id'),
        pendingJobId: job.get('id'),
      },
    });

    await expect(
      ci.workflowService.approveDiffAndPromote(Number(gate.get('id')), {
        userId: 1,
        username: 'admin',
        isCiAdmin: true,
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('workflow execution waiting for this approval has ended'),
    });

    const settled = await app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({ filterByTk: gate.get('id') });
    expect(settled?.get('state')).toBe('failed');
    expect(settled?.get('approvalState')).toBe('invalidated');
    const refreshedTestRun = await app.db
      .getRepository(TEST_RUNS_COLLECTION)
      .findOne({ filterByTk: testRun.get('id') });
    expect(refreshedTestRun?.get('environmentSnapshot')).toEqual({});
  });

  it('scrubs stack snapshots that earlier releases stored on gate runs and workflow jobs', async () => {
    const gates = app.db.getRepository(CI_GATE_RUNS_COLLECTION);
    const flow = await app.db
      .getRepository('workflows')
      .findOne({ filter: { key: CI_MANAGED_WORKFLOW_KEY, enabled: true } });
    const execution = await app.db.getRepository('executions').create({
      values: { workflowId: flow?.get('id'), status: EXECUTION_STATUS.RESOLVED },
    });
    const promoteNode = await app.db.getRepository('flow_nodes').findOne({
      filter: { workflowId: flow?.get('id'), key: 'ci_promote' },
    });
    const snapshot = { env: [{ name: 'DB_PASSWORD', value: 'p4ss' }] };
    const job = await app.db.getRepository('jobs').create({
      values: {
        id: 900002,
        executionId: execution.get('id'),
        nodeId: promoteNode?.get('id'),
        status: JOB_STATUS.RESOLVED,
        result: {
          gateRunId: 1,
          promotion: { detail: 'kept', previousGoodSnapshot: snapshot, updatedGoodSnapshot: snapshot },
        },
      },
    });
    const row = await gates.create({
      values: {
        pipelineId: 1,
        tenantId: 1,
        branch: 'main',
        commitSha: 'abcdef',
        state: 'succeeded',
        executionId: execution.get('id'),
        deployTargetSummary: { detail: 'kept', previousGoodSnapshot: snapshot, updatedGoodSnapshot: snapshot },
      },
    });
    await new ScrubStackSnapshots({ db: app.db } as never).up();
    const scrubbed = await gates.findOne({ filterByTk: row.get('id') });
    expect(scrubbed?.get('deployTargetSummary')).toEqual({ detail: 'kept' });
    const scrubbedJob = await app.db.getRepository('jobs').findOne({ filterByTk: job.get('id') });
    expect(scrubbedJob?.get('result')).toEqual({ gateRunId: 1, promotion: { detail: 'kept' } });
  });
});
