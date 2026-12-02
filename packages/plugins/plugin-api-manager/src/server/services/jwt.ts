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
  createHmac,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'crypto';

export type JwtAlgorithm =
  | 'EdDSA'
  | 'ES256'
  | 'ES384'
  | 'PS256'
  | 'ML-DSA-65'
  | 'Ed25519-ML-DSA-65'
  | 'RS256'
  | 'HS256';

export interface JwtClaims {
  [key: string]: unknown;
}

export type ExternalJwtSigner = (signingInput: Buffer, algorithm: JwtAlgorithm) => Buffer;
export type ExternalJwtVerifier = (signingInput: Buffer, signature: Buffer, algorithm: JwtAlgorithm) => boolean;

export interface JwtSignInput {
  algorithm: JwtAlgorithm;
  /** HS256 shared secret. */
  secret?: string;
  /** Asymmetric private key PEM / armor. */
  privateKeyPem?: string;
  /** Optional passphrase for encrypted PEM private keys. */
  passphrase?: string;
  /** Optional toolkit-backed signer for post-quantum algorithms (ML-DSA-65 / Hybrid). */
  externalSigner?: ExternalJwtSigner;
  claims?: JwtClaims;
  issuer?: string;
  audience?: string;
  expiresInSec: number;
  /** Optional key id written into the JOSE header for Crypto-Agility key rotation. */
  keyId?: string;
  /** Optional "not before" claim, relative seconds from now. */
  notBeforeSec?: number;
}

export interface JwtVerifyInput {
  token: string;
  algorithms: JwtAlgorithm[];
  /** HS256 shared secret. */
  secret?: string;
  /** Asymmetric public key PEM / armor. */
  publicKeyPem?: string;
  /** Optional toolkit-backed verifier for post-quantum algorithms (ML-DSA-65 / Hybrid). */
  externalVerifier?: ExternalJwtVerifier;
  issuer?: string;
  audience?: string;
  /** When set, the token's kid header must match exactly. */
  expectedKeyId?: string;
}

export function extractJwtHeaderUnverified(token: string): { alg?: string; kid?: string } | undefined {
  try {
    const firstDot = token.indexOf('.');
    if (firstDot <= 0) return undefined;
    const raw = base64UrlDecode(token.slice(0, firstDot)).toString('utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      alg: typeof parsed.alg === 'string' ? parsed.alg : undefined,
      kid: typeof parsed.kid === 'string' ? parsed.kid : undefined,
    };
  } catch {
    return undefined;
  }
}

function base64UrlEncode(data: Buffer): string {
  return data.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(data: string): Buffer {
  const padded = data.replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, 'base64');
}

function signData(input: JwtSignInput, signingInput: string): string {
  const { algorithm, secret, privateKeyPem, passphrase, externalSigner } = input;
  const inputBuf = Buffer.from(signingInput, 'utf8');

  if (algorithm === 'HS256') {
    if (!secret) throw new Error('HS256 signing requires a secret');
    return base64UrlEncode(createHmac('sha256', secret).update(inputBuf).digest());
  }

  if (algorithm === 'ML-DSA-65' || algorithm === 'Ed25519-ML-DSA-65') {
    if (!externalSigner) {
      throw new Error(`${algorithm} JWT signing requires plugin-crypto-toolkit PQC signer`);
    }
    return base64UrlEncode(externalSigner(inputBuf, algorithm));
  }

  if (!privateKeyPem) {
    throw new Error(`${algorithm} signing requires a private key`);
  }
  const keyObj = createPrivateKey(passphrase ? { key: privateKeyPem, passphrase } : privateKeyPem);

  if (algorithm === 'EdDSA') {
    return base64UrlEncode(cryptoSign(null, inputBuf, keyObj));
  }
  if (algorithm === 'ES256') {
    return base64UrlEncode(cryptoSign('sha256', inputBuf, { key: keyObj, dsaEncoding: 'ieee-p1363' }));
  }
  if (algorithm === 'ES384') {
    return base64UrlEncode(cryptoSign('sha384', inputBuf, { key: keyObj, dsaEncoding: 'ieee-p1363' }));
  }
  if (algorithm === 'PS256') {
    return base64UrlEncode(
      cryptoSign('sha256', inputBuf, {
        key: keyObj,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      }),
    );
  }

  const signer = createSign('RSA-SHA256');
  signer.update(inputBuf);
  signer.end();
  return base64UrlEncode(signer.sign(keyObj));
}

/**
 * Signs a JWT (compact JWS) supporting EdDSA, ES256, ES384, PS256, ML-DSA-65, Ed25519-ML-DSA-65, RS256, and HS256.
 */
