/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  scryptSync,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'crypto';
import {
  ARGON2ID_MIN_SALT_BYTES,
  ARGON2ID_STANDARD_PARAMS,
  type Argon2idParams,
  deriveKeyArgon2id,
  hkdfSha256,
} from './kdf-hash';

export type RawKeyKind = 'rsa-4096' | 'rsa-3072' | 'ed25519' | 'x25519' | 'ecdsa-p256' | 'ecdsa-p384';
export type SignAlgorithm = 'rsa-pss-sha256' | 'ed25519' | 'ecdsa-p256-sha256' | 'ecdsa-p384-sha384';
export type SymmetricAeadAlgorithm = 'aes-256-gcm' | 'chacha20-poly1305';

export const MIN_MODERN_RSA_BITS = 3072;
/** Maximum safe random-IV encryptions on a single static AEAD key before rotation is required (2^32). */
export const AEAD_MAX_RANDOM_NONCE_ENCRYPTIONS = 0x1_0000_0000;
/** Soft warning / auto-rotation threshold at 2^31 encryptions. */
export const AEAD_ROTATION_WARN_THRESHOLD = 0x8000_0000;

export interface GeneratedKeyPair {
  publicKey: KeyObject;
  privateKey: KeyObject;
  publicPem: string;
  privatePem: string;
}

export function generateRawKeyPair(kind: RawKeyKind): GeneratedKeyPair {
  let pair: { publicKey: KeyObject; privateKey: KeyObject };
  switch (kind) {
    case 'rsa-4096':
      pair = generateKeyPairSync('rsa', { modulusLength: 4096 });
      break;
    case 'rsa-3072':
      pair = generateKeyPairSync('rsa', { modulusLength: 3072 });
      break;
    case 'ed25519':
      pair = generateKeyPairSync('ed25519');
      break;
    case 'x25519':
      pair = generateKeyPairSync('x25519');
      break;
    case 'ecdsa-p256':
      pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      break;
    case 'ecdsa-p384':
      pair = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
      break;
  }
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    publicPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export function assertMinimumRsaKeySize(key: KeyObject, minBits = MIN_MODERN_RSA_BITS): void {
  if (key.asymmetricKeyType !== 'rsa' && key.asymmetricKeyType !== 'rsa-pss') return;
  const bits = key.asymmetricKeyDetails?.modulusLength;
  if (typeof bits === 'number' && bits < minBits) {
    throw new Error(`RSA key length ${bits} bits is below the modern minimum of ${minBits} bits`);
  }
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function fingerprintPublicKey(publicKey: KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return sha256Hex(der);
}

export function publicKeyFromPem(pem: string): KeyObject {
  return createPublicKey(pem);
}

export function privateKeyFromPem(pem: string, passphrase?: string): KeyObject {
  return createPrivateKey(passphrase ? { key: pem, passphrase } : pem);
}

// Legacy v1 AES-256-GCM container: magic "NCB1" | mode(1) | [salt(16) when mode=1] | iv(12) | tag(16) | ciphertext
const AES_MAGIC = Buffer.from('NCB1', 'ascii');
const AES_MODE_RAW_KEY = 0x00;
const AES_MODE_PASSPHRASE = 0x01;
export const AEAD_NONCE_LENGTH = 12;
export const AEAD_TAG_LENGTH = 16;
export const AEAD_KEY_LENGTH = 32;
const AES_IV_LENGTH = AEAD_NONCE_LENGTH;
const AES_TAG_LENGTH = AEAD_TAG_LENGTH;
const AES_SALT_LENGTH = 16;
const AES_KEY_LENGTH = AEAD_KEY_LENGTH;

export interface AesSecret {
  key?: Buffer;
  passphrase?: string;
}

export interface AesGcmParts {
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
  salt?: Buffer;
}

function deriveAesKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, AES_KEY_LENGTH);
}

export function normalizeAesKey(raw: Buffer | string): Buffer {
  const buffer = typeof raw === 'string' ? Buffer.from(raw.trim(), 'base64') : raw;
  if (buffer.length !== AES_KEY_LENGTH) {
    throw new Error(`AES key must be ${AES_KEY_LENGTH} bytes (base64-encoded); got ${buffer.length} bytes`);
  }
  return buffer;
}

