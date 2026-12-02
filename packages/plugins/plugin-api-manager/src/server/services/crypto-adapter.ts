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
import { ERROR_CODES, type EncryptionMode, type WireFormat } from '../../constants';
import { ApimError } from './errors';

export interface EncryptedPayload {
  body: Buffer;
  contentType?: string;
  kid?: string;
}

export interface DecryptedPayload {
  body: Buffer;
  contentType?: string;
  kid?: string;
  verifiedSignerKid?: string;
}

export interface AesSecret {
  key?: Buffer;
  passphrase?: string;
}

interface RouteLike {
  get(name: string): unknown;
}

function routeField(route: RouteLike, name: string): string | undefined {
  const value = route.get(name);
  return value == null || value === '' ? undefined : String(value);
}

/**
 * The shape of the Crypto Toolkit public gateway API this plugin consumes.
 * Declared structurally so the toolkit can evolve independently.
 */
export interface CryptoToolkitGatewayApi {
  encryptPayload: (options: {
    mode: EncryptionMode;
    wireFormat: WireFormat;
    plaintext: Buffer;
    plaintextContentType?: string;
    aesSecretEnvVar?: string;
    aesSecretEncrypted?: string;
    aesKeyName?: string;
    pgpEncryptKeyName?: string;
    pgpSignKeyName?: string;
    rsaEncryptKeyName?: string;
    hybridEncryptKeyName?: string;
    aadContext?: string;
    payloadSignEnabled?: boolean;
    payloadSignKeyName?: string;
    senderId?: string;
    recipientId?: string;
  }) => Promise<EncryptedPayload>;
  decryptPayload: (options: {
    mode: EncryptionMode;
    data: Buffer;
    contentType?: string;
    aesSecretEnvVar?: string;
    aesSecretEncrypted?: string;
    aesKeyName?: string;
    pgpDecryptKeyName?: string;
    pgpVerifyKeyName?: string;
    rsaDecryptKeyName?: string;
    hybridDecryptKeyName?: string;
    aadContext?: string;
    payloadVerifyKeyName?: string;
    expectedRecipientId?: string;
  }) => Promise<DecryptedPayload>;
  resolveAesSecret: (route: RouteLike) => Promise<AesSecret>;
  resolveOwnPrivateKeyMaterial: (keyRecord: Model) => Promise<{ material: string; passphrase?: string }>;
  resolveKeyByQuery?: (
    query: { kid?: string; name?: string; keyGroup?: string },
    options?: { requiredPurpose?: 'encrypt' | 'sign'; stage?: 'initiate' | 'consume' },
  ) => Promise<Model | null>;
  signBytes?: (
    data: Buffer,
    algorithm: 'ml-dsa-65' | 'ed25519-ml-dsa-65',
    privateKeyMaterial: string,
    passphrase?: string,
  ) => Buffer;
  verifyBytes?: (
    data: Buffer,
    signature: Buffer,
    algorithm: 'ml-dsa-65' | 'ed25519-ml-dsa-65',
    publicKeyMaterial: string,
  ) => boolean;
}

export function getCryptoToolkitOptional(app: Application): Partial<CryptoToolkitGatewayApi> | undefined {
  return (app.pm?.get?.('crypto-toolkit') ?? app.pm?.get?.('plugin-crypto-toolkit')) as
    | Partial<CryptoToolkitGatewayApi>
    | undefined;
}

function getCryptoToolkit(app: Application): CryptoToolkitGatewayApi {
  const toolkit = getCryptoToolkitOptional(app);
  if (!toolkit?.encryptPayload || !toolkit?.decryptPayload) {
    throw new ApimError(
      ERROR_CODES.CRYPTO_CONFIG,
      'plugin-crypto-toolkit is required for encrypted API routes; enable it and restart',
      500,
    );
  }
  return toolkit as CryptoToolkitGatewayApi;
}

function computeRouteAadContext(route: RouteLike): string | undefined {
  if (!route.get('aadBindingEnabled')) return undefined;
  const direction = routeField(route, 'direction') ?? 'outbound';
  const name = routeField(route, 'name') ?? 'route';
  return `apim:${direction}:${name}`;
}

function computeRecipientId(route: RouteLike): string | undefined {
  const explicit = routeField(route, 'payloadRecipientId');
  if (explicit) return explicit;
  const partnerId = routeField(route, 'partnerId');
  return partnerId ? `partner:${partnerId}` : undefined;
}

