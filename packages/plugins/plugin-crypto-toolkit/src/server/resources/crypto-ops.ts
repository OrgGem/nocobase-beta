/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Application } from '@nocobase/server';
import type { Handlers, ResourcerContext } from '@nocobase/resourcer';
import type { Model, Repository } from '@nocobase/database';
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  isNcb2Container,
  ncb2Decrypt,
  ncb2Encrypt,
  sha256Hex,
} from '../services/crypto-core';
import { createCsr, createSelfSigned, inspectCert } from '../services/cert-service';
import {
  ARGON2ID_AUTH_MEMORY_KIB,
  ARGON2ID_MIN_MEMORY_KIB,
  type HashAlgorithm,
  hashHex,
  hashPasswordArgon2id,
  verifyPasswordArgon2id,
} from '../services/kdf-hash';
import { assertKeyAllowedForOperation, type CryptoKeyKind, resolveSecretMaterial } from '../services/key-lifecycle';
import {
  hybridEnvelopeDecrypt,
  hybridEnvelopeEncrypt,
  type HybridKemSuite,
  isNch2Container,
  isSignedFrame,
  type ModernSignatureAlgorithm,
  packSignedFrame,
  signModernDetached,
  unpackAndVerifySignedFrame,
  verifyModernDetached,
} from '../services/pqc-hybrid';
import { decryptAndVerify, encryptAndSign, signDetachedPgp, verifyDetachedPgp } from '../services/pgp-service';
import { openSshPrivateToPem, openSshPublicToPem } from '../services/ssh-key-service';
import { writeBufferAsAttachment } from '../services/attachment-helper';
import { logOperation } from '../services/operation-logger';
import type { KeyMaterialInput } from '../services/load-key-material';
import { CryptoToolkitHttpError } from '../http-error';
import { loadRawMaterial } from '../services/load-key-material';
import { unwrapWire } from '../services/gateway-crypto';

const MAX_PAYLOAD_BYTES = 200 * 1024 * 1024; // 200 MB

const SUPPORTED_SIGN_ALGORITHMS: ReadonlySet<string> = new Set([
  'rsa-pss-sha256',
  'ed25519',
  'ecdsa-p256-sha256',
  'ecdsa-p384-sha384',
  'ml-dsa-65',
  'ed25519-ml-dsa-65',
  'pgp-detached',
]);

const CHECKSUM_ALGORITHM_MAP: Record<string, HashAlgorithm> = {
  'sha-256': 'sha256',
  sha256: 'sha256',
  'sha-384': 'sha384',
  sha384: 'sha384',
  'sha-512': 'sha512',
  sha512: 'sha512',
  'sha3-256': 'sha3-256',
  'sha3-512': 'sha3-512',
  blake3: 'blake3',
};

function readBody(ctx: ResourcerContext): Record<string, unknown> {
  const body = ctx.request?.body;
  if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  return {};
}

function badRequest(message: string): never {
  throw new CryptoToolkitHttpError(400, 'CRYPTOTOOLKIT_BAD_REQUEST', message);
}

async function loadOwnKeyRowAndPrivateMaterial(
  app: Application,
  envVar: string | undefined,
  passphrase: string | undefined,
  requiredPurpose?: 'encrypt' | 'sign',
  stage: 'initiate' | 'consume' = 'initiate',
): Promise<{ row: Model; material: string; passphrase?: string }> {
  if (!envVar) badRequest('envVar is required');
  const repo: Repository = app.db.getRepository('cryptoKeys');
  const legacyBaseName = envVar.endsWith('_PRIVATE') ? envVar.slice(0, -'_PRIVATE'.length) : envVar;
  const row =
    ((await repo.findOne({ filter: { privateEnvVar: envVar } })) as Model | null) ??
    ((await repo.findOne({ filter: { privateEnvVar: legacyBaseName } })) as Model | null) ??
    ((await repo.findOne({ filter: { name: envVar } })) as Model | null);
  if (!row || row.get('direction') !== 'own' || row.get('enabled') === false) {
    badRequest(`private environment variable "${envVar}" is not an enabled Crypto Toolkit key`);
  }

  if (requiredPurpose) {
    try {
      assertKeyAllowedForOperation(row, requiredPurpose, stage);
    } catch (error) {
      badRequest((error as Error).message);
    }
  }

  let resolved: { material: string; passphrase?: string };
  try {
    resolved = await resolveSecretMaterial(app, row);
  } catch (error) {
    badRequest((error as Error).message);
  }
  const effectivePassphrase = passphrase ?? resolved.passphrase;
  const raw = resolved.material;

  if (effectivePassphrase && /-----BEGIN PGP PRIVATE KEY BLOCK-----/.test(raw)) {
    return { row, material: raw, passphrase: effectivePassphrase };
  }
  if (/-----BEGIN OPENSSH PRIVATE KEY-----/.test(raw)) {
    try {
      return { row, material: openSshPrivateToPem(raw), passphrase: effectivePassphrase };
    } catch (error) {
      badRequest(`could not parse OpenSSH private key in "${envVar}": ${(error as Error).message}`);
    }
  }
  return { row, material: raw, passphrase: effectivePassphrase };
}