/**
 * Standard v2 raw AEAD binary packing: [ Nonce (12B) ] + [ Ciphertext (N B) ] + [ Tag (16B) ] (N + 28 bytes).
 * Supports both AES-256-GCM and ChaCha20-Poly1305 with optional Additional Authenticated Data (AAD).
 */
export function aeadEncryptRaw(
  plaintext: Buffer,
  key: Buffer,
  options: { algorithm?: SymmetricAeadAlgorithm; nonce?: Buffer; aad?: Buffer } = {},
): Buffer {
  if (key.length !== AEAD_KEY_LENGTH) {
    throw new Error(`AEAD key must be ${AEAD_KEY_LENGTH} bytes; got ${key.length} bytes`);
  }
  const algorithm = options.algorithm ?? 'aes-256-gcm';
  const nonce = options.nonce ?? randomBytes(AEAD_NONCE_LENGTH);
  if (nonce.length !== AEAD_NONCE_LENGTH) {
    throw new Error(`AEAD nonce must be ${AEAD_NONCE_LENGTH} bytes; got ${nonce.length} bytes`);
  }
  const cipher =
    algorithm === 'chacha20-poly1305'
      ? createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: AEAD_TAG_LENGTH })
      : createCipheriv('aes-256-gcm', key, nonce, { authTagLength: AEAD_TAG_LENGTH });
  if (options.aad && options.aad.length > 0) {
    if (algorithm === 'chacha20-poly1305') {
      cipher.setAAD(options.aad, { plaintextLength: plaintext.length });
    } else {
      cipher.setAAD(options.aad);
    }
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, ciphertext, tag]);
}

/**
 * Decrypts a standard v2 raw AEAD binary packet: [ Nonce (12B) ] + [ Ciphertext (N B) ] + [ Tag (16B) ].
 */
export function aeadDecryptRaw(
  packet: Buffer,
  key: Buffer,
  options: { algorithm?: SymmetricAeadAlgorithm; aad?: Buffer } = {},
): Buffer {
  if (key.length !== AEAD_KEY_LENGTH) {
    throw new Error(`AEAD key must be ${AEAD_KEY_LENGTH} bytes; got ${key.length} bytes`);
  }
  if (packet.length < AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
    throw new Error('AEAD packet is too short (must be at least 28 bytes)');
  }
  const algorithm = options.algorithm ?? 'aes-256-gcm';
  const nonce = packet.subarray(0, AEAD_NONCE_LENGTH);
  const ciphertext = packet.subarray(AEAD_NONCE_LENGTH, packet.length - AEAD_TAG_LENGTH);
  const tag = packet.subarray(packet.length - AEAD_TAG_LENGTH);

  const decipher =
    algorithm === 'chacha20-poly1305'
      ? createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: AEAD_TAG_LENGTH })
      : createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: AEAD_TAG_LENGTH });
  if (options.aad && options.aad.length > 0) {
    if (algorithm === 'chacha20-poly1305') {
      decipher.setAAD(options.aad, { plaintextLength: ciphertext.length });
    } else {
      decipher.setAAD(options.aad);
    }
  }
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// Modern v2 standalone AEAD container:
// magic "NCB2" (4B) | flags (1B: alg bit0, kdf bits1..2) | kidLen (1B) | kid | [kdfHeader] | Nonce(12B) | Ciphertext | Tag(16B)
const NCB2_MAGIC = Buffer.from('NCB2', 'ascii');
const NCB2_ALG_AES256GCM = 0x00;
const NCB2_ALG_CHACHA20 = 0x01;
const NCB2_KDF_RAW = 0x00;
const NCB2_KDF_ARGON2ID = 0x02;
const NCB2_KDF_HKDF = 0x04;

export interface Ncb2EncryptInput {
  plaintext: Buffer;
  algorithm?: SymmetricAeadAlgorithm;
  key?: Buffer;
  passphrase?: string;
  /** Derive a fresh per-message subkey with HKDF-SHA256 when using a raw symmetric key. */
  useHkdfSubkey?: boolean;
  argon2Params?: Argon2idParams;
  kid?: string;
  aad?: Buffer;
}

export interface Ncb2DecryptResult {
  plaintext: Buffer;
  algorithm: SymmetricAeadAlgorithm;
  kid?: string;
}

export function isNcb2Container(payload: Buffer): boolean {
  return payload.length >= NCB2_MAGIC.length && payload.subarray(0, NCB2_MAGIC.length).equals(NCB2_MAGIC);
}

