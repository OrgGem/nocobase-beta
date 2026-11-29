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
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { vi } from 'vitest';
import {
  PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
  PORTAINER_GIT_PIPELINES_COLLECTION,
  PORTAINER_INSTANCES_COLLECTION,
} from '../../shared/constants';
import PluginWorkflowPortainerServer from '../plugin';

interface RecordedPortainerCall {
  method: string;
  pathname: string;
  query: string;
  body: unknown;
}

async function waitFor<T>(
  load: () => Promise<T>,
  predicate: (val: T) => boolean,
  label: string,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await load();
    if (predicate(val)) return val;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('Portainer Git Build & Deploy scheduled workflow integration', () => {
  let app: MockServer;
  let adminUser: unknown;
  let portainerServer: http.Server;
  let portainerBaseUrl = '';
  let recorded: RecordedPortainerCall[] = [];

  let currentGitHeadSha = '1111111111111111111111111111111111111111';
  let currentGitCommitMsg = 'Initial baseline commit on main';
  let builderPollCount = 0;
  let builderExitCode = 0;
  let builderLogOutput = 'Step 4/4: pushed registry.local/portal:main-2222222\n';

  beforeAll(async () => {
    portainerServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsedBody: unknown = null;
        if (raw) {
          try {
            parsedBody = JSON.parse(raw);
          } catch {
            parsedBody = raw;
          }
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        recorded.push({
          method: req.method || 'GET',
          pathname: url.pathname,
          query: url.search,
          body: parsedBody,
        });

        if (req.method === 'GET' && url.pathname === '/api/stacks/10') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: 10,
              Name: 'portal-builder',
              EndpointId: 2,
              Status: 1,
              Env: [{ name: 'DOCKER_BUILDKIT', value: '1' }],
              GitConfig: {
                URL: 'https://github.com/org/portal-app.git',
                ReferenceName: 'refs/heads/main',
                Authentication: { Username: 'gitbot', GitCredentialID: 5 },
              },
            }),
          );
          return;
        }

        if (req.method === 'PUT' && url.pathname === '/api/stacks/10/git/redeploy') {
          builderPollCount = 0;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 10, Name: 'portal-builder', EndpointId: 2, Status: 1 }));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/containers/json') {
          const filters = url.searchParams.get('filters') || '';
          if (filters.includes('portal-builder')) {
            builderPollCount += 1;
            const isRunning = builderPollCount < 2;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify([
                {
                  Id: 'abcdef1234567890abcdef1234567890',
                  Names: ['/portal-builder-job-1'],
                  Image: 'moby/buildkit:latest',
                  State: isRunning ? 'running' : 'exited',
                  Status: isRunning ? 'Up 1 second' : `Exited (${builderExitCode}) 1 second ago`,
                  Labels: { 'com.docker.compose.service': 'builder' },
                },
              ]),
            );
            return;
          }
          if (filters.includes('portal-runtime')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify([
                {
                  Id: '99999912345678909999991234567890',
                  Names: ['/portal-runtime-web-1'],
                  Image: 'registry.local/portal:latest',
                  State: 'running',
                  Status: 'Up 3 seconds (healthy)',
                  Labels: { 'com.docker.compose.service': 'web' },
                },
              ]),
            );
            return;
          }
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/containers/abcdef123456/json') {
          const isRunning = builderPollCount < 2;
          const nowIso = new Date().toISOString();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: 'abcdef1234567890abcdef1234567890',
              Name: '/portal-builder-job-1',
              State: {
                Status: isRunning ? 'running' : 'exited',
                Running: isRunning,
                ExitCode: isRunning ? 0 : builderExitCode,
                OOMKilled: false,
                StartedAt: nowIso,
                FinishedAt: nowIso,
              },
            }),
          );
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/containers/abcdef123456/logs') {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(Buffer.from(builderLogOutput, 'utf8'));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/stacks/20') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: 20,
              Name: 'portal-runtime',
              EndpointId: 2,
              Status: 1,
              Env: [
                { name: 'APP_ENV', value: 'production' },
                { name: 'IMAGE_TAG', value: 'old' },
              ],
              GitConfig: null,
            }),
          );
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/stacks/20/file') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              StackFileContent: 'services:\n  web:\n    image: registry.local/portal:${IMAGE_TAG}\n',
            }),
          );
          return;
        }

        if (req.method === 'PUT' && url.pathname === '/api/stacks/20') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 20, Name: 'portal-runtime', EndpointId: 2, Status: 1 }));
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: `Unhandled ${req.method} ${url.pathname}` }));
      });
    });

    await new Promise<void>((resolve) => {
      portainerServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = portainerServer.address() as AddressInfo;
    portainerBaseUrl = `http://127.0.0.1:${addr.port}`;

    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr.startsWith('https://api.github.com/repos/org/portal-app/commits/')) {
        const branch = decodeURIComponent(urlStr.split('/commits/')[1] || '');
        if (branch !== 'main' && branch !== 'release') {
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            sha: currentGitHeadSha,
            commit: { message: currentGitCommitMsg },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.startsWith('https://api.github.com/repos/org/portal-app/branches')) {
        return new Response(
          JSON.stringify([
            { name: 'main', commit: { sha: currentGitHeadSha } },
            { name: 'release', commit: { sha: currentGitHeadSha } },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input, init);
    });

    app = await getApp({
      acl: true,
      skipSupervisor: true,
      plugins: ['error-handler', 'data-source-main', [PluginWorkflowPortainerServer, { name: 'workflow-portainer' }]],
    });
    adminUser = await app.db.getRepository('users').findOne();
    if (!adminUser) {
      throw new Error('Expected default admin user in test database');
    }

    // Define minimal gitAccounts & gitRepositories collections matching plugin-git-manager contract
    app.db.collection({
      name: 'gitAccounts',
      fields: [
        { type: 'bigInt', name: 'id', autoIncrement: true, primaryKey: true },
        { type: 'string', name: 'name' },
        { type: 'string', name: 'provider' },
        { type: 'string', name: 'baseUrl' },
        { type: 'string', name: 'username' },
        { type: 'string', name: 'pat' },
      ],
    });
    app.db.collection({
      name: 'gitRepositories',
      fields: [
        { type: 'bigInt', name: 'id', autoIncrement: true, primaryKey: true },
        { type: 'string', name: 'name' },
        { type: 'string', name: 'repoUrl' },
        { type: 'bigInt', name: 'gitAccountId' },
        { type: 'string', name: 'defaultBranch' },
      ],
    });
    await app.db.sync();

    const account = await app.db.getRepository('gitAccounts').create({
      values: {
        name: 'GitHub Bot',
        provider: 'github',
        username: 'gitbot',
        pat: 'ghp_test_token_123',
      },
    });
    await app.db.getRepository('gitRepositories').create({
      values: {
        id: 1,
        name: 'portal-app',
        repoUrl: 'https://github.com/org/portal-app.git',
        gitAccountId: account.get('id'),
        defaultBranch: 'main',
      },
    });
    await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).create({
      values: {
        name: 'Local Portainer',
        baseUrl: portainerBaseUrl,
        apiKey: 'ptr_test_secret',
        isDefault: true,
        enabled: true,
        defaultTimeoutMs: 30_000,
      },
    });

    const plugin = app.pm.get('workflow-portainer') as PluginWorkflowPortainerServer;
    // Speed up container polling in tests
    (plugin.gitPipelineService as unknown as { containerPollIntervalMs?: number }).containerPollIntervalMs = 60;
    await plugin.gitPipelineService.provisionWorkflow();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (app) {
      await app.destroy();
    }
    await new Promise<void>((resolve) => portainerServer.close(() => resolve()));
  });

  beforeEach(async () => {
    recorded = [];
    builderExitCode = 0;
    builderPollCount = 0;
    await app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).destroy({ filter: {} });
    await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).destroy({ filter: {} });
  });

  it('records baseline SHA, skips unchanged polls, and runs Build (ExitCode=0) -> Runtime Compose Deploy when branch SHA changes', async () => {
    const agent = await app.agent().login(adminUser);
    currentGitHeadSha = '1111111111111111111111111111111111111111';
    currentGitCommitMsg = 'Baseline commit';

    const createRes = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Main Two-Stage Auto Deploy',
        enabled: true,
        gitRepositoryId: 1,
        branch: 'main',
        pollIntervalSec: 30,
        injectGitEnv: true,
        imageTagEnvName: 'IMAGE_TAG',
        imageTagTemplate: '{{branch}}-{{shortSha}}',
        buildStackId: 10,
        buildStackName: 'portal-builder',
        buildWaitMode: 'container_exit_zero',
        deployEnabled: true,
        deployStackId: 20,
        deployStackName: 'portal-runtime',
        deployRepullImage: true,
      },
    });

    expect(createRes.status).toBe(200);
    const pipelineId = createRes.body.data.id as number;
    expect(createRes.body.data.lastKnownSha).toBe(currentGitHeadSha);

    // Unchanged SHA check does NOT trigger any build/deploy
    const unchangedCheck = await agent.resource('portainerWorkflow').checkPipelineNow({ filterByTk: pipelineId });
    expect(unchangedCheck.status).toBe(200);
    expect(unchangedCheck.body.data.changed).toBe(false);
    expect(recorded).toHaveLength(0);

    // Simulate PR merged to main -> HEAD SHA changes
    currentGitHeadSha = '2222222222222222222222222222222222222222';
    currentGitCommitMsg = 'Merge pull request #42 into main';

    // Force pipeline due for scheduled poll
    await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).update({
      filterByTk: pipelineId,
      values: { lastCheckedAt: new Date(Date.now() - 120_000) },
    });

    const plugin = app.pm.get('workflow-portainer') as PluginWorkflowPortainerServer;
    await plugin.gitPipelineService.pollDuePipelines();

    const settledRun = await waitFor(
      async () => {
        const res = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
        const rows = Array.isArray(res.body.data) ? res.body.data : res.body.data?.rows;
        return rows?.[0] as {
          id: number;
          executionId: number | null;
          state: string;
          triggeredBy: string;
          commitSha: string;
          previousSha: string;
          appliedEnv: Record<string, string>;
          buildResult: { stackId: number; exitStates?: Array<{ exitCode: number }> };
          deployResult: { stackId: number; healthy: boolean };
        };
      },
      (row) => Boolean(row && row.state === 'succeeded'),
      'two-stage pipeline run to succeed',
    );
    await waitFor(
      async () => {
        const ex = await app.db.getRepository('executions').findOne({ filterByTk: settledRun.executionId });
        return Number(ex?.get('status'));
      },
      (st) => Number.isFinite(st) && st !== 0,
      'execution 1 to settle',
    );

    expect(settledRun.triggeredBy).toBe('schedule');
    expect(settledRun.commitSha).toBe('2222222222222222222222222222222222222222');
    expect(settledRun.previousSha).toBe('1111111111111111111111111111111111111111');
    expect(settledRun.appliedEnv).toEqual({
      GIT_COMMIT_SHA: '2222222222222222222222222222222222222222',
      GIT_SHORT_SHA: '2222222',
      GIT_BRANCH: 'main',
      IMAGE_TAG: 'main-2222222',
    });
    expect(settledRun.buildResult.stackId).toBe(10);
    expect(settledRun.buildResult.exitStates?.[0]?.exitCode).toBe(0);
    expect(settledRun.deployResult.stackId).toBe(20);
    expect(settledRun.deployResult.healthy).toBe(true);

    // Verify Build Stack (#10) ran BEFORE Runtime Compose Stack (#20) with pullImage=true and IMAGE_TAG=main-2222222
    const buildPutIdx = recorded.findIndex((c) => c.method === 'PUT' && c.pathname === '/api/stacks/10/git/redeploy');
    const deployPutIdx = recorded.findIndex((c) => c.method === 'PUT' && c.pathname === '/api/stacks/20');
    expect(buildPutIdx).toBeGreaterThanOrEqual(0);
    expect(deployPutIdx).toBeGreaterThan(buildPutIdx);

    const deployPayload = recorded[deployPutIdx].body as {
      pullImage: boolean;
      env: Array<{ name: string; value: string }>;
    };
    expect(deployPayload.pullImage).toBe(true);
    expect(deployPayload.env).toContainEqual({ name: 'IMAGE_TAG', value: 'main-2222222' });
  });

  it('supports single-stack in-place build & deploy when deployEnabled is false', async () => {
    const agent = await app.agent().login(adminUser);
    currentGitHeadSha = '3333333333333333333333333333333333333333';

    // Exercise raw api.request({ data: { values } }) wire format used by GitDeployPipelinesPage
    const createRes = await agent.post('/portainerWorkflow:createPipeline').send({
      values: {
        name: 'In-Place Build & Deploy Stack',
        enabled: true,
        gitRepositoryId: 1,
        branch: 'release',
        buildStackId: 10,
        buildWaitMode: 'settlement',
        deployEnabled: false,
      },
    });
    expect(createRes.status).toBe(200);
    const pipelineId = createRes.body.data.id as number;

    const toggleRes = await agent
      .post(`/portainerWorkflow:updatePipeline?filterByTk=${pipelineId}`)
      .send({ values: { enabled: true } });
    expect(toggleRes.status).toBe(200);

    const manualRes = await agent.resource('portainerWorkflow').runPipelineNow({ filterByTk: pipelineId });
    expect(manualRes.status).toBe(200);

    const settledRun = await waitFor(
      async () => {
        const res = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
        const rows = Array.isArray(res.body.data) ? res.body.data : res.body.data?.rows;
        return rows?.[0] as {
          executionId: number | null;
          state: string;
          triggeredBy: string;
          deployResult: { skipped?: boolean };
        };
      },
      (row) => Boolean(row && row.state === 'succeeded'),
      'in-place single-stack run to succeed',
    );
    await waitFor(
      async () => {
        const ex = await app.db.getRepository('executions').findOne({ filterByTk: settledRun.executionId });
        return Number(ex?.get('status'));
      },
      (st) => Number.isFinite(st) && st !== 0,
      'execution 2 to settle',
    );

    expect(settledRun.triggeredBy).toBe('manual');
    expect(settledRun.deployResult).toEqual({ skipped: true });
    expect(recorded.some((c) => c.pathname.startsWith('/api/stacks/20'))).toBe(false);
    const buildCall = recorded.find((c) => c.method === 'PUT' && c.pathname === '/api/stacks/10/git/redeploy');
    expect((buildCall?.body as { repositoryReferenceName?: string })?.repositoryReferenceName).toBe(
      'refs/heads/release',
    );
  });

  it('aborts before Runtime Deploy Stack and records container logs when Build Stack exits with non-zero code', async () => {
    const agent = await app.agent().login(adminUser);
    currentGitHeadSha = '4444444444444444444444444444444444444444';
    builderExitCode = 2;
    builderLogOutput = 'ERROR: failed to solve: Dockerfile parse error on line 9';

    const createRes = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Broken Build Guard Test',
        enabled: true,
        gitRepositoryId: 1,
        branch: 'main',
        buildStackId: 10,
        buildWaitMode: 'container_exit_zero',
        deployEnabled: true,
        deployStackId: 20,
      },
    });
    const pipelineId = createRes.body.data.id as number;

    await agent.resource('portainerWorkflow').runPipelineNow({ filterByTk: pipelineId });

    const failedRun = await waitFor(
      async () => {
        const res = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
        const rows = Array.isArray(res.body.data) ? res.body.data : res.body.data?.rows;
        return rows?.[0] as {
          executionId: number | null;
          state: string;
          errorMessage: string | null;
          deployResult: unknown;
        };
      },
      (row) => Boolean(row && row.state === 'failed'),
      'broken build run to fail',
    );
    await waitFor(
      async () => {
        const ex = await app.db.getRepository('executions').findOne({ filterByTk: failedRun.executionId });
        return Number(ex?.get('status'));
      },
      (st) => Number.isFinite(st) && st !== 0,
      'execution 3 to settle',
    );

    expect(failedRun.errorMessage).toContain('exitCode=2');
    expect(failedRun.errorMessage).toContain('Dockerfile parse error on line 9');
    expect(failedRun.deployResult).toBeNull();
    // Runtime Stack #20 must NEVER be touched when Step 1 Build fails
    expect(recorded.some((c) => c.pathname.startsWith('/api/stacks/20'))).toBe(false);
  });

  it('denies unauthenticated access to Git build & deploy actions', async () => {
    const unauthRes = await app
      .agent()
      .resource('portainerWorkflow')
      .createPipeline({
        values: {
          name: 'Unauth Pipeline',
          gitRepositoryId: 1,
          branch: 'main',
          buildStackId: 10,
        },
      });
    expect([401, 403]).toContain(unauthRes.status);
  });
});
