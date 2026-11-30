/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { OidcClientResolver } from '@nocobase/plugin-idp-oauth';

export type CustomProviderService = {
  registerClientResolver(name: string, resolver: OidcClientResolver): void;
  unregisterClientResolver(name: string): void;
  getProviderContext(ctx: Pick<Context, 'origin'>): { issuer: string };
  getSupportedScopes(): string[];
  sealClientSecret(secret: string, clientId: string): string;
  openClientSecret(secret: string, clientId: string): string;
  revokeClient(clientId: string): Promise<void>;
};