export async function ncb2Encrypt(input: Ncb2EncryptInput): Promise<Buffer> {
  const algorithm = input.algorithm ?? 'aes-256-gcm';
  const algFlag = algorithm === 'chacha20-poly1305' ? NCB2_ALG_CHACHA20 : NCB2_ALG_AES256GCM;
  const kidBytes = input.kid ? Buffer.from(input.kid, 'utf8') : Buffer.alloc(0);
  if (kidBytes.length > 255) {
    throw new Error('Key ID (kid) must not exceed 255 UTF-8 bytes');
  }

  let kdfFlag = NCB2_KDF_RAW;
  let kdfHeader = Buffer.alloc(0);
  let workingKey: Buffer | undefined;
  let ownsWorkingKey = false;

  try {
    if (input.key) {
      const masterKey = normalizeAesKey(input.key);
      if (input.useHkdfSubkey) {
        kdfFlag = NCB2_KDF_HKDF;
        const salt = randomBytes(ARGON2ID_MIN_SALT_BYTES);
        kdfHeader = salt;
        workingKey = hkdfSha256(masterKey, salt, `NCB2-SUBKEY|${algorithm}|${input.kid ?? ''}`, AEAD_KEY_LENGTH);
        ownsWorkingKey = true;
      } else {
        workingKey = masterKey;
      }
    } else if (input.passphrase) {
      kdfFlag = NCB2_KDF_ARGON2ID;
      const salt = randomBytes(ARGON2ID_MIN_SALT_BYTES);
      const params = input.argon2Params ?? ARGON2ID_STANDARD_PARAMS;
      kdfHeader = Buffer.alloc(6 + salt.length);
      kdfHeader.writeUInt32BE(params.memoryKiB, 0);
      kdfHeader.writeUInt8(params.timeCost, 4);
      kdfHeader.writeUInt8(params.parallelism, 5);
      salt.copy(kdfHeader, 6);
      workingKey = await deriveKeyArgon2id(input.passphrase, salt, { ...params, keyLength: AEAD_KEY_LENGTH });
      ownsWorkingKey = true;
    } else {
      throw new Error('NCB2 encryption requires either a 32-byte key or a passphrase');
    }

    const header = Buffer.concat([NCB2_MAGIC, Buffer.from([algFlag | kdfFlag, kidBytes.length]), kidBytes, kdfHeader]);
    const effectiveAad = input.aad ? Buffer.concat([header, Buffer.from([0x00]), input.aad]) : header;
    const rawAead = aeadEncryptRaw(input.plaintext, workingKey, { algorithm, aad: effectiveAad });
    return Buffer.concat([header, rawAead]);
  } finally {
    if (ownsWorkingKey && workingKey) {
      workingKey.fill(0);
    }
  }
}

export function inspectNcb2Header(payload: Buffer): {
  algorithm: SymmetricAeadAlgorithm;
  kdf: 'raw' | 'argon2id' | 'hkdf';
  kid?: string;
} {
  if (payload.length < 6 + AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
    throw new Error('Payload is too short to be a valid NCB2 container');
  }
  if (!timingSafeEqual(payload.subarray(0, 4), NCB2_MAGIC)) {
    throw new Error('Payload is missing NCB2 header');
  }
  const flags = payload[4];
  const kidLen = payload[5];
  if (payload.length < 6 + kidLen + AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
    throw new Error('NCB2 container header is truncated');
  }
  const kid = kidLen > 0 ? payload.subarray(6, 6 + kidLen).toString('utf8') : undefined;
  const algorithm: SymmetricAeadAlgorithm = (flags & 0x01) === NCB2_ALG_CHACHA20 ? 'chacha20-poly1305' : 'aes-256-gcm';
  const kdfBits = flags & 0x06;
  const kdf = kdfBits === NCB2_KDF_ARGON2ID ? 'argon2id' : kdfBits === NCB2_KDF_HKDF ? 'hkdf' : 'raw';
  return { algorithm, kdf, kid };
}

