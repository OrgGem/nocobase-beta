/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createPublicKey } from 'crypto';
import type { Model } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import {
  aeadDecryptRaw,
  aeadEncryptRaw,
  aesGcmDecrypt,
  aesGcmEncrypt,
  aesGcmEncryptFields,
  type AesSecret,
  assembleAesContainer,
  assembleRsaHybridContainer,
  inspectNcb2Header,
  isNcb2Container,
  ncb2Decrypt,
  ncb2Encrypt,
  rsaHybridDecrypt,
  rsaHybridEncrypt,
  rsaHybridEncryptFields,
  type SymmetricAeadAlgorithm,
} from './crypto-core';
import {
  assertKeyAllowedForOperation,
  type CryptoKeyKind,
  type KeyRecordLike,
  recordSymmetricEncryptionUse,
  resolveKeyRecord,
  resolveSecretMaterial,
} from './key-lifecycle';
import { decryptAndVerify, encryptAndSign } from './pgp-service';
import {
  type AgilityAlgorithmId,
  formatAgilityEnvelope,
  hybridEnvelopeDecrypt,
  hybridEnvelopeEncrypt,
  type HybridKemSuite,
  inspectNch2Header,
  inspectSignedFrameMetadata,
  isNch2Container,
  isSignedFrame,
  type ModernSignatureAlgorithm,
  packSignedFrame,
  tryParseAgilityEnvelope,
  unpackAndVerifySignedFrame,
} from './pqc-hybrid';
import { loadSshpk } from './lazy-loaders';
import { resolveEnvVarAsync } from './resolve-env';

export type GatewayEncryptionMode =
  | 'none'
  | 'aes-256-gcm'
  | 'chacha20-poly1305'
  | 'pgp'
  | 'rsa-oaep'
  | 'hpke-x25519-mlkem768'
  | 'x25519';

export type GatewayWireFormat = 'binary' | 'json' | 'hybrid-json' | 'agility-json';

export interface GatewayEncryptedPayload {
  body: Buffer;
  contentType?: string;
  kid?: string;
}

export interface GatewayDecryptedPayload {
  body: Buffer;
  /** Plaintext content type carried by the JSON wire envelope or signed inner frame, when present. */
  contentType?: string;
  kid?: string;
  verifiedSignerKid?: string;
}

export interface GatewayEncryptOptions {
  mode: GatewayEncryptionMode;
  wireFormat: GatewayWireFormat;
  plaintext: Buffer;
  /** Plaintext content type to carry through the JSON envelope. */
  plaintextContentType?: string;
  /** Name of an environment variable holding the AES secret. */
  aesSecretEnvVar?: string;
  /** AES secret encrypted at rest via the application AES encryptor. */
  aesSecretEncrypted?: string;
  /** cryptoKeys row name (or keyGroup) holding an AES-256 or ChaCha20-Poly1305 symmetric key. */
  aesKeyName?: string;
  /** cryptoKeys row name holding the recipient OpenPGP public key. */
  pgpEncryptKeyName?: string;
  /** cryptoKeys row name holding the own OpenPGP sign key. */
  pgpSignKeyName?: string;
  /** cryptoKeys row name holding the partner RSA public key. */
  rsaEncryptKeyName?: string;
  /** cryptoKeys row name holding the partner HPKE (X25519+ML-KEM-768 or X25519) public key. */
  hybridEncryptKeyName?: string;
  /** Additional Authenticated Data context (e.g. route/method/partner binding). */
  aadContext?: string;
  /** Enable inner Sign-then-Encrypt before outer payload encryption (Section 4). */
  payloadSignEnabled?: boolean;
  /** Own signing key name (or keyGroup) with purpose="sign". */
  payloadSignKeyName?: string;
  /** Optional explicit signature algorithm override; inferred from key kind when omitted. */
  payloadSignAlgorithm?: ModernSignatureAlgorithm;
  /** Optional sender identifier (`iss`) embedded inside the signed inner frame. */
  senderId?: string;
  /** Mandatory recipient identifier (`aud` / `recipient_id`) when `payloadSignEnabled` is true. */
  recipientId?: string;
}

export interface GatewayDecryptOptions {
  mode: GatewayEncryptionMode;
  /** Raw wire bytes (binary container or JSON envelope). */
  data: Buffer;
  /** Content type of the incoming wire body, used to detect a JSON envelope. */
  contentType?: string;
  aesSecretEnvVar?: string;
  aesSecretEncrypted?: string;
  aesKeyName?: string;
  pgpDecryptKeyName?: string;
  /** When set, unsigned messages are rejected with a typed error. */
  pgpVerifyKeyName?: string;
  rsaDecryptKeyName?: string;
  hybridDecryptKeyName?: string;
  /** Expected AAD context bound during encryption. */
  aadContext?: string;
  /** Require and verify an inner Sign-then-Encrypt signature after outer decryption. */
  payloadVerifyKeyName?: string;
  /** Expected recipient identifier (`aud` / `recipient_id`) enforced on signed inner frames. */
  expectedRecipientId?: string;
}

