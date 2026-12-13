// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/server';
import { col } from 'sequelize';
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  CopyObjectCommand,
} from '@aws-sdk/client-s3';
import { Upload } from './s3-stream-upload';
import { STORAGE_TYPE_S3_PRIVATE } from '../constants';
import S3PrivateStorage from './storages/s3-private';
import { resolveCredentialsProvider } from './aws-credentials';
import { assertStreamAuthenticated, createPrivateStreamFileAccessMiddleware } from './stream-auth';
import {
  buildContentDisposition,
  isActiveContentStream,
  resolveSafeStreamDispositionMode,
} from './content-disposition';
import { SlidingWindowRateLimiter, getStreamRateLimitConfigFromEnv, type StreamRateLimitConfig } from './rate-limit';

export class PluginS3PrivateStorageServer extends Plugin {
  private rateLimiter: SlidingWindowRateLimiter | null = null;
  private readonly disposeRateLimiter = () => {
    this.rateLimiter?.dispose();
    this.rateLimiter = null;
  };

  async afterAdd() {
    const fileManagerPlugin = this.app.pm.get('file-manager') || this.app.pm.get('@nocobase/plugin-file-manager');
    if (!fileManagerPlugin) {
      throw new Error(
        '[s3-private-storage] @nocobase/plugin-file-manager is required. Please enable it before this plugin.',
      );
    }
  }

  async load() {
    const fileManagerPlugin = (this.app.pm.get('file-manager') ||
      this.app.pm.get('@nocobase/plugin-file-manager')) as any;
    fileManagerPlugin.registerStorageType(STORAGE_TYPE_S3_PRIVATE, S3PrivateStorage);

    this.app.use?.(createPrivateStreamFileAccessMiddleware(), {
      tag: 's3PrivateStreamFileAccess',
      before: 'dataSource',
      after: 'dataWrapping',
    });

    this.app.resourceManager.registerActionHandler('attachments:stream', this.streamAction.bind(this));
    this.app.acl.allow('attachments', 'stream', 'loggedIn');

    // In-memory sliding-window rate limiter for the stream endpoint.
    // Configurable via S3_PRIVATE_STREAM_RATE_LIMIT_* environment variables.
    // Single-instance only; swap for a shared store (e.g. Redis) in multi-instance deployments.
    const rateLimitConfig: StreamRateLimitConfig = getStreamRateLimitConfigFromEnv();
    this.log.info(
      `[s3-private-storage] Stream rate limiting ${rateLimitConfig.enabled ? 'enabled' : 'disabled'} (max=${
        rateLimitConfig.max
      } per ${rateLimitConfig.windowMs}ms)`,
    );
    // Only create the limiter when enabled. When disabled via
    // S3_PRIVATE_STREAM_RATE_LIMIT_ENABLED=false the streamAction guard
    // `this.rateLimiter` stays null and no limiting is applied.
    this.disposeRateLimiter();
    this.rateLimiter = rateLimitConfig.enabled
      ? new SlidingWindowRateLimiter({
          max: rateLimitConfig.max,
          windowMs: rateLimitConfig.windowMs,
        })
      : null;

    this.app.on('beforeStop', this.disposeRateLimiter);
    this.app.on('beforeReload', this.disposeRateLimiter);
    this.app.on('beforeDestroy', this.disposeRateLimiter);

    // Register the 'stream' action on the attachments resource. The Resource
    // constructor copies global actionHandlers only at define() time, and the
    // file-manager may define 'attachments' after this plugin's load() runs,
    // so register during afterLoad — after every plugin has loaded.
    this.app.on('afterLoad', () => {
      try {
        const attResource = this.app.resourceManager.getResource('attachments');
        attResource.addAction('attachments:stream', this.streamAction.bind(this));
      } catch {
        // resource or action already exists — the global handler still covers it
      }
    });

    // Register Browser Adapter into External Storage Manager Hub if available
    this.app.on('afterLoad', () => {
      try {
        const extStoragePlugin = this.app.pm.get('plugin-external-storage-manager') as any;
        if (extStoragePlugin && extStoragePlugin.registerBrowserAdapter) {
          const { S3Adapter } = require('./adapters/s3-adapter');
          extStoragePlugin.registerBrowserAdapter('s3-private', async (directory: any) => {
            const configName = directory.get('storageConfigName');
            const { client, bucket } = await this.createS3ClientForStorage(configName);
            const sdk = this.getS3SDK();
            return new S3Adapter({ client, bucket, sdk });
          });
        }
      } catch (e) {
        // plugin-external-storage-manager is not installed, that's fine
      }
    });
  }

  async beforeDisable() {
    this.disposeRateLimiter();
  }

  async afterDisable() {
    this.disposeRateLimiter();
  }

  async remove() {
    this.disposeRateLimiter();
  }

