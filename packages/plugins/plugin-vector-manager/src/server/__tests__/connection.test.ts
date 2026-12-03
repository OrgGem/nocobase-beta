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
import { ConnectionService, ConnectionStore, StoredConnection } from '../connection';
import { createConfigurationHandlers, protectConfigurationInputs } from '../configuration';
import { ControllerError } from '../controller';

function fixture() {
  let stored: StoredConnection | null = null;
  const store: ConnectionStore = {
    read: async () => stored,
    write: async (revision, value) => {
      if ((stored?.revision || 0) !== revision) return false;
      stored = { id: 'main', ...value };
      return true;
    },
  };
  const fetcher = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ vectorHealthy: true })));
  const env = {
    VECTOR_MANAGER_URL: 'http://controller:8790',
    VECTOR_MANAGER_TOKEN: 'x'.repeat(64),
    VECTOR_MANAGER_ALLOWED_ORIGINS: 'http://other:8790',
    APP_KEY: 'k'.repeat(64),
  };
  return { service: new ConnectionService(store, env, fetcher), store, env, fetcher };
}

describe('Shared controller connection', () => {
  it('encrypts at rest, never returns the token and reads changes on another HA node', async () => {
    const { service, store, env, fetcher } = fixture();
    const description = await service.save(
      { url: env.VECTOR_MANAGER_URL, password: 'new'.repeat(24), revision: 0 },
      '42',
    );
    expect(description).toMatchObject({ revision: 1, source: 'database', hasToken: true });
    expect(JSON.stringify(description)).not.toContain('new'.repeat(24));
    expect((await store.read())?.encryptedToken).not.toContain('new'.repeat(24));
    const otherNode = new ConnectionService(store, env, fetcher);
    expect((await otherNode.current()).token).toBe('new'.repeat(24));
    await expect(service.save({ url: env.VECTOR_MANAGER_URL, revision: 0 }, '42')).rejects.toMatchObject({
      status: 409,
    });
  });

  it('rejects untrusted origins, URL credentials, redirects and reusing credentials across origins', async () => {
    const { service, fetcher } = fixture();
    for (const url of [
      'http://untrusted',
      'file:///etc/passwd',
      'http://user:pass@controller:8790',
      'http://controller:8790/api',
    ]) {
      await expect(service.test({ url, password: 'x'.repeat(64) })).rejects.toMatchObject({ status: 400 });
    }
    await expect(service.test({ url: 'http://other:8790' })).rejects.toThrow('A new credential is required');
    expect(fetcher).not.toHaveBeenCalled();
    await service.test({ url: 'http://other:8790', password: 'other'.repeat(12) });
    expect(fetcher.mock.calls[0][1].redirect).toBe('error');
  });

  it('fails closed on a changed encryption key and refuses to save an unverified controller', async () => {
    const { service, store, env, fetcher } = fixture();
    await service.save({ url: env.VECTOR_MANAGER_URL, revision: 0 }, '42');
    const broken = new ConnectionService(store, { ...env, APP_KEY: 'z'.repeat(64) }, fetcher);
    await expect(broken.current()).rejects.toThrow('Unable to decrypt');
    expect((await broken.describe()).hasToken).toBe(true);
    fetcher.mockResolvedValue(new Response('{}', { status: 500 }));
    await expect(service.save({ url: env.VECTOR_MANAGER_URL, revision: 1 }, '42')).rejects.toMatchObject({
      status: 503,
    });
    expect((await store.read())?.revision).toBe(1);
  });
});

describe('Configuration action boundary', () => {
  function context(actionName: string, values: Record<string, unknown>, method = 'POST') {
    return {
      method,
      action: { resourceName: 'vectorManager', actionName, params: { values } },
      state: { currentUser: { id: 42 } },
      throw(status: number, message: string) {
        throw new ControllerError(status, message);
      },
    } as unknown as Context;
  }
  it('scrubs secrets before ACL and takes actor identity only from authentication', async () => {
    const request = vi.fn().mockResolvedValue({ status: 'applied' });
    const service = { client: async () => ({ request }) } as unknown as ConnectionService;
    const handlers = createConfigurationHandlers(service, (key) => key);
    const ctx = context('applyConfig', {
      yaml: 'private yaml',
      password: 'secret',
      baseHash: 'hash',
      requestId: 'id',
      actor: 'root',
    });
    await protectConfigurationInputs(ctx, async () => {
      expect(ctx.action.params.values.yaml).toBe('[REDACTED]');
      expect(ctx.action.params.values.password).toBe('[REDACTED]');
      await handlers.applyConfig(ctx, vi.fn());
    });
    expect(request).toHaveBeenCalledWith('/config/apply', '', {
      yaml: 'private yaml',
      baseHash: 'hash',
      requestId: 'id',
      actor: '42',
    });
    expect(ctx.state.vectorManagerValues).toBeUndefined();
    await expect(handlers.applyConfig(context('applyConfig', {}, 'GET'), vi.fn())).rejects.toMatchObject({
      status: 405,
    });
  });
  it('blocks generic collection access even for a privileged session', async () => {
    const ctx = context('list', {});
    ctx.action.resourceName = 'vectorManagerSettings';
    await expect(protectConfigurationInputs(ctx, vi.fn())).rejects.toMatchObject({ status: 403 });
  });
});
