/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import crypto from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Application } from '@nocobase/server';
import { MAX_BUNDLE_BYTES } from '../../../shared/constants';
import type { EntityId, ExternalStorageTarget, MigrationBundle, TransportArtifactMeta } from '../../../shared/types';
import { sanitizeArchiveFilename, sanitizeRelativePath } from '../../../shared/validators';
import { parseBundleBuffer, serializeBundleBuffer } from './LocalTransportService';

interface DirectoryAdapterLike {
  list: (
    remotePath: string,
    options?: { limit?: number; offset?: number },
  ) => Promise<Array<Record<string, unknown>> | { entries?: Array<Record<string, unknown>> }>;
  getStream: (remotePath: string) => Promise<{ stream: Readable; contentType?: string; size?: number }>;
  putStream: (remotePath: string, stream: Readable, options?: { size?: number; mimetype?: string }) => Promise<void>;
  mkdir: (remotePath: string) => Promise<void>;
}

interface ExtStoragePluginLike {
  enabled?: boolean;
  resolveDirectoryAdapter?: (directory: { get(key: string): unknown }) => Promise<DirectoryAdapterLike>;
}

interface StorageRecordLike {
  id?: EntityId;
  name: string;
  title?: string;
  type: string;
  path?: string;
  default?: boolean;
  [key: string]: unknown;
}

interface MulterFileInput {
  originalname: string;
  mimetype: string;
  path: string;
  size: number;
  stream: Readable;
  filename?: string;
  key?: string;
  [key: string]: unknown;
}

interface MulterEngineLike {
  _handleFile: (
    req: Record<string, unknown>,
    file: MulterFileInput,
    cb: (err: Error | null, info?: Record<string, unknown>) => void,
  ) => void;
}

interface FileStorageInstanceLike {
  make: () => MulterEngineLike;
  getFileData?: (file: MulterFileInput, meta?: Record<string, unknown>) => Record<string, unknown>;
  getFileStream?: (file: {
    title: string;
    filename: string;
    extname?: string;
    mimetype?: string;
    path: string;
    storageId?: EntityId | null;
  }) => Promise<{ stream: Readable }>;
}

interface FileManagerPluginLike {
  storagesCache?: Map<EntityId, StorageRecordLike>;
  parseStorage?: (row: unknown) => StorageRecordLike;
  storageTypes?: {
    get?: (type: string) => (new (storage: StorageRecordLike) => FileStorageInstanceLike) | undefined;
  };
  loadStorages?: () => Promise<void>;
  getFileStream?: (file: {
    title: string;
    filename: string;
    extname?: string;
    mimetype?: string;
    path: string;
    storageId?: EntityId | null;
  }) => Promise<{ stream: Readable }>;
}

export interface ExternalStorageOption {
  provider: 'directory' | 'fileStorage';
  id: EntityId;
  name: string;
  title: string;
  storageType: string;
  rootPath: string;
}

export interface ExternalStorageFileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  modifiedAt?: number;
}

