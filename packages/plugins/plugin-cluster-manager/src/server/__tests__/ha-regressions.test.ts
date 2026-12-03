/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pubsubClients: Array<{
  isOpen: boolean;
  isReady: boolean;
  connect: ReturnType<typeof vi.fn>;
  quit: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
  publish: ReturnType<typeof vi.fn>;
  trigger: (ch: string, msg: string) => void;
}> = [];

vi.mock('redis', () => ({
  createClient: () => {
    const handlers = new Map<string, (msg: string, ch: string) => void>();
    const client = {
      isOpen: false,
      isReady: false,
      on: vi.fn(() => client),
      connect: vi.fn(async () => {
        client.isOpen = true;
        client.isReady = true;
      }),
      quit: vi.fn(async () => {
        client.isOpen = false;
        client.isReady = false;
      }),
      destroy: vi.fn(() => {
        client.isOpen = false;
        client.isReady = false;
      }),
      subscribe: vi.fn(async (ch: string, cb: (msg: string, channel: string) => void) => {
        handlers.set(ch, cb);
      }),
      unsubscribe: vi.fn(async (ch: string) => {
        handlers.delete(ch);
      }),
      publish: vi.fn(async () => 1),
      trigger: (ch: string, msg: string) => {
        handlers.get(ch)?.(msg, ch);
      },
    };
    pubsubClients.push(client);
    return client;
  },
}));

import { aclCacheActions } from '../actions/acl-cache';
import { tasksActions } from '../actions/tasks';
import { RedisPubSubAdapter } from '../adapters/redis-pubsub-adapter';
import { createIdempotencyMiddleware } from '../middlewares/idempotencyMiddleware';

