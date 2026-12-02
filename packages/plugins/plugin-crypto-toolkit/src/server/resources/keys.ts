/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash, createPublicKey, randomBytes } from 'crypto';
import type { Application } from '@nocobase/server';
import type { Model, Repository } from '@nocobase/database';
import type { Handlers, ResourcerContext } from '@nocobase/resourcer';
import {
  assertMinimumRsaKeySize,
  generateRawKeyPair,
  MIN_MODERN_RSA_BITS,
  type RawKeyKind,
  sha256Hex,
} from '../services/crypto-core';
import {
  type CryptoKeyKind,
  generateKeyId,
  type KeyPurpose,
  normalizeKeyPurposeForKind,
  type SecretBackendType,
} from '../services/key-lifecycle';
import {
  generatePqcKeyPair,
  isPqcArmoredPublicKey,
  type PqcKeyKind,
  validateAndFingerprintPqcPublic,
} from '../services/pqc-hybrid';
import { generateSshKey, pemToOpenSshPublic } from '../services/ssh-key-service';
import { generatePgpKey } from '../services/pgp-service';
import { loadOpenpgp, loadSshpk } from '../services/lazy-loaders';
import type { KeyMaterialInput } from '../services/load-key-material';
import { loadRawMaterial } from '../services/load-key-material';
import { CryptoToolkitHttpError } from '../http-error';

type Kind = CryptoKeyKind;
type Direction = 'own' | 'partner';
type Purpose = KeyPurpose;
type PublicFormat = 'pem' | 'openpgp' | 'openssh';

const PRIVATE_MATERIAL_RE = /-----BEGIN [^-]*PRIVATE KEY( BLOCK)?-----/;
const GENERATED_ENV_PREFIX = 'CRYPTO_TOOLKIT_';
const ENV_BASENAME_RE = /^[A-Z][A-Z0-9_]{0,47}$/;

const VALID_PGP_KINDS: Kind[] = ['pgp-rsa4096', 'pgp-curve25519'];
const VALID_RAW_KINDS: RawKeyKind[] = ['rsa-4096', 'rsa-3072', 'ed25519', 'x25519', 'ecdsa-p256', 'ecdsa-p384'];
const VALID_PQC_KINDS: PqcKeyKind[] = ['x25519-mlkem768', 'mldsa65', 'ed25519-mldsa65'];
const VALID_SSH_KINDS: Kind[] = ['ssh-ed25519', 'ssh-rsa'];
const VALID_SYMMETRIC_KINDS: Kind[] = ['aes-256', 'chacha20-poly1305'];
const ALL_KINDS: Kind[] = [
  ...VALID_PQC_KINDS,
  ...VALID_RAW_KINDS,
  ...VALID_SYMMETRIC_KINDS,
  ...VALID_PGP_KINDS,
  ...VALID_SSH_KINDS,
];

type CryptoKeysRepo = Repository;

function badRequest(message: string): never {
  throw new CryptoToolkitHttpError(400, 'CRYPTOTOOLKIT_BAD_REQUEST', message);
}

function notFound(message: string): never {
  throw new CryptoToolkitHttpError(404, 'CRYPTOTOOLKIT_NOT_FOUND', message);
}

function readBody(ctx: ResourcerContext): Record<string, unknown> {
  const body = ctx.request?.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  return {};
}

function generatedEnvNames(baseName: string): { privateName: string; publicName: string } {
  if (!ENV_BASENAME_RE.test(baseName)) {
    throw new Error('envVarName must use uppercase letters, digits, and underscores, and start with a letter');
  }
  const prefix = `${GENERATED_ENV_PREFIX}${baseName}`;
  return { privateName: `${prefix}_PRIVATE`, publicName: `${prefix}_PUBLIC` };
}

function sanitizeEnvBaseName(raw: string): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .replace(/^[^A-Z]+/, 'K_');
  return (cleaned || 'KEY').slice(0, 44);
}

function isGeneratedPrivateEnvName(name: string): boolean {
  return new RegExp(`^${GENERATED_ENV_PREFIX}[A-Z][A-Z0-9_]{0,47}_PRIVATE$`).test(name);
}

async function ensureSecretEnv(app: Application, name: string, value: string, transaction: unknown): Promise<void> {
  const repo = app.db.getRepository('environmentVariables');
  const existing = await repo.findOne({ filter: { name }, transaction } as never);
  if (existing) {
    badRequest(`environment variable '${name}' already exists`);
  }
  await repo.create({ values: { name, type: 'secret', value }, transaction } as never);
}