async function streamToBoundedBuffer(stream: Readable, maxBytes = MAX_BUNDLE_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new Error(`Remote bundle stream exceeded maximum size (${maxBytes} bytes)`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function toPlainRow(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== 'object') return {};
  const r = row as { toJSON?: () => Record<string, unknown>; get?: () => unknown };
  if (typeof r.toJSON === 'function') return r.toJSON();
  if (typeof r.get === 'function') {
    const val = r.get();
    if (val && typeof val === 'object') return { ...(val as Record<string, unknown>) };
  }
  return { ...(row as Record<string, unknown>) };
}

export class ExternalStorageTransportService {
  constructor(private readonly app: Application) {}

  private getExtStoragePlugin(): ExtStoragePluginLike | null {
    try {
      const plugin = (this.app.pm.get('plugin-external-storage-manager') ||
        this.app.pm.get('external-storage-manager')) as ExtStoragePluginLike | undefined;
      if (plugin && plugin.enabled !== false && typeof plugin.resolveDirectoryAdapter === 'function') {
        return plugin;
      }
    } catch {
      // Optional plugin
    }
    return null;
  }

  private getFileManagerPlugin(): FileManagerPluginLike | null {
    try {
      const plugin = (this.app.pm.get('file-manager') || this.app.pm.get('@nocobase/plugin-file-manager')) as
        | FileManagerPluginLike
        | undefined;
      return plugin ?? null;
    } catch {
      return null;
    }
  }

  async listTargets(): Promise<ExternalStorageOption[]> {
    const options: ExternalStorageOption[] = [];

    // 1. External Storage Manager virtual directories
    const extPlugin = this.getExtStoragePlugin();
    if (extPlugin) {
      try {
        const dirRepo = this.app.db.getRepository('externalStorageDirectories');
        const rows = await dirRepo.find({ filter: { enabled: true }, sort: ['sort', 'id'] });
        for (const row of rows || []) {
          const plain = toPlainRow(row);
          options.push({
            provider: 'directory',
            id: plain.id as EntityId,
            name: String(plain.slug || plain.name || plain.id),
            title: `${String(plain.name || plain.slug)} (${String(plain.storageType || 'external')})`,
            storageType: String(plain.storageType || 'external'),
            rootPath: String(plain.rootPath || '/'),
          });
        }
      } catch {
        // Collection unavailable
      }
    }

    // 2. File Manager storages fallback / companion
    try {
      const storageRepo = this.app.db.getRepository('storages');
      const rows = await storageRepo.find();
      for (const row of rows || []) {
        const plain = toPlainRow(row);
        options.push({
          provider: 'fileStorage',
          id: plain.id as EntityId,
          name: String(plain.name),
          title: `${String(plain.title || plain.name)} (${String(plain.type || 'storage')})`,
          storageType: String(plain.type || 'local'),
          rootPath: String(plain.path || ''),
        });
      }
    } catch {
      // Optional file-manager storages
    }

    return options;
  }

  private async resolveDirectoryAndAdapter(directoryId: EntityId): Promise<{
    directory: { get(key: string): unknown };
    adapter: DirectoryAdapterLike;
    rootPath: string;
  }> {
    const extPlugin = this.getExtStoragePlugin();
    if (!extPlugin?.resolveDirectoryAdapter) {
      throw new Error('External Storage Manager plugin is not enabled');
    }
    const dirRepo = this.app.db.getRepository('externalStorageDirectories');
    const dirModel = (await dirRepo.findOne({ filter: { id: directoryId, enabled: true } })) as {
      get(key: string): unknown;
    } | null;
    if (!dirModel) {
      throw new Error(`External storage directory "${String(directoryId)}" was not found or is disabled`);
    }
    const adapter = await extPlugin.resolveDirectoryAdapter(dirModel);
    const rootPath = String(dirModel.get('rootPath') || '/')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');
    return { directory: dirModel, adapter, rootPath };
  }

  private joinDirectoryPath(rootPath: string, relativePath: string): string {
    const cleanRel = relativePath ? sanitizeRelativePath(relativePath, '') : '';
    const base = !rootPath || rootPath === '/' ? '' : rootPath.replace(/^\/+/, '');
    return [base, cleanRel].filter(Boolean).join('/');
  }

  async listDirectoryFiles(directoryId: EntityId, subPath = ''): Promise<ExternalStorageFileEntry[]> {
    const { adapter, rootPath } = await this.resolveDirectoryAndAdapter(directoryId);
    const targetPath = this.joinDirectoryPath(rootPath, subPath);
    const res = await adapter.list(targetPath, { limit: 200, offset: 0 });
    const rawEntries = Array.isArray(res) ? res : Array.isArray(res?.entries) ? res.entries : [];
    return rawEntries
      .map((entry) => ({
        name: String(entry.name || ''),
        path: subPath ? `${sanitizeRelativePath(subPath, '')}/${String(entry.name || '')}` : String(entry.name || ''),
        type: (entry.type === 'directory' ? 'directory' : 'file') as 'file' | 'directory',
        size: Number(entry.size || 0),
        modifiedAt: typeof entry.modifiedAt === 'number' ? entry.modifiedAt : undefined,
      }))
      .filter((entry) => entry.type === 'directory' || entry.name.endsWith('.json') || entry.name.endsWith('.json.gz'));
  }

  async saveBundle(bundle: MigrationBundle, target: ExternalStorageTarget): Promise<TransportArtifactMeta> {
    const wantCompress = Boolean(target.compress) || Boolean(target.filename?.endsWith('.json.gz'));
    let filename = sanitizeArchiveFilename(target.filename);
    if (wantCompress && !filename.endsWith('.json.gz')) {
      filename = filename.replace(/\.json$/i, '') + '.json.gz';
    }
    const buffer = serializeBundleBuffer(bundle, wantCompress);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const mimetype = wantCompress ? 'application/gzip' : 'application/json';

    if (target.provider === 'directory') {
      if (target.directoryId == null) {
        throw new Error('directoryId is required for directory external storage export');
      }
      const { adapter, rootPath } = await this.resolveDirectoryAndAdapter(target.directoryId);
      const subFolder = target.remotePath ? sanitizeRelativePath(target.remotePath, '') : 'migrations';
      const dirFullPath = this.joinDirectoryPath(rootPath, subFolder);
      if (dirFullPath) {
        await adapter.mkdir(dirFullPath);
      }
      const fileRemotePath = [dirFullPath, filename].filter(Boolean).join('/');
      await adapter.putStream(fileRemotePath, Readable.from(buffer), {
        size: buffer.length,
        mimetype,
      });
      const logicalPath = [subFolder, filename].filter(Boolean).join('/');
      return {
        channel: 'externalStorage',
        directoryId: target.directoryId,
        path: logicalPath,
        filename,
        sha256,
        sizeBytes: buffer.length,
        createdAt: new Date().toISOString(),
      };
    }

    // provider === 'fileStorage'
    const fm = this.getFileManagerPlugin();
    if (!fm?.storageTypes?.get) {
      throw new Error('NocoBase file-manager plugin is not available');
    }
    const storagePlain = await this.resolveFileStorageRecord(fm, target.storageName);
    const StorageCtor = fm.storageTypes.get(storagePlain.type);
    if (!StorageCtor) {
      throw new Error(`Storage type "${storagePlain.type}" is not registered`);
    }
    const subFolder = sanitizeRelativePath(target.remotePath, 'migrations');
    const storageBasePath = storagePlain.path ? sanitizeRelativePath(storagePlain.path, '') : '';
    const uploadPath = [storageBasePath, subFolder].filter(Boolean).join('/');
    const effectiveStorage: StorageRecordLike = {
      ...storagePlain,
      options:
        storagePlain.options && typeof storagePlain.options === 'object'
          ? { ...(storagePlain.options as Record<string, unknown>) }
          : {},
      path: uploadPath,
    };
    const instance = new StorageCtor(effectiveStorage);
    const multerEngine = instance.make();
    const fileInput: MulterFileInput = {
      originalname: filename,
      mimetype,
      path: uploadPath,
      size: buffer.length,
      stream: Readable.from(buffer),
    };

    await new Promise<void>((resolve, reject) => {
      multerEngine._handleFile({}, fileInput, (err, info) => {
        if (err) {
          reject(err);
          return;
        }
        if (info && typeof info === 'object') {
          Object.assign(fileInput, info);
        }
        resolve();
      });
    });

    const parsedData = typeof instance.getFileData === 'function' ? instance.getFileData(fileInput, {}) : null;
    const rawSavedName =
      (typeof parsedData?.filename === 'string' && parsedData.filename) ||
      (typeof fileInput.filename === 'string' && fileInput.filename) ||
      (typeof fileInput.key === 'string' && fileInput.key) ||
      filename;
    const storedFilename = path.posix.basename(rawSavedName.replace(/\\/g, '/'));

    return {
      channel: 'externalStorage',
      storageName: storagePlain.name,
      path: [subFolder, storedFilename].filter(Boolean).join('/'),
      filename: storedFilename,
      sha256,
      sizeBytes: buffer.length,
      createdAt: new Date().toISOString(),
    };
  }

  private async resolveFileStorageRecord(fm: FileManagerPluginLike, storageName?: string): Promise<StorageRecordLike> {
    await fm.loadStorages?.();
    const storageRepo = this.app.db.getRepository('storages');
    const storageRow = storageName
      ? await storageRepo.findOne({ filter: { name: storageName } })
      : await storageRepo.findOne({ filter: { default: true } });
    if (!storageRow) {
      throw new Error(`Storage engine "${storageName || 'default'}" was not found`);
    }
    const plain = toPlainRow(storageRow) as StorageRecordLike;
    if (plain.id != null && fm.storagesCache?.has(plain.id)) {
      const cached = fm.storagesCache.get(plain.id);
      if (cached) {
        return cached;
      }
    }
    if (typeof fm.parseStorage === 'function') {
      return fm.parseStorage(storageRow);
    }
    const envRenderer = (this.app as unknown as { environment?: { renderJsonTemplate?: <T>(val: T) => T } })
      .environment;
    return envRenderer?.renderJsonTemplate ? envRenderer.renderJsonTemplate(plain) : plain;
  }

  async loadBundle(target: ExternalStorageTarget): Promise<MigrationBundle> {
    if (!target.remotePath) {
      throw new Error('remotePath is required to load a bundle from external storage');
    }
    const cleanRelPath = sanitizeRelativePath(target.remotePath, '');
    if (!cleanRelPath) {
      throw new Error('Invalid remotePath for external storage');
    }

    if (target.provider === 'directory') {
      if (target.directoryId == null) {
        throw new Error('directoryId is required for directory external storage import');
      }
      const { adapter, rootPath } = await this.resolveDirectoryAndAdapter(target.directoryId);
      const fullRemotePath = this.joinDirectoryPath(rootPath, cleanRelPath);
      const { stream } = await adapter.getStream(fullRemotePath);
      const buffer = await streamToBoundedBuffer(stream);
      return parseBundleBuffer(buffer);
    }

    const fm = this.getFileManagerPlugin();
    if (!fm) {
      throw new Error('NocoBase file-manager plugin is not available');
    }
    const storagePlain = await this.resolveFileStorageRecord(fm, target.storageName);
    const filename = path.posix.basename(cleanRelPath);
    const rawDirPart = path.posix.dirname(cleanRelPath);
    const dirPart = rawDirPart === '.' ? '' : rawDirPart;
    const storageBasePath = storagePlain.path ? sanitizeRelativePath(storagePlain.path, '') : '';
    const attachmentPath =
      storageBasePath && (dirPart === storageBasePath || dirPart.startsWith(`${storageBasePath}/`))
        ? dirPart
        : [storageBasePath, dirPart].filter(Boolean).join('/');

    const attachmentMeta = {
      title: filename,
      filename,
      extname: filename.endsWith('.json.gz') ? '.gz' : path.posix.extname(filename),
      mimetype: filename.endsWith('.json.gz') ? 'application/gzip' : 'application/json',
      path: attachmentPath,
      storageId: storagePlain.id ?? null,
    };

    if (typeof fm.getFileStream === 'function') {
      const { stream } = await fm.getFileStream(attachmentMeta);
      return parseBundleBuffer(await streamToBoundedBuffer(stream));
    }
    const StorageCtor = fm.storageTypes?.get?.(storagePlain.type);
    if (!StorageCtor) {
      throw new Error(`Storage type "${storagePlain.type}" does not support streaming reads`);
    }
    const instance = new StorageCtor(storagePlain);
    if (typeof instance.getFileStream !== 'function') {
      throw new Error(`Storage instance "${storagePlain.name}" does not implement getFileStream`);
    }
    const { stream } = await instance.getFileStream(attachmentMeta);
    return parseBundleBuffer(await streamToBoundedBuffer(stream));
  }
}
