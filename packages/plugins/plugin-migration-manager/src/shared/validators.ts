/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;
const GIT_REF_PATTERN = /^(?!-)[a-zA-Z0-9._/-]{1,255}$/;
const DANGEROUS_URL_SCHEME = /^\s*(javascript|data|vbscript|file)\s*:/i;

export function isValidIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value);
}

export function assertValidIdentifier(value: unknown, label = 'identifier'): string {
  if (!isValidIdentifier(value)) {
    throw new Error(`Invalid ${label}: ${String(value ?? '')}`);
  }
  return value;
}

export function sanitizeRelativePath(raw: unknown, fallback = 'migrations'): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    return fallback;
  }
  if (raw.includes('\0')) {
    throw new Error('Path must not contain null bytes');
  }
  const normalized = raw.replace(/\\/g, '/').trim();
  const segments = normalized.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.some((segment) => segment === '..' || segment === '.git')) {
    throw new Error(`Unsafe relative path: ${raw}`);
  }
  const joined = segments.join('/');
  return joined || fallback;
}

export function sanitizeArchiveFilename(raw: unknown, fallbackPrefix = 'nocobase-migration'): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    return `${fallbackPrefix}-${Date.now()}.json`;
  }
  if (raw.includes('\0')) {
    throw new Error('Filename must not contain null bytes');
  }
  const base = raw.replace(/\\/g, '/').split('/').pop()?.trim() || '';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `${fallbackPrefix}-${Date.now()}.json`;
  }
  if (!cleaned.endsWith('.json') && !cleaned.endsWith('.json.gz')) {
    return `${cleaned}.json`;
  }
  return cleaned;
}

export function validateGitRef(raw: unknown, label = 'git reference'): string {
  const ref = typeof raw === 'string' ? raw.trim() : '';
  if (
    !ref ||
    !GIT_REF_PATTERN.test(ref) ||
    ref === '@' ||
    ref.includes('..') ||
    ref.includes('@{') ||
    ref.includes('//') ||
    ref.endsWith('/') ||
    ref.endsWith('.') ||
    ref.split('/').some((seg) => seg.startsWith('.') || seg.toLowerCase().endsWith('.lock'))
  ) {
    throw new Error(`Invalid ${label}: ${String(raw ?? '')}`);
  }
  return ref;
}

export function sanitizeRouteOptions(options: unknown): Record<string, unknown> | null {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    return null;
  }
  const record = { ...(options as Record<string, unknown>) };
  for (const key of ['to', 'url', 'path', 'href']) {
    const val = record[key];
    if (typeof val === 'string' && DANGEROUS_URL_SCHEME.test(val)) {
      throw new Error(`Unsafe URL scheme rejected in route option "${key}"`);
    }
  }
  return record;
}

export function canonicalJsonStringify(value: unknown, space = 2): string {
  const sortValue = (input: unknown): unknown => {
    if (Array.isArray(input)) {
      return input.map(sortValue);
    }
    if (input && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        sorted[key] = sortValue((input as Record<string, unknown>)[key]);
      }
      return sorted;
    }
    return input;
  };
  return `${JSON.stringify(sortValue(value), null, space)}\n`;
}