async function deleteGeneratedEnvPair(app: Application, privateName: string): Promise<void> {
  if (!isGeneratedPrivateEnvName(privateName)) return;
  try {
    await app.db.getRepository('environmentVariables').destroy({
      filter: { name: { $in: [privateName, privateName.replace(/_PRIVATE$/, '_PUBLIC')] } },
    });
  } catch (error) {
    (app as unknown as { log?: { warn: (m: string) => void } }).log?.warn?.(
      `failed to delete generated crypto environment variables: ${(error as Error).message}`,
    );
  }
}

interface GeneratedMaterial {
  publicMaterial: string;
  publicFormat: PublicFormat;
  privateMaterial: string;
  fingerprint: string;
}

async function generateForKind(
  kind: Kind,
  passphrase: string | undefined,
  envVarComment: string,
): Promise<GeneratedMaterial> {
  if ((VALID_PQC_KINDS as string[]).includes(kind)) {
    const pqc = generatePqcKeyPair(kind as PqcKeyKind);
    return {
      publicMaterial: pqc.publicPem,
      publicFormat: 'pem',
      privateMaterial: pqc.privatePem,
      fingerprint: pqc.fingerprint,
    };
  }
  if (VALID_PGP_KINDS.includes(kind)) {
    const isRsa = kind === 'pgp-rsa4096';
    const result = await generatePgpKey({
      userIds: [{ name: envVarComment }],
      type: isRsa ? 'rsa' : 'ecc',
      curve: 'curve25519',
      rsaBits: 4096,
      passphrase,
    });
    const fingerprint = await fingerprintPgp(result.publicKey);
    return {
      publicMaterial: result.publicKey,
      publicFormat: 'openpgp',
      privateMaterial: result.privateKey,
      fingerprint,
    };
  }
  if ((VALID_RAW_KINDS as string[]).includes(kind)) {
    const { publicKey, publicPem, privatePem } = generateRawKeyPair(kind as RawKeyKind);
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const fp = sha256Hex(Buffer.isBuffer(der) ? der : Buffer.from(der));
    return {
      publicMaterial: publicPem,
      publicFormat: 'pem',
      privateMaterial: privatePem,
      fingerprint: 'SHA256:' + fp,
    };
  }
  if (VALID_SSH_KINDS.includes(kind)) {
    const pair = generateSshKey(kind === 'ssh-rsa' ? 'rsa-4096' : 'ed25519', envVarComment);
    return {
      publicMaterial: pair.publicOpenSsh,
      publicFormat: 'openssh',
      privateMaterial: pair.privateOpenSsh,
      fingerprint: pair.fingerprint,
    };
  }
  if (VALID_SYMMETRIC_KINDS.includes(kind)) {
    const keyBytes = randomBytes(32);
    const base64Key = keyBytes.toString('base64');
    const fp = sha256Hex(keyBytes);
    keyBytes.fill(0);
    return {
      publicMaterial: 'symmetric-key-managed-in-secret-backend',
      publicFormat: 'pem',
      privateMaterial: base64Key,
      fingerprint: 'SHA256:' + fp,
    };
  }
  throw new Error(`Unknown kind: ${kind}`);
}

async function fingerprintPgp(armoredPublic: string): Promise<string> {
  const openpgp = await loadOpenpgp();
  const pk = await openpgp.readKey({ armoredKey: armoredPublic });
  return pk.getFingerprint().toUpperCase();
}

async function fingerprintPem(pem: string): Promise<string> {
  try {
    const pk = createPublicKey(pem);
    const der = pk.export({ type: 'spki', format: 'der' });
    const buf = Buffer.isBuffer(der) ? der : Buffer.from(der as ArrayBuffer);
    return 'SHA256:' + sha256Hex(buf);
  } catch {
    return 'SHA256:' + createHash('sha256').update(pem).digest('hex');
  }
}

function inferPemKind(publicKeyPem: string): Kind {
  const pk = createPublicKey(publicKeyPem);
  assertMinimumRsaKeySize(pk, MIN_MODERN_RSA_BITS);
  switch (pk.asymmetricKeyType) {
    case 'ed25519':
      return 'ed25519';
    case 'x25519':
      return 'x25519';
    case 'ec': {
      const curve = pk.asymmetricKeyDetails?.namedCurve;
      if (curve === 'secp384r1' || curve === 'P-384') return 'ecdsa-p384';
      return 'ecdsa-p256';
    }
    case 'rsa':
    case 'rsa-pss': {
      const bits = pk.asymmetricKeyDetails?.modulusLength ?? 4096;
      return bits >= 4096 ? 'rsa-4096' : 'rsa-3072';
    }
    default:
      return 'rsa-4096';
  }
}

