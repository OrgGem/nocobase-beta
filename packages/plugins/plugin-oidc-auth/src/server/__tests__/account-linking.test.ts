// SPDX-License-Identifier: Apache-2.0

import type { AuthConfig } from '@nocobase/auth';
import type { AuthModel } from '@nocobase/plugin-auth';
import { createMockServer, type MockServer } from '@nocobase/test';
import { authorizationCodeGrant, fetchUserInfo } from 'openid-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authType } from '../../constants';
import { OIDCAuth } from '../oidc-auth';

vi.mock('openid-client', () => ({
  discovery: async () => ({ serverMetadata: () => ({ userinfo_endpoint: 'https://idp.example/userinfo' }) }),
  None: vi.fn(),
  enableNonRepudiationChecks: vi.fn(),
  authorizationCodeGrant: vi.fn(),
  fetchUserInfo: vi.fn(),
}));

describe('OIDC login with a local account', () => {
  let app: MockServer;
  let authenticator: AuthModel;
  const issuer = 'https://idp.example';
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  beforeAll(async () => {
    app = await createMockServer({ plugins: ['field-sort', 'auth', 'users'] });
    authenticator = (await app.db.getRepository('authenticators').create({
      values: { name: 'company', authType, enabled: true },
    })) as AuthModel;
  }, 60000);

  afterAll(async () => {
    await app?.destroy();
  });

  function manualUser(email: string, username?: string) {
    return app.db.getRepository('users').create({ values: { email, username, nickname: 'Local profile' } });
  }

  function links() {
    return app.db.getModel('usersAuthenticators');
  }

  function login(
    sub: string,
    email: string | undefined,
    {
      verified = true,
      oidc = {},
      autoSignup = false,
      userInfo = {},
    }: {
      verified?: unknown;
      oidc?: Record<string, unknown>;
      autoSignup?: boolean;
      userInfo?: Record<string, unknown>;
    } = {},
  ) {
    const claims = {
      iss: issuer,
      sub,
      email,
      email_verified: verified,
      preferred_username: 'remote' + sub,
      name: 'Remote',
    };
    vi.mocked(authorizationCodeGrant).mockResolvedValueOnce({
      claims: () => claims,
      access_token: 'example-token',
    } as unknown as Awaited<ReturnType<typeof authorizationCodeGrant>>);
    if (oidc.providerProfile !== 'nocobase') {
      vi.mocked(fetchUserInfo).mockResolvedValueOnce({ sub, ...userInfo } as Awaited<ReturnType<typeof fetchUserInfo>>);
    }
    const ctx = {
      db: app.db,
      app,
      logger,
      action: { params: {} },
      state: { oidcTransaction: { redirectUri: 'https://app.example/api/oidc:redirect' } },
      t: (message: string) => message,
    } as unknown as AuthConfig['ctx'];
    return new OIDCAuth({
      ctx,
      authenticator,
      options: {
        public: { autoSignup },
        oidc: {
          issuer,
          clientId: 'client',
          tokenEndpointAuthMethod: 'none',
          redirectUri: 'https://app.example/api/oidc:redirect',
          userBindField: 'email',
          bindExistingUserByEmail: true,
          ...oidc,
        },
      },
    }).validate();
  }

  it('restores a missing link with signup off and preserves the local account', async () => {
    const user = await manualUser('Local.User@Example.test', 'localuser');
    const result = await login('returning', '  LOCAL.user@example.TEST ', {
      oidc: { trustedEmailDomains: ['example.test'] },
    });
    expect(result.id).toEqual(user.id);
    expect((await user.reload()).get()).toMatchObject({
      username: 'localuser',
      email: 'Local.User@Example.test',
      nickname: 'Local profile',
    });
    const where = { authenticator: 'company', userId: user.id, uuid: issuer + '|returning' };
    expect(await links().count({ where })).toBe(1);
    expect((await login('returning', undefined, { verified: false })).id).toEqual(user.id);
    expect(await links().count({ where })).toBe(1);
  });

  it('restores a removed link using a verified address supplied only in UserInfo', async () => {
    const email = 'back@example.test';
    const user = await manualUser(email);
    const where = { userId: user.id, authenticator: 'company', uuid: issuer + '|back' };
    await authenticator.addUser(user.id, { through: { uuid: where.uuid } });
    expect(await links().destroy({ where })).toBe(1);
    const restored = await login('back', undefined, {
      verified: false,
      userInfo: { email, email_verified: true },
      oidc: { requireVerifiedEmail: true },
    });
    expect(restored.id).toEqual(user.id);
    expect(await links().count({ where })).toBe(1);
  });

  it('keeps the account accessible when a different user owns the provider username', async () => {
    const email = 'manual@example.test';
    const user = await manualUser(email, 'localname');
    await manualUser('someone@example.test', 'remotemanual');
    expect((await login('manual', email)).id).toEqual(user.id);
    expect((await login('manual', email)).id).toEqual(user.id);
    expect((await user.reload()).get('username')).toBe('localname');
  });

  it('matches spaces in stored email and accepts the same verified address from UserInfo', async () => {
    const user = await manualUser('  Stored@Example.test ');
    expect((await login('spaces', 'stored@example.test', { userInfo: { email: 'Stored@Example.test' } })).id).toBe(
      user.id,
    );
  });

  it('does not let field mapping substitute an address for the verified claim', async () => {
    const user = await manualUser('mapped@example.test');
    const oidc = { fieldMap: [{ source: 'alternate', target: 'email' }] };
    const userInfo = { alternate: 'mapped@example.test' };
    await expect(login('missing', undefined, { oidc, userInfo })).rejects.toThrow(/email claim/i);
    await expect(login('unknown', 'other@example.test', { oidc, userInfo })).rejects.toThrow(/signup is disabled/i);
    expect(await links().count({ where: { userId: user.id } })).toBe(0);
  });

  it('never applies verification to a different UserInfo address', async () => {
    const user = await manualUser('overridden@example.test');
    await expect(
      login('override', 'token@example.test', {
        userInfo: { email: 'overridden@example.test' },
      }),
    ).rejects.toThrow(/did not verify/);
    expect(await links().count({ where: { userId: user.id } })).toBe(0);
  });

  it('fails closed on duplicate normalized addresses, even if one matches exactly', async () => {
    await manualUser('ambiguous@example.test');
    await manualUser(' AMBIGUOUS@example.test');
    await expect(login('ambiguous', 'ambiguous@example.test', { autoSignup: true })).rejects.toThrow(/multiple/i);
    expect(await links().count({ where: { uuid: issuer + '|ambiguous' } })).toBe(0);
  });

  it('refuses to replace another identity on the same account', async () => {
    const user = await manualUser('claimed@example.test');
    await login('original', 'claimed@example.test');
    await expect(login('replacement', 'claimed@example.test')).rejects.toThrow(/already linked/i);
    expect(await links().count({ where: { userId: user.id, uuid: issuer + '|original' } })).toBe(1);
  });

  it('never moves an existing identity to the account named by a new email', async () => {
    const owner = await manualUser('owner@example.test');
    const other = await manualUser('other-owner@example.test');
    await login('owned', 'owner@example.test');
    await expect(login('owned', 'OTHER-OWNER@example.test')).rejects.toThrow(/already linked/i);
    expect((await owner.reload()).email).toBe('owner@example.test');
    expect(await links().count({ where: { userId: other.id } })).toBe(0);
  });

  it('allows only one subject for two concurrent attempts at a missing link', async () => {
    const user = await manualUser('race@example.test');
    const outcomes = await Promise.allSettled([
      login('race1', 'race@example.test'),
      login('race2', 'race@example.test'),
    ]);
    expect(outcomes.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(await links().count({ where: { userId: user.id } })).toBe(1);
  });

  it('repeated callbacks for the same identity resolve to one account', async () => {
    const user = await manualUser('repeat@example.test');
    const results = await Promise.all([login('repeat', 'repeat@example.test'), login('repeat', 'repeat@example.test')]);
    expect(results.map((record) => record.id)).toEqual([user.id, user.id]);
    expect(await links().count({ where: { userId: user.id } })).toBe(1);
  });

  it('rejects simultaneous attempts to attach the same subject to different accounts', async () => {
    const first = await manualUser('first@example.test');
    const second = await manualUser('second@example.test');
    const results = await Promise.allSettled([login('same', first.get('email')), login('same', second.get('email'))]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(await links().count({ where: { uuid: issuer + '|same' } })).toBe(1);
  });

  it('only signs up an unknown user when enabled and allowed by the verification policy', async () => {
    const email = 'signup@example.test';
    const count = await app.db.getModel('users').count();
    await expect(login('new', email)).rejects.toThrow(/signup is disabled/i);
    await expect(
      login('new', email, {
        autoSignup: true,
        verified: false,
        oidc: { requireVerifiedEmail: true },
      }),
    ).rejects.toThrow(/did not verify/i);
    expect(await app.db.getModel('users').count()).toBe(count);
    const created = await login('new', email, { autoSignup: true, verified: false });
    expect(created.get('email')).toBe(email);
    expect((await authenticator.findUser(issuer + '|new')).id).toEqual(created.id);
  });

  it('does not link an existing account without verification even if signup is allowed', async () => {
    const email = 'existing@example.test';
    const user = await manualUser(email);
    for (const email_verified of [false, undefined, 'true']) {
      await expect(
        login('unsafe', email, {
          autoSignup: true,
          userInfo: { email, email_verified },
        }),
      ).rejects.toThrow(/did not verify/i);
    }
    expect(await links().count({ where: { userId: user.id } })).toBe(0);
  });

  it('does not combine a standalone verification flag with an unverified ID-token email', async () => {
    const email = 'unverified@example.test';
    const user = await manualUser(email);
    await expect(login('standalone', email, { verified: false, userInfo: { email_verified: true } })).rejects.toThrow(
      /did not verify/i,
    );
    expect(await links().count({ where: { userId: user.id } })).toBe(0);
  });

  it('keeps profile, verification, domain and binding restrictions in force', async () => {
    const email = 'protected@example.test';
    const user = await manualUser(email);
    for (const verified of [false, 'true', null]) {
      await expect(login('blocked', email, { verified })).rejects.toThrow(/did not verify/);
    }
    await expect(login('blocked', email, { oidc: { providerProfile: 'nocobase' } })).rejects.toThrow(/did not verify/);
    await expect(login('blocked', email, { oidc: { trustedEmailDomains: ['other.test'] } })).rejects.toThrow(/domain/);
    for (const oidc of [{ bindExistingUserByEmail: false }, { userBindField: 'none' }]) {
      await expect(login('blocked', email, { oidc })).rejects.toThrow(/linking is disabled/);
    }
    expect(await links().count({ where: { userId: user.id } })).toBe(0);
    const logs = JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls]);
    expect(logs).toContain('linking_disabled');
    expect(logs).not.toMatch(/@example.test|example-token|https:\/\/idp.example/);
  });
});
