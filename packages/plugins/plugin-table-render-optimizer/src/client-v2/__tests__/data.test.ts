/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { ColumnsType } from 'antd/es/table/interface';
import { describe, expect, it } from 'vitest';
import {
  applyScrollbarSize,
  buildRowOffsets,
  columnsWidth,
  findHorizontalRange,
  findVerticalRange,
  flattenRows,
  flattenVisibleRows,
  markVariableHeightColumn,
  normalizeColumnsForVirtual,
  normalizeSettings,
  Row,
  rowKey,
  tableSort,
  updateRow,
} from '../data';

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

  it('flattens visible tree rows while tracking levels and expansion state', () => {
    const rows: Row[] = [{ code: 'a', children: [{ code: 'a1', children: [{ code: 'a1a' }] }] }, { code: 'b' }];
    const collapsed = flattenVisibleRows(rows, (row) => String(row.code), new Set());
    expect(collapsed.hasTree).toBe(true);
    expect(collapsed.items.map((item) => [item.key, item.level, item.hasChildren, item.isExpanded])).toEqual([
      ['a', 0, true, false],
      ['b', 0, false, false],
    ]);

    const expanded = flattenVisibleRows(rows, (row) => String(row.code), new Set(['a']));
    expect(expanded.items.map((item) => [item.key, item.level, item.isExpanded])).toEqual([
      ['a', 0, true],
      ['a1', 1, false],
      ['b', 0, false],
    ]);
  });

  it('normalizes 2D virtual column layout with sticky offsets, filler handling and scrollbar adjustment', () => {
    const cols = [
      { key: 'id', dataIndex: 'id', width: 100, fixed: 'left' as const },
      { key: 'a', dataIndex: 'a', width: 200 },
      { key: 'b', dataIndex: 'b', width: 200 },
      { key: 'empty' },
      { key: 'actions', width: 120, fixed: 'right' as const },
    ];
    // Narrow table keeps the empty filler column to stretch to viewport width.
    const narrow = normalizeColumnsForVirtual(cols, 900, 50, undefined, 0);
    expect(narrow.leftColumns.map((c) => [c.key, c.stickyOffset])).toEqual([
      ['__selection__', 0],
      ['id', 50],
    ]);
    expect(narrow.centerColumns.map((c) => c.key)).toEqual(['a', 'b', 'empty']);
    expect(narrow.rightColumns.map((c) => [c.key, c.stickyOffset])).toEqual([['actions', 0]]);
    expect(narrow.totalRowWidth).toBe(900);

    // Wide table drops the empty filler column and subtracts scrollbar size from the last column.
    const wide = normalizeColumnsForVirtual(cols, 500, 50, undefined, 0);
    expect(wide.centerColumns.map((c) => c.key)).toEqual(['a', 'b']);
    expect(wide.totalRowWidth).toBe(670);

    const adjusted = applyScrollbarSize(wide, 15);
    expect(adjusted.rightColumns[0].effectiveWidth).toBe(105);
    expect(adjusted.totalRowWidth).toBe(655);
  });

  it('computes vertical and horizontal virtual window ranges with overscan and spacers', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({
      record: { id: i },
      key: i,
      level: 0,
      index: i,
      renderIndex: i,
      hasChildren: false,
      isExpanded: false,
    }));
    const heights = new Map<React.Key, number>([
      [0, 80],
      [1, 60],
    ]);
    const offsets = buildRowOffsets(items, heights, 40);
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBe(80);
    expect(offsets[2]).toBe(140);
    expect(offsets[3]).toBe(180);

    const vRange = findVerticalRange(offsets, items.length, 400, 200, 5);
    expect(vRange.start).toBe(3);
    expect(vRange.end).toBe(18);
    expect(vRange.leadingSpacer).toBe(offsets[3]);
    expect(vRange.trailingSpacer).toBe(offsets[100] - offsets[19]);

    const colOffsets = Array.from({ length: 51 }, (_, i) => i * 100);
    const hRange = findHorizontalRange(colOffsets, 50, 1000, 500, 2);
    expect(hRange.start).toBe(8);
    expect(hRange.end).toBe(17);
    expect(hRange.leadingSpacer).toBe(800);
    expect(hRange.trailingSpacer).toBe(3200);
  });

  it('attaches sticky onHeaderCell offsets for left/right fixed columns while honoring scrollbarSize', () => {
    const wrappedCenter = markVariableHeightColumn({ key: 'notes', dataIndex: 'notes', width: 200 });
    const cols: ColumnsType<Row> = [
      {
        key: 'l1',
        dataIndex: 'l1',
        width: 120,
        fixed: 'left',
        onHeaderCell: () => ({ className: 'custom-th', style: { fontWeight: 700 } }),
      },
      { key: 'l2', dataIndex: 'l2', width: 150, fixed: 'left' },
      wrappedCenter,
      { key: 'r1', dataIndex: 'r1', width: 140, fixed: 'right' },
      { key: 'r2', dataIndex: 'r2', width: 120, fixed: 'right' },
    ];
    const layout = normalizeColumnsForVirtual(cols, 1000, 50, 'left', 15);
    expect(layout.hasVariableHeightCenter).toBe(true);

    const [l1, l2, _notes, r1, r2] = layout.tableColumns;
    const l1Header = l1.onHeaderCell?.({ key: 'l1' }, 0);
    const l2Header = l2.onHeaderCell?.({ key: 'l2' }, 1);
    const r1Header = r1.onHeaderCell?.({ key: 'r1' }, 3);
    const r2Header = r2.onHeaderCell?.({ key: 'r2' }, 4);

    // Selection is 50px at left:0, so l1 pins at left:50 and l2 pins at left:170.
    expect(l1Header?.className).toBe('custom-th');
    expect(l1Header?.style).toMatchObject({ fontWeight: 700, position: 'sticky', left: 50 });
    expect(l2Header?.style).toMatchObject({ position: 'sticky', left: 170 });

    // Rightmost column r2 effective width is 120 - 15 = 105 next to the 15px scrollbar column.
    expect(r2Header?.style).toMatchObject({ position: 'sticky', right: 15 });
    expect(r1Header?.style).toMatchObject({ position: 'sticky', right: 120 });
  });
});
