/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createMockServer } from '@nocobase/test';
import { createHmac } from 'crypto';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import type { Context, Next } from '@nocobase/actions';
import { UiPathWebhookVerifier } from '../services/UiPathWebhookVerifier';
import { DEFAULT_UIPATH_SCOPES, UiPathApiClient } from '../services/UiPathApiClient';
import { createProcessActions } from '../actions/processes';
import { createRobotLogActions } from '../actions/robotLogs';
import { createJobActions } from '../actions/jobs';
import { createQueueActions } from '../actions/queues';
import { createAssetActions } from '../actions/assets';
import { createCustomApiActions } from '../actions/customApi';
import { createFolderActions } from '../actions/folders';
import { createProcessMonitorActions } from '../actions/processMonitor';
import {
  createStatsActions,
  normalizeCountStats,
  normalizeSessionsStats,
  resolveMetricValueFromSnapshot,
} from '../actions/stats';
import { createSessionActions } from '../actions/usersRobots';
import { createUiPathTools } from '../tools/uipath-tools';
import { UiPathCorrelationService } from '../services/UiPathCorrelationService';
import {
  buildDateRangeFilter,
  buildGuidEqualsFilter,
  combineODataFilters,
  escapeODataString,
  isUuid,
} from '../utils/odata';
import { PluginUiPathOrchestratorServer } from '../plugin';

describe('UiPath Orchestrator plugin', () => {
  let app;

  afterEach(async () => {
    await app?.destroy();
  });

  it('forwards OData through the NocoBase query parser to UiPath', async () => {
    app = await createMockServer({ plugins: ['nocobase', PluginUiPathOrchestratorServer] });
    const plugin = app.pm.get(PluginUiPathOrchestratorServer) as PluginUiPathOrchestratorServer;
    const get = vi.fn().mockResolvedValue({ value: [] });
    const client = { get, getConfig: () => ({ id: 1 }) } as unknown as UiPathApiClient;
    vi.spyOn(plugin, 'getApiClient').mockResolvedValue(client);
    for (const [action, endpoint, odataFilter] of [
      ['uipathJobs:list', 'Jobs', "contains(ReleaseName, 'A & B') and State eq 'Faulted'"],
      ['uipathProcesses:list', 'Releases', "contains(Name, 'Invoice')"],
      ['uipathQueues:definitions', 'QueueDefinitions', "contains(Name, 'Invoice')"],
      ['uipathQueues:items', 'QueueItems', "Status eq 'Failed'"],
      ['uipathAssets:list', 'Assets/UiPath.Server.Configuration.OData.GetFiltered', "ValueType eq 'Integer'"],
      ['uipathRobots:list', 'Robots', "contains(Name, 'Bot')"],
      ['uipathSessions:list', 'Sessions', "State eq 'Available'"],
    ]) {
      const response = await app.agent().get(`/${action}`).query({ odataFilter, top: 25 });
      expect(response.status).toBe(200);
      expect(get).toHaveBeenLastCalledWith(
        `/odata/${endpoint}`,
        expect.objectContaining({
          query: expect.objectContaining({ $filter: odataFilter, $top: 25 }),
        }),
      );
    }

    const time = 'TimeStamp ge 2026-01-01T00:00:00.000Z';
    const logs = await app.agent().get('/uipathRobotLogs:search').query({ odataFilter: time, message: 'timeout' });
    expect(logs.status).toBe(200);
    expect(get).toHaveBeenCalledWith(
      '/odata/RobotLogs',
      expect.objectContaining({
        query: expect.objectContaining({ $filter: `contains(Message, 'timeout') and (${time})` }),
      }),
    );

    const count = await app.agent().get('/uipathRobotLogs:count').query({ odataFilter: time });
    expect(count.status).toBe(200);
    expect(get).toHaveBeenCalledWith('/odata/RobotLogs/$count', expect.objectContaining({ query: { $filter: time } }));
  });

  it('loads with mock server, protects masked secrets, validates webhooks, and evicts destroyed cache entries', async () => {
    app = await createMockServer({
      plugins: ['nocobase', PluginUiPathOrchestratorServer],
    });

    expect(app.resourceManager.getResource('uipathCorrelations')).toBeTruthy();

    const plugin = app.pm.get(PluginUiPathOrchestratorServer) as PluginUiPathOrchestratorServer;
    const repo = app.db.getRepository('uipathInstances');
    const created = await repo.create({
      values: {
        name: 'test-middleware-instance',
        deploymentType: 'onPrem',
        baseUrl: 'https://127.0.0.1:18443',
        clientId: 'client-id',
        clientSecret: 'real-secret-value',
        webhookSecret: '',
        esPassword: 'real-es-password',
      },
    });
    const instId = Number(created.get('id'));

    // Masking guard: updating with masked placeholders must not overwrite real secrets
    const updateRes = await app
      .agent()
      .resource('uipathInstances')
      .update({
        filterByTk: instId,
        values: {
          name: 'test-middleware-instance-renamed',
          clientSecret: '********',
          esPassword: '••••••••',
        },
      });
    expect(updateRes.status).toBe(200);
    const reloaded = await repo.findOne({ filterByTk: instId });
    expect(reloaded?.get('name')).toBe('test-middleware-instance-renamed');
    expect(reloaded?.get('clientSecret')).toBe('real-secret-value');
    expect(reloaded?.get('esPassword')).toBe('real-es-password');

    // Webhook rejects non-numeric instanceId with 400
    const badIdRes = await app
      .agent()
      .post('/api/uipathWebhooks:receive?instanceId=not-a-number')
      .send({ Type: 'ping' });
    expect(badIdRes.status).toBe(400);

    // Webhook rejects when webhookSecret is not configured (403)
    const noSecretRes = await app
      .agent()
      .post(`/api/uipathWebhooks:receive?instanceId=${instId}`)
      .send({ Type: 'job.faulted' });
    expect(noSecretRes.status).toBe(403);

    // Configure webhookSecret and verify valid vs invalid HMAC signature
    await repo.update({ filterByTk: instId, values: { webhookSecret: 'wh-secret-123' } });
    const payload = JSON.stringify({ Type: 'job.faulted', EventId: 'evt-smoke-1', Job: { Key: 'job-1' } });
    const validSig = createHmac('sha256', 'wh-secret-123').update(payload).digest('base64');
    const invalidSigRes = await app
      .agent()
      .post(`/api/uipathWebhooks:receive?instanceId=${instId}`)
      .set('Content-Type', 'application/json')
      .set('X-UiPath-Signature', 'invalid-sig')
      .send(payload);
    expect(invalidSigRes.status).toBe(401);

    const validSigRes = await app
      .agent()
      .post(`/api/uipathWebhooks:receive?instanceId=${instId}`)
      .set('Content-Type', 'application/json')
      .set('X-UiPath-Signature', validSig)
      .send(payload);
    expect(validSigRes.status).toBe(200);

    // Client cache eviction on destroy
    await plugin.getApiClient(instId);
    const cache = (plugin as unknown as { clientCache: Map<number, UiPathApiClient> }).clientCache;
    expect(cache.has(instId)).toBe(true);
    await repo.destroy({ filterByTk: instId });
    expect(cache.has(instId)).toBe(false);
  });
});

