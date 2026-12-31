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
  SECRET_MASK,
} from '../../shared/constants';
import PluginWorkflowPortainerServer from '../plugin';

interface RecordedPortainerCall {
  time: number;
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
  let builderRunningPolls = 2;
  const cooldownError = 'failed to deploy a stack: Docker host deployment cooldown is active; retry in 1 seconds';
  let firstRuntimeDeployError: string | null = null;
  let rejectRuntimePut = false;
  const runtimeUpdates = () => recorded.filter((c) => c.method === 'PUT' && c.pathname === '/api/stacks/20');
  let runtimeCrashLoop = false;
  let runtimeEmptyContainers = false;
  let runtimeInspectCount = 0;
  let builderLogOutput = 'Step 4/4: pushed registry.local/portal:main-2222222\n';

  interface MockDockerImage {
    Id: string;
    RepoTags: string[] | null;
    Size: number;
    Created: number;
  }

  let mockImages: MockDockerImage[] = [];

  const resetMockImages = () => {
    const nowSec = Math.floor(Date.now() / 1000);
    mockImages = [
      {
        Id: 'sha256:aaaa111111111111111111111111111111111111111111111111111111111111',
        RepoTags: ['registry.local/portal:main-2222222'],
        Size: 120_000_000,
        Created: nowSec - 60,
      },
      {
        Id: 'sha256:bbbb222222222222222222222222222222222222222222222222222222222222',
        RepoTags: ['registry.local/portal:latest'],
        Size: 118_000_000,
        Created: nowSec - 3600,
      },
      {
        Id: 'sha256:cccc333333333333333333333333333333333333333333333333333333333333',
        RepoTags: ['registry.local/portal:main-0000222'],
        Size: 115_000_000,
        Created: nowSec - 86_400 * 5,
      },
      {
        Id: 'sha256:dddd444444444444444444444444444444444444444444444444444444444444',
        RepoTags: ['registry.local/portal:main-0000111', 'registry.local/portal:prod'],
        Size: 110_000_000,
        Created: nowSec - 86_400 * 10,
      },
      {
        Id: 'sha256:eeee555555555555555555555555555555555555555555555555555555555555',
        RepoTags: ['<none>:<none>'],
        Size: 45_000_000,
        Created: nowSec - 86_400 * 8,
      },
      {
        Id: 'sha256:ffff666666666666666666666666666666666666666666666666666666666666',
        RepoTags: ['postgres:16'],
        Size: 250_000_000,
        Created: nowSec - 86_400 * 30,
      },
    ];
  };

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
          time: Date.now(),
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
              Type: 2,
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
            const isRunning = builderPollCount < builderRunningPolls;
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
              JSON.stringify(
                runtimeEmptyContainers
                  ? []
                  : [
                      {
                        Id: '99999912345678909999991234567890',
                        Names: ['/portal-runtime-web-1'],
                        Image: 'registry.local/portal:latest',
                        ImageID: 'sha256:bbbb222222222222222222222222222222222222222222222222222222222222',
                        State: 'running',
                        Status: 'Up 3 seconds (healthy)',
                        Labels: {
                          'com.docker.compose.project': 'portal-runtime',
                          'com.docker.compose.service': 'web',
                        },
                      },
                    ],
              ),
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                Id: '99999912345678909999991234567890',
                Names: ['/portal-runtime-web-1'],
                Image: 'registry.local/portal:latest',
                ImageID: 'sha256:bbbb222222222222222222222222222222222222222222222222222222222222',
                State: 'running',
                Status: 'Up 3 seconds (healthy)',
                Labels: {
                  'com.docker.compose.project': 'portal-runtime',
                  'com.docker.compose.service': 'web',
                },
              },
            ]),
          );
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/containers/999999123456/logs') {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(Buffer.from('Runtime server listening on :13000\n', 'utf8'));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/info') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ID: 'DAEMON-PORTAINER-02',
              Name: 'portainer-node-02',
              Architecture: 'x86_64',
              OSType: 'linux',
            }),
          );
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/images/json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(mockImages));
          return;
        }

        if (
          req.method === 'GET' &&
          url.pathname.startsWith('/api/endpoints/2/docker/images/') &&
          url.pathname.endsWith('/json') &&
          url.pathname !== '/api/endpoints/2/docker/images/json'
        ) {
          const encodedRef = url.pathname.slice('/api/endpoints/2/docker/images/'.length, -'/json'.length);
          const ref = decodeURIComponent(encodedRef);
          const found = mockImages.find((img) => img.Id === ref || img.RepoTags?.includes(ref));
          if (!found) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'No such image' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: found.Id,
              RepoTags: found.RepoTags,
              RepoDigests: found.RepoTags?.[0]
                ? [
                    `${
                      found.RepoTags[0].split(':')[0]
                    }@sha256:9988776655443322110099887766554433221100998877665544332211009988`,
                  ]
                : [],
              Architecture: 'amd64',
              Os: 'linux',
            }),
          );
          return;
        }

        if (
          req.method === 'POST' &&
          url.pathname.startsWith('/api/endpoints/2/docker/images/') &&
          url.pathname.endsWith('/tag')
        ) {
          const encodedSource = url.pathname.slice('/api/endpoints/2/docker/images/'.length, -'/tag'.length);
          const source = decodeURIComponent(encodedSource);
          const repo = url.searchParams.get('repo') || '';
          const tag = url.searchParams.get('tag') || '';
          const target = mockImages.find((img) => img.Id === source || img.RepoTags?.includes(source));
          if (!target) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'No such image' }));
            return;
          }
          const newRef = `${repo}:${tag}`;
          const nextTags = (target.RepoTags ?? []).filter((t) => t !== '<none>:<none>');
          if (!nextTags.includes(newRef)) {
            nextTags.push(newRef);
          }
          target.RepoTags = nextTags;
          res.writeHead(201);
          res.end();
          return;
        }

        if (req.method === 'DELETE' && url.pathname.startsWith('/api/endpoints/2/docker/images/')) {
          const encodedRef = url.pathname.slice('/api/endpoints/2/docker/images/'.length);
          const ref = decodeURIComponent(encodedRef);
          const idx = mockImages.findIndex((img) => img.Id === ref || img.RepoTags?.includes(ref));
          if (idx < 0) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'No such image' }));
            return;
          }
          const matched = mockImages[idx];
          if (matched.RepoTags && matched.RepoTags.includes(ref) && matched.RepoTags.length > 1) {
            matched.RepoTags = matched.RepoTags.filter((t) => t !== ref);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([{ Untagged: ref }]));
            return;
          }
          mockImages.splice(idx, 1);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify([{ Deleted: matched.Id }]));
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/endpoints/2/docker/images/prune') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ImagesDeleted: [], SpaceReclaimed: 0 }));
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/endpoints/2/docker/build/prune') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ SpaceReclaimed: 16_000_000 }));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/containers/abcdef123456/json') {
          const isRunning = builderPollCount < builderRunningPolls;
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
          const failed = firstRuntimeDeployError && runtimeUpdates().length === 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: 20,
              Name: 'portal-runtime',
              EndpointId: 2,
              Type: 2,
              Status: failed ? 4 : 1,
              DeploymentStatus: failed ? [{ Status: 4, Message: firstRuntimeDeployError }] : [],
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
          if (rejectRuntimePut) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Deployment refused', details: cooldownError }));
            return;
          }
          const deploying = firstRuntimeDeployError && runtimeUpdates().length === 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 20, Name: 'portal-runtime', EndpointId: 2, Status: deploying ? 3 : 1 }));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints/2/docker/containers/999999123456/json') {
          runtimeInspectCount += 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: '99999912345678909999991234567890',
              Name: '/portal-runtime-web-1',
              State: {
                Status: 'running',
                Running: true,
                ExitCode: 0,
                // A new start time on every look is what a restart loop looks like between two "running" samples.
                StartedAt: runtimeCrashLoop ? `2026-01-01T00:00:${10 + runtimeInspectCount}Z` : '2026-01-01T00:00:00Z',
              },
            }),
          );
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
    Object.assign(plugin.gitPipelineService as object, {
      containerPollIntervalMs: 60,
      deployStabilityMs: 200,
      cancelPollIntervalMs: 50,
    });
    await plugin.gitPipelineService.provisionWorkflow();
  });

  async function ensureCiPipelines() {
    if (app.db.getCollection('ciPipelines')) return;
    app.db.collection({
      name: 'ciPipelines',
      fields: [
        { name: 'id', type: 'bigInt', autoIncrement: true, primaryKey: true },
        { name: 'portainerPipelineId', type: 'bigInt' },
        { name: 'enabled', type: 'boolean', defaultValue: true },
        { name: 'deployGateMode', type: 'string', defaultValue: 'none' },
        { name: 'lastKnownGoodSnapshot', type: 'json' },
      ],
    });
    await app.db.sync();
  }

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (app) {
      await app.destroy();
    }
    await new Promise<void>((resolve) => portainerServer.close(() => resolve()));
  });

  beforeEach(async () => {
    recorded = [];
    firstRuntimeDeployError = null;
    rejectRuntimePut = false;
    builderExitCode = 0;
    builderPollCount = 0;
    builderRunningPolls = 2;
    runtimeCrashLoop = false;
    runtimeEmptyContainers = false;
    runtimeInspectCount = 0;
    builderLogOutput = 'Step 4/4: pushed registry.local/portal:main-2222222\n';
    resetMockImages();
    await app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).destroy({ filter: { id: { $gt: 0 } } });
    await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).destroy({ filter: { id: { $gt: 0 } } });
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

  it('rejects direct deployment on save and at execution when a CI gate controls the pipeline', async () => {
    await ensureCiPipelines();
    const agent = await app.agent().login(adminUser);
    const created = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'CI release build',
        gitRepositoryId: 1,
        branch: 'main',
        buildStackId: 10,
        buildWaitMode: 'container_exit_zero',
        deployEnabled: false,
        deployStackId: 20,
      },
    });
    expect(created.status).toBe(200);
    const pipelineId = Number(created.body.data.id);
    const gate = await app.db.getRepository('ciPipelines').create({
      values: { portainerPipelineId: pipelineId, enabled: true, deployGateMode: 'gate_deploy' },
    });
    const enableDeploy = () =>
      agent
        .post(`/portainerWorkflow:updatePipeline?filterByTk=${pipelineId}`)
        .send({ values: { deployEnabled: true } });
    expect((await enableDeploy()).status).toBe(409);
    const pipeline = await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).findOne({ filterByTk: pipelineId });
    expect(pipeline?.get('deployEnabled')).toBe(false);

    await gate.update({ enabled: false });
    expect((await enableDeploy()).status).toBe(200);
    // Simulate a conflicting configuration saved before the guard existed.
    await gate.update({ enabled: true, deployGateMode: 'manual_on_diff_mismatch' });
    await agent.resource('portainerWorkflow').runPipelineNow({ filterByTk: pipelineId });
    const run = await waitFor(
      () => app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).findOne({ filter: { pipelineId } }),
      (row) => row?.get('state') === 'failed',
      'CI gate to prevent direct deploy',
    );
    expect(run?.get('errorMessage')).toContain('CI');
    expect(run?.get('deployResult')).toBeNull();
    expect(recorded.some((call) => call.method === 'PUT' && call.pathname.startsWith('/api/stacks/20'))).toBe(false);
    await waitFor(
      async () => {
        const execution = await app.db.getRepository('executions').findOne({ filterByTk: run?.get('executionId') });
        return Number(execution?.get('status'));
      },
      (status) => Number.isFinite(status) && status !== 0,
      'blocked execution to settle',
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

  async function runPipelineToFailure(values: Record<string, unknown>) {
    const agent = await app.agent().login(adminUser);
    const createRes = await agent.resource('portainerWorkflow').createPipeline({
      values: { enabled: true, gitRepositoryId: 1, branch: 'main', buildStackId: 10, ...values },
    });
    const pipelineId = createRes.body.data.id as number;
    await agent.resource('portainerWorkflow').runPipelineNow({ filterByTk: pipelineId });
    return waitFor(
      async () => {
        const res = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
        const rows = Array.isArray(res.body.data) ? res.body.data : res.body.data?.rows;
        return rows?.[0] as { state: string; errorMessage: string | null };
      },
      (row) => Boolean(row && row.state === 'failed'),
      `run of "${String(values.name)}" to fail`,
    );
  }

  it('waits for a polled deployment cooldown and retries only the runtime stack with the same image', async () => {
    const agent = await app.agent().login(adminUser);
    currentGitHeadSha = '2222222222222222222222222222222222222222';
    builderRunningPolls = 0;
    firstRuntimeDeployError = cooldownError;
    const created = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Runtime cooldown',
        gitRepositoryId: 1,
        branch: 'main',
        imageTagTemplate: '{{branch}}-{{shortSha}}',
        buildStackId: 10,
        buildWaitMode: 'settlement',
        deployEnabled: true,
        deployStackId: 20,
        deployRepullImage: false,
      },
    });
    expect(created.status).toBe(200);
    const pipelineId = created.body.data.id;
    const updated = await agent
      .post(`/portainerWorkflow:updatePipeline?filterByTk=${pipelineId}`)
      .send({ values: { deployCooldownBufferSec: 0 } });
    expect(updated.status).toBe(200);

    const started = await agent.resource('portainerWorkflow').runPipelineNow({ filterByTk: pipelineId });
    expect(started.status).toBe(200);
    const run = await waitFor(
      () => app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).findOne({ filterByTk: started.body.data.id }),
      (row) => ['succeeded', 'failed'].includes(row?.get('state')),
      'runtime deployment after cooldown',
    );
    expect(run.get('state')).toBe('succeeded');
    expect(run.get('logs')).toContain('[DEPLOY_COOLDOWN]');
    expect(run.get('deployResult')).toMatchObject({ stackId: 20, healthy: true });
    expect(created.body.data).toMatchObject({ deployWaitCooldown: true, deployCooldownBufferSec: 2 });
    expect(updated.body.data).toMatchObject({ deployWaitCooldown: true, deployCooldownBufferSec: 0 });

    const writes = recorded.filter((call) => call.method === 'PUT');
    expect(writes.map((call) => call.pathname)).toEqual([
      '/api/stacks/10/git/redeploy',
      '/api/stacks/20',
      '/api/stacks/20',
    ]);
    const failurePoll = recorded
      .slice(recorded.indexOf(writes[1]) + 1)
      .find((call) => call.method === 'GET' && call.pathname === '/api/stacks/20');
    expect(writes[2].time - failurePoll.time).toBeGreaterThanOrEqual(990);
    expect(writes[2].body).toEqual(writes[1].body);
    expect(writes[2].body).toMatchObject({
      pullImage: false,
      env: expect.arrayContaining([{ name: 'IMAGE_TAG', value: 'main-2222222' }]),
    });
  }, 20_000);

  it.each([
    [false, cooldownError],
    [true, 'failed to deploy a stack: invalid compose file'],
  ] as const)('does not retry with deployWaitCooldown=%s and error "%s"', async (deployWaitCooldown, message) => {
    builderRunningPolls = 0;
    firstRuntimeDeployError = message;
    const run = await runPipelineToFailure({
      name: 'Runtime failure',
      buildWaitMode: 'settlement',
      deployEnabled: true,
      deployStackId: 20,
      deployWaitCooldown,
    });
    expect(run.errorMessage).toContain(message);
    expect(runtimeUpdates()).toHaveLength(1);
  });

  it('counts the buffer against the deployment timeout on a synchronous cooldown rejection', async () => {
    builderRunningPolls = 0;
    rejectRuntimePut = true;
    const run = await runPipelineToFailure({
      name: 'Cooldown deadline',
      deployEnabled: true,
      deployStackId: 20,
      deployTimeoutMs: 2500,
    });
    expect(run.errorMessage).toContain('cooldown exceeds the remaining deploy timeout');
    expect(runtimeUpdates()).toHaveLength(1);
  });

  it.each(['cancel', 'CI gate'])('stops a pending runtime retry after %s', async (action) => {
    await ensureCiPipelines();
    builderRunningPolls = 0;
    rejectRuntimePut = true;
    const agent = await app.agent().login(adminUser);
    const created = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Interrupted retry',
        gitRepositoryId: 1,
        branch: 'main',
        buildStackId: 10,
        deployEnabled: true,
        deployStackId: 20,
      },
    });
    const pipelineId = created.body.data.id;
    const started = await agent.resource('portainerWorkflow').runPipelineNow({ filterByTk: pipelineId });
    const read = () =>
      app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).findOne({ filterByTk: started.body.data.id });
    const waiting = await waitFor(read, (row) => row?.get('logs')?.includes('[DEPLOY_COOLDOWN]'), 'runtime cooldown');
    expect(waiting.get('logs')).toContain('1s + 2s');
    if (action === 'cancel') {
      const canceled = await agent.resource('executions').cancel({ filterByTk: waiting.get('executionId') });
      expect(canceled.status).toBe(200);
    } else {
      await app.db.getRepository('ciPipelines').create({
        values: { portainerPipelineId: pipelineId, enabled: true, deployGateMode: 'gate_deploy' },
      });
    }
    const stopped = await waitFor(read, (row) => row?.get('state') === 'failed', 'stop retry');
    expect(stopped.get('errorMessage')).toContain(action === 'cancel' ? 'aborted' : 'CI');
    expect(runtimeUpdates()).toHaveLength(1);
  });

  it('fails the deploy when runtime containers restart right after the redeploy', async () => {
    runtimeCrashLoop = true;
    const run = await runPipelineToFailure({
      name: 'Crash loop guard',
      buildWaitMode: 'container_exit_zero',
      deployEnabled: true,
      deployStackId: 20,
    });
    expect(run.errorMessage).toContain('restarted containers');
  });

  it('fails the deploy when a Compose runtime stack reports zero containers', async () => {
    runtimeEmptyContainers = true;
    const run = await runPipelineToFailure({
      name: 'Empty runtime guard',
      buildWaitMode: 'container_exit_zero',
      deployEnabled: true,
      deployStackId: 20,
    });
    expect(run.errorMessage).toContain('has no containers');
  });

  it('fails a settlement-mode build whose one-shot builder exits non-zero, without deploying', async () => {
    builderExitCode = 2;
    builderRunningPolls = 0;
    const run = await runPipelineToFailure({
      name: 'Settlement build guard',
      buildWaitMode: 'settlement',
      deployEnabled: true,
      deployStackId: 20,
    });
    expect(run.errorMessage).toContain('failed container');
    expect(recorded.some((c) => c.pathname.startsWith('/api/stacks/20'))).toBe(false);
  });

  it('stops before the runtime deploy when the execution is canceled during the build', async () => {
    builderRunningPolls = Number.MAX_SAFE_INTEGER;
    const agent = await app.agent().login(adminUser);
    const createRes = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Cancel guard',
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
    const readRun = async () => {
      const res = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
      const rows = Array.isArray(res.body.data) ? res.body.data : res.body.data?.rows;
      return rows?.[0] as { state: string; executionId: number | null; errorMessage: string | null };
    };
    const running = await waitFor(
      readRun,
      (row) => Boolean(row?.executionId) && builderPollCount > 1,
      'build to start polling',
    );

    const cancelRes = await agent.resource('executions').cancel({ filterByTk: running.executionId });
    expect(cancelRes.status).toBe(200);

    const stopped = await waitFor(readRun, (row) => row?.state === 'failed', 'canceled run to stop');
    expect(stopped.errorMessage).toContain('aborted');
    expect(recorded.some((c) => c.pathname.startsWith('/api/stacks/20'))).toBe(false);
  });

  it('never sends the stored API key to a different Portainer URL', async () => {
    const agent = await app.agent().login(adminUser);
    const instance = await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).findOne({});
    const filterByTk = instance.get('id');
    const elsewhere = 'http://127.0.0.1:9';

    const draft = await agent
      .resource('portainerWorkflow')
      .testConnectionDraft({ values: { id: filterByTk, baseUrl: elsewhere, apiKey: SECRET_MASK } });
    expect(draft.status).toBe(400);

    const draftTls = await agent.resource('portainerWorkflow').testConnectionDraft({
      values: { id: filterByTk, baseUrl: portainerBaseUrl, allowInsecureTls: true, apiKey: SECRET_MASK },
    });
    expect(draftTls.status).toBe(400);

    const moved = await agent
      .resource(PORTAINER_INSTANCES_COLLECTION)
      .update({ filterByTk, values: { baseUrl: elsewhere, apiKey: SECRET_MASK } });
    expect(moved.status).toBe(400);

    const relaxedTls = await agent
      .resource(PORTAINER_INSTANCES_COLLECTION)
      .update({ filterByTk, values: { allowInsecureTls: true, apiKey: SECRET_MASK } });
    expect(relaxedTls.status).toBe(400);

    const unchanged = await agent
      .resource(PORTAINER_INSTANCES_COLLECTION)
      .update({ filterByTk, values: { baseUrl: `${portainerBaseUrl}/`, apiKey: SECRET_MASK } });
    expect(unchanged.status).toBe(200);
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

  it('lists flow-built images, retags images, enforces in-use deletion guard, cleans unused images by rule, and serves live build/deploy logs', async () => {
    const agent = await app.agent().login(adminUser);
    currentGitHeadSha = '2222222222222222222222222222222222222222';
    currentGitCommitMsg = 'Release candidate build';

    const createRes = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Portal Flow with Retention',
        enabled: true,
        gitRepositoryId: 1,
        branch: 'main',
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
        imageCleanupEnabled: true,
        imageKeepCount: 1,
        imageMaxAgeDays: 1,
        imageProtectedTags: 'latest,prod',
        imagePruneDangling: true,
        imagePruneBuildCache: true,
      },
    });
    expect(createRes.status).toBe(200);
    const pipelineId = createRes.body.data.id as number;
    expect(createRes.body.data.imageCleanupEnabled).toBe(true);
    expect(createRes.body.data.imageKeepCount).toBe(1);

    // Run pipeline -> triggers build, deploy, and automatic post-pipeline image cleanup
    const runRes = await agent.resource('portainerWorkflow').runPipelineNow({ filterByTk: pipelineId });
    expect(runRes.status).toBe(200);
    const runId = runRes.body.data.id as number;

    const settledRun = await waitFor(
      async () => {
        const res = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
        const rows = Array.isArray(res.body.data) ? res.body.data : res.body.data?.rows;
        return rows?.[0] as {
          id: number;
          executionId: number | null;
          state: string;
          cleanupResult?: {
            deletedImagesCount: number;
            untaggedCount: number;
            buildCacheReclaimedBytes: number;
            totalReclaimedBytes: number;
          } | null;
        };
      },
      (row) => Boolean(row && row.state === 'succeeded'),
      'pipeline run with auto-cleanup to succeed',
    );
    await waitFor(
      async () => {
        const ex = await app.db.getRepository('executions').findOne({ filterByTk: settledRun.executionId });
        return Number(ex?.get('status'));
      },
      (st) => Number.isFinite(st) && st !== 0,
      'execution 4 to settle',
    );

    // Verify auto-cleanup deleted main-0000222 (115MB) + dangling (45MB), untagged main-0000111 (kept :prod), kept :latest (inUse), kept :main-2222222 (latest 1), and left postgres:16 untouched!
    expect(settledRun.cleanupResult).toBeTruthy();
    expect(settledRun.cleanupResult?.deletedImagesCount).toBe(2);
    expect(settledRun.cleanupResult?.untaggedCount).toBe(1);
    expect(settledRun.cleanupResult?.buildCacheReclaimedBytes).toBe(16_000_000);
    expect(settledRun.cleanupResult?.totalReclaimedBytes).toBe(115_000_000 + 45_000_000 + 16_000_000);
    expect(mockImages.some((img) => img.RepoTags?.includes('postgres:16'))).toBe(true);
    expect(mockImages.some((img) => img.RepoTags?.includes('registry.local/portal:prod'))).toBe(true);
    expect(mockImages.some((img) => img.RepoTags?.includes('registry.local/portal:main-0000111'))).toBe(false);

    // Fetch live/persisted build & deploy logs for the run + verify v0.5.0 buildResult provenance
    const logsRes = await agent.resource('portainerWorkflow').getPipelineRunLogs({ runId, tail: 100 });
    expect(logsRes.status).toBe(200);
    expect(logsRes.body.data.pipelineLogs).toContain('Step 1 build stackId=10');
    expect(logsRes.body.data.pipelineLogs).toContain('Cleanup finished:');
    expect(logsRes.body.data.buildLive.containerLogs).toContain('pushed registry.local/portal:main-2222222');
    expect(logsRes.body.data.deployLive.containerLogs).toContain('Runtime server listening on :13000');
    expect(logsRes.body.data.run.buildResult.buildRunId).toBe(runId);
    expect(logsRes.body.data.run.buildResult.commitSha).toHaveLength(40);
    expect(logsRes.body.data.run.buildResult.resolvedImageTag).toBe('main-2222222');
    expect(logsRes.body.data.run.buildResult.dockerDaemonId).toBe('DAEMON-PORTAINER-02');
    expect(logsRes.body.data.run.buildResult.serviceArtifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          imageRef: 'registry.local/portal:main-2222222',
          imageConfigId: 'sha256:aaaa111111111111111111111111111111111111111111111111111111111111',
          architecture: 'amd64',
          os: 'linux',
        }),
      ]),
    );

    // List images scoped to this flow -> correlates main-2222222 with runId and excludes postgres:16
    const listRes = await agent.resource('portainerWorkflow').listImages({ pipelineId });
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.matchedRepositories).toContain('registry.local/portal');
    const returnedTags = (listRes.body.data.images as Array<{ repoTags: string[] }>).flatMap((i) => i.repoTags);
    expect(returnedTags).toContain('registry.local/portal:main-2222222');
    expect(returnedTags).toContain('registry.local/portal:latest');
    expect(returnedTags).not.toContain('postgres:16');

    const builtImg = (
      listRes.body.data.images as Array<{
        id: string;
        repoTags: string[];
        inUse: boolean;
        matchedRun?: { runId: number; commitSha: string };
      }>
    ).find((i) => i.repoTags.includes('registry.local/portal:main-2222222'));
    expect(builtImg?.matchedRun?.runId).toBe(runId);

    // Retag main-2222222 -> v1.0.0 and remove old tag
    const retagRes = await agent.resource('portainerWorkflow').retagImage({
      values: {
        endpointId: 2,
        imageId: builtImg?.id,
        repository: 'registry.local/portal',
        tag: 'v1.0.0',
        removeSourceTag: 'registry.local/portal:main-2222222',
      },
    });
    expect(retagRes.status).toBe(200);
    expect(retagRes.body.data.newRef).toBe('registry.local/portal:v1.0.0');
    expect(retagRes.body.data.removedSourceTag).toBe('registry.local/portal:main-2222222');

    // Attempt to delete in-use image (:latest) -> blocked with 409
    const delInUse = await agent.resource('portainerWorkflow').deleteImage({
      values: {
        endpointId: 2,
        targetRef: 'registry.local/portal:latest',
      },
    });
    expect(delInUse.status).toBe(409);

    // Dry-run cleanup preview with keepLatestCount=0 -> marks v1.0.0 for deletion without actually deleting it
    const previewRes = await agent.resource('portainerWorkflow').cleanupImages({
      values: {
        pipelineId,
        keepLatestCount: 0,
        maxAgeDays: 0,
        protectedTags: 'latest,prod',
        dryRun: true,
      },
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.dryRun).toBe(true);
    expect(previewRes.body.data.deletedImagesCount).toBe(1);
    expect(mockImages.some((img) => img.RepoTags?.includes('registry.local/portal:v1.0.0'))).toBe(true);

    // Protect v1.0.0 via ciPipelines.lastKnownGoodSnapshot -> cleanup must NOT delete or untag it!
    await ensureCiPipelines();
    await app.db.getRepository('ciPipelines').create({
      values: {
        portainerPipelineId: pipelineId,
        lastKnownGoodSnapshot: {
          verifiedImageTag: 'v1.0.0',
          verifiedAppImages: [
            {
              imageId: 'sha256:aaaa111111111111111111111111111111111111111111111111111111111111',
              imageRef: 'registry.local/portal:v1.0.0',
            },
          ],
        },
      },
    });
    const protectedPreviewRes = await agent.resource('portainerWorkflow').cleanupImages({
      values: {
        pipelineId,
        keepLatestCount: 0,
        maxAgeDays: 0,
        protectedTags: 'latest,prod',
        dryRun: true,
      },
    });
    expect(protectedPreviewRes.status).toBe(200);
    expect(protectedPreviewRes.body.data.deletedImagesCount).toBe(0);
    expect(protectedPreviewRes.body.data.untaggedCount).toBe(0);
  });

  it('automatically catches up merged commits on server restart even when lastCheckedAt is within pollIntervalSec', async () => {
    const agent = await app.agent().login(adminUser);
    currentGitHeadSha = '1111111111111111111111111111111111111111';
    currentGitCommitMsg = 'Pre-restart baseline';

    const createRes = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Restart Catch-Up Pipeline',
        enabled: true,
        gitRepositoryId: 1,
        branch: 'main',
        pollIntervalSec: 3600,
        buildStackId: 10,
        buildStackName: 'portal-builder',
        buildWaitMode: 'settlement',
        deployEnabled: false,
      },
    });
    expect(createRes.status).toBe(200);
    const pipelineId = createRes.body.data.id as number;

    // Simulate a recent poll just 10s ago (far below the 3600s pollIntervalSec), followed by a new merged commit before/during server restart.
    await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).update({
      filterByTk: pipelineId,
      values: { lastCheckedAt: new Date(Date.now() - 10_000) },
    });
    currentGitHeadSha = '5555555555555555555555555555555555555555';
    currentGitCommitMsg = 'Merge feature branch while server was restarting';

    const plugin = app.pm.get('workflow-portainer') as PluginWorkflowPortainerServer;
    const svc = plugin.gitPipelineService as unknown as {
      startupDelayMs?: number;
      start: () => Promise<void>;
      stop: () => Promise<void>;
    };
    await svc.stop();
    svc.startupDelayMs = 30;
    await svc.start();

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
        };
      },
      (row) => Boolean(row && row.state === 'succeeded'),
      'startup catch-up run to succeed after restart',
    );
    await waitFor(
      async () => {
        const ex = await app.db.getRepository('executions').findOne({ filterByTk: settledRun.executionId });
        return Number(ex?.get('status'));
      },
      (st) => Number.isFinite(st) && st !== 0,
      'startup catch-up execution to settle',
    );

    expect(settledRun.triggeredBy).toBe('schedule');
    expect(settledRun.commitSha).toBe('5555555555555555555555555555555555555555');

    // A second HA node starting right after must see the fresh lastCheckedAt and NOT trigger a duplicate run.
    const runsBeforeSecondNode = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
    const countBefore = Array.isArray(runsBeforeSecondNode.body.data)
      ? runsBeforeSecondNode.body.data.length
      : Number(runsBeforeSecondNode.body.data?.count ?? 0);

    await plugin.gitPipelineService.pollDuePipelines({ forceBeforeMs: Date.now() - 5_000 });
    const runsAfterSecondNode = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
    const countAfter = Array.isArray(runsAfterSecondNode.body.data)
      ? runsAfterSecondNode.body.data.length
      : Number(runsAfterSecondNode.body.data?.count ?? 0);
    expect(countAfter).toBe(countBefore);
  });

  it('retains startup catch-up when initial lock is busy and recovers orphaned running runs missing executions', async () => {
    const agent = await app.agent().login(adminUser);
    currentGitHeadSha = '1111111111111111111111111111111111111111';

    const createRes = await agent.resource('portainerWorkflow').createPipeline({
      values: {
        name: 'Lock Retry & Orphan Recovery Pipeline',
        enabled: true,
        gitRepositoryId: 1,
        branch: 'main',
        pollIntervalSec: 3600,
        buildStackId: 10,
        buildStackName: 'portal-builder',
        buildWaitMode: 'settlement',
        deployEnabled: false,
      },
    });
    expect(createRes.status).toBe(200);
    const pipelineId = createRes.body.data.id as number;

    // Seed an orphaned 'running' run whose execution row disappeared across a crash.
    const orphanRun = await app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).create({
      values: {
        pipelineId,
        gitRepositoryId: 1,
        branch: 'main',
        commitSha: '1111111111111111111111111111111111111111',
        triggeredBy: 'schedule',
        state: 'running',
        currentStage: 'build',
        executionId: 999999999,
        startedAt: new Date(Date.now() - 120_000),
      },
    });

    await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).update({
      filterByTk: pipelineId,
      values: { lastCheckedAt: new Date(Date.now() - 15_000) },
    });
    currentGitHeadSha = '6666666666666666666666666666666666666666';

    const plugin = app.pm.get('workflow-portainer') as PluginWorkflowPortainerServer;
    const svc = plugin.gitPipelineService as unknown as {
      startupDelayMs?: number;
      start: () => Promise<void>;
      stop: () => Promise<void>;
      tick: () => Promise<void>;
    };
    await svc.stop();
    // Large delay so we can drive ticks deterministically while testing lock contention first.
    svc.startupDelayMs = 60_000;
    await svc.start();

    const lockSpy = vi.spyOn(app.lockManager, 'tryAcquire').mockRejectedValueOnce(new Error('lock is locked'));
    try {
      // First tick: reconcileRuns lock fails -> pollDuePipelines still acquires? Wait: make poll lock fail too!
      lockSpy.mockRejectedValueOnce(new Error('lock is locked'));
      await svc.tick();
    } finally {
      lockSpy.mockRestore();
    }

    // Orphan run is still running and new commit was not checked yet because the lock was busy.
    const orphanStillRunning = await app.db
      .getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION)
      .findOne({ filterByTk: orphanRun.get('id') });
    expect(orphanStillRunning?.get('state')).toBe('running');

    // Second tick after lock clears: reconciles the orphaned run to failed AND executes the retained startup catch-up!
    await svc.tick();

    const recoveredOrphan = await app.db
      .getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION)
      .findOne({ filterByTk: orphanRun.get('id') });
    expect(recoveredOrphan?.get('state')).toBe('failed');
    expect(String(recoveredOrphan?.get('errorMessage') ?? '')).toContain('not found');

    const newRun = await waitFor(
      async () => {
        const res = await agent.resource('portainerWorkflow').listPipelineRuns({ pipelineId });
        const rows = Array.isArray(res.body.data) ? res.body.data : res.body.data?.rows;
        return (rows as Array<{ id: number; executionId: number | null; state: string; commitSha: string }>)?.find(
          (r) => r.commitSha === '6666666666666666666666666666666666666666',
        );
      },
      (row) => Boolean(row && row.state === 'succeeded'),
      'retained startup catch-up run after lock release',
    );
    await waitFor(
      async () => {
        const ex = await app.db.getRepository('executions').findOne({ filterByTk: newRun?.executionId });
        return Number(ex?.get('status'));
      },
      (st) => Number.isFinite(st) && st !== 0,
      'retained startup catch-up execution to settle',
    );
    expect(newRun?.commitSha).toBe('6666666666666666666666666666666666666666');
  });
});
