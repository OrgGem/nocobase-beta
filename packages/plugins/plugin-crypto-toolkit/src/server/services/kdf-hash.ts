/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, createHmac, hkdfSync, pbkdf2, randomBytes, timingSafeEqual } from 'crypto';
import { Worker } from 'worker_threads';
import { argon2idAsync, blake3, resolveNobleRuntimePath } from '../vendor/noble-crypto';

export type HashAlgorithm = 'sha256' | 'sha384' | 'sha512' | 'sha3-256' | 'sha3-512' | 'blake3';
export type MacAlgorithm = 'sha256' | 'sha384' | 'sha512';

export interface Argon2idParams {
  /** Memory cost in KiB. Minimum 19456 KiB (19 MiB); 65536 KiB (64 MiB) recommended for dedicated auth servers. */
  memoryKiB: number;
  /** Iterations (time cost), recommended 2..3. */
  timeCost: number;
  /** Parallelism lanes, recommended 1. */
  parallelism: number;
  /** Derived key length in bytes (default 32). */
  keyLength?: number;
}

export const ARGON2ID_MIN_MEMORY_KIB = 19_456; // 19 MiB
export const ARGON2ID_AUTH_MEMORY_KIB = 65_536; // 64 MiB
export const ARGON2ID_MIN_SALT_BYTES = 16;
export const PBKDF2_MIN_ITERATIONS = 600_000;

export const ARGON2ID_STANDARD_PARAMS: Required<Argon2idParams> = {
  memoryKiB: ARGON2ID_MIN_MEMORY_KIB,
  timeCost: 2,
  parallelism: 1,
  keyLength: 32,
};

export const ARGON2ID_DEDICATED_AUTH_PARAMS: Required<Argon2idParams> = {
  memoryKiB: ARGON2ID_AUTH_MEMORY_KIB,
  timeCost: 3,
  parallelism: 1,
  keyLength: 32,
};

const BANNED_HASH_RE = /^(md5|sha-?1|ripemd|md4)$/i;

export function assertSafeDigestAlgorithm(algorithm: string): void {
  if (BANNED_HASH_RE.test(algorithm.trim())) {
    throw new Error(`Banned weak digest algorithm "${algorithm}": MD5 and SHA-1 are prohibited`);
  }
}

export function hashDigest(algorithm: HashAlgorithm, data: Buffer | Uint8Array | string): Buffer {
  assertSafeDigestAlgorithm(algorithm);
  const input = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
  if (algorithm === 'blake3') {
    return Buffer.from(blake3(input));
  }
  return createHash(algorithm).update(input).digest();
}

export function hashHex(algorithm: HashAlgorithm, data: Buffer | Uint8Array | string): string {
  return hashDigest(algorithm, data).toString('hex');
}

export function hmacDigest(
  algorithm: MacAlgorithm,
  key: Buffer | Uint8Array | string,
  data: Buffer | Uint8Array | string,
): Buffer {
  assertSafeDigestAlgorithm(algorithm);
  const keyBuf = typeof key === 'string' ? Buffer.from(key, 'utf8') : Buffer.from(key);
  const input = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
  return createHmac(algorithm, keyBuf).update(input).digest();
}

export function hmacHex(
  algorithm: MacAlgorithm,
  key: Buffer | Uint8Array | string,
  data: Buffer | Uint8Array | string,
): string {
  return hmacDigest(algorithm, key, data).toString('hex');
}

