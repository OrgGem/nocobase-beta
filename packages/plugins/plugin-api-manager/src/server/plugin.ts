/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import path from 'path';
import type { Model } from '@nocobase/database';
import { Plugin } from '@nocobase/server';
import {
  APIM_ACL,
  APIM_PREFIX,
  DEFAULT_LOG_RETENTION_DAYS,
  HTTP_METHODS,
  INBOUND_HTTP_METHODS,
  MASK,
  MAX_MAX_BODY_MB,
  MAX_RETRY_COUNT,
  MAX_RETRY_DELAY_MS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  ROUTE_NAME_PATTERN,
} from '../constants';
import { createApimRouter, type ApimRuntimeState } from './gateway/router';
import { CapacityLimiter } from './services/capacity-limiter';
import { CircuitBreaker } from './services/circuit-breaker';
import { registerHealthResource } from './resources/health';
import { registerApiKeysResource } from './resources/api-keys';
import { registerRequestLogsResource } from './resources/request-logs';
import { registerRoutesResource } from './resources/routes';
import { registerApiManagerSettingsResource } from './resources/settings';
import { pruneExpiredLogs } from './services/request-logger';
import { runWithDistributedLock } from './services/ha-lock';
import { registerRouteSnippets, registerAllRoutesSnippet, syncApimRoutesAvailableActions } from './services/acl';

const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

function toPlainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { toJSON?: () => Record<string, unknown> };
  if (typeof candidate.toJSON === 'function') return candidate.toJSON();
  return { ...(value as Record<string, unknown>) };
}

const SECRET_FIELDS = ['aesSecret', 'hmacSecret', 'jwtSecret'];
export const ROUTE_ACL_SYNC_CHANNEL = 'apim.routes.acl-sync';

interface HttpValidationError extends Error {
  status: number;
  statusCode: number;
  logLevel: string;
}

function badRequestError(message: string): HttpValidationError {
  const err = new Error(message) as HttpValidationError;
  err.status = 400;
  err.statusCode = 400;
  err.logLevel = 'warn';
  return err;
}

/**
 * inboundPath is appended to /api/apim/inbound/ to form the public URL, so it
 * must stay a plain relative path: no leading slash, no query/fragment/whitespace,
 * and no "."/".."/empty segments.
 */
function assertValidInboundPath(inboundPath: string): void {
  if (inboundPath.startsWith('/')) {
    throw badRequestError('inboundPath must not start with "/"');
  }
  if (/[\s?#]/.test(inboundPath)) {
    throw badRequestError('inboundPath must not contain whitespace, "?" or "#"');
  }
  for (const segment of inboundPath.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw badRequestError(`inboundPath "${inboundPath}" contains an invalid path segment`);
    }
  }
}

function maskSecrets(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(maskSecrets);
  if (!body || typeof body !== 'object') return body;
  const obj = body as Record<string, unknown>;
  if (Array.isArray(obj.rows)) {
    return { ...obj, rows: obj.rows.map(maskSecrets) };
  }
  const plain = toPlainRecord(obj);
  if (plain) {
    for (const field of SECRET_FIELDS) {
      if (field in plain && plain[field]) {
        plain[field] = MASK;
      }
    }
  }
  return plain ?? obj;
}

function stripKeyHash(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(stripKeyHash);
  if (!body || typeof body !== 'object') return body;
  const obj = body as Record<string, unknown>;
  if (Array.isArray(obj.rows)) {
    return { ...obj, rows: obj.rows.map(stripKeyHash) };
  }
  const plain = toPlainRecord(obj);
  if (plain && 'keyHash' in plain) {
    delete plain.keyHash;
  }
  return plain ?? obj;
}

export class PluginApiManagerServer extends Plugin {
  private pruneTimer?: NodeJS.Timeout;
  private routeAclSyncSubscriber?: () => Promise<void>;