  /**
   * Find all parent collections that have a relation field (`belongsToMany`, `belongsTo`, `hasOne`, `hasMany`, or `belongsToArray`) targeting the given file collection.
   */
  private getParentCollections(fileCollectionName: string) {
    type ParentRelationDescriptor =
      | {
          kind: 'belongsToMany';
          collectionName: string;
          throughTable: string;
          otherKey: string;
          foreignKey: string;
          legacyLowerForeignKey: string;
        }
      | {
          kind: 'belongsTo';
          collectionName: string;
          foreignKey: string;
        }
      | {
          kind: 'hasOneOrMany';
          collectionName: string;
          foreignKey: string;
          sourceKey: string;
        }
      | {
          kind: 'belongsToArray';
          collectionName: string;
          foreignKey: string;
        };

    const parents: ParentRelationDescriptor[] = [];

    for (const collection of this.db.collections.values()) {
      if (collection.name === fileCollectionName) continue;

      const modelAssociations = (
        collection.model as {
          name?: string;
          primaryKeyAttribute?: string;
          associations?: Record<
            string,
            { foreignKey?: string; otherKey?: string; sourceKey?: string; targetKey?: string }
          >;
        }
      )?.associations;
      const modelName = String(collection.model?.name || collection.name);
      const camelModelFk = modelName
        ? `${modelName.slice(0, 1).toLowerCase()}${modelName.slice(1)}Id`
        : `${collection.name}Id`;
      const lowerModelFk = `${modelName.toLowerCase()}Id`;
      const primaryKey = collection.model?.primaryKeyAttribute || 'id';

      for (const field of collection.fields.values()) {
        const options = (field.options || {}) as Record<string, unknown>;
        if (options.target !== fileCollectionName) continue;
        const assoc = field.name ? modelAssociations?.[field.name] : undefined;

        if (field.type === 'belongsToMany' && typeof options.through === 'string' && options.through) {
          parents.push({
            kind: 'belongsToMany',
            collectionName: collection.name,
            throughTable: options.through,
            otherKey: (typeof options.otherKey === 'string' && options.otherKey) || assoc?.otherKey || 'attachmentId',
            foreignKey:
              (typeof options.foreignKey === 'string' && options.foreignKey) || assoc?.foreignKey || camelModelFk,
            legacyLowerForeignKey: lowerModelFk,
          });
        } else if (field.type === 'belongsTo') {
          const fk =
            (typeof options.foreignKey === 'string' && options.foreignKey) ||
            assoc?.foreignKey ||
            (field.name ? `${field.name}Id` : '');
          if (fk) {
            parents.push({
              kind: 'belongsTo',
              collectionName: collection.name,
              foreignKey: fk,
            });
          }
        } else if (field.type === 'hasOne' || field.type === 'hasMany') {
          const fk =
            (typeof options.foreignKey === 'string' && options.foreignKey) || assoc?.foreignKey || camelModelFk;
          const sourceKey =
            (typeof options.sourceKey === 'string' && options.sourceKey) || assoc?.sourceKey || primaryKey;
          if (fk) {
            parents.push({
              kind: 'hasOneOrMany',
              collectionName: collection.name,
              foreignKey: fk,
              sourceKey,
            });
          }
        } else if (field.type === 'belongsToArray') {
          const fk = (typeof options.foreignKey === 'string' && options.foreignKey) || field.name || '';
          if (fk) {
            parents.push({
              kind: 'belongsToArray',
              collectionName: collection.name,
              foreignKey: fk,
            });
          }
        }
      }
    }

    return parents;
  }

  private async countAccessibleParentRecords(
    collectionName: string,
    baseFilter: Record<string, unknown>,
    canView: { params?: { filter?: Record<string, unknown> } },
    ctx?: Record<string, unknown>,
  ): Promise<number> {
    const parentCollection = this.db.getCollection(collectionName);
    if (!parentCollection?.repository) {
      return 0;
    }

    const aclWithResolve = this.app.acl as unknown as {
      resolveActionParams?: (
        context: unknown,
        input: { resourceName: string; actionName: string; params: Record<string, unknown> },
      ) => Promise<{ mergedParams: Record<string, unknown> }>;
    };
    if (ctx && typeof aclWithResolve.resolveActionParams === 'function') {
      const { mergedParams } = await aclWithResolve.resolveActionParams(ctx, {
        resourceName: collectionName,
        actionName: 'view',
        params: { filter: baseFilter },
      });
      return parentCollection.repository.count({
        ...mergedParams,
        context: ctx,
      });
    }

    let dataScopeFilter: Record<string, unknown> = canView.params?.filter || {};
    const ctxRecord = ctx as
      | {
          app?: { environment?: { renderJsonTemplate: (tpl: unknown, scope: unknown) => Record<string, unknown> } };
          state?: { currentUser?: { toJSON?: () => unknown }; currentRole?: unknown };
        }
      | undefined;
    if (ctxRecord?.app?.environment) {
      const rawUser = ctxRecord.state?.currentUser;
      dataScopeFilter = ctxRecord.app.environment.renderJsonTemplate(dataScopeFilter, {
        $user: typeof rawUser?.toJSON === 'function' ? rawUser.toJSON() : rawUser,
        $nRole: ctxRecord.state?.currentRole,
      });
    }

    return parentCollection.repository.count({
      filter: {
        $and: [baseFilter, dataScopeFilter],
      },
    });
  }

