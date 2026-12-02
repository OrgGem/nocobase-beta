/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { randomBytes } from 'crypto';
import type { Model, Repository } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { AEAD_MAX_RANDOM_NONCE_ENCRYPTIONS, AEAD_ROTATION_WARN_THRESHOLD } from './crypto-core';
import { resolveEnvVarAsync } from './resolve-env';

export type CryptoKeyKind =
  | 'x25519-mlkem768'
  | 'x25519'
  | 'rsa-4096'
  | 'rsa-3072'
  | 'ed25519'
  | 'ecdsa-p256'
  | 'ecdsa-p384'
  | 'mldsa65'
  | 'ed25519-mldsa65'
  | 'aes-256'
  | 'chacha20-poly1305'
  | 'pgp-curve25519'
  | 'pgp-rsa4096'
  | 'ssh-ed25519'
  | 'ssh-rsa';

export type KeyPurpose = 'encrypt' | 'sign' | 'both';
export type KeyLifecycleState = 'active' | 'decrypt-verify-only' | 'retired' | 'revoked';
export type SecretBackendType = 'nocobase-env' | 'hashicorp-vault';

export interface KeyRecordLike {
  get(name: string): unknown;
}

const ENCRYPT_ONLY_KINDS: ReadonlySet<CryptoKeyKind> = new Set([
  'x25519-mlkem768',
  'x25519',
  'aes-256',
  'chacha20-poly1305',
]);

const SIGN_ONLY_KINDS: ReadonlySet<CryptoKeyKind> = new Set([
  'ed25519',
  'ecdsa-p256',
  'ecdsa-p384',
  'mldsa65',
  'ed25519-mldsa65',
  'ssh-ed25519',
]);

const PGP_BUNDLE_KINDS: ReadonlySet<CryptoKeyKind> = new Set(['pgp-curve25519', 'pgp-rsa4096']);

export function generateKeyId(prefix = 'ktk'): string {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return `${prefix}-${ym}-${randomBytes(6).toString('hex')}`;
}

/**
 * Enforces cryptographic purpose separation (Section 4):
 * - Encryption-only primitives always resolve to 'encrypt' and reject 'sign'.
 * - Signature-only primitives always resolve to 'sign' and reject 'encrypt'.
 * - Raw RSA / SSH-RSA single keypairs default to 'encrypt' (or 'sign') and reject 'both' when strictSingleKeySeparation=true.
 * - OpenPGP keyblocks contain distinct primary signing + encryption subkeys so 'both' remains valid there.
 */
export function normalizeKeyPurposeForKind(
  kind: CryptoKeyKind,
  requested?: string,
  strictSingleKeySeparation = false,
): KeyPurpose {
  const normalized = (requested ?? '').trim() as KeyPurpose | '';
  if (normalized && !['encrypt', 'sign', 'both'].includes(normalized)) {
    throw new Error(`Invalid key purpose "${normalized}"; expected "encrypt" or "sign"`);
  }

  if (ENCRYPT_ONLY_KINDS.has(kind)) {
    if (normalized === 'sign') {
      throw new Error(`Key kind "${kind}" is an encryption/KEM key and cannot be assigned purpose="sign"`);
    }
    return 'encrypt';
  }

  if (SIGN_ONLY_KINDS.has(kind)) {
    if (normalized === 'encrypt') {
      throw new Error(`Key kind "${kind}" is a digital signature key and cannot be assigned purpose="encrypt"`);
    }
    return 'sign';
  }

  if (PGP_BUNDLE_KINDS.has(kind)) {
    return normalized || 'both';
  }

  // Raw RSA / SSH-RSA: single asymmetric keypair must not share encryption and signing roles when strict mode is enabled.
  if (strictSingleKeySeparation && normalized === 'both') {
    throw new Error(
      `Key kind "${kind}" must not use purpose="both": maintain separate keypairs for encryption and digital signatures`,
    );
  }
  if (!normalized) {
    return kind === 'ssh-rsa' ? 'sign' : 'encrypt';
  }
  return normalized;
}

