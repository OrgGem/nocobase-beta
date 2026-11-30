// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { Application } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import type { ClientMetadata, Configuration, Provider, JWKS } from 'oidc-provider';
import type { Repository } from '@nocobase/database';
import { SecretBox } from './crypto';
import { createAdapter } from './adapter';

export type ClientResolver = { resolveClient(id: string): Promise<ClientMetadata | undefined> };
export const loadOidc = () => import('oidc-provider');
const cleanPath = (value: string) => `/${value.split('/').filter(Boolean).join('/')}`;
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const OIDC_SCOPES = ['openid', 'profile', 'email', 'offline_access'];

export class OidcProviderService {
  private provider?: Promise<Provider>;
  private resolvers = new Map<string, ClientResolver>();
  private box?: SecretBox;
  private issuer?: string;

  constructor(readonly app: Application) {}

  get secretBox() {
    this.box ||= new SecretBox(this.app.authManager.jwt.getSecret());
    return this.box;
  }

  get repository(): Repository {
    return this.app.db.getRepository('oidcProviderStates');
  }

  getProviderContext(ctx: Pick<Context, 'origin'>) {
    const origin = process.env.APP_PUBLIC_ORIGIN || ctx.origin;
    const apiPath = cleanPath(process.env.API_BASE_PATH || '/api');
    const appPath = this.app.name === 'main' ? '' : `/__app/${encodeURIComponent(this.app.name)}`;
    const issuer = (process.env.OIDC_PROVIDER_ISSUER || `${origin}${apiPath}${appPath}/oidc`).replace(/\/+$/, '');
    const url = new URL(issuer);
    if (
      !process.env.APP_PUBLIC_ORIGIN &&
      !process.env.OIDC_PROVIDER_ISSUER &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
      throw new Error('Configure APP_PUBLIC_ORIGIN or OIDC_PROVIDER_ISSUER before enabling OIDC');
    if (url.search || url.hash || url.username || url.password) throw new Error('Invalid OIDC issuer');
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    ) {
      throw new Error('OIDC issuer must use HTTPS');
    }
    if (url.pathname !== `${apiPath}${appPath}/oidc`)
      throw new Error('OIDC issuer must use the application API path ending in /oidc');
    if (this.issuer && this.issuer !== issuer) throw new Error('OIDC issuer changed; configure APP_PUBLIC_ORIGIN');
    this.issuer = issuer;
    return { issuer, origin: url.origin, issuerPath: url.pathname };
  }

  getSupportedScopes() {
    return [...OIDC_SCOPES];
  }

  registerClientResolver(name: string, resolver: ClientResolver) {
    this.resolvers.set(name, resolver);
  }

  unregisterClientResolver(name: string) {
    this.resolvers.delete(name);
  }

  async resolveClient(id: string) {
    for (const resolver of this.resolvers.values()) {
      const client = await resolver.resolveClient(id);
      if (client) return client;
    }
    return undefined;
  }

  sealClientSecret(secret: string, clientId: string) {
    return this.secretBox.seal(secret, `client:${clientId}`);
  }

  openClientSecret(secret: string, clientId: string) {
    return this.secretBox.open(secret, `client:${clientId}`);
  }

  async revokeClient(clientId: string) {
    await this.repository.model.destroy({ where: { clientId } });
  }

