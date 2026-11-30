// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { ALL_DATASOURCES_KEY, DPM_LOG_COLLECTIONS } from '../constants/logs';
import { cleanAnsi, type LogReaderService } from './log-reader.service';

export interface TraceTimelineEvent {
  type: 'inbound' | 'sql' | 'audit' | 'system' | 'error' | 'outbound';
  time: string;
  timestamp: number;
  durationMs?: number;
  dataSourceKey?: string;
  title: string;
  detail?: string;
  extra?: Record<string, unknown>;
}

export interface TraceSummaryItem {
  reqId: string;
  dataSourceKey: string;
  method: string;
  path: string;
  collectionName: string;
  actionName: string;
  username: string;
  statusCode: number;
  durationMs: number;
  createdAt: string;
}

export interface TraceResult {
  reqId: string;
  found: boolean;
  summary: {
    dataSourceKey?: string;
    method?: string;
    path?: string;
    collectionName?: string;
    actionName?: string;
    username?: string;
    userId?: string | number;
    ip?: string;
    statusCode?: number;
    durationMs?: number;
    startTime?: string;
    isError?: boolean;
    errorMessage?: string;
  };
  timeline: TraceTimelineEvent[];
  rawLogs: Array<{ file: string; line: string; time?: string; level?: string; dataSourceKey?: string }>;
}

interface RowLike {
  get?: (field: string) => unknown;
  [key: string]: unknown;
}

function readField(row: RowLike, key: string): unknown {
  return typeof row.get === 'function' ? row.get(key) : row[key];
}

export class SimpleLRUCache<K, V extends { expireAt?: number }> {
  private cache = new Map<K, V>();
  private readonly maxCapacity: number;

  constructor(maxCapacity = 500) {
    this.maxCapacity = maxCapacity;
  }

  get(key: K): V | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (entry.expireAt !== undefined && entry.expireAt <= Date.now()) {
      this.cache.delete(key);
      return undefined;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry;
  }

  set(key: K, value: V): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, value);
    while (this.cache.size > this.maxCapacity) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  clear(): void {
    this.cache.clear();
  }
}

export class TraceService {
  private app: Application;
  private readerService: LogReaderService;
  private traceCache: SimpleLRUCache<string, { data: TraceResult; expireAt: number }>;

  constructor(app: Application, readerService: LogReaderService, maxCacheSize = 400) {
    this.app = app;
    this.readerService = readerService;
    this.traceCache = new SimpleLRUCache(maxCacheSize);
  }

