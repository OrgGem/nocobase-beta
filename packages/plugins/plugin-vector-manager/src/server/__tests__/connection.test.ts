/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@nocobase/actions';
import type Database from '@nocobase/database';
import { ConnectionService, ConnectionStore, createNocoBaseEnvBridge, StoredConnection } from '../connection';
import { createConfigurationHandlers, protectConfigurationInputs } from '../configuration';
import { VectorManagerError } from '../domain';

function fixture(initialStored: StoredConnection | null = null) {
  let stored: StoredConnection | null = initialStored;
  const store: ConnectionStore = {
    read: async () => stored,
    write: async (expectedRevision, values) => {
      if ((stored?.revision || 0) !== expectedRevision) return false;
      stored = {
        id: 'main',
        url: stored?.url ?? null,
        encryptedToken: stored?.encryptedToken ?? null,
        ...values,
      };
      return true;
    },
  };
  const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const href = String(input);
    if (href.endsWith('/health')) return new Response('{"ok":true}', { status: 200 });
    if (href.endsWith('/metrics')) {
      return new Response('vector_component_received_events_total{component_id="nocobase_files"} 42\n', {
        status: 200,
      });
    }
    return new Response('not found', { status: 404 });
  });
  // Only standard NocoBase APP_KEY — zero VECTOR_* container environment variables required!
  const env: NodeJS.ProcessEnv = {
    APP_KEY: 'k'.repeat(64),
  };
  return { service: new ConnectionService(store, env, fetcher), store, env, fetcher };
}

