/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  timingSafeEqual,
} from 'crypto';
import {
  AEAD_KEY_LENGTH,
  AEAD_NONCE_LENGTH,
  AEAD_TAG_LENGTH,
  aeadDecryptRaw,
  aeadEncryptRaw,
  assertMinimumRsaKeySize,
  MIN_MODERN_RSA_BITS,
  rsaOaepUnwrapSessionKey,
  rsaOaepWrapSessionKey,
  sha256Hex,
  signDetached,
  type SymmetricAeadAlgorithm,
  verifyDetached,
} from './crypto-core';
import { constantTimeEqualBuffers, hkdfSha256 } from './kdf-hash';
import { ml_dsa65, ml_kem768_x25519 } from '../vendor/noble-crypto';

export type PqcKeyKind = 'x25519-mlkem768' | 'mldsa65' | 'ed25519-mldsa65';

export type ModernSignatureAlgorithm =
  | 'ed25519'
  | 'ecdsa-p256-sha256'
  | 'ecdsa-p384-sha384'
  | 'ml-dsa-65'
  | 'ed25519-ml-dsa-65'
  | 'rsa-pss-sha256';

export type HybridKemSuite =
  | 'X25519MLKEM768-AES256GCM'
  | 'X25519MLKEM768-CHACHA20POLY1305'
  | 'X25519-AES256GCM'
  | 'RSAOAEP256-AES256GCM';

export type AgilityAlgorithmId = HybridKemSuite | 'AES256GCM' | 'CHACHA20POLY1305';

export interface CryptoAgilityEnvelope {
  ver: 'v2' | 'v2-pqc';
  alg: AgilityAlgorithmId;
  kid: string;
  payload: string;
  cty?: string;
}

const PEM_LABELS: Record<PqcKeyKind, { pub: string; priv: string }> = {
  'x25519-mlkem768': {
    pub: 'X25519-MLKEM768 PUBLIC KEY',
    priv: 'X25519-MLKEM768 PRIVATE KEY',
  },
  mldsa65: {
    pub: 'ML-DSA-65 PUBLIC KEY',
    priv: 'ML-DSA-65 PRIVATE KEY',
  },
  'ed25519-mldsa65': {
    pub: 'ED25519-MLDSA65 PUBLIC KEY',
    priv: 'ED25519-MLDSA65 PRIVATE KEY',
  },
};

function encodeArmor(label: string, raw: Uint8Array | Buffer): string {
  const b64 = Buffer.from(raw).toString('base64');
  const wrapped = b64.match(/.{1,64}/g)?.join('\n') ?? '';
  return `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----\n`;
}

export function decodePqcArmor(armored: string, expectedLabel?: string): { label: string; bytes: Buffer } {
  const match = /-----BEGIN ([A-Z0-9 -]+)-----\s*([\s\S]+?)\s*-----END \1-----/.exec(armored.trim());
  if (!match) {
    throw new Error('Invalid armored key block');
  }
  const label = match[1].trim();
  if (expectedLabel && label !== expectedLabel) {
    throw new Error(`Expected "${expectedLabel}" block; received "${label}"`);
  }
  const cleanB64 = match[2].replace(/\s+/g, '');
  return { label, bytes: Buffer.from(cleanB64, 'base64') };
}

export function isPqcArmoredPublicKey(text: string): PqcKeyKind | undefined {
  const trimmed = text.trim();
  if (trimmed.includes('-----BEGIN X25519-MLKEM768 PUBLIC KEY-----')) return 'x25519-mlkem768';
  if (trimmed.includes('-----BEGIN ML-DSA-65 PUBLIC KEY-----')) return 'mldsa65';
  if (trimmed.includes('-----BEGIN ED25519-MLDSA65 PUBLIC KEY-----')) return 'ed25519-mldsa65';
  return undefined;
}