function checkNotPrivate(value: string, field: string) {
  if (PRIVATE_MATERIAL_RE.test(value)) {
    throw new CryptoToolkitHttpError(
      400,
      'CRYPTOTOOLKIT_BAD_REQUEST',
      `${field} contains private key material. Partners get public material only; import does not accept private keys for direction='partner'.`,
    );
  }
}

function getCurrentUserId(ctx: ResourcerContext): number | null {
  const stateUser = ctx.state?.currentUser as { id?: number } | undefined;
  if (stateUser?.id != null) return Number(stateUser.id);
  const user = ctx.auth?.user as { id?: number } | undefined;
  return user?.id != null ? Number(user.id) : null;
}

export function registerCryptoKeysResource(app: Application): void {
  const handlers: Handlers = {
    async generate(ctx, next) {
      const body = readBody(ctx);
      const name = String(body.name ?? '').trim();
      const kind = body.kind as Kind | undefined;
      const direction: Direction = (body.direction as Direction) ?? 'own';
      const requestedPurpose = typeof body.purpose === 'string' ? body.purpose : undefined;
      const passphrase = typeof body.passphrase === 'string' && body.passphrase ? body.passphrase : undefined;
      const saveToEnv = Boolean(body.saveToEnv);
      const envVarName = typeof body.envVarName === 'string' ? body.envVarName.trim() : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName : '';
      const keyGroup = typeof body.keyGroup === 'string' && body.keyGroup.trim() ? body.keyGroup.trim() : name;
      const secretBackend: SecretBackendType =
        body.secretBackend === 'hashicorp-vault' ? 'hashicorp-vault' : 'nocobase-env';
      const vaultSecretKey = typeof body.vaultSecretKey === 'string' ? body.vaultSecretKey.trim() : null;
      const expiresAt = typeof body.expiresAt === 'string' && body.expiresAt ? new Date(body.expiresAt) : null;

      if (!name) return badRequest('name is required');
      if (!kind) return badRequest('kind is required');
      if (!ALL_KINDS.includes(kind)) return badRequest(`kind must be one of: ${ALL_KINDS.join(', ')}`);
      if (direction === 'partner') return badRequest('Cannot generate a partner key; use import instead');
      if (saveToEnv && !envVarName) return badRequest('saveToEnv=true requires envVarName');
      if (saveToEnv && !ENV_BASENAME_RE.test(envVarName)) {
        return badRequest('envVarName must use uppercase letters, digits, and underscores, and start with a letter');
      }
      if (secretBackend === 'hashicorp-vault' && !vaultSecretKey) {
        return badRequest('vaultSecretKey is required when secretBackend="hashicorp-vault"');
      }

      let purpose: Purpose;
      try {
        purpose = normalizeKeyPurposeForKind(kind, requestedPurpose, Boolean(body.strictPurposeSeparation));
      } catch (error) {
        return badRequest((error as Error).message);
      }

      const repo: CryptoKeysRepo = app.db.getRepository('cryptoKeys');
      const existing = await repo.findOne({ filter: { name } });
      if (existing) return badRequest(`cryptoKey '${name}' already exists`);

      const userId = getCurrentUserId(ctx);
      if (userId === null) return badRequest('an authenticated user is required');
      const envNames = saveToEnv ? generatedEnvNames(envVarName) : undefined;
      const kid = typeof body.kid === 'string' && body.kid.trim() ? body.kid.trim() : generateKeyId('ktk');

      const envVarComment = envNames?.privateName ?? `${name}@nocobase-crypto-toolkit`;
      const generated = await generateForKind(kind, passphrase, envVarComment);

      const values = {
        name,
        kid,
        keyGroup,
        version: 1,
        lifecycleState: 'active',
        displayName,
        kind,
        direction,
        purpose,
        fingerprint: generated.fingerprint,
        publicMaterial: generated.publicMaterial,
        publicFormat: generated.publicFormat,
        secretBackend,
        privateEnvVar: envNames?.privateName ?? null,
        vaultSecretKey: vaultSecretKey || null,
        expiresAt,
        encryptionCount: 0,
        enabled: true,
        createdById: userId,
        updatedById: userId,
      };
      const row = (
        envNames
          ? await app.db.sequelize.transaction(async (transaction) => {
              await ensureSecretEnv(app, envNames.privateName, generated.privateMaterial, transaction);
              await ensureSecretEnv(app, envNames.publicName, generated.publicMaterial, transaction);
              if (passphrase) {
                await ensureSecretEnv(app, envNames.privateName + '_PASSPHRASE', passphrase, transaction);
              }
              return repo.create({ values, transaction } as never);
            })
          : await repo.create({ values } as never)
      ) as Model;

      ctx.body = {
        ok: true,
        key: row.toJSON(),
        kid,
        publicMaterial: generated.publicMaterial,
        publicFormat: generated.publicFormat,
        fingerprint: generated.fingerprint,
        privateMaterial: generated.privateMaterial,
        savedToEnv: saveToEnv,
        envVarName: envNames?.privateName ?? null,
      };
      await next();
    },

    async importKey(ctx, next) {
      const body = readBody(ctx);
      const name = String(body.name ?? '').trim();
      const direction: Direction = ((body.direction as Direction) ?? 'partner') as Direction;
      const requestedPurpose = typeof body.purpose === 'string' ? body.purpose : undefined;
      const displayName = typeof body.displayName === 'string' ? body.displayName : '';
      const kindHint = body.kind as Kind | undefined;
      const key = body.key as KeyMaterialInput | undefined;
      const keyGroup = typeof body.keyGroup === 'string' && body.keyGroup.trim() ? body.keyGroup.trim() : name;

      if (!name) return badRequest('name is required');
      if (direction !== 'partner') return badRequest("import only accepts direction='partner'");
      if (!key) return badRequest('key is required');

      const userId = getCurrentUserId(ctx);
      if (userId === null) return badRequest('an authenticated user is required');
      const loaded = await loadRawMaterial(app, key, { attachmentOwnerId: userId });
      const materialText = loaded.buffer.toString('utf8');
      checkNotPrivate(materialText, 'key');

      let publicMaterial = materialText;
      let publicFormat: PublicFormat = 'pem';
      let fingerprint = '';
      let detectedKind: Kind | undefined;

      const low = materialText.trim();
      if (/-----BEGIN CERTIFICATE-----/.test(low)) {
        return badRequest('X.509 certificates are not supported — import a public key (PEM, OpenPGP, or OpenSSH)');
      }
      if (isPqcArmoredPublicKey(low)) {
        try {
          const pqc = validateAndFingerprintPqcPublic(low);
          publicFormat = 'pem';
          publicMaterial = pqc.canonicalPublic;
          fingerprint = pqc.fingerprint;
          detectedKind = pqc.kind;
        } catch (error) {
          return badRequest(`could not parse PQC public key: ${(error as Error).message}`);
        }
      } else if (/-----BEGIN PGP PUBLIC KEY BLOCK-----/.test(low)) {
        publicFormat = 'openpgp';
        try {
          const openpgp = await loadOpenpgp();
          const parsedPgp = await openpgp.readKey({ armoredKey: low });
          const info = parsedPgp.getAlgorithmInfo();
          if (info.algorithm?.startsWith('rsa') && typeof info.bits === 'number' && info.bits < MIN_MODERN_RSA_BITS) {
            return badRequest(`PGP RSA key length ${info.bits} bits is below the minimum ${MIN_MODERN_RSA_BITS} bits`);
          }
          fingerprint = parsedPgp.getFingerprint().toUpperCase();
          detectedKind = info.algorithm?.startsWith('rsa') ? 'pgp-rsa4096' : 'pgp-curve25519';
        } catch (error) {
          if (error instanceof CryptoToolkitHttpError) throw error;
          return badRequest(`could not parse PGP public key: ${(error as Error).message}`);
        }
      } else if (/-----BEGIN/.test(low)) {
        let canonical: string;
        try {
          const parsedKey = createPublicKey(low);
          assertMinimumRsaKeySize(parsedKey, MIN_MODERN_RSA_BITS);
          canonical = parsedKey.export({ type: 'spki', format: 'pem' }) as string;
          detectedKind = inferPemKind(canonical);
        } catch (error) {
          return badRequest(`could not parse PEM public key: ${(error as Error).message}`);
        }
        publicFormat = 'pem';
        publicMaterial = canonical;
        fingerprint = await fingerprintPem(canonical);
      } else if (low.startsWith('ssh-') || low.startsWith('ecdsa-sha2-')) {
        publicFormat = 'openssh';
        try {
          const sshpk = await loadSshpk();
          const k = sshpk.parseKey(low, 'ssh');
          if (k.type === 'rsa' && k.size < MIN_MODERN_RSA_BITS) {
            return badRequest(`SSH RSA key length ${k.size} bits is below the minimum ${MIN_MODERN_RSA_BITS} bits`);
          }
          publicMaterial = k.toString('ssh', { comment: k.comment || `${name}@nocobase` });
          fingerprint = k.fingerprint('sha256').toString();
          detectedKind = k.type === 'rsa' ? 'ssh-rsa' : 'ssh-ed25519';
        } catch (error) {
          if (error instanceof CryptoToolkitHttpError) throw error;
          return badRequest(`could not parse OpenSSH public key: ${(error as Error).message}`);
        }
      } else {
        return badRequest(
          'Unrecognized key material — expected PEM, PQC armor, OpenPGP armored, or OpenSSH public line',
        );
      }

      const resolvedKind =
        kindHint ??
        detectedKind ??
        (publicFormat === 'openpgp' ? 'pgp-rsa4096' : publicFormat === 'openssh' ? 'ssh-ed25519' : 'rsa-4096');

      let purpose: Purpose;
      try {
        purpose = normalizeKeyPurposeForKind(resolvedKind, requestedPurpose, Boolean(body.strictPurposeSeparation));
      } catch (error) {
        return badRequest((error as Error).message);
      }

      const repo: CryptoKeysRepo = app.db.getRepository('cryptoKeys');
      const existing = await repo.findOne({ filter: { name } });
      if (existing) return badRequest(`cryptoKey '${name}' already exists`);

      const kid = typeof body.kid === 'string' && body.kid.trim() ? body.kid.trim() : generateKeyId('ktk');
      const row = (await repo.create({
        values: {
          name,
          kid,
          keyGroup,
          version: 1,
          lifecycleState: 'active',
          displayName,
          kind: resolvedKind,
          direction,
          purpose,
          fingerprint,
          publicMaterial,
          publicFormat,
          secretBackend: 'nocobase-env',
          encryptionCount: 0,
          enabled: true,
          createdById: userId,
          updatedById: userId,
        },
      } as never)) as Model;

      ctx.body = {
        ok: true,
        key: row.toJSON(),
        kid,
        fingerprint,
        publicFormat,
      };
      await next();
    },

    async rotate(ctx, next) {
      const body = readBody(ctx);
      const filterByTk = String(ctx.request?.query?.filterByTk ?? body.filterByTk ?? body.id ?? '').trim();
      if (!filterByTk) return badRequest('filterByTk is required to rotate a key');

      const userId = getCurrentUserId(ctx);
      if (userId === null) return badRequest('an authenticated user is required');

      const repo: CryptoKeysRepo = app.db.getRepository('cryptoKeys');
      const current = (await repo.findOne({ filter: { id: filterByTk } })) as Model | null;
      if (!current) return notFound(`cryptoKey ${filterByTk} not found`);
      if (current.get('direction') !== 'own') {
        return badRequest(
          'Only own Crypto Toolkit keys can be rotated automatically; import a new partner key version instead',
        );
      }

      const kind = String(current.get('kind')) as Kind;
      const purpose = normalizeKeyPurposeForKind(kind, String(current.get('purpose') ?? ''));
      const keyGroup = String(current.get('keyGroup') ?? current.get('name'));
      const nextVersion = Number(current.get('version') ?? 1) + 1;
      const nextName =
        typeof body.name === 'string' && body.name.trim() ? body.name.trim() : `${keyGroup}-v${nextVersion}`;
      const nextKid = generateKeyId('ktk');
      const hadManagedEnv = Boolean(current.get('privateEnvVar'));
      const saveToEnv = body.saveToEnv !== undefined ? Boolean(body.saveToEnv) : hadManagedEnv;
      const envBase = sanitizeEnvBaseName(`${keyGroup}_V${nextVersion}`);
      const envNames = saveToEnv ? generatedEnvNames(envBase) : undefined;
      const passphrase = typeof body.passphrase === 'string' && body.passphrase ? body.passphrase : undefined;

      const generated = await generateForKind(kind, passphrase, envNames?.privateName ?? `${nextName}@nocobase`);

      const newRow = await app.db.sequelize.transaction(async (transaction) => {
        await repo.update({
          filterByTk: current.get('id') as number,
          values: { lifecycleState: 'decrypt-verify-only', updatedById: userId },
          transaction,
        } as never);
        if (envNames) {
          await ensureSecretEnv(app, envNames.privateName, generated.privateMaterial, transaction);
          await ensureSecretEnv(app, envNames.publicName, generated.publicMaterial, transaction);
          if (passphrase) {
            await ensureSecretEnv(app, envNames.privateName + '_PASSPHRASE', passphrase, transaction);
          }
        }
        return (await repo.create({
          values: {
            name: nextName,
            kid: nextKid,
            keyGroup,
            version: nextVersion,
            lifecycleState: 'active',
            displayName: String(current.get('displayName') ?? ''),
            kind,
            direction: 'own',
            purpose,
            fingerprint: generated.fingerprint,
            publicMaterial: generated.publicMaterial,
            publicFormat: generated.publicFormat,
            secretBackend: 'nocobase-env',
            privateEnvVar: envNames?.privateName ?? null,
            encryptionCount: 0,
            enabled: true,
            createdById: userId,
            updatedById: userId,
          },
          transaction,
        } as never)) as Model;
      });

      ctx.body = {
        ok: true,
        previousKeyId: current.get('id'),
        previousState: 'decrypt-verify-only',
        key: newRow.toJSON(),
        kid: nextKid,
        publicMaterial: generated.publicMaterial,
        privateMaterial: saveToEnv ? undefined : generated.privateMaterial,
        savedToEnv: saveToEnv,
        envVarName: envNames?.privateName ?? null,
      };
      await next();
    },

    async exportKey(ctx, next) {
      const filterByTk = String(ctx.request?.query?.filterByTk ?? '');
      const format = String(ctx.request?.query?.format ?? 'pem') as 'pem' | 'openssh' | 'armored';
      if (!filterByTk) return badRequest('filterByTk is required');

      const repo = app.db.getRepository('cryptoKeys');
      const row = (await repo.findOne({ filter: { id: filterByTk } })) as Model | null;
      if (!row) return notFound(`cryptoKey ${filterByTk} not found`);

      const publicMaterial = String(row.get('publicMaterial') ?? '');
      const publicFormat = String(row.get('publicFormat') ?? 'pem');

      let content = publicMaterial;
      let filename = `${row.get('name')}-pub`;
      let contentType = 'application/x-pem-file';

      if (publicFormat === 'pem') {
        if (format === 'pem') {
          content = publicMaterial;
          filename += '.pem';
        } else if (format === 'openssh') {
          if (isPqcArmoredPublicKey(publicMaterial)) {
            return badRequest('Post-quantum public keys cannot be exported in OpenSSH format; use PEM');
          }
          content = pemToOpenSshPublic(publicMaterial, `${row.get('name')}@nocobase`);
          filename += '.pub';
          contentType = 'text/plain';
        } else {
          content = publicMaterial;
        }
      } else if (publicFormat === 'openpgp') {
        content = publicMaterial;
        filename += format === 'armored' ? '.asc' : '.pem';
        contentType = 'application/pgp-keys';
      } else if (publicFormat === 'openssh') {
        content = publicMaterial;
        filename += '.pub';
        contentType = 'text/plain';
        if (format === 'pem') {
          const sshpk = await loadSshpk();
          const key = sshpk.parseKey(publicMaterial, 'ssh');
          content = key.toString('pem');
          filename += '.pem';
          contentType = 'application/x-pem-file';
        }
      }

      ctx.body = {
        ok: true,
        filename,
        contentType,
        content,
        kid: row.get('kid'),
        fingerprint: row.get('fingerprint'),
      };
      await next();
    },

    async destroy(ctx, next) {
      const filterByTk = String(ctx.request?.query?.filterByTk ?? '');
      if (!filterByTk) return badRequest('filterByTk is required');
      const repo = app.db.getRepository('cryptoKeys');
      const row = (await repo.findOne({ filter: { id: filterByTk } })) as Model | null;
      if (row) {
        const envName = String(row.get('privateEnvVar') ?? '');
        if (envName) {
          await deleteGeneratedEnvPair(app, envName);
        }
      }
      await repo.destroy({ filter: { id: filterByTk } });
      ctx.body = { ok: true };
      await next();
    },
  };

  app.resourceManager.define({
    name: 'cryptoKeys',
    actions: handlers,
  });
}