export function constantTimeEqualBuffers(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifyHmacConstantTime(
  algorithm: MacAlgorithm,
  key: Buffer | Uint8Array | string,
  data: Buffer | Uint8Array | string,
  expectedSignature: Buffer | string,
): boolean {
  const computed = hmacDigest(algorithm, key, data);
  const expected =
    typeof expectedSignature === 'string' ? Buffer.from(expectedSignature.trim(), 'hex') : expectedSignature;
  return constantTimeEqualBuffers(computed, expected);
}

/**
 * Derive a cryptographic subkey using RFC 5869 HKDF-SHA256.
 * Used for HPKE / Hybrid KEM key schedules and high-entropy secret expansion.
 */
export function hkdfSha256(
  ikm: Buffer | Uint8Array,
  salt: Buffer | Uint8Array,
  info: Buffer | Uint8Array | string,
  keyLength = 32,
): Buffer {
  if (keyLength <= 0 || keyLength > 255 * 32) {
    throw new Error(`Invalid HKDF output length: ${keyLength}`);
  }
  const infoBuf = typeof info === 'string' ? Buffer.from(info, 'utf8') : info;
  const derived = hkdfSync('sha256', Buffer.from(ikm), Buffer.from(salt), Buffer.from(infoBuf), keyLength);
  return Buffer.from(derived);
}

export function validateArgon2idParams(params: Argon2idParams, salt: Buffer | Uint8Array): Required<Argon2idParams> {
  if (salt.length < ARGON2ID_MIN_SALT_BYTES) {
    throw new Error(`Argon2id salt must be at least ${ARGON2ID_MIN_SALT_BYTES} bytes; got ${salt.length}`);
  }
  if (!Number.isInteger(params.memoryKiB) || params.memoryKiB < ARGON2ID_MIN_MEMORY_KIB) {
    throw new Error(
      `Argon2id memory cost must be at least ${ARGON2ID_MIN_MEMORY_KIB} KiB (19 MiB); got ${params.memoryKiB}`,
    );
  }
  if (!Number.isInteger(params.timeCost) || params.timeCost < 2 || params.timeCost > 16) {
    throw new Error(`Argon2id time cost must be an integer between 2 and 16; got ${params.timeCost}`);
  }
  if (!Number.isInteger(params.parallelism) || params.parallelism < 1 || params.parallelism > 16) {
    throw new Error(`Argon2id parallelism must be an integer between 1 and 16; got ${params.parallelism}`);
  }
  const keyLength = params.keyLength ?? 32;
  if (!Number.isInteger(keyLength) || keyLength < 16 || keyLength > 64) {
    throw new Error(`Argon2id keyLength must be between 16 and 64 bytes; got ${keyLength}`);
  }
  return {
    memoryKiB: params.memoryKiB,
    timeCost: params.timeCost,
    parallelism: params.parallelism,
    keyLength,
  };
}

const WORKER_EVAL_SCRIPT = `
const { parentPort, workerData } = require('worker_threads');
const { argon2id } = require(workerData.vendorPath);
try {
  const out = argon2id(workerData.password, workerData.salt, workerData.opts);
  parentPort.postMessage({ ok: true, key: out });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
}
`;

function runArgon2idInWorker(
  passwordBytes: Uint8Array,
  saltBytes: Uint8Array,
  validated: Required<Argon2idParams>,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let vendorPath: string;
    try {
      vendorPath = resolveNobleRuntimePath();
    } catch (error) {
      reject(error);
      return;
    }
    const worker = new Worker(WORKER_EVAL_SCRIPT, {
      eval: true,
      workerData: {
        vendorPath,
        password: passwordBytes,
        salt: saltBytes,
        opts: {
          m: validated.memoryKiB,
          t: validated.timeCost,
          p: validated.parallelism,
          dkLen: validated.keyLength,
        },
      },
    });
    let settled = false;
    worker.once('message', (msg: { ok: boolean; key?: Uint8Array; error?: string }) => {
      settled = true;
      if (msg.ok && msg.key) {
        resolve(Buffer.from(msg.key));
      } else {
        reject(new Error(msg.error ?? 'Argon2id worker failed'));
      }
    });
    worker.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    worker.once('exit', (code) => {
      if (!settled && code !== 0) {
        settled = true;
        reject(new Error(`Argon2id worker exited with code ${code}`));
      }
    });
  });
}