export function generatePqcKeyPair(kind: PqcKeyKind): {
  publicPem: string;
  privatePem: string;
  fingerprint: string;
} {
  if (kind === 'x25519-mlkem768') {
    const kp = ml_kem768_x25519.keygen();
    try {
      const publicBuf = Buffer.from(kp.publicKey);
      const privateBuf = Buffer.from(kp.secretKey);
      return {
        publicPem: encodeArmor(PEM_LABELS[kind].pub, publicBuf),
        privatePem: encodeArmor(PEM_LABELS[kind].priv, privateBuf),
        fingerprint: 'SHA256:' + sha256Hex(publicBuf),
      };
    } finally {
      kp.secretKey.fill(0);
    }
  }

  if (kind === 'mldsa65') {
    const kp = ml_dsa65.keygen();
    try {
      const publicBuf = Buffer.from(kp.publicKey);
      const privateBuf = Buffer.from(kp.secretKey);
      return {
        publicPem: encodeArmor(PEM_LABELS[kind].pub, publicBuf),
        privatePem: encodeArmor(PEM_LABELS[kind].priv, privateBuf),
        fingerprint: 'SHA256:' + sha256Hex(publicBuf),
      };
    } finally {
      kp.secretKey.fill(0);
    }
  }

  // Hybrid dual signature: Ed25519 (SPKI/PKCS8 DER) + ML-DSA-65
  const edPair = generateKeyPairSync('ed25519');
  const edPubDer = Buffer.from(edPair.publicKey.export({ type: 'spki', format: 'der' }));
  const edPrivDer = Buffer.from(edPair.privateKey.export({ type: 'pkcs8', format: 'der' }));
  const pqPair = ml_dsa65.keygen();
  try {
    const pubPrefix = Buffer.alloc(2);
    pubPrefix.writeUInt16BE(edPubDer.length, 0);
    const packedPub = Buffer.concat([pubPrefix, edPubDer, Buffer.from(pqPair.publicKey)]);

    const privPrefix = Buffer.alloc(2);
    privPrefix.writeUInt16BE(edPrivDer.length, 0);
    const packedPriv = Buffer.concat([privPrefix, edPrivDer, Buffer.from(pqPair.secretKey)]);

    const result = {
      publicPem: encodeArmor(PEM_LABELS[kind].pub, packedPub),
      privatePem: encodeArmor(PEM_LABELS[kind].priv, packedPriv),
      fingerprint: 'SHA256:' + sha256Hex(packedPub),
    };
    packedPriv.fill(0);
    edPrivDer.fill(0);
    return result;
  } finally {
    pqPair.secretKey.fill(0);
  }
}

export function validateAndFingerprintPqcPublic(armored: string): {
  kind: PqcKeyKind;
  canonicalPublic: string;
  fingerprint: string;
} {
  const kind = isPqcArmoredPublicKey(armored);
  if (!kind) {
    throw new Error('Unrecognized PQC public key header');
  }
  const { bytes } = decodePqcArmor(armored, PEM_LABELS[kind].pub);
  if (kind === 'x25519-mlkem768' && bytes.length !== 1216) {
    throw new Error(`Invalid X25519-MLKEM768 public key length: expected 1216 bytes, got ${bytes.length}`);
  }
  if (kind === 'mldsa65' && bytes.length !== 1952) {
    throw new Error(`Invalid ML-DSA-65 public key length: expected 1952 bytes, got ${bytes.length}`);
  }
  if (kind === 'ed25519-mldsa65') {
    if (bytes.length < 2 + 32 + 1952) {
      throw new Error('Invalid ED25519-MLDSA65 hybrid public key length');
    }
    const edLen = bytes.readUInt16BE(0);
    if (2 + edLen + 1952 !== bytes.length) {
      throw new Error('Malformed ED25519-MLDSA65 hybrid public key structure');
    }
    const edKey = createPublicKey({ key: bytes.subarray(2, 2 + edLen), format: 'der', type: 'spki' });
    if (edKey.asymmetricKeyType !== 'ed25519') {
      throw new Error('Hybrid signature key classical component is not Ed25519');
    }
  }
  return {
    kind,
    canonicalPublic: encodeArmor(PEM_LABELS[kind].pub, bytes),
    fingerprint: 'SHA256:' + sha256Hex(bytes),
  };
}