export interface GatewayPrivateKeyMaterial {
  /** ASCII-armored private key or PEM. */
  material: string;
  passphrase?: string;
}

/** Error thrown for payload/key configuration problems in the gateway flow. */
export class GatewayCryptoError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 500) {
    super(message);
    this.name = 'GatewayCryptoError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function routeField(route: { get(name: string): unknown }, name: string): string | undefined {
  const value = route.get(name);
  return value == null || value === '' ? undefined : String(value);
}

function tryBase64To32Bytes(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) return null;
  try {
    const buffer = Buffer.from(trimmed, 'base64');
    return buffer.length === 32 ? buffer : null;
  } catch {
    return null;
  }
}

async function findCryptoKey(
  app: Application,
  query: { name?: string; kid?: string },
  label: string,
  purpose?: 'encrypt' | 'sign',
  stage: 'initiate' | 'consume' = 'initiate',
  direction?: 'own' | 'partner',
): Promise<Model> {
  if (!query.name && !query.kid) {
    throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', `Route is missing ${label}`, 500);
  }
  let key: Model | null;
  try {
    key = await resolveKeyRecord(app, query, { requiredPurpose: purpose, stage, direction });
  } catch (error) {
    throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', (error as Error).message, 500);
  }
  if (!key) {
    const ref = query.kid ?? query.name ?? label;
    throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', `Crypto Toolkit key "${ref}" not found or disabled`, 500);
  }
  return key;
}

/**
 * Resolve the own private key material for a cryptoKeys row (supports both
 * NocoBase secret environment variables and HashiCorp Vault secret mappings).
 */
export async function resolveOwnPrivateKeyMaterial(
  app: Application,
  keyRecord: KeyRecordLike,
): Promise<GatewayPrivateKeyMaterial> {
  try {
    return await resolveSecretMaterial(app, keyRecord);
  } catch (error) {
    throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', (error as Error).message, 500);
  }
}

export async function resolveSymmetricSecretWithMeta(
  app: Application,
  route: { get(name: string): unknown },
  options: { kid?: string; stage?: 'initiate' | 'consume' } = {},
): Promise<{ secret: AesSecret; kid: string; keyRecord?: Model }> {
  const aesKeyName = routeField(route, 'aesKeyName');
  if (options.kid || aesKeyName) {
    const keyRecord = await findCryptoKey(
      app,
      { kid: options.kid, name: aesKeyName },
      'a symmetric AEAD key',
      'encrypt',
      options.stage ?? 'initiate',
    );
    const { material } = await resolveOwnPrivateKeyMaterial(app, keyRecord);
    const asKey = tryBase64To32Bytes(material);
    const kid = String(keyRecord.get('kid') ?? keyRecord.get('name') ?? aesKeyName ?? 'sym-default');
    return {
      secret: asKey ? { key: asKey } : { passphrase: material },
      kid,
      keyRecord,
    };
  }

  const envVar = routeField(route, 'aesSecretEnvVar');
  let rawSecret: string | undefined;
  let fallbackKid = 'route-aes-secret';
  if (envVar) {
    rawSecret = await resolveEnvVarAsync(app, envVar);
    if (!rawSecret) {
      throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', `AES secret env variable "${envVar}" is not set`, 500);
    }
    fallbackKid = `env:${envVar}`;
  } else {
    const encrypted = routeField(route, 'aesSecret') ?? routeField(route, 'aesSecretEncrypted');
    if (!encrypted) {
      throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', 'Route has no AES secret configured', 500);
    }
    rawSecret = await app.aesEncryptor.decrypt(encrypted);
  }
  const asKey = tryBase64To32Bytes(rawSecret);
  return {
    secret: asKey ? { key: asKey } : { passphrase: rawSecret },
    kid: options.kid ?? fallbackKid,
  };
}

/**
 * Resolve an AES secret from a route record. Kept compatible with existing gateway callers.
 */
export async function resolveAesSecret(app: Application, route: { get(name: string): unknown }): Promise<AesSecret> {
  const resolved = await resolveSymmetricSecretWithMeta(app, route);
  return resolved.secret;
}

