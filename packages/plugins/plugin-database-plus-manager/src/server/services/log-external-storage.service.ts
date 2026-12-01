// SPDX-License-Identifier: Apache-2.0

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import type { Application } from '@nocobase/server';
import {
  ALL_DATASOURCES_KEY,
  DPM_LOG_COLLECTIONS,
  LOG_CONFIG_KEYS,
  LOG_STORAGE_MODES,
  type LogStorageMode,
} from '../constants/logs';
import { tryRunExclusive } from '../utils/ha-lock';
import { runInternalLogWrite } from '../utils/request-context';
import type { LogConfigService } from './log-config.service';
import {
  formatBytes,
  isSafeRegexPattern,
  sanitizeDataSourceSegment,
  type LogReaderService,
} from './log-reader.service';

const MAX_REMOTE_PREVIEW_BYTES = 32 * 1024 * 1024;
const MAX_RESTORE_BATCH = 500;
const DB_OFFLOAD_BATCH_LIMIT = 10_000;

export interface StorageEngineOption {
  id: number | string;
  name: string;
  title: string;
  type: string;
  path: string;
  isDefault: boolean;
  isLocal: boolean;
}

export interface LogBackupItem {
  id: number | string;
  backupType: 'log_file' | 'audit_jsonl' | 'slow_sql_jsonl';
  dataSourceKey: string;
  category: string;
  originalName: string;
  title: string;
  filename: string;
  extname: string;
  mimetype: string;
  storagePath: string;
  storageId: number | string | null;
  storageName: string;
  storageType: string;
  sizeBytes: number;
  sizeFormatted: string;
  uncompressedBytes: number;
  uncompressedFormatted: string;
  recordCount: number;
  sha256: string;
  storageMode: string;
  localPurged: boolean;
  sourceStartAt?: string | null;
  sourceEndAt?: string | null;
  createdAt?: string;
}

export interface SyncExternalStorageResult {
  executed: boolean;
  mode: LogStorageMode;
  storageName: string;
  uploadedFiles: number;
  uploadedDbBatches: number;
  uploadedBytes: number;
  uploadedFormatted: string;
  purgedLocalFiles: number;
  purgedDbRows: number;
  expiredRemoteDeleted: number;
  details: string[];
}

interface StorageModelLike {
  id?: number | string;
  name: string;
  title?: string;
  type: string;
  baseUrl?: string;
  path?: string;
  options?: Record<string, unknown>;
  default?: boolean;
}

interface AttachmentLike {
  id?: number | string;
  title: string;
  filename: string;
  extname?: string;
  mimetype?: string;
  path: string;
  storageId?: number | string | null;
}

interface MulterStorageEngineLike {
  _handleFile: (
    req: Record<string, unknown>,
    file: {
      originalname: string;
      mimetype: string;
      path: string;
      size: number;
      stream: Readable;
      [key: string]: unknown;
    },
    cb: (err: Error | null, info?: Record<string, unknown>) => void,
  ) => void;
}

interface StorageTypeInstanceLike {
  make: () => MulterStorageEngineLike;
  delete?: (records: AttachmentLike[]) => Promise<[number, AttachmentLike[]]> | [number, AttachmentLike[]];
  getFileStream?: (file: AttachmentLike) => Promise<{ stream: Readable; contentType?: string }>;
  getFileData: (
    file: Record<string, unknown>,
    meta?: Record<string, unknown>,
  ) => {
    title: string;
    filename: string;
    extname: string;
    path: string;
    size?: number;
    mimetype?: string;
    storageId?: number | string;
  };
}

type StorageTypeCtor = new (storage: StorageModelLike) => StorageTypeInstanceLike;

interface FileManagerPluginLike {
  storagesCache?: Map<number | string, StorageModelLike>;
  storageTypes?: {
    get?: (type: string) => StorageTypeCtor | undefined;
  };
  loadStorages?: () => Promise<void>;
  getFileStream?: (file: AttachmentLike) => Promise<{ stream: Readable; contentType?: string }>;
}

interface RowLike {
  get?: (field?: string) => unknown;
  toJSON?: () => Record<string, unknown>;
  [key: string]: unknown;
}

function toPlainObject(row: unknown): Record<string, unknown> {
  if (row && typeof row === 'object') {
    const rec = row as RowLike;
    if (typeof rec.toJSON === 'function') return rec.toJSON();
    if (typeof rec.get === 'function') {
      const val = rec.get();
      if (val && typeof val === 'object') return val as Record<string, unknown>;
    }
    return { ...(row as Record<string, unknown>) };
  }
  return {};
}

export function normalizeStorageSubPath(raw?: string): string {
  if (!raw || typeof raw !== 'string') return 'dpm-logs';
  const cleaned = raw
    .replace(/\0/g, '')
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim().replace(/[^a-zA-Z0-9._-]/g, '_'))
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
  return cleaned || 'dpm-logs';
}

function inferLogFileCategory(fileName: string): string {
  const lower = path.basename(fileName).toLowerCase();
  if (lower.startsWith('sql')) return 'sql';
  if (lower.startsWith('request')) return 'request';
  if (lower.startsWith('operations')) return 'operations';
  if (lower.startsWith('system_error')) return 'system_error';
  if (lower.startsWith('system')) return 'system';
  return 'other';
}

function isEligibleLocalLogFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.audit.json') || lower.startsWith('.')) return false;
  return lower.endsWith('.log') || lower.endsWith('.gz') || lower.endsWith('.txt');
}

function toBackupItem(raw: Record<string, unknown>): LogBackupItem {
  const sizeBytes = Number(raw.sizeBytes || 0);
  const uncompressedBytes = Number(raw.uncompressedBytes || 0);
  const rawType = String(raw.backupType || 'log_file');
  const backupType: LogBackupItem['backupType'] =
    rawType === 'audit_jsonl' || rawType === 'slow_sql_jsonl' ? rawType : 'log_file';

  return {
    id: (raw.id as number | string) ?? '',
    backupType,
    dataSourceKey: String(raw.dataSourceKey || 'main'),
    category: String(raw.category || 'other'),
    originalName: String(raw.originalName || ''),
    title: String(raw.title || raw.originalName || ''),
    filename: String(raw.filename || ''),
    extname: String(raw.extname || '.gz'),
    mimetype: String(raw.mimetype || 'application/gzip'),
    storagePath: String(raw.storagePath || ''),
    storageId: (raw.storageId as number | string | null) ?? null,
    storageName: String(raw.storageName || ''),
    storageType: String(raw.storageType || ''),
    sizeBytes,
    sizeFormatted: formatBytes(sizeBytes),
    uncompressedBytes,
    uncompressedFormatted: formatBytes(uncompressedBytes),
    recordCount: Number(raw.recordCount || 0),
    sha256: String(raw.sha256 || ''),
    storageMode: String(raw.storageMode || LOG_STORAGE_MODES.BACKUP_COPY),
    localPurged: Boolean(raw.localPurged),
    sourceStartAt: raw.sourceStartAt ? new Date(String(raw.sourceStartAt)).toISOString() : null,
    sourceEndAt: raw.sourceEndAt ? new Date(String(raw.sourceEndAt)).toISOString() : null,
    createdAt: raw.createdAt ? new Date(String(raw.createdAt)).toISOString() : undefined,
  };
}

export class LogExternalStorageService {
  private app: Application;
  private configService: LogConfigService;
  private readerService: LogReaderService;

  constructor(app: Application, configService: LogConfigService, readerService: LogReaderService) {
    this.app = app;
    this.configService = configService;
    this.readerService = readerService;
  }

  private getFileManagerPlugin(): FileManagerPluginLike | null {
    const pm = (this.app as unknown as { pm?: { get?: (name: string) => unknown } }).pm;
    if (typeof pm?.get !== 'function') return null;
    const plugin = (pm.get('file-manager') || pm.get('@nocobase/plugin-file-manager')) as
      | FileManagerPluginLike
      | undefined;
    return plugin || null;
  }

  async listAvailableStorages(): Promise<{
    fileManagerAvailable: boolean;
    storages: StorageEngineOption[];
  }> {
    const fileManager = this.getFileManagerPlugin();
    const repo = this.app.db?.getRepository?.('storages') as
      | { find?: (opts?: Record<string, unknown>) => Promise<unknown[]> }
      | undefined;

    if (!repo?.find) {
      return { fileManagerAvailable: Boolean(fileManager), storages: [] };
    }

    try {
      const rows = await repo.find({ sort: ['-default', 'id'] });
      const storages: StorageEngineOption[] = rows
        .map((row) => {
          const plain = toPlainObject(row);
          const name = String(plain.name || '').trim();
          const type = String(plain.type || 'local').trim();
          return {
            id: (plain.id as number | string) ?? name,
            name,
            title: String(plain.title || name),
            type,
            path: String(plain.path || ''),
            isDefault: Boolean(plain.default),
            isLocal: type === 'local',
          };
        })
        .filter((item) => item.name.length > 0);

      return {
        fileManagerAvailable: Boolean(fileManager),
        storages,
      };
    } catch {
      return { fileManagerAvailable: Boolean(fileManager), storages: [] };
    }
  }

  private async resolveNamedStorage(storageName: string): Promise<{
    fileManager: FileManagerPluginLike;
    storage: StorageModelLike;
    StorageCls: StorageTypeCtor;
  }> {
    const trimmed = storageName.trim();
    if (!trimmed) {
      throw Object.assign(new Error('External storage name is required'), { status: 400 });
    }

    const fileManager = this.getFileManagerPlugin();
    if (!fileManager || !fileManager.storageTypes?.get) {
      throw Object.assign(new Error('NocoBase file-manager plugin is not enabled'), { status: 400 });
    }

    if (typeof fileManager.loadStorages === 'function') {
      await fileManager.loadStorages();
    }

    const cacheValues = fileManager.storagesCache ? Array.from(fileManager.storagesCache.values()) : [];
    let matched = cacheValues.find((item) => item.name === trimmed);

    if (!matched) {
      const repo = this.app.db?.getRepository?.('storages') as
        | { findOne?: (opts: Record<string, unknown>) => Promise<unknown> }
        | undefined;
      if (repo?.findOne) {
        const found = await repo.findOne({ filter: { name: trimmed } });
        if (found) {
          const plain = toPlainObject(found);
          matched = {
            id: plain.id as number | string | undefined,
            name: String(plain.name || trimmed),
            title: String(plain.title || trimmed),
            type: String(plain.type || 'local'),
            baseUrl: String(plain.baseUrl || ''),
            path: String(plain.path || ''),
            options:
              plain.options && typeof plain.options === 'object' ? (plain.options as Record<string, unknown>) : {},
            default: Boolean(plain.default),
          };
        }
      }
    }

    if (!matched || matched.name !== trimmed) {
      throw Object.assign(new Error(`Storage "${trimmed}" is not found in NocoBase File Manager`), { status: 404 });
    }

    const StorageCls = fileManager.storageTypes.get(matched.type);
    if (!StorageCls) {
      throw Object.assign(new Error(`Storage engine type "${matched.type}" is not registered`), { status: 400 });
    }

    return { fileManager, storage: matched, StorageCls };
  }