describe('HA server action, middleware, and PubSub regressions', () => {
  beforeEach(() => {
    pubsubClients.length = 0;
  });

  it('delegates tasks:cancel to AsyncTaskManager and rolls back tasks:retry on publish failure (#15b)', async () => {
    const cancelTask = vi.fn(async () => {});
    const update = vi.fn(async () => []);
    const publish = vi.fn();

    const taskRow = {
      get: (field: string) => {
        const record: Record<string, unknown> = {
          id: 'task-uuid-1',
          status: 0,
          result: { error: 'boom' },
          progressCurrent: 50,
          startedAt: '2026-12-03T00:00:00Z',
          doneAt: '2026-12-03T00:01:00Z',
        };
        return record[field];
      },
    };

    const makeCtx = (taskStatus: number) => {
      const row = {
        get: (field: string) => (field === 'status' ? taskStatus : taskRow.get(field)),
      };
      const db = {
        getRepository: () => ({
          findOne: async () => row,
          update,
        }),
      };
      return {
        db,
        action: { params: { filterByTk: 'task-uuid-1' } },
        state: { currentUser: { id: 1, nickname: 'admin' } },
        body: undefined as unknown,
        app: {
          db,
          logger: { info: vi.fn(), error: vi.fn() },
          container: { get: (token: string) => (token === 'AsyncTaskManager' ? { cancelTask } : undefined) },
          pm: {
            get: (pkg: string) =>
              pkg === '@nocobase/plugin-async-task-manager' ? { name: 'async-task-manager' } : null,
          },
          eventQueue: { publish },
        },
        throw: (code: number, msg: string) => {
          throw Object.assign(new Error(msg), { status: code });
        },
      } as unknown as Context;
    };

    const cancelCtx = makeCtx(0);
    await tasksActions.cancel(cancelCtx, async () => {});
    expect(cancelTask).toHaveBeenCalledWith('task-uuid-1');
    expect(update).not.toHaveBeenCalled();

    // Retry success publishes to short plugin name channel (`async-task-manager.task`)
    publish.mockResolvedValueOnce(undefined);
    const retryOkCtx = makeCtx(-1);
    await tasksActions.retry(retryOkCtx, async () => {});
    expect(publish).toHaveBeenCalledWith('async-task-manager.task', { id: 'task-uuid-1' });

    // Retry publish failure restores previous error state and throws 503
    update.mockClear();
    publish.mockRejectedValueOnce(new Error('stream unavailable'));
    const retryFailCtx = makeCtx(-1);
    await expect(tasksActions.retry(retryFailCtx, async () => {})).rejects.toMatchObject({ status: 503 });
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]?.[0]).toEqual({
      filterByTk: 'task-uuid-1',
      values: {
        status: -1,
        result: { error: 'boom' },
        progressCurrent: 50,
        startedAt: '2026-12-03T00:00:00Z',
        doneAt: '2026-12-03T00:01:00Z',
      },
    });
  });

  it('scans CACHE_REDIS_URL scoped to app prefix, parses real role names, and bumps aclVersion (#11)', async () => {
    const coordCommands: string[][] = [];
    const coordRedis = {
      sendCommand: vi.fn(async (args: string[]) => {
        coordCommands.push(args);
        if (args[0] === 'INCR') return 2;
        return null;
      }),
    };

    const cacheStoreKeys = new Set([
      'main:acl:can:main:main:g1:r1:member:u7:users:list',
      'main:acl:can:main:main:g1:r1:admin:u1:roles:check',
      'subapp:acl:can:subapp:main:g1:r1:member:u9:orders:list',
    ]);

    const matchGlob = (key: string, pattern: string) => {
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      return key.startsWith(prefix);
    };

    const cacheRedis = {
      isOpen: true,
      sendCommand: vi.fn(async (args: string[]) => {
        if (args[0] === 'SCAN') {
          const pattern = args[3];
          return ['0', [...cacheStoreKeys].filter((k) => matchGlob(k, pattern))];
        }
        if (args[0] === 'DEL') {
          let removed = 0;
          for (const k of args.slice(1)) {
            if (cacheStoreKeys.delete(k)) removed += 1;
          }
          return removed;
        }
        return null;
      }),
    };

    const app = {
      name: 'main',
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      redisConnectionManager: { getConnection: () => coordRedis },
      cache: {
        key: (suffix: string) => `main:${suffix}`,
        del: vi.fn(async () => {}),
        store: { store: { client: cacheRedis } },
      },
    };

    const listCtx = {
      app,
      action: { params: {} },
      state: {},
      body: undefined as { data?: Array<{ key: string; role: string; resource: string; action: string }> } | undefined,
    } as unknown as Context;
    await aclCacheActions.listKeys(listCtx, async () => {});

    expect(listCtx.body?.data).toEqual([
      {
        key: 'main:acl:can:main:main:g1:r1:member:u7:users:list',
        role: 'member',
        resource: 'users',
        action: 'list',
      },
      {
        key: 'main:acl:can:main:main:g1:r1:admin:u1:roles:check',
        role: 'admin',
        resource: 'roles',
        action: 'check',
      },
    ]);

    const clearRoleCtx = {
      app,
      action: { params: { roleName: 'member' } },
      state: {},
      body: undefined as { deletedCount?: number } | undefined,
    } as unknown as Context;
    await aclCacheActions.clearRole(clearRoleCtx, async () => {});

    expect(clearRoleCtx.body?.deletedCount).toBe(1);
    expect(cacheStoreKeys.has('subapp:acl:can:subapp:main:g1:r1:member:u9:orders:list')).toBe(true);
    expect(coordCommands.some((c) => c[0] === 'INCR' && c[1].includes('version:acl:role:member'))).toBe(true);
  });

  it('isolates idempotency cache by currentUser and protects workerTemplate & workerQueueMappings (#3)', async () => {
    const kv = new Map<string, string>();
    const redis = {
      sendCommand: vi.fn(async (args: string[]) => {
        const [cmd, key, val] = args;
        if (cmd === 'SET') {
          if (args.includes('NX') && kv.has(key)) return null;
          kv.set(key, val);
          return 'OK';
        }
        if (cmd === 'GET') return kv.get(key) ?? null;
        if (cmd === 'EVAL') {
          const evalKey = args[3];
          const owner = args[4];
          const current = kv.get(evalKey);
          if (!current || (JSON.parse(current) as { owner: string }).owner !== owner) return 0;
          if (String(args[1]).includes('set')) {
            kv.set(evalKey, args[5]);
            return 1;
          }
          kv.delete(evalKey);
          return 1;
        }
        return null;
      }),
    };

    const app = {
      name: 'main',
      logger: { error: vi.fn() },
      redisConnectionManager: { getConnection: () => redis },
    };
    const mw = createIdempotencyMiddleware(app);

    let executions = 0;
    const makeCtx = (userId: number | undefined) => {
      const respHeaders: Record<string, string> = {};
      return {
        method: 'POST',
        headers: { 'idempotency-key': 'same-idem-key' },
        get: (h: string) => (h.toLowerCase() === 'idempotency-key' ? 'same-idem-key' : ''),
        set: (k: string, v: string) => {
          respHeaders[k] = v;
        },
        respHeaders,
        state: userId ? { currentUser: { id: userId } } : {},
        action: { resourceName: 'workerTemplate', actionName: 'upsert', params: { key: 'FOO', value: '1' } },
        status: 200,
        body: undefined as unknown,
        throw: (code: number, msg: string) => {
          throw Object.assign(new Error(msg), { status: code });
        },
      };
    };

    const user1First = makeCtx(1);
    await mw(user1First as unknown as Context, async () => {
      executions += 1;
      user1First.body = { secretForUser: 1 };
    });
    expect(user1First.respHeaders['Idempotency-Replayed']).toBe('false');

    const user1Replay = makeCtx(1);
    await mw(user1Replay as unknown as Context, async () => {
      executions += 1;
    });
    expect(user1Replay.respHeaders['Idempotency-Replayed']).toBe('true');
    expect(user1Replay.body).toEqual({ secretForUser: 1 });
    expect(executions).toBe(1);

    // Different user (or anonymous) with the exact same Idempotency-Key must NOT receive user 1's cached body
    const user2Call = makeCtx(2);
    await mw(user2Call as unknown as Context, async () => {
      executions += 1;
      user2Call.body = { secretForUser: 2 };
    });
    expect(user2Call.respHeaders['Idempotency-Replayed']).toBe('false');
    expect(user2Call.body).toEqual({ secretForUser: 2 });
    expect(executions).toBe(2);
  });

  it('catches async/sync PubSub callback errors (#5b) and skips superseded orphan adapters', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const appHolder: { pubSubManager: { adapter?: unknown } } = { pubSubManager: {} };

    const orphan = new RedisPubSubAdapter('redis://test', logger, appHolder as unknown as Application);
    const active = new RedisPubSubAdapter('redis://test', logger, appHolder as unknown as Application);
    appHolder.pubSubManager.adapter = active;

    // Orphaned adapter from pre-reload app.init() must neither connect nor subscribe
    await orphan.connect();
    await orphan.subscribe('ch', () => {});
    expect(pubsubClients[0].connect).not.toHaveBeenCalled();
    expect(pubsubClients[1].subscribe).not.toHaveBeenCalled();

    // Active adapter connects and isolates both sync throws and async rejections
    await active.connect();
    await active.subscribe('main.events', async () => {
      throw new Error('async handler boom');
    });
    await active.subscribe('main.events', () => {
      throw new Error('sync handler boom');
    });

    const activeSubscriber = pubsubClients[3];
    activeSubscriber.trigger('main.events', '{"hello":1}');

    await vi.waitFor(() => {
      expect(logger.error).toHaveBeenCalledTimes(2);
    });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('async handler boom'));
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('sync handler boom'));
    await active.close();
  });
});