// ─── Modern Digital Signatures (Classical + Post-Quantum + Hybrid) ─────────

const ED25519_SIG_BYTES = 64;
const MLDSA65_SIG_BYTES = 3309;

export function signModernDetached(
  data: Buffer,
  algorithm: ModernSignatureAlgorithm,
  privateKeyMaterial: string,
  passphrase?: string,
): Buffer {
  if (algorithm === 'ml-dsa-65') {
    const { bytes: secretKey } = decodePqcArmor(privateKeyMaterial, PEM_LABELS.mldsa65.priv);
    try {
      if (secretKey.length !== 4032) {
        throw new Error(`Invalid ML-DSA-65 secret key length: expected 4032, got ${secretKey.length}`);
      }
      return Buffer.from(ml_dsa65.sign(new Uint8Array(data), new Uint8Array(secretKey)));
    } finally {
      secretKey.fill(0);
    }
  }

  if (algorithm === 'ed25519-ml-dsa-65') {
    const { bytes } = decodePqcArmor(privateKeyMaterial, PEM_LABELS['ed25519-mldsa65'].priv);
    try {
      if (bytes.length < 2 + 32 + 4032) {
        throw new Error('Malformed ED25519-MLDSA65 private key');
      }
      const edLen = bytes.readUInt16BE(0);
      if (2 + edLen + 4032 !== bytes.length) {
        throw new Error('Malformed ED25519-MLDSA65 private key components');
      }
      const edKey = createPrivateKey({ key: bytes.subarray(2, 2 + edLen), format: 'der', type: 'pkcs8' });
      const edSig = signDetached(data, 'ed25519', edKey);
      const pqSecret = new Uint8Array(bytes.subarray(2 + edLen));
      try {
        const pqSig = Buffer.from(ml_dsa65.sign(new Uint8Array(data), pqSecret));
        return Buffer.concat([edSig, pqSig]);
      } finally {
        pqSecret.fill(0);
      }
    } finally {
      bytes.fill(0);
    }
  }

  const keyObj = createPrivateKey(passphrase ? { key: privateKeyMaterial, passphrase } : privateKeyMaterial);
  if (algorithm === 'rsa-pss-sha256') {
    assertMinimumRsaKeySize(keyObj, MIN_MODERN_RSA_BITS);
  }
  return signDetached(data, algorithm, keyObj);
}

export function verifyModernDetached(
  data: Buffer,
  signature: Buffer,
  algorithm: ModernSignatureAlgorithm,
  publicKeyMaterial: string,
): boolean {
  try {
    if (algorithm === 'ml-dsa-65') {
      if (signature.length !== MLDSA65_SIG_BYTES) return false;
      const { bytes: pubKey } = decodePqcArmor(publicKeyMaterial, PEM_LABELS.mldsa65.pub);
      if (pubKey.length !== 1952) return false;
      return ml_dsa65.verify(new Uint8Array(signature), new Uint8Array(data), new Uint8Array(pubKey));
    }

    if (algorithm === 'ed25519-ml-dsa-65') {
      if (signature.length !== ED25519_SIG_BYTES + MLDSA65_SIG_BYTES) return false;
      const { bytes } = decodePqcArmor(publicKeyMaterial, PEM_LABELS['ed25519-mldsa65'].pub);
      const edLen = bytes.readUInt16BE(0);
      if (2 + edLen + 1952 !== bytes.length) return false;
      const edPub = createPublicKey({ key: bytes.subarray(2, 2 + edLen), format: 'der', type: 'spki' });
      const pqPub = new Uint8Array(bytes.subarray(2 + edLen));
      const edOk = verifyDetached(data, signature.subarray(0, ED25519_SIG_BYTES), 'ed25519', edPub);
      const pqOk = ml_dsa65.verify(new Uint8Array(signature.subarray(ED25519_SIG_BYTES)), new Uint8Array(data), pqPub);
      return edOk && pqOk;
    }

    const pubObj = createPublicKey(publicKeyMaterial);
    return verifyDetached(data, signature, algorithm, pubObj);
  } catch {
    return false;
  }
}

