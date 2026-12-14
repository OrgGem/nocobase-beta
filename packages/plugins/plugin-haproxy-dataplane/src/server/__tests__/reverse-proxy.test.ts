// SPDX-License-Identifier: Apache-2.0

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Application } from '@nocobase/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HaproxyConnectionManager } from '../services/connection-manager';
import { DataplaneV3Client } from '../services/dataplane-v3-client';
import { HaproxyReverseProxyService } from '../services/reverse-proxy-service';

describe('Reverse proxy mutations against Data Plane API v3', () => {
  const service = new HaproxyReverseProxyService(new HaproxyConnectionManager({} as Application));
  const route = { connectionId: 1, frontendName: 'web', backendName: 'main', kind: 'dedicated_port' } as const;
  let server: http.Server;
  let client: DataplaneV3Client;
  let requests: string[];
  let rules: { name: string; cond: string; cond_test: string }[];
  let httpRules: { type: string }[];
  let frontends: { name: string; mode: string; default_backend?: string }[];

  beforeEach(async () => {
    requests = [];
    rules = [];
    httpRules = [];
    frontends = [{ name: 'web', mode: 'http', default_backend: 'main' }];
    server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://localhost');
      const path = url.pathname.replace('/v3/services/haproxy/', '');
      requests.push(`${req.method} ${path}`);
      if (path === 'transactions' && url.searchParams.get('version') !== '7') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Version mismatch' }));
        return;
      }
      const data: Record<string, unknown> = {
        'configuration/version': 7,
        transactions: { id: 'tx' },
        'configuration/frontends': frontends,
        'configuration/frontends/web/backend_switching_rules': rules,
        'configuration/frontends/web/http_request_rules': httpRules,
      };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data[path] ?? []));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    client = new DataplaneV3Client({ baseUrl: `http://127.0.0.1:${port}`, authType: 'none' });
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('keeps the listener and its other routes when a shared default is deleted', async () => {
    rules.push({ name: 'alpha', cond: 'if', cond_test: 'alpha_path' });
    await expect(service.deleteReverseProxy(client, route)).rejects.toMatchObject({ status: 409 });
    expect(requests).not.toContain('DELETE configuration/frontends/web');
    expect(requests).toContain('DELETE transactions/tx');
  });

  it('keeps HTTP listeners that also serve their own endpoints', async () => {
    httpRules.push({ type: 'return' });
    await expect(service.deleteReverseProxy(client, route)).rejects.toMatchObject({ status: 409 });
    expect(requests).not.toContain('DELETE configuration/frontends/web');
  });

  it('can still delete a standalone listener and its private backend', async () => {
    await service.deleteReverseProxy(client, route);
    expect(requests).toContain('DELETE configuration/frontends/web');
    expect(requests).toContain('DELETE configuration/backends/main');
    expect(requests).toContain('PUT transactions/tx');
  });

  const original = {
    connectionId: 1,
    kind: 'routing_rule',
    frontendName: 'web',
    backendName: 'alpha',
    configVersion: 7,
    ruleIndex: 0,
    ruleCond: 'if',
    ruleCondTest: 'alpha_path',
  } as const;

  it('refuses to delete the new occupant of a stale index', async () => {
    rules.push(
      { name: 'beta', cond: 'if', cond_test: 'beta_path' },
      { name: 'alpha', cond: 'if', cond_test: 'alpha_path' },
    );
    await expect(service.deleteReverseProxy(client, original)).rejects.toMatchObject({ status: 409 });
    expect(requests).not.toContain('PUT configuration/frontends/web/backend_switching_rules');
  });

  it('checks the original condition before staging an edit, even when two rules use the same backend', async () => {
    rules.push({ name: 'alpha', cond: 'unless', cond_test: 'alpha_path' });
    await expect(
      service.upsertReverseProxy(client, {
        ...original,
        isEdit: true,
        mode: 'http',
        pathBegMatch: '/changed',
        targets: [{ address: 'app1', port: 13000 }],
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(requests.some((r) => /^(POST|PUT|DELETE) configuration/.test(r))).toBe(false);
  });

  it('uses the version observed by the operator instead of reading the latest on submit', async () => {
    rules.push({ name: 'alpha', cond: 'if', cond_test: 'alpha_path' });
    await expect(service.deleteReverseProxy(client, { ...original, configVersion: 6 })).rejects.toMatchObject({
      status: 409,
    });
    await service.deleteReverseProxy(client, original);
    expect(requests.filter((r) => r === 'PUT transactions/tx')).toHaveLength(1);
  });

  it('allows attaching a backend when editing an empty dedicated_port frontend and still guards conflicts', async () => {
    frontends = [{ name: 'empty_fe', mode: 'http' }];
    await service.upsertReverseProxy(client, {
      connectionId: 1,
      isEdit: true,
      kind: 'dedicated_port',
      frontendName: 'empty_fe',
      backendName: '',
      proxySlug: 'empty_fe',
      mode: 'http',
      inboundPort: 8081,
      configVersion: 7,
      targets: [{ address: 'app1', port: 13000 }],
    });
    expect(requests).toContain('POST configuration/backends');
    expect(requests).toContain('PUT configuration/frontends/empty_fe');
    expect(requests).toContain('PUT transactions/tx');

    // If another operator concurrently attached a backend while input.backendName was empty, reject with 409.
    requests = [];
    frontends = [{ name: 'empty_fe', mode: 'http', default_backend: 'be_other' }];
    await expect(
      service.upsertReverseProxy(client, {
        connectionId: 1,
        isEdit: true,
        kind: 'dedicated_port',
        frontendName: 'empty_fe',
        backendName: '',
        proxySlug: 'empty_fe',
        mode: 'http',
        inboundPort: 8081,
        configVersion: 7,
        targets: [{ address: 'app1', port: 13000 }],
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