async function resolvePgpRecipientPublic(
  app: Application,
  name: string | undefined,
  purpose: 'encrypt' | 'sign' = 'encrypt',
  stage: 'initiate' | 'consume' = 'initiate',
): Promise<string> {
  const keyRecord = await findCryptoKey(app, { name }, 'a PGP encrypt/verify key', purpose, stage);
  const publicFormat = String(keyRecord.get('publicFormat') ?? '');
  if (publicFormat !== 'openpgp') {
    throw new GatewayCryptoError(
      'APIM_CRYPTO_CONFIG',
      `Crypto Toolkit key "${String(keyRecord.get('name'))}" is not an OpenPGP key (publicFormat="${publicFormat}")`,
      500,
    );
  }
  const armored = String(keyRecord.get('publicMaterial') ?? '');
  if (!armored) {
    throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', 'PGP encrypt/verify key has no public material', 500);
  }
  return armored;
}

async function resolveRsaPublicKey(app: Application, name: string | undefined): Promise<{ pem: string; kid: string }> {
  const keyRecord = await findCryptoKey(app, { name }, 'an RSA encrypt key', 'encrypt', 'initiate');
  const kid = String(keyRecord.get('kid') ?? keyRecord.get('name') ?? 'rsa-key');
  const publicFormat = String(keyRecord.get('publicFormat') ?? '');
  const pem = String(keyRecord.get('publicMaterial') ?? '');
  if (!pem) {
    throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', 'RSA encrypt key has no public material', 500);
  }
  if (publicFormat === 'openssh') {
    try {
      const sshpk = await loadSshpk();
      const parsed = sshpk.parseKey(pem, 'ssh');
      return { pem: parsed.toString('pem'), kid };
    } catch (error) {
      throw new GatewayCryptoError(
        'APIM_CRYPTO_CONFIG',
        `RSA encrypt key holds an unparseable OpenSSH public key: ${(error as Error).message}`,
        500,
      );
    }
  }
  if (publicFormat !== 'pem') {
    throw new GatewayCryptoError(
      'APIM_CRYPTO_CONFIG',
      `Crypto Toolkit key "${String(keyRecord.get('name'))}" is not a PEM key (publicFormat="${publicFormat}")`,
      500,
    );
  }
  let publicKey;
  try {
    publicKey = createPublicKey(pem);
  } catch (error) {
    throw new GatewayCryptoError(
      'APIM_CRYPTO_CONFIG',
      `RSA encrypt key public material is not a valid PEM key: ${(error as Error).message}`,
      500,
    );
  }
  if (publicKey.asymmetricKeyType !== 'rsa') {
    throw new GatewayCryptoError(
      'APIM_CRYPTO_CONFIG',
      `RSA encrypt key must be an RSA key; got ${publicKey.asymmetricKeyType}`,
      500,
    );
  }
  return { pem, kid };
}

async function resolveOwnPgpPrivate(
  app: Application,
  name: string | undefined,
  label: string,
  purpose: 'encrypt' | 'sign',
  stage: 'initiate' | 'consume',
): Promise<{ armored: string; passphrase?: string }> {
  const keyRecord = await findCryptoKey(app, { name }, label, purpose, stage);
  const publicFormat = String(keyRecord.get('publicFormat') ?? '');
  if (publicFormat !== 'openpgp') {
    throw new GatewayCryptoError(
      'APIM_CRYPTO_CONFIG',
      `Crypto Toolkit key "${String(keyRecord.get('name'))}" is not an OpenPGP key (publicFormat="${publicFormat}")`,
      500,
    );
  }
  const { material, passphrase } = await resolveOwnPrivateKeyMaterial(app, keyRecord);
  return { armored: material, passphrase };
}

async function resolveOwnRsaPrivate(
  app: Application,
  query: { name?: string; kid?: string },
  label: string,
): Promise<{ pem: string; passphrase?: string }> {
  const keyRecord = await findCryptoKey(app, query, label, 'encrypt', 'consume');
  const publicFormat = String(keyRecord.get('publicFormat') ?? '');
  if (publicFormat !== 'pem' && publicFormat !== 'openssh') {
    throw new GatewayCryptoError(
      'APIM_CRYPTO_CONFIG',
      `Crypto Toolkit key "${String(keyRecord.get('name'))}" is not a PEM key (publicFormat="${publicFormat}")`,
      500,
    );
  }
  const { material, passphrase } = await resolveOwnPrivateKeyMaterial(app, keyRecord);
  if (publicFormat === 'openssh') {
    try {
      const sshpk = await loadSshpk();
      return { pem: sshpk.parsePrivateKey(material, 'openssh').toString('pkcs8'), passphrase };
    } catch (error) {
      throw new GatewayCryptoError(
        'APIM_CRYPTO_CONFIG',
        `Could not convert OpenSSH private key to PEM: ${(error as Error).message}`,
        500,
      );
    }
  }
  return { pem: material, passphrase };
}