  private extractTime(line: string): { timeStr: string; timestamp: number } | null {
    const match = line.match(/(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z)?)/);
    if (!match) return null;
    const isoCandidate = match[1].includes('T') ? match[1] : match[1].replace(' ', 'T');
    const ts = new Date(isoCandidate).getTime();
    return Number.isNaN(ts) ? null : { timeStr: match[1], timestamp: ts };
  }

  private async readTailLines(absPath: string, maxBytes = 256 * 1024): Promise<string[]> {
    try {
      const stat = await fsp.stat(absPath);
      if (stat.size === 0) return [];
      const bytesToRead = Math.min(stat.size, maxBytes);
      const offset = stat.size - bytesToRead;
      const buffer = Buffer.alloc(bytesToRead);

      const fd = await fsp.open(absPath, 'r');
      try {
        await fd.read(buffer, 0, bytesToRead, offset);
      } finally {
        await fd.close();
      }

      const lines = buffer.toString('utf8').split(/\r?\n/);
      if (offset > 0 && lines.length > 1) {
        lines.shift();
      }
      return lines;
    } catch {
      return [];
    }
  }

  async getRecentTraces(dataSourceKey?: string, limit = 30): Promise<TraceSummaryItem[]> {
    const list: TraceSummaryItem[] = [];
    const seenReqIds = new Set<string>();
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const filterByDs = Boolean(dataSourceKey && dataSourceKey !== ALL_DATASOURCES_KEY);

    try {
      const repo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AUDIT_LOGS) as
        | { find?: (opts: Record<string, unknown>) => Promise<RowLike[]> }
        | undefined;
      if (repo?.find) {
        const records = await repo.find({
          ...(filterByDs ? { filter: { dataSourceKey } } : {}),
          sort: ['-createdAt'],
          limit: safeLimit * 2,
        });

        for (const r of records) {
          const reqId = String(readField(r, 'reqId') || '');
          if (!reqId || seenReqIds.has(reqId)) continue;
          seenReqIds.add(reqId);
          const createdRaw = readField(r, 'createdAt');
          const createdAt =
            createdRaw instanceof Date ? createdRaw.toISOString() : String(createdRaw || new Date().toISOString());

          list.push({
            reqId,
            dataSourceKey: String(readField(r, 'dataSourceKey') || 'main'),
            method: String(readField(r, 'method') || 'POST'),
            path: String(readField(r, 'path') || ''),
            collectionName: String(readField(r, 'collectionName') || ''),
            actionName: String(readField(r, 'actionName') || ''),
            username: String(readField(r, 'userUsername') || 'Anonymous'),
            statusCode: Number(readField(r, 'statusCode') || 200),
            durationMs: Number(readField(r, 'durationMs') || 0),
            createdAt,
          });
          if (list.length >= safeLimit) {
            return list;
          }
        }
      }
    } catch {
      // Fall through to file sampling
    }

    try {
      const files = await this.readerService.listFiles(dataSourceKey, true);
      const candidateFile = files.find((f) => f.category === 'Request' || f.category === 'DataSource');
      if (candidateFile) {
        const absPath = path.join(this.readerService.getLogBasePath(), candidateFile.relativePath);
        const lines = await this.readTailLines(absPath, 256 * 1024);

        for (let i = lines.length - 1; i >= 0; i -= 1) {
          const line = lines[i];
          if (!line || !line.includes('reqId=')) continue;
          const reqMatch = line.match(/reqId=([A-Za-z0-9_-]+)/);
          if (!reqMatch) continue;
          const reqId = reqMatch[1];
          if (seenReqIds.has(reqId)) continue;
          seenReqIds.add(reqId);

          const methodMatch = line.match(/method=([A-Z]+)/i);
          const pathMatch = line.match(/path=([^\s]+)/i);
          const statusMatch = line.match(/status=(\d+)/i);
          const costMatch = line.match(/cost=(\d+)/i);
          const userMatch = line.match(/username=([^\s]+)/i);
          const timeInfo = this.extractTime(line);

          list.push({
            reqId,
            dataSourceKey: candidateFile.dataSourceKey || 'main',
            method: methodMatch ? methodMatch[1] : 'GET',
            path: pathMatch ? pathMatch[1] : '',
            collectionName: '',
            actionName: '',
            username: userMatch ? userMatch[1] : 'Anonymous',
            statusCode: statusMatch ? parseInt(statusMatch[1], 10) : 200,
            durationMs: costMatch ? parseInt(costMatch[1], 10) : 0,
            createdAt: timeInfo?.timeStr || new Date().toISOString(),
          });

          if (list.length >= safeLimit) break;
        }
      }
    } catch {
      // Ignore file read errors
    }

    return list.slice(0, safeLimit);
  }

  private async searchReqIdInFile(
    absPath: string,
    relativePath: string,
    fileDataSourceKey: string,
    cleanReqId: string,
    maxCollect = 100,
  ): Promise<Array<{ file: string; line: string; time?: string; level?: string; dataSourceKey?: string }>> {
    const matched: Array<{ file: string; line: string; time?: string; level?: string; dataSourceKey?: string }> = [];
    try {
      const stat = await fsp.stat(absPath);
      if (stat.size === 0) return [];

      const classifyLine = (rawLine: string) => {
        const cleaned = cleanAnsi(rawLine).trim();
        if (!cleaned) return null;
        const timeInfo = this.extractTime(cleaned);
        let level = 'info';
        if (/\[error\]|level=error|"level":"error"/i.test(cleaned)) level = 'error';
        else if (/\[warn\]|level=warn|"level":"warn"/i.test(cleaned)) level = 'warn';
        else if (/\[debug\]|level=debug|"level":"debug"/i.test(cleaned)) level = 'debug';
        return {
          file: relativePath,
          line: cleaned,
          time: timeInfo?.timeStr,
          level,
          dataSourceKey: fileDataSourceKey,
        };
      };

      if (stat.size > 2 * 1024 * 1024) {
        const tailLines = await this.readTailLines(absPath, 512 * 1024);
        for (const rawLine of tailLines) {
          if (rawLine.includes(cleanReqId)) {
            const parsed = classifyLine(rawLine);
            if (parsed) matched.push(parsed);
          }
        }
        if (matched.length > 0) return matched.slice(0, maxCollect);
      }

      await new Promise<void>((resolve) => {
        const stream = fs.createReadStream(absPath, { encoding: 'utf8' });
        const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
        rl.on('line', (rawLine: string) => {
          if (rawLine.includes(cleanReqId)) {
            const parsed = classifyLine(rawLine);
            if (parsed) {
              matched.push(parsed);
              if (matched.length >= maxCollect) {
                rl.close();
                stream.destroy();
              }
            }
          }
        });
        rl.on('close', () => resolve());
        rl.on('error', () => resolve());
        stream.on('error', () => resolve());
      });
    } catch {
      // Ignore unreadable files
    }
    return matched;
  }

  async getTrace(reqId: string): Promise<TraceResult> {
    const cleanReqId = reqId ? reqId.trim() : '';
    if (!cleanReqId) {
      return { reqId: '', found: false, summary: {}, timeline: [], rawLogs: [] };
    }

    const cached = this.traceCache.get(cleanReqId);
    if (cached && cached.expireAt > Date.now()) {
      return cached.data;
    }

    let auditRecord: RowLike | null = null;
    let slowRecords: RowLike[] = [];

    try {
      const auditRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.AUDIT_LOGS) as
        | { findOne?: (opts: { filter: Record<string, unknown> }) => Promise<RowLike | null> }
        | undefined;
      if (auditRepo?.findOne) {
        auditRecord = await auditRepo.findOne({ filter: { reqId: cleanReqId } });
      }
    } catch {
      auditRecord = null;
    }

    try {
      const slowRepo = this.app.db?.getRepository?.(DPM_LOG_COLLECTIONS.SLOW_QUERIES) as
        | { find?: (opts: Record<string, unknown>) => Promise<RowLike[]> }
        | undefined;
      if (slowRepo?.find) {
        slowRecords = await slowRepo.find({ filter: { reqId: cleanReqId }, sort: ['createdAt'], limit: 50 });
      }
    } catch {
      slowRecords = [];
    }

    const rawLogs: TraceResult['rawLogs'] = [];
    try {
      const basePath = this.readerService.getLogBasePath();
      const allFiles = await this.readerService.listFiles(ALL_DATASOURCES_KEY);
      const relevant = allFiles.filter((f) => ['Request', 'SQL', 'System', 'Error', 'DataSource'].includes(f.category));
      let targets = relevant.slice(0, 6);

      const createdAtVal = auditRecord ? readField(auditRecord, 'createdAt') : undefined;
      if (createdAtVal) {
        const dt = new Date(String(createdAtVal));
        if (!Number.isNaN(dt.getTime())) {
          const dayStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
            dt.getDate(),
          ).padStart(2, '0')}`;
          const sameDay = relevant.filter((f) => f.relativePath.includes(dayStr));
          if (sameDay.length > 0) {
            targets = sameDay.slice(0, 6);
          }
        }
      }

      const batches = await Promise.all(
        targets.map((fileInfo) => {
          const absPath = path.join(basePath, fileInfo.relativePath);
          if (!fs.existsSync(absPath)) return Promise.resolve([]);
          return this.searchReqIdInFile(absPath, fileInfo.relativePath, fileInfo.dataSourceKey, cleanReqId, 100);
        }),
      );
      for (const batch of batches) {
        rawLogs.push(...batch);
      }
    } catch {
      // Ignore file scan errors
    }

    const auditCreated = auditRecord ? readField(auditRecord, 'createdAt') : undefined;
    const auditStartMs = auditCreated ? new Date(String(auditCreated)).getTime() : Date.now();
    const auditStatus = auditRecord ? Number(readField(auditRecord, 'statusCode') || 200) : undefined;
    const auditDuration = auditRecord ? Number(readField(auditRecord, 'durationMs') || 0) : undefined;
    const auditDsKey = auditRecord ? String(readField(auditRecord, 'dataSourceKey') || 'main') : undefined;
    const auditErrMsg = auditRecord ? (readField(auditRecord, 'errorMessage') as string | undefined) : undefined;

    const summary: TraceResult['summary'] = {
      dataSourceKey: auditDsKey,
      method: auditRecord ? String(readField(auditRecord, 'method') || '') : undefined,
      path: auditRecord ? String(readField(auditRecord, 'path') || '') : undefined,
      collectionName: auditRecord ? String(readField(auditRecord, 'collectionName') || '') : undefined,
      actionName: auditRecord ? String(readField(auditRecord, 'actionName') || '') : undefined,
      username: auditRecord ? String(readField(auditRecord, 'userUsername') || '') : undefined,
      userId: auditRecord ? (readField(auditRecord, 'userId') as string | number | undefined) : undefined,
      ip: auditRecord ? String(readField(auditRecord, 'ip') || '') : undefined,
      statusCode: auditStatus,
      durationMs: auditDuration,
      startTime: auditCreated ? new Date(String(auditCreated)).toISOString() : undefined,
      isError: auditStatus !== undefined ? auditStatus >= 400 : false,
      errorMessage: auditErrMsg || undefined,
    };

    const timeline: TraceTimelineEvent[] = [];

    if (auditRecord) {
      timeline.push({
        type: 'inbound',
        title: `HTTP Inbound: ${summary.method || 'REQUEST'} ${summary.path || ''}`,
        time: new Date(auditStartMs).toISOString(),
        timestamp: auditStartMs,
        dataSourceKey: auditDsKey,
        detail: `User: ${summary.username || 'Anonymous'} | IP: ${summary.ip || '-'} | DataSource: ${
          auditDsKey || 'main'
        }`,
        extra: {
          params: readField(auditRecord, 'params'),
          userAgent: readField(auditRecord, 'userAgent'),
        },
      });
    }

    for (const slow of slowRecords) {
      const slowCreated = readField(slow, 'createdAt');
      const ts = slowCreated ? new Date(String(slowCreated)).getTime() : auditStartMs;
      const dsKey = String(readField(slow, 'dataSourceKey') || 'main');
      const dur = Number(readField(slow, 'durationMs') || 0);
      timeline.push({
        type: 'sql',
        title: `Slow Query [${dsKey}] (${dur} ms)`,
        time: new Date(ts).toISOString(),
        timestamp: ts,
        durationMs: dur,
        dataSourceKey: dsKey,
        detail: String(readField(slow, 'sqlText') || ''),
      });
    }

    for (const item of rawLogs) {
      const timeInfo = this.extractTime(item.line);
      const ts = timeInfo?.timestamp || auditStartMs;
      const displayTime = timeInfo?.timeStr || new Date(ts).toISOString();

      if (/Executing \(default\):|sql=|SELECT |INSERT |UPDATE |DELETE /i.test(item.line)) {
        const durMatch = item.line.match(/(?:cost=)?(\d+(?:\.\d+)?)\s*ms/i);
        timeline.push({
          type: 'sql',
          title: `Query Log [${item.file}]`,
          time: displayTime,
          timestamp: ts,
          durationMs: durMatch ? parseFloat(durMatch[1]) : undefined,
          dataSourceKey: item.dataSourceKey,
          detail: item.line,
        });
      } else if (item.level === 'error') {
        timeline.push({
          type: 'error',
          title: `Error Log [${item.file}]`,
          time: displayTime,
          timestamp: ts,
          dataSourceKey: item.dataSourceKey,
          detail: item.line,
        });
      } else {
        timeline.push({
          type: 'system',
          title: `Log Entry [${item.file}]`,
          time: displayTime,
          timestamp: ts,
          dataSourceKey: item.dataSourceKey,
          detail: item.line,
        });
      }
    }

    const diffVal = auditRecord ? readField(auditRecord, 'diff') : null;
    if (auditRecord && diffVal && typeof diffVal === 'object') {
      const diffKeys = Object.keys(diffVal as Record<string, unknown>);
      const midTs = auditStartMs + Math.floor((auditDuration || 10) / 2);
      timeline.push({
        type: 'audit',
        title: `Audit Diff: ${summary.collectionName || ''} (${summary.actionName || ''})`,
        time: new Date(midTs).toISOString(),
        timestamp: midTs,
        dataSourceKey: auditDsKey,
        detail: `Record: ${String(readField(auditRecord, 'recordId') || '-')} | Changed fields: ${
          diffKeys.join(', ') || 'none'
        }`,
        extra: {
          beforeData: readField(auditRecord, 'beforeData'),
          afterData: readField(auditRecord, 'afterData'),
          diff: diffVal,
        },
      });
    }

    if (auditRecord) {
      const endTs = auditStartMs + (auditDuration || 0);
      timeline.push({
        type: 'outbound',
        title: `HTTP Outbound: ${auditStatus ?? 200} (${auditDuration ?? 0} ms)`,
        time: new Date(endTs).toISOString(),
        timestamp: endTs,
        durationMs: auditDuration,
        dataSourceKey: auditDsKey,
        detail:
          (auditStatus ?? 200) < 400
            ? 'Request completed successfully'
            : `Request failed: ${auditErrMsg || `HTTP ${auditStatus}`}`,
      });
    }

    timeline.sort((a, b) => a.timestamp - b.timestamp);

    const result: TraceResult = {
      reqId: cleanReqId,
      found: Boolean(auditRecord) || slowRecords.length > 0 || rawLogs.length > 0,
      summary,
      timeline,
      rawLogs,
    };

    this.traceCache.set(cleanReqId, {
      data: result,
      expireAt: Date.now() + 30_000,
    });

    return result;
  }
}