// ─── Hybrid KEM + DEM Envelope Encryption (`NCH2` — Section 2) ────────────
// Layout: Magic "NCH2" (4B) | suiteId (1B) | kidLen (1B) | kid | encDekLen (2B BE) | encryptedDek | Nonce(12B) | Ciphertext | Tag(16B)

const NCH2_MAGIC = Buffer.from('NCH2', 'ascii');
const SUITE_TO_ID: Record<HybridKemSuite, number> = {
  'X25519MLKEM768-AES256GCM': 0x01,
  'X25519MLKEM768-CHACHA20POLY1305': 0x02,
  'X25519-AES256GCM': 0x03,
  'RSAOAEP256-AES256GCM': 0x04,
};
const ID_TO_SUITE: Record<number, HybridKemSuite> = {
  0x01: 'X25519MLKEM768-AES256GCM',
  0x02: 'X25519MLKEM768-CHACHA20POLY1305',
  0x03: 'X25519-AES256GCM',
  0x04: 'RSAOAEP256-AES256GCM',
};

const XWING_CT_LEN = 1120;
const X25519_SPKI_DER_LEN_PREFIX = 2;

function suiteAeadAlgorithm(suite: HybridKemSuite): SymmetricAeadAlgorithm {
  return suite === 'X25519MLKEM768-CHACHA20POLY1305' ? 'chacha20-poly1305' : 'aes-256-gcm';
}

export function isNch2Container(payload: Buffer): boolean {
  return payload.length >= NCH2_MAGIC.length && payload.subarray(0, NCH2_MAGIC.length).equals(NCH2_MAGIC);
}

export function inspectNch2Header(payload: Buffer): { suite: HybridKemSuite; kid?: string } {
  if (payload.length < 8 + AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
    throw new Error('Payload is too short to be a valid NCH2 hybrid container');
  }
  if (!timingSafeEqual(payload.subarray(0, 4), NCH2_MAGIC)) {
    throw new Error('Payload is missing NCH2 header');
  }
  const suite = ID_TO_SUITE[payload[4]];
  if (!suite) {
    throw new Error(`Unsupported NCH2 hybrid suite id 0x${payload[4].toString(16)}`);
  }
  const kidLen = payload[5];
  if (payload.length < 6 + kidLen + 2 + AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
    throw new Error('NCH2 hybrid container header is truncated');
  }
  const kid = kidLen > 0 ? payload.subarray(6, 6 + kidLen).toString('utf8') : undefined;
  return { suite, kid };
}

function wrapDekWithSharedSecret(sharedSecret: Buffer, kemContext: Buffer, infoLabel: string, dek: Buffer): Buffer {
  const salt = kemContext.subarray(0, Math.min(32, kemContext.length));
  const kek = hkdfSha256(sharedSecret, salt, infoLabel, AEAD_KEY_LENGTH);
  try {
    // 12B nonce + 32B wrapped DEK + 16B tag = 60 bytes
    return aeadEncryptRaw(dek, kek, { algorithm: 'aes-256-gcm', aad: Buffer.from(infoLabel, 'utf8') });
  } finally {
    kek.fill(0);
  }
}

function unwrapDekWithSharedSecret(
  sharedSecret: Buffer,
  kemContext: Buffer,
  infoLabel: string,
  wrappedPacket: Buffer,
): Buffer {
  const salt = kemContext.subarray(0, Math.min(32, kemContext.length));
  const kek = hkdfSha256(sharedSecret, salt, infoLabel, AEAD_KEY_LENGTH);
  try {
    return aeadDecryptRaw(wrappedPacket, kek, { algorithm: 'aes-256-gcm', aad: Buffer.from(infoLabel, 'utf8') });
  } finally {
    kek.fill(0);
  }
}