export function assertKeyAllowedForOperation(
  keyRecord: KeyRecordLike,
  requiredPurpose: 'encrypt' | 'sign',
  stage: 'initiate' | 'consume',
): void {
  const name = String(keyRecord.get('name') ?? keyRecord.get('kid') ?? 'unknown');
  const enabled = keyRecord.get('enabled');
  if (enabled === false) {
    throw new Error(`Crypto key "${name}" is disabled`);
  }

  const state = (String(keyRecord.get('lifecycleState') ?? 'active').trim() || 'active') as KeyLifecycleState;
  if (state === 'revoked' || state === 'retired') {
    throw new Error(`Crypto key "${name}" is ${state} and cannot be used`);
  }
  if (stage === 'initiate' && state === 'decrypt-verify-only') {
    throw new Error(
      `Crypto key "${name}" is in decrypt-verify-only rotation state and cannot initiate new ${requiredPurpose} operations`,
    );
  }

  const expiresAtRaw = keyRecord.get('expiresAt');
  if (stage === 'initiate' && expiresAtRaw) {
    const expiresMs = new Date(expiresAtRaw as string | Date).getTime();
    if (Number.isFinite(expiresMs) && expiresMs <= Date.now()) {
      throw new Error(`Crypto key "${name}" expired at ${new Date(expiresMs).toISOString()}; rotate the key`);
    }
  }

  const purpose = String(keyRecord.get('purpose') ?? '').trim();
  if (purpose === 'encrypt' && requiredPurpose === 'sign') {
    throw new Error(`Key purpose violation: encryption key "${name}" cannot be used for digital signatures`);
  }
  if (purpose === 'sign' && requiredPurpose === 'encrypt') {
    throw new Error(`Key purpose violation: signing key "${name}" cannot be used for encryption/decryption`);
  }

  const kind = String(keyRecord.get('kind') ?? '') as CryptoKeyKind;
  if (stage === 'initiate' && (kind === 'aes-256' || kind === 'chacha20-poly1305')) {
    const count = Number(keyRecord.get('encryptionCount') ?? 0);
    if (Number.isFinite(count) && count >= AEAD_MAX_RANDOM_NONCE_ENCRYPTIONS) {
      throw new Error(
        `Symmetric key "${name}" reached the 2^32 AEAD random-nonce limit and must be rotated immediately`,
      );
    }
  }
}

export async function recordSymmetricEncryptionUse(app: Application, keyRecord: KeyRecordLike): Promise<void> {
  const id = keyRecord.get('id');
  if (id == null) return;
  const current = Number(keyRecord.get('encryptionCount') ?? 0);
  const nextCount = Number.isFinite(current) ? current + 1 : 1;
  if (nextCount === AEAD_ROTATION_WARN_THRESHOLD) {
    const name = String(keyRecord.get('name') ?? id);
    (app as unknown as { logger?: { warn?: (msg: string) => void } }).logger?.warn?.(
      `[crypto-toolkit] Symmetric key "${name}" reached 2^31 encryptions; schedule key rotation before 2^32`,
    );
  }
  try {
    const repo = app.db?.getRepository?.('cryptoKeys') as Repository | undefined;
    if (repo && typeof repo.update === 'function') {
      await repo.update({ filterByTk: id as number, values: { encryptionCount: nextCount } });
    }
  } catch {
    // Best-effort counter update; never fail payload encryption when DB is mocked or read-only.
  }
}

interface VaultPluginLike {
  cache?: { get?: (key: string) => string | undefined };
  resolveSecret?: (key: string) => Promise<string | undefined>;
}

/**
 * Resolves private/symmetric secret material for an `own` key from either:
 * 1. `hashicorp-vault` via `plugin-hashicorp-vault-integration` (zero plaintext env copy), or
 * 2. `nocobase-env` (`environmentVariables` encrypted at rest / process.env).
 */
