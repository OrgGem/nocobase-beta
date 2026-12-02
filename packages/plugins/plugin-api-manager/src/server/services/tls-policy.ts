/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, timingSafeEqual } from 'crypto';
import https from 'https';
import type { TLSSocket } from 'tls';
import type { Application } from '@nocobase/server';
import { ERROR_CODES, type TlsMinVersion } from '../../constants';
import { resolveOwnPrivateKeyMaterial } from './crypto-adapter';
import { ApimError } from './errors';

/**
 * Modern TLS 1.3 cipher suites and hybrid post-quantum key exchange curves (Section 3):
 * - Prioritizes X25519MLKEM768 (supported natively by OpenSSL 3.5+ in Node 22+),
 *   falling back to ephemeral X25519 and P-256 for Perfect Forward Secrecy (PFS).
 */
export const MODERN_TLS_CIPHERS = [
  'TLS_AES_256_GCM_SHA384',
  'TLS_CHACHA20_POLY1305_SHA256',
  'TLS_AES_128_GCM_SHA256',
].join(':');

export const MODERN_TLS_ECDH_CURVES = 'X25519MLKEM768:X25519:prime256v1:secp384r1';

interface RouteLike {
  get(name: string): unknown;
}

function routeString(route: RouteLike, name: string): string | undefined {
  const val = route.get(name);
  return val == null || val === '' ? undefined : String(val);
}

const agentCache = new Map<string, https.Agent>();

function buildAgentCacheKey(opts: {
  minVersion: TlsMinVersion;
  cert?: string;
  key?: string;
  passphrase?: string;
  ca?: string;
}): string {
  const digest = createHash('sha256')
    .update(opts.minVersion)
    .update('\0')
    .update(opts.cert ?? '')
    .update('\0')
    .update(opts.key ?? '')
    .update('\0')
    .update(opts.passphrase ?? '')
    .update('\0')
    .update(opts.ca ?? '')
    .digest('hex');
  return digest;
}

/**
 * Resolves an outbound `https.Agent` enforcing TLS 1.3 (with `X25519MLKEM768` PQC key exchange)
 * and optional Mutual TLS (mTLS) client certificate + private key from Crypto Toolkit.
 * Returns `undefined` for plain `http://` targets unless `mtlsEnabled` is true (which rejects `http://`).
 */
export async function resolveOutboundHttpsAgent(
  app: Application,
  route: RouteLike,
  targetUrl: string,
): Promise<https.Agent | undefined> {
  const isHttps = /^https:\/\//i.test(targetUrl);
  const mtlsEnabled = Boolean(route.get('mtlsEnabled'));
  if (!isHttps) {
    if (mtlsEnabled) {
      throw new ApimError(ERROR_CODES.TLS_POLICY_VIOLATION, 'Outbound mTLS requires an https:// target URL', 500);
    }
    return undefined;
  }

  const rawMinVer = routeString(route, 'tlsMinVersion');
  const minVersion: TlsMinVersion = rawMinVer === 'TLSv1.2' ? 'TLSv1.2' : 'TLSv1.3';

  let cert: string | undefined;
  let key: string | undefined;
  let passphrase: string | undefined;
  const ca = routeString(route, 'mtlsCaCertPem');

  if (mtlsEnabled) {
    cert = routeString(route, 'mtlsClientCertPem');
    const keyName = routeString(route, 'mtlsClientKeyName');
    if (!cert || !keyName) {
      throw new ApimError(
        ERROR_CODES.CRYPTO_CONFIG,
        'mTLS routes require both mtlsClientCertPem and mtlsClientKeyName',
        500,
      );
    }
    const keyRecord = await app.db.getRepository('cryptoKeys').findOne({ filter: { name: keyName, enabled: true } });
    if (!keyRecord) {
      throw new ApimError(
        ERROR_CODES.CRYPTO_CONFIG,
        `mTLS client private key "${keyName}" not found or disabled in Crypto Toolkit`,
        500,
      );
    }
    const resolved = await resolveOwnPrivateKeyMaterial(app, keyRecord);
    key = resolved.material;
    passphrase = resolved.passphrase;
  }

  const cacheKey = buildAgentCacheKey({ minVersion, cert, key, passphrase, ca });
  const existing = agentCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  let agent: https.Agent;
  try {
    agent = new https.Agent({
      keepAlive: true,
      minVersion,
      maxVersion: 'TLSv1.3',
      ciphers: minVersion === 'TLSv1.3' ? MODERN_TLS_CIPHERS : undefined,
      ecdhCurve: MODERN_TLS_ECDH_CURVES,
      honorCipherOrder: true,
      rejectUnauthorized: true,
      ...(cert ? { cert } : {}),
      ...(key ? { key } : {}),
      ...(passphrase ? { passphrase } : {}),
      ...(ca ? { ca } : {}),
    });
  } catch {
    // Fallback if an older OpenSSL runtime does not recognize X25519MLKEM768.
    agent = new https.Agent({
      keepAlive: true,
      minVersion,
      maxVersion: 'TLSv1.3',
      ciphers: minVersion === 'TLSv1.3' ? MODERN_TLS_CIPHERS : undefined,
      ecdhCurve: 'X25519:prime256v1:secp384r1',
      honorCipherOrder: true,
      rejectUnauthorized: true,
      ...(cert ? { cert } : {}),
      ...(key ? { key } : {}),
      ...(passphrase ? { passphrase } : {}),
      ...(ca ? { ca } : {}),
    });
  }

  if (agentCache.size >= 128) {
    const oldestKey = agentCache.keys().next().value;
    if (oldestKey) {
      agentCache.get(oldestKey)?.destroy();
      agentCache.delete(oldestKey);
    }
  }
  agentCache.set(cacheKey, agent);
  return agent;
}

