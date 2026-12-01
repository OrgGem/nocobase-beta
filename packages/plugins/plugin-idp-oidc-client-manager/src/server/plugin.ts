// SPDX-License-Identifier: Apache-2.0

import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Plugin } from '@nocobase/server';
import type { IdpOauthService } from '@nocobase/plugin-idp-oauth';
import { createManagedResourceGuard } from './resource-auth';
import type { CustomProviderService } from './provider-service';
import {
  type ClientInput,
  COLLECTION_NAME,
  DatabaseOidcClientResolver,
  normalizeClientInput,
  PUBLIC_AUTH_METHOD,
  serializeClient,
} from './client-service';

type IdpOauthPlugin = Plugin & { service: IdpOauthService };
type MutableClientModel = { get(key: string): unknown; set(key: string, value: unknown): void };

function valuesFromContext(ctx: { action?: { params?: { values?: unknown } } }) {
  return ctx.action?.params?.values;
}

export class PluginIdpOidcClientManagerServer extends Plugin {
  private idpService?: IdpOauthService;
  private customService?: CustomProviderService;

  private readonly onBeforeSaveClient = (model: MutableClientModel) => {
    if (model.get('clientType') === 'public') {
      model.set('tokenEndpointAuthMethod', PUBLIC_AUTH_METHOD);
      model.set('clientSecret', null);
    }
  };

  requiredPlugins() {
    return [];
  }

