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
import { UiPathCorrelationService } from '../services/UiPathCorrelationService';
import { buildDateRangeFilter, combineODataFilters, escapeODataString } from '../utils/odata';
import { PluginUiPathOrchestratorServer } from '../plugin';

describe('UiPath Orchestrator plugin', () => {
  let app;

  afterEach(async () => {
    await app?.destroy();
  });

  it('loads with mock server', async () => {
    app = await createMockServer({
      plugins: ['nocobase', PluginUiPathOrchestratorServer],
    });

    expect(app.resourceManager.getResource('uipathCorrelations')).toBeTruthy();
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
      get: vi.fn(async (endpoint: string) => {
        if (endpoint === '/odata/RobotLogs(9)') {
          return { Id: 9, JobKey: 'job-key', TimeStamp: '2026-01-01T10:02:00.000Z' };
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
  it('loads arguments from the on-prem Processes GetArguments endpoint', async () => {
    const endpoints: string[] = [];
    const plugin = {
      getApiClient: async () => ({
        get: async (endpoint: string) => {
          endpoints.push(endpoint);
          if (endpoint.startsWith('/odata/Releases')) {
            return { Key: 'release-key', Name: 'Release', ProcessKey: "Process 'A" };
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
    expect(endpoints[1]).toBe("/odata/Processes/UiPath.Server.Configuration.OData.GetArguments(key='Process%20''A')");
    expect(ctx.body).toEqual({
      release: { key: 'release-key', name: 'Release', processKey: "Process 'A" },
      inputArguments: { customerId: { type: 'String' } },
      outputArguments: { result: { type: 'String' } },
    });
    expect(next).toHaveBeenCalled();
  });
});
