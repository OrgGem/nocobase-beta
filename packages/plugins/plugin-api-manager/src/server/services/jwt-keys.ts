/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { ERROR_CODES } from '../../constants';
import { ApimError } from './errors';
import { getEnvAsync } from './env';
import { getCryptoToolkitOptional, resolveOwnPrivateKeyMaterial } from './crypto-adapter';
import type { ExternalJwtSigner, ExternalJwtVerifier, JwtAlgorithm } from './jwt';

interface RouteLike {
  get(name: string): unknown;
}

function routeField(route: RouteLike, name: string): string | undefined {
  const value = route.get(name);
  return value == null || value === '' ? undefined : String(value);
}

function assertSignPurpose(keyRecord: Model, name: string): void {
  const purpose = String(keyRecord.get('purpose') ?? '').trim();
  if (purpose === 'encrypt') {
    throw new ApimError(
      ERROR_CODES.CRYPTO_CONFIG,
      `Key purpose violation: encryption key "${name}" cannot be used for JWT signing/verification`,
      500,
    );
  }
}

async function findSignCryptoKey(
  app: Application,
  query: { name?: string; kid?: string },
  label: string,
  stage: 'initiate' | 'consume',
): Promise<Model> {
  if (!query.name && !query.kid) {
    throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, `Route is missing ${label}`, 500);
  }
  const toolkit = getCryptoToolkitOptional(app);
  if (toolkit?.resolveKeyByQuery) {
    try {
      const resolved = await toolkit.resolveKeyByQuery(query, { requiredPurpose: 'sign', stage });
      if (resolved) return resolved;
    } catch (error) {
      throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, (error as Error).message, 500);
    }
  }

  const repo = app.db.getRepository('cryptoKeys');
  let key: Model | null = null;
  if (query.kid) {
    key = (await repo.findOne({ filter: { kid: query.kid, enabled: true } })) as Model | null;
  }
  if (!key && query.name) {
    key = (await repo.findOne({ filter: { name: query.name, enabled: true } })) as Model | null;
  }
  if (!key) {
    const ref = query.kid ?? query.name ?? label;
    throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, `Crypto Toolkit key "${ref}" not found or disabled`, 500);
  }
  assertSignPurpose(key, String(key.get('name') ?? query.name ?? ''));
  return key;
}

export interface ResolvedJwtSignMaterial {
  privateKeyPem: string;
  passphrase?: string;
  kid?: string;
  externalSigner?: ExternalJwtSigner;
}

export async function resolveJwtSignMaterial(app: Application, route: RouteLike): Promise<ResolvedJwtSignMaterial> {
  const keyRecord = await findSignCryptoKey(
    app,
    { name: routeField(route, 'jwtSignKeyName') },
    'a JWT sign key',
    'initiate',
  );
  const { material, passphrase } = await resolveOwnPrivateKeyMaterial(app, keyRecord);
  const kid = routeField(keyRecord, 'kid');
  const toolkit = getCryptoToolkitOptional(app);
  const signBytesFn = toolkit?.signBytes?.bind(toolkit);
  const externalSigner: ExternalJwtSigner | undefined = signBytesFn
    ? (signingInput, alg) => {
        const mapped = alg === 'Ed25519-ML-DSA-65' ? 'ed25519-ml-dsa-65' : 'ml-dsa-65';
        return signBytesFn(signingInput, mapped, material, passphrase);
      }
    : undefined;
  return {
    privateKeyPem: material,
    passphrase,
    kid,
    externalSigner,
  };
}

/**
 * Resolves the private key PEM used to sign outbound JWTs (backward-compatible helper).
 */
export async function resolveJwtSignPrivateKey(app: Application, route: RouteLike): Promise<string> {
  const resolved = await resolveJwtSignMaterial(app, route);
  return resolved.privateKeyPem;
}

export function inferAllowedJwtAlgorithmsFromKey(keyRecord: Model): JwtAlgorithm[] {
  const kind = String(keyRecord.get('kind') ?? '');
  switch (kind) {
    case 'ed25519':
    case 'ssh-ed25519':
      return ['EdDSA'];
    case 'ecdsa-p256':
      return ['ES256'];
    case 'ecdsa-p384':
      return ['ES384'];
    case 'mldsa65':
      return ['ML-DSA-65'];
    case 'ed25519-mldsa65':
      return ['Ed25519-ML-DSA-65'];
    default:
      return ['RS256', 'PS256'];
  }
}

export interface ResolvedJwtVerifyMaterial {
  publicKeyPem: string;
  algorithms: JwtAlgorithm[];
  externalVerifier?: ExternalJwtVerifier;
}

export async function resolveJwtVerifyMaterial(
  app: Application,
  route: RouteLike,
  tokenKid?: string,
): Promise<ResolvedJwtVerifyMaterial> {
  const keyRecord = await findSignCryptoKey(
    app,
    { kid: tokenKid, name: routeField(route, 'jwtVerifyKeyName') },
    'a JWT verify key',
    'consume',
  );
  const pem = String(keyRecord.get('publicMaterial') ?? '');
  if (!pem) {
    throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, 'JWT verify key has no public material', 500);
  }
  const algorithms = inferAllowedJwtAlgorithmsFromKey(keyRecord);
  const toolkit = getCryptoToolkitOptional(app);
  const verifyBytesFn = toolkit?.verifyBytes?.bind(toolkit);
  const externalVerifier: ExternalJwtVerifier | undefined = verifyBytesFn
    ? (signingInput, signature, alg) => {
        const mapped = alg === 'Ed25519-ML-DSA-65' ? 'ed25519-ml-dsa-65' : 'ml-dsa-65';
        return verifyBytesFn(signingInput, signature, mapped, pem);
      }
    : undefined;
  return {
    publicKeyPem: pem,
    algorithms,
    externalVerifier,
  };
}

/**
 * Resolves the public key PEM used to verify inbound JWTs (backward-compatible helper).
 */
export async function resolveJwtVerifyPublicKey(app: Application, route: RouteLike): Promise<string> {
  const resolved = await resolveJwtVerifyMaterial(app, route);
  return resolved.publicKeyPem;
}

/**
 * Resolves the HS256 shared secret from either an env variable or the encrypted field.
 */
export async function resolveJwtSecret(app: Application, route: RouteLike): Promise<string> {
  const envVar = routeField(route, 'jwtSecretEnvVar');
  if (envVar) {
    const secret = await getEnvAsync(app, envVar);
    if (!secret) {
      throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, `JWT secret env variable "${envVar}" is not set`, 500);
    }
    return secret;
  }
  const encrypted = routeField(route, 'jwtSecret');
  if (!encrypted) {
    throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, 'Route has no JWT secret configured', 500);
  }
  return app.aesEncryptor.decrypt(encrypted);
}

/**
 * Resolves the HMAC shared secret from either an env variable or the encrypted field.
 */
export async function resolveHmacSecret(app: Application, route: RouteLike): Promise<string> {
  const envVar = routeField(route, 'hmacSecretEnvVar');
  if (envVar) {
    const secret = await getEnvAsync(app, envVar);
    if (!secret) {
      throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, `HMAC secret env variable "${envVar}" is not set`, 500);
    }
    return secret;
  }
  const encrypted = routeField(route, 'hmacSecret');
  if (!encrypted) {
    throw new ApimError(ERROR_CODES.CRYPTO_CONFIG, 'Route has no HMAC secret configured', 500);
  }
  return app.aesEncryptor.decrypt(encrypted);
}
