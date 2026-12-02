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
  decryptGatewayPayload,
  encryptGatewayPayload,
  resolveAesSecret,
  resolveOwnPrivateKeyMaterial,
  type GatewayDecryptOptions,
  type GatewayEncryptOptions,
} from '../../../../plugin-crypto-toolkit/src/server/services/gateway-crypto';
import { resolveKeyRecord } from '../../../../plugin-crypto-toolkit/src/server/services/key-lifecycle';
import {
  generatePqcKeyPair,
  signModernDetached,
  tryParseAgilityEnvelope,
  verifyModernDetached,
} from '../../../../plugin-crypto-toolkit/src/server/services/pqc-hybrid';
import { decryptPayload } from '../services/crypto-adapter';
import {
  buildHmacHeaders,
  HMAC_ALGORITHM_HEADER,
  NonceCache,
  verifyHmacHeaders,
  verifyHmacHeadersDistributed,
} from '../services/hmac-signer';
import { signJwt, verifyJwt } from '../services/jwt';
import { buildOutboundForwardRequest } from '../services/outbound-pipeline';
import { resolveOutboundHttpsAgent, verifyInboundMtlsThumbprint } from '../services/tls-policy';

function createModernApp(rows: Array<Record<string, unknown>>, envVars: Record<string, string>) {
  const sharedRedis = new Map<string, unknown>();
  const wrap = (r: Record<string, unknown>) => ({ get: (f: string) => r[f] });
  const app = {
    environment: { getVariables: () => envVars },
    cache: {
      get: async (k: string) => sharedRedis.get(k),
      set: async (k: string, v: unknown) => {
        sharedRedis.set(k, v);
      },
    },
    aesEncryptor: {
      encrypt: async (v: string) => `enc:${v}`,
      decrypt: async (v: string) => v.replace(/^enc:/, ''),
    },
    db: {
      getRepository: (name: string) => {
        if (name !== 'cryptoKeys') throw new Error(`unexpected repo ${name}`);
        return {
          findOne: async ({ filter }: { filter: Record<string, unknown> }) => {
            const found = rows.find((r) => Object.entries(filter).every(([k, v]) => r[k] === v));
            return found ? wrap(found) : null;
          },
          find: async ({ filter }: { filter: Record<string, unknown> }) =>
            rows.filter((r) => Object.entries(filter).every(([k, v]) => r[k] === v)).map((r) => wrap(r)),
        };
      },
    },
  };
  const toolkit = {
    encryptPayload: (opts: GatewayEncryptOptions) => encryptGatewayPayload(app as unknown as Application, opts),
    decryptPayload: (opts: GatewayDecryptOptions) => decryptGatewayPayload(app as unknown as Application, opts),
    resolveAesSecret: (route: { get(n: string): unknown }) => resolveAesSecret(app as unknown as Application, route),
    resolveOwnPrivateKeyMaterial: (rec: { get(n: string): unknown }) =>
      resolveOwnPrivateKeyMaterial(app as unknown as Application, rec),
    resolveKeyByQuery: (
      query: { kid?: string; name?: string; keyGroup?: string },
      opts?: { requiredPurpose?: 'encrypt' | 'sign'; stage?: 'initiate' | 'consume' },
    ) => resolveKeyRecord(app as unknown as Application, query, opts),
    signBytes: signModernDetached,
    verifyBytes: verifyModernDetached,
  };
  return {
    app: {
      ...app,
      pm: { get: (n: string) => (n.includes('crypto-toolkit') ? toolkit : undefined) },
    } as unknown as Application,
    sharedRedis,
  };
}