describe('UiPathWebhookVerifier', () => {
  it('verifies valid HMAC-SHA256 signature', () => {
    const secret = 'test-secret';
    const rawBody = JSON.stringify({ Type: 'job.faulted', EventId: 'evt-1' });
    const signature = createHmac('sha256', secret).update(rawBody).digest('base64');

    expect(UiPathWebhookVerifier.verify(secret, signature, rawBody)).toBe(true);
  });

  it('rejects invalid signature', () => {
    expect(UiPathWebhookVerifier.verify('secret', 'invalid-sig', '{}')).toBe(false);
  });

  it('rejects empty inputs', () => {
    expect(UiPathWebhookVerifier.verify('', 'sig', '{}')).toBe(false);
    expect(UiPathWebhookVerifier.verify('sec', '', '{}')).toBe(false);
  });

  it('parses event type from payload', () => {
    expect(UiPathWebhookVerifier.parseEventType({ Type: 'job.faulted' })).toBe('job.faulted');
    expect(UiPathWebhookVerifier.parseEventType({ type: 'queueItem.added' })).toBe('queueItem.added');
    expect(UiPathWebhookVerifier.parseEventType({})).toBe('unknown');
  });

  it('extracts entity ID from job webhook payload', () => {
    const payload = { Type: 'job.faulted', Job: { Key: 'job-key-123', Id: 456 } };
    expect(UiPathWebhookVerifier.extractEntityId(payload)).toBe('job-key-123');
  });

  it('extracts entity ID from queue item payload', () => {
    const payload = { Type: 'queueItem.transactionFailed', QueueItem: { Id: 789 } };
    expect(UiPathWebhookVerifier.extractEntityId(payload)).toBe('789');
  });
});

describe('UiPathApiClient OData query builder', () => {
  it('builds basic OData params', () => {
    const params = UiPathApiClient.buildODataParams({ $top: 10, $skip: 20, $count: true });
    expect(params.get('$top')).toBe('10');
    expect(params.get('$skip')).toBe('20');
    expect(params.get('$count')).toBe('true');
  });

  it('handles short-key aliases', () => {
    const params = UiPathApiClient.buildODataParams({ top: 5, filter: "State eq 'Faulted'" });
    expect(params.get('$top')).toBe('5');
    expect(params.get('$filter')).toBe("State eq 'Faulted'");
  });

  it('passes through non-OData params', () => {
    const params = UiPathApiClient.buildODataParams({ custom: 'value', $top: 10 });
    expect(params.get('custom')).toBe('value');
    expect(params.get('$top')).toBe('10');
  });

  it('returns empty params for null query', () => {
    const params = UiPathApiClient.buildODataParams();
    expect(params.toString()).toBe('');
  });
});

describe('UiPath monitoring filter helpers', () => {
  it('escapes OData strings and combines filters', () => {
    expect(escapeODataString("A 'quoted' value")).toBe("A ''quoted'' value");
    expect(combineODataFilters(["State eq 'Faulted'", undefined, 'CreationTime ge 2026-01-01T00:00:00.000Z'])).toBe(
      "(State eq 'Faulted') and (CreationTime ge 2026-01-01T00:00:00.000Z)",
    );
  });

  it('builds date range filters', () => {
    expect(
      buildDateRangeFilter('TimeStamp', {
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-01-02T00:00:00.000Z',
      }),
    ).toBe('(TimeStamp ge 2026-01-01T00:00:00.000Z) and (TimeStamp le 2026-01-02T00:00:00.000Z)');
  });

  it('formats Edm.Guid filters without quotes for UUIDs and quoted for non-UUIDs', () => {
    const uuid = 'cf8a72ed-3587-447e-bbe5-86569a888497';
    expect(isUuid(uuid)).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(buildGuidEqualsFilter('JobKey', uuid)).toBe(`JobKey eq ${uuid}`);
    expect(buildGuidEqualsFilter('JobKey', "job-'1")).toBe("JobKey eq 'job-''1'");
    expect(buildGuidEqualsFilter('JobKey', '   ')).toBeUndefined();
  });
});

describe('UiPath read-only action surface', () => {
  it('does not expose mutating Orchestrator actions', () => {
    const plugin = {} as PluginUiPathOrchestratorServer;
    expect(createJobActions(plugin)).not.toHaveProperty('start');
    expect(createJobActions(plugin)).not.toHaveProperty('stop');
    expect(createJobActions(plugin)).not.toHaveProperty('kill');
    expect(createJobActions(plugin)).not.toHaveProperty('restart');
    expect(createQueueActions(plugin)).not.toHaveProperty('addItem');
    expect(createQueueActions(plugin)).not.toHaveProperty('setTransactionResult');
    expect(createQueueActions(plugin)).not.toHaveProperty('retry');
    expect(createAssetActions(plugin)).not.toHaveProperty('create');
    expect(createAssetActions(plugin)).not.toHaveProperty('update');
    expect(createAssetActions(plugin)).not.toHaveProperty('destroy');
  });

  it('rejects non-GET custom API proxy calls', async () => {
    const plugin = {
      getApiClient: async () => ({ request: vi.fn() }),
    } as unknown as PluginUiPathOrchestratorServer;
    const actions = createCustomApiActions(plugin);
    const ctx = {
      action: { params: { instanceId: 1, method: 'POST', endpoint: '/odata/Jobs', body: { x: 1 } } },
    } as unknown as Context;
    const next = vi.fn();

    await actions.proxy(ctx, next as unknown as Next);

    expect(ctx.status).toBe(405);
    expect(ctx.body).toEqual({
      errors: [{ message: 'Custom UiPath API proxy is read-only. Only GET is allowed.' }],
    });
    expect(next).toHaveBeenCalled();
  });
});

