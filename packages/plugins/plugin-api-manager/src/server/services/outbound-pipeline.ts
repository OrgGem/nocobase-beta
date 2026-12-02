/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type https from 'https';
import type { Application } from '@nocobase/server';
import { encryptPayload } from './crypto-adapter';
import { buildForwardHeaders, type StaticHeader } from './header-rules';
import { buildHmacHeaders, type HmacDigestAlgorithm } from './hmac-signer';
import { signJwt, type ExternalJwtSigner, type JwtAlgorithm } from './jwt';
import { resolveHmacSecret, resolveJwtSecret, resolveJwtSignMaterial } from './jwt-keys';
import { resolveOutboundHttpsAgent } from './tls-policy';

export interface OutboundForwardConfig {
  headers: Record<string, string>;
  body: Buffer;
  contentType: string | undefined;
  httpsAgent?: https.Agent;
}

interface RouteLike {
  get(name: string): unknown;
}

function routeNumber(route: RouteLike, name: string, fallback: number): number {
  const value = route.get(name);
  if (value == null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function routeString(route: RouteLike, name: string): string | undefined {
  const value = route.get(name);
  return value == null || value === '' ? undefined : String(value);
}

export interface BuildOutboundForwardRequestOptions {
  /** Plaintext body before any encryption. */
  body: Buffer;
  contentType?: string;
  /**
   * Full target URL (target + appended query string). Used both as the
   * forwarding destination and as the source of the HMAC canonical path.
   */
  forwardUrl: string;
  incomingHeaders?: Record<string, string | string[] | undefined>;
  forwardHeaders?: string[];
  staticHeaders?: StaticHeader[];
}

/**
 * Builds the outbound forwarding config (encrypted body + final headers with
 * HMAC/JWT signing + TLS 1.3 PQC / mTLS agent) exactly as the gateway applies it.
 */
export async function buildOutboundForwardRequest(
  app: Application,
  route: RouteLike,
  options: BuildOutboundForwardRequestOptions,
): Promise<OutboundForwardConfig> {
  const { body, contentType, forwardUrl } = options;

  let outgoingBody = body;
  let outgoingContentType = contentType;
  const mode = routeString(route, 'encryptionMode') ?? 'none';
  const requestEncrypted = route.get('requestEncrypted') !== false;
  if (mode !== 'none' && requestEncrypted) {
    const encrypted = await encryptPayload(app, route, body, contentType);
    outgoingBody = encrypted.body;
    outgoingContentType = encrypted.contentType ?? contentType;
  }

  const headers = buildForwardHeaders({
    incoming: options.incomingHeaders ?? {},
    forwardHeaders: options.forwardHeaders ?? [],
    staticHeaders: options.staticHeaders ?? [],
    contentType: outgoingContentType,
  });

  // Encrypt-then-MAC: HMAC signing covers the final wire body (encrypted blob when enabled).
  if (route.get('hmacSignEnabled')) {
    const hmacSecret = await resolveHmacSecret(app, route);
    const hmacAlgorithm: HmacDigestAlgorithm = routeString(route, 'hmacAlgorithm') === 'sha384' ? 'sha384' : 'sha256';
    const targetUrl = new URL(forwardUrl);
    const hmacHeaders = buildHmacHeaders({
      secret: hmacSecret,
      method: routeString(route, 'method') ?? 'POST',
      path: targetUrl.pathname + targetUrl.search,
      body: outgoingBody,
      algorithm: hmacAlgorithm,
    });
    Object.assign(headers, hmacHeaders);
  }

  if (route.get('jwtSignEnabled')) {
    const algorithm = (routeString(route, 'jwtSignAlgorithm') ?? 'RS256') as JwtAlgorithm;
    let secret: string | undefined;
    let privateKeyPem: string | undefined;
    let passphrase: string | undefined;
    let keyId: string | undefined;
    let externalSigner: ExternalJwtSigner | undefined;
    if (algorithm === 'HS256') {
      secret = await resolveJwtSecret(app, route);
    } else {
      const signMat = await resolveJwtSignMaterial(app, route);
      privateKeyPem = signMat.privateKeyPem;
      passphrase = signMat.passphrase;
      keyId = signMat.kid;
      externalSigner = signMat.externalSigner;
    }
    const token = signJwt({
      algorithm,
      secret,
      privateKeyPem,
      passphrase,
      externalSigner,
      keyId,
      issuer: routeString(route, 'jwtIssuer'),
      audience: routeString(route, 'jwtAudience'),
      expiresInSec: routeNumber(route, 'jwtExpiresInSec', 300),
    });
    headers.Authorization = `Bearer ${token}`;
  }

  const httpsAgent = await resolveOutboundHttpsAgent(app, route, forwardUrl);
  return { headers, body: outgoingBody, contentType: outgoingContentType, httpsAgent };
}
