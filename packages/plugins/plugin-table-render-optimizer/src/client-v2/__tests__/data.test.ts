/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import { columnsWidth, flattenRows, normalizeSettings, Row, rowKey, tableSort, updateRow } from '../data';

describe('table rendering data contracts', () => {
  it('keeps valid settings and defaults old schemas without a migration', () => {
    expect(normalizeSettings()).toEqual({ mode: 'auto', maxHeight: 600 });
    expect(normalizeSettings({ mode: 'native', maxHeight: 450 })).toEqual({ mode: 'native', maxHeight: 450 });
    for (const maxHeight of [0, -2, NaN, Infinity, 2.5]) expect(normalizeSettings({ maxHeight }).maxHeight).toBe(600);
  });

  it('uses the collection key rather than id or a virtual index', () => {
    expect(rowKey({ id: 1, code: 'a' }, 'code')).toBe('a');
    expect(rowKey({ tenant: 'org', code: 0 }, ['tenant', 'code'])).toBe('org-0');
  });

  it('includes only expanded descendants for drag sorting', () => {
    const rows: Row[] = [{ code: 'a', children: [{ code: 'b', children: [{ code: 'c' }] }] }, { code: 'd' }];
    expect(flattenRows(rows, 'code', new Set()).map((row) => row.code)).toEqual(['a', 'd']);
    expect(flattenRows(rows, 'code', new Set(['a'])).map((row) => row.code)).toEqual(['a', 'b', 'd']);
    expect(flattenRows(rows, 'code').map((row) => row.code)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('updates the edited record after sort while preserving unrelated references', () => {
    const rows: Row[] = [
      { code: 'new-page-row', value: 9 },
      { code: 'edited', value: 1 },
    ];
    const next = updateRow(rows, 'code', 'edited', { value: 2 });
    expect(next).toEqual([
      { code: 'new-page-row', value: 9 },
      { code: 'edited', value: 2 },
    ]);
    expect(next[0]).toBe(rows[0]);
    expect(rows[1].value).toBe(1);
  });

  it('does not overwrite a different record when the edited record has left the page', () => {
    const rows: Row[] = [{ code: 'another', value: 9 }];
    expect(updateRow(rows, 'code', 'edited', { value: 2 })).toBe(rows);
  });

  it('updates nested rows and composite keys without mutating source data', () => {
    const rows: Row[] = [{ tenant: 'x', code: 'a', children: [{ tenant: 'x', code: 'b', value: 1 }] }];
    const next = updateRow(rows, ['tenant', 'code'], 'x-b', { value: 3 });
    expect(next[0].children[0].value).toBe(3);
    expect(rows[0].children[0].value).toBe(1);
  });

  it('preserves association sorting, drag sort fallback and global defaults', () => {
    const column = { key: 'owner', sortField: 'owner.name' };
    expect(tableSort({ column, field: 'owner', order: 'descend' }, 'sort')).toEqual(['-owner.name']);
    expect(tableSort({}, 'sort', ['title'])).toEqual(['sort']);
    expect(tableSort({}, undefined, ['title'])).toEqual(['title']);
    expect(
      tableSort([
        { field: 'a', order: 'ascend' },
        { field: ['owner', 'name'], order: 'descend' },
      ]),
    ).toEqual(['a', '-owner.name']);
  });

  it('calculates numeric scroll width including grouped and percentage columns', () => {
    expect(columnsWidth([{ width: 100 }, { width: '25%' }, { children: [{ width: '120px' }, {}] }], 800)).toBe(580);
  });
});