export interface HybridEnvelopeEncryptInput {
  suite: HybridKemSuite;
  plaintext: Buffer;
  recipientPublicKey: string;
  kid?: string;
  aad?: Buffer;
}

export function hybridEnvelopeEncrypt(input: HybridEnvelopeEncryptInput): Buffer {
  const { suite, plaintext, recipientPublicKey } = input;
  const suiteId = SUITE_TO_ID[suite];
  if (!suiteId) {
    throw new Error(`Unsupported hybrid KEM suite "${suite}"`);
  }
  const kidBytes = input.kid ? Buffer.from(input.kid, 'utf8') : Buffer.alloc(0);
  if (kidBytes.length > 255) {
    throw new Error('Key ID (kid) must not exceed 255 UTF-8 bytes');
  }

  // Step 1: Fresh one-time 32-byte random DEK.
  const dek = randomBytes(AEAD_KEY_LENGTH);
  try {
    let encryptedDek: Buffer;
    const infoLabel = `HPKE-NCH2-v2|${suite}|${input.kid ?? ''}`;

    // Step 2: Encapsulate / wrap DEK with Recipient Public Key.
    if (suite === 'X25519MLKEM768-AES256GCM' || suite === 'X25519MLKEM768-CHACHA20POLY1305') {
      const { bytes: pubBytes } = decodePqcArmor(recipientPublicKey, PEM_LABELS['x25519-mlkem768'].pub);
      if (pubBytes.length !== 1216) {
        throw new Error(`Invalid X25519-MLKEM768 public key length: ${pubBytes.length}`);
      }
      const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(new Uint8Array(pubBytes));
      const ssBuf = Buffer.from(sharedSecret);
      try {
        const kemCtBuf = Buffer.from(cipherText);
        const wrappedDek = wrapDekWithSharedSecret(ssBuf, kemCtBuf, infoLabel, dek);
        encryptedDek = Buffer.concat([kemCtBuf, wrappedDek]);
      } finally {
        sharedSecret.fill(0);
        ssBuf.fill(0);
      }
    } else if (suite === 'X25519-AES256GCM') {
      const recipientPub = createPublicKey(recipientPublicKey);
      if (recipientPub.asymmetricKeyType !== 'x25519') {
        throw new Error(`X25519 hybrid suite requires an X25519 public key; got ${recipientPub.asymmetricKeyType}`);
      }
      const ephemeral = generateKeyPairSync('x25519');
      const ephPubDer = Buffer.from(ephemeral.publicKey.export({ type: 'spki', format: 'der' }));
      const sharedSecret = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientPub });
      try {
        const wrappedDek = wrapDekWithSharedSecret(sharedSecret, ephPubDer, infoLabel, dek);
        const lenBuf = Buffer.alloc(X25519_SPKI_DER_LEN_PREFIX);
        lenBuf.writeUInt16BE(ephPubDer.length, 0);
        encryptedDek = Buffer.concat([lenBuf, ephPubDer, wrappedDek]);
      } finally {
        sharedSecret.fill(0);
      }
    } else {
      encryptedDek = rsaOaepWrapSessionKey(recipientPublicKey, dek, { enforceMinModulus: true });
    }

    // Step 3: Encrypt payload with DEK + 12B Nonce, binding [Header + kid + externalAad] into AAD.
    const header = Buffer.concat([NCH2_MAGIC, Buffer.from([suiteId, kidBytes.length]), kidBytes]);
    const encDekPrefix = Buffer.alloc(2);
    encDekPrefix.writeUInt16BE(encryptedDek.length, 0);
    const effectiveAad = input.aad ? Buffer.concat([header, Buffer.from([0x00]), input.aad]) : header;
    const rawAead = aeadEncryptRaw(plaintext, dek, {
      algorithm: suiteAeadAlgorithm(suite),
      aad: effectiveAad,
    });

    // Step 4: Pack [Header + Key ID] + [Encrypted DEK] + [Nonce (12B)] + [Ciphertext] + [Tag (16B)].
    return Buffer.concat([header, encDekPrefix, encryptedDek, rawAead]);
  } finally {
    // Immediately wipe raw DEK from RAM.
    dek.fill(0);
  }
}