describe('UiPathApiClient on-premise configuration', () => {
  it('uses the configured on-prem API root and derives its Identity URL', () => {
    const client = new UiPathApiClient({
      id: 1,
      name: 'on-prem',
      deploymentType: 'onPrem',
      baseUrl: 'https://orchestrator.company.com',
      apiBaseUrl: '',
      tokenUrl: '',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      scopes: 'OR.Default',
    });

    expect(client.getConfig().apiBaseUrl).toBe('https://orchestrator.company.com');
    expect(client.getConfig().tokenUrl).toBe('https://orchestrator.company.com/identity/connect/token');
    expect(client.getConfig().scopes).toBe(DEFAULT_UIPATH_SCOPES);
  });

  it('keeps a full on-prem Orchestrator API URL when provided', () => {
    const client = new UiPathApiClient({
      id: 1,
      name: 'on-prem',
      deploymentType: 'onPrem',
      baseUrl: 'https://orchestrator.company.com/DefaultTenant/orchestrator_',
      apiBaseUrl: '',
      tokenUrl: '',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      scopes: DEFAULT_UIPATH_SCOPES,
    });

    expect(client.getConfig().apiBaseUrl).toBe('https://orchestrator.company.com/DefaultTenant/orchestrator_');
    expect(client.getConfig().tokenUrl).toBe('https://orchestrator.company.com/DefaultTenant/identity/connect/token');
  });

  it('requests on-prem API through /orchestrator and does not send cloud tenant header', async () => {
    const requests: Array<{
      url?: string;
      method?: string;
      headers: Record<string, string | string[] | undefined>;
    }> = [];
    const server = createServer((req, res) => {
      requests.push({ url: req.url, method: req.method, headers: req.headers });

      if (req.url === '/identity/connect/token' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ access_token: 'test-token', expires_in: 3600 }));
        return;
      }

      if (
        (req.url?.startsWith('/orchestrator/odata/Folders') ||
          req.url?.startsWith('/orchestrator/odata/Jobs') ||
          req.url?.startsWith('/orchestrator/odata/Users') ||
          req.url?.startsWith('/orchestrator/api/CustomFolderOperation')) &&
        req.method === 'GET'
      ) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ value: [{ Id: 1, DisplayName: 'Default' }] }));
        return;
      }

      res.statusCode = 404;
      res.end('Not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const client = new UiPathApiClient({
        id: 1,
        name: 'on-prem',
        deploymentType: 'onPrem',
        baseUrl: `http://127.0.0.1:${port}/orchestrator`,
        apiBaseUrl: '',
        tokenUrl: '',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        scopes: DEFAULT_UIPATH_SCOPES,
        tenantName: 'should-not-be-sent',
        defaultFolderId: 42,
        defaultFolderKey: 'folder-key-42',
      });

      await client.testConnection();
      await client.get('/odata/Jobs', { query: { $top: 1 } });
      await client.get('/odata/Users', { folder: { folderId: 99 } });
      await client.get('/api/CustomFolderOperation', { folder: { folderId: 77 } });

      const folderRequest = requests.find((request) => request.url?.startsWith('/orchestrator/odata/Folders'));
      expect(folderRequest).toBeTruthy();
      expect(folderRequest?.headers['x-uipath-organizationunitid']).toBeUndefined();

      const jobsRequest = requests.find((request) => request.url?.startsWith('/orchestrator/odata/Jobs'));
      expect(jobsRequest).toBeTruthy();
      expect(jobsRequest?.headers['x-uipath-tenantname']).toBeUndefined();
      expect(jobsRequest?.headers['x-uipath-organizationunitid']).toBeUndefined();
      expect(jobsRequest?.headers['x-uipath-folderkey']).toBe('folder-key-42');
      expect(jobsRequest?.headers.authorization).toBe('Bearer test-token');

      const usersRequest = requests.find((request) => request.url?.startsWith('/orchestrator/odata/Users'));
      expect(usersRequest?.headers['x-uipath-organizationunitid']).toBeUndefined();

      const customRequest = requests.find(
        (request) => request.url?.startsWith('/orchestrator/api/CustomFolderOperation'),
      );
      expect(customRequest?.headers['x-uipath-organizationunitid']).toBe('77');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});

describe('PluginUiPathOrchestratorServer instance lookup', () => {
  it('does not fall back to another instance when an explicit instanceId is missing', async () => {
    const findOne = vi.fn(async () => null);
    const plugin = Object.create(PluginUiPathOrchestratorServer.prototype) as PluginUiPathOrchestratorServer;
    Object.defineProperty(plugin, 'db', {
      value: { getRepository: () => ({ findOne }) },
    });
    Object.defineProperty(plugin, 'clientCache', { value: new Map() });

    await expect(plugin.getApiClient(404)).rejects.toThrow('UiPath instance not found: 404');
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledWith({ filter: { id: 404 } });
  });
});

