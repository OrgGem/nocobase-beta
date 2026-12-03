/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACL } from '@nocobase/acl';
import type { Context } from '@nocobase/actions';
import { ControllerClient, ControllerError } from '../controller';
import PluginVectorManagerServer, { createHandlers } from '../plugin';

vi.mock('@nocobase/server', () => ({ Plugin: class {} }));

function context(method: string, values: Record<string, unknown> = {}) {
  return {
    method,
    action: { params: { values } },
    state: { currentUser: { id: 42 } },
    can: () => true,
    throw(status: number, message: string) {
      throw new ControllerError(status, message);
    },
  } as unknown as Context;
}

describe('Vector Manager action boundary', () => {
  const request = vi.fn();
  const client = { request } as unknown as ControllerClient;
  const handlers = createHandlers(client, (key) => key);
  beforeEach(() => {
    request.mockReset();
  });

  it('requires POST and validates the operation before reaching Docker', async () => {
    await expect(handlers.control(context('GET'), vi.fn())).rejects.toMatchObject({ status: 405 });
    await expect(handlers.control(context('POST', { operation: 'exec' }), vi.fn())).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      handlers.control(context('POST', { operation: 'stop', requestId: 'bad' }), vi.fn()),
    ).rejects.toMatchObject({ status: 400 });
    expect(request).not.toHaveBeenCalled();
  });

  it('gets the actor from authentication and strips caller-supplied target/actor', async () => {
    request.mockResolvedValue({ status: 'succeeded' });
    const requestId = '00000000-0000-4000-8000-000000000001';
    const ctx = context('POST', { operation: 'restart', requestId, actor: 'root', container: 'database' });
    await handlers.control(ctx, vi.fn());
    expect(request).toHaveBeenCalledWith('/control', '', { operation: 'restart', requestId, actor: '42' });
    expect(ctx.body).toEqual({ status: 'succeeded' });
  });

  it('forwards only allowlisted log query fields', async () => {
    request.mockResolvedValue({ rows: [] });
    const ctx = context('GET');
    ctx.action.params = { q: 'test', limit: 10, url: 'http://internal', token: 'secret' };
    await handlers.logs(ctx, vi.fn());
    expect(request).toHaveBeenCalledWith('/logs', 'q=test&limit=10');
  });

  it('does not expose controller errors or tokens', async () => {
    request.mockRejectedValue(new ControllerError(503, 'Controller request failed'));
    await expect(handlers.overview(context('GET'), vi.fn())).rejects.toThrow('Controller request failed');
  });
});

describe('Vector Manager ACL', () => {
  it('denies ordinary roles and separates viewer from operator permissions', async () => {
    const acl = new ACL();
    const plugin = Object.create(PluginVectorManagerServer.prototype) as PluginVectorManagerServer;
    plugin.app = {
      acl,
      resourceManager: { define: vi.fn(), use: vi.fn() },
    } as unknown as PluginVectorManagerServer['app'];
    await plugin.load();
    acl.define({ role: 'ordinary' });
    const viewer = acl.define({ role: 'viewer' });
    viewer.snippets.add('pm.plugin-vector-manager.view');
    const operator = acl.define({ role: 'operator' });
    operator.snippets.add('pm.plugin-vector-manager.control');
    const configurator = acl.define({ role: 'configurator' });
    configurator.snippets.add('pm.plugin-vector-manager.configure');
    expect(acl.can({ role: 'ordinary', resource: 'vectorManager', action: 'logs' })).toBeFalsy();
    expect(acl.can({ role: 'viewer', resource: 'vectorManager', action: 'logs' })).toBeTruthy();
    expect(acl.can({ role: 'viewer', resource: 'vectorManager', action: 'control' })).toBeFalsy();
    expect(acl.can({ role: 'operator', resource: 'vectorManager', action: 'control' })).toBeTruthy();
    for (const action of [
      'connection',
      'testConnection',
      'saveConnection',
      'config',
      'validateConfig',
      'applyConfig',
      'rollbackConfig',
    ]) {
      expect(acl.can({ role: 'ordinary', resource: 'vectorManager', action })).toBeFalsy();
      expect(acl.can({ role: 'viewer', resource: 'vectorManager', action })).toBeFalsy();
      expect(acl.can({ role: 'operator', resource: 'vectorManager', action })).toBeFalsy();
      expect(acl.can({ role: 'configurator', resource: 'vectorManager', action })).toBeTruthy();
    }
    expect(acl.can({ role: 'configurator', resource: 'vectorManager', action: 'control' })).toBeFalsy();
  });
});

describe('ControllerClient', () => {
  it('fails closed without deployment credentials', async () => {
    const fetcher = vi.fn();
    await expect(new ControllerClient({}, fetcher).request('/overview')).rejects.toMatchObject({ status: 503 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses a fixed origin with redirects disabled and redacts network failures', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('password secret in network diagnostic'));
    const client = new ControllerClient(
      { VECTOR_MANAGER_URL: 'http://controller:8790', VECTOR_MANAGER_TOKEN: 'x'.repeat(64) },
      fetcher,
    );
    await expect(client.request('/logs', 'q=http%3A%2F%2Fother')).rejects.toThrow('Controller request failed');
    expect(String(fetcher.mock.calls[0][0])).toBe('http://controller:8790/logs?q=http%3A%2F%2Fother');
    expect(fetcher.mock.calls[0][1].redirect).toBe('error');
  });
});
