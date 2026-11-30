// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMockServer, type MockServer } from '@nocobase/test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalJWKSet, jwtVerify } from 'jose';
import inject from 'light-my-request';
import PluginProvider from '../plugin';
import PluginManager from '../../../../plugin-idp-oidc-client-manager/src/server/plugin';
import BuiltinProvider from '../../../../@nocobase/plugin-idp-oauth/src/server/plugin';
import { OidcProviderService } from '../service';
import { createAdapter } from '../adapter';

let app: MockServer;
let service: OidcProviderService;
let userId: string;
let loginToken: string;
const origin = 'http://localhost';
const issuer = `${origin}/api/oidc`;
const callback = 'https://rp.example.test/callback';
const logoutCallback = 'https://rp.example.test/logged-out';
type Tokens = { access_token: string; id_token: string; refresh_token: string };
const cookies = new Map<string, string>();

async function request(path: string, body?: Record<string, string>, headers: Record<string, string> = {}) {
  const response = await inject(app.callback(), {
    method: body ? 'POST' : 'GET',
    url: path.startsWith('http') ? new URL(path).pathname + new URL(path).search : path,
    headers: {
      host: 'localhost',
      cookie: [...cookies.values()].join('; '),
      ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...headers,
    },
    ...(body ? { payload: new URLSearchParams(body).toString() } : {}),
  });
  const setCookies = response.headers['set-cookie'];
  for (const cookie of typeof setCookies === 'string' ? [setCookies] : setCookies || []) {
    const value = cookie.split(';')[0];
    cookies.set(value.split('=')[0], value);
  }
  return response;
}

async function register(method: 'none' | 'client_secret_basic' | 'client_secret_post' = 'none') {
  const clientId = `test-${randomBytes(8).toString('hex')}`;
  const secret = randomBytes(32).toString('base64url');
  const client = await app.db.getRepository('oidcClients').create({
    values: {
      name: 'Integration client',
      clientId,
      provider: 'custom',
      clientType: method === 'none' ? 'public' : 'confidential',
      tokenEndpointAuthMethod: method,
      clientSecret: method === 'none' ? null : service.sealClientSecret(secret, clientId),
      redirectUris: [callback],
      postLogoutRedirectUris: [logoutCallback],
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      enabled: true,
    },
  });
  const tokenRequest = (body: Record<string, string>, overrideSecret = secret) =>
    request(
      '/api/oidc/token',
      {
        client_id: clientId,
        ...body,
        ...(method === 'client_secret_post' ? { client_secret: overrideSecret } : {}),
      },
      method === 'client_secret_basic'
        ? { authorization: `Basic ${Buffer.from(`${clientId}:${overrideSecret}`).toString('base64')}` }
        : {},
    );
  return { client, clientId, secret, tokenRequest };
}

async function authorize(clientId: string, extra: Record<string, string> = {}) {
  const verifier = randomBytes(48).toString('base64url');
  let response = await request(
    '/api/oidc/authorize?' +
      new URLSearchParams({
        client_id: clientId,
        redirect_uri: callback,
        response_type: 'code',
        scope: 'openid profile email offline_access',
        state: 'test-state',
        nonce: 'test-nonce',
        prompt: 'consent',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        ...extra,
      }),
  );
  for (let i = 0; i < 8; i++) {
    expect(response.statusCode, response.payload).toBe(303 === response.statusCode ? 303 : 302);
    const location = String(response.headers.location);
    if (location.startsWith(callback)) return { verifier, url: new URL(location) };
    if (location.includes('/interaction/')) {
      const details = await request(location, undefined, { 'x-oidc-interaction': '1' });
      expect(details.statusCode, details.payload).toBe(200);
      const action = details.json<{ prompt: string }>().prompt;
      const result = await request(
        location,
        { action },
        { 'x-oidc-interaction': '1', origin, authorization: `Bearer ${loginToken}` },
      );
      expect(result.statusCode, result.payload).toBe(200);
      const redirect = result.json<{ redirectTo: string }>().redirectTo;
      expect(redirect, result.payload).toBeTruthy();
      response = await request(redirect);
    } else response = await request(location);
  }
  throw new Error('Authorization did not complete');
}