function inferSignatureAlgorithmFromKind(kind: CryptoKeyKind): ModernSignatureAlgorithm {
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

async function normalizePemOrPqcPublic(keyRecord: Model): Promise<string> {
  const publicFormat = String(keyRecord.get('publicFormat') ?? 'pem');
  const pub = String(keyRecord.get('publicMaterial') ?? '');
  if (!pub) {
    throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', 'Crypto key has no public material', 500);
  }
  if (publicFormat === 'openssh') {
    const sshpk = await loadSshpk();
    return sshpk.parseKey(pub, 'ssh').toString('pem');
  }
  return pub;
}

async function normalizePemOrPqcPrivate(
  app: Application,
  keyRecord: Model,
): Promise<{ material: string; passphrase?: string }> {
  const { material, passphrase } = await resolveOwnPrivateKeyMaterial(app, keyRecord);
  if (/-----BEGIN OPENSSH PRIVATE KEY-----/.test(material)) {
    const sshpk = await loadSshpk();
    return { material: sshpk.parsePrivateKey(material, 'openssh').toString('pkcs8'), passphrase };
  }
  return { material, passphrase };
}

function wrapWire(
  container: Buffer,
  wireFormat: GatewayWireFormat,
  containerLabel: string,
  plaintextContentType?: string,
  kid?: string,
): GatewayEncryptedPayload {
  if (wireFormat === 'json') {
    const envelope: Record<string, string> = {
      container: containerLabel,
      encoding: 'base64',
      ciphertext: container.toString('base64'),
    };
    if (kid) envelope.kid = kid;
    if (plaintextContentType) {
      envelope.contentType = plaintextContentType;
    }
    return { body: Buffer.from(JSON.stringify(envelope), 'utf8'), contentType: 'application/json', kid };
  }
  return { body: container, contentType: 'application/octet-stream', kid };
}

function wrapHybridJson(
  fields: Record<string, string>,
  plaintextContentType?: string,
  kid?: string,
): GatewayEncryptedPayload {
  const envelope: Record<string, string> = { ...fields };
  if (kid) envelope.kid = kid;
  if (plaintextContentType) {
    envelope.contentType = plaintextContentType;
  }
  return { body: Buffer.from(JSON.stringify(envelope), 'utf8'), contentType: 'application/json', kid };
}

export function unwrapWire(raw: Buffer, contentType?: string): { container: Buffer; plaintextContentType?: string } {
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('application/json') || (raw.length > 0 && raw[0] === 0x7b)) {
    const agility = tryParseAgilityEnvelope(raw);
    if (agility) {
      return {
        container: Buffer.from(agility.payload, 'base64'),
        plaintextContentType: agility.cty,
      };
    }
    try {
      const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        const plaintextContentType =
          typeof parsed.contentType === 'string' && parsed.contentType.trim() !== '' ? parsed.contentType : undefined;
        if (
          typeof parsed.nonce === 'string' &&
          typeof parsed.tag === 'string' &&
          typeof parsed.ciphertext === 'string'
        ) {
          const iv = Buffer.from(parsed.nonce, 'base64');
          const tag = Buffer.from(parsed.tag, 'base64');
          const ciphertext = Buffer.from(parsed.ciphertext, 'base64');
          if (typeof parsed.encryptedKey === 'string') {
            const wrappedKey = Buffer.from(parsed.encryptedKey, 'base64');
            return { container: assembleRsaHybridContainer({ wrappedKey, iv, tag, ciphertext }), plaintextContentType };
          }
          const salt = typeof parsed.salt === 'string' ? Buffer.from(parsed.salt, 'base64') : undefined;
          return { container: assembleAesContainer({ iv, tag, ciphertext, salt }), plaintextContentType };
        }
        if (typeof parsed.ciphertext === 'string') {
          return { container: Buffer.from(parsed.ciphertext, 'base64'), plaintextContentType };
        }
      }
    } catch {
      // Not a JSON envelope — treat raw bytes as binary container.
    }
  }
  return { container: raw };
}

function buildEnvelopeAad(ver: string, alg: AgilityAlgorithmId, kid: string, aadContext?: string): Buffer {
  return Buffer.from(`${ver}|${alg}|${kid}|${aadContext ?? ''}`, 'utf8');
}

/**
 * Encrypt a plaintext payload for the gateway wire, supporting both legacy containers
 * (`NCB1`, `NCR1`, OpenPGP) and modern v2 / PQC Crypto-Agility envelopes (`NCB2`, `NCH2`,
 * HPKE `X25519+ML-KEM-768`, `ChaCha20-Poly1305`, AAD binding, and inner Sign-then-Encrypt).
 */