export async function ncb2Decrypt(
  payload: Buffer,
  secret: AesSecret,
  options: { aad?: Buffer } = {},
): Promise<Ncb2DecryptResult> {
  const inspected = inspectNcb2Header(payload);
  const kidLen = payload[5];
  let offset = 6 + kidLen;

  let workingKey: Buffer | undefined;
  let ownsWorkingKey = false;

  try {
    if (inspected.kdf === 'raw') {
      if (!secret.key) {
        throw new Error('This NCB2 payload was encrypted with a raw key; provide the symmetric key');
      }
      workingKey = normalizeAesKey(secret.key);
    } else if (inspected.kdf === 'hkdf') {
      if (!secret.key) {
        throw new Error('This NCB2 payload was encrypted with an HKDF-derived key; provide the symmetric key');
      }
      if (payload.length < offset + ARGON2ID_MIN_SALT_BYTES + AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
        throw new Error('NCB2 HKDF salt is truncated');
      }
      const salt = payload.subarray(offset, offset + ARGON2ID_MIN_SALT_BYTES);
      offset += ARGON2ID_MIN_SALT_BYTES;
      workingKey = hkdfSha256(
        normalizeAesKey(secret.key),
        salt,
        `NCB2-SUBKEY|${inspected.algorithm}|${inspected.kid ?? ''}`,
        AEAD_KEY_LENGTH,
      );
      ownsWorkingKey = true;
    } else {
      if (!secret.passphrase) {
        throw new Error('This NCB2 payload was encrypted with a passphrase; provide the passphrase');
      }
      if (payload.length < offset + 6 + ARGON2ID_MIN_SALT_BYTES + AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
        throw new Error('NCB2 Argon2id header is truncated');
      }
      const memoryKiB = payload.readUInt32BE(offset);
      const timeCost = payload.readUInt8(offset + 4);
      const parallelism = payload.readUInt8(offset + 5);
      offset += 6;
      const salt = payload.subarray(offset, offset + ARGON2ID_MIN_SALT_BYTES);
      offset += ARGON2ID_MIN_SALT_BYTES;
      workingKey = await deriveKeyArgon2id(secret.passphrase, salt, {
        memoryKiB,
        timeCost,
        parallelism,
        keyLength: AEAD_KEY_LENGTH,
      });
      ownsWorkingKey = true;
    }

    const header = payload.subarray(0, offset);
    const effectiveAad = options.aad ? Buffer.concat([header, Buffer.from([0x00]), options.aad]) : header;
    const packet = payload.subarray(offset);
    const plaintext = aeadDecryptRaw(packet, workingKey, { algorithm: inspected.algorithm, aad: effectiveAad });
    return { plaintext, algorithm: inspected.algorithm, kid: inspected.kid };
  } finally {
    if (ownsWorkingKey && workingKey) {
      workingKey.fill(0);
    }
  }
}

export function aesGcmEncryptFields(plaintext: Buffer, secret: AesSecret, aad?: Buffer): AesGcmParts {
  let key: Buffer;
  let salt: Buffer | undefined;
  let ownsKey = false;
  if (secret.key) {
    key = normalizeAesKey(secret.key);
  } else if (secret.passphrase) {
    salt = randomBytes(AES_SALT_LENGTH);
    key = deriveAesKey(secret.passphrase, salt);
    ownsKey = true;
  } else {
    throw new Error('AES encryption requires a key or a passphrase');
  }
  try {
    const iv = randomBytes(AES_IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    if (aad && aad.length > 0) {
      cipher.setAAD(aad);
    }
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { iv, tag, ciphertext, salt };
  } finally {
    if (ownsKey) {
      key.fill(0);
    }
  }
}

export function aesGcmEncrypt(plaintext: Buffer, secret: AesSecret): Buffer {
  return assembleAesContainer(aesGcmEncryptFields(plaintext, secret));
}

export function assembleAesContainer(parts: AesGcmParts): Buffer {
  const header = parts.salt
    ? Buffer.concat([AES_MAGIC, Buffer.from([AES_MODE_PASSPHRASE]), parts.salt])
    : Buffer.concat([AES_MAGIC, Buffer.from([AES_MODE_RAW_KEY])]);
  return Buffer.concat([header, parts.iv, parts.tag, parts.ciphertext]);
}

export function aesGcmDecryptFields(parts: AesGcmParts, secret: AesSecret, aad?: Buffer): Buffer {
  let key: Buffer;
  let ownsKey = false;
  if (parts.salt) {
    if (!secret.passphrase) throw new Error('This payload was encrypted with a passphrase; provide the passphrase');
    key = deriveAesKey(secret.passphrase, parts.salt);
    ownsKey = true;
  } else {
    if (!secret.key) throw new Error('This payload was encrypted with a raw key; provide the AES key');
    key = normalizeAesKey(secret.key);
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, parts.iv);
    if (aad && aad.length > 0) {
      decipher.setAAD(aad);
    }
    decipher.setAuthTag(parts.tag);
    return Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]);
  } finally {
    if (ownsKey) {
      key.fill(0);
    }
  }
}