export async function resolveSecretMaterial(
  app: Application,
  keyRecord: KeyRecordLike,
): Promise<{ material: string; passphrase?: string }> {
  const name = String(keyRecord.get('name') ?? '');
  const backend = (String(keyRecord.get('secretBackend') ?? 'nocobase-env').trim() ||
    'nocobase-env') as SecretBackendType;

  if (backend === 'hashicorp-vault') {
    const vaultKey = String(keyRecord.get('vaultSecretKey') ?? '').trim();
    if (!vaultKey) {
      throw new Error(`Crypto Toolkit key "${name}" uses secretBackend="hashicorp-vault" without vaultSecretKey`);
    }
    const vaultPlugin = (app.pm?.get?.('hashicorp-vault-integration') ??
      app.pm?.get?.('plugin-hashicorp-vault-integration')) as VaultPluginLike | undefined;
    let material = vaultPlugin?.cache?.get?.(vaultKey);
    if (!material && typeof vaultPlugin?.resolveSecret === 'function') {
      material = await vaultPlugin.resolveSecret(vaultKey);
    }
    if (!material) {
      // Also allow Vault push/pull mappings synced into NocoBase environmentVariables.
      material = await resolveEnvVarAsync(app, vaultKey);
    }
    if (!material) {
      throw new Error(
        `Vault secret "${vaultKey}" for key "${name}" could not be resolved (ensure plugin-hashicorp-vault-integration is synced)`,
      );
    }
    const passphrase =
      vaultPlugin?.cache?.get?.(`${vaultKey}_PASSPHRASE`) ?? (await resolveEnvVarAsync(app, `${vaultKey}_PASSPHRASE`));
    return passphrase ? { material, passphrase } : { material };
  }

  const envVar = String(keyRecord.get('privateEnvVar') ?? '');
  if (!envVar) {
    throw new Error(`Crypto Toolkit key "${name}" has no privateEnvVar`);
  }
  const resolvedEnvVar = envVar.endsWith('_PRIVATE') ? envVar : `${envVar}_PRIVATE`;
  const material = await resolveEnvVarAsync(app, resolvedEnvVar);
  if (!material) {
    throw new Error(`Private key env variable "${resolvedEnvVar}" is not set`);
  }
  const passphrase = await resolveEnvVarAsync(app, `${resolvedEnvVar}_PASSPHRASE`);
  return passphrase ? { material, passphrase } : { material };
}

/**
 * Resolves a key record by `kid` (Crypto-Agility), `keyGroup` (latest active rotated key), or `name`.
 */
export async function resolveKeyRecord(
  app: Application,
  query: { kid?: string; name?: string; keyGroup?: string },
  options: { requiredPurpose?: 'encrypt' | 'sign'; stage?: 'initiate' | 'consume'; direction?: 'own' | 'partner' } = {},
): Promise<Model | null> {
  const repo = app.db.getRepository('cryptoKeys') as Repository & {
    find?: (opts: Record<string, unknown>) => Promise<Model[]>;
  };
  const dirFilter = options.direction ? { direction: options.direction } : {};

  let record: Model | null = null;

  if (query.kid) {
    record = (await repo.findOne({ filter: { kid: query.kid, enabled: true, ...dirFilter } })) as Model | null;
  }

  if (!record && query.keyGroup && typeof repo.find === 'function') {
    const candidates = await repo.find({
      filter:
        options.stage === 'initiate'
          ? { keyGroup: query.keyGroup, enabled: true, lifecycleState: 'active', ...dirFilter }
          : { keyGroup: query.keyGroup, enabled: true, ...dirFilter },
    });
    if (candidates.length > 0) {
      candidates.sort((a, b) => Number(b.get('version') ?? 1) - Number(a.get('version') ?? 1));
      record = candidates[0];
    }
  }

  if (!record && query.name) {
    record = (await repo.findOne({ filter: { name: query.name, enabled: true, ...dirFilter } })) as Model | null;
    // When initiating encryption/signing and the named key was rotated into decrypt-verify-only,
    // automatically follow its keyGroup to the active successor key if one exists!
    if (
      record &&
      options.stage === 'initiate' &&
      String(record.get('lifecycleState') ?? 'active') === 'decrypt-verify-only' &&
      typeof repo.find === 'function'
    ) {
      const group = String(record.get('keyGroup') ?? '').trim();
      if (group) {
        const activeInGroup = await repo.find({
          filter: { keyGroup: group, enabled: true, lifecycleState: 'active' },
        });
        if (activeInGroup.length > 0) {
          activeInGroup.sort((a, b) => Number(b.get('version') ?? 1) - Number(a.get('version') ?? 1));
          record = activeInGroup[0];
        }
      }
    }
  }

  if (record && options.requiredPurpose && options.stage) {
    assertKeyAllowedForOperation(record, options.requiredPurpose, options.stage);
  }
  return record;
}