beforeAll(async () => {
  vi.stubEnv('APP_PUBLIC_ORIGIN', origin);
  vi.stubEnv('OIDC_PROVIDER_ISSUER', '');
  vi.stubEnv('STORAGE_PATH', mkdtempSync(join(tmpdir(), 'nocobase-oidc-test-')));
  app = await createMockServer({
    name: 'main',
    database: { dialect: 'sqlite', storage: ':memory:', tablePrefix: 'custom_oidc_test_' },
    registerActions: true,
    resourcer: { prefix: '/api' },
    acl: true,
    plugins: [
      'acl',
      'error-handler',
      'field-sort',
      'users',
      'ui-schema-storage',
      'data-source-main',
      'auth',
      'data-source-manager',
      'collection-tree',
      'system-settings',
      [BuiltinProvider, { name: 'idp-oauth', packageName: '@nocobase/plugin-idp-oauth' }],
      [PluginProvider, { name: 'plugin-idp-oidc-provider', packageName: 'plugin-idp-oidc-provider' }],
      [PluginManager, { name: 'plugin-idp-oidc-client-manager', packageName: 'plugin-idp-oidc-client-manager' }],
    ],
  });
  service = app.pm.get(PluginProvider).service;
  const user = await app.db
    .getRepository('users')
    .create({ values: { username: 'oidc-test', nickname: 'OIDC Tester', email: 'not-verified@example.test' } });
  userId = String(user.id);
  const info = await app.authManager.tokenController.add({ userId: user.id });
  loginToken = app.authManager.jwt.sign(
    { userId: user.id, temp: true, signInTime: info.signInTime },
    { jwtid: info.jti, expiresIn: '1h' },
  );
});

afterAll(async () => {
  await app?.destroy();
  vi.unstubAllEnvs();
});

