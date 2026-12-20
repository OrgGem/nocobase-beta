import React, { Profiler, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ColumnsType } from 'antd/es/table/interface';
import type { TableColumnModel } from '@nocobase/client-v2';
import { RowControls, TableView } from '../src/client-v2/TableView';
import { flattenRows, Row } from '../src/client-v2/data';

type Options = {
  count: number;
  cols?: number;
  virtual: boolean;
  tree?: boolean;
  drag?: boolean;
  edit?: boolean;
  revision?: number;
};
type Measurement = { paintMs: number; reactRenderMs: number; longTasks: number; longTaskMs: number };
type FixtureWindow = Window & {
  configure: (options: Options) => Promise<Measurement>;
  changes: { moves: string[][]; edits: string[]; selection: React.Key[]; page: number };
};
const browser = window as unknown as FixtureWindow;
browser.changes = { moves: [], edits: [], selection: [], page: 1 };
const root = createRoot(document.getElementById('root'));
let complete: (measurement: Measurement) => void;
let start = 0;
let reactRenderMs = 0;
const longTasks: PerformanceEntry[] = [];
new PerformanceObserver((list) => longTasks.push(...list.getEntries())).observe({ type: 'longtask', buffered: true });

function Fixture({ options }: { options: Options }) {
  const [expanded, setExpanded] = useState<React.Key[]>([]);
  const [selected, setSelected] = useState<React.Key[]>([]);
  const [editor, setEditor] = useState<string>();
  const [page, setPage] = useState(1);
  const colCount = options.cols || 20;
  const rows: Row[] = Array.from({ length: options.count }, (_, i) => ({
    code: `row-${i}`,
    value: `${options.revision || 0}:${i}`,
    parent: true,
    ...(options.tree && i < 3 ? { children: [{ code: `child-${i}`, value: `child ${i}` }] } : {}),
  }));
  const columns: ColumnsType<Row> = Array.from({ length: colCount }, (_, i) => ({
    key: `col-${i}`,
    title: `Column ${i}`,
    dataIndex: 'value',
    width: i === 0 ? 240 : 120,
    ...(i === 0 ? { fixed: 'left' as const } : {}),
    ...(i === colCount - 1 && colCount > 20 ? { fixed: 'right' as const } : {}),
    render: (value: string, record, index) =>
      i === 0 ? (
        <RowControls index={index + 1} draggable={!!options.drag}>
          <span>
            {String(record.code)} {value}
          </span>
        </RowControls>
      ) : (
        <span data-field={i}>
          <span>
            {i}:{value}
          </span>
        </span>
      ),
    onCell: (record) => ({
      className: 'fixture-cell',
      ...(i === 1 && options.edit ? { editable: true, record, model: {} as TableColumnModel } : {}),
    }),
  }));
  useLayoutEffect(() => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const tasks = longTasks.filter((task) => task.startTime >= start);
        complete?.({
          paintMs: performance.now() - start,
          reactRenderMs,
          longTasks: tasks.length,
          longTaskMs: tasks.reduce((sum, task) => sum + task.duration, 0),
        });
        longTasks.length = 0;
      }),
    );
  }, [options]);
  return (
    <>
      <TableView
        virtual={options.virtual}
        columns={columns}
        dataSource={rows}
        rowKey="code"
        scroll={{ x: 240 + (colCount - 1) * 120 + 50, y: 600 }}
        size="small"
        dragItems={flattenRows(rows, 'code', new Set(expanded.map(String))).map((row) => String(row.code))}
        onMove={
          options.drag
            ? async (source, target) => {
                browser.changes.moves.push([source, target]);
              }
            : undefined
        }
        labels={{ edit: 'Edit cell', drag: 'Move row' }}
        onEdit={async (record) => {
          setEditor(String(record.code));
          browser.changes.edits.push(String(record.code));
        }}
        rowSelection={{
          columnWidth: 50,
          selectedRowKeys: selected,
          onChange: (keys) => {
            setSelected(keys);
            browser.changes.selection = keys;
          },
        }}
        expandable={{ expandedRowKeys: expanded, onExpandedRowsChange: (keys) => setExpanded([...keys]) }}
        pagination={{
          current: page,
          pageSize: options.count,
          total: options.count * 2,
          onChange: (next) => {
            setPage(next);
            browser.changes.page = next;
          },
        }}
      />
      {editor && (
        <div role="dialog" style={{ position: 'fixed', top: 10, right: 10, background: 'white', zIndex: 2000 }}>
          <label>
            Edited record
            <input aria-label="Edited record" defaultValue={editor} />
          </label>
          <button onClick={() => setEditor(undefined)}>Close editor</button>
        </div>
      )}
    </>
  );
}

browser.configure = (options) =>
  new Promise((resolve) => {
    complete = resolve;
    start = performance.now();
    reactRenderMs = 0;
    root.render(
      <Profiler
        id="table"
        onRender={(_id, _phase, actualDuration) => {
          reactRenderMs += actualDuration;
        }}
      >
        <Fixture
          options={options}
          key={`${options.count}-${options.cols || 20}-${options.virtual}-${!!options.tree}-${!!options.drag}`}
        />
      </Profiler>,
    );
  });