export function aesGcmDecrypt(payload: Buffer, secret: AesSecret): Buffer {
  if (payload.length < AES_MAGIC.length + 1 + AES_IV_LENGTH + AES_TAG_LENGTH) {
    throw new Error('Payload is too short to be a valid AES-GCM container');
  }
  const magic = payload.subarray(0, AES_MAGIC.length);
  if (!timingSafeEqual(magic, AES_MAGIC)) {
    throw new Error('Payload is not an AES-GCM container produced by this plugin (missing NCB1 header)');
  }
  const mode = payload[AES_MAGIC.length];
  let offset = AES_MAGIC.length + 1;
  let salt: Buffer | undefined;
  if (mode === AES_MODE_RAW_KEY) {
    // raw key — no salt
  } else if (mode === AES_MODE_PASSPHRASE) {
    salt = payload.subarray(offset, offset + AES_SALT_LENGTH);
    offset += AES_SALT_LENGTH;
  } else {
    throw new Error(`Unknown AES container mode 0x${mode.toString(16)}`);
  }
  const iv = payload.subarray(offset, offset + AES_IV_LENGTH);
  offset += AES_IV_LENGTH;
  const tag = payload.subarray(offset, offset + AES_TAG_LENGTH);
  offset += AES_TAG_LENGTH;
  const ciphertext = payload.subarray(offset);
  return aesGcmDecryptFields({ iv, tag, ciphertext, salt }, secret);
}

export function isAesContainer(payload: Buffer): boolean {
  return payload.length >= AES_MAGIC.length && payload.subarray(0, AES_MAGIC.length).equals(AES_MAGIC);
}

// RSA-OAEP hybrid container: RSA can only wrap small payloads, so a random
// AES-256 session key is wrapped with RSA-OAEP-SHA256 and the body is
// encrypted with AES-256-GCM:
// magic "NCR1" | wrappedKeyLen(2, BE) | wrappedKey | iv(12) | tag(16) | ciphertext
const RSA_MAGIC = Buffer.from('NCR1', 'ascii');
const RSA_OAEP_HASH = 'sha256';

export interface RsaHybridParts {
  wrappedKey: Buffer;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

export function rsaOaepWrapSessionKey(
  publicKeyPem: string,
  sessionKey: Buffer,
  options: { enforceMinModulus?: boolean } = {},
): Buffer {
  const publicKey = createPublicKey(publicKeyPem);
  if (publicKey.asymmetricKeyType !== 'rsa') {
    throw new Error('RSA-OAEP encryption requires an RSA public key; got ' + publicKey.asymmetricKeyType);
  }
  if (options.enforceMinModulus) {
    assertMinimumRsaKeySize(publicKey, MIN_MODERN_RSA_BITS);
  }
  return publicEncrypt(
    { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: RSA_OAEP_HASH },
    sessionKey,
  );
}

export function rsaOaepUnwrapSessionKey(
  privateKeyPem: string,
  wrappedKey: Buffer,
  passphrase?: string,
  options: { enforceMinModulus?: boolean } = {},
): Buffer {
  const privateKey = createPrivateKey(passphrase ? { key: privateKeyPem, passphrase } : privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('RSA-OAEP decryption requires an RSA private key; got ' + privateKey.asymmetricKeyType);
  }
  if (options.enforceMinModulus) {
    assertMinimumRsaKeySize(privateKey, MIN_MODERN_RSA_BITS);
  }
  return privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: RSA_OAEP_HASH },
    wrappedKey,
  );
}

