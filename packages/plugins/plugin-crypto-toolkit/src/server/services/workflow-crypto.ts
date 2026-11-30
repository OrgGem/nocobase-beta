/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import type { Application } from '@nocobase/server';
import { CRYPTO_ALGORITHMS, CRYPTO_DEFAULTS } from '../../shared/workflow';
import { aesGcmDecryptFields, aesGcmEncryptFields } from './crypto-core';
import { createEnvGetter } from './resolve-env';

const MAX_INPUT_BYTES = 1024 * 1024;
type Encoding = 'base64' | 'hex';

// Only these controlled messages may be exposed in workflow history; native errors can contain secret input.
export class WorkflowCryptoError extends Error {}

function fail(message: string): never {
  throw new WorkflowCryptoError(message);
}

function decode(value: string, encoding: Encoding): Buffer {
  const valid =
    encoding === 'hex'
      ? value.length % 2 === 0 && /^[a-fA-F0-9]*$/.test(value)
      : value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value);
  if (!valid) fail('Invalid ciphertext or key encoding.');
  const decoded = Buffer.from(value, encoding);
  if (encoding === 'base64' && decoded.toString('base64') !== value) fail('Invalid ciphertext or key encoding.');
  return decoded;
}

function choice<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) fail('Invalid crypto node configuration.');
  return value as T;
}

async function resolveKey(app: Application, config: Record<string, unknown>, length: number): Promise<Buffer> {
  const source = choice(config.keySource, ['key', 'env']);
  const reference = config.keyRef;
  if (typeof reference !== 'string' || !reference.trim()) fail('A server-side key reference is required.');
  const getEnv = createEnvGetter(app);
  let secret: string | undefined;
  if (source === 'key') {
    const row = await app.db.getRepository('cryptoKeys').findOne({ filter: { name: reference, enabled: true } });
    if (
      !row ||
      row.get('kind') !== 'aes-256' ||
      row.get('direction') !== 'own' ||
      !['encrypt', 'both'].includes(String(row.get('purpose')))
    ) {
      fail('Select an enabled own AES key with encryption permission.');
    }
    const envName = row.get('privateEnvVar');
    if (typeof envName !== 'string' || !/^CRYPTO_TOOLKIT_[A-Z][A-Z0-9_]{0,47}_PRIVATE$/.test(envName)) {
      fail('The selected AES key has no managed secret.');
    }
    secret = getEnv(envName);
    if (!secret) fail('The key environment variable is missing or empty.');
    const key = decode(secret, 'base64');
    if (key.length !== 32 || length !== 32) fail('Crypto Toolkit keys require an AES-256 algorithm.');
    return key;
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(reference)) fail('A server-side key reference is required.');
  secret = getEnv(reference);
  if (!secret) fail('The key environment variable is missing or empty.');
  const keyMode = choice(config.keyMode, ['raw', 'hash']);
  if (keyMode === 'hash') return createHash('sha256').update(secret).digest().subarray(0, length);
  const keyEncoding = choice(config.keyEncoding, ['base64', 'hex', 'utf8']);
  const key = keyEncoding === 'utf8' ? Buffer.from(secret, 'utf8') : decode(secret, keyEncoding);
  if (key.length !== length) fail('The decoded key length does not match the AES algorithm.');
  return key;
}

/** AES workflow wire: GCM iv:tag:ciphertext; CBC iv:ciphertext (also accepts packed IV-prefixed CBC input). */
export async function executeWorkflowCrypto(app: Application, values: Record<string, unknown>): Promise<unknown> {
  const config: Record<string, unknown> = { ...CRYPTO_DEFAULTS, ...values };
  const operation = choice(config.operation, ['encrypt', 'decrypt']);
  const algorithm = choice(config.algorithm, CRYPTO_ALGORITHMS);
  const encoding = choice(config.encoding, ['base64', 'hex']);
  if (typeof config.autoParseJson !== 'boolean') fail('Invalid crypto node configuration.');
  if (config.input === undefined) fail('Crypto input is required.');
  if (operation === 'decrypt' && typeof config.input !== 'string') fail('Ciphertext must be a string.');
  const input = typeof config.input === 'string' ? config.input : JSON.stringify(config.input);
  if (typeof input !== 'string') fail('Crypto input is required.');
  const wireLimit = operation === 'encrypt' ? MAX_INPUT_BYTES : MAX_INPUT_BYTES * 2 + 128;
  if (Buffer.byteLength(input, 'utf8') > wireLimit) fail('Crypto input exceeds the 1 MiB limit.');
  const length = Number(algorithm.split('-')[1]) / 8;
  const key = await resolveKey(app, config, length);
  const gcm = algorithm.endsWith('-gcm');
  if (operation === 'encrypt') {
    if (algorithm === 'aes-256-gcm') {
      const { iv, tag, ciphertext } = aesGcmEncryptFields(Buffer.from(input), { key });
      return [iv, tag, ciphertext].map((part) => part.toString(encoding)).join(':');
    }
    const iv = randomBytes(gcm ? 12 : 16);
    if (algorithm === 'aes-128-gcm') {
      const cipher = createCipheriv(algorithm, key, iv);
      const ciphertext = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()]);
      return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString(encoding)).join(':');
    }
    const cipher = createCipheriv(algorithm, key, iv);
    const ciphertext = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()]);
    return [iv, ciphertext].map((part) => part.toString(encoding)).join(':');
  }

  const parts = input.split(':');
  let iv: Buffer;
  let tag: Buffer | undefined;
  let ciphertext: Buffer;
  if (gcm) {
    if (parts.length !== 3) fail('Invalid AES ciphertext format.');
    [iv, tag, ciphertext] = parts.map((part) => decode(part, encoding));
    if (iv.length !== 12 || tag.length !== 16) fail('Invalid AES ciphertext format.');
  } else {
    if (parts.length === 1) {
      const packed = decode(input, encoding);
      iv = packed.subarray(0, 16);
      ciphertext = packed.subarray(16);
    } else if (parts.length === 2) {
      [iv, ciphertext] = parts.map((part) => decode(part, encoding));
    } else {
      fail('Invalid AES ciphertext format.');
    }
    if (iv.length !== 16 || !ciphertext.length || ciphertext.length % 16) fail('Invalid AES ciphertext format.');
  }
  let plaintext: Buffer;
  if (ciphertext.length > MAX_INPUT_BYTES + (gcm ? 0 : 16)) fail('Crypto input exceeds the 1 MiB limit.');
  if (gcm && !tag) fail('Invalid AES ciphertext format.');
  try {
    if (algorithm === 'aes-256-gcm' && tag) {
      plaintext = aesGcmDecryptFields({ iv, tag, ciphertext }, { key });
    } else if (algorithm === 'aes-128-gcm' && tag) {
      const decipher = createDecipheriv(algorithm, key, iv, { authTagLength: 16 });
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } else {
      const decipher = createDecipheriv(algorithm, key, iv);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    }
  } catch {
    fail('AES decryption failed. Check the key and ciphertext.');
  }
  if (plaintext.length > MAX_INPUT_BYTES) fail('Crypto input exceeds the 1 MiB limit.');
  const result = plaintext.toString('utf8');
  if (config.autoParseJson) {
    try {
      return JSON.parse(result) as unknown;
    } catch {
      // Plain text is a valid decrypted result too.
    }
  }
  return result;
}
