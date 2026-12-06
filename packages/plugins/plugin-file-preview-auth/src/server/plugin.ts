// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import { koaMulter as multer } from '@nocobase/utils';
import crypto from 'crypto';
import { readFile, unlink } from 'fs/promises';
import os from 'os';
import path from 'path';
import { col } from 'sequelize';
import { combineTitleAndExt, FILE_PREVIEW_WORK_CONTEXT_TYPE, normalizeMimeTypeValue } from '../shared/previewHelpers';

const MAX_AI_CONTEXT_CHARS = 50000;
const MAX_RAW_PARSE_UPLOAD_BYTES = 200 * 1024 * 1024;
const OFFICE_PREVIEWER_PLUGIN_NAMES = ['file-previewer-office', '@nocobase/plugin-file-previewer-office'];
const STREAM_DOCUMENT_COLLECTIONS = new Set(['aiFiles', 'attachments']);

type AttachmentLike = {
  id?: string | number;
  filename?: string;
  name?: string;
  mimetype?: string;
  extname?: string;
  url?: string;
  storageId?: number;
  size?: number;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
};

type DocumentParseResultLike = {
  handled: boolean;
  text: string;
};

type DocumentParseOptionsLike = {
  useCase?: 'chat' | 'file-search' | 'api';
  maxBytes?: number;
};

type DocumentParseService = {
  parseAttachment(
    ctx: Context,
    attachment: AttachmentLike,
    options?: DocumentParseOptionsLike,
  ): Promise<DocumentParseResultLike>;
  parseBuffer(
    ctx: Context,
    buffer: Buffer,
    attachment: AttachmentLike,
    options?: DocumentParseOptionsLike,
  ): Promise<DocumentParseResultLike>;
};

type DocumentParserPlugin = {
  documentParseService?: DocumentParseService;
};

type ExternalStorageFileStatLike = {
  name?: string;
  path?: string;
  type?: 'file' | 'directory';
  size?: number;
  modifiedAt?: number;
  mimetype?: string;
};

type ExternalStorageGetStreamResult = {
  stream: NodeJS.ReadableStream;
  contentType?: string;
  size?: number;
  contentRange?: string;
};

type ExternalStorageAdapterLike = {
  stat?: (remotePath: string) => Promise<ExternalStorageFileStatLike>;
  getStream: (remotePath: string) => Promise<ExternalStorageGetStreamResult | NodeJS.ReadableStream>;
};

type ExternalStorageManagerPluginLike = {
  resolveDirectoryAdapter?: (directory: { get(key: string): unknown }) => Promise<ExternalStorageAdapterLike>;
};

type ExtStorageTarget = {
  directoryId: string;
  path: string;
  filename?: string;
  mimetype?: string;
  extname?: string;
};

export class PluginFilePreviewAuthServer extends Plugin {
  private cache: any;

  async beforeLoad() {
    await this.db.import({ directory: path.resolve(__dirname, 'collections') });
  }

  async install() {
    await this.syncOcrResultCollection();
  }

  async load() {
    this.cache = await this.app.cacheManager.createCache({ name: 'file-preview-auth' });
    this.registerAIWorkContext();
    this.registerDownloadApi();

    this.app.on('afterStart', async () => {
      await this.disableBuiltinOfficePreviewer();
    });
  }

  async afterEnable() {
    await this.disableBuiltinOfficePreviewer();
  }

  private async syncOcrResultCollection() {
    const collection = this.db.getCollection('attachmentOcrResults');
    if (collection) {
      await collection.sync();
    }
  }

  /**
   * Disable NocoBase's built-in Office previewer after plugins have loaded.
   * This keeps this authenticated previewer as the active Office handler without causing a restart loop.
   */
  private async disableBuiltinOfficePreviewer() {
    try {
      const pluginRepo = this.db.getRepository('applicationPlugins');
      if (!pluginRepo) return;

      for (const name of OFFICE_PREVIEWER_PLUGIN_NAMES) {
        const record = await pluginRepo.findOne({ filter: { name } });
        if (record && record.get('enabled')) {
          await pluginRepo.update({
            filter: { name },
            values: { enabled: false },
          });
          this.log.info(`[FilePreviewAuth] Disabled built-in plugin "${name}" to avoid previewer conflicts.`);
        }
      }
    } catch (err: any) {
      this.log.debug(`[FilePreviewAuth] Could not check file-previewer-office status: ${err?.message || err}`);
    }
  }