  async load() {
    await this.importCollections(resolve(__dirname, 'collections'));
    this.db.on(`${COLLECTION_NAME}.beforeSave`, this.onBeforeSaveClient);
    const idpPlugin = (this.app.pm.get('@nocobase/plugin-idp-oauth') || this.app.pm.get('idp-oauth')) as
      | IdpOauthPlugin
      | undefined;
    this.customService = (
      (this.app.pm.get('plugin-idp-oidc-provider') || this.app.pm.get('idp-oidc-provider')) as
        | (Plugin & { service: CustomProviderService })
        | undefined
    )?.service;
    if (!idpPlugin?.service && !this.customService) throw new Error('An OIDC provider plugin must be enabled');

    this.idpService = idpPlugin?.service;
    this.idpService?.registerClientResolver(
      'oidc-client-manager',
      new DatabaseOidcClientResolver(this.db.getRepository(COLLECTION_NAME)),
    );

    this.customService?.registerClientResolver(
      'oidc-client-manager',
      new DatabaseOidcClientResolver(this.db.getRepository(COLLECTION_NAME), 'custom', (secret, id) =>
        this.customService.openClientSecret(secret, id),
      ),
    );
    if (this.idpService)
      this.app.use(createManagedResourceGuard(this.idpService, this.db.getRepository(COLLECTION_NAME)), {
        tag: 'oidc-client-manager-resource-auth',
        before: 'idp-oauth-resource-auth',
      });

    this.app.resourceManager.define({
      name: 'oidcClientManager',
      actions: {
        list: async (ctx, next) => {
          const records = await ctx.db.getRepository(COLLECTION_NAME).find({
            filter: { $or: [{ clientType: 'public' }, { provider: 'custom' }] },
            sort: ['name'],
          });
          ctx.body = records.map(serializeClient).filter(Boolean);
          await next();
        },
        create: async (ctx, next) => {
          let input: ClientInput;
          try {
            input = normalizeClientInput(valuesFromContext(ctx));
            if (input.provider === 'custom' && !this.customService)
              throw new Error('The custom OIDC provider must be enabled');
            if (input.provider !== 'custom' && !this.idpService)
              throw new Error('The built-in OIDC provider must be enabled');
          } catch (error) {
            const key = error instanceof Error ? error.message : String(error);
            ctx.throw(400, ctx.t(key, { ns: this.name }));
          }
          const secret = input.clientType === 'confidential' ? randomBytes(32).toString('base64url') : undefined;
          const record = await ctx.db.getRepository(COLLECTION_NAME).create({
            values: {
              ...input,
              clientSecret: secret ? this.customService.sealClientSecret(secret, input.clientId) : null,
            },
          });
          ctx.set('Cache-Control', 'no-store');
          ctx.body = { ...serializeClient(record), ...(secret ? { clientSecret: secret } : {}) };
          await next();
        },
        update: async (ctx, next) => {
          const id = ctx.action.params.filterByTk;
          let input: ClientInput;
          try {
            input = normalizeClientInput(valuesFromContext(ctx));
          } catch (error) {
            const key = error instanceof Error ? error.message : String(error);
            ctx.throw(400, ctx.t(key, { ns: this.name }));
          }
          const existing = await ctx.db.getRepository(COLLECTION_NAME).findOne({ filterByTk: id });
          if (!existing || !serializeClient(existing)) ctx.throw(404);
          if (
            input.clientId !== existing.clientId ||
            (input.provider || 'builtin') !== (existing.provider || 'builtin')
          )
            ctx.throw(400, ctx.t('Client ID and provider cannot be changed', { ns: this.name }));
          if (input.provider === 'custom' && !this.customService)
            ctx.throw(400, ctx.t('The custom OIDC provider must be enabled', { ns: this.name }));
          const secret =
            input.clientType === 'confidential' && (existing.clientType !== 'confidential' || !existing.clientSecret)
              ? randomBytes(32).toString('base64url')
              : undefined;
          await ctx.db.getRepository(COLLECTION_NAME).update({
            filterByTk: id,
            values: {
              ...input,
              clientSecret:
                input.clientType === 'public'
                  ? null
                  : secret
                    ? this.customService.sealClientSecret(secret, input.clientId)
                    : existing.clientSecret,
            },
          });
          if (input.provider === 'custom') await this.customService.revokeClient(input.clientId);
          const record = await ctx.db.getRepository(COLLECTION_NAME).findOne({ filterByTk: id });
          if (!record) ctx.throw(404);
          ctx.set('Cache-Control', 'no-store');
          ctx.body = { ...serializeClient(record), ...(secret ? { clientSecret: secret } : {}) };
          await next();
        },
        destroy: async (ctx, next) => {
          const id = ctx.action.params.filterByTk;
          const record = await ctx.db.getRepository(COLLECTION_NAME).findOne({ filterByTk: id });
          if (!record || !serializeClient(record)) ctx.throw(404);
          if (record.provider === 'custom') await this.customService?.revokeClient(record.clientId);
          await ctx.db.getRepository(COLLECTION_NAME).destroy({ filterByTk: id });
          ctx.body = { success: true };
          await next();
        },
        resetSecret: async (ctx, next) => {
          const record = await ctx.db
            .getRepository(COLLECTION_NAME)
            .findOne({ filterByTk: ctx.action.params.filterByTk });
          if (!record || record.provider !== 'custom' || record.clientType !== 'confidential' || !this.customService)
            ctx.throw(400);
          const secret = randomBytes(32).toString('base64url');
          await ctx.db.getRepository(COLLECTION_NAME).update({
            filterByTk: record.id,
            values: { clientSecret: this.customService.sealClientSecret(secret, record.clientId) },
          });
          await this.customService.revokeClient(record.clientId);
          ctx.set('Cache-Control', 'no-store');
          ctx.body = { clientSecret: secret };
          await next();
        },
        providerInfo: async (ctx, next) => {
          const paths = this.idpService?.getProviderContext(ctx);
          const builtin = paths
            ? {
                issuer: paths.issuer,
                discoveryUrl: `${paths.issuer}/.well-known/openid-configuration`,
                supportedScopes: this.idpService?.getSupportedScopes() || [],
              }
            : undefined;
          let customPaths: { issuer: string } | undefined;
          try {
            customPaths = this.customService?.getProviderContext({ origin: ctx.origin });
          } catch (error) {
            // A misconfigured custom issuer (e.g. no APP_PUBLIC_ORIGIN) must not hide the built-in provider.
            this.log.warn('Custom OIDC provider is not available', {
              reason: error instanceof Error ? error.message : String(error),
            });
          }
          const custom = customPaths
            ? {
                issuer: customPaths.issuer,
                discoveryUrl: `${customPaths.issuer}/.well-known/openid-configuration`,
                supportedScopes: this.customService.getSupportedScopes(),
              }
            : undefined;
          ctx.body = {
            ...(custom || builtin),
            defaultProvider: custom ? 'custom' : 'builtin',
            providers: { ...(builtin ? { builtin } : {}), ...(custom ? { custom } : {}) },
          };
          await next();
        },
      },
    });

    this.app.acl.registerSnippet({
      name: `pm.${this.name}.admin`,
      actions: ['oidcClientManager:*'],
    });
  }

  async remove() {
    this.db.off(`${COLLECTION_NAME}.beforeSave`, this.onBeforeSaveClient);
    this.idpService?.unregisterClientResolver('oidc-client-manager');
    this.customService?.unregisterClientResolver('oidc-client-manager');
  }
}

export default PluginIdpOidcClientManagerServer;
