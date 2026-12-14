/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import Koa from 'koa';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { moneyHttp } from '../http';
import { oidcClient, returnPath } from '../oidc';
import { MoneyStore } from '../store';
import { ExpenseService } from '../expenses';

const origin = 'https://test.example';
const issuer = 'https://idp.example';
const settings = { origin, issuer, clientId: 'test-client', secret: 'test-secret' };

describe('return after OIDC', () => {
  it('keeps internal frontend paths and rejects ambiguous or external redirects', () => {
    expect(returnPath('/s/group?tab=pay', origin)).toBe('/s/group?tab=pay');
    for (const path of [
      'https://outside.example',
      '//outside.example',
      '/a/..//outside.example',
      '/api/v1/me',
      '/\\outside.example',
    ]) {
      expect(returnPath(path, origin)).toBe('/');
    }
  });
});

const databaseUrl = process.env.RPA_MONEY_TEST_DB_URL;
describe.skipIf(!databaseUrl)('session API across two nodes using a disposable PostgreSQL 16 database', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const secondPool = new Pool({ connectionString: databaseUrl });
  const book = randomUUID();
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const accountId = BigInt('0x' + book.replace(/-/g, '').slice(0, 15)).toString();
  let hasRpaMoneyRole = false;
  let passwordChangedAt = 0;
  const paths = new Map<string, URL>();
  const service = (db: Pool) => {
    const store = new MoneyStore(db);
    const app = new Koa();
    app.use(async (ctx, next) => {
      await next();
      if (ctx.body && !ctx.withoutDataWrapping) ctx.body = { data: ctx.body };
    });
    app.use(
      moneyHttp(
        () => ({
          ...settings,
          expenses: new ExpenseService(db),
          store,
          oidc: oidcClient(settings, store),
          account: async (id) =>
            id === accountId && hasRpaMoneyRole ? { name: 'Test member', passwordChangedAt } : undefined,
        }),
        (key) => key,
      ),
    );
    return request(app.callback());
  };

  beforeAll(async () => {
    // Only run with a deliberately provisioned fixture database. Never connect to the configured runtime database.
    const marker = await pool.query("SELECT to_regclass('public.rpa_money_disposable_test') AS fixture");
    if (!marker.rows[0].fixture) throw new Error('Missing disposable test marker');
    await pool.query("INSERT INTO money.ledgers(id,name) VALUES ($1,'Test ledger')", [book]);
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.origin !== issuer) throw new Error('Unexpected outbound call');
      if (url.pathname.includes('.well-known'))
        return Response.json({
          issuer,
          authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token',
          jwks_uri: issuer + '/jwks',
          id_token_signing_alg_values_supported: ['RS256'],
        });
      if (url.pathname === '/jwks')
        return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test' }] });
      if (url.pathname !== '/token') throw new Error('Unknown endpoint');
      const body = new URLSearchParams(String(init.body));
      const auth = paths.get(body.get('code') || '');
      if (!auth) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      expect(new Headers(init.headers).get('authorization')).toMatch(/^Basic /);
      expect(
        createHash('sha256')
          .update(body.get('code_verifier') || '')
          .digest('base64url'),
      ).toBe(auth.searchParams.get('code_challenge'));
      expect(body.get('redirect_uri')).toBe(origin + '/api/v1/auth/oidc/callback');
      const now = Math.floor(Date.now() / 1000);
      const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');
      const unsigned =
        encode({ kid: 'test', alg: 'RS256' }) +
        '.' +
        encode({
          iss: issuer,
          aud: settings.clientId,
          sub: accountId,
          iat: now,
          exp: now + 60,
          nonce: auth.searchParams.get('nonce'),
        });
      const signature = sign('RSA-SHA256', new TextEncoder().encode(unsigned), privateKey).toString('base64url');
      return Response.json({ access_token: 'fixture', token_type: 'Bearer', id_token: unsigned + '.' + signature });
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await pool.end();
    await secondPool.end();
  });

  it('consumes a browser-bound code once, reads live membership on either node and revokes the session', async () => {
    const node1 = service(pool);
    const node2 = service(secondPool);
    const tls = { 'X-Forwarded-Proto': 'https' };
    await node1.get('/api/v1/health/live').expect(404);
    const cookies = (response: { headers: Record<string, unknown> }, name: string) => {
      const value = (response.headers['set-cookie'] as string[]).find((item) => item.startsWith(name + '='));
      if (!value) throw new Error('Missing expected cookie: ' + name);
      return value.split(';')[0];
    };
    const beginLogin = async (code: string) => {
      const start = await node1.get('/api/rpa-money/v1/auth/oidc/start?returnTo=/expenses').set(tls).expect(303);
      const authorize = new URL(start.headers.location);
      paths.set(code, authorize);
      expect(start.headers['set-cookie'][0]).toMatch(/; Secure/i);
      expect(start.headers['set-cookie'][0]).toMatch(/; HttpOnly/i);
      return {
        flow: cookies(start, '__Host-rpa_flow'),
        url:
          '/api/rpa-money/v1/auth/oidc/callback?' +
          new URLSearchParams({ code, state: authorize.searchParams.get('state') }),
      };
    };
    const denied = await beginLogin('without-role');
    const rejected = await node2.get(denied.url).set(tls).set('Cookie', denied.flow).expect(401);
    expect(rejected.headers['set-cookie']).toEqual([expect.stringMatching(/^__Host-rpa_flow=/)]);
    hasRpaMoneyRole = true;
    const { url, flow } = await beginLogin('with-role');
    await node2.get(url).set(tls).expect(401);
    const callback = await node2.get(url).set(tls).set('Cookie', flow).expect(303);
    expect(callback.headers.location).toBe(origin + '/expenses');
    const token = cookies(callback, '__Host-rpa_session');
    await node1.get(url).set(tls).set('Cookie', flow).expect(401);
    const me = await node1.get('/api/rpa-money/v1/me').set(tls).set('Cookie', token).expect(200);
    expect(me.body.memberships).toEqual([]);
    await pool.query(
      "INSERT INTO money.memberships(ledger_id,person_id,role,status) VALUES ($1,$2,'member','active')",
      [book, me.body.userId],
    );
    expect((await node2.get('/api/rpa-money/v1/me').set(tls).set('Cookie', token)).body.memberships[0].status).toBe(
      'active',
    );
    await pool.query("UPDATE money.memberships SET status='disabled' WHERE ledger_id=$1", [book]);
    expect((await node1.get('/api/rpa-money/v1/me').set(tls).set('Cookie', token)).body.memberships[0].status).toBe(
      'disabled',
    );
    const csrf = (await node1.get('/api/rpa-money/v1/auth/csrf').set(tls).set('Cookie', token).expect(200)).body.token;
    await node2.post('/api/rpa-money/v1/auth/logout').set(tls).set('Cookie', token).set('Origin', origin).expect(403);
    await node2
      .post('/api/rpa-money/v1/auth/logout')
      .set(tls)
      .set('Cookie', token)
      .set('Origin', 'https://other.example')
      .set('X-CSRF-Token', csrf)
      .expect(403);
    await node2
      .post('/api/rpa-money/v1/auth/logout')
      .set(tls)
      .set('Cookie', token)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .expect(204);
    await node1.get('/api/rpa-money/v1/me').set(tls).set('Cookie', token).expect(401);

    const store = new MoneyStore(pool);
    const removed = await store.login(accountId, 'Test member', issuer);
    hasRpaMoneyRole = false;
    await node2
      .get('/api/rpa-money/v1/me')
      .set(tls)
      .set('Cookie', '__Host-rpa_session=' + removed)
      .expect(401);
    expect(await store.session(removed, issuer)).toBeUndefined();
    hasRpaMoneyRole = true;

    const next = await store.login(accountId, 'Test member', issuer);
    passwordChangedAt = Date.now() + 1000;
    await node2
      .get('/api/rpa-money/v1/me')
      .set(tls)
      .set('Cookie', '__Host-rpa_session=' + next)
      .expect(401);
    expect(await store.session(next, issuer)).toBeUndefined();
  });
});