export function rsaHybridEncryptFields(
  plaintext: Buffer,
  publicKeyPem: string,
  options: { aad?: Buffer; enforceMinModulus?: boolean } = {},
): RsaHybridParts {
  const sessionKey = randomBytes(AES_KEY_LENGTH);
  try {
    const wrappedKey = rsaOaepWrapSessionKey(publicKeyPem, sessionKey, {
      enforceMinModulus: options.enforceMinModulus,
    });
    const iv = randomBytes(AES_IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
    if (options.aad && options.aad.length > 0) {
      cipher.setAAD(options.aad);
    }
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { wrappedKey, iv, tag, ciphertext };
  } finally {
    // Zeroize DEK immediately from RAM per standard Envelope Encryption rules.
    sessionKey.fill(0);
  }
}

export function rsaHybridEncrypt(plaintext: Buffer, publicKeyPem: string): Buffer {
  return assembleRsaHybridContainer(rsaHybridEncryptFields(plaintext, publicKeyPem));
}

export function assembleRsaHybridContainer(parts: RsaHybridParts): Buffer {
  const lengthPrefix = Buffer.alloc(2);
  lengthPrefix.writeUInt16BE(parts.wrappedKey.length, 0);
  return Buffer.concat([RSA_MAGIC, lengthPrefix, parts.wrappedKey, parts.iv, parts.tag, parts.ciphertext]);
}

export function rsaHybridDecryptFields(
  parts: RsaHybridParts,
  privateKeyPem: string,
  passphrase?: string,
  options: { aad?: Buffer; enforceMinModulus?: boolean } = {},
): Buffer {
  const sessionKey = rsaOaepUnwrapSessionKey(privateKeyPem, parts.wrappedKey, passphrase, {
    enforceMinModulus: options.enforceMinModulus,
  });
  try {
    const decipher = createDecipheriv('aes-256-gcm', sessionKey, parts.iv);
    if (options.aad && options.aad.length > 0) {
      decipher.setAAD(options.aad);
    }
    decipher.setAuthTag(parts.tag);
    return Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]);
  } finally {
    // Zeroize DEK immediately from RAM per standard Envelope Encryption rules.
    sessionKey.fill(0);
  }
}

export function rsaHybridDecrypt(payload: Buffer, privateKeyPem: string, passphrase?: string): Buffer {
  const minLength = RSA_MAGIC.length + 2 + AES_IV_LENGTH + AES_TAG_LENGTH;
  if (payload.length < minLength) {
    throw new Error('Payload is too short to be a valid RSA hybrid container');
  }
  const magic = payload.subarray(0, RSA_MAGIC.length);
  if (magic.length !== RSA_MAGIC.length || !timingSafeEqual(magic, RSA_MAGIC)) {
    throw new Error('Payload is not an RSA hybrid container (missing NCR1 header)');
  }
  let offset = RSA_MAGIC.length;
  const wrappedKeyLength = payload.readUInt16BE(offset);
  offset += 2;
  if (payload.length < offset + wrappedKeyLength + AES_IV_LENGTH + AES_TAG_LENGTH) {
    throw new Error('RSA hybrid container is truncated');
  }
  const wrappedKey = payload.subarray(offset, offset + wrappedKeyLength);
  offset += wrappedKeyLength;
  const iv = payload.subarray(offset, offset + AES_IV_LENGTH);
  offset += AES_IV_LENGTH;
  const tag = payload.subarray(offset, offset + AES_TAG_LENGTH);
  offset += AES_TAG_LENGTH;
  const ciphertext = payload.subarray(offset);
  return rsaHybridDecryptFields({ wrappedKey, iv, tag, ciphertext }, privateKeyPem, passphrase);
}

export function isRsaHybridContainer(payload: Buffer): boolean {
  return payload.length >= RSA_MAGIC.length && payload.subarray(0, RSA_MAGIC.length).equals(RSA_MAGIC);
}

export function signDetached(data: Buffer, algorithm: SignAlgorithm, privateKey: KeyObject): Buffer {
  if (algorithm === 'rsa-pss-sha256') {
    return cryptoSign('sha256', data, {
      key: privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    });
  }
  if (algorithm === 'ecdsa-p256-sha256') {
    return cryptoSign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
  }
  if (algorithm === 'ecdsa-p384-sha384') {
    return cryptoSign('sha384', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
  }
  return cryptoSign(null, data, privateKey);
}

export function verifyDetached(
  data: Buffer,
  signature: Buffer,
  algorithm: SignAlgorithm,
  publicKey: KeyObject,
): boolean {
  if (algorithm === 'rsa-pss-sha256') {
    return cryptoVerify(
      'sha256',
      data,
      { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
      signature,
    );
  }
  if (algorithm === 'ecdsa-p256-sha256') {
    return cryptoVerify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
  }
  if (algorithm === 'ecdsa-p384-sha384') {
    return cryptoVerify('sha384', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
  }
  return cryptoVerify(null, data, publicKey, signature);
}