  private registerDownloadApi() {
    this.app.resourcer.define({
      name: 'filePreviewAuth',
      actions: {
        getContent: async (ctx: any, next: any) => {
          this.assertAuthenticated(ctx);

          const uploaded = await this.consumeUploadedParseFile(ctx);
          const params = ctx.action.params || {};
          const values = params.values || {};
          // NocoBase strips non-standard query parameters from ctx.action.params, so check request query and body too.
          const reqQuery = ctx.request.query || {};
          const reqBody = ctx.request.body || {};

          const fileInput =
            uploaded?.attachment || values.file || params.file || reqQuery.file || reqBody.file || params;
          let attachment: any;
          let cacheKey: string;
          let text: string | null | undefined;

          if (uploaded) {
            attachment = uploaded.attachment;
            cacheKey = `document_parser_uploaded_text:${uploaded.cacheKey}`;
            text = await this.cache.get(cacheKey);
            if (text == null) {
              text = await this.extractUploadedFileText(ctx, uploaded.buffer, attachment);
              await this.cache.set(cacheKey, text, 86400000);
            }
          } else {
            const extTarget = extractExtStorageTarget(fileInput);
            if (extTarget) {
              const resolvedExt = await this.extractExtStorageText(ctx, extTarget);
              attachment = resolvedExt.attachment;
              text = resolvedExt.text;
            } else {
              attachment = await this.resolveAttachment(ctx, fileInput);
              await this.assertCanAccessAttachment(ctx, attachment);
              text = await this.getCachedAttachmentText(ctx, attachment);
            }
          }

          const rawText = text || '';
          ctx.body = {
            filename: getAttachmentDisplayName(attachment),
            mimetype: getAttachmentValue(attachment, 'mimetype') || '',
            rawText,
            content: this.formatAttachmentWorkContext(attachment, rawText),
          };

          await next();
        },

        download: async (ctx: any, next: any) => {
          this.assertAuthenticated(ctx);

          const params = ctx.action.params || {};
          const values = params.values || {};
          const reqQuery = ctx.request.query || {};
          const reqBody = ctx.request.body || {};

          let fileInput = values.file || params.file || reqQuery.file || reqBody.file || {};
          if (typeof fileInput === 'string') {
            try {
              fileInput = JSON.parse(fileInput);
            } catch {
              fileInput = { url: fileInput };
            }
          }

          const rawUrl =
            values.url ||
            params.url ||
            reqQuery.url ||
            reqBody.url ||
            fileInput.url ||
            fileInput.preview ||
            fileInput.path;
          const requestedId = values.id || params.id || reqQuery.id || reqBody.id || fileInput.id || fileInput.uid;
          const extTarget = extractExtStorageTarget(
            {
              ...fileInput,
              directoryId:
                values.directoryId ??
                params.directoryId ??
                reqQuery.directoryId ??
                reqBody.directoryId ??
                fileInput.directoryId,
              path: values.path ?? params.path ?? reqQuery.path ?? reqBody.path ?? fileInput.path,
              filename:
                values.filename || params.filename || reqQuery.filename || reqBody.filename || fileInput.filename,
              mimetype:
                values.mimetype || params.mimetype || reqQuery.mimetype || reqBody.mimetype || fileInput.mimetype,
            },
            rawUrl,
          );

          if (extTarget && !requestedId) {
            const resolvedExt = await this.resolveExtStorageEntry(ctx, extTarget);
            try {
              const streamResult = unwrapExtStorageStreamResult(
                await resolvedExt.adapter.getStream(resolvedExt.remotePath),
              );
              ctx.set('Cache-Control', 'private, no-store');
              ctx.set('X-Content-Type-Options', 'nosniff');
              ctx.type = String(
                normalizeMimeTypeValue(streamResult.contentType) ||
                  resolvedExt.attachment.mimetype ||
                  'application/octet-stream',
              );
              ctx.attachment(getSafeDocumentDownloadName(resolvedExt.attachment));
              ctx.body = streamResult.stream;
            } catch (err: unknown) {
              const message = err instanceof Error ? err.message : String(err);
              if (isExtStorageNotFoundError(err)) {
                ctx.throw(404, 'File not found');
              }
              ctx.throw(500, `Failed to fetch the file from external storage: ${message}`);
            }
            await next();
            return;
          }

          if (!rawUrl && !requestedId) {
            ctx.throw(400, 'url or id is required');
          }

          let url = rawUrl || '';
          if (rawUrl) {
            try {
              url = decodeURIComponent(rawUrl);
            } catch {
              // ignore malformed encoding
            }
          }

          const streamUrlParams = getAttachmentStreamParams(url);
          const collection =
            values.collection ||
            values.collectionName ||
            params.collection ||
            params.collectionName ||
            reqQuery.collection ||
            reqQuery.collectionName ||
            reqBody.collection ||
            reqBody.collectionName ||
            fileInput.collectionName ||
            streamUrlParams.collection;

          if (collection && !this.isAllowedFileCollection(collection, ctx.db || this.db)) {
            ctx.throw(400, `Invalid file collection: ${collection}`);
          }

          const storageIdInput =
            values.storageId || params.storageId || reqQuery.storageId || reqBody.storageId || fileInput.storageId;
          let storageId = storageIdInput;

          const fileManager = (this.pm.get('@nocobase/plugin-file-manager') || this.pm.get('file-manager')) as any;
          if (!fileManager) {
            ctx.throw(500, 'File manager plugin not found');
          }

          let filterByTk: string | null = streamUrlParams.filterByTk || null;
          try {
            const parsedUrl = new URL(url, 'http://local');
            filterByTk = filterByTk || parsedUrl.searchParams.get('filterByTk');
            if (!storageId) {
              storageId = parsedUrl.searchParams.get('storageId') || parsedUrl.searchParams.get('storage_id');
            }
          } catch {
            // ignore
          }

          let attachment = null;
          let attachmentCollection = collection;
          // Prioritize aiFiles since chat attachments are mostly stored in aiFiles.
          const collectionsToTry = Array.from(new Set([collection, 'aiFiles', 'attachments'].filter(Boolean))).filter(
            (name) => this.isAllowedFileCollection(name),
          );

          this.log.debug(
            `[FilePreviewAuth] Download input ${safeDebugJson({
              requestedId: toDebugValue(requestedId),
              collection,
              hasRawUrl: Boolean(rawUrl),
              urlPath: getDebugUrlPath(url),
              filterByTk: toDebugValue(filterByTk),
              storageIdInput: toDebugValue(storageIdInput),
              parsedStorageId: toDebugValue(storageId),
              fileInputKeys: getObjectKeys(fileInput),
              storageCache: summarizeStorageCache(fileManager.storagesCache),
            })}`,
          );

          if (requestedId || fileInput?.id || fileInput?.uid) {
            try {
              attachment = await this.resolveAttachment(ctx, {
                ...fileInput,
                id: requestedId || fileInput.id,
                uid: fileInput.uid,
                url,
                preview: fileInput.preview,
                path: fileInput.path,
                storageId,
                collectionName: collection,
                filename:
                  values.filename || params.filename || reqQuery.filename || reqBody.filename || fileInput.filename,
                mimetype:
                  values.mimetype || params.mimetype || reqQuery.mimetype || reqBody.mimetype || fileInput.mimetype,
              });
              attachmentCollection =
                attachment?.constructor?.collection?.name ||
                collection ||
                fileInput.collectionName ||
                attachmentCollection;
            } catch {
              attachment = null;
            }
          }

          if (!attachment && url) {
            try {
              attachment = await this.resolveAttachment(ctx, {
                ...fileInput,
                url,
                preview: fileInput.preview,
                path: fileInput.path,
                storageId,
                collectionName: collection,
                filename:
                  values.filename || params.filename || reqQuery.filename || reqBody.filename || fileInput.filename,
                mimetype:
                  values.mimetype || params.mimetype || reqQuery.mimetype || reqBody.mimetype || fileInput.mimetype,
              });
              attachmentCollection =
                attachment?.constructor?.collection?.name ||
                collection ||
                fileInput.collectionName ||
                attachmentCollection;
            } catch {
              attachment = null;
            }
          }

          if (!attachment) {
            for (const colName of collectionsToTry) {
              const repo = this.db.getRepository(colName);
              if (repo) {
                if (filterByTk) {
                  attachment = await repo.findOne({ filterByTk });
                }
                if (!attachment && requestedId) {
                  attachment = await repo.findOne({ filterByTk: requestedId });
                }
                if (!attachment && url) {
                  attachment = await repo.findOne({ filter: { url } });
                }
                if (attachment) {
                  attachmentCollection = colName;
                  break;
                }
              }
            }
          }

          if (!attachment) {
            ctx.throw(404, 'Attachment not found for this URL');
          }

          this.log.debug(
            `[FilePreviewAuth] Attachment resolved ${safeDebugJson({
              ...summarizeAttachmentForLog(attachment, attachmentCollection),
              requestedCollection: collection,
            })}`,
          );

          await this.assertCanAccessAttachment(ctx, attachment, attachmentCollection);

          let attachmentObj: any;
          let storageModel: any;
          try {
            attachmentObj = await this.prepareAttachmentForFileManager(attachment, fileManager, attachmentCollection);

            storageModel = getStorageFromCache(fileManager.storagesCache, attachmentObj.storageId);
            this.log.debug(
              `[FilePreviewAuth] Attachment prepared for stream ${safeDebugJson({
                ...summarizeAttachmentForLog(attachmentObj, attachmentCollection),
                storageModel: summarizeStorageForLog(storageModel),
                storageCache: summarizeStorageCache(fileManager.storagesCache),
              })}`,
            );
            const { stream, contentType } = await fileManager.getFileStream(attachmentObj);
            ctx.set('Cache-Control', 'private, no-store');
            ctx.set('X-Content-Type-Options', 'nosniff');
            ctx.type = contentType || attachmentObj.mimetype || 'application/octet-stream';
            ctx.attachment(getSafeDocumentDownloadName(attachmentObj));
            ctx.body = stream;
          } catch (err: any) {
            this.log.error(
              `[FilePreviewAuth] Error fetching stream ${safeDebugJson({
                urlPath: getDebugUrlPath(url),
                message: err?.message || String(err),
                attachment: summarizeAttachmentForLog(attachmentObj || attachment, attachmentCollection),
                storage: summarizeStorageForLog(storageModel),
              })}`,
            );
            ctx.throw(500, `Failed to fetch the file from storage: ${err.message}`);
          }

          await next();
        },

        streamDocument: async (ctx: any, next: any) => {
          this.assertAuthenticated(ctx);

          const params = ctx.action.params || {};
          const values = params.values || {};
          const reqQuery = ctx.request.query || {};
          const reqBody = ctx.request.body || {};

          const rawCollection = values.collection ?? params.collection ?? reqQuery.collection ?? reqBody.collection;
          const collection = typeof rawCollection === 'string' ? rawCollection.trim() : '';
          const targetDb = ctx.db || this.db;
          if (
            !collection ||
            (!STREAM_DOCUMENT_COLLECTIONS.has(collection) && !this.isAllowedFileCollection(collection, targetDb))
          ) {
            ctx.throw(400, `Unsupported document collection: ${collection || 'missing'}`);
          }

          const rawId = values.id ?? params.id ?? reqQuery.id ?? reqBody.id;
          const id = rawId === undefined || rawId === null ? '' : String(rawId).trim();
          if (!id || !isLikelyRecordId(id)) {
            ctx.throw(400, 'Document id is required');
          }

          if (!targetDb?.getCollection?.(collection)) {
            ctx.throw(404, 'Document not found');
          }

          const repo = targetDb.getRepository(collection);
          if (!repo) {
            ctx.throw(404, 'Document not found');
          }

          const record = await repo.findOne({ filterByTk: id });
          if (!record) {
            ctx.throw(404, 'Document not found');
          }

          await this.assertCanAccessAttachment(ctx, record, collection);

          const fileManager = (this.pm.get('@nocobase/plugin-file-manager') || this.pm.get('file-manager')) as any;
          if (!fileManager?.getFileStream) {
            ctx.throw(500, 'File manager plugin not found');
          }

          let attachmentObj: any;
          let storageModel: any;
          try {
            attachmentObj = await this.prepareAttachmentForFileManager(record, fileManager, collection);
            storageModel = getStorageFromCache(fileManager.storagesCache, attachmentObj.storageId);
            const { stream, contentType } = await fileManager.getFileStream(attachmentObj);
            ctx.set('Cache-Control', 'private, no-store');
            ctx.set('X-Content-Type-Options', 'nosniff');
            ctx.type = contentType || attachmentObj.mimetype || 'application/octet-stream';
            ctx.attachment(getSafeDocumentDownloadName(attachmentObj));
            ctx.body = stream;
          } catch (err: any) {
            this.log.error(
              `[FilePreviewAuth] Error streaming document ${safeDebugJson({
                collection,
                id: toDebugValue(id),
                message: err?.message || String(err),
                attachment: summarizeAttachmentForLog(attachmentObj || record, collection),
                storage: summarizeStorageForLog(storageModel),
              })}`,
            );
            ctx.throw(500, `Failed to fetch the file from storage: ${err?.message || 'unknown error'}`);
          }

          await next();
        },

        runOcr: async (ctx: any, next: any) => {
          const params = ctx.action.params || {};
          const reqBody = ctx.request.body || {};
          const values = params.values || {};
          const rawAttachmentId = values.attachmentId || reqBody.attachmentId;

          if (!rawAttachmentId) {
            ctx.throw(400, 'attachmentId is required');
          }
          const attachmentId = normalizeOcrAttachmentId(rawAttachmentId);
          if (!attachmentId) {
            ctx.throw(400, 'attachmentId must be a numeric attachment record id');
          }

          this.assertAuthenticated(ctx);

          const repo = ctx.db.getRepository('attachments');
          const attachment = await repo.findOne({ filterByTk: attachmentId });
          if (!attachment) {
            ctx.throw(404, 'Attachment not found');
          }

          await this.assertCanAccessAttachment(ctx, attachment);

          const workflow = this.pm.get('plugin-workflow-file-ocr') as unknown as
            | { request(attachmentId: string | number): Promise<void> }
            | undefined;
          if (!workflow?.request) {
            ctx.throw(503, ctx.t('Enable File OCR Workflows to run OCR.', { ns: 'plugin-file-preview-auth' }));
          }
          await workflow.request(attachmentId);
          const ocrRecord = await this.getOcrResultByAttachmentId(attachmentId);

          ctx.body = {
            ok: true,
            data: this.serializeOcrResult(ocrRecord, attachmentId),
          };
          await next();
        },
        getOcrStatus: async (ctx: any, next: any) => {
          const params = ctx.action.params || {};
          const reqQuery = ctx.request.query || {};
          const reqBody = ctx.request.body || {};
          const values = params.values || {};
          const rawAttachmentId =
            values.attachmentId || params.attachmentId || reqQuery.attachmentId || reqBody.attachmentId;

          if (!rawAttachmentId) {
            ctx.throw(400, 'attachmentId is required');
          }
          const attachmentId = normalizeOcrAttachmentId(rawAttachmentId);
          if (!attachmentId) {
            ctx.throw(400, 'attachmentId must be a numeric attachment record id');
          }

          this.assertAuthenticated(ctx);

          const repo = ctx.db.getRepository('attachments');
          const attachment = await repo.findOne({ filterByTk: attachmentId });
          if (!attachment) {
            ctx.throw(404, 'Attachment not found');
          }

          await this.assertCanAccessAttachment(ctx, attachment);

          const ocrRecord = await this.getOcrResultByAttachmentId(attachmentId);
          ctx.body = {
            data: this.serializeOcrResult(ocrRecord, attachmentId),
          };
          await next();
        },
      },
    });
    this.app.acl.allow(
      'filePreviewAuth',
      ['download', 'streamDocument', 'getContent', 'runOcr', 'getOcrStatus'],
      'loggedIn',
    );
    this.log.info('[FilePreviewAuth] Registered /api/filePreviewAuth:download, streamDocument & runOcr endpoints');
  }

