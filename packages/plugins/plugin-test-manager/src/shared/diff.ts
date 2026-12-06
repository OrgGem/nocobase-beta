/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { RESERVED_PG_SCHEMAS } from './constants';
import type { DbTableAssertionSpec, DiffEvaluationSummary, DiffMismatchItem, DiffRulesConfig } from './types';

const PG_IDENTIFIER_RE = /^[a-z_][a-z0-9_]{0,62}$/;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizePgIdentifier(raw: string): string {
  return raw.trim().toLowerCase();
}

export function assertValidPgIdentifier(raw: string, label = 'identifier'): string {
  const normalized = normalizePgIdentifier(raw);
  if (!PG_IDENTIFIER_RE.test(normalized)) {
    throw new Error(`Invalid PostgreSQL ${label} "${raw}": must match /^[a-z_][a-z0-9_]{0,62}$/`);
  }
  return normalized;
}

export function assertIsolatedTestSchemaName(raw: string): string {
  const schema = assertValidPgIdentifier(raw, 'schema');
  if (RESERVED_PG_SCHEMAS.has(schema) || schema.startsWith('pg_')) {
    throw new Error(`Schema "${schema}" is reserved or shared; test tenants must use a dedicated non-public schema`);
  }
  return schema;
}

export function quotePgIdent(identifier: string, label = 'identifier'): string {
  const clean = assertValidPgIdentifier(identifier, label);
  return `"${clean}"`;
}

function normalizeIgnoreSet(rules?: DiffRulesConfig | null): Set<string> {
  const items = rules?.ignoreFields ?? ['createdAt', 'updatedAt', 'created_at', 'updated_at'];
  return new Set(items.map((item) => item.trim()).filter(Boolean));
}

function shouldIgnorePath(path: string, key: string, ignoreSet: Set<string>): boolean {
  if (ignoreSet.has(key) || ignoreSet.has(path)) {
    return true;
  }
  const normalizedNoIndex = path.replace(/\[\d+\]/g, '');
  return ignoreSet.has(normalizedNoIndex);
}

function stableCanon(value: unknown, ignoreSet: Set<string>): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanon(item, ignoreSet)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !ignoreSet.has(key))
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableCanon(v, ignoreSet)}`).join(',')}}`;
}

function compareValuesRecursive(params: {
  layer: 'output' | 'database' | 'ui';
  path: string;
  expected: unknown;
  actual: unknown;
  ignoreSet: Set<string>;
  tolerance: number;
  unorderedArrays: boolean;
  out: DiffMismatchItem[];
}): void {
  const { layer, path, expected, actual, ignoreSet, tolerance, unorderedArrays, out } = params;

  if (expected === actual) {
    return;
  }

  if (
    typeof expected === 'number' &&
    typeof actual === 'number' &&
    Number.isFinite(expected) &&
    Number.isFinite(actual)
  ) {
    if (Math.abs(expected - actual) <= tolerance) {
      return;
    }
    out.push({ layer, path, reason: 'value_mismatch', expected, actual });
    return;
  }

  if (expected === null || actual === null || expected === undefined || actual === undefined) {
    out.push({
      layer,
      path,
      reason: actual === undefined ? 'missing' : expected === undefined ? 'unexpected' : 'value_mismatch',
      expected,
      actual,
    });
    return;
  }

  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      out.push({ layer, path, reason: 'type_mismatch', expected, actual });
      return;
    }
    if (expected.length !== actual.length) {
      out.push({
        layer,
        path: `${path}.length`,
        reason: layer === 'database' ? 'row_count_mismatch' : 'value_mismatch',
        expected: expected.length,
        actual: actual.length,
      });
    }
    const leftList = unorderedArrays
      ? [...expected].sort((a, b) => stableCanon(a, ignoreSet).localeCompare(stableCanon(b, ignoreSet)))
      : expected;
    const rightList = unorderedArrays
      ? [...actual].sort((a, b) => stableCanon(a, ignoreSet).localeCompare(stableCanon(b, ignoreSet)))
      : actual;
    const minLen = Math.min(leftList.length, rightList.length);
    for (let idx = 0; idx < minLen; idx += 1) {
      compareValuesRecursive({
        layer,
        path: `${path}[${idx}]`,
        expected: leftList[idx],
        actual: rightList[idx],
        ignoreSet,
        tolerance,
        unorderedArrays,
        out,
      });
    }
    return;
  }

  if (isPlainRecord(expected) || isPlainRecord(actual)) {
    if (!isPlainRecord(expected) || !isPlainRecord(actual)) {
      out.push({ layer, path, reason: 'type_mismatch', expected, actual });
      return;
    }
    const allKeys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of [...allKeys].sort()) {
      const childPath = path ? `${path}.${key}` : key;
      if (shouldIgnorePath(childPath, key, ignoreSet)) {
        continue;
      }
      const hasExpected = Object.prototype.hasOwnProperty.call(expected, key);
      const hasActual = Object.prototype.hasOwnProperty.call(actual, key);
      if (hasExpected && !hasActual) {
        out.push({ layer, path: childPath, reason: 'missing', expected: expected[key], actual: undefined });
        continue;
      }
      if (!hasExpected && hasActual) {
        // Allow extra fields in actual DB rows/API payloads unless expected explicitly constrains them to undefined/null
        continue;
      }
      compareValuesRecursive({
        layer,
        path: childPath,
        expected: expected[key],
        actual: actual[key],
        ignoreSet,
        tolerance,
        unorderedArrays,
        out,
      });
    }
    return;
  }

  if (typeof expected !== typeof actual) {
    // Coerce numeric string from PostgreSQL BIGINT/NUMERIC columns when expected is number
    if (typeof expected === 'number' && typeof actual === 'string' && actual.trim() !== '') {
      const parsed = Number(actual);
      if (Number.isFinite(parsed) && Math.abs(expected - parsed) <= tolerance) {
        return;
      }
    }
    out.push({ layer, path, reason: 'type_mismatch', expected, actual });
    return;
  }

  out.push({ layer, path, reason: 'value_mismatch', expected, actual });
}

