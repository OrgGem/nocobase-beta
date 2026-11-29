// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { createCursorPager, normalizeCursorPage, type CursorPage } from '../api/pagination';

describe('cursor pager', () => {
  it('loads pages and carries the next cursor', async () => {
    const responses: CursorPage<{ id: number }>[] = [
      { rows: [{ id: 1 }], nextCursor: 'next', hasNext: true, limit: 1, sort: ['id'], mode: 'cursor' },
      { rows: [{ id: 2 }], nextCursor: null, hasNext: false, limit: 1, sort: ['id'], mode: 'cursor' },
    ];
    const request = vi.fn(async (params: Record<string, unknown>) => {
      expect(params.paginationMode).toBe('cursor');
      return responses.shift() as CursorPage<{ id: number }>;
    });
    const pager = createCursorPager(request, { collection: 'items', limit: 1 });

    await pager.next();
    await pager.next();

    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: 'next' }));
  });

  it('normalizes NocoBase dataWrapping envelopes ({ data, meta })', async () => {
    const wrapped = {
      data: {
        data: [{ id: 10 }],
        meta: {
          nextCursor: 'tok_2',
          hasNext: true,
          limit: 1,
          sort: ['-createdAt', 'id'],
          mode: 'keyset',
          seekValues: { createdAt: '2026-01-01', id: 10 },
        },
      },
    };
    const page = normalizeCursorPage<{ id: number }>(wrapped);
    expect(page).toEqual({
      rows: [{ id: 10 }],
      nextCursor: 'tok_2',
      hasNext: true,
      limit: 1,
      sort: ['-createdAt', 'id'],
      mode: 'keyset',
      seekValues: { createdAt: '2026-01-01', id: 10 },
    });
  });

  it('resets the cursor when the query signature changes', async () => {
    const request = vi.fn(async () => ({
      rows: [],
      nextCursor: 'next',
      hasNext: true,
      limit: 1,
      sort: ['id'],
      mode: 'cursor' as const,
    }));
    const base = { collection: 'items', filter: { status: 'active' } };
    const pager = createCursorPager(request, base);
    await pager.next();
    await pager.reset();
    await pager.next();

    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: null }));
  });
});