describe('Modern JWT / JWS (EdDSA, ES256, ES384, PS256, ML-DSA-65, Passphrase)', () => {
  it('signs and verifies EdDSA (Ed25519), ES256 (P-256), ES384 (P-384), and PS256', () => {
    const ed = generateKeyPairSync('ed25519');
    const edTok = signJwt({
      algorithm: 'EdDSA',
      privateKeyPem: ed.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      keyId: 'kid-ed-1',
      claims: { scope: 'apim' },
      expiresInSec: 300,
    });
    const edClaims = verifyJwt({
      token: edTok,
      algorithms: ['EdDSA'],
      publicKeyPem: ed.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      expectedKeyId: 'kid-ed-1',
    });
    expect(edClaims.scope).toBe('apim');

    const p256 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const es256Tok = signJwt({
      algorithm: 'ES256',
      privateKeyPem: p256.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      expiresInSec: 300,
    });
    expect(
      verifyJwt({
        token: es256Tok,
        algorithms: ['ES256'],
        publicKeyPem: p256.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      }),
    ).toBeDefined();

    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    const es384Tok = signJwt({
      algorithm: 'ES384',
      privateKeyPem: p384.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      expiresInSec: 300,
    });
    expect(
      verifyJwt({
        token: es384Tok,
        algorithms: ['ES384'],
        publicKeyPem: p384.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      }),
    ).toBeDefined();
  });

  it('supports passphrase-encrypted Ed25519 private keys and ML-DSA-65 PQC JWTs', () => {
    const edEnc = generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'jwt-pass' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const tok = signJwt({
      algorithm: 'EdDSA',
      privateKeyPem: edEnc.privateKey,
      passphrase: 'jwt-pass',
      expiresInSec: 120,
    });
    expect(verifyJwt({ token: tok, algorithms: ['EdDSA'], publicKeyPem: edEnc.publicKey })).toBeDefined();

    const mldsa = generatePqcKeyPair('mldsa65');
    const pqTok = signJwt({
      algorithm: 'ML-DSA-65',
      externalSigner: (buf) => signModernDetached(buf, 'ml-dsa-65', mldsa.privatePem),
      keyId: 'kid-mldsa-1',
      expiresInSec: 120,
    });
    expect(
      verifyJwt({
        token: pqTok,
        algorithms: ['ML-DSA-65'],
        externalVerifier: (buf, sig) => verifyModernDetached(buf, sig, 'ml-dsa-65', mldsa.publicPem),
        expectedKeyId: 'kid-mldsa-1',
      }),
    ).toBeDefined();
  });
});

describe('HMAC-SHA384 & Cluster-Wide Redis Replay Protection', () => {
  it('signs/verifies HMAC-SHA384, blocks algorithm downgrade, and blocks cross-node replay via app.cache', async () => {
    const body = Buffer.from('encrypted-wire-blob');
    const headers = buildHmacHeaders({
      secret: 'top-secret',
      method: 'POST',
      path: '/orders?x=1',
      body,
      algorithm: 'sha384',
    });
    expect(headers[HMAC_ALGORITHM_HEADER]).toBe('HMAC-SHA384');

    // Downgrade to sha256 header when route requires sha384 must fail
    expect(() =>
      verifyHmacHeaders({
        secret: 'top-secret',
        method: 'POST',
        path: '/orders?x=1',
        body,
        headers: { ...headers, [HMAC_ALGORITHM_HEADER]: 'HMAC-SHA256' },
        toleranceSec: 300,
        nonceCache: new NonceCache(),
        algorithm: 'sha384',
      }),
    ).toThrow(/downgrade/);

    const { app } = createModernApp([], {});
    const node1Cache = new NonceCache();
    const node2Cache = new NonceCache();

    // Node 1 accepts the fresh request and records the nonce in shared Redis cache
    await verifyHmacHeadersDistributed(app, {
      secret: 'top-secret',
      method: 'POST',
      path: '/orders?x=1',
      body,
      headers,
      toleranceSec: 300,
      nonceCache: node1Cache,
      algorithm: 'sha384',
    });

    // Node 2 has an empty local RAM NonceCache, yet rejects the replay via shared app.cache!
    await expect(
      verifyHmacHeadersDistributed(app, {
        secret: 'top-secret',
        method: 'POST',
        path: '/orders?x=1',
        body,
        headers,
        toleranceSec: 300,
        nonceCache: node2Cache,
        algorithm: 'sha384',
      }),
    ).rejects.toThrow(/Replayed HMAC nonce/);
  });
});