describe('UiPathCorrelationService', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
  it('uses only the selected log timestamp when a later item is mentioned in job logs', async () => {
    const get = vi.fn(async (endpoint: string, options?: { query?: { $filter?: string } }) => {
      if (endpoint === '/odata/Jobs') return { value: [{ Key: 'J1', RobotId: 7, StartTime: at(0), EndTime: at(30) }] };
      if (endpoint === '/odata/RobotLogs') return { value: [{ Message: 'Reference: INV-B', TimeStamp: at(12) }] };
      if (endpoint === '/odata/QueueItems') {
        expect(options?.query?.$filter).toContain('StartProcessing le ' + at(3));
        return {
          value: [
            { Id: 101, RobotId: 7, StartProcessing: at(1), EndProcessing: at(5) },
            { Id: 102, RobotId: 7, StartProcessing: at(10), EndProcessing: at(15) },
          ],
        };
      }
      throw Error(endpoint);
    });
    const result = await new UiPathCorrelationService({ get }).fromLog({ jobKey: 'J1', timeStamp: at(3) });
    expect(result.queueItems).toMatchObject([{ record: { Id: 101 }, confidence: 'medium' }]);
    expect(result.limits.queueItems.failed).toBeUndefined();
  });

  it('keeps the executor paired with each retry window and excludes the shared end boundary', async () => {
    const calls: string[] = [];
    const attempts = [
      { Id: 1, ExecutorJobKey: 'J1', StartProcessing: at(1), EndProcessing: at(5) },
      { Id: 2, ExecutorJobKey: 'J2', StartProcessing: at(5), EndProcessing: at(10) },
    ];
    const get = vi.fn(async (endpoint: string, options?: { query?: { $filter?: string } }) => {
      if (endpoint === '/odata/QueueItems(2)') return attempts[1];
      if (endpoint.includes('ProcessingHistory')) return { value: attempts };
      const filter = options?.query?.$filter || '';
      if (endpoint === '/odata/Jobs') return { value: [{ Key: filter.includes('J1') ? 'J1' : 'J2' }] };
      if (endpoint === '/odata/QueueItems') return { value: [] };
      if (endpoint === '/odata/RobotLogs') {
        calls.push(filter);
        return { value: [{ Id: 9, JobKey: filter.includes('J1') ? 'J1' : 'J2', TimeStamp: at(5) }] };
      }
      throw Error(endpoint);
    });
    const result = await new UiPathCorrelationService({ get }).fromQueueItem({ queueItemId: 2, logFilter: '' });
    expect(result.logs).toMatchObject([{ Id: 9, JobKey: 'J2' }]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("JobKey eq 'J1'");
    expect(calls[0]).not.toContain('J2');
    expect(calls[1]).toContain('TimeStamp ge ' + at(5));
  });

  it('keeps unmarked overlapping logs as context while matching a transaction marker directly', async () => {
    const key = 'cf8a72ed-3587-447e-bbe5-86569a888497';
    const item = { Id: 1, Key: key, ExecutorJobKey: 'J', StartProcessing: at(1), EndProcessing: at(5) };
    const get = vi.fn(async (endpoint: string) => {
      if (endpoint === '/odata/QueueItems(1)') return item;
      if (endpoint.includes('History')) return { value: [] };
      if (endpoint === '/odata/QueueItems') return { value: [item, { ...item, Id: 2, Key: 'other' }] };
      if (endpoint === '/odata/Jobs') return { value: [{ Key: 'J' }] };
      if (endpoint === '/odata/RobotLogs')
        return {
          value: [
            { Id: 10, JobKey: 'J', TimeStamp: at(3), RawMessage: JSON.stringify({ transactionID: key }) },
            { Id: 11, JobKey: 'J', TimeStamp: at(3), Message: 'Running' },
          ],
        };
      throw Error(endpoint);
    });
    const result = await new UiPathCorrelationService({ get }).fromQueueItem({ queueItemId: 1 });
    expect(result.logs.map((row) => row.Id)).toEqual([10]);
    expect(result.contextLogs.map((row) => row.Id)).toContain(11);
  });

  it('keeps competing queue items ambiguous and reports failed searches', async () => {
    const get = vi.fn(async (endpoint: string) => {
      if (endpoint === '/odata/Jobs') return { value: [{ Key: 'J', RobotId: 7 }] };
      if (endpoint === '/odata/QueueItems')
        return {
          value: [1, 2].map((Id) => ({
            Id,
            RobotId: 7,
            StartProcessing: at(0),
            EndProcessing: at(5),
          })),
        };
      throw Error('Unavailable');
    });
    const result = await new UiPathCorrelationService({ get }).fromLog({ jobKey: 'J', timeStamp: at(2) });
    expect(result.queueItems.map((row) => row.confidence)).toEqual(['low', 'low']);
    expect(result.limits.contextLogs.failed).toBe(true);
  });
  it('uses the same cutoff and folder when searching logs by queue reference', async () => {
    const get = vi.fn(
      async (endpoint: string, options: { folder?: { folderId: number }; query?: { $filter?: string } }) => {
        expect(options.folder?.folderId).toBe(42);
        if (endpoint === '/odata/QueueItems') return { value: [{ Id: 101 }] };
        if (endpoint === '/odata/QueueItems(101)')
          return { Id: 101, ExecutorJobKey: 'J1', StartProcessing: at(1), EndProcessing: at(5) };
        if (endpoint.includes('History')) return { value: [] };
        if (endpoint === '/odata/Jobs') return { value: [{ Key: 'J1' }] };
        if (endpoint === '/odata/RobotLogs') {
          const filter = options.query?.$filter;
          expect(filter).toContain("JobKey eq 'J1'");
          expect(filter).toContain('TimeStamp ge ' + at(1));
          expect(filter).toContain('TimeStamp le ' + at(5));
          expect(filter).toContain("Level eq 'Error'");
          return { value: [{ Id: 4, JobKey: 'J1', TimeStamp: at(3) }] };
        }
        throw Error(endpoint);
      },
    );
    const plugin = {
      getApiClient: async () => ({ get }),
      app: { logger: {} },
    } as unknown as PluginUiPathOrchestratorServer;
    const ctx = { action: { params: { folderId: 42, queueItem: 'INV-A', level: 'Error' } } } as unknown as Context;
    await createRobotLogActions(plugin).search(ctx, vi.fn());
    expect(ctx.body).toMatchObject({ data: [{ Id: 4 }], count: 1 });
  });

  it('selects the robot and process at the timestamp when the log has no job key', async () => {
    const get = vi.fn(async (endpoint: string) => {
      if (endpoint === '/odata/Jobs')
        return {
          value: [
            { Id: 1, Key: 'wrong', Robot: { Name: 'R' }, ReleaseName: 'Other' },
            { Id: 2, Key: 'right', Robot: { Name: 'R' }, ReleaseName: 'Invoice' },
          ],
        };
      if (endpoint === '/odata/QueueItems')
        return {
          value: [
            { Id: 101, Robot: { Name: 'R' }, ExecutorJobId: 2, StartProcessing: at(1), EndProcessing: at(5) },
            { Id: 102, Robot: { Name: 'R' }, ExecutorJobId: 1, StartProcessing: at(1), EndProcessing: at(5) },
          ],
        };
      return { value: [] };
    });
    const result = await new UiPathCorrelationService({ get }).fromLog({
      timeStamp: at(3),
      processName: 'Invoice',
      robotName: 'R',
    });
    expect(result.job?.Id).toBe(2);
    expect(result.queueItems).toMatchObject([{ record: { Id: 101 }, confidence: 'medium' }]);
  });
  it('keeps unstarted items out of log queries', async () => {
    const get = vi.fn(async (endpoint: string) =>
      endpoint.includes('History') ? { value: [] } : { Id: 100, Status: 'New', CreationTime: at(0) },
    );
    const result = await new UiPathCorrelationService({ get }).fromQueueItem({ queueItemId: 100 });
    expect(result.processingWindow).toBeNull();
    expect(result.logs).toEqual([]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('traces a queue item to overlapping jobs and logs cut off by processing window', async () => {
    const calls: Array<{ endpoint: string; options?: any }> = [];
    const client = {
      get: vi.fn(async (endpoint: string, options?: any) => {
        calls.push({ endpoint, options });
        if (endpoint === '/odata/QueueItems(100)') {
          return {
            Id: 100,
            Key: 'queue-key',
            Reference: 'INV-1',
            StartProcessing: '2026-01-01T10:00:00.000Z',
            EndProcessing: '2026-01-01T10:05:00.000Z',
            Robot: { Id: 7 },
          };
        }
        if (endpoint === '/odata/Jobs') {
          return { value: [{ Id: 10, Key: 'job-key', ReleaseName: 'Process A', State: 'Successful' }] };
        }
        if (endpoint === '/odata/QueueItems') return { value: [] };
        if (endpoint === '/odata/RobotLogs') {
          return { value: [{ Id: 1, JobKey: 'job-key', TimeStamp: '2026-01-01T10:02:00.000Z' }] };
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };

    const service = new UiPathCorrelationService(client);
    const result = await service.fromQueueItem({ queueItemId: 100 });

    expect(result.job?.Key).toBe('job-key');
    expect(result.logs).toHaveLength(1);
    const primaryLogCall = calls.find(
      (call) =>
        call.endpoint === '/odata/RobotLogs' &&
        call.options?.query?.$filter?.includes('TimeStamp ge 2026-01-01T10:00:00.000Z'),
    );
    expect(primaryLogCall?.options.query.$filter).toContain('TimeStamp le 2026-01-01T10:05:00.000Z');
  });

  it('traces a log to a job and queue items at the log timestamp', async () => {
    const client = {
      get: vi.fn(async (endpoint: string, options?: { query?: { $filter?: string } }) => {
        if (endpoint === '/odata/RobotLogs' && options?.query?.$filter === 'Id eq 9') {
          return { value: [{ Id: 9, JobKey: 'job-key', TimeStamp: '2026-01-01T10:02:00.000Z' }] };
        }
        if (endpoint === '/odata/Jobs') {
          return { value: [{ Id: 10, Key: 'job-key', State: 'Successful' }] };
        }
        if (endpoint === '/odata/QueueItems') {
          return { value: [{ Id: 100, Status: 'Successful' }] };
        }
        if (endpoint === '/odata/RobotLogs') {
          return { value: [{ Id: 9, JobKey: 'job-key' }] };
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };

    const service = new UiPathCorrelationService(client);
    const result = await service.fromLog({ logId: 9 });

    expect(result.job?.Key).toBe('job-key');
    expect(result.queueItems[0].record.Id).toBe(100);
    expect(result.queueItems[0].confidence).toBe('low');
    expect(client.get).not.toHaveBeenCalledWith('/odata/RobotLogs(9)', expect.anything());
  });

  it('prioritizes an exact queue reference from the log over unrelated overlapping items', async () => {
    const filters: string[] = [];
    const client = {
      get: vi.fn(async (endpoint: string, options?: { query?: { $filter?: string } }) => {
        if (endpoint === '/odata/Jobs') {
          return {
            value: [
              {
                Id: 10,
                Key: 'job-key',
                State: 'Successful',
                StartTime: '2026-01-01T10:00:00.000Z',
                EndTime: '2026-01-01T10:05:00.000Z',
              },
            ],
          };
        }
        if (endpoint === '/odata/QueueItems') {
          filters.push(options?.query?.$filter || '');
          return { value: [{ Id: 101, Reference: 'INV-42', Status: 'Successful' }] };
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };

    const service = new UiPathCorrelationService(client);
    const result = await service.fromLog({
      logId: 9,
      jobKey: 'job-key',
      timeStamp: '2026-01-01T10:02:00.000Z',
      queueReference: 'INV-42',
    });

    expect(filters).toEqual(["Reference eq 'INV-42'"]);
    expect(result.queueItems).toHaveLength(1);
    expect(result.queueItems[0].record.Id).toBe(101);
    expect(result.queueItems[0].confidence).toBe('high');
  });

  it('traces a job to logs and overlapping queue items', async () => {
    const client = {
      get: vi.fn(async (endpoint: string) => {
        if (endpoint === '/odata/Jobs(10)') {
          return {
            Id: 10,
            Key: 'job-key',
            StartTime: '2026-01-01T10:00:00.000Z',
            EndTime: '2026-01-01T10:05:00.000Z',
          };
        }
        if (endpoint === '/odata/RobotLogs') {
          return {
            value: [
              {
                Id: 1,
                JobKey: 'job-key',
                Message: 'Reference: INV-1',
              },
            ],
          };
        }
        if (endpoint === '/odata/QueueItems') {
          return { value: [{ Id: 100, Reference: 'INV-1', Status: 'Successful' }] };
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };

    const service = new UiPathCorrelationService(client);
    const result = await service.fromJob({ jobId: 10 });

    expect(result.logs).toHaveLength(1);
    expect(result.queueItems[0].record.Reference).toBe('INV-1');
    expect(result.queueItems[0].confidence).toBe('high');
  });
  it('confirms an overlapping queue item when its processing history contains the job key', async () => {
    const client = {
      get: vi.fn(async (endpoint: string) => {
        if (endpoint === '/odata/Jobs(10)') {
          return {
            Id: 10,
            Key: 'job-key',
            RobotId: 7,
            StartTime: '2026-01-01T10:00:00.000Z',
            EndTime: '2026-01-01T10:05:00.000Z',
          };
        }
        if (endpoint === '/odata/RobotLogs') return { value: [] };
        if (endpoint === '/odata/QueueItems') {
          return {
            value: [
              {
                Id: 100,
                Robot: { Id: 7 },
                StartProcessing: '2026-01-01T10:00:00.000Z',
                EndProcessing: '2026-01-01T10:05:00.000Z',
              },
            ],
          };
        }
        if (endpoint.includes('QueueItems(100)/UiPathODataSvc.GetItemProcessingHistory')) {
          return { value: [{ Job: { Key: 'job-key' } }] };
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };

    const result = await new UiPathCorrelationService(client).fromJob({ jobId: 10 });

    expect(result.queueItems[0]).toMatchObject({ confidence: 'high', record: { Id: 100 } });
    expect(result.queueItems[0].reason).toContain('processing history');
  });
  it('prefers a job ID from processing history over overlapping jobs', async () => {
    const calls: string[] = [];
    const client = {
      get: vi.fn(async (endpoint: string) => {
        calls.push(endpoint);
        if (endpoint === '/odata/QueueItems(100)') {
          return {
            Id: 100,
            StartProcessing: '2026-01-01T10:00:00.000Z',
            EndProcessing: '2026-01-01T10:05:00.000Z',
            Robot: { Id: 7 },
          };
        }
        if (endpoint.includes('GetItemProcessingHistory')) {
          return {
            value: [
              {
                JobId: 11,
                StartTime: '2026-01-01T10:00:00.000Z',
                EndTime: '2026-01-01T10:05:00.000Z',
              },
            ],
          };
        }
        if (endpoint === '/odata/Jobs(11)') return { Id: 11, Key: 'history-job' };
        if (endpoint === '/odata/Jobs') return { value: [{ Id: 12, Key: 'overlap-job' }] };
        if (endpoint === '/odata/RobotLogs') return { value: [] };
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };

    const result = await new UiPathCorrelationService(client).fromQueueItem({ queueItemId: 100 });

    expect(calls).toContain('/odata/Jobs(11)');
    expect(result.jobs[0]).toMatchObject({ confidence: 'high', record: { Id: 11 } });
    expect(result.jobs[0].reason).toContain('processing-history Job ID');
  });

  it('keeps queue tracing available and reports fallback when processing history is unavailable', async () => {
    const client = {
      get: vi.fn(async (endpoint: string) => {
        if (endpoint === '/odata/QueueItems(100)') {
          return {
            Id: 100,
            StartProcessing: '2026-01-01T10:00:00.000Z',
            EndProcessing: '2026-01-01T10:05:00.000Z',
            Robot: { Id: 7 },
          };
        }
        if (endpoint.includes('GetItemProcessingHistory')) throw new Error('Not supported');
        if (endpoint === '/odata/Jobs') return { value: [{ Id: 10, Key: 'job-key', RobotId: 7 }] };
        if (endpoint === '/odata/RobotLogs') return { value: [] };
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };

    const result = await new UiPathCorrelationService(client).fromQueueItem({ queueItemId: 100 });

    expect(result.jobs[0]).toMatchObject({ confidence: 'medium', record: { Id: 10 } });
    expect(result.diagnostics).toContain(
      'Processing history is unavailable; using queue time and execution identity fallback.',
    );
  });
});

describe('UiPath process actions', () => {
  it('loads arguments using composite ProcessKey:ProcessVersion when ProcessVersion is present', async () => {
    const endpoints: string[] = [];
    const plugin = {
      getApiClient: async () => ({
        get: async (endpoint: string) => {
          endpoints.push(endpoint);
          if (endpoint.startsWith('/odata/Releases')) {
            return { Key: 'release-key', Name: 'Release', ProcessKey: "Process 'A", ProcessVersion: '1.2.3' };
          }
          if (endpoint.startsWith('/odata/Processes/UiPath.Server.Configuration.OData.GetArguments')) {
            return {
              Input: '{"customerId":{"type":"String"}}',
              Output: '{"result":{"type":"String"}}',
            };
          }
          throw new Error(`Unexpected endpoint: ${endpoint}`);
        },
      }),
    };
    const actions = createProcessActions(plugin as unknown as PluginUiPathOrchestratorServer);
    const ctx = { action: { params: { instanceId: 1, filterByTk: 10 } } } as unknown as Context;
    const next = vi.fn();

    await actions.getArgs(ctx, next as unknown as Next);

    expect(endpoints[0]).toBe('/odata/Releases(10)');
    expect(endpoints[1]).toBe(
      "/odata/Processes/UiPath.Server.Configuration.OData.GetArguments(key='Process%20''A%3A1.2.3')",
    );
    expect(ctx.body).toEqual({
      release: {
        key: 'release-key',
        name: 'Release',
        processKey: "Process 'A",
        processVersion: '1.2.3',
        packageKey: "Process 'A:1.2.3",
      },
      inputArguments: { customerId: { type: 'String' } },
      outputArguments: { result: { type: 'String' } },
    });
    expect(next).toHaveBeenCalled();
  });

  it('falls back to ProcessKey alone when ProcessVersion is absent', async () => {
    const endpoints: string[] = [];
    const plugin = {
      getApiClient: async () => ({
        get: async (endpoint: string) => {
          endpoints.push(endpoint);
          if (endpoint.startsWith('/odata/Releases')) {
            return { Key: 'release-key', Name: 'Release', ProcessKey: "Process 'A" };
          }
          if (endpoint.startsWith('/odata/Processes/UiPath.Server.Configuration.OData.GetArguments')) {
            return { Input: '{}', Output: '{}' };
          }
          throw new Error(`Unexpected endpoint: ${endpoint}`);
        },
      }),
    };
    const actions = createProcessActions(plugin as unknown as PluginUiPathOrchestratorServer);
    const ctx = { action: { params: { instanceId: 1, filterByTk: 10 } } } as unknown as Context;
    await actions.getArgs(ctx, vi.fn() as unknown as Next);
    expect(endpoints[1]).toBe("/odata/Processes/UiPath.Server.Configuration.OData.GetArguments(key='Process%20''A')");
  });
});

describe('UiPath 23.4 API compatibility fixes', () => {
  it('uses valid read-only External App scopes without OR.Default', () => {
    expect(DEFAULT_UIPATH_SCOPES).not.toContain('OR.Default');
    expect(DEFAULT_UIPATH_SCOPES).toContain('OR.Folders.Read');
    expect(DEFAULT_UIPATH_SCOPES).toContain('OR.License.Read');
  });

  it('sends folder headers on GetCountStats/GetJobsStats, omits on GetGlobalSessions, handles 204, and reuses ignoreSsl Agent', async () => {
    const requests: Array<{ url?: string; headers: Record<string, string | string[] | undefined> }> = [];
    const server = createServer((req, res) => {
      requests.push({ url: req.url, headers: req.headers });
      if (req.url === '/identity/connect/token') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
        return;
      }
      if (req.url?.startsWith('/odata/Empty204')) {
        res.statusCode = 204;
        res.end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ value: [] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const client = new UiPathApiClient({
      id: 1,
      name: 'lab',
      deploymentType: 'onPrem',
      baseUrl: `http://127.0.0.1:${port}`,
      clientId: 'cid',
      clientSecret: 'sec',
      ignoreSsl: true,
      defaultFolderKey: 'folder-key-1',
    });

    try {
      await client.get('/api/Stats/GetCountStats');
      await client.get('/api/Stats/GetJobsStats');
      await client.get('/odata/Sessions/UiPath.Server.Configuration.OData.GetGlobalSessions', {
        folder: { folderKey: 'folder-key-1' },
      });
      const noContent = await client.get('/odata/Empty204');
      expect(noContent).toBeUndefined();

      const dispatcher = (client as unknown as { insecureDispatcher: unknown }).insecureDispatcher;
      expect(dispatcher).toBeTruthy();

      const countReq = requests.find((r) => r.url === '/api/Stats/GetCountStats');
      const jobsReq = requests.find((r) => r.url === '/api/Stats/GetJobsStats');
      const globalSessReq = requests.find((r) => r.url?.includes('GetGlobalSessions'));
      expect(countReq?.headers['x-uipath-folderkey']).toBe('folder-key-1');
      expect(jobsReq?.headers['x-uipath-folderkey']).toBe('folder-key-1');
      expect(globalSessReq?.headers['x-uipath-folderkey']).toBeUndefined();
    } finally {
      await client.close();
      expect((client as unknown as { insecureDispatcher: unknown }).insecureDispatcher).toBeNull();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('normalizes Stats CountStats[] arrays, computes sessionsStats.Total, and resolves alert metrics', () => {
    const rawJobs = [
      { title: 'Running', count: 2, hasPermissions: true },
      { title: 'Faulted', count: 5, hasPermissions: true },
    ];
    const rawSessions = [
      { title: 'Available', count: 3 },
      { title: 'Busy', count: 1 },
      { title: 'Disconnected', count: 2 },
      { title: 'Unresponsive', count: 0 },
    ];
    expect(normalizeCountStats(rawJobs)).toEqual({ Running: 2, Faulted: 5 });
    expect(normalizeSessionsStats(rawSessions)).toEqual({
      Available: 3,
      Busy: 1,
      Disconnected: 2,
      Unresponsive: 0,
      Total: 6,
    });
    expect(resolveMetricValueFromSnapshot('jobsStats.Faulted', { jobsStats: rawJobs })).toBe(5);
    expect(
      resolveMetricValueFromSnapshot('sessionsStats.Total', { sessionsStats: normalizeSessionsStats(rawSessions) }),
    ).toBe(6);
  });

  it('uses GetLicense when tenantId is omitted and GetLicenseStats when tenantId is provided', async () => {
    const calls: Array<{ endpoint: string; query?: Record<string, unknown> }> = [];
    const plugin = {
      getApiClient: async () => ({
        get: async (endpoint: string, options?: { query?: Record<string, unknown> }) => {
          calls.push({ endpoint, query: options?.query });
          return { Code: 'LIC-OK' };
        },
      }),
    } as unknown as PluginUiPathOrchestratorServer;
    const stats = createStatsActions(plugin);

    const ctxNoTenant = { action: { params: { instanceId: 1 } } } as unknown as Context;
    await stats.licenseStats(ctxNoTenant, vi.fn() as unknown as Next);
    expect(calls[0].endpoint).toBe('/odata/Settings/UiPath.Server.Configuration.OData.GetLicense');

    const ctxWithTenant = { action: { params: { instanceId: 1, tenantId: 2, days: 14 } } } as unknown as Context;
    await stats.licenseStats(ctxWithTenant, vi.fn() as unknown as Next);
    expect(calls[1]).toEqual({ endpoint: '/api/Stats/GetLicenseStats', query: { tenantId: 2, days: 14 } });
  });

  it('queries /odata/Assets/UiPath.Server.Configuration.OData.GetFiltered for asset listings', async () => {
    const get = vi.fn(async () => ({ value: [{ Id: 1, Name: 'A1' }], '@odata.count': 1 }));
    const plugin = { getApiClient: async () => ({ get }) } as unknown as PluginUiPathOrchestratorServer;
    const ctx = { action: { params: { instanceId: 1, filter: "ValueType eq 'Integer'" } } } as unknown as Context;

    await createAssetActions(plugin).list(ctx, vi.fn() as unknown as Next);
    expect(get).toHaveBeenCalledWith(
      '/odata/Assets/UiPath.Server.Configuration.OData.GetFiltered',
      expect.objectContaining({ query: expect.objectContaining({ $filter: "ValueType eq 'Integer'" }) }),
    );
  });

  it('defaults $expand=Robot when listing sessions', async () => {
    const get = vi.fn(async () => ({ value: [] }));
    const plugin = { getApiClient: async () => ({ get }) } as unknown as PluginUiPathOrchestratorServer;
    const ctx = { action: { params: { instanceId: 1 } } } as unknown as Context;

    await createSessionActions(plugin).list(ctx, vi.fn() as unknown as Next);
    expect(get).toHaveBeenCalledWith(
      '/odata/Sessions',
      expect.objectContaining({ query: expect.objectContaining({ $expand: 'Robot' }) }),
    );
  });

  it('preserves message filter and unquoted UUID JobKey in robotLogs.search and AI tools', async () => {
    const uuid = 'cf8a72ed-3587-447e-bbe5-86569a888497';
    const get = vi.fn(async () => ({ value: [] }));
    const plugin = {
      getApiClient: async () => ({ get, getConfig: () => ({ id: 1, defaultFolderId: 1 }) }),
      db: { getRepository: () => ({ findOne: async () => null }) },
      app: { logger: {} },
    } as unknown as PluginUiPathOrchestratorServer;

    const ctx = {
      action: { params: { instanceId: 1, jobKey: uuid, message: 'timeout error' } },
    } as unknown as Context;
    await createRobotLogActions(plugin).search(ctx, vi.fn() as unknown as Next);
    const searchFilter = get.mock.calls[0]?.[1]?.query?.$filter as string;
    expect(searchFilter).toContain(`JobKey eq ${uuid}`);
    expect(searchFilter).toContain("contains(Message, 'timeout error')");

    const tools = createUiPathTools(async () => ({ get }));
    const logTool = tools.find((t) => t.definition.name === 'uipath_summarize_logs');
    await logTool?.invoke({} as never, { jobKey: uuid, level: 'Error' });
    const toolFilter = get.mock.calls[1]?.[1]?.query?.$filter as string;
    expect(toolFilter).toBe(`JobKey eq ${uuid} and Level eq 'Error'`);
  });

  it('resolves instanceId from client config in folders.sync and customApi.proxy and clears stale folders when empty', async () => {
    const destroyed: unknown[] = [];
    const repo = {
      findOne: vi.fn(async () => null),
      find: vi.fn(async () => [{ get: (k: string) => (k === 'id' ? 99 : 5) }]),
      create: vi.fn(),
      update: vi.fn(),
      destroy: vi.fn(async (arg: unknown) => {
        destroyed.push(arg);
      }),
    };
    const auditLog = vi.fn(async () => {});
    const client = {
      getConfig: () => ({ id: 7 }),
      get: vi.fn(async () => ({ value: [] })),
      request: vi.fn(async () => ({ value: [] })),
    };
    const plugin = {
      getApiClient: async () => client,
      db: { getRepository: () => repo },
      auditLog,
    } as unknown as PluginUiPathOrchestratorServer;

    const folderCtx = { action: { params: {} } } as unknown as Context;
    await createFolderActions(plugin).sync(folderCtx, vi.fn() as unknown as Next);
    expect(repo.find).toHaveBeenCalledWith({ filter: { instanceId: 7 } });
    expect(destroyed).toEqual([{ filter: { id: 99 } }]);

    const proxyCtx = { action: { params: { endpoint: '/odata/Folders' } } } as unknown as Context;
    await createCustomApiActions(plugin).proxy(proxyCtx, vi.fn() as unknown as Next);
    expect(auditLog).toHaveBeenCalledWith(proxyCtx, expect.objectContaining({ instanceId: 7 }));
  });

  it('uses Release/Key, prevents unrelated queue leakage, and detects running SLA breaches in processMonitor', async () => {
    const calls: Array<{ endpoint: string; filter?: string }> = [];
    const tenMinAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    const client = {
      get: vi.fn(async (endpoint: string, options?: { query?: { $filter?: string } }) => {
        calls.push({ endpoint, filter: options?.query?.$filter });
        if (endpoint === '/odata/Jobs') {
          return {
            value: [
              {
                Id: 1,
                Key: 'cf8a72ed-3587-447e-bbe5-86569a888497',
                State: 'Running',
                StartTime: tenMinAgo,
              },
            ],
          };
        }
        if (endpoint === '/odata/QueueDefinitions') {
          return { value: [] };
        }
        if (endpoint === '/odata/RobotLogs') {
          return { value: [] };
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      }),
    };
    const plugin = {
      getApiClient: async () => client,
      app: { logger: { warn: vi.fn() } },
      db: {
        getRepository: (name: string) => {
          if (name === 'uipathMonitorProcesses') {
            return { findOne: async () => ({ id: 1, name: 'Proc', instanceId: 1, defaultWindowMinutes: 60 }) };
          }
          return {
            find: async () => [
              {
                id: 10,
                stepKey: 's1',
                name: 'Step 1',
                stepOrder: 1,
                releaseKey: 'rel-key-1',
                queueName: 'NonExistentQueue',
                slaSeconds: 60,
              },
            ],
          };
        },
      },
    } as unknown as PluginUiPathOrchestratorServer;

    const ctx = { action: { params: { processId: 1 } } } as unknown as Context;
    await createProcessMonitorActions(plugin).snapshot(ctx, vi.fn() as unknown as Next);

    const jobsCall = calls.find((c) => c.endpoint === '/odata/Jobs');
    const logsCall = calls.find((c) => c.endpoint === '/odata/RobotLogs');
    expect(jobsCall?.filter).toContain("Release/Key eq 'rel-key-1'");
    expect(jobsCall?.filter).not.toContain('ReleaseKey eq');
    expect(logsCall?.filter).toContain('JobKey eq cf8a72ed-3587-447e-bbe5-86569a888497');
    expect(calls.some((c) => c.endpoint === '/odata/QueueItems')).toBe(false);
    expect((ctx.body as { steps: Array<{ counts: { slaBreaches: number } }> }).steps[0].counts.slaBreaches).toBe(1);
  });

  it('returns unified 3-source triage data (jobs, queues, logs) from stats.dashboard and respects time window', async () => {
    const calls: Array<{ endpoint: string; query?: Record<string, unknown> }> = [];
    const plugin = {
      getApiClient: async () => ({
        get: async (endpoint: string, options?: { query?: Record<string, unknown> }) => {
          calls.push({ endpoint, query: options?.query });
          if (endpoint === '/api/Stats/GetJobsStats')
            return [
              { title: 'Faulted', count: 2 },
              { title: 'Running', count: 1 },
            ];
          if (endpoint === '/api/Stats/GetSessionsStats') return [{ title: 'Available', count: 3 }];
          if (endpoint === '/api/Stats/GetCountStats') return [{ title: 'Assets', count: 4 }];
          if (endpoint.includes('GetLicense')) return { Code: 'LIC' };
          if (endpoint === '/odata/Jobs')
            return { value: [{ Id: 10, State: 'Faulted', ReleaseName: 'Inv' }], '@odata.count': 2 };
          if (endpoint === '/odata/QueueItems') {
            if (String(options?.query?.$filter || '').includes('Failed')) {
              return {
                value: [{ Id: 20, Status: 'Failed', QueueDefinitionId: 5, Reference: 'INV-1' }],
                '@odata.count': 4,
              };
            }
            return { value: [{ Id: 21, Status: 'New' }], '@odata.count': 9 };
          }
          if (endpoint === '/odata/RobotLogs')
            return { value: [{ Id: 30, Level: 'Fatal', Message: 'Crash' }], '@odata.count': 3 };
          if (endpoint === '/odata/QueueDefinitions') return { value: [{ Id: 5, Name: 'Invoices' }] };
          return { value: [] };
        },
      }),
    } as unknown as PluginUiPathOrchestratorServer;

    const ctx = {
      action: { params: { instanceId: 1, from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' } },
    } as unknown as Context;
    await createStatsActions(plugin).dashboard(ctx, vi.fn() as unknown as Next);

    const body = ctx.body as Record<string, unknown>;
    expect(body.faultedJobsCount).toBe(2);
    expect(body.failedQueueItemsCount).toBe(4);
    expect(body.queueBacklogCount).toBe(9);
    expect(body.errorLogsCount).toBe(3);
    expect(body.errorLogs24h).toBe(3);
    expect(body.recentFailedQueueItems).toHaveLength(1);
    expect(body.recentErrorLogs).toHaveLength(1);
    expect(body.queueDefinitions).toEqual([{ Id: 5, Name: 'Invoices' }]);

    const jobsCall = calls.find((c) => c.endpoint === '/odata/Jobs');
    expect(String(jobsCall?.query?.$filter)).toContain("State eq 'Faulted' or State eq 'Stopped'");
    expect(String(jobsCall?.query?.$filter)).toContain('CreationTime ge 2026-01-01T00:00:00.000Z');
  });

  it('supports comma-separated multi-level filtering (Error,Fatal) in robotLogs.search', async () => {
    const get = vi.fn(async () => ({ value: [] }));
    const plugin = {
      getApiClient: async () => ({ get, getConfig: () => ({ id: 1, defaultFolderId: 1 }) }),
      db: { getRepository: () => ({ findOne: async () => null }) },
      app: { logger: {} },
    } as unknown as PluginUiPathOrchestratorServer;

    const ctx = {
      action: { params: { instanceId: 1, level: 'Error,Fatal' } },
    } as unknown as Context;
    await createRobotLogActions(plugin).search(ctx, vi.fn() as unknown as Next);

    const filter = get.mock.calls[0]?.[1]?.query?.$filter as string;
    expect(filter).toBe("(Level eq 'Error' or Level eq 'Fatal')");
  });
});
