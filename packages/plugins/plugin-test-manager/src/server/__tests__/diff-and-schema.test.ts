/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  assertIsolatedTestSchemaName,
  assertValidPgIdentifier,
  evaluateMultiLayerDiff,
  readByDotPath,
} from '../../shared/diff';
import { assertSafeTargetUrl, verifyCallbackTokenConstantTime } from '../services/E2ERunnerService';

describe('plugin-test-manager diff engine & security guards', () => {
  it('enforces isolated non-reserved PostgreSQL schema names and blocks SQL injection', () => {
    expect(assertIsolatedTestSchemaName('  QA_Tenant_01 ')).toBe('qa_tenant_01');
    expect(() => assertIsolatedTestSchemaName('public')).toThrow(/reserved or shared/i);
    expect(() => assertIsolatedTestSchemaName('pg_catalog')).toThrow(/reserved or shared/i);
    expect(() => assertIsolatedTestSchemaName('information_schema')).toThrow(/reserved or shared/i);
    expect(() => assertValidPgIdentifier('qa; DROP SCHEMA public; --')).toThrow(/Invalid PostgreSQL/i);
  });

  it('evaluates multi-layer output and PostgreSQL row diffs with ignoreFields, numericTolerance, and unorderedArrays', () => {
    const matched = evaluateMultiLayerDiff({
      expectedOutput: {
        ok: true,
        order: { code: 'ORD-100', amount: 149.99, items: [{ sku: 'B' }, { sku: 'A' }] },
      },
      actualOutput: {
        ok: true,
        requestId: 'req-dynamic',
        order: {
          id: 99,
          code: 'ORD-100',
          amount: 150.0,
          createdAt: '2026-12-05T00:00:00Z',
          items: [{ sku: 'A' }, { sku: 'B' }],
        },
      },
      expectedDbState: [
        {
          table: 'orders',
          expectedRows: [{ code: 'ORD-100', total: 150, status: 'paid' }],
        },
      ],
      actualDbState: {
        orders: [{ id: 1, code: 'ORD-100', total: '150.00', status: 'paid', updated_at: 'now' }],
      },
      diffRules: {
        ignoreFields: ['id', 'createdAt', 'updated_at'],
        numericTolerance: 0.02,
        unorderedArrays: true,
      },
    });

    expect(matched.matched).toBe(true);
    expect(matched.mismatchCount).toBe(0);

    const mismatched = evaluateMultiLayerDiff({
      expectedDbState: [
        {
          table: 'orders',
          expectedRows: [{ code: 'ORD-100', total: 200, status: 'paid' }],
        },
      ],
      actualDbState: {
        orders: [{ code: 'ORD-100', total: 150, status: 'pending' }],
      },
      diffRules: { numericTolerance: 0.01 },
    });

    expect(mismatched.matched).toBe(false);
    expect(mismatched.mismatchCount).toBe(2);
    expect(mismatched.mismatches.map((m) => m.path)).toEqual(['$db.orders[0].status', '$db.orders[0].total']);
  });

  it('reads nested values by dot path and guards target URLs & callback tokens', () => {
    expect(readByDotPath({ data: { items: [{ code: 'X1' }] } }, 'data.items[0].code')).toBe('X1');
    expect(() => assertSafeTargetUrl('http://169.254.169.254/latest/meta-data')).toThrow(/SSRF/i);
    expect(assertSafeTargetUrl('http://staging-web:13000/login').hostname).toBe('staging-web');
    expect(verifyCallbackTokenConstantTime('sec_token_123', 'sec_token_123')).toBe(true);
    expect(verifyCallbackTokenConstantTime('sec_token_123', 'wrong_token_12')).toBe(false);
    expect(verifyCallbackTokenConstantTime('', '')).toBe(false);
  });
});