function normalizeHexThumbprint(raw: string): string {
  return raw.replace(/[:\s-]/g, '').toLowerCase();
}

/**
 * Verifies an inbound client TLS certificate SHA-256 thumbprint in constant time.
 * Supports direct Node TLS sockets (`getPeerCertificate`) as well as reverse-proxy
 * terminated mTLS (`X-SSL-Client-Verify: SUCCESS` + `X-SSL-Client-Fingerprint`).
 */
export function verifyInboundMtlsThumbprint(
  ctx: {
    get(name: string): string;
    req?: { socket?: unknown };
  },
  expectedThumbprint: string,
): void {
  const normalizedExpected = normalizeHexThumbprint(expectedThumbprint);
  if (!/^[0-9a-f]{64}$/.test(normalizedExpected)) {
    throw new ApimError(
      ERROR_CODES.CRYPTO_CONFIG,
      'inboundMtlsThumbprint must be a 64-character SHA-256 hex digest',
      500,
    );
  }

  let presentedHex: string | undefined;
  const socket = ctx.req?.socket as Partial<TLSSocket> | undefined;
  if (socket && socket.authorized && typeof socket.getPeerCertificate === 'function') {
    const peer = socket.getPeerCertificate();
    if (peer?.fingerprint256) {
      presentedHex = normalizeHexThumbprint(peer.fingerprint256);
    } else if (peer?.raw) {
      presentedHex = createHash('sha256').update(peer.raw).digest('hex');
    }
  }

  if (!presentedHex) {
    const verifyStatus = ctx.get('x-ssl-client-verify').trim().toUpperCase();
    const proxyFp = ctx.get('x-ssl-client-fingerprint') || ctx.get('x-client-cert-thumbprint');
    if (verifyStatus === 'SUCCESS' && proxyFp) {
      presentedHex = normalizeHexThumbprint(proxyFp);
    }
  }

  if (!presentedHex || !/^[0-9a-f]{64}$/.test(presentedHex)) {
    throw new ApimError(ERROR_CODES.MTLS_INVALID, 'Missing or unverified client mTLS certificate', 401);
  }

  const expectedBuf = Buffer.from(normalizedExpected, 'hex');
  const actualBuf = Buffer.from(presentedHex, 'hex');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new ApimError(ERROR_CODES.MTLS_INVALID, 'Client mTLS certificate thumbprint mismatch', 403);
  }
}