  private async getOcrResultByAttachmentId(attachmentId: number | string) {
    const repo = this.db.getRepository('attachmentOcrResults');
    if (!repo) {
      return null;
    }

    return repo.findOne({
      filter: {
        attachmentId,
      },
      appends: ['attachment'],
    });
  }

  private serializeOcrResult(record: any, attachmentId: number | string) {
    if (!record) {
      return {
        attachmentId,
        status: 'no-ocr',
        data: null,
        error: null,
      };
    }

    const json = typeof record.toJSON === 'function' ? record.toJSON() : record;
    return {
      id: json.id,
      attachmentId: json.attachmentId ?? attachmentId,
      status: json.status || 'no-ocr',
      data: json.data || null,
      error: json.error || null,
    };
  }

  private registerAIWorkContext() {
    let aiPlugin: any;
    try {
      aiPlugin = this.pm.get('ai') || this.pm.get('@nocobase/plugin-ai');
    } catch {
      aiPlugin = null;
    }
    if (!aiPlugin?.workContextHandler?.registerStrategy) {
      this.log.debug('[FilePreviewAuth] plugin-ai not found - file preview AI context skipped');
      return;
    }

    try {
      aiPlugin.workContextHandler.registerStrategy(FILE_PREVIEW_WORK_CONTEXT_TYPE, {
        resolve: async (ctx: any, contextItem: any) => {
          this.assertAuthenticated(ctx);
          const file = contextItem?.content?.file || contextItem?.content || contextItem;
          const extTarget = extractExtStorageTarget(file);
          if (extTarget) {
            const { attachment, text } = await this.extractExtStorageText(ctx, extTarget);
            return this.formatAttachmentWorkContext(attachment, text);
          }
          const attachment = await this.resolveAttachment(ctx, file);
          await this.assertCanAccessAttachment(ctx, attachment);
          const text = await this.getCachedAttachmentText(ctx, attachment);
          return this.formatAttachmentWorkContext(attachment, text);
        },
      });
      this.log.info('[FilePreviewAuth] AI file-preview work context registered');
    } catch (err) {
      this.log.warn(`[FilePreviewAuth] AI file-preview work context registration skipped: ${err}`);
    }
  }

  private isAllowedFileCollection(collectionName?: string, db: any = this.db): boolean {
    if (!collectionName) {
      return false;
    }
    if (collectionName === 'attachments' || collectionName === 'aiFiles') {
      return true;
    }
    const collection = db?.getCollection?.(collectionName);
    return Boolean(collection?.options?.template === 'file');
  }

