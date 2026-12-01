/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Repository } from '@nocobase/database';
import type { OidcClientMetadata, OidcClientResolver } from '@nocobase/plugin-idp-oauth';

export const COLLECTION_NAME = 'oidcClients';
export const PUBLIC_AUTH_METHOD = 'none' as const;
export const AUTHORIZATION_CODE_GRANT = 'authorization_code' as const;
export const DEFAULT_SCOPES = ['openid', 'profile', 'email'] as const;
export const PROVIDER_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'api'] as const;

export type OidcClientType = 'public' | 'confidential';
export type ProviderType = 'builtin' | 'custom';
export type AuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post';
export type ClientInput = {
  name: string;
  clientId: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  scopes: string[];
  clientType: OidcClientType;
  allowDynamicLoopbackPort: boolean;
  tokenEndpointAuthMethod: AuthMethod;
  provider?: ProviderType;
  autoApprove: boolean;
  enabled: boolean;
};

type ClientRecord = ClientInput & {
  id: number | string;
  clientSecret?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

function normalizeUriList(value: unknown, field: string, allowEmpty: boolean): string[] {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  const normalized = [...new Set(value.map((item) => String(item).trim()).filter(Boolean))];
  if (!allowEmpty && normalized.length === 0) throw new Error(`${field} must contain at least one URI`);
  for (const uri of normalized) {
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      throw new Error(`${field} contains an invalid URI: ${uri}`);
    }
    const isLoopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      throw new Error(`${field} must use HTTPS, except HTTP loopback URIs`);
    }
    if (parsed.hash) throw new Error(`${field} must not contain a fragment`);
  }
  return normalized;
}

function normalizeScopes(value: unknown): string[] {
  const requested = typeof value === 'undefined' ? [...DEFAULT_SCOPES] : value;
  if (!Array.isArray(requested)) throw new Error('scopes must be an array');
  const scopes = [...new Set(requested.map((item) => String(item).trim()).filter(Boolean))];
  if (!scopes.includes('openid')) throw new Error('scopes must include openid');
  for (const scope of scopes) {
    if (!/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(scope)) throw new Error(`Invalid scope: ${scope}`);
    if (!PROVIDER_SCOPES.includes(scope as (typeof PROVIDER_SCOPES)[number])) {
      throw new Error(`Scope is not supported by the provider: ${scope}`);
    }
  }
  return scopes;
}

function isLoopbackUri(uri: string) {
  const parsed = new URL(uri);
  return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname);
}

function assertClientProfile(input: Record<string, unknown>) {
  const confidential = input.provider === 'custom' && input.clientType === 'confidential';
  if (input.clientType !== 'public' && !confidential) throw new Error('Only public clients are supported');
  if (
    !confidential &&
    typeof input.tokenEndpointAuthMethod !== 'undefined' &&
    input.tokenEndpointAuthMethod !== PUBLIC_AUTH_METHOD
  ) {
    throw new Error('Public clients must use token endpoint authentication none');
  }
  if (
    Array.isArray(input.grantTypes) &&
    (input.grantTypes.length !== 1 || input.grantTypes[0] !== AUTHORIZATION_CODE_GRANT)
  ) {
    throw new Error('Only the authorization_code grant type is supported');
  }
  if (typeof input.serviceUserId !== 'undefined' || typeof input.clientSecret !== 'undefined') {
    throw new Error('Client secret and service-user credentials are disabled');
  }
}

