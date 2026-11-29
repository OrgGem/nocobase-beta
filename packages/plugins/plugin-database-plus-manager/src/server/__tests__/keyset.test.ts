// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { buildSeekFilter } from '../utils/keyset';
import { normalizeSort } from '../utils/sort';

describe('keyset pagination primitives', () => {
  it('appends a unique tie-breaker and supports custom primary keys', () => {
    expect(normalizeSort('-createdAt')).toEqual(['-createdAt', 'id']);
    expect(normalizeSort(['-createdAt', 'id'])).toEqual(['-createdAt', 'id']);
    expect(normalizeSort('-createdAt', 'name')).toEqual(['-createdAt', 'name']);
  });

  it('builds a lexicographic seek filter', () => {
    expect(buildSeekFilter({ status: 'active' }, ['-createdAt', 'id'], ['2026-08-10', 10])).toEqual({
      $and: [
        { status: 'active' },
        {
          $or: [
            { $and: [{ createdAt: { $lt: '2026-08-10' } }] },
            { $and: [{ createdAt: { $eq: '2026-08-10' } }, { id: { $gt: 10 } }] },
          ],
        },
      ],
    });
  });

  it('handles nullable sort columns without dropping NULL rows', () => {
    const filter = buildSeekFilter({}, ['updatedAt', 'id'], ['2026-08-10', 5], {
      nullableFields: new Set(['updatedAt']),
      dialect: 'postgres',
    });
    expect(filter).toEqual({
      $and: [
        {},
        {
          $or: [
            { $and: [{ $or: [{ updatedAt: { $gt: '2026-08-10' } }, { updatedAt: null }] }] },
            { $and: [{ updatedAt: { $eq: '2026-08-10' } }, { id: { $gt: 5 } }] },
          ],
        },
      ],
    });
  });

  it('does not add a seek filter for the first page', () => {
    const filter = { status: 'active' };
    expect(buildSeekFilter(filter, ['id'], [])).toBe(filter);
  });
});
