// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { OIDCAuth, validateEmailClaims } from '../oidc-auth';

describe('OIDC client authentication configuration', () => {
  it.each([undefined, 'client_secret_basic', 'client_secret_post'])(
    'preserves the confidential-client secret requirement for method %s',
    async (method) => {
      const auth = Object.create(OIDCAuth.prototype) as OIDCAuth;
      Object.defineProperties(auth, {
        options: {
          value: { oidc: { issuer: 'https://idp.example.com', clientId: 'client', tokenEndpointAuthMethod: method } },
        },
        ctx: { value: { t: (key: string) => key } },
      });
      await expect(auth.createAuthorizationUrl('/admin')).rejects.toThrow('A client secret is required');
    },
  );
});

describe('OIDC email policy', () => {
  it('trusts the configured identity provider when email_verified is absent', () => {
    expect(() => validateEmailClaims({ email: 'user@example.com' }, {})).not.toThrow();
  });

  it('allows an unverified email for new-user provisioning when explicitly configured', () => {
    expect(() =>
      validateEmailClaims({ email: 'user@example.com', email_verified: false }, { requireVerifiedEmail: false }),
    ).not.toThrow();
  });

  it('accepts a verified email', () => {
    expect(() => validateEmailClaims({ email: 'user@example.com', email_verified: true }, {})).not.toThrow();
  });

  it.each([false, undefined, 'true'])('requires a boolean verified claim when configured: %s', (verified) => {
    expect(() =>
      validateEmailClaims({ email: 'user@example.com', email_verified: verified }, { requireVerifiedEmail: true }),
    ).toThrow('The identity provider did not verify this email address');
  });

  it('enforces the trusted email-domain allowlist independently of verification', () => {
    expect(() =>
      validateEmailClaims(
        { email: 'user@outside.example', email_verified: true },
        { trustedEmailDomains: 'example.com, subsidiary.example' },
      ),
    ).toThrow('The email domain is not allowed');
  });
});

describe('OIDCAuth.checkToken header guard', () => {
  it('initializes ctx.headers when invoked from headerless contexts such as WebSocket auth', async () => {
    const userRecord = { id: 1, nickname: 'Admin' };
    const ctx: {
      headers?: Record<string, string>;
      state: Record<string, unknown>;
      cache: { wrap: (_key: string, fn: () => Promise<unknown>) => Promise<unknown> };
      getBearerToken: () => string;
      t: (msg: string) => string;
      throw: (status: number, err: unknown) => never;
    } = {
      headers: undefined,
      state: {},
      cache: {
        wrap: (_key, fn) => fn(),
      },
      getBearerToken: () => 'mock-jwt-token',
      t: (msg) => msg,
      throw: (status, err) => {
        throw new Error(`HTTP ${status}: ${JSON.stringify(err)}`);
      },
    };

    const auth = Object.create(OIDCAuth.prototype) as OIDCAuth;
    Object.defineProperties(auth, {
      ctx: { value: ctx },
      jwt: {
        value: {
          decode: vi.fn().mockResolvedValue({ userId: 1, roleName: 'root' }),
          blacklist: { has: vi.fn().mockResolvedValue(false) },
        },
      },
      userRepository: {
        value: {
          findOne: vi.fn().mockResolvedValue(userRecord),
        },
      },
      getCacheKey: {
        value: (id: number) => `user:${id}`,
      },
    });

    const result = await auth.checkToken();
    expect(result.user).toBe(userRecord);
    expect(ctx.headers).toEqual({ 'x-role': 'root' });
  });
});
