/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import crypto from 'crypto';
import path from 'path';

export function resolveExtname(file: Record<string, unknown>): string {
  const explicit = file.extname;
  if (typeof explicit === 'string' && explicit) {
    return normalizeExtname(explicit);
  }
  const name = file.filename || file.name;
  if (typeof name !== 'string') return '';
  const ext = path.extname(name);
  return normalizeExtname(ext);
}

export function normalizeExtname(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

export function sha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function isDirectPageIndexFile(extname: string): boolean {
  return ['.pdf', '.md', '.markdown'].includes(normalizeExtname(extname));
}

export function getDisplayFilename(file: Record<string, unknown>): string {
  return String(file.filename || file.name || file.id || 'file');
}