  /**
   * Check if the given attachment ID is referenced by any parent collection that the user has `view` permission on, falling back to `view` permission on the file collection itself when unreferenced.
   */
  private async checkParentCollectionAccess(
    attachmentId: number | string,
    fileCollectionName: string,
    currentRoles: string[],
    ctx?: Record<string, unknown>,
    attachmentRecord?: unknown,
  ): Promise<boolean> {
    const parents = this.getParentCollections(fileCollectionName);
    let hasAnyParentLink = false;

    for (const parent of parents) {
      try {
        const canView = this.app.acl.can({
          roles: currentRoles,
          resource: parent.collectionName,
          action: 'view',
        }) as { params?: { filter?: Record<string, unknown> } } | null;

        if (parent.kind === 'belongsToMany') {
          const throughCollection = this.db.getCollection(parent.throughTable);
          if (!throughCollection?.repository) continue;

          const links = await throughCollection.repository.find({
            filter: { [parent.otherKey]: attachmentId },
          });
          if (links.length === 0) continue;
          hasAnyParentLink = true;
          if (!canView) continue;

          const parentIds = links
            .map(
              (link: { get?: (key: string) => unknown } & Record<string, unknown>) =>
                link.get?.(parent.foreignKey) ??
                link[parent.foreignKey] ??
                link.get?.(parent.legacyLowerForeignKey) ??
                link[parent.legacyLowerForeignKey],
            )
            .filter((value) => value !== undefined && value !== null && value !== '');
          if (parentIds.length === 0) continue;

          const parentCollection = this.db.getCollection(parent.collectionName);
          const pk = parentCollection?.model?.primaryKeyAttribute || 'id';
          const count = await this.countAccessibleParentRecords(
            parent.collectionName,
            { [pk]: { $in: parentIds } },
            canView,
            ctx,
          );
          if (count > 0) return true;
        } else if (parent.kind === 'belongsTo') {
          const parentCollection = this.db.getCollection(parent.collectionName);
          if (!parentCollection?.repository) continue;

          const totalCount = await parentCollection.repository.count({
            filter: { [parent.foreignKey]: attachmentId },
          });
          if (totalCount === 0) continue;
          hasAnyParentLink = true;
          if (!canView) continue;

          const count = await this.countAccessibleParentRecords(
            parent.collectionName,
            { [parent.foreignKey]: attachmentId },
            canView,
            ctx,
          );
          if (count > 0) return true;
        } else if (parent.kind === 'hasOneOrMany') {
          const resolvedRecord =
            attachmentRecord ??
            (await this.db.getRepository?.(fileCollectionName)?.findOne?.({ filterByTk: attachmentId }));
          const parentId = getAttachmentValue(resolvedRecord, parent.foreignKey);
          if (parentId === undefined || parentId === null || parentId === '') continue;
          hasAnyParentLink = true;
          if (!canView) continue;

          const count = await this.countAccessibleParentRecords(
            parent.collectionName,
            { [parent.sourceKey]: parentId },
            canView,
            ctx,
          );
          if (count > 0) return true;
        } else if (parent.kind === 'belongsToArray') {
          const parentCollection = this.db.getCollection(parent.collectionName);
          if (!parentCollection?.repository) continue;

          const arrayFilter = { [parent.foreignKey]: { $anyOf: [attachmentId] } };
          const totalCount = await parentCollection.repository.count({ filter: arrayFilter });
          if (totalCount === 0) continue;
          hasAnyParentLink = true;
          if (!canView) continue;

          const count = await this.countAccessibleParentRecords(parent.collectionName, arrayFilter, canView, ctx);
          if (count > 0) return true;
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.log.warn(`[s3-private-storage] Failed to inspect parent relation "${parent.collectionName}":`, message);
      }
    }

    if (parents.length === 0 || !hasAnyParentLink) {
      const canView = this.app.acl.can({
        roles: currentRoles,
        resource: fileCollectionName,
        action: 'view',
      });
      if (!canView || !ctx) return false;
      const aclWithResolve = this.app.acl as unknown as {
        resolveActionParams?: (
          context: unknown,
          input: { resourceName: string; actionName: string; params: Record<string, unknown> },
        ) => Promise<{ mergedParams: Record<string, unknown> }>;
      };
      const mergedParams =
        typeof aclWithResolve.resolveActionParams === 'function'
          ? (
              await aclWithResolve.resolveActionParams(ctx, {
                resourceName: fileCollectionName,
                actionName: 'view',
                params: { filterByTk: attachmentId },
              })
            ).mergedParams
          : { filterByTk: attachmentId };
      const attachment = await this.db.getRepository?.(fileCollectionName)?.findOne({
        ...mergedParams,
        context: ctx,
      });
      return Boolean(attachment);
    }

    return false;
  }

  /**
   * Stream action handler - serves files from private S3 storage
   * Supports both inline (preview) and attachment (download) modes
   *
   * ACL flow:
   * 1. acl.allow('loggedIn') gates authentication
   * 2. Root role bypasses all checks
   * 3. For other roles: checks if the attachment is referenced by a parent collection
   *    that the user has 'view' permission on
   */
  async streamAction(ctx) {
    const params = ctx.action.params || {};
    const reqQuery = ctx.request.query || {};
    const filterByTk = params.filterByTk || reqQuery.filterByTk;
    const mode = params.mode || reqQuery.mode || 'inline';
    const collection = params.collection || reqQuery.collection || 'attachments';

    if (!filterByTk) {
      ctx.throw(400, 'Missing filterByTk parameter');
      return;
    }

    // Explicit authentication check. The acl.allow('attachments', 'stream',
    // 'loggedIn') gate should already have populated currentUser, but this
    // guards against misconfiguration (e.g. the ACL rule missing) and fails
    // closed instead of relying solely on the ACL layer.
    if (!assertStreamAuthenticated(ctx)) {
      return;
    }

    // Rate limiting: applied per user (or per anonymous IP) before any
    // expensive S3/DB work. Root role is exempt.
    const currentRoles: string[] = ctx.state.currentRoles || [];
    const isRoot = currentRoles.includes('root');
    if (!isRoot && this.rateLimiter) {
      const key = ctx.state.currentUser?.id
        ? 'user:' + ctx.state.currentUser.id
        : 'ip:' + (ctx.request.ip || 'unknown');
      const decision = this.rateLimiter.check(key);
      if (!decision.allowed) {
        ctx.set('Retry-After', String(decision.retryAfterSec));
        ctx.throw(429, 'Too many requests. Please try again later.');
        return;
      }
    }

    // Root role bypasses all permission checks

    // Validate the collection param against known file collections. This
    // prevents callers from probing arbitrary tables via the stream endpoint
    // and reduces the enumeration surface (the fallback scan below only runs
    // for the legacy 'attachments' collection).
    const targetCollection = ctx.db.getCollection?.(collection);
    const isFileCollection =
      collection === 'attachments' ||
      collection === 'aiFiles' ||
      Boolean(targetCollection?.options?.template === 'file');
    if (!isFileCollection) {
      ctx.throw(400, `Invalid collection: ${collection}`);
      return;
    }

    const repository = ctx.db.getRepository(collection);
    if (!repository) {
      ctx.throw(400, `Invalid collection: ${collection}`);
      return;
    }
    let recordCollection = repository.collection;
    let record = await repository.findOne({
      filterByTk,
    });

    // Fallback for old URLs generated before the 'collection' parameter was added
    if (!record && collection === 'attachments') {
      const allCollections = Array.from(ctx.db.collections.values());
      const fileCollections = allCollections.filter((c: any) => c.options?.template === 'file' || c.name === 'aiFiles');

      for (const col of fileCollections as any[]) {
        if (col.name === 'attachments') continue;
        const repo = ctx.db.getRepository(col.name);
        if (repo) {
          try {
            record = await repo.findOne({ filterByTk });
            if (record) {
              recordCollection = repo.collection;
              break;
            }
          } catch (e) {
            // ignore format errors if filterByTk is incompatible with the collection
          }
        }
      }
    }

    if (!record) {
      this.log.warn(
        `[s3-private-storage] Attachment not found ${safeDebugJson({
          filterByTk: toDebugValue(filterByTk),
          collection,
        })}`,
      );
      ctx.throw(404, 'Attachment not found');
      return;
    }

    const fileManagerPlugin = (this.app.pm.get('file-manager') ||
      this.app.pm.get('@nocobase/plugin-file-manager')) as any;

    this.log.debug(
      `[s3-private-storage] Record found ${safeDebugJson({
        ...summarizeAttachmentForLog(record, recordCollection?.name || collection),
        requestedCollection: collection,
        recordCollection: recordCollection?.name,
        mode,
        storageCache: summarizeStorageCache(fileManagerPlugin?.storagesCache),
      })}`,
    );

    // Check role-based permission via parent collection reverse lookup
    if (!isRoot) {
      const fileCollectionName =
        recordCollection?.name || record.constructor?.collection?.name || collection || 'attachments';

      // Allow access if the current user is the creator of the attachment
      const currentUserId = ctx.state.currentUser?.id;
      const createdById = getAttachmentValue(record, 'createdById');
      const isCreator = Boolean(currentUserId && createdById && String(currentUserId) === String(createdById));

      let hasAccess = isCreator;

      if (!hasAccess) {
        hasAccess = await this.checkParentCollectionAccess(filterByTk, fileCollectionName, currentRoles, ctx, record);
      }

      if (!hasAccess) {
        ctx.logger.warn(
          `[s3-private-storage] ACL Denied: User ${currentUserId} attempted to access attachment ${filterByTk} (creator: ${createdById}) without permission.`,
        );
        ctx.throw(403, 'No permission to access this attachment');
        return;
      }
    }
    const recordObj = typeof record.toJSON === 'function' ? record.toJSON() : { ...record };
    const storageId = await this.resolveStorageId(record, recordObj, fileManagerPlugin, recordCollection);
    if (storageId === undefined || storageId === null || storageId === '') {
      this.log.error(
        `[s3-private-storage] Attachment storageId not found ${safeDebugJson({
          ...summarizeAttachmentForLog(recordObj, recordCollection?.name || collection),
          requestedCollection: collection,
          recordCollection: recordCollection?.name,
          collectionStorage: recordCollection?.options?.storage,
          storageCache: summarizeStorageCache(fileManagerPlugin?.storagesCache),
        })}`,
      );
      ctx.throw(500, 'Attachment storageId not found');
      return;
    }
    recordObj.storageId = storageId;
    this.copyFileFieldsFromRecord(record, recordObj);
    await this.ensureFileFields(record, recordObj, recordCollection);
    this.copyFileFieldsFromRecord(record, recordObj);

    this.log.debug(
      `[s3-private-storage] Record prepared for stream ${safeDebugJson({
        ...summarizeAttachmentForLog(recordObj, recordCollection?.name || collection),
        storage: summarizeStorageForLog(findStorageFromCache(fileManagerPlugin?.storagesCache, recordObj.storageId)),
      })}`,
    );

    try {
      const { stream, contentType } = await fileManagerPlugin.getFileStream(recordObj);
      const resolvedContentType = contentType || recordObj.mimetype || 'application/octet-stream';
      ctx.set('Content-Type', resolvedContentType);
      ctx.set('X-Content-Type-Options', 'nosniff');
      const filename = recordObj.filename || getAttachmentValue(record, 'filename') || 'file';
      const safeMode = resolveSafeStreamDispositionMode(mode, filename, resolvedContentType);
      if (isActiveContentStream(filename, resolvedContentType)) {
        ctx.set('Content-Security-Policy', 'sandbox');
      }
      ctx.set('Content-Disposition', buildContentDisposition(filename, safeMode));

      ctx.set('Cache-Control', 'private, max-age=3600');
      ctx.body = stream;
    } catch (error) {
      ctx.logger.error(`[s3-private-storage] S3 Stream error for file ${filterByTk}:`, error);
      if (error && (error.name === 'AccessDenied' || error.statusCode === 403)) {
        ctx.throw(403, 'S3 Access Denied: The file name or path may be incorrect on S3.');
      } else if (error && (error.name === 'NoSuchKey' || error.statusCode === 404)) {
        ctx.throw(404, 'File not found on S3');
      } else {
        ctx.throw(500, 'Failed to stream file');
      }
    }
  }

  private async resolveStorageId(record: any, recordObj: any, fileManagerPlugin: any, recordCollection?: any) {
    const collectionName = recordCollection?.name || recordObj?.collectionName;
    const rawStorageId =
      getRecordStorageId(record) ??
      recordObj?.storageId ??
      recordObj?.storage_id ??
      recordObj?.storage?.id ??
      recordObj?.storage?.filterByTk;

    const matchedCacheKey = findStorageCacheKey(fileManagerPlugin?.storagesCache, rawStorageId);
    if (matchedCacheKey !== undefined && matchedCacheKey !== null) {
      this.log.debug(
        `[s3-private-storage] storageId resolved from cache ${safeDebugJson({
          collection: collectionName,
          rawStorageId: toDebugValue(rawStorageId),
          matchedCacheKey: toDebugValue(matchedCacheKey),
        })}`,
      );
      return matchedCacheKey;
    }

    const storageName = recordObj?.storage?.name || recordObj?.storageName || recordCollection?.options?.storage;
    if (storageName && fileManagerPlugin?.storagesCache) {
      for (const [key, storage] of fileManagerPlugin.storagesCache.entries()) {
        if (storage?.name === storageName) {
          this.log.debug(
            `[s3-private-storage] storageId resolved by storage name ${safeDebugJson({
              collection: collectionName,
              storageName,
              matchedCacheKey: toDebugValue(key),
              storage: summarizeStorageForLog(storage),
            })}`,
          );
          return key;
        }
      }
    }

    const dbStorageId = await this.resolveStorageIdFromRecordTable(record, recordCollection);
    const matchedDbCacheKey = findStorageCacheKey(fileManagerPlugin?.storagesCache, dbStorageId);
    if (matchedDbCacheKey !== undefined && matchedDbCacheKey !== null) {
      this.log.debug(
        `[s3-private-storage] storageId resolved from DB column and cache ${safeDebugJson({
          collection: collectionName,
          dbStorageId: toDebugValue(dbStorageId),
          matchedCacheKey: toDebugValue(matchedDbCacheKey),
        })}`,
      );
      return matchedDbCacheKey;
    }

    if (dbStorageId !== undefined && dbStorageId !== null && dbStorageId !== '') {
      const storageRepo = this.db.getRepository('storages');
      const storage = await storageRepo.findOne({ filterByTk: dbStorageId });
      if (!storage) {
        this.log.debug(
          `[s3-private-storage] DB storageId not found in storages table; returning raw value ${safeDebugJson({
            collection: collectionName,
            dbStorageId: toDebugValue(dbStorageId),
          })}`,
        );
        return dbStorageId;
      }

      const parsedStorage =
        typeof fileManagerPlugin?.parseStorage === 'function'
          ? fileManagerPlugin.parseStorage(storage)
          : storage.toJSON();
      fileManagerPlugin?.storagesCache?.set?.(storage.get('id'), parsedStorage);
      this.log.debug(
        `[s3-private-storage] storageId resolved from DB and storages table ${safeDebugJson({
          collection: collectionName,
          dbStorageId: toDebugValue(dbStorageId),
          resolvedStorageId: toDebugValue(storage.get('id')),
          storage: summarizeStorageForLog(parsedStorage),
        })}`,
      );
      return storage.get('id');
    }

    if (rawStorageId === undefined || rawStorageId === null || rawStorageId === '') {
      const fallbackKey = findDefaultS3PrivateStorageCacheKey(fileManagerPlugin?.storagesCache);
      this.log.debug(
        `[s3-private-storage] storageId missing; using s3-private fallback ${safeDebugJson({
          collection: collectionName,
          fallbackKey: toDebugValue(fallbackKey),
          storage: summarizeStorageForLog(findStorageFromCache(fileManagerPlugin?.storagesCache, fallbackKey)),
          storageCache: summarizeStorageCache(fileManagerPlugin?.storagesCache),
        })}`,
      );
      return fallbackKey;
    }

    const storageRepo = this.db.getRepository('storages');
    const storage = await storageRepo.findOne({ filterByTk: rawStorageId });
    if (!storage) {
      this.log.debug(
        `[s3-private-storage] raw storageId not found in storages table; returning raw value ${safeDebugJson({
          collection: collectionName,
          rawStorageId: toDebugValue(rawStorageId),
        })}`,
      );
      return rawStorageId;
    }

    const parsedStorage =
      typeof fileManagerPlugin?.parseStorage === 'function'
        ? fileManagerPlugin.parseStorage(storage)
        : storage.toJSON();
    fileManagerPlugin?.storagesCache?.set?.(storage.get('id'), parsedStorage);
    this.log.debug(
      `[s3-private-storage] storageId resolved from raw value and storages table ${safeDebugJson({
        collection: collectionName,
        rawStorageId: toDebugValue(rawStorageId),
        resolvedStorageId: toDebugValue(storage.get('id')),
        storage: summarizeStorageForLog(parsedStorage),
      })}`,
    );
    return storage.get('id');
  }

  private async resolveStorageIdFromRecordTable(record: any, recordCollection?: any) {
    const collection = recordCollection || record?.constructor?.collection;
    if (!collection?.model) {
      return undefined;
    }

    const primaryKey = collection.model.primaryKeyAttribute || 'id';
    const recordId = record.get?.(primaryKey) ?? record.get?.('id') ?? record[primaryKey] ?? record.id;
    if (recordId === undefined || recordId === null || recordId === '') {
      return undefined;
    }

    let columns: Record<string, unknown>;
    try {
      columns = await this.db.sequelize.getQueryInterface().describeTable(collection.getTableNameWithSchema());
    } catch (error) {
      this.log.warn(`[s3-private-storage] Failed to inspect table "${collection.name}" for storageId:`, error.message);
      return undefined;
    }

    const rawAttributes = collection.model.rawAttributes || {};
    const storageColumn = findExistingColumn(columns, [
      rawAttributes.storageId?.field,
      rawAttributes.storage_id?.field,
      'storageId',
      'storage_id',
      'storageid',
    ]);
    if (!storageColumn) {
      return undefined;
    }

    const result = await collection.model.findOne({
      attributes: [[col(storageColumn), 'storageId']],
      where: { [primaryKey]: recordId },
      raw: true,
    });

    this.log.debug(
      `[s3-private-storage] storageId DB lookup ${safeDebugJson({
        collection: collection.name,
        table: String(collection.getTableNameWithSchema()),
        primaryKey,
        recordId: toDebugValue(recordId),
        storageColumn,
        dbStorageId: toDebugValue(result?.['storageId']),
      })}`,
    );

    return result?.['storageId'];
  }

  private async ensureFileFields(record: any, recordObj: any, recordCollection?: any) {
    const fileFields = ['key', 'filename', 'path', 'mimetype', 'title', 'extname', 'url'];
    const needsFileKey = !hasText(recordObj.key) && !hasText(recordObj.filename) && !hasText(recordObj.url);
    const missingFields = fileFields.filter((field) => isMissingFileValue(recordObj[field]));
    if (!needsFileKey && missingFields.length === 0) {
      return;
    }

    const fileData = await this.resolveFileFieldsFromRecordTable(record, fileFields, recordCollection);
    for (const field of fileFields) {
      if (!isMissingFileValue(fileData[field])) {
        recordObj[field] = fileData[field];
      }
    }
  }

  private copyFileFieldsFromRecord(record: any, recordObj: any) {
    for (const field of ['key', 'filename', 'path', 'mimetype', 'title', 'extname', 'url']) {
      if (!isMissingFileValue(recordObj[field])) {
        continue;
      }

      const value = record.get?.(field) ?? record.getDataValue?.(field) ?? record[field];
      if (!isMissingFileValue(value)) {
        recordObj[field] = value;
      }
    }
  }

  private async resolveFileFieldsFromRecordTable(record: any, fields: string[], recordCollection?: any) {
    const collection = recordCollection || record?.constructor?.collection;
    if (!collection?.model) {
      return {};
    }

    const primaryKey = collection.model.primaryKeyAttribute || 'id';
    const recordId = record.get?.(primaryKey) ?? record.get?.('id') ?? record[primaryKey] ?? record.id;
    if (recordId === undefined || recordId === null || recordId === '') {
      return {};
    }

    const rawAttributes = collection.model.rawAttributes || {};
    const attributes = fields
      .filter((field) => rawAttributes[field])
      .map((field) => [col(rawAttributes[field].field || field), field]);

    if (attributes.length === 0) {
      return {};
    }

    const result = await collection.model.findOne({
      attributes,
      where: { [primaryKey]: recordId },
      raw: true,
    });

    return result || {};
  }

  /**
   * Public API: Create an S3Client for a given storage config name.
   * Used by plugin-external-storage-manager to avoid bundling its own AWS SDK.
   */
  async createS3ClientForStorage(configName: string): Promise<{ client: S3Client; bucket: string }> {
    const storageRepo = this.db.getRepository('storages');
    const storage = await storageRepo.findOne({ filter: { name: configName } });
    if (!storage) {
      throw new Error(`[s3-private] Storage config "${configName}" not found`);
    }

    const parsed = this.app.environment ? this.app.environment.renderJsonTemplate(storage.toJSON()) : storage.toJSON();

    const options = parsed.options || {};
    const clientConfig: any = {
      region: options.region,
    };

    // Credentials are optional. When omitted, the AWS SDK resolves them via
    // the default credential chain (IAM role, IMDS, environment variables, or
    // shared config files). This supports:
    //   1. EC2 instances with an IAM role that has S3 permissions (same-account)
    //   2. Assume-role workflows where the role is already attached to the instance
    //   3. Explicit static credentials (accessKeyId + secretAccessKey)
    //
    // When roleArn is configured, STS AssumeRole is used (optionally chained).
    const credentials = resolveCredentialsProvider({
      region: options.region,
      endpoint: options.endpoint,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      roleArn: options.roleArn,
      roleSessionName: options.roleSessionName,
      externalId: options.externalId,
    });
    if (credentials) {
      clientConfig.credentials = credentials;
    }
    if (options.endpoint) {
      clientConfig.endpoint = options.endpoint;
      clientConfig.forcePathStyle = true;
    }

    return {
      client: new S3Client(clientConfig),
      bucket: options.bucket,
    };
  }

  /**
   * Public API: Expose SDK classes for external use.
   * This avoids other plugins needing to bundle their own AWS SDK (~8MB).
   */
  getS3SDK() {
    return {
      S3Client,
      ListObjectsV2Command,
      GetObjectCommand,
      PutObjectCommand,
      DeleteObjectCommand,
      DeleteObjectsCommand,
      HeadObjectCommand,
      CopyObjectCommand,
      Upload,
    };
  }
}

function getRecordStorageId(record: any) {
  if (!record) return undefined;
  return (
    record.get?.('storageId') ??
    record.get?.('storage_id') ??
    record.getDataValue?.('storageId') ??
    record.getDataValue?.('storage_id') ??
    record.storageId ??
    record.storage_id ??
    record.get?.('storage')?.id ??
    record.storage?.id
  );
}

function safeDebugJson(value: unknown): string {
  try {
    return JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item));
  } catch (error) {
    return JSON.stringify({ error: 'failed_to_serialize_debug_payload' });
  }
}