export function normalizeClientInput(value: unknown): ClientInput {
  if (!value || typeof value !== 'object') throw new Error('Client configuration is required');
  const input = value as Record<string, unknown>;
  if (input.provider !== undefined && !['builtin', 'custom'].includes(String(input.provider)))
    throw new Error('Invalid OIDC provider');
  assertClientProfile(input);
  const name = String(input.name ?? '').trim();
  const clientId = String(input.clientId ?? '').trim();
  const allowDynamicLoopbackPort = input.allowDynamicLoopbackPort === true;
  if (!name) throw new Error('name is required');
  const clientIdValue = clientId.startsWith('app:') ? clientId.slice(4) : clientId;
  if (!/^[A-Za-z0-9._~-]{3,128}$/.test(clientIdValue)) {
    throw new Error('clientId must contain 3-128 safe characters');
  }
  const redirectUris = normalizeUriList(input.redirectUris ?? [], 'redirectUris', false);
  const confidential = input.clientType === 'confidential';
  const method = confidential ? String(input.tokenEndpointAuthMethod || 'client_secret_basic') : 'none';
  if (confidential && !['client_secret_basic', 'client_secret_post'].includes(method))
    throw new Error('Invalid confidential client authentication method');
  if (confidential && allowDynamicLoopbackPort) throw new Error('Dynamic loopback ports require a public client');
  const scopes = normalizeScopes(input.scopes);
  if (input.provider === 'custom' && scopes.includes('api'))
    throw new Error('The custom provider supports identity scopes only');
  if (allowDynamicLoopbackPort && !redirectUris.every(isLoopbackUri)) {
    throw new Error('Dynamic loopback ports require HTTP loopback redirect URIs');
  }
  return {
    name,
    clientId,
    redirectUris,
    postLogoutRedirectUris: normalizeUriList(input.postLogoutRedirectUris ?? [], 'postLogoutRedirectUris', true),
    scopes,
    clientType: confidential ? 'confidential' : 'public',
    ...(input.provider ? { provider: input.provider as ProviderType } : {}),
    allowDynamicLoopbackPort,
    tokenEndpointAuthMethod: method as AuthMethod,
    autoApprove: false,
    enabled: input.enabled !== false,
  };
}

function resolveAuthMethod(clientType: OidcClientType, method?: unknown): AuthMethod {
  if (clientType === 'public') return PUBLIC_AUTH_METHOD;
  return method === 'client_secret_post' ? 'client_secret_post' : 'client_secret_basic';
}

export function serializeClient(record: ClientRecord) {
  if (record.clientType !== 'public' && record.provider !== 'custom') return null;
  return {
    id: record.id,
    name: record.name,
    clientId: record.clientId,
    redirectUris: record.redirectUris,
    postLogoutRedirectUris: record.postLogoutRedirectUris,
    scopes: record.scopes?.length ? record.scopes : [...DEFAULT_SCOPES],
    clientType: record.clientType,
    provider: record.provider || 'builtin',
    allowDynamicLoopbackPort: record.clientType === 'public' && record.allowDynamicLoopbackPort === true,
    tokenEndpointAuthMethod: resolveAuthMethod(record.clientType, record.tokenEndpointAuthMethod),
    enabled: record.enabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class DatabaseOidcClientResolver implements OidcClientResolver {
  constructor(
    private readonly repository: Repository,
    private readonly provider: ProviderType = 'builtin',
    private readonly decryptSecret?: (secret: string, clientId: string) => string,
  ) {}

  async resolveClient(clientId: string): Promise<OidcClientMetadata | undefined> {
    const record = (await this.repository.findOne({ filter: { clientId, enabled: true } })) as ClientRecord | null;
    if (!record || (record.provider || 'builtin') !== this.provider) return undefined;
    if (record.clientType !== 'public' && (this.provider !== 'custom' || record.clientType !== 'confidential'))
      return undefined;
    let clientSecret: string | undefined;
    if (record.clientType === 'confidential') {
      if (!record.clientSecret || !this.decryptSecret) return undefined;
      try {
        clientSecret = this.decryptSecret(record.clientSecret, record.clientId);
      } catch {
        return undefined;
      }
      if (!clientSecret) return undefined;
    }
    return {
      client_id: record.clientId,
      client_name: record.name,
      redirect_uris: record.redirectUris,
      post_logout_redirect_uris: record.postLogoutRedirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      application_type: record.clientType === 'public' && record.allowDynamicLoopbackPort ? 'native' : 'web',
      token_endpoint_auth_method: resolveAuthMethod(record.clientType, record.tokenEndpointAuthMethod),
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      scope: (record.scopes?.length ? record.scopes : DEFAULT_SCOPES).join(' '),
    };
  }
}