  private async uploadGzipFileToStorage(
    storageName: string,
    subPath: string,
    originalFileName: string,
    localGzFilePath: string,
  ): Promise<{
    title: string;
    filename: string;
    extname: string;
    storagePath: string;
    storageId: number | string | null;
    storageType: string;
    sizeBytes: number;
  }> {
    const { storage, StorageCls } = await this.resolveNamedStorage(storageName);
    const stat = await fsp.stat(localGzFilePath);

    const basePrefix = String(storage.path || '').replace(/^\/+|\/+$/g, '');
    const cleanSubPath = subPath.replace(/^\/+|\/+$/g, '');
    const mergedPath = [basePrefix, cleanSubPath].filter(Boolean).join('/');

    const scopedStorage: StorageModelLike = {
      ...storage,
      options: { ...(storage.options || {}) },
      path: mergedPath,
    };

    const instance = new StorageCls(scopedStorage);
    const engine = instance.make();
    const safeOrig = path.posix.basename(originalFileName.replace(/\\/g, '/')) || 'archive.gz';
    const fileStream = fs.createReadStream(localGzFilePath);
    const multerFile = {
      originalname: safeOrig.endsWith('.gz') ? safeOrig : `${safeOrig}.gz`,
      mimetype: 'application/gzip',
      path: localGzFilePath,
      size: stat.size,
      stream: fileStream,
    };

    await new Promise<void>((resolve, reject) => {
      engine._handleFile({}, multerFile, (err, info) => {
        if (err) {
          reject(err);
          return;
        }
        if (info && typeof info === 'object') {
          Object.assign(multerFile, info);
        }
        resolve();
      });
    });

    const data = instance.getFileData(multerFile, {});
    return {
      title: data.title || safeOrig,
      filename: data.filename,
      extname: data.extname || '.gz',
      storagePath: data.path || mergedPath,
      storageId: data.storageId ?? storage.id ?? null,
      storageType: storage.type,
      sizeBytes: Number(data.size ?? stat.size),
    };
  }

  private async openStoredStream(record: LogBackupItem): Promise<{ stream: Readable; contentType?: string }> {
    const { fileManager, storage, StorageCls } = await this.resolveNamedStorage(record.storageName);
    const attachment: AttachmentLike = {
      id: record.id,
      title: record.title,
      filename: record.filename,
      extname: record.extname || '.gz',
      mimetype: record.mimetype || 'application/gzip',
      path: record.storagePath || '',
      storageId: record.storageId ?? storage.id ?? null,
    };

    if (typeof fileManager.getFileStream === 'function' && attachment.storageId != null) {
      if (fileManager.storagesCache && !fileManager.storagesCache.has(attachment.storageId)) {
        await fileManager.loadStorages?.();
      }
      if (fileManager.storagesCache?.has(attachment.storageId)) {
        return fileManager.getFileStream(attachment);
      }
    }

    const instance = new StorageCls(storage);
    if (typeof instance.getFileStream === 'function') {
      return instance.getFileStream(attachment);
    }
    throw new Error(`Storage "${record.storageName}" (${record.storageType}) does not support stream reading`);
  }

  private async deleteStoredObject(record: LogBackupItem): Promise<void> {
    const { storage, StorageCls } = await this.resolveNamedStorage(record.storageName);
    const instance = new StorageCls(storage);
    if (typeof instance.delete !== 'function') return;

    const attachment: AttachmentLike = {
      id: record.id,
      title: record.title,
      filename: record.filename,
      extname: record.extname || '.gz',
      mimetype: record.mimetype || 'application/gzip',
      path: record.storagePath || '',
      storageId: record.storageId ?? storage.id ?? null,
    };
    await instance.delete([attachment]);
  }