function toDebugValue(value: unknown) {
  if (value === undefined || value === null || value === '') {
    return value;
  }
  return String(value);
}

function summarizeAttachmentForLog(attachment: any, collectionName?: any) {
  return {
    id: toDebugValue(getAttachmentValue(attachment, 'id')),
    uid: toDebugValue(getAttachmentValue(attachment, 'uid')),
    collectionName: String(collectionName || getAttachmentValue(attachment, 'collectionName') || ''),
    storageId: toDebugValue(getAttachmentValue(attachment, 'storageId')),
    storageIdColumn: toDebugValue(getAttachmentValue(attachment, 'storage_id')),
    storageName: getAttachmentValue(attachment, 'storage')?.name || getAttachmentValue(attachment, 'storageName'),
    fieldsPresent: {
      key: hasText(getAttachmentValue(attachment, 'key')),
      filename: hasText(getAttachmentValue(attachment, 'filename')),
      path: hasText(getAttachmentValue(attachment, 'path')),
      url: hasText(getAttachmentValue(attachment, 'url')),
      mimetype: hasText(getAttachmentValue(attachment, 'mimetype')),
      title: hasText(getAttachmentValue(attachment, 'title')),
      extname: hasText(getAttachmentValue(attachment, 'extname')),
    },
  };
}