  async signingKeys(): Promise<JWKS> {
    const filter = { model: 'SigningKeys', oidcId: 'primary' };
    const existing = await this.repository.findOne({ filter });
    if (existing) return JSON.parse(this.secretBox.open(String(existing.get('payload')), 'signing-keys')) as JWKS;
    const { exportJWK, generateKeyPair } = await import('jose');
    const { privateKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = await exportJWK(privateKey);
    const keys = {
      keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: createHash('sha256').update(String(jwk.n)).digest('base64url') }],
    };
    try {
      await this.repository.create({
        values: { ...filter, payload: this.secretBox.seal(JSON.stringify(keys), 'signing-keys') },
      });
      return keys;
    } catch (error) {
      // The unique key elects one writer during simultaneous startup on multiple nodes.
      const winner = await this.repository.findOne({ filter });
      if (!winner) throw error;
      return JSON.parse(this.secretBox.open(String(winner.get('payload')), 'signing-keys')) as JWKS;
    }
  }

  async createConfiguration(issuer: string): Promise<Configuration> {
    const { errors } = await loadOidc();
    const prefix = `nb_oidc_${createHash('sha256').update(issuer).digest('hex').slice(0, 12)}`;
    const t = (key: string) => escapeHtml(String(this.app.i18n.t(key, { ns: 'plugin-idp-oidc-provider' })));
    const page = (title: string, content: string) =>
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${t(
        title,
      )}</title></head><body><main><h1>${t(title)}</h1>${content}</main></body></html>`;
    return {
      adapter: createAdapter(this.repository, this.secretBox, (id) => this.resolveClient(id), errors.InvalidGrant),
      clients: [],
      jwks: await this.signingKeys(),
      scopes: OIDC_SCOPES,
      responseTypes: ['code'],
      clientAuthMethods: ['none', 'client_secret_basic', 'client_secret_post'],
      clientBasedCORS: (ctx, origin, client) =>
        origin !== 'null' &&
        (ctx.oidc.route === 'userinfo' || client.clientAuthMethod === 'none') &&
        client.redirectUris.some((uri) => new URL(uri).origin === origin),
      pkce: { required: () => true },
      cookies: {
        keys: [this.app.authManager.jwt.getSecret()],
        names: { session: `${prefix}_session`, interaction: `${prefix}_interaction`, resume: `${prefix}_resume` },
        long: { httpOnly: true, sameSite: 'lax', secure: issuer.startsWith('https:') },
        short: { httpOnly: true, sameSite: 'lax', secure: issuer.startsWith('https:') },
      },
      interactions: { url: (_ctx, interaction) => `${issuer}/interaction/${interaction.uid}` },
      claims: { openid: ['sub'], profile: ['name', 'preferred_username'], email: ['email', 'email_verified'] },
      features: {
        devInteractions: { enabled: false },
        userinfo: { enabled: true },
        revocation: { enabled: true, allowedPolicy: (_ctx, client, token) => token.clientId === client.clientId },
        introspection: {
          enabled: true,
          allowedPolicy: (_ctx, client, token) =>
            client.clientAuthMethod !== 'none' && token.clientId === client.clientId,
        },
        rpInitiatedLogout: {
          enabled: true,
          logoutSource: async (ctx, form) => {
            ctx.body = page(
              'Sign out of applications?',
              `${form}<button type="submit" form="op.logoutForm" name="logout" value="yes">${t(
                'Sign out',
              )}</button><button type="submit" form="op.logoutForm">${t('Cancel')}</button>`,
            );
          },
          postLogoutSuccessSource: async (ctx) => {
            ctx.body = page('Signed out', '');
          },
        },
        registration: { enabled: false },
        resourceIndicators: { enabled: false },
      },
      ttl: {
        AccessToken: 3600,
        IdToken: 3600,
        AuthorizationCode: 60,
        RefreshToken: 14 * 86400,
        Session: 86400,
        Grant: 14 * 86400,
        Interaction: 600,
      },
      rotateRefreshToken: true,
      renderError: async (ctx, out) => {
        ctx.type = 'html';
        ctx.body = page(
          'Authorization request failed.',
          `<p>${escapeHtml(String(out.error || 'invalid_request'))}</p>`,
        );
      },
      routes: {
        authorization: '/authorize',
        token: '/token',
        userinfo: '/userinfo',
        jwks: '/jwks',
        revocation: '/revoke',
        introspection: '/introspect',
        end_session: '/logout',
      },
      findAccount: async (_ctx, id) => {
        const user = await this.app.db.getRepository('users').findOne({ filterByTk: id });
        if (!user) return undefined;
        return {
          accountId: String(user.get('id')),
          claims: async () => ({
            sub: String(user.get('id')),
            name: user.get('nickname') || user.get('username'),
            preferred_username: user.get('username'),
            email: user.get('email') || undefined,
            // NocoBase does not provide a verified-email contract; presence alone is never proof of ownership.
            email_verified: false,
          }),
        };
      },
    };
  }

  async ensureProviderForContext(ctx: Pick<Context, 'origin'>) {
    const { issuer } = this.getProviderContext(ctx);
    if (!this.provider) {
      this.provider = this.createConfiguration(issuer)
        .then(async (configuration) => {
          const { Provider: ProviderClass } = await loadOidc();
          const provider = new ProviderClass(issuer, configuration);
          provider.proxy = true;
          return provider;
        })
        .catch((error: unknown) => {
          this.provider = undefined;
          throw error;
        });
    }
    return this.provider;
  }

  async signOut(accountId: string) {
    // Local NocoBase logout also removes this account's OP sessions and grants on every node.
    await this.repository.model.destroy({ where: { accountId } });
  }
}
