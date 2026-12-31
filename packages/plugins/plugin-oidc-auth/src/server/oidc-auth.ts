// SPDX-License-Identifier: Apache-2.0

import { AuthConfig, BaseAuth } from '@nocobase/auth';
import { Op, type Transaction } from '@nocobase/database';
import { AuthModel } from '@nocobase/plugin-auth';
import {
  authorizationCodeGrant,
  buildAuthorizationUrl,
  buildEndSessionUrl,
  calculatePKCECodeChallenge,
  ClientSecretBasic,
  ClientSecretPost,
  discovery,
  enableNonRepudiationChecks,
  fetchUserInfo,
  None,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
} from 'openid-client';
import type { Configuration } from 'openid-client';
import { logoutCookieName, namespace } from '../constants';
import {
  createRoutedState,
  isSecureRequest,
  logoutIdTokenCookieName,
  normalizeInternalRedirect,
  storeTransaction,
} from './security';
import type { OidcTransaction } from './security';

type OidcOptions = {
  providerProfile?: 'standard' | 'nocobase';
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  scope?: string;
  redirectUri?: string;
  postLogoutRedirectUri?: string;
  tokenEndpointAuthMethod?: 'none' | 'client_secret_basic' | 'client_secret_post';
  idTokenSignedResponseAlg?: string;
  fieldMap?: Array<{ source?: string; target?: string }>;
  userBindField?: 'email' | 'username' | 'none';
  bindExistingUserByEmail?: boolean;
  requireVerifiedEmail?: boolean;
  allowSignupWithUnverifiedEmail?: boolean;
  storeUnverifiedEmailInProfile?: boolean;
  trustedEmailDomains?: string[] | string;
  logout?: boolean;
  http?: boolean;
  port?: number;
};

type Claims = Record<string, unknown>;

const PROTECTED_USER_FIELDS = new Set([
  'id',
  'password',
  'roles',
  'createdAt',
  'updatedAt',
  'createdById',
  'updatedById',
]);

function stringClaim(claims: Claims, key: string) {
  const value = claims[key];
  return typeof value === 'string' ? value : undefined;
}

function scalarClaim(value: unknown): string | number | boolean | null | undefined {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value)
    ? (value as string | number | boolean | null)
    : undefined;
}

