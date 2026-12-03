// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { Context } from '@nocobase/actions';
import { NoPermissionError } from '@nocobase/acl';
import { readerResult, readerAuthority } from '../services/CodeModeReaders';
import { codeError } from '../services/CodeModeErrors';

const envelope = (value: unknown) => ({ status: 'success', content: JSON.stringify(value) });
const page = (records: unknown[]) => ({
  total: 7,
  offset: 0,
  limit: 2,
  returned: records.length,
  nextOffset: records.length,
  hasMore: true,
  records,
});

describe('Code Mode reader result contract', () => {
  it('decodes paginated ACL-filtered fields without inventing denied fields or parsing nested JSON strings', () => {
    const relation = [{ name: 'displayName', value: 'Ada' }];
    const result = readerResult(
      'dataSourceQuery',
      envelope(
        page([
          [
            { name: 'amount', type: 'integer', value: 30 },
            { name: 'owner', value: relation },
            { name: 'note', value: '{"untrusted":true}' },
          ],
          [{ name: 'amount', value: null }],
        ]),
      ),
    );
    expect(result).toEqual({
      rows: [{ amount: 30, owner: relation, note: '{"untrusted":true}' }, { amount: null }],
      total: 7,
      offset: 0,
      limit: 2,
      returned: 2,
      nextOffset: 2,
      hasMore: true,
    });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('keeps special field names as own data properties', () => {
    const result = readerResult(
      'dataSourceQuery',
      envelope(page([[{ name: '__proto__', value: { polluted: true } }]])),
    );
    expect(JSON.stringify(result)).toContain('__proto__');
    expect(Object.prototype).not.toHaveProperty('polluted');
  });
  it('returns a numeric count and preserves aggregate JSON', () => {
    expect(readerResult('dataSourceCounting', { status: 'success', content: '0' })).toBe(0);
    expect(readerResult('dataQuery', envelope([{ total: '123.45', category: null }]))).toEqual([
      { total: '123.45', category: null },
    ]);
  });
  it.each([
    ['dataSourceCounting', { status: 'success', content: '' }],
    ['dataSourceCounting', { status: 'success', content: '-1' }],
    ['dataSourceQuery', envelope(page([{ amount: 30 }]))],
    [
      'dataSourceQuery',
      envelope(
        page([
          [
            { name: 'a', value: 1 },
            { name: 'a', value: 2 },
          ],
        ]),
      ),
    ],
    ['dataSourceQuery', envelope({ ...page([]), nextOffset: 20 })],
    ['dataQuery', { status: 'success', content: 'invalid JSON' }],
    ['dataQuery', envelope({ unexpected: [] })],
  ])('fails closed on an unsupported %s result', (name, result) => {
    expect(() => readerResult(String(name), result)).toThrow(
      expect.objectContaining({ code: 'CODE_MODE_INVALID_RESULT' }),
    );
  });
  it('redacts native errors but preserves a permission diagnostic', () => {
    expect(() => readerResult('dataQuery', { status: 'error', content: 'No permissions' })).toThrow(
      expect.objectContaining({ code: 'CODE_MODE_PERMISSION_DENIED' }),
    );
    expect(() => readerResult('dataQuery', { status: 'error', content: 'SECRET SQL and rows' })).toThrow(
      'Code Mode reader rejected',
    );
    expect(codeError(new Error('SECRET connection string')).message).not.toContain('SECRET');
    expect(codeError(new NoPermissionError('SECRET collection')).code).toBe('CODE_MODE_PERMISSION_DENIED');
  });
  it('tracks the native aggregate view ACL, including relation field permissions', async () => {
    let targetFields = ['name'];
    const acl = {
      allowManager: { isAllowed: async () => false },
      can: ({ resource, action }: { resource: string; action: string }) =>
        action !== 'view' ? false : { params: { fields: resource === 'orders' ? ['owner'] : targetFields } },
    };
    const ds = {
      acl,
      collectionManager: {
        getCollection: () => ({ getField: (field: string) => (field === 'owner' ? { target: 'users' } : {}) }),
      },
    };
    const ctx = {
      state: { currentRoles: ['reader'], currentRole: 'reader' },
      app: { dataSourceManager: { get: () => ds } },
    } as unknown as Context;
    const args = { collectionName: 'orders', dimensions: [{ field: 'owner.name' }] };
    const before = await readerAuthority(ctx, 'dataQuery', args);
    targetFields = [];
    expect(await readerAuthority(ctx, 'dataQuery', args)).not.toBe(before);
    // No query-action grant was necessary: the native reader authorizes view instead.
  });
});