export function hybridEnvelopeDecrypt(
  payload: Buffer,
  recipientPrivateKey: string,
  options: { passphrase?: string; aad?: Buffer } = {},
): { plaintext: Buffer; suite: HybridKemSuite; kid?: string } {
  const { suite, kid } = inspectNch2Header(payload);
  const kidLen = payload[5];
  const headerEnd = 6 + kidLen;
  const header = payload.subarray(0, headerEnd);
  const encDekLen = payload.readUInt16BE(headerEnd);
  const encDekStart = headerEnd + 2;
  const encDekEnd = encDekStart + encDekLen;
  if (payload.length < encDekEnd + AEAD_NONCE_LENGTH + AEAD_TAG_LENGTH) {
    throw new Error('NCH2 hybrid container body is truncated');
  }
  const encryptedDek = payload.subarray(encDekStart, encDekEnd);
  const aeadPacket = payload.subarray(encDekEnd);
  const infoLabel = `HPKE-NCH2-v2|${suite}|${kid ?? ''}`;

  let dek: Buffer | undefined;
  try {
    if (suite === 'X25519MLKEM768-AES256GCM' || suite === 'X25519MLKEM768-CHACHA20POLY1305') {
      if (encryptedDek.length < XWING_CT_LEN + AEAD_NONCE_LENGTH + AEAD_KEY_LENGTH + AEAD_TAG_LENGTH) {
        throw new Error('Truncated X25519-MLKEM768 encapsulated key');
      }
      const { bytes: secBytes } = decodePqcArmor(recipientPrivateKey, PEM_LABELS['x25519-mlkem768'].priv);
      try {
        const kemCt = encryptedDek.subarray(0, XWING_CT_LEN);
        const wrappedDek = encryptedDek.subarray(XWING_CT_LEN);
        const sharedSecret = ml_kem768_x25519.decapsulate(new Uint8Array(kemCt), new Uint8Array(secBytes));
        const ssBuf = Buffer.from(sharedSecret);
        try {
          dek = unwrapDekWithSharedSecret(ssBuf, kemCt, infoLabel, wrappedDek);
        } finally {
          sharedSecret.fill(0);
          ssBuf.fill(0);
        }
      } finally {
        secBytes.fill(0);
      }
    } else if (suite === 'X25519-AES256GCM') {
      if (encryptedDek.length < X25519_SPKI_DER_LEN_PREFIX + 32) {
        throw new Error('Truncated X25519 encapsulated key');
      }
      const ephLen = encryptedDek.readUInt16BE(0);
      const ephDer = encryptedDek.subarray(X25519_SPKI_DER_LEN_PREFIX, X25519_SPKI_DER_LEN_PREFIX + ephLen);
      const wrappedDek = encryptedDek.subarray(X25519_SPKI_DER_LEN_PREFIX + ephLen);
      const ephPub = createPublicKey({ key: ephDer, format: 'der', type: 'spki' });
      const ownPriv = createPrivateKey(
        options.passphrase ? { key: recipientPrivateKey, passphrase: options.passphrase } : recipientPrivateKey,
      );
      if (ownPriv.asymmetricKeyType !== 'x25519') {
        throw new Error(`X25519 decryption requires an X25519 private key; got ${ownPriv.asymmetricKeyType}`);
      }
      const sharedSecret = diffieHellman({ privateKey: ownPriv, publicKey: ephPub });
      try {
        dek = unwrapDekWithSharedSecret(sharedSecret, ephDer, infoLabel, wrappedDek);
      } finally {
        sharedSecret.fill(0);
      }
    } else {
      dek = rsaOaepUnwrapSessionKey(recipientPrivateKey, encryptedDek, options.passphrase, {
        enforceMinModulus: true,
      });
    }

    const effectiveAad = options.aad ? Buffer.concat([header, Buffer.from([0x00]), options.aad]) : header;
    const plaintext = aeadDecryptRaw(aeadPacket, dek, {
      algorithm: suiteAeadAlgorithm(suite),
      aad: effectiveAad,
    });
    return { plaintext, suite, kid };
  } finally {
    if (dek) dek.fill(0);
  }
}