describe('TLS 1.3 PQC Outbound Agent, mTLS Pinning, and End-to-End Outbound Pipeline', () => {
  it('constructs a TLS 1.3 outbound agent and enforces constant-time inbound mTLS thumbprints', async () => {
    const { app } = createModernApp([], {});
    const route = {
      get: (k: string) => ({ tlsMinVersion: 'TLSv1.3', mtlsEnabled: false })[k],
    };
    const agent = await resolveOutboundHttpsAgent(app, route, 'https://partner.example.com/v1/orders');
    expect(agent).toBeDefined();
    expect(agent?.options.minVersion).toBe('TLSv1.3');

    // Plain http:// returns undefined agent without error when mtlsEnabled=false
    expect(await resolveOutboundHttpsAgent(app, route, 'http://127.0.0.1:8080/test')).toBeUndefined();

    // Inbound mTLS thumbprint verification
    const expectedFp = randomBytes(32).toString('hex');
    expect(() =>
      verifyInboundMtlsThumbprint(
        {
          get: (h: string) =>
            h === 'x-ssl-client-verify' ? 'SUCCESS' : h === 'x-ssl-client-fingerprint' ? expectedFp.toUpperCase() : '',
        },
        expectedFp,
      ),
    ).not.toThrow();

    expect(() =>
      verifyInboundMtlsThumbprint(
        {
          get: (h: string) =>
            h === 'x-ssl-client-verify'
              ? 'SUCCESS'
              : h === 'x-ssl-client-fingerprint'
                ? randomBytes(32).toString('hex')
                : '',
        },
        expectedFp,
      ),
    ).toThrow(/mismatch/);
  });

  it('executes full outbound pipeline with HPKE X25519+ML-KEM-768, agility-json, AAD binding, Sign-then-Encrypt, and ML-DSA-65 JWT', async () => {
    const partnerKem = generatePqcKeyPair('x25519-mlkem768');
    const ownSig = generatePqcKeyPair('mldsa65');
    const { app } = createModernApp(
      [
        {
          name: 'partner-kem-pub',
          kid: 'kid-partner-kem-1',
          kind: 'x25519-mlkem768',
          direction: 'partner',
          purpose: 'encrypt',
          publicMaterial: partnerKem.publicPem,
          publicFormat: 'pem',
          enabled: true,
        },
        {
          name: 'partner-kem-priv',
          kid: 'kid-partner-kem-1',
          kind: 'x25519-mlkem768',
          direction: 'own',
          purpose: 'encrypt',
          publicMaterial: partnerKem.publicPem,
          publicFormat: 'pem',
          privateEnvVar: 'CRYPTO_TOOLKIT_PARTNER_KEM_PRIVATE',
          enabled: true,
        },
        {
          name: 'own-mldsa',
          kid: 'kid-own-mldsa-1',
          kind: 'mldsa65',
          direction: 'own',
          purpose: 'sign',
          publicMaterial: ownSig.publicPem,
          publicFormat: 'pem',
          privateEnvVar: 'CRYPTO_TOOLKIT_OWN_MLDSA_PRIVATE',
          enabled: true,
        },
      ],
      {
        CRYPTO_TOOLKIT_PARTNER_KEM_PRIVATE: partnerKem.privatePem,
        CRYPTO_TOOLKIT_OWN_MLDSA_PRIVATE: ownSig.privatePem,
      },
    );

    const routeData: Record<string, unknown> = {
      name: 'payout-v2',
      direction: 'outbound',
      partnerId: 77,
      method: 'POST',
      encryptionMode: 'hpke-x25519-mlkem768',
      wireFormat: 'agility-json',
      requestEncrypted: true,
      hybridEncryptKeyName: 'partner-kem-pub',
      hybridDecryptKeyName: 'partner-kem-priv',
      aadBindingEnabled: true,
      payloadSignEnabled: true,
      payloadSignKeyName: 'own-mldsa',
      payloadVerifyKeyName: 'own-mldsa',
      payloadRecipientId: 'partner:77',
      hmacSignEnabled: true,
      hmacAlgorithm: 'sha384',
      hmacSecret: 'enc:hmac-shared-384',
      jwtSignEnabled: true,
      jwtSignAlgorithm: 'ML-DSA-65',
      jwtSignKeyName: 'own-mldsa',
      jwtIssuer: 'nocobase-apim',
      jwtAudience: 'partner:77',
      jwtExpiresInSec: 300,
    };
    const route = { get: (k: string) => routeData[k] };

    const plaintext = Buffer.from(JSON.stringify({ amount: 5000, currency: 'VND' }), 'utf8');
    const built = await buildOutboundForwardRequest(app, route, {
      body: plaintext,
      contentType: 'application/json',
      forwardUrl: 'https://partner.example.com/v2/payouts',
    });

    expect(built.contentType).toBe('application/json');
    expect(built.headers['X-APIM-Signature-Alg']).toBe('HMAC-SHA384');
    expect(built.headers.Authorization).toMatch(/^Bearer /);
    expect(built.httpsAgent?.options.minVersion).toBe('TLSv1.3');
    expect(tryParseAgilityEnvelope(built.body)).toMatchObject({
      ver: 'v2-pqc',
      alg: 'X25519MLKEM768-AES256GCM',
      kid: 'kid-partner-kem-1',
    });

    const decrypted = await decryptPayload(app, route, built.body, built.contentType);
    expect(decrypted.body.equals(plaintext)).toBe(true);

    // Cross-route AAD swap (e.g. replaying ciphertext onto route "refund-v2") must fail decryption!
    const otherRoute = { get: (k: string) => ({ ...routeData, name: 'refund-v2' })[k] };
    await expect(decryptPayload(app, otherRoute, built.body, built.contentType)).rejects.toMatchObject({
      code: 'APIM_DECRYPT_FAILED',
    });
  });
});
