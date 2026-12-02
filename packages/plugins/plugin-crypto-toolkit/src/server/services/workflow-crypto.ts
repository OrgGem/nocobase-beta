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
import { ALL_WORKFLOW_ALGORITHMS, ALL_WORKFLOW_KEY_MODES, CRYPTO_DEFAULTS } from '../../shared/workflow';
import { aeadDecryptRaw, aeadEncryptRaw, aesGcmDecryptFields, aesGcmEncryptFields } from './crypto-core';
import { ARGON2ID_MIN_SALT_BYTES, deriveKeyArgon2id, hkdfSha256 } from './kdf-hash';
import { assertKeyAllowedForOperation, resolveSecretMaterial } from './key-lifecycle';
import { resolveEnvVarAsync } from './resolve-env';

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

function requiredKeyBytes(algorithm: (typeof ALL_WORKFLOW_ALGORITHMS)[number]): number {
  if (algorithm === 'chacha20-poly1305') return 32;
  return Number(algorithm.split('-')[1]) / 8;
}

async function resolveKey(
  app: Application,
  config: Record<string, unknown>,
  length: number,
  operation: 'encrypt' | 'decrypt',
  argon2Salt?: Buffer,
): Promise<{ key: Buffer; salt?: Buffer; ownsKey: boolean }> {
  const source = choice(config.keySource, ['key', 'env']);
  const reference = config.keyRef;
  if (typeof reference !== 'string' || !reference.trim()) fail('A server-side key reference is required.');

  if (source === 'key') {
    const row = await app.db.getRepository('cryptoKeys').findOne({ filter: { name: reference, enabled: true } });
    const kind = row ? String(row.get('kind') ?? '') : '';
    if (
      !row ||
      !['aes-256', 'chacha20-poly1305'].includes(kind) ||
      row.get('direction') !== 'own' ||
      !['encrypt', 'both'].includes(String(row.get('purpose')))
    ) {
      fail('Select an enabled own AES key with encryption permission.');
    }
    try {
      assertKeyAllowedForOperation(row, 'encrypt', operation === 'encrypt' ? 'initiate' : 'consume');
    } catch {
      fail('Select an enabled own AES key with encryption permission.');
    }
    const backend = String(row.get('secretBackend') ?? 'nocobase-env');
    let secret: string | undefined;
    if (backend === 'hashicorp-vault') {
      try {
        secret = (await resolveSecretMaterial(app, row)).material;
      } catch {
        fail('The key environment variable is missing or empty.');
      }
    } else {
      const envName = row.get('privateEnvVar');
      if (typeof envName !== 'string' || !/^CRYPTO_TOOLKIT_[A-Z][A-Z0-9_]{0,47}_PRIVATE$/.test(envName)) {
        fail('The selected AES key has no managed secret.');
      }
      secret = await resolveEnvVarAsync(app, envName);
    }
    if (!secret) fail('The key environment variable is missing or empty.');
    const key = decode(secret, 'base64');
    if (key.length !== 32 || length !== 32) fail('Crypto Toolkit keys require an AES-256 algorithm.');
    return { key, ownsKey: false };
  }

  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(reference)) fail('A server-side key reference is required.');
  const secret = await resolveEnvVarAsync(app, reference);
  if (!secret) fail('The key environment variable is missing or empty.');
  const keyMode = choice(config.keyMode, ALL_WORKFLOW_KEY_MODES);

  if (keyMode === 'hkdf') {
    const salt = argon2Salt ?? randomBytes(ARGON2ID_MIN_SALT_BYTES);
    const derived = hkdfSha256(Buffer.from(secret, 'utf8'), salt, `NCB-WORKFLOW-v2|${reference}`, length);
    return { key: derived, salt, ownsKey: true };
  }

  if (keyMode === 'argon2id') {
    const salt = argon2Salt ?? randomBytes(ARGON2ID_MIN_SALT_BYTES);
    const derived = await deriveKeyArgon2id(secret, salt, {
      memoryKiB: 19_456,
      timeCost: 2,
      parallelism: 1,
      keyLength: length,
    });
    return { key: derived, salt, ownsKey: true };
  }

  if (keyMode === 'hash') {
    // Legacy compatibility mode only — deprecated in favor of HKDF-SHA256 / Argon2id.
    (app as unknown as { logger?: { warn?: (m: string) => void } }).logger?.warn?.(
      '[crypto-toolkit] Workflow node uses deprecated keyMode="hash" (raw SHA-256); migrate to hkdf or argon2id.',
    );
    return { key: createHash('sha256').update(secret).digest().subarray(0, length), ownsKey: true };
  }

  const keyEncoding = choice(config.keyEncoding, ['base64', 'hex', 'utf8']);
  const key = keyEncoding === 'utf8' ? Buffer.from(secret, 'utf8') : decode(secret, keyEncoding);
  if (key.length !== length) fail('The decoded key length does not match the AES algorithm.');
  return { key, ownsKey: false };
}

/**
 * Workflow AEAD/AES wire:
 * - Modern AEAD (`aes-256-gcm`, `chacha20-poly1305`): `iv:tag:ciphertext` (or `salt:iv:tag:ciphertext` with hkdf/argon2id).
 * - Legacy CBC: `iv:ciphertext` (retained only for backward compatibility with saved workflow nodes).
 */