export function signJwt(input: JwtSignInput): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header: Record<string, unknown> = { alg: input.algorithm, typ: 'JWT' };
  if (input.keyId) header.kid = input.keyId;
  const payload: JwtClaims = {
    ...(input.claims ?? {}),
    iat: nowSec,
    exp: nowSec + input.expiresInSec,
  };
  if (input.notBeforeSec != null && input.notBeforeSec > 0) payload.nbf = nowSec + input.notBeforeSec;
  if (input.issuer) payload.iss = input.issuer;
  if (input.audience) payload.aud = input.audience;

  const encodedHeader = base64UrlEncode(Buffer.from(JSON.stringify(header), 'utf8'));
  const encodedPayload = base64UrlEncode(Buffer.from(JSON.stringify(payload), 'utf8'));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = signData(input, signingInput);
  return `${signingInput}.${signature}`;
}

/**
 * Verifies a JWT and returns its payload. Throws with a descriptive message on failure.
 */
export function verifyJwt(input: JwtVerifyInput): JwtClaims {
  const parts = input.token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT');
  }
  const [encodedHeader, encodedPayload, signature] = parts;

  let header: { alg?: unknown; kid?: unknown };
  let payload: JwtClaims;
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader).toString('utf8')) as { alg?: unknown; kid?: unknown };
    payload = JSON.parse(base64UrlDecode(encodedPayload).toString('utf8')) as JwtClaims;
  } catch {
    throw new Error('Malformed JWT');
  }

  const alg = header.alg;
  if (typeof alg !== 'string' || !input.algorithms.includes(alg as JwtAlgorithm)) {
    throw new Error(`JWT algorithm "${String(alg)}" is not allowed`);
  }

  if (input.expectedKeyId != null && header.kid !== input.expectedKeyId) {
    throw new Error('JWT key id mismatch');
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signingBuf = Buffer.from(signingInput, 'utf8');
  const sigBuf = base64UrlDecode(signature);

  if (alg === 'HS256') {
    if (!input.secret) throw new Error('HS256 verification requires a secret');
    const expected = base64UrlEncode(createHmac('sha256', input.secret).update(signingBuf).digest());
    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(signature, 'utf8');
    if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
      throw new Error('JWT signature mismatch');
    }
  } else if (alg === 'ML-DSA-65' || alg === 'Ed25519-ML-DSA-65') {
    if (!input.externalVerifier) {
      throw new Error(`${alg} JWT verification requires plugin-crypto-toolkit PQC verifier`);
    }
    if (!input.externalVerifier(signingBuf, sigBuf, alg)) {
      throw new Error('JWT signature mismatch');
    }
  } else {
    if (!input.publicKeyPem) throw new Error(`${alg} verification requires a public key`);
    let valid = false;
    try {
      const pubKey = createPublicKey(input.publicKeyPem);
      if (alg === 'EdDSA') {
        valid = cryptoVerify(null, signingBuf, pubKey, sigBuf);
      } else if (alg === 'ES256') {
        valid = cryptoVerify('sha256', signingBuf, { key: pubKey, dsaEncoding: 'ieee-p1363' }, sigBuf);
      } else if (alg === 'ES384') {
        valid = cryptoVerify('sha384', signingBuf, { key: pubKey, dsaEncoding: 'ieee-p1363' }, sigBuf);
      } else if (alg === 'PS256') {
        valid = cryptoVerify(
          'sha256',
          signingBuf,
          { key: pubKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
          sigBuf,
        );
      } else {
        const verifier = createVerify('RSA-SHA256');
        verifier.update(signingBuf);
        verifier.end();
        valid = verifier.verify(pubKey, sigBuf);
      }
    } catch {
      valid = false;
    }
    if (!valid) throw new Error('JWT signature mismatch');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = payload.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw new Error('JWT is missing the exp claim');
  }
  if (exp < nowSec) {
    throw new Error('JWT has expired');
  }
  const nbf = payload.nbf;
  if (nbf != null && (typeof nbf !== 'number' || !Number.isFinite(nbf))) {
    throw new Error('JWT has an invalid nbf claim');
  }
  if (typeof nbf === 'number' && nbf > nowSec) {
    throw new Error('JWT is not yet valid');
  }
  if (input.issuer && payload.iss !== input.issuer) {
    throw new Error('JWT issuer mismatch');
  }
  if (input.audience) {
    const aud = payload.aud;
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(input.audience)) {
      throw new Error('JWT audience mismatch');
    }
  }

  return payload;
}