/**
 * Derive a key from a passphrase using Argon2id (RFC 9106) off the main event loop.
 */
export async function deriveKeyArgon2id(
  passphrase: string | Buffer | Uint8Array,
  salt: Buffer | Uint8Array,
  params: Argon2idParams = ARGON2ID_STANDARD_PARAMS,
): Promise<Buffer> {
  const validated = validateArgon2idParams(params, salt);
  const passwordBytes =
    typeof passphrase === 'string' ? new Uint8Array(Buffer.from(passphrase, 'utf8')) : new Uint8Array(passphrase);
  const saltBytes = new Uint8Array(salt);
  try {
    return await runArgon2idInWorker(passwordBytes, saltBytes, validated);
  } catch {
    const out = await argon2idAsync(passwordBytes, saltBytes, {
      m: validated.memoryKiB,
      t: validated.timeCost,
      p: validated.parallelism,
      dkLen: validated.keyLength,
    });
    return Buffer.from(out);
  } finally {
    passwordBytes.fill(0);
  }
}

function toBase64NoPad(buf: Buffer): string {
  return buf.toString('base64').replace(/=+$/, '');
}

function fromBase64NoPad(value: string): Buffer {
  const rem = value.length % 4;
  const padded = rem === 0 ? value : value + '='.repeat(4 - rem);
  return Buffer.from(padded, 'base64');
}

/**
 * Hash a user password into a standard PHC string:
 * `$argon2id$v=19$m=19456,t=2,p=1$<saltB64>$<hashB64>`
 */
export async function hashPasswordArgon2id(
  password: string,
  params: Argon2idParams = ARGON2ID_STANDARD_PARAMS,
): Promise<string> {
  if (!password) {
    throw new Error('Password must not be empty');
  }
  const salt = randomBytes(ARGON2ID_MIN_SALT_BYTES);
  const validated = validateArgon2idParams(params, salt);
  const derived = await deriveKeyArgon2id(password, salt, validated);
  return `$argon2id$v=19$m=${validated.memoryKiB},t=${validated.timeCost},p=${validated.parallelism}$${toBase64NoPad(
    salt,
  )}$${toBase64NoPad(derived)}`;
}

/**
 * Verify a password against an Argon2id PHC string using constant-time comparison.
 */
export async function verifyPasswordArgon2id(password: string, phcString: string): Promise<boolean> {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(
    phcString.trim(),
  );
  if (!match) {
    throw new Error('Malformed Argon2id PHC string');
  }
  const memoryKiB = Number(match[1]);
  const timeCost = Number(match[2]);
  const parallelism = Number(match[3]);
  const salt = fromBase64NoPad(match[4]);
  const expected = fromBase64NoPad(match[5]);
  const derived = await deriveKeyArgon2id(password, salt, {
    memoryKiB,
    timeCost,
    parallelism,
    keyLength: expected.length,
  });
  try {
    return constantTimeEqualBuffers(derived, expected);
  } finally {
    derived.fill(0);
  }
}

/**
 * Legacy FIPS-compliant fallback KDF: PBKDF2-HMAC-SHA256 with >= 600,000 iterations.
 */
export function pbkdf2Sha256Async(
  password: string | Buffer,
  salt: Buffer,
  iterations = PBKDF2_MIN_ITERATIONS,
  keyLength = 32,
): Promise<Buffer> {
  if (salt.length < ARGON2ID_MIN_SALT_BYTES) {
    return Promise.reject(new Error(`PBKDF2 salt must be at least ${ARGON2ID_MIN_SALT_BYTES} bytes`));
  }
  if (!Number.isInteger(iterations) || iterations < PBKDF2_MIN_ITERATIONS) {
    return Promise.reject(new Error(`PBKDF2-HMAC-SHA256 requires at least ${PBKDF2_MIN_ITERATIONS} iterations`));
  }
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, iterations, keyLength, 'sha256', (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}
