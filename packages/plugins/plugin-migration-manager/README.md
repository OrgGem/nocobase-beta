# plugin-migration-manager

Migrate NocoBase 2.x collections, fields, workflows (`current: true`), desktop routes, Modern v2 `FlowModels` (`flowPage`), and Legacy v1 `uiSchemas` across environments with zero-downtime live synchronization.

## Key Capabilities

- **Dual-Runtime Schema & UI Migration**: Exports and imports Modern v2 (`flowModels` / `flowPage`) and Legacy v1 (`uiSchemas` / `page`), nested `desktopRoutes` (including `group` folders and `link` entries), `workflows` (`current: true` with preserved `key`), and `collections` (two-pass scalar + association creation preserving `inherits`, `autoGenId`, `sortable`, and custom primary keys).
- **HA-Safe Live Synchronization**: Synchronizes table schemas at runtime and broadcasts metadata reloads via `app.pubSubManager` without calling `app:restart`.
- **Multi-Channel Transport**:
  - **Local**: Direct browser `.json` download/upload or server archive (`storage/migration-manager/packages`, optional `.json.gz`).
  - **External Storage**: Integrates with `plugin-external-storage-manager` virtual directories (`s3-private`, `sftp-private`) and `@nocobase/plugin-file-manager` storage engines.
  - **Git Manager**: Integrates with `plugin-git-manager` using isolated temporary `git worktree` commits in either deterministic **Structured Directory** layout (`manifest.json`, `collections/`, `workflows/`, `flow-models/`, `ui-schemas/`, `routes/`) or **Single File** layout, and reads from any branch, tag, or commit SHA without mutating the working tree.
- **NocoBase Workflow Integration**:
  - Custom instructions (`migration-export`, `migration-validate`, `migration-import`) available on both v2 and v1 workflow canvases.
  - Managed outbox workflows (`migration-export-run`, `migration-import-direct`, and `migration-import-approval` with `@nocobase/plugin-workflow-manual` Task Center approval gate) backed by a cluster-locked reconciler.