describe('Custom OIDC provider through NocoBase HTTP middleware and database', () => {
  it('coexists with the built-in issuer and keeps client resolvers separate', async () => {
    const existing = await app.db.getRepository('oidcClients').create({
      values: {
        name: 'Existing public client',
        clientId: 'existing-client',
        clientType: 'public',
        tokenEndpointAuthMethod: 'none',
        redirectUris: [callback],
        postLogoutRedirectUris: [],
        scopes: ['openid'],
        enabled: true,
      },
    });
    expect(existing.get('provider')).toBe('builtin');
    expect(await service.resolveClient('existing-client')).toBeUndefined();
    const builtIn = await request('/api/.well-known/openid-configuration');
    expect(builtIn.statusCode, builtIn.payload).toBe(200);
    expect(builtIn.json().issuer).toBe(`${origin}/api`);
    const custom = await request('/api/oidc/.well-known/openid-configuration');
    expect(custom.statusCode, custom.payload).toBe(200);
    expect(custom.json().issuer).toBe(issuer);
  });
  it('publishes mounted endpoints, persistent keys and no public registration', async () => {
    const response = await request('/api/oidc/.well-known/openid-configuration');
    expect(response.statusCode, response.payload).toBe(200);
    expect(response.json()).toMatchObject({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`,
      end_session_endpoint: `${issuer}/logout`,
      introspection_endpoint: `${issuer}/introspect`,
    });
    expect(response.json()).not.toHaveProperty('registration_endpoint');
    const second = new OidcProviderService(app);
    expect(await second.signingKeys()).toEqual(await service.signingKeys());
    const stored = await service.repository.findOne({ filter: { model: 'SigningKeys' } });
    expect(String(stored.get('payload'))).not.toContain('"d"');
    expect((await request('/api/oidcProviderStates:list')).statusCode).not.toBe(200);
    expect((await request('/api/oidcClientManager:list')).statusCode).not.toBe(200);
  });

  it.each(['none', 'client_secret_basic', 'client_secret_post'] as const)(
    'supports %s, UserInfo, refresh rotation and replay rejection',
    async (method) => {
      cookies.clear();
      const client = await register(method);
      const authorization = await authorize(client.clientId);
      expect(authorization.url.searchParams.get('state')).toBe('test-state');
      const exchange = await client.tokenRequest({
        grant_type: 'authorization_code',
        code: authorization.url.searchParams.get('code'),
        redirect_uri: callback,
        code_verifier: authorization.verifier,
      });
      expect(exchange.statusCode, exchange.payload).toBe(200);
      const tokens = exchange.json<Tokens>();
      expect(tokens.refresh_token).toBeTruthy();
      const keys = (await request('/api/oidc/jwks')).json();
      const { payload } = await jwtVerify(tokens.id_token, createLocalJWKSet(keys), {
        issuer,
        audience: client.clientId,
      });
      expect(payload).toMatchObject({ sub: userId, nonce: 'test-nonce' });
      const userinfo = await request('/api/oidc/userinfo', undefined, {
        authorization: `Bearer ${tokens.access_token}`,
      });
      expect(userinfo.statusCode, userinfo.payload).toBe(200);
      expect(userinfo.json()).toMatchObject({ sub: userId, email: 'not-verified@example.test', email_verified: false });
      expect(
        (await request('/api/oidc/userinfo', undefined, { authorization: `Bearer ${tokens.id_token}` })).statusCode,
      ).toBe(401);
      const refresh = await client.tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
      expect(refresh.statusCode, refresh.payload).toBe(200);
      expect(refresh.json<Tokens>().refresh_token).not.toBe(tokens.refresh_token);
      const replay = await client.tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
      expect(replay.statusCode).toBe(400);
      expect(replay.json().error).toBe('invalid_grant');
      expect(
        (
          await client.tokenRequest({
            grant_type: 'refresh_token',
            refresh_token: refresh.json<Tokens>().refresh_token,
          })
        ).statusCode,
      ).toBe(400);
    },
  );

  it('rejects wrong PKCE, client secrets, redirect URI and code reuse', async () => {
    cookies.clear();
    const client = await register('client_secret_basic');
    const { verifier, url } = await authorize(client.clientId);
    const body = {
      grant_type: 'authorization_code',
      code: url.searchParams.get('code'),
      redirect_uri: callback,
      code_verifier: verifier,
    };
    expect((await client.tokenRequest(body, 'incorrect')).statusCode).toBe(401);
    expect((await client.tokenRequest({ ...body, redirect_uri: 'https://attacker.example/cb' })).statusCode).toBe(400);
    expect(
      (await client.tokenRequest({ ...body, code_verifier: randomBytes(48).toString('base64url') })).statusCode,
    ).toBe(400);
    const valid = await authorize(client.clientId);
    const validBody = { ...body, code: valid.url.searchParams.get('code'), code_verifier: valid.verifier };
    expect((await client.tokenRequest(validBody)).statusCode).toBe(200);
    expect((await client.tokenRequest(validBody)).statusCode).toBe(400);
  });

  it('restricts browser token access to the public client callback origin', async () => {
    cookies.clear();
    const client = await register();
    const { verifier, url } = await authorize(client.clientId);
    const body = {
      grant_type: 'authorization_code',
      client_id: client.clientId,
      code: url.searchParams.get('code'),
      redirect_uri: callback,
      code_verifier: verifier,
    };
    const denied = await request('/api/oidc/token', body, { origin: 'https://attacker.example' });
    expect(denied.statusCode).toBe(400);
    const allowed = await request('/api/oidc/token', body, { origin: new URL(callback).origin });
    expect(allowed.statusCode, allowed.payload).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe(new URL(callback).origin);
  });

  it('restricts introspection to the owning confidential client and revokes on NocoBase sign-out', async () => {
    cookies.clear();
    const client = await register('client_secret_basic');
    const { verifier, url } = await authorize(client.clientId);
    const tokens = (
      await client.tokenRequest({
        grant_type: 'authorization_code',
        code: url.searchParams.get('code'),
        redirect_uri: callback,
        code_verifier: verifier,
      })
    ).json<Tokens>();
    const auth = (id: string, secret: string) => ({
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
    });
    const result = await request(
      '/api/oidc/introspect',
      { token: tokens.access_token },
      auth(client.clientId, client.secret),
    );
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ active: true, sub: userId, client_id: client.clientId });
    const other = await register('client_secret_basic');
    const forbidden = await request(
      '/api/oidc/introspect',
      { token: tokens.access_token },
      auth(other.clientId, other.secret),
    );
    expect(forbidden.json()).toEqual({ active: false });
    const signout = await request(
      '/api/auth:signOut',
      {},
      { authorization: `Bearer ${loginToken}`, 'x-authenticator': 'basic' },
    );
    expect(signout.statusCode, signout.payload).toBe(200);
    expect(
      (await request('/api/oidc/userinfo', undefined, { authorization: `Bearer ${tokens.access_token}` })).statusCode,
    ).toBe(401);
    expect(
      (await client.tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).statusCode,
    ).toBe(400);
    const currentUser = await app.db.getRepository('users').findOne({ filterByTk: userId });
    const info = await app.authManager.tokenController.add({ userId: currentUser.id });
    loginToken = app.authManager.jwt.sign(
      { userId: currentUser.id, temp: true, signInTime: info.signInTime },
      { jwtid: info.jti, expiresIn: '1h' },
    );
  });

  it('revokes the grant family when refresh requests race with the same token', async () => {
    cookies.clear();
    const client = await register();
    const { verifier, url } = await authorize(client.clientId);
    const tokens = (
      await client.tokenRequest({
        grant_type: 'authorization_code',
        code: url.searchParams.get('code'),
        redirect_uri: callback,
        code_verifier: verifier,
      })
    ).json<Tokens>();
    const body = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
    const responses = await Promise.all([client.tokenRequest(body), client.tokenRequest(body)]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 400]);
    const winner = responses.find((response) => response.statusCode === 200).json<Tokens>();
    expect(
      (await client.tokenRequest({ grant_type: 'refresh_token', refresh_token: winner.refresh_token })).statusCode,
    ).toBe(400);
  });

  it('atomically consumes database grants and rejects expired states', async () => {
    const Adapter = createAdapter(service.repository, service.secretBox, (id) => service.resolveClient(id), Error);
    const adapter = new Adapter('AuthorizationCode');
    await adapter.upsert('concurrent-code', { accountId: userId }, 60);
    const results = await Promise.allSettled([adapter.consume('concurrent-code'), adapter.consume('concurrent-code')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect((await adapter.find('concurrent-code')).consumed).toBeTruthy();
    await adapter.upsert('expired-code', { accountId: userId }, -1);
    expect(await adapter.find('expired-code')).toBeUndefined();
    await expect(adapter.consume('expired-code')).rejects.toThrow();
  });

  it('performs RP-initiated logout, validates callbacks and ends the OP session', async () => {
    cookies.clear();
    const client = await register();
    const { verifier, url } = await authorize(client.clientId);
    const tokens = (
      await client.tokenRequest({
        grant_type: 'authorization_code',
        code: url.searchParams.get('code'),
        redirect_uri: callback,
        code_verifier: verifier,
      })
    ).json<Tokens>();
    const invalid = await request(
      '/api/oidc/logout?' +
        new URLSearchParams({
          id_token_hint: tokens.id_token,
          post_logout_redirect_uri: 'https://attacker.example/logout',
        }),
    );
    expect(invalid.statusCode).toBe(400);
    let logout = await request(
      '/api/oidc/logout?' +
        new URLSearchParams({
          id_token_hint: tokens.id_token,
          post_logout_redirect_uri: logoutCallback,
          state: 'logout-state',
        }),
    );
    if (logout.statusCode === 200) {
      const action = logout.payload.match(/action="([^"]+)"/)?.[1];
      const xsrf = logout.payload.match(/name="xsrf" value="([^"]+)"/)?.[1];
      expect(action, logout.payload).toBeTruthy();
      expect(xsrf, logout.payload).toBeTruthy();
      logout = await request(action, { xsrf, logout: 'yes' });
    }
    expect([302, 303]).toContain(logout.statusCode);
    expect(String(logout.headers.location)).toBe(`${logoutCallback}?state=logout-state`);
    const silent = await authorize(client.clientId, { prompt: 'none', scope: 'openid profile email' });
    expect(silent.url.searchParams.get('error')).toBe('login_required');
    // Offline access deliberately survives an OP browser logout; revoke it separately.
    const offline = await client.tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
    expect(offline.statusCode).toBe(200);
    const revoked = await request('/api/oidc/revoke', {
      client_id: client.clientId,
      token: offline.json<Tokens>().refresh_token,
    });
    expect(revoked.statusCode).toBe(200);
    expect(
      (await client.tokenRequest({ grant_type: 'refresh_token', refresh_token: offline.json<Tokens>().refresh_token }))
        .statusCode,
    ).toBe(400);
  });

  it('rejects cross-origin interaction writes and honors cancellation', async () => {
    cookies.clear();
    const client = await register();
    const auth = await request(
      '/api/oidc/authorize?' +
        new URLSearchParams({
          client_id: client.clientId,
          redirect_uri: callback,
          response_type: 'code',
          scope: 'openid',
          state: 'cancel-state',
          code_challenge: 'a'.repeat(43),
          code_challenge_method: 'S256',
        }),
    );
    const location = String(auth.headers.location);
    expect(
      (await request(location, { action: 'cancel' }, { origin: 'https://attacker.example', 'x-oidc-interaction': '1' }))
        .statusCode,
    ).toBe(403);
    const cancel = await request(location, { action: 'cancel' }, { origin, 'x-oidc-interaction': '1' });
    expect(cancel.statusCode).toBe(200);
    const returned = await request(cancel.json<{ redirectTo: string }>().redirectTo);
    expect(new URL(String(returned.headers.location)).searchParams.get('error')).toBe('access_denied');
  });

  it('requires a fresh NocoBase authentication for prompt=login', async () => {
    cookies.clear();
    const client = await register();
    const auth = await request(
      '/api/oidc/authorize?' +
        new URLSearchParams({
          client_id: client.clientId,
          redirect_uri: callback,
          response_type: 'code',
          scope: 'openid',
          prompt: 'login',
          code_challenge: 'a'.repeat(43),
          code_challenge_method: 'S256',
        }),
    );
    const currentUser = await app.db.getRepository('users').findOne({ filterByTk: userId });
    const tokenInfo = await app.authManager.tokenController.add({ userId: currentUser.id });
    const staleToken = app.authManager.jwt.sign(
      { userId, temp: true, signInTime: Date.now() - 60000 },
      { jwtid: tokenInfo.jti, expiresIn: '1h' },
    );
    const result = await request(
      String(auth.headers.location),
      { action: 'login' },
      { origin, 'x-oidc-interaction': '1', authorization: `Bearer ${staleToken}` },
    );
    expect(result.json()).toEqual({ prompt: 'login', reauthenticate: true });
  });

  it('manages confidential clients without returning stored secrets and invalidates a rotated secret', async () => {
    await app.db.getRepository('roles').create({
      values: { name: 'oidc-manager', title: 'OIDC manager', snippets: ['pm.plugin-idp-oidc-client-manager.admin'] },
    });
    const administrator = await app.db
      .getRepository('users')
      .create({ values: { username: 'client-manager', roles: ['oidc-manager'] } });
    app.acl.getRole('oidc-manager').snippets.add('pm.plugin-idp-oidc-client-manager.admin');
    const admin = await app.agent().login(administrator, 'oidc-manager');
    const input = {
      provider: 'custom',
      name: 'Managed confidential',
      clientId: 'managed-confidential',
      clientType: 'confidential',
      tokenEndpointAuthMethod: 'client_secret_basic',
      redirectUris: [callback],
      scopes: ['openid', 'email', 'offline_access'],
    };
    const created = await admin.post('/api/oidcClientManager:create').send(input);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const record = created.body.data as { id: string; clientSecret: string };
    expect(record.clientSecret).toBeTruthy();
    const stored = await app.db.getRepository('oidcClients').findOne({ filterByTk: record.id });
    expect(stored.get('clientSecret')).not.toBe(record.clientSecret);
    const list = await admin.get('/api/oidcClientManager:list');
    expect(JSON.stringify(list.body)).not.toContain(record.clientSecret);
    const rotated = await admin.post(`/api/oidcClientManager:resetSecret/${record.id}`);
    expect(rotated.status).toBe(200);
    const newSecret = rotated.body.data.clientSecret as string;
    expect(newSecret).not.toBe(record.clientSecret);
    const provider = await service.ensureProviderForContext({ origin });
    expect((await provider.Client.find(input.clientId)).clientSecret).toBe(newSecret);
    cookies.clear();
    const authorization = await authorize(input.clientId, { scope: 'openid email offline_access' });
    const exchangeBody = {
      grant_type: 'authorization_code',
      client_id: input.clientId,
      code: authorization.url.searchParams.get('code'),
      redirect_uri: callback,
      code_verifier: authorization.verifier,
    };
    const basic = (secret: string) => ({
      authorization: `Basic ${Buffer.from(`${input.clientId}:${secret}`).toString('base64')}`,
    });
    expect((await request('/api/oidc/token', exchangeBody, basic(record.clientSecret))).statusCode).toBe(401);
    const tokens = await request('/api/oidc/token', exchangeBody, basic(newSecret));
    expect(tokens.statusCode, tokens.payload).toBe(200);
    const disabled = await admin.post(`/api/oidcClientManager:update/${record.id}`).send({ ...input, enabled: false });
    expect(disabled.status).toBe(200);
    expect(
      (
        await request('/api/oidc/userinfo', undefined, {
          authorization: `Bearer ${tokens.json<Tokens>().access_token}`,
        })
      ).statusCode,
    ).toBe(401);
  });
});