describe('Direct Vector connection without Docker env checks & NocoBase $env bridge', () => {
  it('works without VECTOR_* Docker env vars, preserves 0.2.0 rollback fields, and never infers Vector URLs from legacy URL', async () => {
    const legacyRow: StoredConnection = {
      id: 'main',
      url: 'http://vector-controller:8790',
      encryptedToken: 'v1.legacy.sealed.token',
      apiUrl: null,
      metricsUrl: null,
      encryptedIngestToken: null,
      revision: 4,
      updatedBy: '1',
    };
    const { service, store, fetcher } = fixture(legacyRow);
    const described = await service.describe();
    expect(described).toMatchObject({
      configured: false,
      apiUrl: '',
      metricsUrl: '',
      hasIngestToken: false,
      revision: 4,
      source: 'unconfigured',
      legacyRollbackPreserved: true,
    });

    const ingestSecret = 'i'.repeat(64);
    const saved = await service.save(
      {
        apiUrl: 'https://remote-vector.example.com:8686',
        metricsUrl: 'https://remote-vector.example.com:9598/metrics',
        ingestToken: ingestSecret,
        revision: 4,
      },
      '42',
    );
    expect(saved).toMatchObject({
      configured: true,
      apiUrl: 'https://remote-vector.example.com:8686/health',
      metricsUrl: 'https://remote-vector.example.com:9598/metrics',
      hasIngestToken: true,
      ingestSource: 'database',
      revision: 5,
      legacyRollbackPreserved: true,
    });
    expect(JSON.stringify(saved)).not.toContain(ingestSecret);

    const persisted = await store.read();
    expect(persisted?.url).toBe('http://vector-controller:8790');
    expect(persisted?.encryptedToken).toBe('v1.legacy.sealed.token');
    expect(persisted?.encryptedIngestToken).not.toContain(ingestSecret);

    const secondNode = new ConnectionService(store, { APP_KEY: 'k'.repeat(64) }, fetcher);
    expect(await secondNode.currentIngestToken()).toBe(ingestSecret);

    await expect(
      service.save(
        { apiUrl: 'http://vector:8686/health', metricsUrl: 'http://vector:9598/metrics', revision: 4 },
        '42',
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('syncs and resolves variables via NocoBase Variables and secrets (environmentVariables + {{$env.*}})', async () => {
    const { store, fetcher } = fixture();
    const nbVars = new Map<string, { type: string; value: string }>();
    const fakeApp = {
      environment: {
        getVariables: () =>
          Object.fromEntries(
            [...nbVars.entries()].map(([k, v]) => [k, v.type === 'secret' ? v.value.replace(/^enc:/, '') : v.value]),
          ),
        setVariable: (name: string, value: string, opts?: { isSecret?: boolean }) => {
          nbVars.set(name, { type: opts?.isSecret ? 'secret' : 'default', value });
        },
      },
      aesEncryptor: {
        decrypt: async (cipher: string) => cipher.replace(/^enc:/, ''),
      },
      db: {
        getCollection: (name: string) => (name === 'environmentVariables' ? {} : undefined),
        getRepository: (name: string) => {
          if (name !== 'environmentVariables') return undefined;
          return {
            collection: { existsInDb: async () => true },
            findOne: async ({ filter }: { filter?: { name?: string } }) => {
              const key = filter?.name || '';
              const item = nbVars.get(key);
              if (!item) return null;
              return {
                type: item.type,
                value: item.value,
                set: (vals: { type: string; value: string }) => {
                  nbVars.set(key, {
                    type: vals.type,
                    value: vals.type === 'secret' ? `enc:${vals.value}` : vals.value,
                  });
                },
                save: async () => undefined,
              };
            },
            create: async ({ values }: { values?: { name: string; type: string; value: string } }) => {
              if (values) {
                nbVars.set(values.name, {
                  type: values.type,
                  value: values.type === 'secret' ? `enc:${values.value}` : values.value,
                });
              }
            },
          };
        },
      },
    };

    const bridge = createNocoBaseEnvBridge(fakeApp, { APP_KEY: 'k'.repeat(64) });
    const service = new ConnectionService(store, bridge, fetcher);

    const tokenValue = 'n'.repeat(64);
    const saved = await service.save(
      {
        apiUrl: 'http://vector:8686',
        metricsUrl: 'http://vector:9598',
        ingestToken: tokenValue,
        revision: 0,
      },
      '1',
    );
    expect(saved.source).toBe('nocobase-env');
    expect(saved.ingestSource).toBe('nocobase-env');
    expect(nbVars.get('VECTOR_API_URL')?.value).toBe('http://vector:8686/health');
    expect(nbVars.get('VECTOR_METRICS_URL')?.value).toBe('http://vector:9598/metrics');
    expect(nbVars.get('VECTOR_INGEST_TOKEN')?.type).toBe('secret');

    // Updating VECTOR_API_URL in NocoBase Variables and secrets immediately updates resolved endpoints!
    nbVars.set('VECTOR_API_URL', { type: 'default', value: 'http://vector-standby:8686/health' });
    const resolved = await service.resolveEndpoints();
    expect(resolved.endpoints?.apiUrl).toBe('http://vector-standby:8686/health');
    expect(await service.currentIngestToken()).toBe(tokenValue);

    // Unresolved {{$env.MISSING}} template is rejected cleanly with 400
    await expect(
      service.test({ apiUrl: '{{$env.MISSING_URL}}', metricsUrl: 'http://vector:9598/metrics' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('auto-initializes all 4 NocoBase $env variables on install/startup without overwriting existing values or losing HA races', async () => {
    const { store, fetcher } = fixture();
    const nbVars = new Map<string, { type: string; value: string }>();
    // Pre-existing user customization for VECTOR_RETENTION_DAYS must NOT be overwritten
    nbVars.set('VECTOR_RETENTION_DAYS', { type: 'default', value: '30' });

    let simulateRaceOnToken = true;
    const winningRaceToken = 'w'.repeat(64);

    const fakeApp = {
      environment: {
        vars: {} as Record<string, string>,
        getVariables() {
          return this.vars;
        },
        setVariable(name: string, value: string) {
          this.vars[name] = value;
        },
      },
      aesEncryptor: {
        decrypt: async (cipher: string) => cipher.replace(/^enc:/, ''),
      },
      db: {
        getCollection: (name: string) => (name === 'environmentVariables' ? {} : undefined),
        getRepository: (name: string) => {
          if (name !== 'environmentVariables') return undefined;
          return {
            collection: { existsInDb: async () => true },
            findOne: async ({ filter }: { filter?: { name?: string } }) => {
              const key = filter?.name || '';
              const item = nbVars.get(key);
              if (!item) return null;
              return { type: item.type, value: item.value };
            },
            create: async ({ values }: { values?: { name: string; type: string; value: string } }) => {
              if (!values) return;
              if (values.name === 'VECTOR_INGEST_TOKEN' && simulateRaceOnToken) {
                simulateRaceOnToken = false;
                nbVars.set('VECTOR_INGEST_TOKEN', { type: 'secret', value: `enc:${winningRaceToken}` });
                throw new Error('duplicate key value violates unique constraint');
              }
              nbVars.set(values.name, {
                type: values.type,
                value: values.type === 'secret' ? `enc:${values.value}` : values.value,
              });
            },
          };
        },
      },
    };

    const bridge = createNocoBaseEnvBridge(fakeApp, { APP_KEY: 'k'.repeat(64) });
    const service = new ConnectionService(store, bridge, fetcher);

    const seeded = await service.ensureDefaultEnvVariables();
    expect(seeded).toBe(true);
    expect(nbVars.get('VECTOR_API_URL')).toEqual({ type: 'default', value: 'http://vector:8686/health' });
    expect(nbVars.get('VECTOR_METRICS_URL')).toEqual({ type: 'default', value: 'http://vector:9598/metrics' });
    // Existing custom retention preserved
    expect(nbVars.get('VECTOR_RETENTION_DAYS')).toEqual({ type: 'default', value: '30' });
    // Concurrent HA PK race adopted the winning DB token
    expect(nbVars.get('VECTOR_INGEST_TOKEN')).toEqual({ type: 'secret', value: `enc:${winningRaceToken}` });
    expect(await service.currentIngestToken()).toBe(winningRaceToken);
    expect(await service.retentionDays()).toBe(30);
    expect(await service.describe()).toMatchObject({
      configured: true,
      apiUrl: 'http://vector:8686/health',
      metricsUrl: 'http://vector:9598/metrics',
      hasIngestToken: true,
      ingestSource: 'nocobase-env',
      source: 'nocobase-env',
    });
  });

  it('rejects non-HTTP(S) schemes, URL credentials, query strings, non-health/metrics paths, and redirects', async () => {
    const { service, fetcher } = fixture();
    for (const badApiUrl of [
      'file:///etc/passwd',
      'http://user:pass@vector:8686/health',
      'http://vector:8686/graphql',
      'http://vector:8686/health?token=secret',
    ]) {
      await expect(service.test({ apiUrl: badApiUrl, metricsUrl: 'http://vector:9598/metrics' })).rejects.toMatchObject(
        { status: 400 },
      );
    }
    expect(fetcher).not.toHaveBeenCalled();

    await service.test({ apiUrl: 'http://vector:8686/health', metricsUrl: 'http://vector:9598/metrics' });
    expect(fetcher.mock.calls[0][1]?.redirect).toBe('error');
    expect(fetcher.mock.calls[1][1]?.redirect).toBe('error');
  });

  it('isolates partial failures when health succeeds and metrics times out', async () => {
    const { store, env } = fixture();
    const partialFetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/health')) return new Response('{"ok":true}', { status: 200 });
      throw new Error('Metrics timeout');
    });
    const service = new ConnectionService(
      store,
      {
        ...env,
        VECTOR_API_URL: 'http://vector:8686/health',
        VECTOR_METRICS_URL: 'http://vector:9598/metrics',
      },
      partialFetcher as unknown as typeof fetch,
    );

    const outcome = await service.probeCurrent();
    expect(outcome.configured).toBe(true);
    expect(outcome.probe).toEqual({
      reachable: true,
      vectorHealthy: true,
      metricsAvailable: false,
      metrics: [],
    });
  });

  it('fails closed when encryption key changes on standalone DB-encrypted token', async () => {
    const { service, store, fetcher } = fixture();
    await service.save(
      {
        apiUrl: 'http://vector:8686/health',
        metricsUrl: 'http://vector:9598/metrics',
        ingestToken: 's'.repeat(64),
        revision: 0,
      },
      '42',
    );
    const wrongKeyNode = new ConnectionService(store, { APP_KEY: 'z'.repeat(64) }, fetcher);
    await expect(wrongKeyNode.currentIngestToken()).rejects.toMatchObject({
      status: 503,
      message: 'Unable to decrypt ingest credential',
    });
  });
});

describe('Configuration input protection & private collection guard', () => {
  function buildContext(
    resourceName: string,
    actionName: string,
    values: Record<string, unknown> = {},
    method = 'POST',
  ) {
    return {
      method,
      action: { resourceName, actionName, params: { values } },
      state: { currentUser: { id: 42 } },
      throw(status: number, message?: string) {
        throw new VectorManagerError(status, message || 'Forbidden');
      },
    } as unknown as Context;
  }

  it('blocks direct CRUD access on all 4 private collections even before ACL', async () => {
    for (const collection of [
      'vectorManagerSettings',
      'vectorManagerLogs',
      'vectorManagerConfigs',
      'vectorManagerAudits',
      'vectorManagerLogs.metadata',
    ]) {
      const ctx = buildContext(collection, 'list');
      await expect(protectConfigurationInputs(ctx, vi.fn())).rejects.toMatchObject({ status: 403 });
    }
  });

  it('scrubs ingestToken, password and yaml from action params before ACL runs', async () => {
    const save = vi.fn().mockResolvedValue({ configured: true });
    const connection = { save } as unknown as ConnectionService;
    const handlers = createConfigurationHandlers(connection, {} as Database, (key) => key);

    const ctx = buildContext('vectorManager', 'saveConnection', {
      apiUrl: 'http://vector:8686/health',
      metricsUrl: 'http://vector:9598/metrics',
      ingestToken: 'secret-ingest-token-value-1234567890123456',
      yaml: 'sources: {}',
      revision: 0,
    });

    await protectConfigurationInputs(ctx, async () => {
      expect(ctx.action.params.values.ingestToken).toBe('[REDACTED]');
      expect(ctx.action.params.values.yaml).toBe('[REDACTED]');
      await handlers.saveConnection(ctx, vi.fn());
    });

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingestToken: 'secret-ingest-token-value-1234567890123456',
      }),
      '42',
      '/api',
    );
    expect(ctx.state.vectorManagerValues).toBeUndefined();
  });
});