export async function executeWorkflowCrypto(app: Application, values: Record<string, unknown>): Promise<unknown> {
  const config: Record<string, unknown> = { ...CRYPTO_DEFAULTS, ...values };
  const operation = choice(config.operation, ['encrypt', 'decrypt']);
  const algorithm = choice(config.algorithm, ALL_WORKFLOW_ALGORITHMS);
  const encoding = choice(config.encoding, ['base64', 'hex']);
  if (typeof config.autoParseJson !== 'boolean') fail('Invalid crypto node configuration.');
  if (config.input === undefined) fail('Crypto input is required.');
  if (operation === 'decrypt' && typeof config.input !== 'string') fail('Ciphertext must be a string.');
  const input = typeof config.input === 'string' ? config.input : JSON.stringify(config.input);
  if (typeof input !== 'string') fail('Crypto input is required.');
  const wireLimit = operation === 'encrypt' ? MAX_INPUT_BYTES : MAX_INPUT_BYTES * 2 + 256;
  if (Buffer.byteLength(input, 'utf8') > wireLimit) fail('Crypto input exceeds the 1 MiB limit.');

  const aad = typeof config.aad === 'string' && config.aad.length > 0 ? Buffer.from(config.aad, 'utf8') : undefined;
  const length = requiredKeyBytes(algorithm);
  const isChaCha = algorithm === 'chacha20-poly1305';
  const isAead = isChaCha || algorithm.endsWith('-gcm');
  const usesSaltedKdf = config.keySource === 'env' && (config.keyMode === 'hkdf' || config.keyMode === 'argon2id');

  if (!isAead) {
    (app as unknown as { logger?: { warn?: (m: string) => void } }).logger?.warn?.(
      `[crypto-toolkit] Workflow node uses deprecated unauthenticated algorithm "${algorithm}"; migrate to aes-256-gcm or chacha20-poly1305.`,
    );
  }

  if (operation === 'encrypt') {
    const resolved = await resolveKey(app, config, length, 'encrypt');
    try {
      if (algorithm === 'aes-256-gcm') {
        const { iv, tag, ciphertext } = aesGcmEncryptFields(Buffer.from(input, 'utf8'), { key: resolved.key }, aad);
        const parts = resolved.salt ? [resolved.salt, iv, tag, ciphertext] : [iv, tag, ciphertext];
        return parts.map((part) => part.toString(encoding)).join(':');
      }
      if (isChaCha) {
        const packet = aeadEncryptRaw(Buffer.from(input, 'utf8'), resolved.key, {
          algorithm: 'chacha20-poly1305',
          aad,
        });
        const iv = packet.subarray(0, 12);
        const ciphertext = packet.subarray(12, packet.length - 16);
        const tag = packet.subarray(packet.length - 16);
        const parts = resolved.salt ? [resolved.salt, iv, tag, ciphertext] : [iv, tag, ciphertext];
        return parts.map((part) => part.toString(encoding)).join(':');
      }
      const iv = randomBytes(isAead ? 12 : 16);
      if (algorithm === 'aes-128-gcm') {
        const cipher = createCipheriv(algorithm, resolved.key, iv);
        if (aad) cipher.setAAD(aad);
        const ciphertext = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()]);
        const parts = resolved.salt
          ? [resolved.salt, iv, cipher.getAuthTag(), ciphertext]
          : [iv, cipher.getAuthTag(), ciphertext];
        return parts.map((part) => part.toString(encoding)).join(':');
      }
      const cipher = createCipheriv(algorithm, resolved.key, iv);
      const ciphertext = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()]);
      const parts = resolved.salt ? [resolved.salt, iv, ciphertext] : [iv, ciphertext];
      return parts.map((part) => part.toString(encoding)).join(':');
    } finally {
      if (resolved.ownsKey) resolved.key.fill(0);
    }
  }

  const rawParts = input.split(':');
  let kdfSalt: Buffer | undefined;
  let parts = rawParts;
  if (usesSaltedKdf) {
    const expectedLen = isAead ? 4 : 3;
    if (rawParts.length !== expectedLen) fail('Invalid AES ciphertext format.');
    kdfSalt = decode(rawParts[0], encoding);
    if (kdfSalt.length < ARGON2ID_MIN_SALT_BYTES) fail('Invalid AES ciphertext format.');
    parts = rawParts.slice(1);
  }

  let iv: Buffer;
  let tag: Buffer | undefined;
  let ciphertext: Buffer;
  if (isAead) {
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

  if (ciphertext.length > MAX_INPUT_BYTES + (isAead ? 0 : 16)) fail('Crypto input exceeds the 1 MiB limit.');
  if (isAead && !tag) fail('Invalid AES ciphertext format.');

  const resolved = await resolveKey(app, config, length, 'decrypt', kdfSalt);
  let plaintext: Buffer;
  try {
    if (algorithm === 'aes-256-gcm' && tag) {
      plaintext = aesGcmDecryptFields({ iv, tag, ciphertext }, { key: resolved.key }, aad);
    } else if (isChaCha && tag) {
      plaintext = aeadDecryptRaw(Buffer.concat([iv, ciphertext, tag]), resolved.key, {
        algorithm: 'chacha20-poly1305',
        aad,
      });
    } else if (algorithm === 'aes-128-gcm' && tag) {
      const decipher = createDecipheriv(algorithm, resolved.key, iv, { authTagLength: 16 });
      if (aad) decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } else {
      const decipher = createDecipheriv(algorithm, resolved.key, iv);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    }
  } catch {
    fail('AES decryption failed. Check the key and ciphertext.');
  } finally {
    if (resolved.ownsKey) resolved.key.fill(0);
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
