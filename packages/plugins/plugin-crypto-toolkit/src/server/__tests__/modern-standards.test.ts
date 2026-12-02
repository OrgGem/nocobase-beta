/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { generateKeyPairSync, randomBytes } from 'crypto';
import type { Application } from '@nocobase/server';
import { describe, expect, it } from 'vitest';
import {
  AEAD_MAX_RANDOM_NONCE_ENCRYPTIONS,
  aeadDecryptRaw,
  aeadEncryptRaw,
  generateRawKeyPair,
  ncb2Decrypt,
  ncb2Encrypt,
} from '../services/crypto-core';
import { decryptGatewayPayload, encryptGatewayPayload } from '../services/gateway-crypto';
import {
  ARGON2ID_MIN_MEMORY_KIB,
  assertSafeDigestAlgorithm,
  hashHex,
  hashPasswordArgon2id,
  hkdfSha256,
  pbkdf2Sha256Async,
  verifyHmacConstantTime,
  verifyPasswordArgon2id,
  hmacHex,
} from '../services/kdf-hash';
import {
  assertKeyAllowedForOperation,
  normalizeKeyPurposeForKind,
  resolveSecretMaterial,
} from '../services/key-lifecycle';
import {
  generatePqcKeyPair,
  hybridEnvelopeDecrypt,
  hybridEnvelopeEncrypt,
  packSignedFrame,
  signModernDetached,
  tryParseAgilityEnvelope,
  unpackAndVerifySignedFrame,
  verifyModernDetached,
} from '../services/pqc-hybrid';

describe('Section 1: Modern Symmetric AEAD (AES-256-GCM & ChaCha20-Poly1305 + AAD)', () => {
  const plaintext = Buffer.from('Modern AEAD payload — 2026 PQC ready', 'utf8');

  it.each(['aes-256-gcm', 'chacha20-poly1305'] as const)(
    'packs [Nonce(12B) + Ciphertext(N) + Tag(16B)] (N + 28 bytes) and enforces AAD for %s',
    (algorithm) => {
      const key = randomBytes(32);
      const aad = Buffer.from('kid=ktk-202612-01|user=42|v=2', 'utf8');
      const packet = aeadEncryptRaw(plaintext, key, { algorithm, aad });
      expect(packet.length).toBe(plaintext.length + 28);

      const decrypted = aeadDecryptRaw(packet, key, { algorithm, aad });
      expect(decrypted.equals(plaintext)).toBe(true);

      // Tampering with AAD by even 1 bit must fail decryption
      const wrongAad = Buffer.from('kid=ktk-202612-01|user=43|v=2', 'utf8');
      expect(() => aeadDecryptRaw(packet, key, { algorithm, aad: wrongAad })).toThrow();
    },
  );

  it('round-trips NCB2 standalone container with HKDF subkey, Argon2id passphrase, and header AAD', async () => {
    const key = randomBytes(32);
    const aad = Buffer.from('file:invoice-001.pdf');
    const hkdfBox = await ncb2Encrypt({
      plaintext,
      algorithm: 'chacha20-poly1305',
      key,
      useHkdfSubkey: true,
      kid: 'ktk-sym-1',
      aad,
    });
    const decHkdf = await ncb2Decrypt(hkdfBox, { key }, { aad });
    expect(decHkdf.plaintext.equals(plaintext)).toBe(true);
    expect(decHkdf.kid).toBe('ktk-sym-1');
    expect(decHkdf.algorithm).toBe('chacha20-poly1305');

    // Tampering with the unencrypted kid byte in the NCB2 header must fail AAD authentication
    const tamperedHeader = Buffer.from(hkdfBox);
    tamperedHeader[6] ^= 0x01;
    await expect(ncb2Decrypt(tamperedHeader, { key }, { aad })).rejects.toThrow();

    // Argon2id passphrase-backed NCB2
    const passBox = await ncb2Encrypt({
      plaintext,
      algorithm: 'aes-256-gcm',
      passphrase: 'correct-horse-battery-staple',
      kid: 'ktk-pass-1',
    });
    const decPass = await ncb2Decrypt(passBox, { passphrase: 'correct-horse-battery-staple' });
    expect(decPass.plaintext.equals(plaintext)).toBe(true);
  });
});