export async function encryptGatewayPayload(
  app: Application,
  options: GatewayEncryptOptions,
): Promise<GatewayEncryptedPayload> {
  const { mode, wireFormat, plaintext, plaintextContentType } = options;
  if (mode === 'none') {
    return { body: plaintext };
  }

  let effectivePlaintext = plaintext;
  let carriedContentType = plaintextContentType;

  // Inner Sign-then-Encrypt (Section 4): sign plaintext + recipientId (`aud`) BEFORE encrypting.
  if (options.payloadSignEnabled && mode !== 'pgp') {
    if (!options.recipientId || !options.recipientId.trim()) {
      throw new GatewayCryptoError(
        'APIM_CRYPTO_CONFIG',
        'Sign-then-Encrypt requires a target recipient identifier (aud / recipientId)',
        500,
      );
    }
    const signKeyRecord = await findCryptoKey(
      app,
      { name: options.payloadSignKeyName },
      'a payload sign key',
      'sign',
      'initiate',
      'own',
    );
    const kind = String(signKeyRecord.get('kind') ?? 'ed25519') as CryptoKeyKind;
    const sigAlg = options.payloadSignAlgorithm ?? inferSignatureAlgorithmFromKind(kind);
    const sigKid = String(signKeyRecord.get('kid') ?? signKeyRecord.get('name'));
    const { material: signerPriv, passphrase: signerPassphrase } = await normalizePemOrPqcPrivate(app, signKeyRecord);
    try {
      effectivePlaintext = packSignedFrame({
        plaintext,
        algorithm: sigAlg,
        signerPrivateKey: signerPriv,
        signerPassphrase,
        signerKid: sigKid,
        issuer: options.senderId,
        recipientId: options.recipientId,
        contentType: plaintextContentType,
      });
      carriedContentType = undefined;
    } catch (error) {
      throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', `Payload signing failed: ${(error as Error).message}`, 500);
    }
  }

  const externalAad = options.aadContext ? Buffer.from(options.aadContext, 'utf8') : undefined;

  if (mode === 'aes-256-gcm' || mode === 'chacha20-poly1305') {
    const resolved = await resolveSymmetricSecretWithMeta(
      app,
      { get: (n) => (options as unknown as Record<string, unknown>)[n] },
      { stage: 'initiate' },
    );
    if (resolved.keyRecord) {
      await recordSymmetricEncryptionUse(app, resolved.keyRecord);
    }
    const symAlg: SymmetricAeadAlgorithm = mode === 'chacha20-poly1305' ? 'chacha20-poly1305' : 'aes-256-gcm';
    const agilityAlg: AgilityAlgorithmId = mode === 'chacha20-poly1305' ? 'CHACHA20POLY1305' : 'AES256GCM';

    if (wireFormat === 'agility-json') {
      if (resolved.secret.key) {
        const aad = buildEnvelopeAad('v2', agilityAlg, resolved.kid, options.aadContext);
        const rawPacket = aeadEncryptRaw(effectivePlaintext, resolved.secret.key, { algorithm: symAlg, aad });
        const body = formatAgilityEnvelope({
          alg: agilityAlg,
          kid: resolved.kid,
          binaryEnvelope: rawPacket,
          contentType: carriedContentType,
        });
        return { body, contentType: 'application/json', kid: resolved.kid };
      }
      const ncb2 = await ncb2Encrypt({
        plaintext: effectivePlaintext,
        algorithm: symAlg,
        passphrase: resolved.secret.passphrase,
        kid: resolved.kid,
        aad: externalAad,
      });
      const body = formatAgilityEnvelope({
        alg: agilityAlg,
        kid: resolved.kid,
        binaryEnvelope: ncb2,
        contentType: carriedContentType,
      });
      return { body, contentType: 'application/json', kid: resolved.kid };
    }

    if (mode === 'chacha20-poly1305' || options.payloadSignEnabled || externalAad) {
      const ncb2 = await ncb2Encrypt({
        plaintext: effectivePlaintext,
        algorithm: symAlg,
        key: resolved.secret.key,
        passphrase: resolved.secret.passphrase,
        kid: resolved.kid,
        aad: externalAad,
      });
      return wrapWire(ncb2, wireFormat, 'NCB2', carriedContentType, resolved.kid);
    }

    if (wireFormat === 'hybrid-json') {
      const parts = aesGcmEncryptFields(effectivePlaintext, resolved.secret);
      const fields: Record<string, string> = {
        nonce: parts.iv.toString('base64'),
        tag: parts.tag.toString('base64'),
        ciphertext: parts.ciphertext.toString('base64'),
      };
      if (parts.salt) fields.salt = parts.salt.toString('base64');
      return wrapHybridJson(fields, carriedContentType);
    }
    return wrapWire(aesGcmEncrypt(effectivePlaintext, resolved.secret), wireFormat, 'NCB1', carriedContentType);
  }

  if (mode === 'hpke-x25519-mlkem768' || mode === 'x25519') {
    const keyName = options.hybridEncryptKeyName ?? options.rsaEncryptKeyName;
    const keyRecord = await findCryptoKey(app, { name: keyName }, 'a hybrid KEM public key', 'encrypt', 'initiate');
    const pubMaterial = await normalizePemOrPqcPublic(keyRecord);
    const kid = String(keyRecord.get('kid') ?? keyRecord.get('name') ?? 'kem-key');
    const suite: HybridKemSuite = mode === 'x25519' ? 'X25519-AES256GCM' : 'X25519MLKEM768-AES256GCM';
    let container: Buffer;
    try {
      container = hybridEnvelopeEncrypt({
        suite,
        plaintext: effectivePlaintext,
        recipientPublicKey: pubMaterial,
        kid,
        aad: externalAad,
      });
    } catch (error) {
      throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', (error as Error).message, 500);
    }
    if (wireFormat === 'agility-json' || wireFormat === 'json' || wireFormat === 'hybrid-json') {
      const body = formatAgilityEnvelope({
        alg: suite,
        kid,
        binaryEnvelope: container,
        contentType: carriedContentType,
      });
      return { body, contentType: 'application/json', kid };
    }
    return { body: container, contentType: 'application/octet-stream', kid };
  }

  if (mode === 'pgp') {
    if (wireFormat === 'hybrid-json') {
      throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', 'hybrid-json wire format is not supported with PGP mode', 400);
    }
    const recipientPublic = await resolvePgpRecipientPublic(app, options.pgpEncryptKeyName, 'encrypt', 'initiate');
    let signerKey: { armored: string; passphrase?: string } | undefined;
    if (options.pgpSignKeyName) {
      signerKey = await resolveOwnPgpPrivate(app, options.pgpSignKeyName, 'a PGP sign key', 'sign', 'initiate');
    }
    const ciphertext = await encryptAndSign({
      data: effectivePlaintext,
      recipientKeys: [{ armored: recipientPublic }],
      signerKey,
    });
    return wrapWire(Buffer.from(ciphertext), wireFormat, 'openpgp', carriedContentType);
  }

  if (mode === 'rsa-oaep') {
    const { pem: publicKeyPem, kid } = await resolveRsaPublicKey(app, options.rsaEncryptKeyName);
    if (wireFormat === 'agility-json' || options.payloadSignEnabled || externalAad) {
      let container: Buffer;
      try {
        container = hybridEnvelopeEncrypt({
          suite: 'RSAOAEP256-AES256GCM',
          plaintext: effectivePlaintext,
          recipientPublicKey: publicKeyPem,
          kid,
          aad: externalAad,
        });
      } catch (error) {
        throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', (error as Error).message, 500);
      }
      if (wireFormat === 'agility-json') {
        const body = formatAgilityEnvelope({
          alg: 'RSAOAEP256-AES256GCM',
          kid,
          binaryEnvelope: container,
          contentType: carriedContentType,
        });
        return { body, contentType: 'application/json', kid };
      }
      return wrapWire(container, wireFormat, 'NCH2', carriedContentType, kid);
    }
    if (wireFormat === 'hybrid-json') {
      const parts = rsaHybridEncryptFields(effectivePlaintext, publicKeyPem);
      return wrapHybridJson(
        {
          encryptedKey: parts.wrappedKey.toString('base64'),
          nonce: parts.iv.toString('base64'),
          tag: parts.tag.toString('base64'),
          ciphertext: parts.ciphertext.toString('base64'),
        },
        carriedContentType,
      );
    }
    return wrapWire(rsaHybridEncrypt(effectivePlaintext, publicKeyPem), wireFormat, 'NCR1', carriedContentType);
  }

  throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', `Unknown encryption mode "${mode}"`, 500);
}

