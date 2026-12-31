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
import type { Context } from '@nocobase/actions';
import type Application from '@nocobase/server';
import { SECRET_MASK } from '../../shared/constants';
import {
  buildEffectiveStackEnv,
  normalizeGitReference,
  parseDotEnvText,
  parseDynamicEnvWithSecrets,
} from '../../shared/env';
import { createPortainerResourceActions } from '../actions/portainer';
import { executePortainerControl } from '../instructions/PortainerStackControlInstruction';
import { sanitizePortainerInput } from '../instructions/helpers';
import { executePortainerRedeploy } from '../instructions/PortainerStackRedeployInstruction';
import { PluginWorkflowPortainerServer } from '../plugin';
import { GitPipelineService } from '../services/GitPipelineService';
import {
  canUserAccessGitRepository,
  listAccessibleGitRepositories,
  scopeAllowsRepository,
} from '../services/GitBranchWatcher';
import {
  assertValidContainerId,
  assertValidPortainerUrl,
  computeDockerContainerStats,
  deploymentCooldownSeconds,
  demuxDockerLogBuffer,
  encodeDockerImagePathRef,
  PortainerApiError,
  PortainerClient,
} from '../services/PortainerClient';

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

function createFakeApp(instanceRow: Record<string, unknown>): Application {
  const model = {
    get: (key: string) => instanceRow[key],
  };
  return {
    aesEncryptor: {
      decrypt: async (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
      encrypt: async (v: string) => `enc:${v}`,
    },
    db: {
      getRepository: () => ({
        findOne: async () => model,
      }),
    },
  } as unknown as Application;
}

describe('Portainer deployment cooldown errors', () => {
  const message = 'failed to deploy a stack: Docker host deployment cooldown is active; retry in 28 seconds';
  it('reads explicit retry seconds from a rejected write or a failed deployment', () => {
    const put = new PortainerApiError('Unable to deploy', { code: 'HTTP_500', details: { details: message } });
    expect(deploymentCooldownSeconds(put, false)).toBe(28);
    expect(deploymentCooldownSeconds(new PortainerApiError(message, { code: 'HTTP_409' }), false)).toBe(28);
    expect(
      deploymentCooldownSeconds(
        new PortainerApiError('Portainer deployment failed: ' + message, { code: 'DEPLOYMENT_FAILED' }),
        true,
      ),
    ).toBe(28);
  });

  it('does not replay a write after a failed poll, network error, or unrelated retry hint', () => {
    expect(deploymentCooldownSeconds(new PortainerApiError(message, { code: 'HTTP_500' }), true)).toBeUndefined();
    expect(deploymentCooldownSeconds(new PortainerApiError(message, { code: 'ECONNRESET' }), false)).toBeUndefined();
    for (const text of [
      'retry in 28 seconds',
      'Docker host has reached its limit of 1 concurrent deployments',
      message.replace('28', '0'),
      message.replace('28', '3601'),
    ]) {
      expect(
        deploymentCooldownSeconds(new PortainerApiError(text, { code: 'DEPLOYMENT_FAILED' }), true),
      ).toBeUndefined();
    }
  });
});

describe('plugin-workflow-portainer shared env & server instructions', () => {
  let server: http.Server;
  let baseUrl = '';
  let recorded: RecordedRequest[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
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
        recorded.push({
          method: req.method || 'GET',
          url: req.url || '/',
          headers: req.headers,
          body: parsedBody,
        });

        const url = new URL(req.url || '/', 'http://127.0.0.1');

        if (req.method === 'GET' && url.pathname === '/api/stacks/10') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: 10,
              Name: 'api-build-stack',
              EndpointId: 2,
              Status: 1,
              Env: [
                { name: 'EXISTING_FLAG', value: 'keep-me' },
                { name: 'DB_PASSWORD', value: 'super-secret-db' },
                { name: 'IMAGE_TAG', value: 'old-tag' },
              ],
              GitConfig: {
                URL: 'https://gitlab.example.com/org/service.git',
                ReferenceName: 'refs/heads/develop',
                Authentication: {
                  Username: 'gitbot',
                  GitCredentialID: 7,
                },
              },
            }),
          );
          return;
        }

        if (req.method === 'PUT' && url.pathname === '/api/stacks/10/git/redeploy') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 10, Name: 'api-build-stack', EndpointId: 2, Status: 1 }));
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/stacks/20') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              Id: 20,
              Name: 'api-prod-deploy',
              EndpointId: 3,
              Status: 1,
              Env: [{ name: 'PORT', value: '8080' }],
              GitConfig: null,
            }),
          );
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/stacks/20/file') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              StackFileContent: 'services:\n  app:\n    image: registry.local/api:${IMAGE_TAG}\n',
            }),
          );
          return;
        }

        if (req.method === 'PUT' && url.pathname === '/api/stacks/20') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 20, Name: 'api-prod-deploy', EndpointId: 3, Status: 1 }));
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/stacks/20/stop') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ Id: 20, Name: 'api-prod-deploy', EndpointId: 3, Status: 2 }));
          return;
        }

        if (req.method === 'POST' && url.pathname.startsWith('/api/stacks/webhooks/')) {
          res.writeHead(204);
          res.end();
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/endpoints') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              { Id: 2, Name: 'Staging Docker', Type: 1, Status: 1 },
              { Id: 3, Name: 'Prod Docker', Type: 1, Status: 1 },
            ]),
          );
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/stacks') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              { Id: 10, Name: 'api-build-stack', EndpointId: 2, Status: 1 },
              { Id: 20, Name: 'api-prod-deploy', EndpointId: 3, Status: 1 },
            ]),
          );
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/endpoints/2/docker/containers/abcdef1234567890/start') {
          res.writeHead(304);
          res.end();
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/endpoints/2/docker/containers/abcdef1234567890/stop') {
          res.writeHead(204);
          res.end();
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/endpoints/2/docker/containers/abcdef1234567890/restart') {
          res.writeHead(204);
          res.end();
          return;
        }

        if (req.method === 'DELETE' && url.pathname === '/api/endpoints/2/docker/containers/abcdef1234567890') {
          res.writeHead(204);
          res.end();
          return;
        }

        if (req.method === 'GET' && url.pathname.endsWith('/docker/images/json')) {
          const isEp2 = url.pathname.includes('/endpoints/2/');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                Id: isEp2 ? 'sha256:111122223333444455556666' : 'sha256:aaaabbbbccccddddeeeeffff',
                RepoTags: isEp2 ? ['registry.local/api:v1.4.0'] : ['postgres:16', 'postgres:latest'],
                Size: 80_000_000,
                Created: isEp2 ? 1765000000 : 1764000000,
              },
            ]),
          );
          return;
        }

        if (req.method === 'GET' && url.pathname.endsWith('/docker/containers/json')) {
          const filters = url.searchParams.get('filters') || '';
          if (filters.includes('api-prod-deploy') && recorded.some((r) => r.url.includes('/stacks/20/stop'))) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([]));
            return;
          }
          if (url.pathname.includes('/endpoints/3/')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify([
                {
                  Id: 'fedcba0987654321',
                  Names: ['/standalone-redis'],
                  Image: 'redis:7-alpine',
                  State: 'exited',
                  Status: 'Exited (0) 5 minutes ago',
                  Ports: [{ PrivatePort: 6379, Type: 'tcp' }],
                  Mounts: [{ Type: 'volume', Name: 'redis_data', Destination: '/data', RW: true }],
                  NetworkSettings: {
                    Networks: {
                      bridge: { IPAddress: '172.17.0.9' },
                    },
                  },
                },
              ]),
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify([
              {
                Id: 'abcdef1234567890',
                Names: ['/api-build-stack-app-1'],
                Image: 'registry.local/api:v1.4.0',
                ImageID: 'sha256:111122223333444455556666',
                State: 'running',
                Status: 'Up 12 seconds (healthy)',
                Labels: {
                  'com.docker.compose.project': 'api-build-stack',
                  'com.docker.compose.service': 'app',
                },
                Ports: [{ IP: '0.0.0.0', PublicPort: 8080, PrivatePort: 3000, Type: 'tcp' }],
                Mounts: [{ Type: 'volume', Name: 'app_uploads', Destination: '/var/app/uploads', RW: true }],
                NetworkSettings: {
                  Networks: {
                    api_net: { IPAddress: '172.20.0.5' },
                  },
                },
              },
            ]),
          );
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not found' }));
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    recorded = [];
  });

  it('merges existing Stack Env, dynamic JSON, .env text, and key-value pairs while masking secrets', () => {
    const parsedDotEnv = parseDotEnvText(
      '# comment\nexport NODE_ENV="production"\nDATABASE_URL="postgres://u:p@db:5432/app?sslmode=disable"\n',
    );
    expect(parsedDotEnv).toEqual([
      { name: 'NODE_ENV', value: 'production' },
      { name: 'DATABASE_URL', value: 'postgres://u:p@db:5432/app?sslmode=disable' },
    ]);

    const merged = buildEffectiveStackEnv({
      existingEnv: [
        { name: 'KEEP_EXISTING', value: '1' },
        { name: 'IMAGE_TAG', value: 'v0.9.0' },
        { name: 'JWT_SECRET', value: 'existing-jwt-secret' },
      ],
      strategy: 'merge',
      dynamicEnv: '{"IMAGE_TAG":"v1.0.0","EXTRA_JSON":"from-catalog"}',
      envText: 'EXTRA_JSON=from-dotenv\nLOG_LEVEL=info',
      envPairs: [
        { name: 'IMAGE_TAG', value: 'v1.1.0', secret: false },
        { name: 'CUSTOM_INTERNAL', value: 'hidden-val', secret: true },
      ],
    });

    expect(merged.env).toEqual([
      { name: 'KEEP_EXISTING', value: '1' },
      { name: 'IMAGE_TAG', value: 'v1.1.0' },
      { name: 'JWT_SECRET', value: 'existing-jwt-secret' },
      { name: 'EXTRA_JSON', value: 'from-dotenv' },
      { name: 'LOG_LEVEL', value: 'info' },
      { name: 'CUSTOM_INTERNAL', value: 'hidden-val' },
    ]);
    expect(merged.maskedEnv.JWT_SECRET).toBe(SECRET_MASK);
    expect(merged.maskedEnv.CUSTOM_INTERNAL).toBe(SECRET_MASK);
    expect(merged.maskedEnv.IMAGE_TAG).toBe('v1.1.0');
  });

  it('masks secret dynamic env values in every input shape before they are logged', () => {
    const asArray = sanitizePortainerInput({
      dynamicEnv: [
        { name: 'DB_PASSWORD', value: 'p4ss' },
        { name: 'LICENSE', value: 'flagged', secret: true },
        { name: 'PUBLIC', value: 'ok' },
      ],
    });
    expect(asArray.dynamicEnv).toEqual({ DB_PASSWORD: SECRET_MASK, LICENSE: SECRET_MASK, PUBLIC: 'ok' });
    expect(JSON.stringify(sanitizePortainerInput({ dynamicEnv: 'API_TOKEN=abc\nA=1' }))).not.toContain('abc');
    expect(sanitizePortainerInput({ dynamicEnv: '{broken' }).dynamicEnv).toBe(SECRET_MASK);
    expect(sanitizePortainerInput({ dynamicEnv: '[broken' }).dynamicEnv).toBe(SECRET_MASK);
    expect(() => parseDynamicEnvWithSecrets('[broken')).toThrow('Dynamic environment JSON is invalid');
  });

  it('normalizes Git references while preserving existing refs/* values', () => {
    expect(normalizeGitReference('', 'refs/heads/release')).toBe('refs/heads/release');
    expect(normalizeGitReference('feature/ci', 'refs/heads/main')).toBe('refs/heads/feature/ci');
    expect(normalizeGitReference('refs/tags/v2.0.0', 'refs/heads/main')).toBe('refs/tags/v2.0.0');
  });

  it('redeploys a Git-backed Portainer Stack preserving GitCredentialID and existing Stack Env', async () => {
    const app = createFakeApp({
      id: 1,
      name: 'Portainer Primary',
      baseUrl,
      apiKey: 'enc:ptr_test_key_123',
      enabled: true,
      isDefault: true,
      defaultTimeoutMs: 30_000,
    });

    const result = await executePortainerRedeploy(app, {
      stackId: 10,
      gitReference: 'release/1.4',
      envStrategy: 'merge',
      dynamicEnv: { BUILD_NUMBER: 42 },
      envPairs: [{ name: 'IMAGE_TAG', value: 'v1.4.0', secret: false }],
    });

    expect(result.ok).toBe(true);
    expect(result.stackType).toBe('git');
    expect(result.endpointId).toBe(2);
    expect(result.gitReference).toBe('refs/heads/release/1.4');
    expect(result.healthy).toBe(true);
    expect(result.runningCount).toBe(1);
    expect(result.appliedEnv).toMatchObject({ DB_PASSWORD: SECRET_MASK, IMAGE_TAG: 'v1.4.0' });

    const redeployCall = recorded.find((r) => r.method === 'PUT' && r.url.startsWith('/api/stacks/10/git/redeploy'));
    expect(redeployCall).toBeDefined();
    expect(redeployCall?.url).toContain('endpointId=2');
    expect(redeployCall?.headers['x-api-key']).toBe('ptr_test_key_123');
    expect(redeployCall?.body).toMatchObject({
      repositoryReferenceName: 'refs/heads/release/1.4',
      repositoryAuthentication: true,
      repositoryGitCredentialID: 7,
      repositoryUsername: 'gitbot',
      env: [
        { name: 'EXISTING_FLAG', value: 'keep-me' },
        { name: 'DB_PASSWORD', value: 'super-secret-db' },
        { name: 'IMAGE_TAG', value: 'v1.4.0' },
        { name: 'BUILD_NUMBER', value: '42' },
      ],
    });
  });

  it('redeploys a separate non-Git Compose Deploy Stack with repullImage and Replace strategy', async () => {
    const app = createFakeApp({
      id: 1,
      name: 'Portainer Primary',
      baseUrl,
      apiKey: 'enc:ptr_test_key_123',
      enabled: true,
      isDefault: true,
    });

    const result = await executePortainerRedeploy(app, {
      endpointId: 3,
      stackId: 20,
      repullImage: true,
      prune: true,
      envStrategy: 'replace',
      envText: 'IMAGE_TAG=v1.4.0\nPORT=9090',
    });

    expect(result.ok).toBe(true);
    expect(result.stackType).toBe('compose');
    expect(result).toMatchObject({ composeProject: true });
    expect(result.appliedEnv).toEqual({ IMAGE_TAG: 'v1.4.0', PORT: '9090' });

    const composePut = recorded.find((r) => r.method === 'PUT' && r.url.startsWith('/api/stacks/20?'));
    expect(composePut).toBeDefined();
    expect(composePut?.body).toMatchObject({
      pullImage: true,
      prune: true,
      env: [
        { name: 'IMAGE_TAG', value: 'v1.4.0' },
        { name: 'PORT', value: '9090' },
      ],
    });
  });

  it('triggers Stack Webhook without leaking X-API-Key header and supports Control inspect/stop', async () => {
    const app = createFakeApp({
      id: 1,
      name: 'Portainer Primary',
      baseUrl,
      apiKey: 'enc:ptr_test_key_123',
      enabled: true,
      isDefault: true,
    });

    const webhookRes = await executePortainerRedeploy(app, {
      mode: 'webhook',
      webhookId: '638e6967-ef77-4906-8af8-236800621360',
      webhookTag: 'v1.4.0',
    });
    expect(webhookRes.stackType).toBe('webhook');

    const hookCall = recorded.find((r) => r.url.startsWith('/api/stacks/webhooks/'));
    expect(hookCall?.url).toBe('/api/stacks/webhooks/638e6967-ef77-4906-8af8-236800621360?tag=v1.4.0');
    expect(hookCall?.headers['x-api-key']).toBeUndefined();

    const inspectRes = await executePortainerControl(app, {
      stackId: 10,
      action: 'inspect',
    });
    expect(inspectRes.healthy).toBe(true);
    expect(inspectRes.currentEnv.DB_PASSWORD).toBe(SECRET_MASK);

    const stopRes = await executePortainerControl(app, {
      stackId: 20,
      action: 'stop',
    });
    expect(stopRes.action).toBe('stop');
    expect(stopRes.stackStatus).toBe(2);
    expect(stopRes.healthy).toBe(true);
  });

  it('rejects unsafe URLs with non-HTTP schemes or embedded credentials', () => {
    expect(() => assertValidPortainerUrl('ftp://portainer.local')).toThrow(PortainerApiError);
    expect(() => assertValidPortainerUrl('https://admin:secret@portainer.local:9443')).toThrow(PortainerApiError);
  });

  it('polls asynchronous Portainer Status=3 (Deploying) until Active or throws on Status=4 (Error)', async () => {
    const client = new PortainerClient({ baseUrl, apiKey: 'ptr_test_key_123', timeoutMs: 5_000 });
    let pollCalls = 0;
    vi.spyOn(client, 'getRawStack').mockImplementation(async () => {
      pollCalls += 1;
      if (pollCalls < 2) {
        return { Id: 10, Name: 'api-build-stack', EndpointId: 2, Status: 3 };
      }
      return { Id: 10, Name: 'api-build-stack', EndpointId: 2, Status: 1 };
    });

    const settled = await client.waitForStackSettlement(
      10,
      { Id: 10, Name: 'api-build-stack', EndpointId: 2, Status: 3 },
      { pollIntervalMs: 50, timeoutMs: 2_000 },
    );
    expect(settled.Status).toBe(1);
    expect(pollCalls).toBe(2);

    vi.spyOn(client, 'getRawStack').mockResolvedValueOnce({
      Id: 10,
      Name: 'api-build-stack',
      EndpointId: 2,
      Status: 4,
      DeploymentStatus: [{ Status: 4, Time: 123, Message: 'Dockerfile syntax error on line 4' }],
    });

    await expect(
      client.waitForStackSettlement(
        10,
        { Id: 10, Name: 'api-build-stack', EndpointId: 2, Status: 3 },
        { pollIntervalMs: 50, timeoutMs: 2_000 },
      ),
    ).rejects.toThrow('Dockerfile syntax error on line 4');
  });

  it('enforces ACL on metadata actions and masks stored secrets in API responses', async () => {
    const allowRules = new Map<string, (ctx: Record<string, unknown>) => boolean>();
    let responseMiddleware: ((ctx: Record<string, unknown>, next: () => Promise<void>) => Promise<void>) | null = null;
    const registeredInstructions = new Map<string, unknown>();

    const fakePlugin = Object.create(PluginWorkflowPortainerServer.prototype) as {
      app: Record<string, unknown>;
    };
    fakePlugin.app = {
      on: vi.fn(),
      pm: {
        get: () => ({
          registerInstruction: (name: string, inst: unknown) => registeredInstructions.set(name, inst),
        }),
      },
      resourceManager: {
        define: vi.fn(),
        use: (mw: (ctx: Record<string, unknown>, next: () => Promise<void>) => Promise<void>) => {
          responseMiddleware = mw;
        },
      },
      acl: {
        registerSnippet: vi.fn(),
        allow: (_res: string, action: string, fn: (ctx: Record<string, unknown>) => boolean) => {
          allowRules.set(action, fn);
        },
        can: ({ role, resource, action }: { role: string; resource: string; action: string }) => {
          if (role === 'workflow_editor' && resource === 'workflows' && action === 'update') {
            return true;
          }
          return false;
        },
      },
    };

    await PluginWorkflowPortainerServer.prototype.load.call(fakePlugin);

    expect(registeredInstructions.has('portainer-stack-redeploy')).toBe(true);
    expect(registeredInstructions.has('portainer-stack-control')).toBe(true);

    const checkListStacks = allowRules.get('listStacks');
    expect(checkListStacks).toBeDefined();
    expect(checkListStacks?.({ state: {} })).toBe(false);
    expect(checkListStacks?.({ state: { currentUser: { id: 2 }, currentRoles: ['member'] } })).toBe(false);
    expect(checkListStacks?.({ state: { currentUser: { id: 3 }, currentRoles: ['workflow_editor'] } })).toBe(true);
    expect(checkListStacks?.({ state: { currentUser: { id: 1 }, currentRoles: ['root'] } })).toBe(true);

    const editor = { currentUser: { id: 3 }, currentRoles: ['workflow_editor'] };
    expect(allowRules.has('getContainerLogs')).toBe(false);
    expect(allowRules.has('getStackOverview')).toBe(false);
    expect(allowRules.has('listContainers')).toBe(false);
    expect(allowRules.has('getContainersStats')).toBe(false);
    expect(allowRules.has('listImages')).toBe(false);
    expect(allowRules.get('getStackDetail')?.({ state: editor })).toBe(true);
    expect(allowRules.get('getStackDetail')?.({ state: editor, action: { params: { includeValues: 'true' } } })).toBe(
      false,
    );

    const ctx: Record<string, unknown> = {
      action: { resourceName: 'portainerInstances' },
      body: {
        data: [
          {
            id: 1,
            name: 'Prod',
            apiKey: 'enc:secret-key',
            gitAccessToken: 'enc:git-pat',
          },
        ],
      },
    };
    await responseMiddleware?.(ctx, async () => {});
    const maskedRow = (ctx.body as { data: Array<Record<string, string>> }).data[0];
    expect(maskedRow.apiKey).toBe(SECRET_MASK);
    expect(maskedRow.gitAccessToken).toBe(SECRET_MASK);
    expect(allowRules.has('controlStack')).toBe(false);
    expect(allowRules.has('controlContainer')).toBe(false);
  });

  it('aborts when a pipeline execution row is deleted and rethrows cleanup aborts instead of succeeding', async () => {
    const fakeApp = {
      db: {
        getRepository: () => ({
          findOne: vi.fn(async () => null),
        }),
      },
      logger: { warn: vi.fn() },
    } as unknown as Application;
    const service = new GitPipelineService(fakeApp) as unknown as {
      abortIfExecutionEnded: (executionId: number | null, controller: AbortController) => Promise<void>;
      runPostPipelineCleanup: (
        pipeline: { get(k: string): unknown },
        dynamicEnv: Record<string, string>,
        signal: AbortSignal,
        emitLog: (stage: string, msg: string) => void,
      ) => Promise<unknown>;
    };

    const controller = new AbortController();
    await service.abortIfExecutionEnded(999, controller);
    expect(controller.signal.aborted).toBe(true);

    const aborted = new AbortController();
    aborted.abort();
    const pipelineStub = { get: () => null };
    await expect(service.runPostPipelineCleanup(pipelineStub, {}, aborted.signal, () => {})).rejects.toThrow();
  });

  it('computes live Docker container stats, demuxes binary log frames, and builds getStackOverview', async () => {
    const stats = computeDockerContainerStats({
      cpu_stats: {
        cpu_usage: { total_usage: 250_000_000 },
        system_cpu_usage: 2_000_000_000,
        online_cpus: 2,
      },
      precpu_stats: {
        cpu_usage: { total_usage: 150_000_000 },
        system_cpu_usage: 1_000_000_000,
      },
      memory_stats: {
        usage: 120 * 1024 * 1024,
        limit: 1024 * 1024 * 1024,
        stats: { inactive_file: 20 * 1024 * 1024 },
      },
      networks: {
        eth0: { rx_bytes: 4096, tx_bytes: 2048 },
        eth1: { rx_bytes: 1024, tx_bytes: 512 },
      },
      blkio_stats: {
        io_service_bytes_recursive: [
          { op: 'Read', value: 8192 },
          { op: 'Write', value: 4096 },
        ],
      },
      pids_stats: { current: 7 },
    });

    expect(stats.cpuPercent).toBe(20);
    expect(stats.memUsageBytes).toBe(100 * 1024 * 1024);
    expect(stats.memLimitBytes).toBe(1024 * 1024 * 1024);
    expect(stats.memPercent).toBe(9.77);
    expect(stats.netRxBytes).toBe(5120);
    expect(stats.netTxBytes).toBe(2560);
    expect(stats.blockReadBytes).toBe(8192);
    expect(stats.blockWriteBytes).toBe(4096);
    expect(stats.pids).toBe(7);

    const line1 = Buffer.from('2026-11-26T16:25:00Z nginx ready\n', 'utf8');
    const hdr1 = Buffer.alloc(8);
    hdr1[0] = 1;
    hdr1.writeUInt32BE(line1.length, 4);
    const line2 = Buffer.from('2026-11-26T16:25:01Z worker started\n', 'utf8');
    const hdr2 = Buffer.alloc(8);
    hdr2[0] = 2;
    hdr2.writeUInt32BE(line2.length, 4);
    const muxBuf = Buffer.concat([hdr1, line1, hdr2, line2]);

    expect(demuxDockerLogBuffer(muxBuf)).toBe(
      '2026-11-26T16:25:00Z nginx ready\n2026-11-26T16:25:01Z worker started\n',
    );
    expect(demuxDockerLogBuffer(Buffer.from('plain tty log\n', 'utf8'))).toBe('plain tty log\n');
    expect(() => assertValidContainerId('../bad-path')).toThrow(PortainerApiError);
    expect(assertValidContainerId('afb6265776d5')).toBe('afb6265776d5');
    expect(encodeDockerImagePathRef('local/portainer-e2e:v0.6.0')).toBe('local/portainer-e2e%3Av0.6.0');
    expect(encodeDockerImagePathRef('local/portainer-e2e:v0.6.0')).not.toContain('%2F');

    const app = createFakeApp({
      id: 1,
      name: 'Primary Portainer',
      baseUrl,
      apiKey: 'enc:ptr_test_key_123',
      enabled: true,
      defaultTimeoutMs: 10_000,
    });

    vi.spyOn(PortainerClient.prototype, 'getContainerLiveStats').mockResolvedValueOnce(stats);

    const actions = createPortainerResourceActions(app);
    const ctx = {
      action: { params: { instanceId: 1, stackId: 10 } },
      t: (k: string) => k,
      throw: (code: number, msg: string) => {
        throw new Error(`${code}:${msg}`);
      },
      body: undefined as unknown,
    } as unknown as Context;

    await actions.getStackOverview(ctx, async () => {});
    const overview = ctx.body as {
      detail: { env: Array<{ name: string; value: string; sensitive: boolean }> };
      summary: { totalCpuPercent: number; runningCount: number };
    };
    expect(overview.summary.totalCpuPercent).toBe(20);
    expect(overview.summary.runningCount).toBe(1);
    const dbSecret = overview.detail.env.find((item) => item.name === 'DB_PASSWORD');
    const existingFlag = overview.detail.env.find((item) => item.name === 'EXISTING_FLAG');
    expect(dbSecret?.sensitive).toBe(true);
    expect(dbSecret?.value).toBe(SECRET_MASK);
    expect(existingFlag?.sensitive).toBe(false);
    expect(existingFlag?.value).toBe('keep-me');
  });

  it('lists containers across endpoints with filters/pagination, controls start/stop/restart/remove, and correlates multi-endpoint images with services', async () => {
    const app = createFakeApp({
      id: 1,
      name: 'Primary Portainer',
      baseUrl,
      apiKey: 'enc:ptr_test_key_123',
      enabled: true,
      defaultTimeoutMs: 10_000,
    });

    vi.spyOn(PortainerClient.prototype, 'getContainerLiveStats').mockResolvedValue({
      cpuPercent: 8.5,
      memUsageBytes: 64 * 1024 * 1024,
      memLimitBytes: 512 * 1024 * 1024,
      memPercent: 12.5,
      netRxBytes: 1024,
      netTxBytes: 512,
      blockReadBytes: 0,
      blockWriteBytes: 0,
      pids: 5,
    });

    const actions = createPortainerResourceActions(app);
    const makeCtx = (params: Record<string, unknown>) =>
      ({
        action: { params },
        t: (k: string) => k,
        throw: (code: number, msg: string) => {
          throw new Error(`${code}:${msg}`);
        },
        body: undefined as unknown,
      }) as unknown as Context;

    // 1. Multi-endpoint container listing with full metadata
    const listAllCtx = makeCtx({ instanceId: 1, page: 1, pageSize: 10 });
    await actions.listContainers(listAllCtx, async () => {});
    const allRes = listAllCtx.body as {
      containers: Array<{
        name: string;
        service?: string;
        stackName?: string;
        stackId?: number | null;
        endpointName?: string;
        networks?: Array<{ name: string; ipAddress?: string }>;
        mounts?: Array<{ name?: string; destination: string }>;
        stats?: { cpuPercent: number } | null;
      }>;
      summary: { totalCount: number; runningCount: number; stoppedCount: number };
      filterOptions: { stacks: string[]; volumes: string[]; networks: string[] };
    };
    expect(allRes.summary).toMatchObject({ totalCount: 2, runningCount: 1, stoppedCount: 1 });
    expect(allRes.filterOptions.stacks).toEqual(['api-build-stack']);
    expect(allRes.filterOptions.networks).toEqual(['api_net', 'bridge']);
    expect(allRes.filterOptions.volumes).toEqual(['app_uploads', 'redis_data']);
    const runningApp = allRes.containers.find((c) => c.name === 'api-build-stack-app-1');
    expect(runningApp).toMatchObject({
      service: 'app',
      stackName: 'api-build-stack',
      stackId: 10,
      endpointName: 'Staging Docker',
      networks: [{ name: 'api_net', ipAddress: '172.20.0.5' }],
      stats: { cpuPercent: 8.5 },
    });

    // 2. Filtering by standalone stack + volume
    const standaloneCtx = makeCtx({
      instanceId: 1,
      stack: '__standalone__',
      volume: 'redis_data',
      includeStats: false,
    });
    await actions.listContainers(standaloneCtx, async () => {});
    const standaloneRes = standaloneCtx.body as { containers: Array<{ name: string }> };
    expect(standaloneRes.containers.map((c) => c.name)).toEqual(['standalone-redis']);

    // 3. Container lifecycle actions: start (304 idempotent), stop, restart, remove (force + v)
    for (const op of ['start', 'stop', 'restart'] as const) {
      const ctrlCtx = makeCtx({
        instanceId: 1,
        endpointId: 2,
        containerId: 'abcdef1234567890',
        operation: op,
      });
      await actions.controlContainer(ctrlCtx, async () => {});
      expect(ctrlCtx.body).toMatchObject({ ok: true, operation: op });
    }

    const rmCtx = makeCtx({
      instanceId: 1,
      endpointId: 2,
      containerId: 'abcdef1234567890',
      operation: 'remove',
      force: true,
      removeVolumes: true,
    });
    await actions.controlContainer(rmCtx, async () => {});
    expect(rmCtx.body).toMatchObject({ ok: true, operation: 'remove' });
    const deleteCall = recorded.find(
      (r) => r.method === 'DELETE' && r.url.startsWith('/api/endpoints/2/docker/containers/abcdef1234567890'),
    );
    expect(deleteCall?.url).toContain('force=true');
    expect(deleteCall?.url).toContain('v=true');

    // 4. Multi-endpoint images catalog with environment name and container service usage
    const imagesCtx = makeCtx({ instanceId: 1, containerService: 'app' });
    await actions.listImages(imagesCtx, async () => {});
    const imagesRes = imagesCtx.body as {
      endpointId: number | null;
      images: Array<{
        endpointId?: number;
        endpointName?: string;
        inUse: boolean;
        usedByContainers: Array<{ name: string; serviceName?: string; stackName?: string }>;
      }>;
    };
    expect(imagesRes.endpointId).toBeNull();
    expect(imagesRes.images).toHaveLength(1);
    expect(imagesRes.images[0]).toMatchObject({
      endpointId: 2,
      endpointName: 'Staging Docker',
      inUse: true,
      usedByContainers: [
        expect.objectContaining({
          name: 'api-build-stack-app-1',
          serviceName: 'app',
          stackName: 'api-build-stack',
        }),
      ],
    });
  });

  it('supports plugin-git-manager 1.6.1 $and/$or/$eq/$in repository ACL scopes for admin and restricted roles', async () => {
    // Exact scope format written by plugin-git-manager syncScopedActions: { $and: [{ id: { $in: ids } }] }
    expect(scopeAllowsRepository({ $and: [{ id: { $in: [1, 2] } }] }, 1)).toBe(true);
    expect(scopeAllowsRepository({ $and: [{ id: { $in: ['1', '2'] } }] }, 2)).toBe(true);
    expect(scopeAllowsRepository({ $and: [{ id: { $in: [1, 2] } }] }, 3)).toBe(false);
    expect(scopeAllowsRepository({ $and: [{ id: { $in: [] } }] }, 1)).toBe(false);
    expect(scopeAllowsRepository({ $or: [{ $and: [{ id: { $in: [1] } }] }, { id: { $eq: 4 } }] }, 4)).toBe(true);
    expect(scopeAllowsRepository({ unsupportedField: 'abc' }, 1)).toBe(false);

    const makeAclCtx = (
      roles: string[],
      grants: Record<string, { filter?: unknown } | null>,
      configuredResources: Record<string, string[]> = {},
    ): Context =>
      ({
        state: {
          currentUser: { id: 10 },
          currentRoles: roles,
        },
        app: {
          acl: {
            getRole: (role: string) => ({
              getResource: (resName: string) => (configuredResources[role]?.includes(resName) ? {} : undefined),
            }),
            can: ({ role, resource, action }: { role: string; resource: string; action: string }) => {
              const key = `${role}:${resource}:${action}`;
              if (!(key in grants) || grants[key] === null) return null;
              return { params: grants[key] ?? {} };
            },
          },
        },
      }) as unknown as Context;

    // 1. Admin role with full checked repos saved via plugin-git-manager 1.6.1 ({ $and: [{ id: { $in: [1, 2] } }] })
    const adminScopedCtx = makeAclCtx(
      ['admin'],
      {
        'admin:gitManager:fileContent': { filter: { $and: [{ id: { $in: [1, 2] } }] } },
        'admin:gitManager:branches': { filter: { $and: [{ id: { $in: [1, 2] } }] } },
        'admin:gitRepositories:list': { filter: { $and: [{ id: { $in: [1, 2] } }] } },
      },
      { admin: ['gitManager', 'gitRepositories'] },
    );
    expect(await canUserAccessGitRepository(adminScopedCtx, 1)).toBe(true);
    expect(await canUserAccessGitRepository(adminScopedCtx, 2)).toBe(true);
    expect(await canUserAccessGitRepository(adminScopedCtx, 99)).toBe(false);

    // 2. Role where gitManager explicitly denies repo #2 must NOT bypass via unconfigured gitRepositories wildcard
    const restrictedGitCtx = makeAclCtx(
      ['ops'],
      {
        'ops:gitManager:fileContent': { filter: { $and: [{ id: { $in: [1] } }] } },
        'ops:gitRepositories:list': {},
      },
      { ops: ['gitManager'] },
    );
    expect(await canUserAccessGitRepository(restrictedGitCtx, 1)).toBe(true);
    expect(await canUserAccessGitRepository(restrictedGitCtx, 2)).toBe(false);

    // 3. Role granted gitManager:branches (without fileContent) can access allowed repo for branch monitoring
    const branchOnlyCtx = makeAclCtx(
      ['ci-reader'],
      {
        'ci-reader:gitManager:branches': { filter: { $and: [{ id: { $in: [5] } }] } },
      },
      { 'ci-reader': ['gitManager'] },
    );
    expect(await canUserAccessGitRepository(branchOnlyCtx, 5)).toBe(true);
    expect(await canUserAccessGitRepository(branchOnlyCtx, 6)).toBe(false);

    // 4. listAccessibleGitRepositories returns all checked repos for admin role
    const fakeRepoApp = {
      db: {
        getCollection: (name: string) => (name === 'gitRepositories' || name === 'gitAccounts' ? {} : undefined),
        getRepository: (name: string) => ({
          find: async () =>
            name === 'gitAccounts'
              ? [{ get: (k: string) => (k === 'id' ? 7 : 'github') }]
              : [
                  {
                    get: (k: string) =>
                      ({
                        id: 1,
                        name: 'repo-one',
                        repoUrl: 'https://github.com/o/one',
                        defaultBranch: 'main',
                        gitAccountId: 7,
                      })[k],
                  },
                  {
                    get: (k: string) =>
                      ({
                        id: 3,
                        name: 'repo-three',
                        repoUrl: 'https://github.com/o/three',
                        defaultBranch: 'main',
                        gitAccountId: 7,
                      })[k],
                  },
                ],
        }),
      },
    } as unknown as Application;

    const accessible = await listAccessibleGitRepositories(fakeRepoApp, adminScopedCtx);
    expect(accessible).toEqual([
      {
        id: 1,
        name: 'repo-one',
        repoUrl: 'https://github.com/o/one',
        defaultBranch: 'main',
        provider: 'github',
      },
    ]);
  });

  it('paginates containers and images with default limit 10, supports offset/limit, caches snapshots, and hydrates batch stats', async () => {
    const app = createFakeApp({
      id: 1,
      name: 'Primary Portainer',
      baseUrl,
      apiKey: 'enc:ptr_test_key_123',
      enabled: true,
      defaultTimeoutMs: 10_000,
    });

    const mockContainers = Array.from({ length: 15 }, (_, idx) => {
      const seq = String(idx + 1).padStart(2, '0');
      const idHex = `${seq}abcdef1234567890abcdef12345678`.slice(0, 32);
      return {
        id: idHex.slice(0, 12),
        fullId: idHex,
        name: `svc-container-${seq}`,
        service: idx % 2 === 0 ? 'web' : 'worker',
        stackName: 'demo-stack',
        endpointId: 2,
        endpointName: 'Staging Docker',
        image: `registry.local/demo:v${seq}`,
        state: idx < 12 ? 'running' : 'exited',
        status: idx < 12 ? 'Up 10m (healthy)' : 'Exited (0) 2m ago',
        healthy: idx < 12,
        ports: [`0.0.0.0:${8000 + idx}->80/tcp`],
        ipAddresses: [`172.20.0.${idx + 2}`],
        networks: [{ name: 'demo_net', ipAddress: `172.20.0.${idx + 2}` }],
        mounts: [],
      };
    });

    const mockImages = Array.from({ length: 14 }, (_, idx) => {
      const seq = String(idx + 1).padStart(2, '0');
      const id = `sha256:${seq.repeat(32).slice(0, 64)}`;
      return {
        id,
        shortId: id.replace('sha256:', '').slice(0, 12),
        endpointId: 2,
        endpointName: 'Staging Docker',
        repoTags: [`registry.local/repo-${seq}:v${seq}`],
        repositories: [`registry.local/repo-${seq}`],
        repoDigests: [`registry.local/repo-${seq}@sha256:${seq.repeat(16).slice(0, 32)}`],
        sizeBytes: 50_000_000 + idx * 1_000_000,
        sharedSizeBytes: 0,
        created: 1765000000 - idx * 60,
        dangling: false,
        inUse: idx < 3,
        usedByContainers:
          idx < 3
            ? [{ id: `cont000000${seq}`, name: `svc-container-${seq}`, serviceName: `svc-${seq}`, state: 'running' }]
            : [],
        labels: { 'com.docker.compose.project': 'demo-stack', 'org.opencontainers.image.description': 'large-label' },
      };
    });

    const listContainersSpy = vi
      .spyOn(PortainerClient.prototype, 'listEndpointContainers')
      .mockResolvedValue(mockContainers);
    const listImagesSpy = vi.spyOn(PortainerClient.prototype, 'listImages').mockResolvedValue(mockImages);
    const liveStatsSpy = vi.spyOn(PortainerClient.prototype, 'getContainerLiveStats').mockResolvedValue({
      cpuPercent: 4.2,
      memUsageBytes: 32 * 1024 * 1024,
      memLimitBytes: 512 * 1024 * 1024,
      memPercent: 6.25,
      netRxBytes: 512,
      netTxBytes: 256,
      blockReadBytes: 0,
      blockWriteBytes: 0,
      pids: 4,
    });

    const actions = createPortainerResourceActions(app);
    const makeCtx = (params: Record<string, unknown>) =>
      ({
        action: { params },
        t: (k: string) => k,
        throw: (code: number, msg: string) => {
          throw new Error(`${code}:${msg}`);
        },
        body: undefined as unknown,
      }) as unknown as Context;

    try {
      // Containers: default limit = 10, page 1 -> 10 items, no stats when includeStats=false
      const cPage1Ctx = makeCtx({ instanceId: 1, endpointId: 2, includeStats: false });
      await actions.listContainers(cPage1Ctx, async () => {});
      const cPage1 = cPage1Ctx.body as {
        containers: Array<{ name: string; stats?: unknown }>;
        page: number;
        pageSize: number;
        offset: number;
        limit: number;
        total: number;
      };
      expect(cPage1.page).toBe(1);
      expect(cPage1.pageSize).toBe(10);
      expect(cPage1.offset).toBe(0);
      expect(cPage1.limit).toBe(10);
      expect(cPage1.total).toBe(15);
      expect(cPage1.containers).toHaveLength(10);
      expect(cPage1.containers[0].name).toBe('svc-container-01');
      expect(cPage1.containers[0].stats).toBeUndefined();
      expect(listContainersSpy).toHaveBeenCalledTimes(1);

      // Page 2 via offset/limit hits the 15s snapshot cache (still 1 upstream call)
      const cOffsetCtx = makeCtx({ instanceId: 1, endpointId: 2, offset: 10, limit: 3, includeStats: false });
      await actions.listContainers(cOffsetCtx, async () => {});
      const cOffset = cOffsetCtx.body as {
        containers: Array<{ name: string }>;
        offset: number;
        limit: number;
        total: number;
      };
      expect(cOffset.offset).toBe(10);
      expect(cOffset.limit).toBe(3);
      expect(cOffset.total).toBe(15);
      expect(cOffset.containers.map((c) => c.name)).toEqual([
        'svc-container-11',
        'svc-container-12',
        'svc-container-13',
      ]);
      expect(listContainersSpy).toHaveBeenCalledTimes(1);

      // Explicit refresh=true bypasses cache
      const cRefreshCtx = makeCtx({ instanceId: 1, endpointId: 2, refresh: true, includeStats: false });
      await actions.listContainers(cRefreshCtx, async () => {});
      expect(listContainersSpy).toHaveBeenCalledTimes(2);

      // Batch live stats hydration action
      const statsCtx = makeCtx({
        instanceId: 1,
        items: [
          { endpointId: 2, containerId: mockContainers[0].fullId },
          { endpointId: 2, containerId: mockContainers[1].fullId },
        ],
      });
      await actions.getContainersStats(statsCtx, async () => {});
      const statsRes = statsCtx.body as {
        instanceId: number;
        statsByKey: Record<string, { cpuPercent: number } | null>;
      };
      expect(statsRes.instanceId).toBe(1);
      expect(statsRes.statsByKey[`2:${mockContainers[0].fullId}`]?.cpuPercent).toBe(4.2);
      expect(statsRes.statsByKey[`2:${mockContainers[1].fullId}`]?.cpuPercent).toBe(4.2);
      expect(liveStatsSpy).toHaveBeenCalledTimes(2);

      // Images: default limit = 10, page 1 returns 10 items, filterOptions covers all 14 images, labels stripped
      const iPage1Ctx = makeCtx({ instanceId: 1, endpointId: 2 });
      await actions.listImages(iPage1Ctx, async () => {});
      const iPage1 = iPage1Ctx.body as {
        images: Array<{ repositories: string[]; labels?: Record<string, string> }>;
        filterOptions: { repositories: string[]; tags: string[]; services: string[] };
        summary: { totalCount: number; filteredCount: number };
        page: number;
        pageSize: number;
        offset: number;
        limit: number;
        total: number;
      };
      expect(iPage1.page).toBe(1);
      expect(iPage1.pageSize).toBe(10);
      expect(iPage1.offset).toBe(0);
      expect(iPage1.limit).toBe(10);
      expect(iPage1.total).toBe(14);
      expect(iPage1.summary.totalCount).toBe(14);
      expect(iPage1.summary.filteredCount).toBe(14);
      expect(iPage1.images).toHaveLength(10);
      expect(iPage1.images[0].labels).toBeUndefined();
      expect(iPage1.filterOptions.repositories).toContain('registry.local/repo-14');
      expect(iPage1.filterOptions.tags).toContain('v14');
      expect(listImagesSpy).toHaveBeenCalledTimes(1);

      // Images page 2 hits snapshot cache (still 1 upstream call) and returns remaining 4 items
      const iPage2Ctx = makeCtx({ instanceId: 1, endpointId: 2, page: 2, pageSize: 10 });
      await actions.listImages(iPage2Ctx, async () => {});
      const iPage2 = iPage2Ctx.body as {
        images: Array<{ repositories: string[] }>;
        page: number;
        offset: number;
      };
      expect(iPage2.page).toBe(2);
      expect(iPage2.offset).toBe(10);
      expect(iPage2.images).toHaveLength(4);
      expect(iPage2.images[0].repositories).toEqual(['registry.local/repo-11']);
      expect(listImagesSpy).toHaveBeenCalledTimes(1);

      // Images offset/limit query works cleanly
      const iOffsetCtx = makeCtx({ instanceId: 1, endpointId: 2, offset: 12, limit: 2 });
      await actions.listImages(iOffsetCtx, async () => {});
      const iOffset = iOffsetCtx.body as { images: Array<{ repositories: string[] }>; offset: number; limit: number };
      expect(iOffset.offset).toBe(12);
      expect(iOffset.limit).toBe(2);
      expect(iOffset.images.map((i) => i.repositories[0])).toEqual([
        'registry.local/repo-13',
        'registry.local/repo-14',
      ]);
      expect(listImagesSpy).toHaveBeenCalledTimes(1);

      // Explicit refresh=true bypasses images snapshot cache
      const iRefreshCtx = makeCtx({ instanceId: 1, endpointId: 2, refresh: true });
      await actions.listImages(iRefreshCtx, async () => {});
      expect(listImagesSpy).toHaveBeenCalledTimes(2);
    } finally {
      listContainersSpy.mockRestore();
      listImagesSpy.mockRestore();
      liveStatsSpy.mockRestore();
    }
  });

  it('starts the scheduler on afterStart and keeps the beforeStop listener reinitializable', async () => {
    const listeners = new Map<string, () => Promise<void>>();
    const prependedListeners: Array<{ event: string; fn: { _reinitializable?: boolean } }> = [];
    const fakeApp = {
      started: new Date(),
      isStarted: vi.fn(async () => true),
      db: {
        getCollection: () => null,
      },
      pm: {
        get: () => undefined,
      },
      resourceManager: {
        define: vi.fn(),
        use: vi.fn(),
      },
      acl: {
        registerSnippet: vi.fn(),
        allow: vi.fn(),
      },
      on: (event: string, listener: () => Promise<void>) => listeners.set(event, listener),
      off: (event: string) => listeners.delete(event),
      prependListener: vi.fn((event: string, fn: { _reinitializable?: boolean }) => {
        prependedListeners.push({ event, fn });
      }),
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    };

    const plugin = new PluginWorkflowPortainerServer(fakeApp as unknown as Application, {
      name: 'workflow-portainer',
    });
    try {
      await plugin.load();
      expect(prependedListeners).toHaveLength(1);
      expect(prependedListeners[0].event).toBe('beforeStop');
      expect(prependedListeners[0].fn._reinitializable).toBe(true);
      const started = expect.stringContaining('Git pipeline scheduler started');
      expect(fakeApp.logger.info).not.toHaveBeenCalledWith(started);
      await listeners.get('afterStart')();
      expect(fakeApp.logger.info).toHaveBeenCalledWith(started);
    } finally {
      await plugin.beforeUnload();
    }
  });
});
