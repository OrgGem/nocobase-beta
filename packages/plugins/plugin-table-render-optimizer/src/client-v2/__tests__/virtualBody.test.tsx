/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { ColumnsType } from 'antd/es/table/interface';
import type { TableColumnModel } from '@nocobase/client-v2';
import { TableView } from '../TableView';
import { markVariableHeightColumn, Row } from '../data';

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('2D virtual table body', () => {
  it('virtualizes both rows (with overscan) and horizontal columns while pinning fixed columns', () => {
    const rows: Row[] = Array.from({ length: 200 }, (_, i) => ({
      id: `row-${i}`,
      ...Object.fromEntries(Array.from({ length: 40 }, (_, c) => [`c${c}`, `R${i}-C${c}`])),
    }));

    const columns: ColumnsType<Row> = [
      { key: 'c0', dataIndex: 'c0', title: 'Pinned Left', width: 120, fixed: 'left' },
      ...Array.from({ length: 38 }, (_, i) => ({
        key: `c${i + 1}`,
        dataIndex: `c${i + 1}`,
        title: `Col ${i + 1}`,
        width: 120,
      })),
      { key: 'c39', dataIndex: 'c39', title: 'Pinned Right', width: 120, fixed: 'right' },
    ];

    const { container } = render(
      <TableView
        virtual
        columns={columns}
        dataSource={rows}
        rowKey="id"
        size="small"
        scroll={{ x: 4800, y: 400 }}
        viewportWidth={800}
        dragItems={[]}
        labels={{ edit: 'Edit cell', drag: 'Move row' }}
        pagination={false}
      />,
    );

    const mountedRows = container.querySelectorAll('.ant-table-row[data-row-key]');
    // 400px / 39px ≈ 11 visible + 8 overscan below = ~19-20 rows, far below 200 total.
    expect(mountedRows.length).toBeGreaterThan(12);
    expect(mountedRows.length).toBeLessThan(35);

    // First row mounts pinned left + visible middle + overscan + pinned right (far below 40 columns).
    const firstRowCells = mountedRows[0].querySelectorAll('[role="cell"]');
    expect(firstRowCells.length).toBeLessThan(15);
    expect(mountedRows[0].textContent).toContain('R0-C0');
    expect(mountedRows[0].textContent).toContain('R0-C39');
    expect(mountedRows[0].textContent).not.toContain('R0-C25');

    // Scrolling horizontally reveals middle columns around C25 while keeping C0 and C39 pinned.
    const holder = container.querySelector('.ant-table-tbody-virtual-holder') as HTMLDivElement;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    act(() => {
      holder.scrollLeft = 2800;
      fireEvent.scroll(holder);
    });

    const updatedFirstRow = container.querySelector('.ant-table-row[data-row-key="row-0"]');
    if (!updatedFirstRow) throw new Error('Expected row-0 to remain mounted');
    expect(updatedFirstRow.textContent).toContain('R0-C0');
    expect(updatedFirstRow.textContent).toContain('R0-C39');
    expect(updatedFirstRow.textContent).toContain('R0-C25');
    expect(updatedFirstRow.textContent).not.toContain('R0-C10');
  });

  it('skips re-rendering already mounted rows when scrolling vertically across a row boundary', () => {
    const renderCounts = new Map<string, number>();
    const rows: Row[] = Array.from({ length: 100 }, (_, i) => ({ id: `row-${i}`, name: `Row ${i}` }));
    const columns: ColumnsType<Row> = [
      {
        key: 'name',
        dataIndex: 'name',
        title: 'Name',
        width: 200,
        render: (value: string, record: Row) => {
          const id = String(record.id);
          renderCounts.set(id, (renderCounts.get(id) || 0) + 1);
          return <span>{value}</span>;
        },
      },
    ];

    const { container } = render(
      <TableView
        virtual
        columns={columns}
        dataSource={rows}
        rowKey="id"
        size="small"
        scroll={{ x: 400, y: 300 }}
        viewportWidth={400}
        dragItems={[]}
        labels={{ edit: 'Edit cell', drag: 'Move row' }}
        pagination={false}
      />,
    );

    const countBeforeScroll = renderCounts.get('row-5') ?? 0;
    expect(countBeforeScroll).toBeGreaterThan(0);
    const holder = container.querySelector('.ant-table-tbody-virtual-holder') as HTMLDivElement;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    // Scroll down by ~2 rows (80px). Row 5 remains in the window and must not re-render.
    act(() => {
      holder.scrollTop = 80;
      fireEvent.scroll(holder);
    });
    expect(renderCounts.get('row-5')).toBe(countBeforeScroll);
  });

  it('renders accessible quick-edit buttons without per-cell SVG trees and handles tree expansion and selection', () => {
    const onEdit = vi.fn().mockResolvedValue(undefined);
    const onSelect = vi.fn();
    const onExpand = vi.fn();
    const rows: Row[] = [
      { id: 'p1', name: 'Parent', children: [{ id: 'c1', name: 'Child' }] },
      { id: 'p2', name: 'Sibling' },
    ];
    const columns: ColumnsType<Row> = [
      {
        key: 'name',
        dataIndex: 'name',
        title: 'Name',
        width: 240,
        onCell: (record) =>
          ({
            className: 'editable-cell',
            editable: true,
            record,
            model: {} as TableColumnModel,
          }) as React.HTMLAttributes<HTMLTableCellElement>,
      },
    ];

    const { container } = render(
      <TableView
        virtual
        columns={columns}
        dataSource={rows}
        rowKey="id"
        scroll={{ x: 400, y: 300 }}
        viewportWidth={400}
        dragItems={[]}
        onEdit={onEdit}
        rowSelection={{ selectedRowKeys: [], onChange: onSelect }}
        expandable={{ expandedRowKeys: [], onExpandedRowsChange: onExpand }}
        labels={{ edit: 'Edit cell', drag: 'Move row', expand: 'Expand row', collapse: 'Collapse row' }}
        pagination={false}
      />,
    );

    // Quick-edit button uses CSS mask instead of mounting an SVG element per cell.
    const editBtn = container.querySelector('[data-row-key="p1"] .nb-table-optimizer-edit') as HTMLButtonElement;
    expect(editBtn).toBeTruthy();
    expect(editBtn.querySelector('svg')).toBeNull();
    fireEvent.click(editBtn);
    expect(onEdit).toHaveBeenCalledOnce();

    // Expand tree row.
    const expandBtn = container.querySelector('[data-row-key="p1"] .ant-table-row-expand-icon') as HTMLButtonElement;
    fireEvent.click(expandBtn);
    expect(onExpand).toHaveBeenCalledWith(['p1']);

    // Select row checkbox.
    const checkbox = container.querySelector('[data-row-key="p1"] input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(checkbox);
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('expands colSpan width across merged columns, omits colSpan=0 cells, and preserves rowSpan=0 placeholders', () => {
    const rows: Row[] = [
      { id: 'r1', a: 'Merged A+B', b: 'Hidden B', c: 'Tail C' },
      { id: 'r2', a: 'Spanned Row A', b: 'Normal B', c: 'Normal C' },
    ];
    const columns: ColumnsType<Row> = [
      {
        key: 'a',
        dataIndex: 'a',
        title: 'A',
        width: 120,
        onCell: (record) =>
          (record.id === 'r1' ? { colSpan: 2 } : { rowSpan: 0 }) as React.TdHTMLAttributes<HTMLTableCellElement>,
      },
      {
        key: 'b',
        dataIndex: 'b',
        title: 'B',
        width: 180,
        onCell: (record) => (record.id === 'r1' ? { colSpan: 0 } : {}) as React.TdHTMLAttributes<HTMLTableCellElement>,
      },
      { key: 'c', dataIndex: 'c', title: 'C', width: 100 },
    ];

    const { container } = render(
      <TableView
        virtual
        columns={columns}
        dataSource={rows}
        rowKey="id"
        scroll={{ x: 400, y: 200 }}
        viewportWidth={400}
        dragItems={[]}
        labels={{ edit: 'Edit cell', drag: 'Move row' }}
        pagination={false}
      />,
    );

    const row1Cells = container.querySelectorAll('[data-row-key="r1"] [role="cell"]');
    // colSpan=2 merges A (120) + B (180) = 300px and omits B (colSpan=0), leaving 2 cells (A+B, C).
    expect(row1Cells.length).toBe(2);
    expect((row1Cells[0] as HTMLElement).style.width).toBe('300px');
    expect(row1Cells[0].getAttribute('aria-colspan')).toBe('2');
    expect(row1Cells[1].textContent).toBe('Tail C');

    // rowSpan=0 keeps a hidden placeholder cell so columns B and C stay aligned.
    const row2Cells = container.querySelectorAll('[data-row-key="r2"] [role="cell"]');
    expect(row2Cells.length).toBe(3);
    expect((row2Cells[0] as HTMLElement).style.visibility).toBe('hidden');
    expect(row2Cells[1].textContent).toBe('Normal B');
  });

  it('adopts initial uniform row height from ResizeObserver borderBoxSize without extra re-renders on scroll', () => {
    const callbacks: Array<ResizeObserverCallback> = [];
    const OriginalRO = globalThis.ResizeObserver;
    class MockResizeObserver {
      callback: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb;
        callbacks.push(cb);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const renderCounts = new Map<string, number>();
      const rows: Row[] = Array.from({ length: 80 }, (_, i) => ({ id: `row-${i}`, name: `Row ${i}` }));
      const columns: ColumnsType<Row> = [
        {
          key: 'name',
          dataIndex: 'name',
          title: 'Name',
          width: 200,
          render: (value: string, record: Row) => {
            const id = String(record.id);
            renderCounts.set(id, (renderCounts.get(id) || 0) + 1);
            return <span>{value}</span>;
          },
        },
      ];

      const { container } = render(
        <TableView
          virtual
          columns={columns}
          dataSource={rows}
          rowKey="id"
          scroll={{ x: 400, y: 240 }}
          viewportWidth={400}
          dragItems={[]}
          labels={{ edit: 'Edit cell', drag: 'Move row' }}
          pagination={false}
        />,
      );

      // Fire initial ResizeObserver batch reporting uniform 56px borderBoxSize height.
      const initialRowEls = Array.from(container.querySelectorAll('.ant-table-row[data-row-key]'));
      const bodyObserverCb = callbacks[callbacks.length - 1];
      act(() => {
        bodyObserverCb(
          initialRowEls.map(
            (target) =>
              ({
                target,
                borderBoxSize: [{ blockSize: 56, inlineSize: 400 }],
              }) as unknown as ResizeObserverEntry,
          ),
          {} as ResizeObserver,
        );
      });

      const holder = container.querySelector('.ant-table-tbody-virtual-holder') as HTMLDivElement;
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        cb(0);
        return 1;
      });
      act(() => {
        holder.scrollTop = 600;
        fireEvent.scroll(holder);
      });

      const scrolledRowEls = Array.from(container.querySelectorAll('.ant-table-row[data-row-key]'));
      const sampleKey = scrolledRowEls[0].getAttribute('data-row-key') || '';
      const countBeforeObserver = renderCounts.get(sampleKey) ?? 0;

      // Reporting 56px for newly mounted rows matches the adopted baseline -> zero extra re-renders.
      act(() => {
        bodyObserverCb(
          scrolledRowEls.map(
            (target) =>
              ({
                target,
                borderBoxSize: [{ blockSize: 56, inlineSize: 400 }],
              }) as unknown as ResizeObserverEntry,
          ),
          {} as ResizeObserver,
        );
      });
      expect(renderCounts.get(sampleKey)).toBe(countBeforeObserver);
    } finally {
      globalThis.ResizeObserver = OriginalRO;
    }
  });

  it('re-renders only the toggled row when rowSelection changes', () => {
    const renderCounts = new Map<string, number>();
    const rows: Row[] = [
      { id: 'r1', name: 'One' },
      { id: 'r2', name: 'Two' },
      { id: 'r3', name: 'Three' },
    ];
    const columns: ColumnsType<Row> = [
      {
        key: 'name',
        dataIndex: 'name',
        title: 'Name',
        width: 200,
        render: (value: string, record: Row) => {
          const id = String(record.id);
          renderCounts.set(id, (renderCounts.get(id) || 0) + 1);
          return <span>{value}</span>;
        },
      },
    ];
    const onSelect = vi.fn();

    function ControlledTable() {
      const [selectedKeys, setSelectedKeys] = React.useState<React.Key[]>([]);
      const rowSelection = React.useMemo(
        () => ({
          selectedRowKeys: selectedKeys,
          onChange: (keys: React.Key[]) => {
            onSelect(keys);
            setSelectedKeys(keys);
          },
        }),
        [selectedKeys],
      );
      return (
        <TableView
          virtual
          columns={columns}
          dataSource={rows}
          rowKey="id"
          scroll={{ x: 400, y: 200 }}
          viewportWidth={400}
          dragItems={[]}
          rowSelection={rowSelection}
          labels={{ edit: 'Edit cell', drag: 'Move row' }}
          pagination={false}
        />
      );
    }

    const { container } = render(<ControlledTable />);
    const r1Before = renderCounts.get('r1') ?? 0;
    const r2Before = renderCounts.get('r2') ?? 0;
    const r3Before = renderCounts.get('r3') ?? 0;

    const r1Checkbox = container.querySelector('[data-row-key="r1"] input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(r1Checkbox);

    expect(onSelect).toHaveBeenCalledWith(['r1']);
    expect(renderCounts.get('r1')).toBe(r1Before + 1);
    expect(renderCounts.get('r2')).toBe(r2Before);
    expect(renderCounts.get('r3')).toBe(r3Before);
  });

  it('keeps multiple fixed left and right header cells sticky at exact offsets instead of sliding on horizontal scroll', () => {
    const rows: Row[] = [{ id: 'r1', l1: 'L1', l2: 'L2', m1: 'M1', r1: 'R1', r2: 'R2' }];
    const columns: ColumnsType<Row> = [
      { key: 'l1', dataIndex: 'l1', title: 'Left 1', width: 120, fixed: 'left' },
      { key: 'l2', dataIndex: 'l2', title: 'Left 2', width: 150, fixed: 'left' },
      ...Array.from({ length: 10 }, (_, i) => ({
        key: `m${i}`,
        dataIndex: 'm1',
        title: `Mid ${i}`,
        width: 140,
      })),
      { key: 'r1', dataIndex: 'r1', title: 'Right 1', width: 140, fixed: 'right' },
      { key: 'r2', dataIndex: 'r2', title: 'Right 2', width: 120, fixed: 'right' },
    ];

    const { container } = render(
      <TableView
        virtual
        columns={columns}
        dataSource={rows}
        rowKey="id"
        rowSelection={{ columnWidth: 50, selectedRowKeys: [], onChange: () => undefined }}
        scroll={{ x: 2000, y: 300 }}
        viewportWidth={800}
        dragItems={[]}
        labels={{ edit: 'Edit cell', drag: 'Move row' }}
        pagination={false}
      />,
    );

    const ths = Array.from(container.querySelectorAll('.ant-table-header th')) as HTMLElement[];
    const left1Th = ths.find((th) => th.textContent?.includes('Left 1'));
    const left2Th = ths.find((th) => th.textContent?.includes('Left 2'));
    const right1Th = ths.find((th) => th.textContent?.includes('Right 1'));
    const right2Th = ths.find((th) => th.textContent?.includes('Right 2'));

    expect(left1Th?.style.position).toBe('sticky');
    expect(left1Th?.style.left).toBe('50px');
    expect(left2Th?.style.position).toBe('sticky');
    expect(left2Th?.style.left).toBe('170px');
    expect(right2Th?.style.position).toBe('sticky');
    expect(right2Th?.style.right).toBe('0px');
    expect(right1Th?.style.position).toBe('sticky');
    expect(right1Th?.style.right).toBe('120px');
  });

  it('keeps all center columns mounted when a wrap/variable-height column is present and prevents height collapse under horizontal virtualization', () => {
    const rows: Row[] = [
      {
        id: 'r1',
        ...Object.fromEntries(Array.from({ length: 24 }, (_, c) => [`c${c}`, `V${c}`])),
      },
    ];
    const colsWithWrap: ColumnsType<Row> = Array.from({ length: 24 }, (_, c) => {
      const col = { key: `c${c}`, dataIndex: `c${c}`, title: `Col ${c}`, width: 140 };
      return c === 20 ? markVariableHeightColumn(col) : col;
    });

    const { container } = render(
      <TableView
        virtual
        columns={colsWithWrap}
        dataSource={rows}
        rowKey="id"
        scroll={{ x: 3360, y: 300 }}
        viewportWidth={700}
        dragItems={[]}
        labels={{ edit: 'Edit cell', drag: 'Move row' }}
        pagination={false}
      />,
    );

    // Column 20 (variable height) is already mounted at scrollLeft=0 so scrolling right cannot change row height.
    const row = container.querySelector('.ant-table-row[data-row-key="r1"]');
    expect(row?.textContent).toContain('V20');

    // When > 40 center columns force horizontal virtualization, high-water mark minHeight prevents shrinking back down.
    cleanup();
    const callbacks: ResizeObserverCallback[] = [];
    const OriginalRO = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    try {
      const wideCols: ColumnsType<Row> = Array.from({ length: 45 }, (_, c) => {
        const col = { key: `c${c}`, dataIndex: `c${c}`, title: `Col ${c}`, width: 120 };
        return c === 20 ? markVariableHeightColumn(col) : col;
      });
      const wideRows: Row[] = [
        { id: 'w1', ...Object.fromEntries(Array.from({ length: 45 }, (_, c) => [`c${c}`, `W${c}`])) },
      ];
      const { container: wideContainer } = render(
        <TableView
          virtual
          columns={wideCols}
          dataSource={wideRows}
          rowKey="id"
          scroll={{ x: 5400, y: 300 }}
          viewportWidth={700}
          dragItems={[]}
          labels={{ edit: 'Edit cell', drag: 'Move row' }}
          pagination={false}
        />,
      );
      const rowEl = wideContainer.querySelector('.ant-table-row[data-row-key="w1"]') as HTMLElement;
      const bodyCb = callbacks[callbacks.length - 1];
      // Initial baseline adoption at 47px
      act(() => {
        bodyCb(
          [{ target: rowEl, borderBoxSize: [{ blockSize: 47, inlineSize: 5400 }] } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      // Simulate tall column entering view -> grows to 96px
      act(() => {
        bodyCb(
          [{ target: rowEl, borderBoxSize: [{ blockSize: 96, inlineSize: 5400 }] } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(rowEl.style.minHeight).toBe('96px');
      // Simulate scrolling past tall column -> observer reports 47px, but minHeight stays locked at 96px
      act(() => {
        bodyCb(
          [{ target: rowEl, borderBoxSize: [{ blockSize: 47, inlineSize: 5400 }] } as unknown as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(rowEl.style.minHeight).toBe('96px');
    } finally {
      globalThis.ResizeObserver = OriginalRO;
    }
  });
});