describe('Section 2: Hybrid KEM+DEM (HPKE X25519 + ML-KEM-768, X25519, RSA-OAEP >= 3072)', () => {
  const plaintext = Buffer.from('End-to-end confidential partner payload');

  it('round-trips X25519 + ML-KEM-768 (FIPS 203) hybrid envelope with kid AAD binding', () => {
    const kp = generatePqcKeyPair('x25519-mlkem768');
    const aad = Buffer.from('route:/orders');
    const box = hybridEnvelopeEncrypt({
      suite: 'X25519MLKEM768-AES256GCM',
      plaintext,
      recipientPublicKey: kp.publicPem,
      kid: 'ktk-pqc-kem-1',
      aad,
    });

    const dec = hybridEnvelopeDecrypt(box, kp.privatePem, { aad });
    expect(dec.plaintext.equals(plaintext)).toBe(true);
    expect(dec.kid).toBe('ktk-pqc-kem-1');
    expect(dec.suite).toBe('X25519MLKEM768-AES256GCM');

    // Tampering with AAD context rejects decryption
    expect(() => hybridEnvelopeDecrypt(box, kp.privatePem, { aad: Buffer.from('route:/payments') })).toThrow();
  });

  it('round-trips X25519 + ML-KEM-768 with ChaCha20-Poly1305 DEM', () => {
    const kp = generatePqcKeyPair('x25519-mlkem768');
    const box = hybridEnvelopeEncrypt({
      suite: 'X25519MLKEM768-CHACHA20POLY1305',
      plaintext,
      recipientPublicKey: kp.publicPem,
      kid: 'ktk-pqc-chacha',
    });
    const dec = hybridEnvelopeDecrypt(box, kp.privatePem);
    expect(dec.plaintext.equals(plaintext)).toBe(true);
  });

  it('rejects RSA-2048 keys in modern v2 RSA-OAEP hybrid mode while allowing RSA-3072+', () => {
    const weakRsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const weakPub = weakRsa.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(() =>
      hybridEnvelopeEncrypt({
        suite: 'RSAOAEP256-AES256GCM',
        plaintext,
        recipientPublicKey: weakPub,
        kid: 'weak-rsa',
      }),
    ).toThrow(/3072/);

    const strongRsa = generateRawKeyPair('rsa-3072');
    const box = hybridEnvelopeEncrypt({
      suite: 'RSAOAEP256-AES256GCM',
      plaintext,
      recipientPublicKey: strongRsa.publicPem,
      kid: 'strong-rsa',
    });
    expect(hybridEnvelopeDecrypt(box, strongRsa.privatePem).plaintext.equals(plaintext)).toBe(true);
  });
});

describe('Section 4: Digital Signatures (Ed25519, ECDSA P-256/P-384, ML-DSA-65, Hybrid) & Sign-then-Encrypt', () => {
  const msg = Buffer.from('Signed financial instruction #9912');

  it('signs and verifies ECDSA P-256 and P-384', () => {
    const p256 = generateRawKeyPair('ecdsa-p256');
    const sig256 = signModernDetached(msg, 'ecdsa-p256-sha256', p256.privatePem);
    expect(sig256.length).toBe(64);
    expect(verifyModernDetached(msg, sig256, 'ecdsa-p256-sha256', p256.publicPem)).toBe(true);

    const p384 = generateRawKeyPair('ecdsa-p384');
    const sig384 = signModernDetached(msg, 'ecdsa-p384-sha384', p384.privatePem);
    expect(sig384.length).toBe(96);
    expect(verifyModernDetached(msg, sig384, 'ecdsa-p384-sha384', p384.publicPem)).toBe(true);
  });

  it('signs and verifies NIST FIPS 204 ML-DSA-65 and Hybrid Ed25519 + ML-DSA-65', () => {
    const mldsa = generatePqcKeyPair('mldsa65');
    const pqSig = signModernDetached(msg, 'ml-dsa-65', mldsa.privatePem);
    expect(verifyModernDetached(msg, pqSig, 'ml-dsa-65', mldsa.publicPem)).toBe(true);

    const hybrid = generatePqcKeyPair('ed25519-mldsa65');
    const hySig = signModernDetached(msg, 'ed25519-ml-dsa-65', hybrid.privatePem);
    expect(verifyModernDetached(msg, hySig, 'ed25519-ml-dsa-65', hybrid.publicPem)).toBe(true);

    // Tampering with EITHER the classical Ed25519 half (byte 0) OR the ML-DSA-65 half (last byte) MUST fail!
    const badEd = Buffer.from(hySig);
    badEd[0] ^= 0xff;
    expect(verifyModernDetached(msg, badEd, 'ed25519-ml-dsa-65', hybrid.publicPem)).toBe(false);

    const badPq = Buffer.from(hySig);
    badPq[badPq.length - 1] ^= 0xff;
    expect(verifyModernDetached(msg, badPq, 'ed25519-ml-dsa-65', hybrid.publicPem)).toBe(false);
  });

  it('enforces aud (recipient_id) inside Sign-then-Encrypt to block forwarding impersonation', () => {
    const signer = generatePqcKeyPair('ed25519-mldsa65');
    const frame = packSignedFrame({
      plaintext: msg,
      algorithm: 'ed25519-ml-dsa-65',
      signerPrivateKey: signer.privatePem,
      signerKid: 'ktk-sig-own',
      issuer: 'nocobase-gateway',
      recipientId: 'partner-bank-A',
    });

    const ok = unpackAndVerifySignedFrame({
      frame,
      verifierPublicKey: signer.publicPem,
      expectedRecipientId: 'partner-bank-A',
    });
    expect(ok.plaintext.equals(msg)).toBe(true);

    // Forwarding the signed inner frame to partner-bank-B fails recipient verification
    expect(() =>
      unpackAndVerifySignedFrame({
        frame,
        verifierPublicKey: signer.publicPem,
        expectedRecipientId: 'partner-bank-B',
      }),
    ).toThrow(/Recipient mismatch/);
  });
});