function getAttachmentValue(attachment: any, key: string) {
  if (!attachment) return undefined;
  if (typeof attachment.get === 'function') return attachment.get(key);
  return attachment[key];
}

function summarizeStorageForLog(storage: any) {
  if (!storage) {
    return null;
  }
  return {
    id: toDebugValue(storage.id),
    name: storage.name,
    type: storage.type,
    default: Boolean(storage.default),
    public: Boolean(storage.options?.public),
    paranoid: Boolean(storage.paranoid),
    hasBucket: hasText(storage.options?.bucket),
    hasEndpoint: hasText(storage.options?.endpoint),
  };
}

function summarizeStorageCache(cache: Map<any, any> | undefined) {
  if (!cache) {
    return { size: 0, storages: [] };
  }

  return {
    size: cache.size,
    storages: Array.from(cache.entries())
      .slice(0, 20)
      .map(([key, storage]) => ({
        cacheKey: toDebugValue(key),
        ...summarizeStorageForLog(storage),
      })),
  };
}

function findStorageFromCache(cache: Map<any, any> | undefined, storageId: any) {
  const cacheKey = findStorageCacheKey(cache, storageId);
  return cacheKey === undefined || cacheKey === null ? undefined : cache?.get(cacheKey);
}

function findStorageCacheKey(cache: Map<any, any> | undefined, storageId: any) {
  if (!cache || storageId === undefined || storageId === null || storageId === '') {
    return undefined;
  }

  if (cache.has(storageId)) {
    return storageId;
  }

  const strId = String(storageId);
  if (cache.has(strId)) {
    return strId;
  }

  const numericId = Number(storageId);
  if (Number.isFinite(numericId) && cache.has(numericId)) {
    return numericId;
  }

  for (const key of cache.keys()) {
    if (String(key) === strId) {
      return key;
    }
  }

  return undefined;
}

function findDefaultS3PrivateStorageCacheKey(cache: Map<any, any> | undefined) {
  if (!cache) {
    return undefined;
  }

  const s3PrivateStorages = Array.from(cache.entries()).filter(
    ([, storage]) => storage?.type === STORAGE_TYPE_S3_PRIVATE,
  );
  const defaultStorage = s3PrivateStorages.find(([, storage]) => storage?.default);
  if (defaultStorage) {
    return defaultStorage[0];
  }

  if (s3PrivateStorages.length === 1) {
    return s3PrivateStorages[0][0];
  }

  return undefined;
}

function findExistingColumn(columns: Record<string, unknown>, candidates: Array<string | undefined>) {
  const columnNames = Object.keys(columns || {});

  for (const candidate of candidates) {
    if (!candidate) continue;
    if (Object.prototype.hasOwnProperty.call(columns, candidate)) {
      return candidate;
    }

    const matchedColumn = columnNames.find((columnName) => columnName.toLowerCase() === candidate.toLowerCase());
    if (matchedColumn) {
      return matchedColumn;
    }
  }

  return undefined;
}

function hasText(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isMissingFileValue(value: unknown) {
  return value === undefined || value === null || value === '';
}

export default PluginS3PrivateStorageServer;
