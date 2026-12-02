/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { Application } from '@nocobase/server';

export const HMAC_TIMESTAMP_HEADER = 'X-APIM-Timestamp';
export const HMAC_NONCE_HEADER = 'X-APIM-Nonce';
export const HMAC_SIGNATURE_HEADER = 'X-APIM-Signature';
export const HMAC_ALGORITHM_HEADER = 'X-APIM-Signature-Alg';

export type HmacDigestAlgorithm = 'sha256' | 'sha384';

export interface HmacSignInput {
  secret: string;
  method: string;
  path: string;
  body: Buffer;
  algorithm?: HmacDigestAlgorithm;
}

export interface HmacVerifyInput extends HmacSignInput {
  headers: Record<string, string | string[] | undefined>;
  toleranceSec: number;
  nonceCache: NonceCache;
}

function canonicalString(
  timestamp: string,
  nonce: string,
  method: string,
  path: string,
  body: Buffer,
  algorithm: HmacDigestAlgorithm,
): string {
  const bodyHash = createHash(algorithm).update(body).digest('hex');
  return [timestamp, nonce, method.toUpperCase(), path, bodyHash].join('\n');
}

function hmacHex(secret: string, data: string, algorithm: HmacDigestAlgorithm): string {
  return createHmac(algorithm, secret).update(data, 'utf8').digest('hex');
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

/**
 * Builds the HMAC signing headers for an outbound request.
 * Canonical string: timestamp \n nonce \n METHOD \n path \n sha256Or384hex(body)
 */
export function buildHmacHeaders(input: HmacSignInput): Record<string, string> {
  const algorithm: HmacDigestAlgorithm = input.algorithm === 'sha384' ? 'sha384' : 'sha256';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = hmacHex(
    input.secret,
    canonicalString(timestamp, nonce, input.method, input.path, input.body, algorithm),
    algorithm,
  );
  const out: Record<string, string> = {
    [HMAC_TIMESTAMP_HEADER]: timestamp,
    [HMAC_NONCE_HEADER]: nonce,
    [HMAC_SIGNATURE_HEADER]: signature,
  };
  if (algorithm === 'sha384') {
    out[HMAC_ALGORITHM_HEADER] = 'HMAC-SHA384';
  }
  return out;
}

/**
 * Verifies the HMAC signing headers on an inbound request using constant-time comparison.
 */
export function verifyHmacHeaders(input: HmacVerifyInput): string {
  const timestamp = headerValue(input.headers, HMAC_TIMESTAMP_HEADER);
  const nonce = headerValue(input.headers, HMAC_NONCE_HEADER);
  const signature = headerValue(input.headers, HMAC_SIGNATURE_HEADER);

  if (!timestamp || !nonce || !signature) {
    throw new Error('Missing HMAC signing headers');
  }

  const parsedTs = Number(timestamp);
  if (!Number.isFinite(parsedTs)) {
    throw new Error('Invalid HMAC timestamp');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - parsedTs) > input.toleranceSec) {
    throw new Error('HMAC timestamp is outside the allowed tolerance window');
  }

  if (input.nonceCache.has(nonce)) {
    throw new Error('Replayed HMAC nonce');
  }

  const headerAlg = headerValue(input.headers, HMAC_ALGORITHM_HEADER)?.toUpperCase();
  const configuredAlg: HmacDigestAlgorithm =
    input.algorithm === 'sha384' || headerAlg === 'HMAC-SHA384' ? 'sha384' : 'sha256';
  if (input.algorithm === 'sha384' && headerAlg && headerAlg !== 'HMAC-SHA384') {
    throw new Error('HMAC algorithm downgrade rejected; route requires HMAC-SHA384');
  }

  const expected = hmacHex(
    input.secret,
    canonicalString(timestamp, nonce, input.method, input.path, input.body, configuredAlg),
    configuredAlg,
  );
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error('HMAC signature mismatch');
  }

  input.nonceCache.add(nonce, input.toleranceSec * 2);
  return nonce;
}

interface DistributedCacheLike {
  get?: (key: string) => Promise<unknown>;
  set?: (key: string, value: unknown, ttlMs?: number) => Promise<unknown>;
}

/**
 * Verifies HMAC headers and additionally enforces cluster-wide replay protection
 * via `app.cache` (Redis in HA stacks) when available.
 */
export async function verifyHmacHeadersDistributed(app: Application, input: HmacVerifyInput): Promise<void> {
  const nonce = verifyHmacHeaders(input);
  const cache = (app as unknown as { cache?: DistributedCacheLike }).cache;
  if (!cache || typeof cache.get !== 'function' || typeof cache.set !== 'function') {
    return;
  }
  const cacheKey = `apim:hmac-nonce:${nonce}`;
  let seenClusterWide = false;
  try {
    const existing = await cache.get(cacheKey);
    if (existing) {
      seenClusterWide = true;
    } else {
      await cache.set(cacheKey, 1, input.toleranceSec * 2 * 1000);
    }
  } catch {
    // Fall back to in-memory NonceCache already checked above when cache transport is transient.
    return;
  }
  if (seenClusterWide) {
    throw new Error('Replayed HMAC nonce across cluster');
  }
}

/**
 * Bounded TTL cache for seen nonces.
 */
export class NonceCache {
  private entries = new Map<string, number>();
  private readonly maxSize: number;

  constructor(maxSize = 10000) {
    this.maxSize = maxSize;
  }

  has(nonce: string): boolean {
    const expiry = this.entries.get(nonce);
    if (expiry == null) return false;
    if (expiry < Date.now()) {
      this.entries.delete(nonce);
      return false;
    }
    return true;
  }

  add(nonce: string, ttlSec: number): void {
    if (this.entries.size >= this.maxSize) {
      this.sweepExpired();
    }
    if (this.entries.size >= this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(nonce, Date.now() + ttlSec * 1000);
  }

  get size(): number {
    return this.entries.size;
  }

  private sweepExpired(): void {
    const now = Date.now();
    for (const [key, expiry] of this.entries.entries()) {
      if (expiry < now) this.entries.delete(key);
    }
  }
}