  async beforeLoad() {
    this.db.addMigrations({
      namespace: this.name,
      directory: path.resolve(__dirname, 'migrations'),
      context: {
        plugin: this,
      },
    });

    this.db.on('apiRoutes.beforeSave', async (model: Model) => {
      // Partner is mandatory: every route must belong to exactly one partner so
      // the gateway can enforce tenant isolation between routes and callers.
      const routePartnerId =
        model.get('partnerId') == null || model.get('partnerId') === '' ? null : Number(model.get('partnerId'));
      if (routePartnerId == null || !Number.isFinite(routePartnerId) || routePartnerId <= 0) {
        throw badRequestError('partnerId is required for a route');
      }
      const name = String(model.get('name') ?? '');
      if (!ROUTE_NAME_PATTERN.test(name)) {
        throw badRequestError('Route name may only contain letters, numbers, ".", "_" and "-"');
      }

      // Validate authMode: 'both' | 'api-key' | 'role'; anything else falls
      // back to 'both' so legacy routes keep accepting both credential types.
      const authModeRaw = String(model.get('authMode') ?? 'both');
      model.set('authMode', authModeRaw === 'api-key' || authModeRaw === 'role' ? authModeRaw : 'both');

      const targetUrl = model.get('targetUrl');
      if (targetUrl != null && targetUrl !== '' && !/^https?:\/\//i.test(String(targetUrl))) {
        throw badRequestError('targetUrl must start with http:// or https://');
      }

      const retryCount = Number(model.get('retryCount'));
      if (Number.isFinite(retryCount)) {
        model.set('retryCount', Math.min(MAX_RETRY_COUNT, Math.max(0, Math.round(retryCount))));
      }
      const maxBodyMb = Number(model.get('maxBodyMb'));
      if (Number.isFinite(maxBodyMb)) {
        model.set('maxBodyMb', Math.min(MAX_MAX_BODY_MB, Math.max(1, Math.round(maxBodyMb))));
      }

      const direction = String(model.get('direction') ?? 'outbound');
      const rawMethod = String(model.get('method') ?? 'POST')
        .trim()
        .toUpperCase();
      if (direction === 'outbound' && rawMethod === 'ANY') {
        throw badRequestError('Method ANY is only supported for inbound routes');
      }
      const allowedMethods: readonly string[] = direction === 'inbound' ? INBOUND_HTTP_METHODS : HTTP_METHODS;
      if (!allowedMethods.includes(rawMethod)) {
        throw badRequestError(`Unsupported HTTP method "${rawMethod}" for ${direction} route`);
      }
      model.set('method', rawMethod);

      if (direction === 'inbound') {
        const inboundPath = String(model.get('inboundPath') ?? '').trim();
        if (!inboundPath) {
          throw badRequestError('inboundPath is required for inbound routes');
        }
        assertValidInboundPath(inboundPath);
        model.set('inboundPath', inboundPath);
        const existing = await this.db
          .getRepository('apiRoutes')
          .findOne({ filter: { direction: 'inbound', inboundPath } });
        const existingId = existing ? Number(existing.get('id')) : null;
        const currentId = model.get('id') == null ? null : Number(model.get('id'));
        if (existingId != null && existingId !== currentId) {
          throw badRequestError(
            `inboundPath "${inboundPath}" is already used by inbound route "${String(existing?.get('name'))}"`,
          );
        }
      }

      await this.normalizeSecretField(model, 'aesSecret');
      await this.normalizeSecretField(model, 'hmacSecret');
      await this.normalizeSecretField(model, 'jwtSecret');

      // Clamp the new security knobs to sane ranges.
      this.clampIntegerField(model, 'timeoutMs', MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
      this.clampIntegerField(model, 'retryDelayMs', 0, MAX_RETRY_DELAY_MS);
      this.clampIntegerField(model, 'hmacToleranceSec', 1, 3600);
      this.clampIntegerField(model, 'jwtExpiresInSec', 1, 86400);
      this.clampIntegerField(model, 'rateLimitMax', 1, 100000);
      this.clampIntegerField(model, 'rateLimitWindowSec', 1, 86400);

      // Drop HMAC/JWT fields that no longer apply so stale secrets cannot resurrect.
      if (!model.get('hmacSignEnabled') && !model.get('hmacVerifyEnabled')) {
        for (const field of ['hmacSecret', 'hmacSecretEnvVar']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }
      if (!model.get('jwtSignEnabled')) {
        for (const field of ['jwtSignKeyName']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }
      if (!model.get('jwtVerifyEnabled')) {
        for (const field of ['jwtVerifyKeyName']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }
      if (!model.get('jwtSignEnabled') && !model.get('jwtVerifyEnabled')) {
        for (const field of ['jwtSecret', 'jwtSecretEnvVar', 'jwtIssuer', 'jwtAudience']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }
      // Drop mode-specific fields that no longer apply so stale secrets or key
      // names cannot silently resurrect when the mode is switched back.
      const mode = String(model.get('encryptionMode') ?? 'none');
      const isSymmetricAead = mode === 'aes-256-gcm' || mode === 'chacha20-poly1305';
      const isModernHybrid = mode === 'hpke-x25519-mlkem768' || mode === 'x25519';

      if (!isSymmetricAead) {
        if (model.get('aesSecret') != null) model.set('aesSecret', null);
        if (model.get('aesSecretEnvVar') != null && model.get('aesSecretEnvVar') !== '') {
          model.set('aesSecretEnvVar', null);
        }
        if (model.get('aesKeyName') != null && model.get('aesKeyName') !== '') {
          model.set('aesKeyName', null);
        }
      }
      if (mode !== 'pgp') {
        for (const field of ['pgpEncryptKeyName', 'pgpDecryptKeyName', 'pgpSignKeyName', 'pgpVerifyKeyName']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }
      if (mode !== 'rsa-oaep') {
        for (const field of ['rsaEncryptKeyName', 'rsaDecryptKeyName']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }
      if (!isModernHybrid) {
        for (const field of ['hybridEncryptKeyName', 'hybridDecryptKeyName']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }
      if (!model.get('payloadSignEnabled')) {
        if (model.get('payloadSignKeyName') != null && model.get('payloadSignKeyName') !== '') {
          model.set('payloadSignKeyName', null);
        }
      }
      if (!model.get('mtlsEnabled')) {
        for (const field of ['mtlsClientCertPem', 'mtlsClientKeyName', 'mtlsCaCertPem']) {
          if (model.get(field) != null && model.get(field) !== '') model.set(field, null);
        }
      }

      // Independent request/response encryption toggles (both default true).
      const requestEncrypted = model.get('requestEncrypted') !== false;
      const responseEncrypted = model.get('responseEncrypted') !== false;

      if (isSymmetricAead) {
        const hasEnvVar = String(model.get('aesSecretEnvVar') ?? '').trim() !== '';
        const hasSecret = String(model.get('aesSecret') ?? '').trim() !== '';
        const hasKeyName = String(model.get('aesKeyName') ?? '').trim() !== '';
        if (!hasEnvVar && !hasSecret && !hasKeyName) {
          throw badRequestError(
            `${mode.toUpperCase()} routes require a shared secret: set aesKeyName, aesSecret, or aesSecretEnvVar`,
          );
        }
      }
      if (mode === 'pgp') {
        const hasEncryptKey = String(model.get('pgpEncryptKeyName') ?? '').trim() !== '';
        const hasDecryptKey = String(model.get('pgpDecryptKeyName') ?? '').trim() !== '';
        const needsEncryptKey =
          (direction === 'outbound' && requestEncrypted) || (direction === 'inbound' && responseEncrypted);
        const needsDecryptKey =
          (direction === 'inbound' && requestEncrypted) || (direction === 'outbound' && responseEncrypted);
        if (needsEncryptKey && !hasEncryptKey) {
          throw badRequestError('PGP routes require pgpEncryptKeyName when encryption is enabled for that direction');
        }
        if (needsDecryptKey && !hasDecryptKey) {
          throw badRequestError('PGP routes require pgpDecryptKeyName when decryption is enabled for that direction');
        }
      }
      if (mode === 'rsa-oaep') {
        const hasEncryptKey = String(model.get('rsaEncryptKeyName') ?? '').trim() !== '';
        const hasDecryptKey = String(model.get('rsaDecryptKeyName') ?? '').trim() !== '';
        if (direction === 'outbound') {
          if (requestEncrypted && !hasEncryptKey) {
            throw badRequestError('RSA outbound routes require rsaEncryptKeyName when request encryption is enabled');
          }
          if (responseEncrypted && !hasDecryptKey) {
            throw badRequestError('RSA outbound routes require rsaDecryptKeyName when response decryption is enabled');
          }
        } else {
          if (requestEncrypted && !hasDecryptKey) {
            throw badRequestError('RSA inbound routes require rsaDecryptKeyName when request decryption is enabled');
          }
          if (responseEncrypted && !hasEncryptKey) {
            throw badRequestError('RSA inbound routes require rsaEncryptKeyName when response encryption is enabled');
          }
        }
      }
      if (isModernHybrid) {
        const hasEncryptKey = String(model.get('hybridEncryptKeyName') ?? '').trim() !== '';
        const hasDecryptKey = String(model.get('hybridDecryptKeyName') ?? '').trim() !== '';
        const needsEncryptKey =
          (direction === 'outbound' && requestEncrypted) || (direction === 'inbound' && responseEncrypted);
        const needsDecryptKey =
          (direction === 'inbound' && requestEncrypted) || (direction === 'outbound' && responseEncrypted);
        if (needsEncryptKey && !hasEncryptKey) {
          throw badRequestError(
            `${mode} routes require hybridEncryptKeyName when encryption is enabled for that direction`,
          );
        }
        if (needsDecryptKey && !hasDecryptKey) {
          throw badRequestError(
            `${mode} routes require hybridDecryptKeyName when decryption is enabled for that direction`,
          );
        }
      }
      if (model.get('payloadSignEnabled')) {
        const hasSignKey = String(model.get('payloadSignKeyName') ?? '').trim() !== '';
        if (!hasSignKey) {
          throw badRequestError('Sign-then-Encrypt routes require payloadSignKeyName');
        }
      }
      if (model.get('mtlsEnabled')) {
        if (!/^https:\/\//i.test(String(model.get('targetUrl') ?? ''))) {
          throw badRequestError('mTLS requires an https:// targetUrl');
        }
        if (
          !String(model.get('mtlsClientCertPem') ?? '').trim() ||
          !String(model.get('mtlsClientKeyName') ?? '').trim()
        ) {
          throw badRequestError('mTLS routes require both mtlsClientCertPem and mtlsClientKeyName');
        }
      }
    });
  }

  private async normalizeSecretField(model: Model, field: string) {
    if (!model.changed(field)) return;
    const secret = model.get(field);
    if (secret === MASK) {
      if (model.isNewRecord) {
        model.set(field, null);
      } else {
        const existing = await this.db.getRepository('apiRoutes').findOne({ filterByTk: model.get('id') });
        model.set(field, existing ? existing.get(field) : null);
      }
      return;
    }
    if (secret == null || secret === '') {
      model.set(field, null);
      return;
    }
    model.set(field, await this.app.aesEncryptor.encrypt(String(secret)));
  }

  private clampIntegerField(model: Model, field: string, min: number, max: number) {
    const value = Number(model.get(field));
    if (Number.isFinite(value)) {
      model.set(field, Math.min(max, Math.max(min, Math.round(value))));
    }
  }

  async load() {
    this.db.import({ directory: path.resolve(__dirname, 'collections') });

    // Disable the core koa-bodyparser for gateway paths so raw binary bodies can be
    // read and capped by the route's own maxBodyMb setting.
    this.app.use(
      async (ctx, next) => {
        if (ctx.path.startsWith(APIM_PREFIX)) {
          (ctx as { disableBodyParser?: boolean }).disableBodyParser = true;
        }
        await next();
      },
      { tag: 'apimDisableBodyParser', before: 'bodyParser' },
    );

    const runtime: ApimRuntimeState = {
      capacityLimiter: new CapacityLimiter({
        maxConcurrentRequests: 50,
        maxTotalBytes: 512 * 1024 * 1024,
        maxRequestBytes: 0,
        queueEnabled: true,
        queueSize: 1000,
        queueTimeoutMs: 30_000,
      }),
      circuitBreaker: new CircuitBreaker(),
    };

    // Runs before the dataSource middleware so gateway requests never enter the
    // resourcer pipeline (no resource parsing, no ACL middleware, no data
    // wrapping). 'resourcer' is not an app-level middleware tag — the resourcer
    // runs inside the dataSource middleware — so anchor on 'dataSource' instead.
    this.app.use(createApimRouter(this.app, runtime), { after: 'idp-oauth-resource-auth', before: 'dataSource' });

    registerHealthResource(this.app, runtime);
    registerApiKeysResource(this.app);
    registerRoutesResource(this.app);
    registerRequestLogsResource(this.app);
    registerApiManagerSettingsResource(this.app);

    // Mask secrets in admin API responses without affecting internal reads.
    this.app.resourceManager.use(async (ctx, next) => {
      await next();
      const resourceName = ctx.action?.resourceName;
      if (resourceName === 'apiRoutes') {
        ctx.body = maskSecrets(ctx.body);
      } else if (resourceName === 'apiManagerApiKeys') {
        ctx.body = stripKeyHash(ctx.body);
      } else if (
        resourceName === 'apiRequestLogs' &&
        ctx.body &&
        typeof ctx.body === 'object' &&
        !Array.isArray(ctx.body)
      ) {
        const plain = toPlainRecord(ctx.body);
        if (plain && 'headersSearchText' in plain) {
          delete plain.headersSearchText;
          ctx.body = plain;
        }
      }
    });

    this.app.acl.registerSnippet({
      name: APIM_ACL,
      actions: [
        'apiRoutes:*',
        'apiPartners:*',
        'apiPartnerRoles:*',
        'apiManagerApiKeys:*',
        'apiRequestLogs:list',
        'apiRequestLogs:get',
        'apiManagerSettings:get',
        'apiManagerSettings:save',
        'apiManager:health',
      ],
    });

    // Register per-route ACL snippets so a role granted
    // "pm.plugin-api-manager.routes.<routeName>" may call that route, and
    // advertise the synthetic apimRoutes resource actions to the Roles UI
    // (plugin-acl availableActions). The initial sync runs after start when
    // the tables are guaranteed to exist; re-runs whenever routes change.
    const syncRouteAcl = async () => {
      try {
        const repo = this.db.getRepository('apiRoutes');
        const routes = await repo.find({ filter: { enabled: true } });
        const routeNames = routes.map((route) => String(route.get('name') ?? '')).filter(Boolean);
        registerRouteSnippets(this.app.acl, routeNames);
        registerAllRoutesSnippet(this.app.acl);
        syncApimRoutesAvailableActions(this.app.acl, routeNames);
      } catch (error) {
        this.log.warn(`[api-manager] route ACL sync skipped: ${(error as Error).message ?? error}`);
      }
    };
    const broadcastRouteAclSync = async () => {
      try {
        const pubSub = this.app.pubSubManager;
        if (pubSub && (await pubSub.isConnected())) {
          await pubSub.publish(ROUTE_ACL_SYNC_CHANNEL, { updatedAt: Date.now() });
        }
      } catch (error) {
        this.log.warn(`[api-manager] route ACL PubSub broadcast failed: ${(error as Error).message ?? error}`);
      }
    };

    this.routeAclSyncSubscriber = async () => {
      await syncRouteAcl();
    };
    if (this.app.pubSubManager) {
      await this.app.pubSubManager.subscribe(ROUTE_ACL_SYNC_CHANNEL, this.routeAclSyncSubscriber);
    }

    this.app.on('afterStart', async () => {
      await syncRouteAcl();
    });
    this.db.on('apiRoutes.afterSave', async () => {
      await syncRouteAcl();
      await broadcastRouteAclSync();
    });
    this.db.on('apiRoutes.afterDestroy', async () => {
      await syncRouteAcl();
      await broadcastRouteAclSync();
    });

    this.app.on('afterStart', () => {
      this.pruneLogs();
      this.pruneTimer = runWithDistributedLock(
        this.app,
        'api-manager:prune-logs',
        async () => this.pruneLogs(),
        PRUNE_INTERVAL_MS,
      );
    });
    this.app.on('beforeStop', async () => {
      if (this.pruneTimer) {
        clearInterval(this.pruneTimer);
        this.pruneTimer = undefined;
      }
      if (this.routeAclSyncSubscriber && this.app.pubSubManager) {
        await this.app.pubSubManager.unsubscribe(ROUTE_ACL_SYNC_CHANNEL, this.routeAclSyncSubscriber);
        this.routeAclSyncSubscriber = undefined;
      }
    });
  }

  private async pruneLogs() {
    try {
      await pruneExpiredLogs(this.db, DEFAULT_LOG_RETENTION_DAYS);
    } catch (error) {
      this.log.warn(`[api-manager] failed to prune apiRequestLogs: ${(error as Error).message}`);
    }
  }
}

export default PluginApiManagerServer;
