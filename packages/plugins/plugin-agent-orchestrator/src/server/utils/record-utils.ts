/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';

/**
 * Read a value from a NocoBase model or plain record.
 *
 * NocoBase models use a getter (record.get('fieldName')) to access attributes.
 * Plain records use direct property access. This helper transparently handles both.
 */
export function read(record: Model | Record<string, unknown> | unknown, key: string): unknown {
  const model = record as { get?: (name: string) => unknown } | null;
  return typeof model?.get === 'function' ? model.get(key) : (model as Record<string, unknown> | null)?.[key];
}

/**
 * Coerce a value to a plain object. Returns {} for non-object inputs.
 */
export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function recordId(record: unknown): number {
  const id = Number(read(record, 'id'));
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid record id.');
  return id;
}