function userId(ctx: ResourcerContext): number | null {
  const u = ctx.auth?.user as { id?: number } | undefined;
  return u?.id ?? null;
}

function requireUserId(ctx: ResourcerContext): number {
  const id = userId(ctx);
  if (id === null) badRequest('an authenticated user is required');
  return id;
}

async function logForCtx(
  app: Application,
  ctx: ResourcerContext,
  input: Parameters<typeof logOperation>[1],
): Promise<void> {
  await logOperation(app, { ...input, userId: userId(ctx) });
}

interface StorageOpts {
  outputFilename?: string;
  storageId?: number | string;
}

async function writeOutput(
  app: Application,
  ctx: ResourcerContext,
  buffer: Buffer,
  opts: StorageOpts & { baseFilename?: string; extension: string },
): Promise<{ attachmentId: number; url?: string; filename: string; size: number; sha256: string }> {
  const filename = opts.outputFilename ?? `${opts.baseFilename ?? 'crypto'}-${Date.now()}${opts.extension}`;
  const record = (await writeBufferAsAttachment(app, buffer, {
    filename,
    storageId: opts.storageId,
    createdById: requireUserId(ctx),
  })) as {
    id?: number;
    url?: unknown;
    get?: (field: string) => unknown;
    toJSON?: () => Record<string, unknown>;
  };
  const attachmentId = Number(
    record.get ? record.get('id') : typeof record.toJSON === 'function' ? record.toJSON().id : record.id,
  );
  if (!Number.isInteger(attachmentId)) {
    throw new CryptoToolkitHttpError(500, 'CRYPTOTOOLKIT_INTERNAL', 'file manager did not return an attachment id');
  }
  let url: string | undefined;
  try {
    const fresh = await app.db.getRepository('attachments').findOne({ filterByTk: attachmentId });
    const rawUrl = fresh?.get ? fresh.get('url') : (fresh as { url?: unknown } | null)?.url;
    if (typeof rawUrl === 'string' && rawUrl) url = rawUrl;
  } catch {
    // ignore — url fallback below
  }
  if (!url && opts.storageId != null) {
    const base = await app.db.getRepository('storages').findOne({ filterByTk: opts.storageId });
    const baseUrl = base?.get('baseUrl') as string | undefined;
    const recordFilename = String(
      record.get ? record.get('filename') : (typeof record.toJSON === 'function' ? record.toJSON().filename : '') || '',
    );
    if (baseUrl && recordFilename) {
      url = `${baseUrl}/${encodeURIComponent(recordFilename)}`;
    }
  }
  return {
    attachmentId,
    url,
    filename,
    size: buffer.length,
    sha256: sha256Hex(buffer),
  };
}

async function loadBuffer(ctx: ResourcerContext, input: KeyMaterialInput): Promise<Buffer> {
  const app = (ctx as unknown as { app: Application }).app;
  const loaded = await loadRawMaterial(app, input, {
    attachmentOwnerId: requireUserId(ctx),
    maxBytes: MAX_PAYLOAD_BYTES,
  });
  return loaded.buffer;
}

function isAesSecretObject(value: unknown): value is { key?: string; passphrase?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.key === 'string' || typeof record.passphrase === 'string';
}

function decodeBase64Key(value: string): Buffer | undefined {
  const normalized = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) || normalized.length % 4 !== 0) return undefined;
  const key = Buffer.from(normalized, 'base64');
  return key.length === 32 ? key : undefined;
}

async function loadAesSecret(ctx: ResourcerContext, input: unknown): Promise<{ key?: Buffer; passphrase?: string }> {
  if (isAesSecretObject(input)) {
    return {
      key: input.key ? Buffer.from(input.key, 'base64') : undefined,
      passphrase: input.passphrase,
    };
  }

  const app = (ctx as unknown as { app: Application }).app;
  const { buffer } = await loadRawMaterial(app, input as KeyMaterialInput, {
    attachmentOwnerId: requireUserId(ctx),
    maxBytes: MAX_PAYLOAD_BYTES,
  });
  if (buffer.length === 32) return { key: buffer };

  const text = buffer.toString('utf8').trim();
  if (!text) badRequest('AES secret is empty');
  return { key: decodeBase64Key(text), passphrase: decodeBase64Key(text) ? undefined : text };
}