export async function encryptPayload(
  app: Application,
  route: RouteLike,
  plaintext: Buffer,
  plaintextContentType?: string,
): Promise<EncryptedPayload> {
  const toolkit = getCryptoToolkit(app);
  const payloadSignEnabled = Boolean(route.get('payloadSignEnabled'));
  try {
    return await toolkit.encryptPayload({
      mode: (routeField(route, 'encryptionMode') ?? 'none') as EncryptionMode,
      wireFormat: (routeField(route, 'wireFormat') ?? 'binary') as WireFormat,
      plaintext,
      plaintextContentType,
      aesSecretEnvVar: routeField(route, 'aesSecretEnvVar'),
      aesSecretEncrypted: routeField(route, 'aesSecret'),
      aesKeyName: routeField(route, 'aesKeyName'),
      pgpEncryptKeyName: routeField(route, 'pgpEncryptKeyName'),
      pgpSignKeyName: routeField(route, 'pgpSignKeyName'),
      rsaEncryptKeyName: routeField(route, 'rsaEncryptKeyName'),
      hybridEncryptKeyName: routeField(route, 'hybridEncryptKeyName'),
      aadContext: computeRouteAadContext(route),
      payloadSignEnabled,
      payloadSignKeyName: payloadSignEnabled ? routeField(route, 'payloadSignKeyName') : undefined,
      senderId: routeField(route, 'name'),
      recipientId: payloadSignEnabled ? computeRecipientId(route) : undefined,
    });
  } catch (error) {
    throw toApimError(error);
  }
}

export async function decryptPayload(
  app: Application,
  route: RouteLike,
  raw: Buffer,
  contentType?: string,
): Promise<DecryptedPayload> {
  const toolkit = getCryptoToolkit(app);
  const verifyKeyName = routeField(route, 'payloadVerifyKeyName');
  try {
    return await toolkit.decryptPayload({
      mode: (routeField(route, 'encryptionMode') ?? 'none') as EncryptionMode,
      data: raw,
      contentType,
      aesSecretEnvVar: routeField(route, 'aesSecretEnvVar'),
      aesSecretEncrypted: routeField(route, 'aesSecret'),
      aesKeyName: routeField(route, 'aesKeyName'),
      pgpDecryptKeyName: routeField(route, 'pgpDecryptKeyName'),
      pgpVerifyKeyName: routeField(route, 'pgpVerifyKeyName'),
      rsaDecryptKeyName: routeField(route, 'rsaDecryptKeyName'),
      hybridDecryptKeyName: routeField(route, 'hybridDecryptKeyName'),
      aadContext: computeRouteAadContext(route),
      payloadVerifyKeyName: verifyKeyName,
      expectedRecipientId: verifyKeyName ? computeRecipientId(route) : undefined,
    });
  } catch (error) {
    throw toApimError(error);
  }
}

export async function resolveAesSecret(app: Application, route: RouteLike): Promise<AesSecret> {
  const toolkit = getCryptoToolkit(app);
  try {
    return await toolkit.resolveAesSecret(route);
  } catch (error) {
    throw toApimError(error);
  }
}

export async function resolveOwnPrivateKeyMaterial(
  app: Application,
  keyRecord: Model,
): Promise<{ material: string; passphrase?: string }> {
  const toolkit = getCryptoToolkit(app);
  try {
    return await toolkit.resolveOwnPrivateKeyMaterial(keyRecord);
  } catch (error) {
    throw toApimError(error);
  }
}

const VALID_APIM_CODES = new Set<string>(Object.values(ERROR_CODES));

/** Translate toolkit GatewayCryptoError codes into gateway ApimError codes. */
function toApimError(error: unknown): ApimError {
  if (error instanceof ApimError) return error;
  const candidate = error as { code?: unknown; message?: unknown; httpStatus?: unknown } | undefined;
  const rawCode = typeof candidate?.code === 'string' ? candidate.code : '';
  const code = VALID_APIM_CODES.has(rawCode) ? rawCode : ERROR_CODES.CRYPTO_CONFIG;
  const status = typeof candidate?.httpStatus === 'number' ? candidate.httpStatus : 500;
  const message = typeof candidate?.message === 'string' ? candidate.message : 'Gateway cryptography failed';
  return new ApimError(code, message, status);
}
