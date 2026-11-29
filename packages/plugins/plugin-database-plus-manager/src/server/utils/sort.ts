// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';

export function normalizeSort(value: unknown, tieBreaker = 'id'): string[] {
  const safeTieBreaker = /^[A-Za-z][A-Za-z0-9_.]*$/.test(tieBreaker) ? tieBreaker : 'id';
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string' && value.trim()
      ? value.split(',')
      : [safeTieBreaker];
  const result = values
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item): item is string => /^[+-]?[A-Za-z][A-Za-z0-9_.]*$/.test(item));
  if (!result.length) throw new Error('At least one valid sort field is required');
  return result.includes(safeTieBreaker) || result.includes(`-${safeTieBreaker}`)
    ? result
    : [...result, safeTieBreaker];
}

export function hashFilter(filter: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(filter ?? {}))
    .digest('hex');
}
