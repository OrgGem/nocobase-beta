/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  ClientError,
  ClientSecretBasic,
  discovery,
  enableNonRepudiationChecks,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
  ResponseBodyError,
} from 'openid-client';
import type { Flow, MoneyStore } from './store';
import { randomToken } from './store';

export interface Settings {
  origin: string;
  issuer: string;
  clientId: string;
  secret: string;
}

export function loadSettings(): Settings {
  const {
    RPA_MONEY_ORIGIN: origin,
    OIDC_PROVIDER_ISSUER: issuer,
    RPA_MONEY_CLIENT_ID: clientId,
    RPA_MONEY_CLIENT_SECRET: secret,
  } = process.env;
  if (
    !origin ||
    !issuer ||
    !clientId ||
    !secret ||
    new URL(origin).origin !== origin ||
    new URL(origin).protocol !== 'https:' ||
    new URL(issuer).protocol !== 'https:'
  ) {
    throw new Error('RPA Money requires a canonical HTTPS origin, local NocoBase issuer and confidential client');
  }
  return { origin, issuer, clientId, secret };
}

export function returnPath(value: unknown, origin: string) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32)
  )
    return '/';
  const target = new URL(value, origin);
  if (target.origin !== origin || target.pathname.startsWith('//') || target.pathname.startsWith('/api/')) return '/';
  return target.pathname + target.search + target.hash;
}

export function oidcClient(settings: Settings, store: MoneyStore) {
  const { issuer, clientId, origin, secret } = settings;
  const redirectUri = origin + '/api/v1/auth/oidc/callback';
  async function discover() {
    const config = await discovery(
      new URL(issuer),
      clientId,
      { client_secret: secret, id_token_signed_response_alg: 'RS256' },
      ClientSecretBasic(secret),
    );
    enableNonRepudiationChecks(config);
    return config;
  }
  let pending: ReturnType<typeof discover> | undefined;
  function configuration() {
    pending ??= discover().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  }

  return {
    async start(returnTo: unknown) {
      const config = await configuration();
      const state = randomState();
      const browser = randomToken();
      const flow: Flow = {
        nonce: randomNonce(),
        verifier: randomPKCECodeVerifier(),
        issuer,
        clientId,
        redirectUri,
        returnTo: returnPath(returnTo, origin),
      };
      const url = buildAuthorizationUrl(config, {
        response_type: 'code',
        scope: 'openid profile',
        redirect_uri: redirectUri,
        state,
        nonce: flow.nonce,
        code_challenge: await calculatePKCECodeChallenge(flow.verifier),
        code_challenge_method: 'S256',
      });
      await store.start(state, browser, flow);
      return { url: url.href, browser };
    },
    async finish(querystring: string, browser: string) {
      const callback = new URL(redirectUri);
      callback.search = querystring;
      const states = callback.searchParams.getAll('state');
      if (states.length !== 1 || !/^[a-zA-Z0-9_-]{43}$/.test(states[0]) || !browser) return;
      const flow = await store.consume(states[0], browser);
      if (
        !flow ||
        flow.issuer !== issuer ||
        flow.clientId !== clientId ||
        flow.redirectUri !== redirectUri ||
        callback.searchParams.has('error')
      )
        return;
      const config = await configuration();
      let sub: string | undefined;
      try {
        const tokens = await authorizationCodeGrant(config, callback, {
          expectedState: states[0],
          expectedNonce: flow.nonce,
          pkceCodeVerifier: flow.verifier,
          idTokenExpected: true,
        });
        sub = tokens.claims()?.sub;
      } catch (error) {
        if (error instanceof ResponseBodyError && error.error === 'invalid_grant') return;
        if (
          error instanceof ClientError &&
          ['OAUTH_JWT_CLAIM_COMPARISON_FAILED', 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED'].includes(error.code || '')
        )
          return;
        throw error;
      }
      if (!sub || !/^[1-9][0-9]{0,18}$/.test(sub) || BigInt(sub) > 9223372036854775807n) return;
      return { accountId: sub, returnTo: flow.returnTo };
    },
  };
}