export function evaluateMultiLayerDiff(params: {
  expectedOutput?: unknown;
  actualOutput?: unknown;
  expectedDbState?: DbTableAssertionSpec[] | null;
  actualDbState?: Record<string, Array<Record<string, unknown>>> | null;
  uiMismatches?: DiffMismatchItem[];
  diffRules?: DiffRulesConfig | null;
}): DiffEvaluationSummary {
  const ignoreSet = normalizeIgnoreSet(params.diffRules);
  const tolerance =
    typeof params.diffRules?.numericTolerance === 'number' && Number.isFinite(params.diffRules.numericTolerance)
      ? Math.max(0, params.diffRules.numericTolerance)
      : 0;
  const unorderedArrays = Boolean(params.diffRules?.unorderedArrays);

  const mismatches: DiffMismatchItem[] = [];
  const checkedLayers: Array<'output' | 'database' | 'ui'> = [];

  if (params.expectedOutput !== undefined && params.expectedOutput !== null) {
    checkedLayers.push('output');
    compareValuesRecursive({
      layer: 'output',
      path: '$output',
      expected: params.expectedOutput,
      actual: params.actualOutput,
      ignoreSet,
      tolerance,
      unorderedArrays,
      out: mismatches,
    });
  }

  if (Array.isArray(params.expectedDbState) && params.expectedDbState.length > 0) {
    checkedLayers.push('database');
    const actualTables = params.actualDbState ?? {};
    for (const assertion of params.expectedDbState) {
      const actualRows = actualTables[assertion.table] ?? [];
      compareValuesRecursive({
        layer: 'database',
        path: `$db.${assertion.table}`,
        expected: assertion.expectedRows,
        actual: actualRows,
        ignoreSet,
        tolerance,
        unorderedArrays,
        out: mismatches,
      });
    }
  }

  if (Array.isArray(params.uiMismatches) && params.uiMismatches.length > 0) {
    checkedLayers.push('ui');
    mismatches.push(...params.uiMismatches);
  }

  return {
    matched: mismatches.length === 0,
    mismatchCount: mismatches.length,
    mismatches,
    checkedLayers,
  };
}

export function readByDotPath(source: unknown, dotPath?: string): unknown {
  if (!dotPath || !dotPath.trim()) {
    return source;
  }
  const clean = dotPath.trim().replace(/^\$\.?/, '');
  if (!clean) return source;
  const parts = clean.split('.');
  let cursor: unknown = source;
  for (const part of parts) {
    if (cursor === null || cursor === undefined) return undefined;
    const arrayMatch = /^([^[.]+)\[(\d+)\]$/.exec(part);
    if (arrayMatch) {
      const [, prop, idxText] = arrayMatch;
      if (!isPlainRecord(cursor)) return undefined;
      const arr = cursor[prop];
      if (!Array.isArray(arr)) return undefined;
      cursor = arr[Number(idxText)];
      continue;
    }
    if (Array.isArray(cursor) && /^\d+$/.test(part)) {
      cursor = cursor[Number(part)];
      continue;
    }
    if (!isPlainRecord(cursor)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}