async function loadKeyRowById(
  app: Application,
  id: number | string,
  requiredPurpose?: 'encrypt' | 'sign',
  stage: 'initiate' | 'consume' = 'initiate',
): Promise<Model> {
  const repo: Repository = app.db.getRepository('cryptoKeys');
  const row = (await repo.findOne({ filter: { id, enabled: true } })) as Model | null;
  if (!row) badRequest(`cryptoKey ${id} not found`);
  if (requiredPurpose) {
    try {
      assertKeyAllowedForOperation(row, requiredPurpose, stage);
    } catch (error) {
      badRequest((error as Error).message);
    }
  }
  return row;
}

function getStorage(body: Record<string, unknown>, field: string): number | string | undefined {
  const v = body[field];
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && String(v).trim() !== '' ? n : (v as number | string);
}

function inferSignAlgFromKind(kind: CryptoKeyKind): ModernSignatureAlgorithm {
  switch (kind) {
    case 'ed25519':
    case 'ssh-ed25519':
      return 'ed25519';
    case 'ecdsa-p256':
      return 'ecdsa-p256-sha256';
    case 'ecdsa-p384':
      return 'ecdsa-p384-sha384';
    case 'mldsa65':
      return 'ml-dsa-65';
    case 'ed25519-mldsa65':
      return 'ed25519-ml-dsa-65';
    default:
      return 'rsa-pss-sha256';
  }
}