  async testStorageConnection(
    storageName: string,
    subPath?: string,
  ): Promise<{ success: boolean; latencyMs: number; storageType?: string; storageTitle?: string; error?: string }> {
    const started = Date.now();
    const probeToken = `dpm-storage-probe:${Date.now()}:${crypto.randomUUID()}`;
    const tmpFile = path.join(os.tmpdir(), `dpm_probe_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.gz`);

    try {
      const { storage } = await this.resolveNamedStorage(storageName);
      const gzPayload = zlib.gzipSync(Buffer.from(probeToken, 'utf8'));
      await fsp.writeFile(tmpFile, gzPayload);

      const cleanSub = `${normalizeStorageSubPath(subPath)}/_probes`;
      const uploaded = await this.uploadGzipFileToStorage(storageName, cleanSub, 'dpm_probe.log.gz', tmpFile);

      const tempItem: LogBackupItem = {
        id: 'probe',
        backupType: 'log_file',
        dataSourceKey: 'main',
        category: 'other',
        originalName: 'dpm_probe.log.gz',
        title: uploaded.title,
        filename: uploaded.filename,
        extname: uploaded.extname,
        mimetype: 'application/gzip',
        storagePath: uploaded.storagePath,
        storageId: uploaded.storageId,
        storageName,
        storageType: uploaded.storageType,
        sizeBytes: uploaded.sizeBytes,
        sizeFormatted: formatBytes(uploaded.sizeBytes),
        uncompressedBytes: Buffer.byteLength(probeToken),
        uncompressedFormatted: `${Buffer.byteLength(probeToken)} B`,
        recordCount: 1,
        sha256: '',
        storageMode: LOG_STORAGE_MODES.BACKUP_COPY,
        localPurged: false,
      };

      const { stream } = await this.openStoredStream(tempItem);
      const chunks: Buffer[] = [];
      const gunzip = zlib.createGunzip();
      await new Promise<void>((resolve, reject) => {
        stream.on('error', reject);
        gunzip.on('error', reject);
        gunzip.on('data', (chunk: Buffer) => chunks.push(chunk));
        gunzip.on('end', () => resolve());
        stream.pipe(gunzip);
      });

      const verifiedText = Buffer.concat(chunks).toString('utf8');
      await this.deleteStoredObject(tempItem).catch(() => undefined);

      if (verifiedText !== probeToken) {
        return {
          success: false,
          latencyMs: Date.now() - started,
          storageType: storage.type,
          storageTitle: storage.title || storage.name,
          error: 'Read-back verification mismatch',
        };
      }

      return {
        success: true,
        latencyMs: Date.now() - started,
        storageType: storage.type,
        storageTitle: storage.title || storage.name,
      };
    } catch (error: unknown) {
      return {
        success: false,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await fsp.unlink(tmpFile).catch(() => undefined);
    }
  }

  private async compressFileWithMetrics(
    sourcePath: string,
    destGzPath: string,
    alreadyGzipped: boolean,
  ): Promise<{ sha256: string; compressedBytes: number; uncompressedBytes: number; lineCount: number }> {
    const hash = crypto.createHash('sha256');
    let uncompressedBytes = 0;
    let lineCount = 0;

    if (alreadyGzipped) {
      const buf = await fsp.readFile(sourcePath);
      hash.update(buf);
      await fsp.writeFile(destGzPath, buf);
      return {
        sha256: hash.digest('hex'),
        compressedBytes: buf.length,
        uncompressedBytes: buf.length,
        lineCount: 0,
      };
    }

    const src = fs.createReadStream(sourcePath);
    const gz = zlib.createGzip({ level: zlib.constants.Z_BEST_SPEED });
    const out = fs.createWriteStream(destGzPath);

    src.on('data', (chunk: Buffer) => {
      uncompressedBytes += chunk.length;
      for (let i = 0; i < chunk.length; i += 1) {
        if (chunk[i] === 0x0a) lineCount += 1;
      }
    });
    gz.on('data', (chunk: Buffer) => {
      hash.update(chunk);
    });

    await pipeline(src, gz, out);
    const destStat = await fsp.stat(destGzPath);
    return {
      sha256: hash.digest('hex'),
      compressedBytes: destStat.size,
      uncompressedBytes,
      lineCount,
    };
  }

  async syncAndOffload(
    options: {
      dataSource?: string;
      modeOverride?: LogStorageMode;
      storageNameOverride?: string;
      includeActiveToday?: boolean;
      hotHoursOverride?: number;
      includeFiles?: boolean;
    } = {},
  ): Promise<SyncExternalStorageResult> {
    const dsScope = options.dataSource && options.dataSource !== ALL_DATASOURCES_KEY ? options.dataSource : undefined;
    const rawMode =
      options.modeOverride ||
      (this.configService.get(LOG_CONFIG_KEYS.STORAGE_MODE, LOG_STORAGE_MODES.LOCAL_ONLY, dsScope) as LogStorageMode);
    const mode: LogStorageMode =
      rawMode === LOG_STORAGE_MODES.BACKUP_COPY || rawMode === LOG_STORAGE_MODES.OFFLOAD_EXTERNAL
        ? rawMode
        : LOG_STORAGE_MODES.LOCAL_ONLY;
    const storageName = (
      options.storageNameOverride || this.configService.get(LOG_CONFIG_KEYS.EXTERNAL_STORAGE_NAME, '', dsScope)
    ).trim();

    if (mode === LOG_STORAGE_MODES.LOCAL_ONLY || !storageName) {
      return {
        executed: false,
        mode,
        storageName,
        uploadedFiles: 0,
        uploadedDbBatches: 0,
        uploadedBytes: 0,
        uploadedFormatted: '0 B',
        purgedLocalFiles: 0,
        purgedDbRows: 0,
        expiredRemoteDeleted: 0,
        details: [
          mode === LOG_STORAGE_MODES.LOCAL_ONLY
            ? 'Storage mode is set to Local Only'
            : 'No NocoBase storage engine configured',
        ],
      };
    }

    const locked = await tryRunExclusive(this.app, 'dpm-logs:external-storage-sync', 300_000, async () =>
      this.executeSyncInternal({
        dataSource: dsScope,
        mode,
        storageName,
        includeActiveToday: Boolean(options.includeActiveToday),
        hotHoursOverride: options.hotHoursOverride,
        includeFiles: options.includeFiles !== false,
      }),
    );

    if (!locked.executed || !locked.result) {
      return {
        executed: false,
        mode,
        storageName,
        uploadedFiles: 0,
        uploadedDbBatches: 0,
        uploadedBytes: 0,
        uploadedFormatted: '0 B',
        purgedLocalFiles: 0,
        purgedDbRows: 0,
        expiredRemoteDeleted: 0,
        details: ['Skipped because another HA node is currently running external storage sync'],
      };
    }

    return locked.result;
  }

  private async executeSyncInternal(params: {
    dataSource?: string;
    mode: LogStorageMode;
    storageName: string;
    includeActiveToday: boolean;
    hotHoursOverride?: number;
    includeFiles: boolean;
  }): Promise<SyncExternalStorageResult> {
    const { dataSource, mode, storageName, includeActiveToday, includeFiles } = params;
    await this.resolveNamedStorage(storageName);

    const subPathRoot = normalizeStorageSubPath(
      this.configService.get(LOG_CONFIG_KEYS.EXTERNAL_STORAGE_SUB_PATH, 'dpm-logs', dataSource),
    );
    const configuredHotHours = this.configService.getNumber(LOG_CONFIG_KEYS.OFFLOAD_LOCAL_HOT_HOURS, 24, dataSource);
    const hotHours =
      params.hotHoursOverride !== undefined ? Math.max(0, params.hotHoursOverride) : Math.max(0, configuredHotHours);
    const includeDbLogs = this.configService.getBoolean(LOG_CONFIG_KEYS.EXTERNAL_INCLUDE_DB_LOGS, true, dataSource);
    const externalRetentionDays = this.configService.getNumber(LOG_CONFIG_KEYS.EXTERNAL_RETENTION_DAYS, 90, dataSource);

    const backupsRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.BACKUPS) as
      | {
          findOne?: (opts: Record<string, unknown>) => Promise<unknown>;
          find?: (opts: Record<string, unknown>) => Promise<unknown[]>;
          create?: (opts: { values: Record<string, unknown>; hooks?: boolean }) => Promise<unknown>;
          destroy?: (opts: Record<string, unknown>) => Promise<unknown>;
        }
      | undefined;

    let uploadedFiles = 0;
    let uploadedDbBatches = 0;
    let uploadedBytes = 0;
    let purgedLocalFiles = 0;
    let purgedDbRows = 0;
    let expiredRemoteDeleted = 0;
    const details: string[] = [];

    const now = Date.now();
    const todayIso = new Date(now).toISOString().slice(0, 10);
    const basePath = this.readerService.getLogBasePath();
    const safeFilterDs = dataSource ? sanitizeDataSourceSegment(dataSource) : '';

    // 1. Archive & optionally offload local log files
    const discoveredFiles: Array<{ fullPath: string; relPath: string; dsKey: string; stat: fs.Stats }> = [];
    const scanDir = async (dir: string, relPrefix = ''): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await scanDir(fullPath, relPath);
        } else if (entry.isFile() && isEligibleLocalLogFile(entry.name)) {
          const dsMatch = relPath.match(/^datasources\/([^/]+)\//);
          const fileDsKey = dsMatch?.[1] || 'main';
          if (dataSource) {
            if (dataSource === 'main' && fileDsKey !== 'main') continue;
            if (dataSource !== 'main' && fileDsKey !== safeFilterDs && fileDsKey !== dataSource) continue;
          }
          try {
            const stat = await fsp.stat(fullPath);
            if (stat.size > 0) {
              discoveredFiles.push({ fullPath, relPath, dsKey: fileDsKey, stat });
            }
          } catch {
            // Skip vanished file
          }
        }
      }
    };

    if (includeFiles) {
      await scanDir(basePath);
    }

    for (const file of discoveredFiles.slice(0, 50)) {
      const isTodayNamed = file.relPath.includes(todayIso);
      const isWithinHotWindow = hotHours > 0 && now - file.stat.mtimeMs < hotHours * 3600_000;
      if (!includeActiveToday && (isTodayNamed || isWithinHotWindow)) {
        continue;
      }

      const fingerprint = `file:${file.relPath}:${file.stat.size}:${Math.trunc(file.stat.mtimeMs)}`;
      if (mode === LOG_STORAGE_MODES.BACKUP_COPY && backupsRepo?.findOne) {
        const existing = await backupsRepo.findOne({ filter: { sourceFingerprint: fingerprint } });
        if (existing) {
          continue;
        }
      }

      const tmpGz = path.join(os.tmpdir(), `dpm_file_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.gz`);
      try {
        const alreadyGz = file.relPath.toLowerCase().endsWith('.gz');
        const metrics = await this.compressFileWithMetrics(file.fullPath, tmpGz, alreadyGz);
        const subFolder = `${subPathRoot}/${sanitizeDataSourceSegment(file.dsKey)}/${todayIso}`;
        const uploaded = await this.uploadGzipFileToStorage(
          storageName,
          subFolder,
          path.posix.basename(file.relPath),
          tmpGz,
        );

        let localPurged = false;
        if (mode === LOG_STORAGE_MODES.OFFLOAD_EXTERNAL) {
          if (isTodayNamed) {
            await fsp.truncate(file.fullPath, 0);
            localPurged = true;
            purgedLocalFiles += 1;
          } else {
            try {
              await fsp.unlink(file.fullPath);
              localPurged = true;
              purgedLocalFiles += 1;
            } catch (unlinkErr: unknown) {
              const code =
                unlinkErr && typeof unlinkErr === 'object' ? (unlinkErr as { code?: string }).code : undefined;
              if (code === 'EBUSY' || code === 'EPERM') {
                await fsp.truncate(file.fullPath, 0);
                localPurged = true;
                purgedLocalFiles += 1;
              }
            }
          }
        }

        if (backupsRepo?.create) {
          await runInternalLogWrite(
            () =>
              backupsRepo.create?.({
                values: {
                  backupType: 'log_file',
                  dataSourceKey: file.dsKey,
                  category: inferLogFileCategory(file.relPath),
                  originalName: file.relPath,
                  title: uploaded.title,
                  filename: uploaded.filename,
                  extname: uploaded.extname,
                  mimetype: 'application/gzip',
                  storagePath: uploaded.storagePath,
                  storageId: uploaded.storageId,
                  storageName,
                  storageType: uploaded.storageType,
                  sizeBytes: uploaded.sizeBytes,
                  uncompressedBytes: metrics.uncompressedBytes,
                  recordCount: metrics.lineCount,
                  sourceFingerprint: fingerprint,
                  sha256: metrics.sha256,
                  storageMode: mode,
                  localPurged,
                  sourceEndAt: new Date(file.stat.mtimeMs),
                },
                hooks: false,
              }),
          );
        }

        uploadedFiles += 1;
        uploadedBytes += uploaded.sizeBytes;
        details.push(
          `${localPurged ? 'Offloaded' : 'Backed up'} log file ${file.relPath} -> ${storageName} (${formatBytes(
            uploaded.sizeBytes,
          )})`,
        );
      } finally {
        await fsp.unlink(tmpGz).catch(() => undefined);
      }
    }

    // 2. Archive & optionally offload DB Audit Logs and Slow Queries (.jsonl.gz)
    if (includeDbLogs) {
      const cutoffDate =
        includeActiveToday || hotHours === 0 ? new Date(now + 1000) : new Date(now - hotHours * 3600_000);

      const dbTargets: Array<{
        collectionName: string;
        backupType: 'audit_jsonl' | 'slow_sql_jsonl';
        category: string;
      }> = [
        { collectionName: DPM_LOG_COLLECTIONS.AUDIT_LOGS, backupType: 'audit_jsonl', category: 'audit' },
        { collectionName: DPM_LOG_COLLECTIONS.SLOW_QUERIES, backupType: 'slow_sql_jsonl', category: 'slow_sql' },
      ];

      for (const target of dbTargets) {
        const repo = this.app.db?.getRepository?.(target.collectionName) as
          | {
              find?: (opts: Record<string, unknown>) => Promise<unknown[]>;
              destroy?: (opts: Record<string, unknown>) => Promise<unknown>;
            }
          | undefined;
        if (!repo?.find) continue;

        const filter: Record<string, unknown> = {
          createdAt: { $lt: cutoffDate },
          ...(dataSource ? { dataSourceKey: dataSource } : {}),
        };
        const rows = await repo.find({
          filter,
          sort: ['id'],
          limit: DB_OFFLOAD_BATCH_LIMIT,
        });
        if (rows.length === 0) continue;

        const plainRows = rows.map(toPlainObject);
        const ids = plainRows.map((r) => r.id).filter((id): id is number | string => id !== undefined && id !== null);
        const minId = ids[0] ?? 0;
        const maxId = ids[ids.length - 1] ?? 0;
        const dsLabel = dataSource || 'all';
        const fingerprint = `db:${target.collectionName}:${dsLabel}:${minId}-${maxId}:${plainRows.length}`;

        if (mode === LOG_STORAGE_MODES.BACKUP_COPY && backupsRepo?.findOne) {
          const existing = await backupsRepo.findOne({ filter: { sourceFingerprint: fingerprint } });
          if (existing) continue;
        }

        const tmpJsonlGz = path.join(
          os.tmpdir(),
          `dpm_${target.category}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.jsonl.gz`,
        );
        try {
          const jsonlContent = `${plainRows.map((r) => JSON.stringify(r)).join('\n')}\n`;
          const rawBuf = Buffer.from(jsonlContent, 'utf8');
          const gzBuf = zlib.gzipSync(rawBuf, { level: zlib.constants.Z_BEST_SPEED });
          const sha256 = crypto.createHash('sha256').update(gzBuf).digest('hex');
          await fsp.writeFile(tmpJsonlGz, gzBuf);

          const archiveName = `${target.category}_${sanitizeDataSourceSegment(
            dsLabel,
          )}_${todayIso}_${minId}_${maxId}.jsonl.gz`;
          const subFolder = `${subPathRoot}/${sanitizeDataSourceSegment(dsLabel)}/${todayIso}`;
          const uploaded = await this.uploadGzipFileToStorage(storageName, subFolder, archiveName, tmpJsonlGz);

          let localPurged = false;
          if (mode === LOG_STORAGE_MODES.OFFLOAD_EXTERNAL && ids.length > 0 && repo.destroy) {
            await runInternalLogWrite(() => repo.destroy?.({ filter: { id: ids } }));
            localPurged = true;
            purgedDbRows += ids.length;
          }

          const firstCreated = plainRows[0]?.createdAt ? new Date(String(plainRows[0].createdAt)) : null;
          const lastCreated = plainRows[plainRows.length - 1]?.createdAt
            ? new Date(String(plainRows[plainRows.length - 1].createdAt))
            : null;

          if (backupsRepo?.create) {
            await runInternalLogWrite(
              () =>
                backupsRepo.create?.({
                  values: {
                    backupType: target.backupType,
                    dataSourceKey: dataSource || ALL_DATASOURCES_KEY,
                    category: target.category,
                    originalName: archiveName,
                    title: uploaded.title,
                    filename: uploaded.filename,
                    extname: uploaded.extname,
                    mimetype: 'application/gzip',
                    storagePath: uploaded.storagePath,
                    storageId: uploaded.storageId,
                    storageName,
                    storageType: uploaded.storageType,
                    sizeBytes: uploaded.sizeBytes,
                    uncompressedBytes: rawBuf.length,
                    recordCount: plainRows.length,
                    sourceFingerprint: fingerprint,
                    sha256,
                    storageMode: mode,
                    localPurged,
                    sourceStartAt: firstCreated && !Number.isNaN(firstCreated.getTime()) ? firstCreated : null,
                    sourceEndAt: lastCreated && !Number.isNaN(lastCreated.getTime()) ? lastCreated : null,
                  },
                  hooks: false,
                }),
            );
          }

          uploadedDbBatches += 1;
          uploadedBytes += uploaded.sizeBytes;
          details.push(
            `${localPurged ? 'Offloaded' : 'Backed up'} ${plainRows.length} ${
              target.collectionName
            } rows -> ${storageName} (${formatBytes(uploaded.sizeBytes)})`,
          );
        } finally {
          await fsp.unlink(tmpJsonlGz).catch(() => undefined);
        }
      }
    }

    // 3. Enforce External Retention Policy (`external_retention_days`)
    if (externalRetentionDays > 0 && backupsRepo?.find && backupsRepo.destroy) {
      const expireCutoff = new Date(now - externalRetentionDays * 24 * 3600_000);
      const expiredRows = await backupsRepo.find({
        filter: {
          createdAt: { $lt: expireCutoff },
          ...(dataSource ? { dataSourceKey: dataSource } : {}),
        },
        limit: 200,
      });

      for (const rawRow of expiredRows) {
        const item = toBackupItem(toPlainObject(rawRow));
        await this.deleteStoredObject(item).catch(() => undefined);
        await runInternalLogWrite(() => backupsRepo.destroy?.({ filterByTk: item.id }));
        expiredRemoteDeleted += 1;
      }
      if (expiredRemoteDeleted > 0) {
        details.push(`Removed ${expiredRemoteDeleted} expired archive(s) from external storage (${storageName})`);
      }
    }

    return {
      executed: true,
      mode,
      storageName,
      uploadedFiles,
      uploadedDbBatches,
      uploadedBytes,
      uploadedFormatted: formatBytes(uploadedBytes),
      purgedLocalFiles,
      purgedDbRows,
      expiredRemoteDeleted,
      details,
    };
  }

  async listBackups(options: {
    dataSource?: string;
    backupType?: string;
    storageName?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ rows: LogBackupItem[]; total: number; page: number; pageSize: number }> {
    const page = Math.max(1, Math.trunc(Number(options.page) || 1));
    const pageSize = Math.min(200, Math.max(1, Math.trunc(Number(options.pageSize) || 20)));

    const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.BACKUPS) as
      | { findAndCount?: (opts: Record<string, unknown>) => Promise<[unknown[], number]> }
      | undefined;

    if (!repo?.findAndCount) {
      return { rows: [], total: 0, page, pageSize };
    }

    const clauses: Array<Record<string, unknown>> = [];
    if (options.dataSource && options.dataSource !== ALL_DATASOURCES_KEY) {
      clauses.push({
        $or: [{ dataSourceKey: options.dataSource }, { dataSourceKey: ALL_DATASOURCES_KEY }],
      });
    }
    if (options.backupType && options.backupType !== 'all') {
      clauses.push({ backupType: options.backupType });
    }
    if (options.storageName?.trim()) {
      clauses.push({ storageName: options.storageName.trim() });
    }

    const filter = clauses.length === 0 ? {} : clauses.length === 1 ? clauses[0] : { $and: clauses };
    const [rows, total] = await repo.findAndCount({
      filter,
      sort: ['-createdAt', '-id'],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return {
      rows: rows.map((r) => toBackupItem(toPlainObject(r))),
      total: Number(total || 0),
      page,
      pageSize,
    };
  }

  async getBackupById(id: number | string): Promise<LogBackupItem> {
    const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.BACKUPS) as
      | { findOne?: (opts: Record<string, unknown>) => Promise<unknown> }
      | undefined;
    const found = repo?.findOne ? await repo.findOne({ filterByTk: id }) : null;
    if (!found) {
      throw Object.assign(new Error(`Log backup #${id} not found`), { status: 404 });
    }
    return toBackupItem(toPlainObject(found));
  }

  async downloadBackupStream(
    id: number | string,
  ): Promise<{ stream: Readable; filename: string; contentType: string }> {
    const backup = await this.getBackupById(id);
    const { stream, contentType } = await this.openStoredStream(backup);
    const baseName = path.posix.basename(backup.originalName.replace(/\\/g, '/')) || backup.filename || 'log_backup.gz';
    const downloadName = baseName.endsWith('.gz') ? baseName : `${baseName}.gz`;
    return {
      stream,
      filename: downloadName,
      contentType: contentType || backup.mimetype || 'application/gzip',
    };
  }

  async previewBackupLines(
    id: number | string,
    options: { lines?: number; keyword?: string; isRegex?: boolean } = {},
  ): Promise<{
    backup: LogBackupItem;
    lines: string[];
    totalMatched: number;
    truncated: boolean;
  }> {
    const backup = await this.getBackupById(id);
    const maxLines = Math.min(2000, Math.max(10, Math.trunc(Number(options.lines) || 200)));
    const keyword = options.keyword?.trim() || '';
    let regex: RegExp | null = null;

    if (keyword && options.isRegex) {
      if (!isSafeRegexPattern(keyword)) {
        throw Object.assign(new Error('Unsafe or overly complex regular expression'), { status: 400 });
      }
      regex = new RegExp(keyword, 'i');
    }
    const lowerKw = keyword.toLowerCase();

    const { stream } = await this.openStoredStream(backup);
    const gunzip = zlib.createGunzip();
    let decompressedBytes = 0;
    let truncated = false;
    const matched: string[] = [];
    let totalMatched = 0;
    const deadline = Date.now() + 5000;

    stream.pipe(gunzip);
    gunzip.on('data', (chunk: Buffer) => {
      decompressedBytes += chunk.length;
      if (decompressedBytes > MAX_REMOTE_PREVIEW_BYTES) {
        truncated = true;
        stream.destroy();
        gunzip.destroy();
      }
    });

    const rl = readline.createInterface({ input: gunzip, crlfDelay: Infinity });
    try {
      for await (const rawLine of rl) {
        if (Date.now() > deadline) {
          truncated = true;
          break;
        }
        if (!rawLine) continue;
        const hit = regex ? regex.test(rawLine) : keyword ? rawLine.toLowerCase().includes(lowerKw) : true;
        if (hit) {
          totalMatched += 1;
          if (matched.length < maxLines) {
            matched.push(rawLine.length > 4000 ? `${rawLine.slice(0, 4000)}...` : rawLine);
          } else {
            truncated = true;
          }
        }
      }
    } catch (err: unknown) {
      if (!truncated) {
        throw err;
      }
    } finally {
      rl.close();
      stream.destroy();
      gunzip.destroy();
    }

    return {
      backup,
      lines: matched,
      totalMatched,
      truncated,
    };
  }

  async deleteBackup(id: number | string): Promise<void> {
    const backup = await this.getBackupById(id);
    await this.deleteStoredObject(backup).catch(() => undefined);

    const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.BACKUPS) as
      | { destroy?: (opts: Record<string, unknown>) => Promise<unknown> }
      | undefined;
    if (repo?.destroy) {
      await runInternalLogWrite(() => repo.destroy?.({ filterByTk: id }));
    }
  }

  async restoreDbBackup(id: number | string): Promise<{ restoredCount: number; collectionName: string }> {
    const backup = await this.getBackupById(id);
    if (backup.backupType !== 'audit_jsonl' && backup.backupType !== 'slow_sql_jsonl') {
      throw Object.assign(new Error('Only audit_jsonl and slow_sql_jsonl backups can be restored into DB tables'), {
        status: 400,
      });
    }

    const collectionName =
      backup.backupType === 'audit_jsonl' ? DPM_LOG_COLLECTIONS.AUDIT_LOGS : DPM_LOG_COLLECTIONS.SLOW_QUERIES;
    const col = this.app.db?.getCollection?.(collectionName) as
      | {
          model?: {
            bulkCreate?: (
              records: Array<Record<string, unknown>>,
              opts: { hooks: boolean; ignoreDuplicates?: boolean },
            ) => Promise<unknown[]>;
          };
        }
      | undefined;
    const repo = this.app.db?.getRepository?.(collectionName) as
      | { create?: (opts: { values: Record<string, unknown>; hooks?: boolean }) => Promise<unknown> }
      | undefined;

    const { stream } = await this.openStoredStream(backup);
    const gunzip = zlib.createGunzip();
    stream.pipe(gunzip);
    const rl = readline.createInterface({ input: gunzip, crlfDelay: Infinity });

    let restoredCount = 0;
    let batch: Array<Record<string, unknown>> = [];

    const flushBatch = async (items: Array<Record<string, unknown>>): Promise<void> => {
      if (items.length === 0) return;
      await runInternalLogWrite(async () => {
        if (col?.model?.bulkCreate) {
          await col.model.bulkCreate(items, { hooks: false, ignoreDuplicates: true });
          restoredCount += items.length;
        } else if (repo?.create) {
          for (const vals of items) {
            await repo.create({ values: vals, hooks: false });
            restoredCount += 1;
          }
        }
      });
    };

    try {
      for await (const line of rl) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>;
          const rest = { ...parsed };
          delete rest.id;
          batch.push(rest);
          if (batch.length >= MAX_RESTORE_BATCH) {
            await flushBatch(batch);
            batch = [];
          }
        } catch {
          // Skip malformed line
        }
      }
      if (batch.length > 0) {
        await flushBatch(batch);
      }
    } finally {
      rl.close();
      stream.destroy();
      gunzip.destroy();
    }

    return { restoredCount, collectionName };
  }
}
