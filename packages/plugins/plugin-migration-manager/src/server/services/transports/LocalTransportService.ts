/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { MAX_BUNDLE_BYTES } from '../../../shared/constants';
import type { LocalTransportTarget, MigrationBundle, TransportArtifactMeta } from '../../../shared/types';
import { canonicalJsonStringify, sanitizeArchiveFilename } from '../../../shared/validators';

export function serializeBundleBuffer(bundle: MigrationBundle, compress = false): Buffer {
  const json = canonicalJsonStringify(bundle, 2);
  const rawBuf = Buffer.from(json, 'utf8');
  if (rawBuf.length > MAX_BUNDLE_BYTES) {
    throw new Error(`Migration bundle exceeds maximum size (${MAX_BUNDLE_BYTES} bytes)`);
  }
  return compress ? zlib.gzipSync(rawBuf) : rawBuf;
}

export function parseBundleBuffer(input: Buffer | string): MigrationBundle {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  if (buf.length > MAX_BUNDLE_BYTES) {
    throw new Error(`Migration bundle exceeds maximum size (${MAX_BUNDLE_BYTES} bytes)`);
  }
  const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  const decoded = isGzip ? zlib.gunzipSync(buf, { maxOutputLength: MAX_BUNDLE_BYTES }) : buf;
  const parsed = JSON.parse(decoded.toString('utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid migration bundle JSON structure');
  }
  return parsed as MigrationBundle;
}

export interface LocalArchiveItem {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export class LocalTransportService {
  private readonly archiveDir: string;

  constructor(baseStorageDir?: string) {
    const root = baseStorageDir || process.env.NOCOBASE_STORAGE_PATH || path.join(process.cwd(), 'storage');
    this.archiveDir = path.resolve(root, 'migration-manager', 'packages');
  }

  getArchiveDirectory(): string {
    return this.archiveDir;
  }

  private resolveSafeArchivePath(rawFilename: string): { filename: string; fullPath: string } {
    const filename = sanitizeArchiveFilename(rawFilename);
    const fullPath = path.resolve(this.archiveDir, filename);
    const rel = path.relative(this.archiveDir, fullPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Archive path escapes package directory');
    }
    return { filename, fullPath };
  }

  async saveBundle(
    bundle: MigrationBundle,
    target?: LocalTransportTarget,
  ): Promise<{ meta: TransportArtifactMeta; buffer: Buffer }> {
    await fsp.mkdir(this.archiveDir, { recursive: true });
    const wantCompress = Boolean(target?.compress) || Boolean(target?.filename?.endsWith('.json.gz'));
    let filename = sanitizeArchiveFilename(target?.filename);
    if (wantCompress && !filename.endsWith('.json.gz')) {
      filename = filename.replace(/\.json$/i, '') + '.json.gz';
    }
    const { fullPath } = this.resolveSafeArchivePath(filename);
    const buffer = serializeBundleBuffer(bundle, wantCompress);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    const tempPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tempPath, buffer);
    await fsp.rename(tempPath, fullPath);

    return {
      buffer,
      meta: {
        channel: 'local',
        path: filename,
        filename,
        sha256,
        sizeBytes: buffer.length,
        createdAt: new Date().toISOString(),
      },
    };
  }

  async loadBundleFromArchive(rawFilename: string): Promise<MigrationBundle> {
    const { fullPath } = this.resolveSafeArchivePath(rawFilename);
    const stat = await fsp.stat(fullPath);
    if (stat.size > MAX_BUNDLE_BYTES) {
      throw new Error(`Archive "${rawFilename}" exceeds maximum allowed size`);
    }
    const buf = await fsp.readFile(fullPath);
    return parseBundleBuffer(buf);
  }

  async listArchives(): Promise<LocalArchiveItem[]> {
    try {
      const entries = await fsp.readdir(this.archiveDir, { withFileTypes: true });
      const items: LocalArchiveItem[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith('.json') && !entry.name.endsWith('.json.gz')) continue;
        const stat = await fsp.stat(path.join(this.archiveDir, entry.name));
        items.push({
          filename: entry.name,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      }
      return items.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    } catch {
      return [];
    }
  }
}