// ─── Sign-then-Encrypt Inner Frame with Recipient (`aud`) Binding (Section 4) ─

const SIGNED_FRAME_MAGIC = Buffer.from('NCSF', 'ascii');
const SIGNED_FRAME_DOMAIN = Buffer.from('NCB-STE-v2\0', 'utf8');

export interface SignedFrameMetadata {
  ver: 'v2';
  alg: ModernSignatureAlgorithm;
  kid?: string;
  iss?: string;
  /** Mandatory recipient identifier (`aud` / `recipient_id`) preventing forwarding impersonation. */
  aud: string;
  iat: number;
  cty?: string;
}

export function isSignedFrame(data: Buffer): boolean {
  return data.length >= SIGNED_FRAME_MAGIC.length && data.subarray(0, 4).equals(SIGNED_FRAME_MAGIC);
}

export function packSignedFrame(input: {
  plaintext: Buffer;
  algorithm: ModernSignatureAlgorithm;
  signerPrivateKey: string;
  signerPassphrase?: string;
  signerKid?: string;
  issuer?: string;
  recipientId: string;
  contentType?: string;
}): Buffer {
  const aud = input.recipientId.trim();
  if (!aud) {
    throw new Error('Sign-then-Encrypt requires a non-empty recipient identifier (aud / recipient_id)');
  }
  const metadata: SignedFrameMetadata = {
    ver: 'v2',
    alg: input.algorithm,
    ...(input.signerKid ? { kid: input.signerKid } : {}),
    ...(input.issuer ? { iss: input.issuer } : {}),
    aud,
    iat: Math.floor(Date.now() / 1000),
    ...(input.contentType ? { cty: input.contentType } : {}),
  };
  const metaBytes = Buffer.from(JSON.stringify(metadata), 'utf8');
  if (metaBytes.length > 65535) {
    throw new Error('Signed frame metadata exceeds maximum size');
  }
  const signingInput = Buffer.concat([SIGNED_FRAME_DOMAIN, metaBytes, Buffer.from([0x00]), input.plaintext]);
  const signature = signModernDetached(signingInput, input.algorithm, input.signerPrivateKey, input.signerPassphrase);
  if (signature.length > 65535) {
    throw new Error('Signature exceeds maximum frame size');
  }
  const metaLenBuf = Buffer.alloc(2);
  metaLenBuf.writeUInt16BE(metaBytes.length, 0);
  const sigLenBuf = Buffer.alloc(2);
  sigLenBuf.writeUInt16BE(signature.length, 0);
  return Buffer.concat([SIGNED_FRAME_MAGIC, metaLenBuf, metaBytes, sigLenBuf, signature, input.plaintext]);
}

export function inspectSignedFrameMetadata(frame: Buffer): SignedFrameMetadata {
  if (frame.length < 8 || !timingSafeEqual(frame.subarray(0, 4), SIGNED_FRAME_MAGIC)) {
    throw new Error('Payload does not contain a valid signed inner frame');
  }
  const metaLen = frame.readUInt16BE(4);
  if (frame.length < 6 + metaLen + 2) {
    throw new Error('Signed frame metadata is truncated');
  }
  const parsed = JSON.parse(frame.subarray(6, 6 + metaLen).toString('utf8')) as Partial<SignedFrameMetadata>;
  if (parsed.ver !== 'v2' || typeof parsed.alg !== 'string' || typeof parsed.aud !== 'string' || !parsed.aud) {
    throw new Error('Malformed signed frame metadata');
  }
  return parsed as SignedFrameMetadata;
}

