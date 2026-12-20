# Table render optimizer

Custom plugin `plugin-table-render-optimizer`, version **0.2.0**, for existing NocoBase FlowEngine v2 table blocks.

## Behavior

When enabled and the browser is reloaded, the plugin registers a subclass under the existing `TableBlockModel` identity. Saved block UIDs, `use`, columns, actions, resources and ACL metadata remain intact.

- Applies automatically to standard v2 tables, including those displayed in the legacy `/admin` shell; the modern entry is `/v` when that is the host's configured prefix.
- **Synchronous fast-path cell & row-action rendering**: Eligible standard display columns (text, number, percent, enum/select, datetime, time, checkbox, URL, password, icon, JSON, and association title fields including `clickToOpen`) and static row actions render synchronously without per-cell `ForkFlowModel`, `Form.Item`, `<DndProvider>`, or async `useApplyAutoFlows` blank-frame delays. Forks are created lazily only on click. Columns or actions with dynamic instance flows, linkage rules, JS fields/columns, or custom components automatically fall back to the native renderer.
- **2D virtualization with overscan & memoization**: Native-scroll virtual body (`components.body`) with 8-row vertical overscan, horizontal column windowing (`fixed` left/right columns remain pinned), variable row-height tracking, `React.memo` rows, CSS containment (`contain: layout style paint`), CSS-mask quick-edit triggers (no per-cell SVG icon tree), and per-`allowedActions` cached `canQuickEdit` checks.
- Includes selection, pagination, sorting, row actions, quick edit, tree expansion, drag sorting, fixed columns and summary forwarding.
- During pagination, the current data and page number stay visible while the resource requests the new page. The loading indicator can update independently of the table, and a failed request leaves the current page available for retry.
- Only tables with row sorting enabled mount drag sensors, the accessibility announcements, and the drag overlay. Automatic height observes the table container, while fixed and full heights still account for the header and pagination controls.
- Quick edit opens the native `QuickEditFormModel`, checks permission again at click time and applies results by the collection key. A late save cannot overwrite a different record after pagination.
- Drag sorting uses the existing resource `move` action. Keyboard navigation continues when the source row leaves the virtual window. The server remains the owner of row order.
- Fixed/fill block heights are preserved. Automatic-height tables have a maximum body viewport of 600 px by default.
- The page designer uses the native renderer. Formily v1 tables, specialized subclasses such as Gantt/TableSelect, and form subtables are outside this override.

The plugin neither changes server API/ACL semantics nor caches query results. Virtualization limits mounted React/DOM rows, not every FlowEngine allocation. Native field/action forks retain their existing lifecycle, including contexts used by open views.

## Settings and rollback

In the block's flow settings, **Table rendering** provides **Optimized / Native** and **Maximum body height (px)**. Settings are stored in the existing model:

```json
{
  "tableRenderOptimizerSettings": {
    "render": { "mode": "auto", "maxHeight": 600 }
  }
}
```

Absent settings use these defaults without modifying saved blocks. Positive integer heights are accepted; invalid values use 600 px. Existing fixed/fill block height settings take precedence.

Choose **Native** to revert one block. Disable the plugin and reload to revert all blocks. No schema migration or data rollback is required. The installer does not replace existing instances or overwrite a model owned by another plugin; such conflicts produce a console diagnostic.

## Compatibility and validation boundary

The candidate declares NocoBase **2.2.52–2.2.57** with the host's Ant Design **5.24.2** and dnd-kit sortable **7.x**. Tests run against checkout 2.2.57. The exact table block, table column, quick-edit form, plugin manager and FlowEngine registry source contracts were compared with the local 2.2.52 revision (`68de086c18dc59726026bd4a9f1b002ef392c22d^`) and are unchanged. This is source compatibility evidence, not a Docker installation test.

**Deployed and verified on NocoBase 2.2.52, `nocobase-portal` app1/app2/app3 on 2026-12-20 (v0.2.0).** Real-host `/v/admin/` + `/admin/` checks passed for 200-row × 31-column tables (23 mounted rows × 12 cells, 0 scroll long tasks, 0 blank cells, 0 skeletons), pagination (236–291 ms vs native timeout >60s), horizontal column windowing with fixed left/right columns, quick-edit persistence, fast row-action popups, live XSS/URL-scheme protection, and existing page compatibility (`/v/admin/ja6pdp81gpg`). See [the deployment report and measurement limits](docs/deployment.vi.md). Relation/JS fields, complex row/field ACL roles and long-duration host memory behavior still need workload-specific validation. This plugin cannot remedy slow SQL or oversized metadata responses.

## Local validation

Run from the repository root in PowerShell:

```powershell
yarn test:client packages/plugins/plugin-table-render-optimizer --run
yarn test:client packages/core/client-v2/src/flow/models/blocks/table --run
node --max-old-space-size=8192 packages/plugins/plugin-table-render-optimizer/scripts/typecheck.cjs
yarn eslint --fix 'packages/plugins/plugin-table-render-optimizer/src/**/*.{ts,tsx}' 'packages/plugins/plugin-table-render-optimizer/scripts/*.tsx'
node packages/plugins/plugin-table-render-optimizer/scripts/browser-check.cjs
yarn nocobase build plugin-table-render-optimizer --no-dts
```

After a successful build, run `npm pack` from this plugin directory. Verify nonempty `dist/client/index.js`, `dist/client-v2/index.js`, `dist/server/index.js`, locale JSON and `dist/externalVersion.js` before using the archive.

`scripts/browser-check.cjs` serves an isolated fixture on an ephemeral loopback port and uses headless Chrome (Chromium fallback). It never uses a personal browser profile or installs anything into NocoBase. Its temporary directory is removed in `finally`.

The fixture checks bounded mounted rows, tree expansion, selection, editing while the source row is unmounted, pointer drag and keyboard drag across virtual windows. It benchmarks 20/50/100/500/1000 rows with 20 columns, 5 warmups and 20 measured updates, recording a two-animation-frame paint proxy, React Profiler render duration, long tasks and memory/listeners over 50 further updates. Results are in [`docs/browser-results.json`](docs/browser-results.json). These measurements compare the plugin's AntD rendering surface with a nonvirtual AntD surface using identical **synthetic cells**, not the complete native NocoBase renderer. Full-host API/field/action timings are intentionally not inferred from them.

## References

- [NocoBase block extension](https://nocode.docs.nocobase.com/plugin-development/client/flow-engine/block)
- [Ant Design v5 Table: virtualization and ref requirements](https://5x.ant.design/components/table/)
- Host source: `packages/core/flow-engine/src/flowEngine.ts` (`registerModels`), `packages/core/client-v2/src/flow/models/blocks/table/TableBlockModel.tsx`, `TableColumnModel.tsx`, and `blocks/form/QuickEditFormModel.tsx`.

Only public NocoBase package exports are imported. The small local adapters implement the observable table behavior of unexported host helpers; no core prototype or private import is patched.
