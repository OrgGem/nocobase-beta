// SPDX-License-Identifier: Apache-2.0

import { getLoggerFilePath } from '@nocobase/logger';
import type { Application } from '@nocobase/server';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { ALL_DATASOURCES_KEY } from '../constants/logs';

export interface LogFileInfo {
  name: string;
  relativePath: string;
  sizeBytes: number;
  sizeFormatted: string;
  mtime: string;
  mtimeMs: number;
  category: string;
  dataSourceKey: string;
}

export interface ReadLogOptions {
  fileName: string;
  lines?: number;
  keyword?: string;
  level?: string;
  isRegex?: boolean;
  reverse?: boolean;
  timeoutMs?: number;
}

export interface TailLogOptions {
  fileName: string;
  offsetBytes?: number;
  maxBytes?: number;
}

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]|\x1B\[[0-9;]*[a-zA-Z]/g;

// Reject nested quantifiers such as (a+)+, (\d*)*, (?:x+){2,} to prevent catastrophic backtracking (ReDoS)
const DANGEROUS_REGEX_PATTERN = /\((?:[^()\\]|\\.)*[+*][^()]*\)[+*{]|\((?:[^()\\]|\\.)*\{\d+,?\d*\}[^()]*\)[+*{]/;

const MAX_SCAN_MS = 10_000;

export function isSafeRegexPattern(pattern: string): boolean {
  return pattern.length <= 200 && !DANGEROUS_REGEX_PATTERN.test(pattern);
}

export function cleanAnsi(str: string): string {
  return str ? str.replace(ANSI_REGEX, '') : '';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${parseFloat((bytes / Math.pow(k, idx)).toFixed(2))} ${sizes[idx]}`;
}

export function sanitizeDataSourceSegment(dataSourceKey: string): string {
  const cleaned = dataSourceKey.trim().replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned || 'main';
}

function formatDateYmd(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class LogReaderService {
  private app: Application;
  private ensuredDirs = new Set<string>();

  constructor(app: Application) {
    this.app = app;
  }

  getLogBasePath(): string {
    return getLoggerFilePath(this.app.name || 'main');
  }

  resolveSafeLogPath(fileName: string): string {
    const basePath = path.resolve(this.getLogBasePath());
    let cleanName = typeof fileName === 'string' ? fileName.trim() : '';
    try {
      cleanName = decodeURIComponent(cleanName);
    } catch {
      // Keep original string if percent decoding fails
    }
    cleanName = cleanName.replace(/^[\\/]+/, '');
    const resolved = path.resolve(basePath, cleanName);
    if (resolved === basePath || !resolved.startsWith(basePath + path.sep)) {
      throw Object.assign(new Error(`Log file not found: ${fileName}`), { status: 404 });
    }
    return resolved;
  }

  public detectCategory(fileName: string, relativePath?: string): string {
    const fullRelative = (relativePath || fileName || '').replace(/\\/g, '/').toLowerCase();
    const baseName = (fileName || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';

    if (baseName.startsWith('system_error') || fullRelative.includes('system_error')) return 'Error';
    if (fullRelative.startsWith('datasources/')) {
      return baseName.startsWith('sql') ? 'SQL' : 'DataSource';
    }
    if (fullRelative.includes('workflow')) return 'Workflow';
    if (fullRelative.includes('notification')) return 'Notification';
    if (baseName.startsWith('sql') || fullRelative.includes('/sql/')) return 'SQL';
    if (baseName.startsWith('request') || fullRelative.includes('/request/')) return 'Request';
    if (baseName.startsWith('system') || fullRelative.includes('/system/')) return 'System';
    return 'Custom';
  }

  public detectFileDataSource(relativePath: string): string {
    const normalized = relativePath.replace(/\\/g, '/');
    const match = normalized.match(/^datasources\/([^/]+)\//);
    if (match && match[1]) {
      return match[1];
    }
    return 'main';
  }

  async appendDataSourceLog(dataSourceKey: string, streamName: 'sql' | 'operations', line: string): Promise<void> {
    if (!dataSourceKey) return;
    try {
      const safeKey = sanitizeDataSourceSegment(dataSourceKey);
      const dir = path.join(this.getLogBasePath(), 'datasources', safeKey);
      if (!this.ensuredDirs.has(dir)) {
        await fsp.mkdir(dir, { recursive: true });
        this.ensuredDirs.add(dir);
      }
      const filePath = path.join(dir, `${streamName}_${formatDateYmd()}.log`);
      await fsp.appendFile(filePath, `${line}\n`, 'utf8');
    } catch {
      // File logging for external datasources is best-effort and must never fail business queries
    }
  }

  async listFiles(dataSourceKey?: string, includeSharedSystemLogs = true): Promise<LogFileInfo[]> {
    const basePath = this.getLogBasePath();
    const result: LogFileInfo[] = [];

    const scanDir = async (currentDir: string, relativeDir = ''): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fsp.readdir(currentDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        const relPath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await scanDir(fullPath, relPath);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.log')) {
          try {
            const stat = await fsp.stat(fullPath);
            const detectedDs = this.detectFileDataSource(relPath);
            result.push({
              name: entry.name,
              relativePath: relPath,
              sizeBytes: stat.size,
              sizeFormatted: formatBytes(stat.size),
              mtime: stat.mtime.toISOString(),
              mtimeMs: stat.mtimeMs,
              category: this.detectCategory(entry.name, relPath),
              dataSourceKey: detectedDs,
            });
          } catch {
            // Skip transiently unlinked files
          }
        }
      }
    };

    await scanDir(basePath);
    result.sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (!dataSourceKey || dataSourceKey === ALL_DATASOURCES_KEY) {
      return result;
    }

    const safeTarget = sanitizeDataSourceSegment(dataSourceKey);
    if (dataSourceKey === 'main') {
      return result.filter((f) => f.dataSourceKey === 'main' || f.relativePath.startsWith('datasources/main/'));
    }

    return result.filter((f) => {
      if (f.dataSourceKey === dataSourceKey || f.dataSourceKey === safeTarget) {
        return true;
      }
      if (
        includeSharedSystemLogs &&
        f.dataSourceKey === 'main' &&
        (f.category === 'Request' || f.category === 'Error')
      ) {
        return true;
      }
      return false;
    });
  }

  async readLogLines(options: ReadLogOptions): Promise<{
    lines: string[];
    totalMatched: number;
    totalSize: number;
    truncated?: boolean;
  }> {
    const targetFile = this.resolveSafeLogPath(options.fileName);
    if (!fs.existsSync(targetFile)) {
      throw Object.assign(new Error(`Log file not found: ${options.fileName}`), { status: 404 });
    }

    const stat = await fsp.stat(targetFile);
    const maxLines = options.lines && options.lines > 0 ? Math.min(options.lines, 5000) : 500;
    const keyword = options.keyword?.trim().slice(0, 200);
    const level = options.level?.trim().toUpperCase();

    let regex: RegExp | null = null;
    if (keyword) {
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      try {
        if (options.isRegex && isSafeRegexPattern(keyword)) {
          regex = new RegExp(keyword, 'i');
        } else {
          regex = new RegExp(escaped, 'i');
        }
      } catch {
        regex = new RegExp(escaped, 'i');
      }
    }

    return new Promise((resolve, reject) => {
      const fileStream = fs.createReadStream(targetFile, { encoding: 'utf8' });
      const rl = readline.createInterface({
        input: fileStream,
        crlfDelay: Infinity,
      });

      const collectedLines: string[] = [];
      let totalMatched = 0;
      let linesScanned = 0;
      let truncated = false;
      let isClosed = false;
      let hasError = false;
      const scanStart = Date.now();
      const timeBudget = typeof options.timeoutMs === 'number' ? options.timeoutMs : MAX_SCAN_MS;

      const safeCleanup = () => {
        isClosed = true;
        try {
          rl.close();
        } catch {
          // Ignore close errors
        }
        if (!fileStream.destroyed) {
          fileStream.destroy();
        }
      };

      rl.on('line', (rawLine: string) => {
        if (truncated || isClosed) return;
        linesScanned += 1;
        if ((linesScanned & 127) === 0 && Date.now() - scanStart > timeBudget) {
          truncated = true;
          safeCleanup();
          return;
        }

        const line = cleanAnsi(rawLine);
        if (!line.trim()) return;

        let matched = true;
        if (level && level !== 'ALL') {
          const upper = line.toUpperCase();
          if (
            !upper.includes(`[${level}]`) &&
            !upper.includes(`"${level}"`) &&
            !upper.includes(` ${level} `) &&
            !upper.includes(`LEVEL=${level}`) &&
            !upper.includes(`LEVEL="${level}"`)
          ) {
            matched = false;
          }
        }

        if (matched && regex) {
          const probe = line.length > 4096 ? line.slice(0, 4096) : line;
          if (!regex.test(probe)) {
            matched = false;
          }
        }

        if (matched) {
          totalMatched += 1;
          collectedLines.push(line);
          if (collectedLines.length > maxLines * 2) {
            collectedLines.splice(0, maxLines);
          }
        }
      });

      rl.on('close', () => {
        safeCleanup();
        if (hasError) return;
        const finalLines = collectedLines.slice(-maxLines);
        if (options.reverse) {
          finalLines.reverse();
        }
        resolve({
          lines: finalLines,
          totalMatched,
          totalSize: stat.size,
          ...(truncated ? { truncated: true } : {}),
        });
      });

      rl.on('error', (err) => {
        hasError = true;
        safeCleanup();
        reject(err);
      });

      fileStream.on('error', (err) => {
        hasError = true;
        safeCleanup();
        reject(err);
      });
    });
  }

  async tailLog(options: TailLogOptions): Promise<{
    lines: string[];
    newOffset: number;
    hasMore: boolean;
    fileSize: number;
  }> {
    const targetFile = this.resolveSafeLogPath(options.fileName);
    if (!fs.existsSync(targetFile)) {
      throw Object.assign(new Error(`Log file not found: ${options.fileName}`), { status: 404 });
    }

    const stat = await fsp.stat(targetFile);
    const fileSize = stat.size;
    const maxBytes = options.maxBytes && options.maxBytes > 0 ? Math.min(options.maxBytes, 1024 * 1024) : 256 * 1024;
    let offset = options.offsetBytes && options.offsetBytes > 0 ? options.offsetBytes : 0;

    if (offset > fileSize) {
      offset = 0;
    }
    if (offset === 0 && fileSize > 64 * 1024) {
      offset = fileSize - 64 * 1024;
    }

    if (fileSize - offset <= 0) {
      return { lines: [], newOffset: fileSize, hasMore: false, fileSize };
    }

    // Read from the byte before `offset`: it is '\n' exactly when `offset` starts a line.
    const start = offset > 0 ? offset - 1 : 0;
    const bytesToRead = Math.min(fileSize - start, maxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    const fd = await fsp.open(targetFile, 'r');
    try {
      await fd.read(buffer, 0, bytesToRead, start);
    } finally {
      await fd.close();
    }

    // Skip a partial first line (after a seek into the middle of the file) and stop after the last complete line,
    // so a line still being written is returned whole on the next poll instead of being split and half-dropped.
    const firstNewline = buffer.indexOf(0x0a);
    const begin = offset > 0 ? (firstNewline === -1 ? buffer.length : firstNewline + 1) : 0;
    const lastNewline = buffer.lastIndexOf(0x0a);
    let end = lastNewline >= begin ? lastNewline + 1 : begin;
    if (end === begin && start + buffer.length < fileSize) {
      // A single line longer than maxBytes: move past it rather than stalling.
      end = buffer.length;
    }

    const lines = buffer
      .subarray(begin, end)
      .toString('utf8')
      .split(/\r?\n/)
      .map(cleanAnsi)
      .filter((line) => line.trim().length > 0);
    const newOffset = start + end;

    return {
      lines,
      newOffset,
      hasMore: newOffset < fileSize,
      fileSize,
    };
  }

  async clearFile(fileName: string): Promise<boolean> {
    const targetFile = this.resolveSafeLogPath(fileName);
    if (!fs.existsSync(targetFile)) {
      throw Object.assign(new Error(`Log file not found: ${fileName}`), { status: 404 });
    }
    await fsp.truncate(targetFile, 0);
    return true;
  }

  async deleteFile(fileName: string): Promise<boolean> {
    const targetFile = this.resolveSafeLogPath(fileName);
    if (!fs.existsSync(targetFile)) {
      throw Object.assign(new Error(`Log file not found: ${fileName}`), { status: 404 });
    }
    try {
      await fsp.unlink(targetFile);
    } catch (error: unknown) {
      const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined;
      if (code === 'EBUSY' || code === 'EPERM') {
        await fsp.truncate(targetFile, 0);
      } else {
        throw error;
      }
    }
    return true;
  }
}