export function unpackAndVerifySignedFrame(input: {
  frame: Buffer;
  verifierPublicKey: string;
  expectedRecipientId?: string;
  allowedAlgorithms?: ModernSignatureAlgorithm[];
}): { plaintext: Buffer; metadata: SignedFrameMetadata } {
  const metadata = inspectSignedFrameMetadata(input.frame);
  if (input.allowedAlgorithms && !input.allowedAlgorithms.includes(metadata.alg)) {
    throw new Error(`Disallowed signature algorithm "${metadata.alg}" in signed frame`);
  }
  if (input.expectedRecipientId) {
    const actualAud = Buffer.from(metadata.aud, 'utf8');
    const expectedAud = Buffer.from(input.expectedRecipientId.trim(), 'utf8');
    if (!constantTimeEqualBuffers(actualAud, expectedAud)) {
      throw new Error(
        `Recipient mismatch in signed payload: expected aud="${input.expectedRecipientId}", got "${metadata.aud}"`,
      );
    }
  }
  const metaLen = input.frame.readUInt16BE(4);
  const metaBytes = input.frame.subarray(6, 6 + metaLen);
  const sigOffset = 6 + metaLen;
  const sigLen = input.frame.readUInt16BE(sigOffset);
  const sigStart = sigOffset + 2;
  const sigEnd = sigStart + sigLen;
  if (input.frame.length < sigEnd) {
    throw new Error('Signed frame signature is truncated');
  }
  const signature = input.frame.subarray(sigStart, sigEnd);
  const plaintext = input.frame.subarray(sigEnd);
  const signingInput = Buffer.concat([SIGNED_FRAME_DOMAIN, metaBytes, Buffer.from([0x00]), plaintext]);
  const valid = verifyModernDetached(signingInput, signature, metadata.alg, input.verifierPublicKey);
  if (!valid) {
    throw new Error('Inner digital signature verification failed');
  }
  return { plaintext, metadata };
}

// ─── Crypto-Agility JSON Wire Envelope (Section 7) ─────────────────────────

const PQC_ALG_SET: ReadonlySet<AgilityAlgorithmId> = new Set([
  'X25519MLKEM768-AES256GCM',
  'X25519MLKEM768-CHACHA20POLY1305',
]);

export function formatAgilityEnvelope(input: {
  alg: AgilityAlgorithmId;
  kid: string;
  binaryEnvelope: Buffer;
  contentType?: string;
}): Buffer {
  const ver: 'v2' | 'v2-pqc' = PQC_ALG_SET.has(input.alg) ? 'v2-pqc' : 'v2';
  const envelope: CryptoAgilityEnvelope = {
    ver,
    alg: input.alg,
    kid: input.kid,
    payload: input.binaryEnvelope.toString('base64'),
  };
  if (input.contentType) {
    envelope.cty = input.contentType;
  }
  return Buffer.from(JSON.stringify(envelope), 'utf8');
}

export function tryParseAgilityEnvelope(raw: Buffer | string): CryptoAgilityEnvelope | undefined {
  try {
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    if (!text.trim().startsWith('{')) return undefined;
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (
      (parsed.ver === 'v2' || parsed.ver === 'v2-pqc') &&
      typeof parsed.alg === 'string' &&
      typeof parsed.kid === 'string' &&
      parsed.kid.trim() !== '' &&
      typeof parsed.payload === 'string'
    ) {
      return {
        ver: parsed.ver,
        alg: parsed.alg as AgilityAlgorithmId,
        kid: parsed.kid,
        payload: parsed.payload,
        cty: typeof parsed.cty === 'string' && parsed.cty.trim() !== '' ? parsed.cty : undefined,
      };
    }
  } catch {
    // Not a v2 Crypto-Agility JSON envelope.
  }
  return undefined;
}
