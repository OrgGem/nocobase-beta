/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Database } from '@nocobase/database';
import { MASK } from '../../constants';

export interface RequestLogEntry {
  requestId: string;
  routeId?: number | null;
  routeName?: string | null;
  direction?: string | null;
  method?: string | null;
  path?: string | null;
  partnerId?: number | null;
  apiKeyId?: number | null;
  userId?: number | null;
  roleName?: string | null;
  clientIp?: string | null;
  userAgent?: string | null;
  status: 'ok' | 'rejected' | 'failed';
  httpStatus?: number | null;
  upstreamStatus?: number | null;
  attempt?: number | null;
  errorCode?: string | null;
  error?: string | null;
  requestBytes?: number | null;
  responseBytes?: number | null;
  requestSha256?: string | null;
  responseSha256?: string | null;
  requestPayload?: string | null;
  responsePayload?: string | null;
  requestHeaders?: Record<string, string> | null;
  responseHeaders?: Record<string, string> | null;
  headersSearchText?: string | null;
  startedAt: Date;
  finishedAt: Date;
  durationMs: number;
}

export const MAX_LOG_PAYLOAD_BYTES = 1024 * 1024;
export const MAX_LOG_HEADER_VALUE_CHARS = 2048;

const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'x-api-key', 'cookie', 'set-cookie']);

export function sanitizeHeadersForLog(
  headers: Record<string, string | string[] | number | undefined> | undefined | null,
): Record<string, string> | null {
  if (!headers || typeof headers !== 'object') return null;
  const sanitized: Record<string, string> = {};
  let count = 0;
  for (const [rawName, rawValue] of Object.entries(headers)) {
    if (rawValue == null) continue;
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    if (SENSITIVE_HEADERS.has(name)) {
      sanitized[name] = MASK;
      count += 1;
      continue;
    }
    const rawStr = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue);
    sanitized[name] =
      rawStr.length > MAX_LOG_HEADER_VALUE_CHARS ? `${rawStr.slice(0, MAX_LOG_HEADER_VALUE_CHARS)}…` : rawStr;
    count += 1;
  }
  return count > 0 ? sanitized : null;
}

export function serializeHeadersForSearch(
  requestHeaders?: Record<string, string> | null,
  responseHeaders?: Record<string, string> | null,
): string | null {
  const lines: string[] = [];
  for (const bag of [requestHeaders, responseHeaders]) {
    if (!bag || typeof bag !== 'object') continue;
    for (const [rawName, rawValue] of Object.entries(bag)) {
      const name = rawName.trim().toLowerCase();
      if (!name || rawValue == null) continue;
      const value = String(rawValue)
        .replace(/[\r\n]+/g, ' ')
        .toLowerCase();
      lines.push(`${name}: ${value}`);
    }
  }
  if (lines.length === 0) return null;
  return `\n${lines.join('\n')}\n`;
}

function toHeaderRecord(value: unknown): Record<string, string> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    } catch {
      return {};
    }
    return {};
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, string>;
  }
  return {};
}

/**
 * Evaluates whether a request log record's captured request/response headers
 * satisfy optional headerName and/or headerValue filters (case-insensitive).
 * Supports shorthand "Header-Name: value" inside headerValue when headerName is empty,
 * while still matching literal colons in header values (e.g. URLs or timestamps).
 */
export function matchesHeaderFilter(
  entry: { requestHeaders?: unknown; responseHeaders?: unknown },
  rawHeaderName?: string,
  rawHeaderValue?: string,
): boolean {
  const nameFilter = (rawHeaderName ?? '').trim().toLowerCase().replace(/:$/, '');
  const valueFilter = (rawHeaderValue ?? '').trim().toLowerCase();
  if (!nameFilter && !valueFilter) return true;

  const bags = [toHeaderRecord(entry.requestHeaders), toHeaderRecord(entry.responseHeaders)];

  const bagMatches = (bag: Record<string, string>, targetName: string, targetVal: string): boolean => {
    for (const [k, v] of Object.entries(bag)) {
      const keyLower = k.trim().toLowerCase();
      const valLower = String(v ?? '').toLowerCase();
      if (targetName && keyLower !== targetName) continue;
      if (!targetVal || valLower.includes(targetVal)) {
        return true;
      }
    }
    return false;
  };

  if (nameFilter) {
    return bags.some((bag) => bagMatches(bag, nameFilter, valueFilter));
  }

  // Only valueFilter is set: match any header value containing valueFilter,
  // or "header-name: value" shorthand when valueFilter contains a colon.
  if (bags.some((bag) => bagMatches(bag, '', valueFilter))) {
    return true;
  }
  const colonIdx = valueFilter.indexOf(':');
  if (colonIdx > 0) {
    const shorthandName = valueFilter.slice(0, colonIdx).trim();
    const shorthandVal = valueFilter.slice(colonIdx + 1).trim();
    if (shorthandName) {
      return bags.some((bag) => bagMatches(bag, shorthandName, shorthandVal));
    }
  }
  return false;
}

export function capPayload(buffer: Buffer): string | null {
  if (buffer.length === 0) return null;
  if (buffer.length > MAX_LOG_PAYLOAD_BYTES) return null;
  return buffer.toString('base64');
}

export async function writeRequestLog(db: Database, entry: RequestLogEntry): Promise<void> {
  const repo = db.getRepository('apiRequestLogs');
  const requestHeaders = entry.requestHeaders ?? null;
  const responseHeaders = entry.responseHeaders ?? null;
  const headersSearchText =
    entry.headersSearchText !== undefined
      ? entry.headersSearchText
      : serializeHeadersForSearch(requestHeaders, responseHeaders);
  await repo.create({
    values: {
      ...entry,
      requestHeaders,
      responseHeaders,
      headersSearchText,
    },
  });
}

export async function pruneExpiredLogs(db: Database, retentionDays: number): Promise<number> {
  const repo = db.getRepository('apiRequestLogs');
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  return repo.destroy({ filter: { createdAt: { $lt: cutoff.toISOString() } } });
}