  private async resolveAttachment(ctx: any, input: any) {
    const file = input?.file || input || {};
    const streamParams = getAttachmentStreamParams(file.url || file.preview || file.path);
    const requestedCollections = [streamParams.collection, file.collectionName].filter(Boolean);
    for (const requested of requestedCollections) {
      if (!this.isAllowedFileCollection(requested, ctx.db)) {
        ctx.throw(400, `Invalid file collection: ${requested}`);
      }
    }
    const collectionNames = Array.from(
      new Set([...requestedCollections, 'attachments', 'aiFiles'].filter(Boolean)),
    ).filter((name) => this.isAllowedFileCollection(name, ctx.db));

    const ids = [file.id, file.uid, streamParams.filterByTk].filter((value) => isLikelyRecordId(value));
    for (const collectionName of collectionNames) {
      if (!ctx.db.getCollection(collectionName)) continue;
      const repo = ctx.db.getRepository(collectionName);
      for (const id of ids) {
        const record = (await repo.findOne({ filterByTk: id })) || (await repo.findOne({ filter: { id } }));
        if (record) return record;
      }
    }

    const urlCandidates = getUrlCandidates(file.url || file.preview || file.path);
    for (const collectionName of collectionNames) {
      if (!ctx.db.getCollection(collectionName)) continue;
      const repo = ctx.db.getRepository(collectionName);
      for (const url of urlCandidates) {
        const record = await repo.findOne({ filter: { url } });
        if (record) return record;
      }
    }

    // Try finding by filename since dynamic virtual url columns may not be searchable in DB.
    for (const collectionName of collectionNames) {
      if (!ctx.db.getCollection(collectionName)) continue;
      const repo = ctx.db.getRepository(collectionName);
      for (const urlCandidate of urlCandidates) {
        const cleanUrl = urlCandidate.split('?')[0];
        const filename = path.basename(cleanUrl);
        if (filename && filename !== 'file' && filename.includes('.')) {
          const filter: any = { filename };
          if (file.storageId) {
            filter.storageId = file.storageId;
          }
          const record = await repo.findOne({ filter });
          if (record) return record;
        }
      }
    }

    ctx.throw(404, 'Attachment not found for this preview file');
  }