export function registerCryptoOpsResource(app: Application): void {
  const handlers: Handlers = {
    async encrypt(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const algorithm = String(body.algorithm ?? '');
      const outputFilename = typeof body.outputFilename === 'string' ? body.outputFilename : undefined;
      const storageId = getStorage(body, 'storageId');
      const aad = typeof body.aad === 'string' && body.aad ? Buffer.from(body.aad, 'utf8') : undefined;

      let output: Awaited<ReturnType<typeof writeOutput>>;
      let inputBytes = 0;
      const keyId: number | null = null;
      let partnerKeyId: number | null = null;

      try {
        if (
          !['aes-256-gcm', 'chacha20-poly1305', 'pgp', 'hpke-x25519-mlkem768', 'x25519', 'rsa-oaep'].includes(algorithm)
        ) {
          badRequest(
            'algorithm must be one of: aes-256-gcm, chacha20-poly1305, hpke-x25519-mlkem768, x25519, rsa-oaep, pgp',
          );
        }

        let payload = await loadBuffer(ctx, body.payload as KeyMaterialInput);
        inputBytes = payload.length;

        // Optional inner Sign-then-Encrypt with mandatory recipientId (`aud`) for non-PGP algorithms.
        if (algorithm !== 'pgp' && typeof body.signerEnvVar === 'string' && body.signerEnvVar.trim()) {
          const recipientId = typeof body.recipientId === 'string' ? body.recipientId.trim() : '';
          if (!recipientId) {
            badRequest('recipientId (aud) is required when combining signing and encryption (Sign-then-Encrypt)');
          }
          const signer = await loadOwnKeyRowAndPrivateMaterial(
            app,
            body.signerEnvVar,
            body.passphrase as string | undefined,
            'sign',
            'initiate',
          );
          const sigAlg = inferSignAlgFromKind(String(signer.row.get('kind')) as CryptoKeyKind);
          payload = packSignedFrame({
            plaintext: payload,
            algorithm: sigAlg,
            signerPrivateKey: signer.material,
            signerPassphrase: signer.passphrase,
            signerKid: String(signer.row.get('kid') ?? signer.row.get('name')),
            recipientId,
          });
        }

        if (algorithm === 'aes-256-gcm' || algorithm === 'chacha20-poly1305') {
          if (!body.secret) badRequest('secret is required for symmetric AEAD encryption');
          const secret = await loadAesSecret(ctx, body.secret);
          const useV2 =
            algorithm === 'chacha20-poly1305' || body.containerVersion === 'v2' || Boolean(aad) || Boolean(body.kid);
          const buf = useV2
            ? await ncb2Encrypt({
                plaintext: payload,
                algorithm: algorithm === 'chacha20-poly1305' ? 'chacha20-poly1305' : 'aes-256-gcm',
                key: secret.key,
                passphrase: secret.passphrase,
                useHkdfSubkey: Boolean(body.useHkdfSubkey),
                kid: typeof body.kid === 'string' ? body.kid : undefined,
                aad,
              })
            : aesGcmEncrypt(payload, secret);
          output = await writeOutput(app, ctx, buf, {
            outputFilename,
            storageId,
            baseFilename: 'encrypted',
            extension: useV2 ? '.ncb2' : '.ncb1',
          });
        } else if (algorithm === 'hpke-x25519-mlkem768' || algorithm === 'x25519' || algorithm === 'rsa-oaep') {
          const recipientKeyIds = Array.isArray(body.recipientKeyIds)
            ? (body.recipientKeyIds as Array<number | string>).map((v) => Number(v))
            : body.recipientKeyId != null
              ? [Number(body.recipientKeyId)]
              : [];
          if (recipientKeyIds.length === 0) {
            badRequest('recipientKeyId (or recipientKeyIds) is required for hybrid encryption');
          }
          const recipientRow = await loadKeyRowById(app, recipientKeyIds[0], 'encrypt', 'initiate');
          const pubFormat = String(recipientRow.get('publicFormat') ?? 'pem');
          if (pubFormat === 'openpgp') {
            badRequest('OpenPGP keys require algorithm="pgp"; select a PEM/PQC public key for hybrid KEM+DEM');
          }
          let pubMaterial = String(recipientRow.get('publicMaterial') ?? '');
          if (pubFormat === 'openssh') {
            pubMaterial = openSshPublicToPem(pubMaterial);
          }
          const suite: HybridKemSuite =
            algorithm === 'hpke-x25519-mlkem768'
              ? 'X25519MLKEM768-AES256GCM'
              : algorithm === 'x25519'
                ? 'X25519-AES256GCM'
                : 'RSAOAEP256-AES256GCM';
          let buf: Buffer;
          try {
            buf = hybridEnvelopeEncrypt({
              suite,
              plaintext: payload,
              recipientPublicKey: pubMaterial,
              kid: String(recipientRow.get('kid') ?? recipientRow.get('name')),
              aad,
            });
          } catch (error) {
            badRequest(`Hybrid encryption failed: ${(error as Error).message}`);
          }
          partnerKeyId = recipientKeyIds[0];
          output = await writeOutput(app, ctx, buf, {
            outputFilename,
            storageId,
            baseFilename: 'encrypted',
            extension: '.nch2',
          });
        } else {
          const recipientKeyIds = Array.isArray(body.recipientKeyIds)
            ? (body.recipientKeyIds as Array<number | string>).map((v) => Number(v))
            : [];
          if (recipientKeyIds.length === 0) badRequest('recipientKeyIds is required for PGP');

          const recipients: Array<{ armored: string }> = [];
          for (const rid of recipientKeyIds) {
            const row = await loadKeyRowById(app, rid, 'encrypt', 'initiate');
            if (String(row.get('publicFormat') ?? '') !== 'openpgp') {
              badRequest(`cryptoKey ${rid} is not an OpenPGP key`);
            }
            recipients.push({ armored: String(row.get('publicMaterial') ?? '') });
          }
          let signerKey: { armored: string; passphrase?: string } | undefined;
          if (typeof body.signerEnvVar === 'string' && body.signerEnvVar) {
            const signer = await loadOwnKeyRowAndPrivateMaterial(
              app,
              body.signerEnvVar,
              body.passphrase as string | undefined,
              'sign',
              'initiate',
            );
            signerKey = { armored: signer.material, passphrase: signer.passphrase };
          }
          let ciphertext: Uint8Array;
          try {
            ciphertext = await encryptAndSign({ data: payload, recipientKeys: recipients, signerKey });
          } catch (error) {
            badRequest(`PGP encryption failed: ${(error as Error).message}`);
          }
          output = await writeOutput(app, ctx, Buffer.from(ciphertext), {
            outputFilename,
            storageId,
            baseFilename: 'encrypted',
            extension: '.pgp',
          });
          partnerKeyId = recipientKeyIds[0] ?? null;
        }
      } catch (error) {
        await logForCtx(app, ctx, {
          action: 'encrypt',
          status: 'error',
          algorithm,
          errorMessage: (error as Error).message,
          inputBytes,
          durationMs: Date.now() - started,
        });
        throw error;
      }
      await logForCtx(app, ctx, {
        action: 'encrypt',
        status: 'success',
        algorithm,
        keyId,
        partnerKeyId,
        inputBytes,
        outputBytes: output.size,
        outputSha256: output.sha256,
        outputAttachmentId: output.attachmentId,
        durationMs: Date.now() - started,
      });
      ctx.body = { ok: true, algorithm, ...output };
      await next();
    },

    async decrypt(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const algorithm = String(body.algorithm ?? '');
      const outputFilename = typeof body.outputFilename === 'string' ? body.outputFilename : undefined;
      const storageId = getStorage(body, 'storageId');
      const aad = typeof body.aad === 'string' && body.aad ? Buffer.from(body.aad, 'utf8') : undefined;

      let output: Awaited<ReturnType<typeof writeOutput>>;
      let inputBytes = 0;
      const keyId: number | null = null;
      let partnerKeyId: number | null = null;
      let signatureValid: boolean | null = null;
      let signerFingerprints: string[] = [];

      try {
        if (
          !['aes-256-gcm', 'chacha20-poly1305', 'pgp', 'hpke-x25519-mlkem768', 'x25519', 'rsa-oaep'].includes(algorithm)
        ) {
          badRequest(
            'algorithm must be one of: aes-256-gcm, chacha20-poly1305, hpke-x25519-mlkem768, x25519, rsa-oaep, pgp',
          );
        }

        const rawPayload = await loadBuffer(ctx, body.payload as KeyMaterialInput);
        const { container: payload } = unwrapWire(rawPayload);
        inputBytes = payload.length;

        const verifyInnerFrameIfNeeded = async (decrypted: Buffer): Promise<Buffer> => {
          const verifyKeyIds = Array.isArray(body.verifyKeyIds)
            ? (body.verifyKeyIds as Array<number | string>).map((v) => Number(v))
            : body.verifyKeyId != null
              ? [Number(body.verifyKeyId)]
              : [];
          if (verifyKeyIds.length === 0 && !isSignedFrame(decrypted)) {
            return decrypted;
          }
          if (verifyKeyIds.length > 0 && !isSignedFrame(decrypted)) {
            badRequest('Decrypted payload is not signed (missing Sign-then-Encrypt inner frame)');
          }
          if (verifyKeyIds.length === 0) {
            badRequest('Payload contains a signed inner frame; provide verifyKeyId to verify the sender');
          }
          const verifyRow = await loadKeyRowById(app, verifyKeyIds[0], 'sign', 'consume');
          partnerKeyId = verifyKeyIds[0];
          let verifyPub = String(verifyRow.get('publicMaterial') ?? '');
          if (String(verifyRow.get('publicFormat') ?? '') === 'openssh') {
            verifyPub = openSshPublicToPem(verifyPub);
          }
          try {
            const unpacked = unpackAndVerifySignedFrame({
              frame: decrypted,
              verifierPublicKey: verifyPub,
              expectedRecipientId: typeof body.expectedRecipientId === 'string' ? body.expectedRecipientId : undefined,
            });
            signatureValid = true;
            if (verifyRow.get('fingerprint')) {
              signerFingerprints = [String(verifyRow.get('fingerprint'))];
            }
            return unpacked.plaintext;
          } catch (error) {
            badRequest(`Signature verification failed: ${(error as Error).message}`);
          }
        };

        if (algorithm === 'aes-256-gcm' || algorithm === 'chacha20-poly1305') {
          if (!body.secret) badRequest('secret is required for symmetric AEAD decryption');
          const secret = await loadAesSecret(ctx, body.secret);
          let plain: Buffer;
          try {
            if (isNcb2Container(payload)) {
              plain = (await ncb2Decrypt(payload, secret, { aad })).plaintext;
            } else {
              plain = aesGcmDecrypt(payload, secret);
            }
          } catch (error) {
            badRequest(`AEAD decryption failed: ${(error as Error).message}`);
          }
          plain = await verifyInnerFrameIfNeeded(plain);
          output = await writeOutput(app, ctx, plain, {
            outputFilename,
            storageId,
            baseFilename: 'decrypted',
            extension: '.bin',
          });
        } else if (
          algorithm === 'hpke-x25519-mlkem768' ||
          algorithm === 'x25519' ||
          algorithm === 'rsa-oaep' ||
          isNch2Container(payload)
        ) {
          const envVar = String(body.privateEnvVar ?? '');
          const passphrase = typeof body.passphrase === 'string' ? body.passphrase : undefined;
          if (!envVar) badRequest('privateEnvVar is required for hybrid decryption');
          const own = await loadOwnKeyRowAndPrivateMaterial(app, envVar, passphrase, 'encrypt', 'consume');
          let plain: Buffer;
          try {
            plain = hybridEnvelopeDecrypt(payload, own.material, { passphrase: own.passphrase, aad }).plaintext;
          } catch (error) {
            badRequest(`Hybrid decryption failed: ${(error as Error).message}`);
          }
          plain = await verifyInnerFrameIfNeeded(plain);
          output = await writeOutput(app, ctx, plain, {
            outputFilename,
            storageId,
            baseFilename: 'decrypted',
            extension: '.bin',
          });
        } else {
          const envVar = String(body.privateEnvVar ?? '');
          const passphrase = typeof body.passphrase === 'string' ? body.passphrase : undefined;
          if (!envVar) badRequest('privateEnvVar is required for PGP');
          const own = await loadOwnKeyRowAndPrivateMaterial(app, envVar, passphrase, 'encrypt', 'consume');

          let verificationKeys: Array<{ armored: string }> | undefined;
          if (Array.isArray(body.verifyKeyIds) && body.verifyKeyIds.length > 0) {
            const ids = (body.verifyKeyIds as Array<number | string>).map((v) => Number(v));
            verificationKeys = [];
            for (const id of ids) {
              const row = await loadKeyRowById(app, id, 'sign', 'consume');
              verificationKeys.push({ armored: String(row.get('publicMaterial') ?? '') });
            }
            partnerKeyId = ids[0] ?? null;
          }

          let r: Awaited<ReturnType<typeof decryptAndVerify>>;
          try {
            r = await decryptAndVerify({
              data: payload,
              privateKey: { armored: own.material, passphrase: own.passphrase },
              verificationKeys,
            });
          } catch (error) {
            badRequest(`PGP decryption failed: ${(error as Error).message}`);
          }
          signatureValid = r.signatureValid;
          signerFingerprints = r.signerFingerprints;
          output = await writeOutput(app, ctx, Buffer.from(r.data), {
            outputFilename,
            storageId,
            baseFilename: 'decrypted',
            extension: '.bin',
          });
        }
      } catch (error) {
        await logForCtx(app, ctx, {
          action: 'decrypt',
          status: 'error',
          algorithm,
          errorMessage: (error as Error).message,
          inputBytes,
          durationMs: Date.now() - started,
        });
        throw error;
      }
      await logForCtx(app, ctx, {
        action: 'decrypt',
        status: 'success',
        algorithm,
        keyId,
        partnerKeyId,
        inputBytes,
        outputBytes: output.size,
        outputSha256: output.sha256,
        outputAttachmentId: output.attachmentId,
        durationMs: Date.now() - started,
      });
      ctx.body = {
        ok: true,
        algorithm,
        ...output,
        signatureValid,
        signerFingerprints,
      };
      await next();
    },

    async sign(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const algorithm = String(body.algorithm ?? '');
      if (!SUPPORTED_SIGN_ALGORITHMS.has(algorithm)) {
        badRequest(`Unsupported algorithm "${algorithm}"`);
      }
      const outputFilename = typeof body.outputFilename === 'string' ? body.outputFilename : undefined;
      const storageId = getStorage(body, 'storageId');
      const envVar = String(body.privateEnvVar ?? '');
      const passphrase = typeof body.passphrase === 'string' ? body.passphrase : undefined;
      if (!envVar) badRequest('privateEnvVar is required');

      const payload = await loadBuffer(ctx, body.payload as KeyMaterialInput);
      const inputBytes = payload.length;

      let output: Awaited<ReturnType<typeof writeOutput>>;
      try {
        const own = await loadOwnKeyRowAndPrivateMaterial(app, envVar, passphrase, 'sign', 'initiate');
        if (algorithm === 'pgp-detached') {
          const sig = await signDetachedPgp({
            data: payload,
            privateKey: { armored: own.material, passphrase: own.passphrase },
          });
          output = await writeOutput(app, ctx, Buffer.from(sig), {
            outputFilename,
            storageId,
            baseFilename: 'signature',
            extension: '.pgp',
          });
        } else {
          let sig: Buffer;
          try {
            sig = signModernDetached(payload, algorithm as ModernSignatureAlgorithm, own.material, own.passphrase);
          } catch (error) {
            badRequest(`Signing failed: ${(error as Error).message}`);
          }
          output = await writeOutput(app, ctx, sig, {
            outputFilename,
            storageId,
            baseFilename: 'signature',
            extension: '.sig',
          });
        }
      } catch (error) {
        await logForCtx(app, ctx, {
          action: 'sign',
          status: 'error',
          algorithm,
          errorMessage: (error as Error).message,
          inputBytes,
          durationMs: Date.now() - started,
        });
        throw error;
      }
      await logForCtx(app, ctx, {
        action: 'sign',
        status: 'success',
        algorithm,
        inputBytes,
        outputBytes: output.size,
        outputSha256: output.sha256,
        outputAttachmentId: output.attachmentId,
        durationMs: Date.now() - started,
      });
      ctx.body = { ok: true, algorithm, ...output };
      await next();
    },

    async verify(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const algorithm = String(body.algorithm ?? '');
      if (!SUPPORTED_SIGN_ALGORITHMS.has(algorithm)) {
        badRequest(`Unsupported algorithm "${algorithm}"`);
      }
      const verifyKeyId = Number(body.verifyKeyId ?? 0);
      if (!verifyKeyId) badRequest('verifyKeyId is required');
      const payload = await loadBuffer(ctx, body.payload as KeyMaterialInput);
      const signature = await loadBuffer(ctx, body.signature as KeyMaterialInput);
      const inputBytes = payload.length;

      let valid = false;
      let fingerprint: string | undefined;
      try {
        const keyRow = await loadKeyRowById(app, verifyKeyId, 'sign', 'consume');
        const publicFormat = String(keyRow.get('publicFormat') ?? 'pem');
        const armored = String(keyRow.get('publicMaterial') ?? '');
        if (algorithm === 'pgp-detached') {
          if (publicFormat !== 'openpgp') {
            badRequest('verify key is not an OpenPGP public key');
          }
          const r = await verifyDetachedPgp({ data: payload, signature, verificationKey: { armored } });
          valid = r.valid;
          fingerprint = r.fingerprint;
        } else {
          if (publicFormat === 'openpgp') {
            badRequest('OpenPGP key rows cannot be used with non-PGP signature verification');
          }
          let publicPem = armored;
          if (/^(ssh-|ecdsa-sha2-)/.test(armored.trim())) {
            try {
              publicPem = openSshPublicToPem(armored);
            } catch (error) {
              badRequest(`verify key is not a valid OpenSSH public key: ${(error as Error).message}`);
            }
          }
          valid = verifyModernDetached(payload, signature, algorithm as ModernSignatureAlgorithm, publicPem);
          fingerprint = String(keyRow.get('fingerprint') ?? '');
        }
      } catch (error) {
        await logForCtx(app, ctx, {
          action: 'verify',
          status: 'error',
          algorithm,
          keyId: verifyKeyId,
          errorMessage: (error as Error).message,
          inputBytes,
          durationMs: Date.now() - started,
        });
        throw error;
      }
      await logForCtx(app, ctx, {
        action: 'verify',
        status: valid ? 'success' : 'error',
        algorithm,
        keyId: verifyKeyId,
        inputBytes,
        durationMs: Date.now() - started,
      });
      ctx.body = { ok: true, valid, fingerprint, algorithm };
      await next();
    },

    async checksum(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const requestedAlg = String(body.algorithm ?? 'sha-256').toLowerCase();
      if (/^(md5|sha-?1)$/.test(requestedAlg)) {
        badRequest(`Weak digest algorithm "${requestedAlg}" is prohibited (MD5 and SHA-1 are banned)`);
      }
      const mapped = CHECKSUM_ALGORITHM_MAP[requestedAlg];
      if (!mapped) {
        badRequest(
          `Unsupported digest algorithm "${requestedAlg}". Supported: sha-256, sha-384, sha-512, sha3-256, sha3-512, blake3`,
        );
      }
      const payload = await loadBuffer(ctx, body.payload as KeyMaterialInput);
      const value = hashHex(mapped, payload);
      await logForCtx(app, ctx, {
        action: 'checksum',
        algorithm: requestedAlg,
        inputBytes: payload.length,
        outputSha256: mapped === 'sha256' ? value : sha256Hex(payload),
        durationMs: Date.now() - started,
      });
      ctx.body = { ok: true, algorithm: requestedAlg, value, size: payload.length };
      await next();
    },

    async argon2Hash(ctx, next) {
      requireUserId(ctx);
      const body = readBody(ctx);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!password) badRequest('password is required');
      const profile = String(body.profile ?? 'standard');
      const memoryKiB =
        body.memoryKiB != null
          ? Number(body.memoryKiB)
          : profile === 'dedicated-auth'
            ? ARGON2ID_AUTH_MEMORY_KIB
            : ARGON2ID_MIN_MEMORY_KIB;
      const timeCost = body.timeCost != null ? Number(body.timeCost) : profile === 'dedicated-auth' ? 3 : 2;
      const parallelism = body.parallelism != null ? Number(body.parallelism) : 1;
      let hash: string;
      try {
        hash = await hashPasswordArgon2id(password, { memoryKiB, timeCost, parallelism, keyLength: 32 });
      } catch (error) {
        badRequest((error as Error).message);
      }
      ctx.body = { ok: true, algorithm: 'argon2id', hash, memoryKiB, timeCost, parallelism };
      await next();
    },

    async argon2Verify(ctx, next) {
      requireUserId(ctx);
      const body = readBody(ctx);
      const password = typeof body.password === 'string' ? body.password : '';
      const hash = typeof body.hash === 'string' ? body.hash : '';
      if (!password || !hash) badRequest('password and hash are required');
      let valid: boolean;
      try {
        valid = await verifyPasswordArgon2id(password, hash);
      } catch (error) {
        badRequest((error as Error).message);
      }
      ctx.body = { ok: true, algorithm: 'argon2id', valid };
      await next();
    },

    async createCsr(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const envVar = String(body.privateEnvVar ?? '');
      const subject = (body.subject ?? {}) as Record<string, string>;
      const san = (body.san ?? undefined) as { dns?: string[]; ip?: string[]; email?: string[] } | undefined;
      const outputFilename = typeof body.outputFilename === 'string' ? body.outputFilename : undefined;
      const storageId = getStorage(body, 'storageId');
      if (!envVar) badRequest('privateEnvVar is required');

      const passphrase = typeof body.passphrase === 'string' ? body.passphrase : undefined;
      const own = await loadOwnKeyRowAndPrivateMaterial(app, envVar, passphrase);
      let csr: Awaited<ReturnType<typeof createCsr>>;
      try {
        csr = await createCsr({
          subject: { ...subject, commonName: subject.commonName ?? 'nocobase-crypto-toolkit' },
          san,
          privateKeyPem: own.material,
          passphrase: own.passphrase,
        });
      } catch (error) {
        badRequest(`CSR creation failed: ${(error as Error).message}`);
      }
      const buf = Buffer.from(csr.csrPem, 'utf8');
      const output = await writeOutput(app, ctx, buf, {
        outputFilename,
        storageId,
        baseFilename: 'request',
        extension: '.csr',
      });
      await logForCtx(app, ctx, {
        action: 'createCsr',
        algorithm: `csr-${subject.commonName ?? ''}`,
        outputAttachmentId: output.attachmentId,
        outputSha256: output.sha256,
        durationMs: Date.now() - started,
      });
      ctx.body = {
        ok: true,
        csrPem: csr.csrPem,
        publicKeyPem: csr.publicKeyPem,
        ...output,
      };
      await next();
    },

    async createSelfSigned(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const envVar = String(body.privateEnvVar ?? '');
      const subject = (body.subject ?? {}) as Record<string, string>;
      const san = (body.san ?? undefined) as { dns?: string[]; ip?: string[]; email?: string[] } | undefined;
      const validDays = Number(body.validDays ?? 365);
      const outputFilename = typeof body.outputFilename === 'string' ? body.outputFilename : undefined;
      const storageId = getStorage(body, 'storageId');
      if (!envVar) badRequest('privateEnvVar is required');

      const passphrase = typeof body.passphrase === 'string' ? body.passphrase : undefined;
      const own = await loadOwnKeyRowAndPrivateMaterial(app, envVar, passphrase);
      let cert: Awaited<ReturnType<typeof createSelfSigned>>;
      try {
        cert = await createSelfSigned({
          subject: { ...subject, commonName: subject.commonName ?? 'nocobase-crypto-toolkit' },
          san,
          privateKeyPem: own.material,
          passphrase: own.passphrase,
          validDays,
        });
      } catch (error) {
        badRequest(`Self-signed certificate creation failed: ${(error as Error).message}`);
      }
      const buf = Buffer.from(cert.certPem, 'utf8');
      const output = await writeOutput(app, ctx, buf, {
        outputFilename,
        storageId,
        baseFilename: subject.commonName ?? 'self-signed',
        extension: '.pem',
      });
      await logForCtx(app, ctx, {
        action: 'createSelfSigned',
        algorithm: 'x509',
        outputAttachmentId: output.attachmentId,
        outputSha256: output.sha256,
        durationMs: Date.now() - started,
      });
      ctx.body = {
        ok: true,
        ...cert,
        ...output,
      };
      await next();
    },

    async inspect(ctx, next) {
      const started = Date.now();
      const body = readBody(ctx);
      const certInput = body.cert as KeyMaterialInput | undefined;
      if (!certInput) badRequest('cert is required');
      try {
        const material = await loadBuffer(ctx, certInput);
        let source: string | Buffer = material.toString('utf8');
        if (!/-----BEGIN/.test(source) && material.length > 0 && material[0] === 0x30) source = material;
        const info = await inspectCert(source);
        await logForCtx(app, ctx, {
          action: 'inspect',
          algorithm: 'x509',
          inputBytes: material.length,
          durationMs: Date.now() - started,
        });
        ctx.body = { ok: true, ...info };
      } catch (error) {
        await logForCtx(app, ctx, {
          action: 'inspect',
          status: 'error',
          algorithm: 'x509',
          errorMessage: (error as Error).message,
          durationMs: Date.now() - started,
        });
        throw error;
      }
      await next();
    },
  };

  app.resourceManager.define({
    name: 'crypto',
    actions: handlers,
  });
}