describe('Section 5 & 6: Argon2id, HKDF-SHA256, PBKDF2 >= 600k, BLAKE3/SHA3, and Banned Hash Guard', () => {
  it('hashes and verifies passwords with Argon2id (m >= 19 MiB) in constant time', async () => {
    const phc = await hashPasswordArgon2id('S3cur3-P@ssphrase-2026!');
    expect(phc).toContain(`$argon2id$v=19$m=${ARGON2ID_MIN_MEMORY_KIB}`);
    expect(await verifyPasswordArgon2id('S3cur3-P@ssphrase-2026!', phc)).toBe(true);
    expect(await verifyPasswordArgon2id('Wrong-Password', phc)).toBe(false);
  }, 30000);

  it('enforces PBKDF2 >= 600,000 iterations and HKDF-SHA256 derivation', async () => {
    await expect(pbkdf2Sha256Async('pw', randomBytes(16), 100_000)).rejects.toThrow(/600000/);
    const derived = await pbkdf2Sha256Async('pw', randomBytes(16), 600_000, 32);
    expect(derived.length).toBe(32);
    expect(hkdfSha256(randomBytes(32), randomBytes(16), 'ctx', 32).length).toBe(32);
  });

  it('supports BLAKE3, SHA3-256, HMAC-SHA384 and explicitly rejects MD5 and SHA-1', () => {
    expect(hashHex('blake3', 'abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashHex('sha3-256', 'abc')).toMatch(/^[0-9a-f]{64}$/);
    const mac = hmacHex('sha384', 'secret', 'body');
    expect(verifyHmacConstantTime('sha384', 'secret', 'body', mac)).toBe(true);
    expect(() => assertSafeDigestAlgorithm('md5')).toThrow(/prohibited/);
    expect(() => assertSafeDigestAlgorithm('sha1')).toThrow(/prohibited/);
  });
});

describe('Section 7: Crypto-Agility Envelope, Key Rotation, Purpose Separation & Vault Backend', () => {
  it('enforces purpose separation, 2^32 nonce limit, and resolves rotated decrypt-verify-only keys via kid', async () => {
    expect(() => normalizeKeyPurposeForKind('ed25519', 'encrypt')).toThrow(/purpose/);
    expect(() => normalizeKeyPurposeForKind('x25519-mlkem768', 'sign')).toThrow(/purpose/);
    expect(() => normalizeKeyPurposeForKind('rsa-4096', 'both', true)).toThrow(/separate keypairs/);

    expect(() =>
      assertKeyAllowedForOperation(
        {
          get: (k) =>
            ({
              name: 'exhausted-aes',
              kind: 'aes-256',
              purpose: 'encrypt',
              enabled: true,
              lifecycleState: 'active',
              encryptionCount: AEAD_MAX_RANDOM_NONCE_ENCRYPTIONS,
            })[k],
        },
        'encrypt',
        'initiate',
      ),
    ).toThrow(/2\^32/);

    // Full Gateway PQC Agility + Sign-then-Encrypt + Key Rotation test:
    const kemV1 = generatePqcKeyPair('x25519-mlkem768');
    const kemV2 = generatePqcKeyPair('x25519-mlkem768');
    const sigOwn = generatePqcKeyPair('mldsa65');

    const rows = [
      {
        name: 'partner-kem-v1',
        kid: 'kid-kem-v1',
        keyGroup: 'partner-kem',
        version: 1,
        lifecycleState: 'decrypt-verify-only',
        kind: 'x25519-mlkem768',
        direction: 'own',
        purpose: 'encrypt',
        publicMaterial: kemV1.publicPem,
        publicFormat: 'pem',
        secretBackend: 'hashicorp-vault',
        vaultSecretKey: 'VAULT_KEM_V1_PRIV',
        enabled: true,
      },
      {
        name: 'partner-kem-v2',
        kid: 'kid-kem-v2',
        keyGroup: 'partner-kem',
        version: 2,
        lifecycleState: 'active',
        kind: 'x25519-mlkem768',
        direction: 'own',
        purpose: 'encrypt',
        publicMaterial: kemV2.publicPem,
        publicFormat: 'pem',
        secretBackend: 'hashicorp-vault',
        vaultSecretKey: 'VAULT_KEM_V2_PRIV',
        enabled: true,
      },
      {
        name: 'own-mldsa-sig',
        kid: 'kid-sig-1',
        keyGroup: 'own-sig',
        version: 1,
        lifecycleState: 'active',
        kind: 'mldsa65',
        direction: 'own',
        purpose: 'sign',
        publicMaterial: sigOwn.publicPem,
        publicFormat: 'pem',
        secretBackend: 'hashicorp-vault',
        vaultSecretKey: 'VAULT_SIG_PRIV',
        enabled: true,
      },
    ];

    const vaultMap: Record<string, string> = {
      VAULT_KEM_V1_PRIV: kemV1.privatePem,
      VAULT_KEM_V2_PRIV: kemV2.privatePem,
      VAULT_SIG_PRIV: sigOwn.privatePem,
    };

    const wrapModel = (r: Record<string, unknown>) => ({ get: (f: string) => r[f] });
    const fakeApp = {
      pm: {
        get: (n: string) => (n.includes('vault') ? { cache: { get: (k: string) => vaultMap[k] } } : undefined),
      },
      db: {
        getRepository: () => ({
          findOne: async ({ filter }: { filter: Record<string, unknown> }) => {
            const hit = rows.find((r) =>
              Object.entries(filter).every(([k, v]) => (r as Record<string, unknown>)[k] === v),
            );
            return hit ? wrapModel(hit) : null;
          },
          find: async ({ filter }: { filter: Record<string, unknown> }) =>
            rows
              .filter((r) => Object.entries(filter).every(([k, v]) => (r as Record<string, unknown>)[k] === v))
              .map((r) => wrapModel(r)),
        }),
      },
    } as unknown as Application;

    // Verify Vault resolution directly
    const vaultResolved = await resolveSecretMaterial(fakeApp, wrapModel(rows[0]));
    expect(vaultResolved.material).toBe(kemV1.privatePem);

    // Encrypt referencing rotated v1 name -> automatically follows keyGroup to v2 active key!
    const plaintext = Buffer.from('{"transfer":100000}', 'utf8');
    const encrypted = await encryptGatewayPayload(fakeApp, {
      mode: 'hpke-x25519-mlkem768',
      wireFormat: 'agility-json',
      plaintext,
      plaintextContentType: 'application/json',
      hybridEncryptKeyName: 'partner-kem-v1',
      aadContext: 'outbound:bank-transfer',
      payloadSignEnabled: true,
      payloadSignKeyName: 'own-mldsa-sig',
      recipientId: 'partner-bank-x',
    });

    const parsedEnv = tryParseAgilityEnvelope(encrypted.body);
    expect(parsedEnv).toMatchObject({
      ver: 'v2-pqc',
      alg: 'X25519MLKEM768-AES256GCM',
      kid: 'kid-kem-v2',
    });

    // Also prove an in-flight v1 ciphertext still decrypts seamlessly via kid="kid-kem-v1" (decrypt-verify-only)!
    const v1Signed = packSignedFrame({
      plaintext,
      algorithm: 'ml-dsa-65',
      signerPrivateKey: sigOwn.privatePem,
      signerKid: 'kid-sig-1',
      recipientId: 'partner-bank-x',
    });
    const v1Bin = hybridEnvelopeEncrypt({
      suite: 'X25519MLKEM768-AES256GCM',
      plaintext: v1Signed,
      recipientPublicKey: kemV1.publicPem,
      kid: 'kid-kem-v1',
      aad: Buffer.from('outbound:bank-transfer', 'utf8'),
    });

    const decV2 = await decryptGatewayPayload(fakeApp, {
      mode: 'hpke-x25519-mlkem768',
      data: encrypted.body,
      contentType: 'application/json',
      aadContext: 'outbound:bank-transfer',
      payloadVerifyKeyName: 'own-mldsa-sig',
      expectedRecipientId: 'partner-bank-x',
    });
    expect(decV2.body.equals(plaintext)).toBe(true);
    expect(decV2.kid).toBe('kid-kem-v2');

    const decV1 = await decryptGatewayPayload(fakeApp, {
      mode: 'hpke-x25519-mlkem768',
      data: v1Bin,
      aadContext: 'outbound:bank-transfer',
      payloadVerifyKeyName: 'own-mldsa-sig',
      expectedRecipientId: 'partner-bank-x',
    });
    expect(decV1.body.equals(plaintext)).toBe(true);
    expect(decV1.kid).toBe('kid-kem-v1');
  });
});