  private getParentCollections(fileCollectionName: string) {
    type ParentRelationDescriptor =
      | {
          kind: 'belongsToMany';
          collectionName: string;
          throughTable: string;
          otherKey: string;
          foreignKey: string;
          legacyLowerForeignKey?: string;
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
          associations?: Record<string, { foreignKey?: string; otherKey?: string; sourceKey?: string }>;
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
            parents.push({ kind: 'belongsTo', collectionName: collection.name, foreignKey: fk });
          }
        } else if (field.type === 'hasOne' || field.type === 'hasMany') {
          const fk =
            (typeof options.foreignKey === 'string' && options.foreignKey) || assoc?.foreignKey || camelModelFk;
          const sourceKey =
            (typeof options.sourceKey === 'string' && options.sourceKey) || assoc?.sourceKey || primaryKey;
          if (fk) {
            parents.push({ kind: 'hasOneOrMany', collectionName: collection.name, foreignKey: fk, sourceKey });
          }
        } else if (field.type === 'belongsToArray') {
          const fk = (typeof options.foreignKey === 'string' && options.foreignKey) || field.name || '';
          if (fk) {
            parents.push({ kind: 'belongsToArray', collectionName: collection.name, foreignKey: fk });
          }
        }
      }
    }

    return parents;
  }

  private async checkParentCollectionAccess(
    attachmentId: number | string,
    fileCollectionName: string,
    currentRoles: string[],
    ctx?: any,
    attachmentRecord?: unknown,
  ): Promise<boolean> {
    const parents = this.getParentCollections(fileCollectionName) as Array<{
      kind?: 'belongsToMany' | 'belongsTo' | 'hasOneOrMany' | 'belongsToArray';
      collectionName: string;
      throughTable?: string;
      otherKey?: string;
      foreignKey?: string;
      legacyLowerForeignKey?: string;
      sourceKey?: string;
    }>;
    let hasAnyParentLink = false;

    for (const parent of parents) {
      try {
        if (!ctx) {
          continue;
        }
        const kind = parent.kind || 'belongsToMany';

        if (kind === 'belongsToMany') {
          if (!parent.throughTable || !parent.otherKey || !parent.foreignKey) {
            continue;
          }
          const throughCollection = this.db.getCollection(parent.throughTable);
          if (!throughCollection?.repository) {
            continue;
          }
          const links = await throughCollection.repository.find({
            filter: { [parent.otherKey]: attachmentId },
          });
          if (links.length === 0) {
            continue;
          }
          hasAnyParentLink = true;

          const canView = this.app.acl.can({
            roles: currentRoles,
            resource: parent.collectionName,
            action: 'view',
          });
          if (!canView) {
            continue;
          }

          const fkName = parent.foreignKey;
          const legacyFkName = parent.legacyLowerForeignKey;
          const parentIds = links
            .map(
              (link: { get?: (key: string) => unknown } & Record<string, unknown>) =>
                link.get?.(fkName) ??
                link[fkName] ??
                (legacyFkName ? link.get?.(legacyFkName) ?? link[legacyFkName] : undefined),
            )
            .filter((value: unknown) => value !== undefined && value !== null && value !== '');
          if (parentIds.length > 0) {
            const parentCollection = this.db.getCollection(parent.collectionName);
            const pk = parentCollection?.model?.primaryKeyAttribute || 'id';
            const { mergedParams } = await this.app.acl.resolveActionParams(ctx, {
              resourceName: parent.collectionName,
              actionName: 'view',
              params: {
                filter: { [pk]: { $in: parentIds } },
              },
            });
            const count = await parentCollection.repository.count({
              ...mergedParams,
              context: ctx,
            });
            if (count > 0) return true;
          }
        } else if (kind === 'belongsTo' && parent.foreignKey) {
          const parentCollection = this.db.getCollection(parent.collectionName);
          if (!parentCollection?.repository) continue;

          const baseFilter = { [parent.foreignKey]: attachmentId };
          const totalCount = await parentCollection.repository.count({ filter: baseFilter });
          if (totalCount === 0) continue;
          hasAnyParentLink = true;

          const canView = this.app.acl.can({
            roles: currentRoles,
            resource: parent.collectionName,
            action: 'view',
          });
          if (!canView) continue;

          const { mergedParams } = await this.app.acl.resolveActionParams(ctx, {
            resourceName: parent.collectionName,
            actionName: 'view',
            params: { filter: baseFilter },
          });
          const count = await parentCollection.repository.count({ ...mergedParams, context: ctx });
          if (count > 0) return true;
        } else if (kind === 'hasOneOrMany' && parent.foreignKey) {
          const resolvedRecord =
            attachmentRecord ??
            (await this.db.getRepository?.(fileCollectionName)?.findOne?.({ filterByTk: attachmentId }));
          const parentId = getAttachmentValue(resolvedRecord, parent.foreignKey);
          if (parentId === undefined || parentId === null || parentId === '') continue;
          hasAnyParentLink = true;

          const canView = this.app.acl.can({
            roles: currentRoles,
            resource: parent.collectionName,
            action: 'view',
          });
          if (!canView) continue;

          const parentCollection = this.db.getCollection(parent.collectionName);
          if (!parentCollection?.repository) continue;
          const sourceKey = parent.sourceKey || parentCollection.model?.primaryKeyAttribute || 'id';
          const { mergedParams } = await this.app.acl.resolveActionParams(ctx, {
            resourceName: parent.collectionName,
            actionName: 'view',
            params: { filter: { [sourceKey]: parentId } },
          });
          const count = await parentCollection.repository.count({ ...mergedParams, context: ctx });
          if (count > 0) return true;
        } else if (kind === 'belongsToArray' && parent.foreignKey) {
          const parentCollection = this.db.getCollection(parent.collectionName);
          if (!parentCollection?.repository) continue;

          const arrayFilter = { [parent.foreignKey]: { $anyOf: [attachmentId] } };
          const totalCount = await parentCollection.repository.count({ filter: arrayFilter });
          if (totalCount === 0) continue;
          hasAnyParentLink = true;

          const canView = this.app.acl.can({
            roles: currentRoles,
            resource: parent.collectionName,
            action: 'view',
          });
          if (!canView) continue;

          const { mergedParams } = await this.app.acl.resolveActionParams(ctx, {
            resourceName: parent.collectionName,
            actionName: 'view',
            params: { filter: arrayFilter },
          });
          const count = await parentCollection.repository.count({ ...mergedParams, context: ctx });
          if (count > 0) return true;
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.log?.warn?.(`[FilePreviewAuth] Failed to query parent collection "${parent.collectionName}":`, msg);
      }
    }

    if (parents.length === 0 || !hasAnyParentLink) {
      const canView = this.app.acl.can({
        roles: currentRoles,
        resource: fileCollectionName,
        action: 'view',
      });
      if (!canView || !ctx) return false;
      const { mergedParams } = await this.app.acl.resolveActionParams(ctx, {
        resourceName: fileCollectionName,
        actionName: 'view',
        params: { filterByTk: attachmentId },
      });
      const attachment = await this.db.getRepository(fileCollectionName).findOne({
        ...mergedParams,
        context: ctx,
      });
      return Boolean(attachment);
    }

    return false;
  }

  private async assertCanAccessAttachment(ctx: any, attachment: any, explicitCollectionName?: string) {
    const currentUser = this.assertAuthenticated(ctx);

    const createdById = getAttachmentValue(attachment, 'createdById');
    const currentRoles =
      Array.isArray(ctx.state.currentRoles) && ctx.state.currentRoles.length > 0
        ? ctx.state.currentRoles
        : ctx.state.currentRole
          ? [ctx.state.currentRole]
          : [];
    const userRoles = currentUser.roles || [];
    const isOwner = createdById != null && String(createdById) === String(currentUser.id);
    const isAdmin =
      currentRoles.includes('root') ||
      currentRoles.includes('admin') ||
      userRoles.some(
        (role: any) => role === 'root' || role === 'admin' || role?.name === 'root' || role?.name === 'admin',
      );

    if (isOwner || isAdmin) {
      return;
    }

    // Delegate to parent collection ACL checks
    const attachmentId = getAttachmentValue(attachment, 'id');
    if (!attachmentId) {
      ctx.throw(403, 'Permission denied: virtual attachment cannot be accessed');
    }

    const collectionName =
      explicitCollectionName ||
      attachment.constructor?.collection?.name ||
      getAttachmentValue(attachment, 'collectionName') ||
      'attachments';
    const hasParentAccess = await this.checkParentCollectionAccess(
      attachmentId,
      collectionName,
      currentRoles,
      ctx,
      attachment,
    );
    if (!hasParentAccess) {
      ctx.throw(403, 'Permission denied: you do not have permission to access this attachment');
    }
  }

  private assertAuthenticated(ctx: any) {
    const currentUser = ctx.state.currentUser;
    if (!currentUser) {
      ctx.throw(401, 'Unauthorized');
    }
    return currentUser;
  }

  private async consumeUploadedParseFile(
    ctx: any,
  ): Promise<{ buffer: Buffer; attachment: any; cacheKey: string } | null> {
    if (!ctx.request?.is?.('multipart/*')) {
      return null;
    }

    const upload = (multer as any)({
      dest: os.tmpdir(),
      limits: { fileSize: MAX_RAW_PARSE_UPLOAD_BYTES },
    }).single('file');

    try {
      await upload(ctx, () => {});
    } catch (err: any) {
      ctx.throw(400, err?.message || 'Upload parsing error');
    }

    const file = ctx.file || ctx.request?.file;
    if (!file?.path) {
      ctx.throw(400, 'file is required');
    }

    let buffer: Buffer;
    try {
      buffer = await readFile(file.path);
    } finally {
      unlink(file.path).catch(() => {});
    }

    const body = ctx.request.body || {};
    let attachment: any = {};
    if (body.attachment) {
      try {
        attachment = JSON.parse(body.attachment);
      } catch {
        attachment = {};
      }
    }

    attachment = {
      ...attachment,
      filename: attachment.filename || file.originalname,
      name: attachment.name || attachment.filename || file.originalname,
      mimetype: attachment.mimetype || file.mimetype,
      size: attachment.size || file.size,
    };

    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

    return {
      buffer,
      attachment,
      cacheKey: [
        contentHash,
        attachment.extname || path.extname(file.originalname || attachment.filename || ''),
        buffer.length,
      ].join(':'),
    };
  }

  private async extractUploadedFileText(ctx: Context, buffer: Buffer, attachment: AttachmentLike): Promise<string> {
    const service = this.getDocumentParseService();
    if (service) {
      try {
        const result = await service.parseBuffer(ctx, buffer, attachment, { useCase: 'api' });
        if (result.handled && result.text.trim()) {
          return result.text;
        }
      } catch (err) {
        this.log.warn(`[FilePreviewAuth] Document Parser failed for uploaded file: ${err}`);
      }
    } else {
      this.log.warn(
        '[FilePreviewAuth] Document Parser is not available; uploaded raw text parsing fallback will be used',
      );
    }

    if (isPlainTextAttachment(attachment)) {
      return buffer.toString('utf-8');
    }

    return '';
  }

  private getDocumentParseService(): DocumentParseService | null {
    for (const name of ['plugin-document-parser', '@nocobase/plugin-document-parser']) {
      try {
        const plugin = this.pm.get(name) as DocumentParserPlugin | undefined;
        if (plugin?.documentParseService) {
          return plugin.documentParseService;
        }
      } catch {
        // Try the next known plugin name.
      }
    }
    return null;
  }

  private async extractAttachmentText(ctx: Context, attachment: AttachmentLike): Promise<string> {
    const service = this.getDocumentParseService();
    if (service) {
      try {
        const result = await service.parseAttachment(ctx, attachment, { useCase: 'api' });
        if (result.handled && result.text.trim()) {
          return result.text;
        }
      } catch (err) {
        this.log.warn(`[FilePreviewAuth] Document Parser failed: ${err}`);
      }
    } else {
      this.log.warn(
        '[FilePreviewAuth] Document Parser is not available; attachment text parsing fallback will be used',
      );
    }

    if (isPlainTextAttachment(attachment)) {
      return await this.readAttachmentAsText(attachment);
    }

    return '';
  }

  private async getCachedAttachmentText(ctx: Context, attachment: any): Promise<string> {
    const attachmentCollection =
      attachment?.constructor?.collection?.name || getAttachmentValue(attachment, 'collectionName') || 'attachments';
    const attachmentKey =
      getAttachmentValue(attachment, 'id') ||
      getAttachmentValue(attachment, 'key') ||
      getAttachmentValue(attachment, 'url') ||
      getAttachmentValue(attachment, 'path');
    const updatedMarker = String(
      getAttachmentValue(attachment, 'updatedAt') ?? getAttachmentValue(attachment, 'size') ?? '',
    );
    const cacheKey = updatedMarker
      ? `document_parser_parsed_text:${attachmentCollection}:${attachmentKey}:${updatedMarker}`
      : `document_parser_parsed_text:${attachmentCollection}:${attachmentKey}`;
    const cached = await this.cache?.get?.(cacheKey);
    if (cached != null) {
      return String(cached);
    }
    const text = await this.extractAttachmentText(ctx, attachment);
    // Cache the extracted text for 1 day (86400000 ms), including empty results to avoid repeated parse loops.
    await this.cache?.set?.(cacheKey, text, 86400000);
    return text;
  }

  private async readAttachmentAsText(attachment: any): Promise<string> {
    const fileManager = (this.pm.get('@nocobase/plugin-file-manager') || this.pm.get('file-manager')) as any;
    if (!fileManager?.getFileStream) {
      return '';
    }
    const attachmentObj = await this.prepareAttachmentForFileManager(attachment, fileManager);

    const { stream } = await fileManager.getFileStream(attachmentObj);
    const buffer = await readStreamBounded(stream, MAX_RAW_PARSE_UPLOAD_BYTES, () => {
      throw Object.assign(new Error('File exceeds maximum parseable size'), { status: 413 });
    });
    return buffer.toString('utf-8');
  }

  private async prepareAttachmentForFileManager(attachment: any, fileManager: any, recordCollection?: any) {
    const attachmentObj = typeof attachment.toJSON === 'function' ? attachment.toJSON() : { ...attachment };
    const collection = this.resolveCollection(
      recordCollection || attachmentObj.collectionName || attachment.collectionName,
    );
    const storageId = await this.resolveStorageId(attachment, attachmentObj, fileManager, collection);
    if (!isMissingFileValue(storageId)) {
      attachmentObj.storageId = storageId;
    }

    this.copyFileFieldsFromRecord(attachment, attachmentObj);
    await this.ensureFileFields(attachment, attachmentObj, collection);
    this.copyFileFieldsFromRecord(attachment, attachmentObj);

    // Extract filename and path relative to storage.baseUrl if they are missing/invalid in the attachment object.
    // Internal stream URLs are route URLs, not storage object keys.
    if (attachmentObj.storageId && attachmentObj.url && !isInternalStreamUrl(attachmentObj.url)) {
      const storageModel = getStorageFromCache(fileManager.storagesCache, attachmentObj.storageId);
      if (storageModel) {
        const baseUrl = storageModel.baseUrl || '';
        let relativeUrl = attachmentObj.url.split('?')[0];
        if (baseUrl && relativeUrl.includes(baseUrl)) {
          relativeUrl = relativeUrl.substring(relativeUrl.indexOf(baseUrl) + baseUrl.length);
        }
        relativeUrl = relativeUrl.replace(/^\/|\/$/g, '');
        if (relativeUrl) {
          const parts = relativeUrl.split('/');
          const filename = parts.pop();
          const filePath = parts.join('/');
          if (filename && (!attachmentObj.filename || attachmentObj.filename === 'file')) {
            attachmentObj.filename = filename;
          }
          if (filePath && !attachmentObj.path) {
            attachmentObj.path = filePath;
          }
        }
      }
    }

    return attachmentObj;
  }

  private resolveCollection(recordCollection: any) {
    if (!recordCollection) {
      return undefined;
    }
    if (typeof recordCollection === 'string') {
      return this.db.getCollection(recordCollection);
    }
    return recordCollection;
  }

  private async resolveStorageId(record: any, recordObj: any, fileManager: any, recordCollection?: any) {
    const collectionName = recordCollection?.name || recordObj?.collectionName || record?.collectionName;
    const rawStorageId =
      getRecordStorageId(record) ??
      recordObj?.storageId ??
      recordObj?.storage_id ??
      recordObj?.storage?.id ??
      recordObj?.storage?.filterByTk;

    const matchedCacheKey = findStorageCacheKey(fileManager?.storagesCache, rawStorageId);
    if (!isMissingFileValue(matchedCacheKey)) {
      this.log.debug(
        `[FilePreviewAuth] storageId resolved from cache ${safeDebugJson({
          collection: collectionName,
          record: summarizeAttachmentForLog(recordObj, collectionName),
          rawStorageId: toDebugValue(rawStorageId),
          matchedCacheKey: toDebugValue(matchedCacheKey),
        })}`,
      );
      return matchedCacheKey;
    }

    const storageName = recordObj?.storage?.name || recordObj?.storageName;
    if (storageName && fileManager?.storagesCache) {
      for (const [key, storage] of fileManager.storagesCache.entries()) {
        if (storage?.name === storageName) {
          this.log.debug(
            `[FilePreviewAuth] storageId resolved by storage name ${safeDebugJson({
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
    const matchedDbCacheKey = findStorageCacheKey(fileManager?.storagesCache, dbStorageId);
    if (!isMissingFileValue(matchedDbCacheKey)) {
      this.log.debug(
        `[FilePreviewAuth] storageId resolved from DB column and cache ${safeDebugJson({
          collection: collectionName,
          dbStorageId: toDebugValue(dbStorageId),
          matchedCacheKey: toDebugValue(matchedDbCacheKey),
        })}`,
      );
      return matchedDbCacheKey;
    }

    const storageId = !isMissingFileValue(dbStorageId) ? dbStorageId : rawStorageId;
    if (isMissingFileValue(storageId)) {
      const defaultStorageKey = findDefaultStorageCacheKey(fileManager?.storagesCache);
      this.log.debug(
        `[FilePreviewAuth] storageId missing; using default storage fallback ${safeDebugJson({
          collection: collectionName,
          defaultStorageKey: toDebugValue(defaultStorageKey),
          storageCache: summarizeStorageCache(fileManager?.storagesCache),
        })}`,
      );
      return defaultStorageKey;
    }

    const storageRepo = this.db.getRepository('storages');
    const storage = await storageRepo.findOne({ filterByTk: storageId });
    if (!storage) {
      this.log.debug(
        `[FilePreviewAuth] storageId not found in storages table; returning raw value ${safeDebugJson({
          collection: collectionName,
          storageId: toDebugValue(storageId),
        })}`,
      );
      return storageId;
    }

    const parsedStorage =
      typeof fileManager?.parseStorage === 'function' ? fileManager.parseStorage(storage) : storage.toJSON();
    fileManager?.storagesCache?.set?.(storage.get('id'), parsedStorage);
    this.log.debug(
      `[FilePreviewAuth] storageId resolved from storages table ${safeDebugJson({
        collection: collectionName,
        requestedStorageId: toDebugValue(storageId),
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
    if (isMissingFileValue(recordId)) {
      return undefined;
    }

    let columns: Record<string, unknown>;
    try {
      columns = await this.db.sequelize.getQueryInterface().describeTable(collection.getTableNameWithSchema());
    } catch (error) {
      this.log.warn(`[FilePreviewAuth] Failed to inspect table "${collection.name}" for storageId:`, error.message);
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
      `[FilePreviewAuth] storageId DB lookup ${safeDebugJson({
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
    if (isMissingFileValue(recordId)) {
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

  private formatAttachmentWorkContext(attachment: any, text: string): string {
    const filename = sanitizeXmlAttr(getAttachmentDisplayName(attachment));
    const mimetype = sanitizeXmlAttr(getAttachmentValue(attachment, 'mimetype') || '');
    const extname = sanitizeXmlAttr(getAttachmentValue(attachment, 'extname') || '');
    const size = sanitizeXmlAttr(getAttachmentValue(attachment, 'size') || '');
    const content = truncateForContext(text?.trim() || '').replace(/<\/file_preview/gi, '&lt;/file_preview');

    if (!content) {
      return [
        `<file_preview filename="${filename}" type="${mimetype}" extname="${extname}" size="${size}">`,
        'The user is previewing this file, but no extractable text content was found by the server parser.',
        '</file_preview>',
      ].join('\n');
    }

    return [
      `<file_preview filename="${filename}" type="${mimetype}" extname="${extname}" size="${size}">`,
      content,
      '</file_preview>',
    ].join('\n');
  }

  private async resolveExtStorageEntry(ctx: any, target: ExtStorageTarget) {
    this.assertAuthenticated(ctx);

    const targetDb = ctx.db || this.db;
    const directoryRepo = targetDb?.getRepository?.('externalStorageDirectories');
    if (!directoryRepo) {
      ctx.throw(404, 'Directory not found');
    }

    let directory: any = null;
    const aclInstance = ctx.acl || (typeof ctx.can !== 'function' ? this.app?.acl : null);

    if (typeof aclInstance?.resolveActionParams === 'function') {
      let mergedParams: Record<string, unknown>;
      try {
        ({ mergedParams } = await aclInstance.resolveActionParams(ctx, {
          resourceName: 'externalStorageDirectories',
          actionName: 'view',
          params: { filterByTk: target.directoryId },
        }));
      } catch (err: unknown) {
        if (err && typeof err === 'object' && (err as { name?: string }).name === 'NoPermissionError') {
          ctx.throw(403, 'Permission denied');
        }
        throw err;
      }
      directory = await directoryRepo.findOne({
        ...mergedParams,
        context: ctx,
      });
    } else if (typeof ctx.can === 'function') {
      const canAccess = ctx.can({
        resource: 'externalStorageDirectories',
        action: 'view',
      });
      if (!canAccess) {
        ctx.throw(403, 'Permission denied');
      }
      directory = await directoryRepo.findOne({
        filterByTk: target.directoryId,
        filter: canAccess.params?.filter || {},
        context: ctx,
      });
    } else {
      ctx.throw(403, 'Permission denied');
    }

    if (!directory || !getAttachmentValue(directory, 'enabled')) {
      ctx.throw(404, 'Directory not found or access denied by ACL Data Scope');
    }

    const subPath = sanitizeExtStoragePath(target.path);
    if (!subPath || subPath === '/') {
      ctx.throw(400, 'File path is required');
    }

    const extStoragePlugin = (this.pm.get('plugin-external-storage-manager') ||
      this.pm.get('@nocobase/plugin-external-storage-manager') ||
      this.pm.get('external-storage-manager')) as ExternalStorageManagerPluginLike | undefined;

    if (!extStoragePlugin?.resolveDirectoryAdapter) {
      ctx.throw(503, 'External storage manager plugin is not available');
    }

    const adapter = await extStoragePlugin.resolveDirectoryAdapter(directory);
    const rootPath = String(getAttachmentValue(directory, 'rootPath') || '/');
    const remotePath = resolveExtStorageRemotePath(rootPath, subPath);

    let stat: ExternalStorageFileStatLike | null = null;
    if (typeof adapter.stat === 'function') {
      try {
        stat = await adapter.stat(remotePath);
      } catch (err: unknown) {
        if (isExtStorageNotFoundError(err)) {
          ctx.throw(404, 'File not found');
        }
        throw err;
      }
      if (stat?.type === 'directory') {
        ctx.throw(400, 'Cannot preview a directory');
      }
    }

    const basename = path.posix.basename(subPath);
    const rawExt = path.posix.extname(basename) || (target.extname ? String(target.extname).trim() : '');
    const extname = rawExt ? (rawExt.startsWith('.') ? rawExt.toLowerCase() : `.${rawExt.toLowerCase()}`) : '';
    const filename = (target.filename && String(target.filename).trim()) || basename || 'file';
    const mimetype =
      normalizeMimeTypeValue(stat?.mimetype) || normalizeMimeTypeValue(target.mimetype) || guessExtStorageMime(extname);

    const attachment: AttachmentLike = {
      filename,
      name: filename,
      title: filename,
      extname,
      mimetype,
      size: typeof stat?.size === 'number' ? stat.size : undefined,
      path: subPath,
    };

    return {
      directory,
      adapter,
      subPath,
      remotePath,
      stat,
      attachment,
    };
  }

  private async extractExtStorageText(
    ctx: any,
    target: ExtStorageTarget,
  ): Promise<{ attachment: AttachmentLike; text: string }> {
    const resolved = await this.resolveExtStorageEntry(ctx, target);
    if (typeof resolved.stat?.size === 'number' && resolved.stat.size > MAX_RAW_PARSE_UPLOAD_BYTES) {
      ctx.throw(413, 'File exceeds maximum parseable size');
    }
    const cacheKey = [
      'document_parser_ext_storage_text',
      String(getAttachmentValue(resolved.directory, 'id') ?? target.directoryId),
      resolved.subPath,
      String(resolved.stat?.modifiedAt ?? ''),
      String(resolved.stat?.size ?? ''),
    ].join(':');

    const cached = await this.cache?.get?.(cacheKey);
    if (cached != null) {
      return { attachment: resolved.attachment, text: String(cached) };
    }

    let stream: NodeJS.ReadableStream | undefined;
    try {
      const rawStreamResult = await resolved.adapter.getStream(resolved.remotePath);
      const unwrapped = unwrapExtStorageStreamResult(rawStreamResult);
      stream = unwrapped.stream;
      const streamMime = normalizeMimeTypeValue(unwrapped.contentType);
      if (
        streamMime &&
        (!resolved.attachment.mimetype || resolved.attachment.mimetype === 'application/octet-stream')
      ) {
        resolved.attachment.mimetype = streamMime;
      }
      if (typeof unwrapped.size === 'number' && unwrapped.size > MAX_RAW_PARSE_UPLOAD_BYTES) {
        const destroyable = stream as NodeJS.ReadableStream & { destroy?: () => void };
        destroyable.destroy?.();
        ctx.throw(413, 'File exceeds maximum parseable size');
      }
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'status' in err && (err as { status?: number }).status === 413) {
        throw err;
      }
      if (isExtStorageNotFoundError(err)) {
        ctx.throw(404, 'File not found');
      }
      const message = err instanceof Error ? err.message : String(err);
      ctx.throw(500, `Failed to fetch the file from external storage: ${message}`);
    }
    if (!stream) {
      ctx.throw(500, 'Failed to fetch the file from external storage');
      return { attachment: resolved.attachment, text: '' };
    }

    const buffer = await readStreamBounded(stream, MAX_RAW_PARSE_UPLOAD_BYTES, () => {
      ctx.throw(413, 'File exceeds maximum parseable size');
    });
    if (resolved.attachment.size === undefined) {
      resolved.attachment.size = buffer.length;
    }

    const text = await this.extractUploadedFileText(ctx, buffer, resolved.attachment);
    await this.cache?.set?.(cacheKey, text, 86400000);
    return { attachment: resolved.attachment, text };
  }
}

export default PluginFilePreviewAuthServer;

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

function getObjectKeys(value: unknown): string[] {
  if (!value || typeof value !== 'object') {
    return [];
  }
  return Object.keys(value);
}

function getDebugUrlPath(url: string) {
  if (!url) {
    return '';
  }
  try {
    return new URL(url, 'http://local').pathname;
  } catch {
    return 'unparseable';
  }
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
      preview: hasText(getAttachmentValue(attachment, 'preview')),
      mimetype: hasText(getAttachmentValue(attachment, 'mimetype')),
      title: hasText(getAttachmentValue(attachment, 'title')),
      extname: hasText(getAttachmentValue(attachment, 'extname')),
    },
  };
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

function getStorageFromCache(cache: Map<any, any>, storageId: any) {
  if (storageId === undefined || storageId === null) return undefined;
  let res = cache.get(storageId);
  if (res) return res;
  const strId = String(storageId);
  res = cache.get(strId);
  if (res) return res;
  const numId = Number(storageId);
  if (!isNaN(numId)) {
    res = cache.get(numId);
    if (res) return res;
  }
  for (const [k, v] of cache.entries()) {
    if (String(k) === strId) {
      return v;
    }
  }
  return undefined;
}

function getAttachmentValue(attachment: any, key: string) {
  if (!attachment) return undefined;
  if (typeof attachment.get === 'function') return attachment.get(key);
  return attachment[key];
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

function findStorageCacheKey(cache: Map<any, any> | undefined, storageId: any) {
  if (!cache || isMissingFileValue(storageId)) {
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

function findDefaultStorageCacheKey(cache: Map<any, any> | undefined) {
  if (!cache) {
    return undefined;
  }

  for (const [key, storage] of cache.entries()) {
    if (storage?.default) {
      return key;
    }
  }

  if (cache.size === 1) {
    return cache.keys().next().value;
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

function getAttachmentDisplayName(attachment: any): string {
  const title = getAttachmentValue(attachment, 'title');
  const extname = getAttachmentValue(attachment, 'extname');
  if (title && extname) {
    const combined = combineTitleAndExt(String(title), String(extname));
    if (combined) {
      return combined;
    }
  }
  return getAttachmentValue(attachment, 'filename') || getAttachmentValue(attachment, 'name') || 'file';
}

function getSafeDocumentDownloadName(attachment: any): string {
  const title = String(getAttachmentValue(attachment, 'title') || '').trim();
  const extname = String(getAttachmentValue(attachment, 'extname') || '').trim();
  const filename = String(getAttachmentValue(attachment, 'filename') || '').trim();
  const combined = title && extname ? combineTitleAndExt(title, extname) : '';
  return combined || filename || title || 'document';
}

function isLikelyRecordId(value: any): boolean {
  if (value === undefined || value === null || value === '') return false;
  const text = String(value);
  return !text.includes('/') && !text.startsWith('http://') && !text.startsWith('https://');
}

function normalizeOcrAttachmentId(value: unknown): string | number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^\d+$/.test(trimmed) ? trimmed : null;
  }

  return null;
}

function isInternalStreamUrl(value: any): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(decodePossiblyEncodedUrl(String(value)), 'http://local');
    const pathname = parsed.pathname;
    if (
      pathname.includes('/api/attachments:stream') ||
      pathname.includes('/api/filePreviewAuth:') ||
      /\/api\/[^/]+:getFile\//.test(pathname)
    ) {
      return true;
    }
    // NocoBase 2.x permanent file access route: [publicPath]/files/:appName/:dataSourceKey/:collectionName/:id[.ext]
    return /(?:^|\/)files\/[^/]+\/[^/]+\/[^/]+\/[^/]+$/.test(pathname);
  } catch {
    return false;
  }
}

function getAttachmentStreamParams(value: any): { filterByTk?: string; collection?: string } {
  if (!isInternalStreamUrl(value)) return {};
  try {
    const parsed = new URL(decodePossiblyEncodedUrl(String(value)), 'http://local');
    const segments = parsed.pathname.split('/').filter(Boolean);
    const filesIdx = segments.lastIndexOf('files');
    if (filesIdx >= 0 && segments.length - filesIdx === 5) {
      const collection = decodeURIComponent(segments[filesIdx + 3]);
      const fileSegment = decodeURIComponent(segments[filesIdx + 4]);
      const dotIdx = fileSegment.lastIndexOf('.');
      const id = dotIdx > 0 ? fileSegment.slice(0, dotIdx) : fileSegment;
      return {
        filterByTk: id || undefined,
        collection: collection || undefined,
      };
    }

    const getFileMatch = parsed.pathname.match(/\/([^/]+):getFile\/([^/]+)$/);
    if (getFileMatch) {
      return {
        filterByTk: decodeURIComponent(getFileMatch[2]) || undefined,
        collection: decodeURIComponent(getFileMatch[1]) || undefined,
      };
    }

    return {
      filterByTk: parsed.searchParams.get('filterByTk') || parsed.searchParams.get('id') || undefined,
      collection: parsed.searchParams.get('collection') || parsed.searchParams.get('collectionName') || undefined,
    };
  } catch {
    return {};
  }
}

function getUrlCandidates(value: any): string[] {
  if (!value) return [];
  const original = decodePossiblyEncodedUrl(String(value));
  const candidates = new Set<string>();
  const add = (url: string) => {
    if (!url) return;
    candidates.add(url);
    candidates.add(url.split('?')[0]);
    candidates.add(url.replace(/^\//, ''));
    candidates.add(`/${url.replace(/^\//, '')}`);
  };

  add(original);
  try {
    const parsed = new URL(original, 'http://local');
    if (parsed.pathname.includes('/api/filePreviewAuth:download')) {
      add(decodePossiblyEncodedUrl(parsed.searchParams.get('url') || ''));
    } else if (parsed.origin !== 'http://local') {
      add(`${parsed.pathname}${parsed.search}`);
    }
  } catch {
    // Keep the original candidates only.
  }

  return [...candidates].filter(Boolean);
}

function decodePossiblyEncodedUrl(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isPlainTextAttachment(attachment: any): boolean {
  const mimetype = String(getAttachmentValue(attachment, 'mimetype') || '').toLowerCase();
  const extname = String(getAttachmentValue(attachment, 'extname') || '').toLowerCase();
  return (
    mimetype.startsWith('text/') ||
    ['application/json', 'application/xml', 'application/x-yaml'].includes(mimetype) ||
    ['.txt', '.md', '.csv', '.json', '.xml', '.yaml', '.yml', '.log'].includes(extname)
  );
}

function truncateForContext(text: string): string {
  if (!text || text.length <= MAX_AI_CONTEXT_CHARS) return text;
  return `${text.slice(0, MAX_AI_CONTEXT_CHARS)}\n...[truncated]`;
}

function sanitizeXmlAttr(value: any): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeExtStoragePath(inputPath: string): string {
  if (typeof inputPath !== 'string') {
    return '/';
  }
  const normalized = inputPath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((segment) => segment !== '..' && segment !== '.');
  return '/' + parts.filter(Boolean).join('/');
}

function resolveExtStorageRemotePath(rootPath: string, subPath: string): string {
  const normalizedRoot = rootPath.replace(/\/+$/, '') || '';
  const normalizedSub = sanitizeExtStoragePath(subPath);
  return normalizedRoot + normalizedSub;
}

function parseExtStorageUrlParams(rawUrl: unknown): { directoryId: string; path: string } | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return null;
  }
  try {
    const parsed = new URL(decodePossiblyEncodedUrl(rawUrl.trim()), 'http://local');
    if (!/(?:^|\/)api\/extStorage:download$/.test(parsed.pathname)) {
      return null;
    }
    const directoryId = (parsed.searchParams.get('directoryId') || parsed.searchParams.get('filterByTk') || '').trim();
    const filePath = (parsed.searchParams.get('path') || '').trim();
    if (!directoryId || !filePath) {
      return null;
    }
    return { directoryId, path: filePath };
  } catch {
    return null;
  }
}

function extractExtStorageTarget(input: unknown, fallbackUrl?: unknown): ExtStorageTarget | null {
  let raw = input;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try {
        raw = JSON.parse(trimmed);
      } catch {
        raw = { url: trimmed };
      }
    } else {
      raw = { url: trimmed };
    }
  }

  const outer = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const file = outer.file && typeof outer.file === 'object' ? (outer.file as Record<string, unknown>) : outer;

  const urlParsed =
    parseExtStorageUrlParams(fallbackUrl) ||
    parseExtStorageUrlParams(file.url) ||
    parseExtStorageUrlParams(file.downloadUrl) ||
    parseExtStorageUrlParams(file.preview);

  const hasExplicitCollection = Boolean(file.collectionName || file.collection);
  const rawDirectoryId = !hasExplicitCollection ? file.directoryId : undefined;
  const directoryId =
    rawDirectoryId !== undefined && rawDirectoryId !== null && String(rawDirectoryId).trim()
      ? String(rawDirectoryId).trim()
      : urlParsed?.directoryId || '';
  const filePath =
    (!hasExplicitCollection && typeof file.path === 'string' && file.path.trim() ? file.path.trim() : '') ||
    urlParsed?.path ||
    '';

  if (!directoryId || !filePath) {
    return null;
  }

  return {
    directoryId,
    path: filePath,
    filename: typeof file.filename === 'string' ? file.filename : typeof file.name === 'string' ? file.name : undefined,
    mimetype: typeof file.mimetype === 'string' ? file.mimetype : undefined,
    extname: typeof file.extname === 'string' ? file.extname : undefined,
  };
}

const EXT_STORAGE_MIME_FALLBACKS: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.log': 'text/plain',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};

function guessExtStorageMime(extname: string): string {
  return EXT_STORAGE_MIME_FALLBACKS[extname.toLowerCase()] || 'application/octet-stream';
}

function isExtStorageNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as {
    code?: string | number;
    name?: string;
    status?: number;
    statusCode?: number;
    $metadata?: { httpStatusCode?: number };
    message?: string;
  };
  if (
    err.status === 404 ||
    err.statusCode === 404 ||
    err.$metadata?.httpStatusCode === 404 ||
    err.code === 'ENOENT' ||
    err.code === 'NoSuchKey' ||
    err.code === 'NotFound' ||
    err.code === 2 ||
    err.name === 'NoSuchKey' ||
    err.name === 'NotFound'
  ) {
    return true;
  }
  return typeof err.message === 'string' && /no such file|not found|nosuchkey/i.test(err.message);
}

function unwrapExtStorageStreamResult(
  result: ExternalStorageGetStreamResult | NodeJS.ReadableStream,
): ExternalStorageGetStreamResult {
  if (result && typeof result === 'object' && 'stream' in result && result.stream) {
    return result;
  }
  return { stream: result as NodeJS.ReadableStream };
}

async function readStreamBounded(
  stream: NodeJS.ReadableStream,
  maxBytes: number,
  onLimitExceeded: () => never,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of stream as AsyncIterable<Buffer | Uint8Array | string>) {
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : typeof chunk === 'string'
        ? Buffer.from(chunk)
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      const destroyable = stream as NodeJS.ReadableStream & { destroy?: () => void };
      destroyable.destroy?.();
      onLimitExceeded();
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}