async function verifyOptionalInnerSignature(
  app: Application,
  decryptedBody: Buffer,
  outerContentType: string | undefined,
  options: GatewayDecryptOptions,
): Promise<{ body: Buffer; contentType?: string; verifiedSignerKid?: string }> {
  const verifyRequired = Boolean(options.payloadVerifyKeyName);
  const signed = isSignedFrame(decryptedBody);

  if (!verifyRequired && !signed) {
    return { body: decryptedBody, contentType: outerContentType };
  }
  if (verifyRequired && !signed) {
    throw new GatewayCryptoError(
      'APIM_SIGNATURE_INVALID',
      'Payload is not signed (Sign-then-Encrypt inner frame missing)',
      400,
    );
  }
  if (!verifyRequired && signed) {
    // Frame is signed, but route did not configure a verifier key; do not silently strip unverified signatures.
    throw new GatewayCryptoError(
      'APIM_CRYPTO_CONFIG',
      'Received a signed inner frame, but route has no payloadVerifyKeyName configured',
      400,
    );
  }

  let frameMeta;
  try {
    frameMeta = inspectSignedFrameMetadata(decryptedBody);
  } catch (error) {
    throw new GatewayCryptoError('APIM_SIGNATURE_INVALID', (error as Error).message, 400);
  }

  const verifyKeyRecord = await findCryptoKey(
    app,
    { kid: frameMeta.kid, name: options.payloadVerifyKeyName },
    'a payload verify key',
    'sign',
    'consume',
  );
  const verifierPub = await normalizePemOrPqcPublic(verifyKeyRecord);
  try {
    const verified = unpackAndVerifySignedFrame({
      frame: decryptedBody,
      verifierPublicKey: verifierPub,
      expectedRecipientId: options.expectedRecipientId,
    });
    return {
      body: verified.plaintext,
      contentType: verified.metadata.cty ?? outerContentType,
      verifiedSignerKid: verified.metadata.kid,
    };
  } catch (error) {
    throw new GatewayCryptoError('APIM_SIGNATURE_INVALID', (error as Error).message, 400);
  }
}