function normalizeEmail(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeDomains(value: OidcOptions['trustedEmailDomains']) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  return items.map((item) => item.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
}

export function validateEmailClaims(claims: Claims, options: OidcOptions) {
  const email = normalizeEmail(claims.email);
  if (!email) return;
  const trustedDomains = normalizeDomains(options.trustedEmailDomains);
  const domain = email.split('@').pop()?.toLowerCase();
  if (trustedDomains.length && (!domain || !trustedDomains.includes(domain))) {
    throw new Error('The email domain is not allowed');
  }
  if (options.requireVerifiedEmail === true && claims.email_verified !== true) {
    throw new Error('The identity provider did not verify this email address');
  }
}

export class OIDCAuth extends BaseAuth {
  constructor(config: AuthConfig) {
    super({ ...config, userCollection: config.ctx.db.getCollection('users') });
  }

  async checkToken() {
    if (!this.ctx.headers) {
      this.ctx.headers = {};
    }
    return super.checkToken();
  }

  getOptions(): OidcOptions {
    return this.options?.oidc || {};
  }

  getRedirectUri() {
    const configured = this.getOptions().redirectUri;
    if (configured) {
      const url = new URL(configured);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('OIDC redirect URI must use HTTP or HTTPS');
      return url.toString();
    }
    const { http, port } = this.getOptions();
    const forwardedProto = this.ctx.headers?.['x-forwarded-proto'];
    const requestProtocol = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto || this.ctx.protocol;
    const protocol = http ? 'http' : requestProtocol || 'https';
    const host = port ? `${this.ctx.hostname}:${port}` : this.ctx.host;
    const apiBasePath = process.env.API_BASE_PATH || '/api/';
    return `${protocol}://${host}${apiBasePath}oidc:redirect`;
  }

  private async createConfiguration(): Promise<Configuration> {
    const { issuer, clientId, clientSecret, tokenEndpointAuthMethod, idTokenSignedResponseAlg } = this.getOptions();
    if (!issuer || !clientId) throw this.translatedError('OIDC issuer and client ID are required.');
    const method = tokenEndpointAuthMethod || 'client_secret_basic';
    if (!['none', 'client_secret_basic', 'client_secret_post'].includes(method)) {
      throw this.translatedError('Unsupported OIDC token endpoint authentication method.');
    }
    if (method !== 'none' && !clientSecret) {
      throw this.translatedError('A client secret is required for confidential clients.');
    }
    const clientAuth =
      method === 'none'
        ? None()
        : method === 'client_secret_post'
          ? ClientSecretPost(clientSecret)
          : ClientSecretBasic(clientSecret);
    const config = await discovery(
      new URL(issuer),
      clientId,
      {
        ...(method === 'none' ? {} : { client_secret: clientSecret }),
        token_endpoint_auth_method: method,
        redirect_uris: [this.getRedirectUri()],
        response_types: ['code'],
        id_token_signed_response_alg: idTokenSignedResponseAlg || 'RS256',
      },
      clientAuth,
    );
    if (this.getOptions().providerProfile === 'nocobase') enableNonRepudiationChecks(config);
    return config;
  }

  private resourceParameters(): Record<string, string> {
    const { providerProfile, issuer } = this.getOptions();
    return providerProfile === 'nocobase' && issuer ? { resource: `${issuer.replace(/\/+$/, '')}/` } : {};
  }

  async createAuthorizationUrl(returnTo: unknown) {
    const config = await this.createConfiguration();
    const codeVerifier = randomPKCECodeVerifier();
    const codeChallenge = await calculatePKCECodeChallenge(codeVerifier);
    const nonce = randomNonce();
    const state = createRoutedState(this.ctx.app.name);
    const browserBinding = randomState();
    const redirectUri = this.getRedirectUri();
    const authenticator = String(this.ctx.headers['x-authenticator'] || '');
    if (!authenticator) throw new Error('Missing X-Authenticator header');
    const transaction: OidcTransaction = {
      app: this.ctx.app.name,
      authenticator,
      browserBinding,
      codeVerifier,
      createdAt: Date.now(),
      nonce,
      redirectUri,
      returnTo: normalizeInternalRedirect(returnTo),
      state,
    };
    await storeTransaction(this.ctx, transaction);
    return buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: this.getOptions().scope || 'openid email profile',
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      ...this.resourceParameters(),
    }).toString();
  }

  private transaction() {
    return this.ctx.state.oidcTransaction as OidcTransaction | undefined;
  }

  private callbackUrl(transaction: OidcTransaction) {
    const url = new URL(transaction.redirectUri);
    for (const key of ['code', 'state', 'iss', 'error', 'error_description']) {
      const value = this.ctx.action.params[key];
      if (typeof value === 'string') url.searchParams.set(key, value);
    }
    return url;
  }

  private assertEmailPolicy(claims: Claims) {
    try {
      validateEmailClaims(claims, this.getOptions());
    } catch (error) {
      if (error instanceof Error && error.message === 'The identity provider did not verify this email address') {
        throw this.linkingError('unverified_email', 'The identity provider did not verify this email address.');
      }
      if (error instanceof Error && error.message === 'The email domain is not allowed') {
        throw this.linkingError('domain_not_allowed', 'The email domain is not allowed.');
      }
      throw error;
    }
  }

  private translatedError(message: string) {
    return new Error(this.ctx.t(message, { ns: namespace }));
  }

  private async buildUserFields(claims: Claims, currentUsername?: unknown) {
    const fields: Record<string, string | number | boolean | null> = {};
    const defaults: Array<[string, string]> = [
      ['username', 'preferred_username'],
      ['nickname', 'nickname'],
      ['email', 'email'],
      ['phone', 'phone_number'],
      ['appLang', 'locale'],
    ];
    for (const [target, source] of defaults) {
      const value = scalarClaim(claims[target] ?? claims[source]);
      if (value !== undefined) fields[target] = value;
    }
    if (!fields.nickname) {
      fields.nickname =
        stringClaim(claims, 'name') ||
        stringClaim(claims, 'preferred_username') ||
        stringClaim(claims, 'sub') ||
        'OIDC user';
    }
    for (const mapping of this.getOptions().fieldMap || []) {
      const source = mapping.source?.trim();
      const target = mapping.target?.trim();
      if (!source || !target || PROTECTED_USER_FIELDS.has(target) || !this.userCollection.getField(target)) continue;
      const value = scalarClaim(claims[source]);
      if (value !== undefined) fields[target] = value;
    }
    // A provider username may already belong to someone else, including on the login after a link was restored.
    const { username } = fields;
    if (
      typeof username !== 'string' ||
      username === currentUsername ||
      !this.validateUsername(username) ||
      (await this.userRepository.findOne({ filter: { username } }))
    ) {
      delete fields.username;
    }
    return fields;
  }

  private linkingError(reason: string, message: string) {
    this.ctx.logger?.warn('OIDC account linking declined', { authenticator: this.authenticator.name, reason });
    return this.translatedError(message);
  }

  private conflict() {
    return this.linkingError(
      'identity_conflict',
      'This account or OIDC identity is already linked to a different login.',
    );
  }

  private async findEmailUser(email: string, transaction?: Transaction) {
    const { sequelize } = this.userCollection.db;
    const column = sequelize.col(this.userCollection.getField('email').columnName());
    const matches = await this.userCollection.model.findAll({
      where: sequelize.where(sequelize.fn('LOWER', sequelize.fn('TRIM', column)), email),
      limit: 2,
      transaction,
      lock: Boolean(transaction),
    });
    // Some database collations also equate accents. Do not accept a broader match than the plugin allows.
    if (matches.length > 1 || (matches.length && normalizeEmail(matches[0].get('email')) !== email)) {
      throw this.linkingError('ambiguous_email', 'Multiple or ambiguous email matches. Contact your administrator.');
    }
    return matches[0];
  }

  private async linkExistingUser(identityKey: string, email: string, verified: boolean) {
    const db = this.userCollection.db;
    const authenticator = this.authenticator.name;
    return db.sequelize.transaction(async (transaction) => {
      const user = await this.findEmailUser(email, transaction);
      if (!user) return;
      if (!verified) {
        throw this.linkingError('unverified_email', 'The identity provider did not verify this email address.');
      }
      const { bindExistingUserByEmail, userBindField } = this.getOptions();
      if (bindExistingUserByEmail === false || userBindField === 'none') {
        throw this.linkingError(
          'linking_disabled',
          'A NocoBase account already uses this email, but automatic verified-email linking is disabled.',
        );
      }

      // Coordinate with other nodes even if they use separate in-memory locks and target different users.
      await db.getModel('authenticators').findOne({
        attributes: ['name'],
        where: { name: authenticator },
        transaction,
        lock: true,
      });
      const userId = user.get('id');
      const links = db.getModel('usersAuthenticators');
      const existing = await links.findAll({
        where: { authenticator, [Op.or]: [{ userId }, { uuid: identityKey }] },
        transaction,
        lock: true,
        limit: 2,
      });
      if (existing.length) {
        if (
          existing.length !== 1 ||
          existing[0].get('uuid') !== identityKey ||
          String(existing[0].get('userId')) !== String(userId)
        ) {
          throw this.conflict();
        }
        return user;
      }
      // addUser can overwrite the through row. Only insert a missing link, without modifying the local profile.
      await links.create({ authenticator, userId, uuid: identityKey }, { transaction });
      return user;
    });
  }

  private async provisionUser(claims: Claims) {
    const issuer = stringClaim(claims, 'iss') || this.getOptions().issuer;
    const subject = stringClaim(claims, 'sub');
    if (!issuer || !subject) throw new Error('OIDC response is missing issuer or subject');
    const identityKey = `${issuer}|${subject}`;
    const authenticator = this.authenticator as AuthModel;
    const email = normalizeEmail(claims.email);
    const verified = claims.email_verified === true;
    const user = await authenticator.findUser(identityKey);
    if (user) {
      // A returning user authenticates by issuer and subject. Never transfer a verified address from another account.
      const userFields = await this.buildUserFields(claims, user.get('username'));
      if (!verified || !email || email === normalizeEmail(user.get('email'))) {
        delete userFields.email;
      } else {
        this.assertEmailPolicy(claims);
        const owner = await this.findEmailUser(email);
        if (owner && String(owner.get('id')) !== String(user.get('id'))) throw this.conflict();
        userFields.email = email;
      }
      await this.userRepository.update({ filter: { id: user.get('id') }, values: userFields });
      return user;
    }

    this.assertEmailPolicy(claims);
    // A missing link has no row to lock yet. Serialize first logins per authenticator, including signup.
    return this.ctx.app.lockManager.runExclusive(
      `${namespace}:provision:${authenticator.name}`,
      async () => {
        const linked = await authenticator.findUser(identityKey);
        if (linked) {
          if (verified && email && normalizeEmail(linked.get('email')) !== email) throw this.conflict();
          return linked;
        }
        if (email) {
          const existing = await this.linkExistingUser(identityKey, email, verified);
          if (existing) {
            this.ctx.logger?.info('OIDC account linked', { authenticator: authenticator.name });
            return existing;
          }
        }
        if (!this.options?.public?.autoSignup) {
          if (!email) {
            throw this.linkingError('missing_email', 'The identity provider did not return an email claim.');
          }
          throw this.linkingError(
            'email_not_found',
            'No matching NocoBase account was found. Automatic OIDC user signup is disabled.',
          );
        }

        const userFields = await this.buildUserFields(claims);
        return authenticator.newUser(identityKey, userFields);
      },
      30000,
    );
  }

  async validate() {
    const transaction = this.transaction();
    if (!transaction) throw new Error('OIDC login transaction is missing');
    const config = await this.createConfiguration();
    const tokens = await authorizationCodeGrant(
      config,
      this.callbackUrl(transaction),
      {
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        pkceCodeVerifier: transaction.codeVerifier,
        idTokenExpected: true,
      },
      this.resourceParameters(),
    );
    const idTokenClaims = tokens.claims();
    if (!idTokenClaims?.sub) throw new Error('OIDC token response does not contain a subject');
    let claims: Claims = { ...idTokenClaims };
    const isNocobase = this.getOptions().providerProfile === 'nocobase';
    if (!isNocobase && config.serverMetadata().userinfo_endpoint && tokens.access_token) {
      const userInfo = await fetchUserInfo(config, tokens.access_token, idTokenClaims.sub);
      claims = { ...claims, ...userInfo, iss: idTokenClaims.iss, sub: idTokenClaims.sub };
      // A verification flag belongs to the address supplied by the same source.
      if (normalizeEmail(userInfo.email) !== normalizeEmail(idTokenClaims.email)) {
        if (userInfo.email !== undefined) claims.email_verified = userInfo.email_verified;
        else if (userInfo.email_verified === true) claims.email_verified = idTokenClaims.email_verified;
      }
    }
    // The stock NocoBase provider infers this claim from email presence, without verification evidence.
    if (isNocobase) delete claims.email_verified;
    if (tokens.id_token) {
      this.ctx.cookies.set(logoutIdTokenCookieName(transaction.authenticator), tokens.id_token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureRequest(this.ctx),
        overwrite: true,
      });
    }
    return this.provisionUser(claims);
  }

  async signOut() {
    const { logout, clientId } = this.getOptions();
    const authenticator = String(this.ctx.headers['x-authenticator'] || '');
    const idTokenCookie = logoutIdTokenCookieName(authenticator);
    const idToken = this.ctx.cookies.get(idTokenCookie);
    this.ctx.cookies.set(idTokenCookie, null, { overwrite: true });
    if (logout) {
      const config = await this.createConfiguration();
      if (config.serverMetadata().end_session_endpoint) {
        const redirectUri = this.getRedirectUri();
        const origin = new URL(redirectUri).origin;
        const configuredPostLogout = this.getOptions().postLogoutRedirectUri;
        const postLogoutRedirectUri =
          configuredPostLogout || new URL(process.env.APP_PUBLIC_PATH || '/signin', origin).toString();
        const logoutUrl = buildEndSessionUrl(config, {
          client_id: clientId || '',
          ...(idToken ? { id_token_hint: idToken } : {}),
          post_logout_redirect_uri: postLogoutRedirectUri,
          state: randomState(),
        });
        this.ctx.cookies.set(logoutCookieName, logoutUrl.toString(), {
          httpOnly: false,
          sameSite: 'lax',
          secure: isSecureRequest(this.ctx),
          overwrite: true,
          maxAge: 5 * 60 * 1000,
        });
      }
    }
    return super.signOut();
  }
}