/**
 * Decrypt a wire payload for the gateway, automatically handling Crypto-Agility `kid`
 * resolution (`v2` / `v2-pqc`), `NCB2` / `NCH2` envelopes, AAD verification, and inner
 * Sign-then-Encrypt signature + `aud` verification, while preserving full backward
 * compatibility with `NCB1`, `NCR1`, `hybrid-json`, and OpenPGP payloads.
 */
export async function decryptGatewayPayload(
  app: Application,
  options: GatewayDecryptOptions,
): Promise<GatewayDecryptedPayload> {
  const { mode, data, contentType } = options;
  if (mode === 'none') {
    return { body: data };
  }

  const externalAad = options.aadContext ? Buffer.from(options.aadContext, 'utf8') : undefined;
  const agility = tryParseAgilityEnvelope(data);

  if (agility) {
    const binaryPayload = Buffer.from(agility.payload, 'base64');
    if (isNch2Container(binaryPayload)) {
      const fallbackName = options.hybridDecryptKeyName ?? options.rsaDecryptKeyName;
      const keyRecord = await findCryptoKey(
        app,
        { kid: agility.kid, name: fallbackName },
        'a hybrid decrypt key',
        'encrypt',
        'consume',
        'own',
      );
      const { material: privMaterial, passphrase } = await normalizePemOrPqcPrivate(app, keyRecord);
      let plain: Buffer;
      try {
        plain = hybridEnvelopeDecrypt(binaryPayload, privMaterial, { passphrase, aad: externalAad }).plaintext;
      } catch (error) {
        throw new GatewayCryptoError(
          'APIM_DECRYPT_FAILED',
          `Hybrid decryption failed: ${(error as Error).message}`,
          400,
        );
      }
      const verified = await verifyOptionalInnerSignature(app, plain, agility.cty, options);
      return { ...verified, kid: agility.kid };
    }

    if (isNcb2Container(binaryPayload)) {
      const resolved = await resolveSymmetricSecretWithMeta(
        app,
        { get: (n) => (options as unknown as Record<string, unknown>)[n] },
        { kid: agility.kid, stage: 'consume' },
      );
      let plain: Buffer;
      try {
        plain = (await ncb2Decrypt(binaryPayload, resolved.secret, { aad: externalAad })).plaintext;
      } catch (error) {
        throw new GatewayCryptoError('APIM_DECRYPT_FAILED', `AEAD decryption failed: ${(error as Error).message}`, 400);
      }
      const verified = await verifyOptionalInnerSignature(app, plain, agility.cty, options);
      return { ...verified, kid: agility.kid };
    }

    if (agility.alg === 'AES256GCM' || agility.alg === 'CHACHA20POLY1305') {
      const resolved = await resolveSymmetricSecretWithMeta(
        app,
        { get: (n) => (options as unknown as Record<string, unknown>)[n] },
        { kid: agility.kid, stage: 'consume' },
      );
      if (!resolved.secret.key) {
        throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', 'Raw AEAD agility packet requires a 32-byte key', 500);
      }
      const symAlg: SymmetricAeadAlgorithm = agility.alg === 'CHACHA20POLY1305' ? 'chacha20-poly1305' : 'aes-256-gcm';
      const aad = buildEnvelopeAad(agility.ver, agility.alg, agility.kid, options.aadContext);
      let plain: Buffer;
      try {
        plain = aeadDecryptRaw(binaryPayload, resolved.secret.key, { algorithm: symAlg, aad });
      } catch (error) {
        throw new GatewayCryptoError('APIM_DECRYPT_FAILED', `AEAD decryption failed: ${(error as Error).message}`, 400);
      }
      const verified = await verifyOptionalInnerSignature(app, plain, agility.cty, options);
      return { ...verified, kid: agility.kid };
    }
  }

  const { container, plaintextContentType } = unwrapWire(data, contentType);

  if (isNch2Container(container)) {
    let headerInfo;
    try {
      headerInfo = inspectNch2Header(container);
    } catch (error) {
      throw new GatewayCryptoError('APIM_DECRYPT_FAILED', (error as Error).message, 400);
    }
    const fallbackName = options.hybridDecryptKeyName ?? options.rsaDecryptKeyName;
    const keyRecord = await findCryptoKey(
      app,
      { kid: headerInfo.kid, name: fallbackName },
      'a hybrid decrypt key',
      'encrypt',
      'consume',
      'own',
    );
    const { material: privMaterial, passphrase } = await normalizePemOrPqcPrivate(app, keyRecord);
    let plain: Buffer;
    try {
      plain = hybridEnvelopeDecrypt(container, privMaterial, { passphrase, aad: externalAad }).plaintext;
    } catch (error) {
      throw new GatewayCryptoError('APIM_DECRYPT_FAILED', `Hybrid decryption failed: ${(error as Error).message}`, 400);
    }
    const verified = await verifyOptionalInnerSignature(app, plain, plaintextContentType, options);
    return { ...verified, kid: headerInfo.kid };
  }

  if (isNcb2Container(container)) {
    let headerInfo;
    try {
      headerInfo = inspectNcb2Header(container);
    } catch (error) {
      throw new GatewayCryptoError('APIM_DECRYPT_FAILED', (error as Error).message, 400);
    }
    const resolved = await resolveSymmetricSecretWithMeta(
      app,
      { get: (n) => (options as unknown as Record<string, unknown>)[n] },
      { kid: headerInfo.kid, stage: 'consume' },
    );
    let plain: Buffer;
    try {
      plain = (await ncb2Decrypt(container, resolved.secret, { aad: externalAad })).plaintext;
    } catch (error) {
      throw new GatewayCryptoError('APIM_DECRYPT_FAILED', `AEAD decryption failed: ${(error as Error).message}`, 400);
    }
    const verified = await verifyOptionalInnerSignature(app, plain, plaintextContentType, options);
    return { ...verified, kid: headerInfo.kid };
  }

  if (mode === 'aes-256-gcm') {
    const resolved = await resolveSymmetricSecretWithMeta(
      app,
      { get: (n) => (options as unknown as Record<string, unknown>)[n] },
      { stage: 'consume' },
    );
    try {
      const plain = aesGcmDecrypt(container, resolved.secret);
      const verified = await verifyOptionalInnerSignature(app, plain, plaintextContentType, options);
      return verified;
    } catch (error) {
      if (error instanceof GatewayCryptoError) throw error;
      throw new GatewayCryptoError('APIM_DECRYPT_FAILED', `AES decryption failed: ${(error as Error).message}`, 400);
    }
  }

  if (mode === 'pgp') {
    const privateKey = await resolveOwnPgpPrivate(
      app,
      options.pgpDecryptKeyName,
      'a PGP decrypt key',
      'encrypt',
      'consume',
    );
    let verificationKeys: Array<{ armored: string }> | undefined;
    if (options.pgpVerifyKeyName) {
      const armored = await resolvePgpRecipientPublic(app, options.pgpVerifyKeyName, 'sign', 'consume');
      verificationKeys = [{ armored }];
    }
    let result: Awaited<ReturnType<typeof decryptAndVerify>>;
    try {
      result = await decryptAndVerify({ data: container, privateKey, verificationKeys });
    } catch (error) {
      throw new GatewayCryptoError('APIM_DECRYPT_FAILED', `PGP decryption failed: ${(error as Error).message}`, 400);
    }
    if (verificationKeys && result.signatureValid !== true) {
      throw new GatewayCryptoError(
        'APIM_SIGNATURE_INVALID',
        result.signatureValid === false ? 'PGP signature verification failed' : 'PGP message is not signed',
        400,
      );
    }
    return { body: Buffer.from(result.data), contentType: plaintextContentType };
  }

  if (mode === 'rsa-oaep') {
    const privateKey = await resolveOwnRsaPrivate(app, { name: options.rsaDecryptKeyName }, 'an RSA decrypt key');
    try {
      const plain = rsaHybridDecrypt(container, privateKey.pem, privateKey.passphrase);
      const verified = await verifyOptionalInnerSignature(app, plain, plaintextContentType, options);
      return verified;
    } catch (error) {
      if (error instanceof GatewayCryptoError) throw error;
      throw new GatewayCryptoError('APIM_DECRYPT_FAILED', `RSA decryption failed: ${(error as Error).message}`, 400);
    }
  }

  if (mode === 'chacha20-poly1305' || mode === 'hpke-x25519-mlkem768' || mode === 'x25519') {
    throw new GatewayCryptoError(
      'APIM_DECRYPT_FAILED',
      `Incoming payload is not a valid ${mode} container or v2 agility envelope`,
      400,
    );
  }

  throw new GatewayCryptoError('APIM_CRYPTO_CONFIG', `Unknown encryption mode "${mode}"`, 500);
}
