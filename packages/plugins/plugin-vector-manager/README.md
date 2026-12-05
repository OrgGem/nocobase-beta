# Vector Manager 0.3.2

NocoBase **2.x** custom plugin (`client` v1, `client-v2`, and `server`) that connects **directly** to Vector without a companion `controller`, `docker-reader` proxy, or any Docker environment variable overrides on NocoBase containers. Compatible with `timberio/vector:0.62.0-debian` and `timberio/vector:0.63.0-debian`.

**Hướng dẫn tiếng Việt:** [tìm log, phân quyền, kết nối trực tiếp, phiên bản YAML và chuyển đổi từ 0.2.0](docs/user-guide.vi.md).

## Architecture

| Flow | Responsibility |
| --- | --- |
| Browser → NocoBase backend | View health/metrics, search logs, and manage/export YAML versions under NocoBase ACL. |
| NocoBase backend → Vector | Independently query Vector HTTP `/health` (`:8686`) and Prometheus `/metrics` (`:9598`) over an internal network with timeout, streamed byte caps, and redirects disabled. |
| Vector → NocoBase backend | Vector HTTP sink pushes NDJSON batches to `POST /api/vectorManager:ingestLogs` using a dedicated machine Bearer token. |
| NocoBase backend → NocoBase DB | Stores connection settings, deduplicated logs (`eventId` unique), YAML versions (`Saved` / `Đã lưu`), and transactional audit history across HA nodes. |

Container lifecycle control (`start`/`stop`/`restart`) and Docker socket access have been removed from the plugin. Saved YAML versions live in NocoBase DB and can be edited, validated (syntax + literal-secret guard), restored, and exported even when Vector is offline; file deployment (e.g. `rclone`) and collector reload are handled outside the plugin.

## Private Collections

Synced automatically by `yarn nocobase upgrade` (direct generic CRUD is blocked with `403`, including for `root`):

- `vectorManagerSettings`: `apiUrl`, `metricsUrl`, `encryptedIngestToken` (AES-256-GCM), `retentionDays`, `retentionRunAt`, `revision`, `updatedBy` (retains 0.2.0 `url` and `encryptedToken` untouched for rollback during cutover).
- `vectorManagerLogs`: `id` (`BIGINT`), `eventId` (unique SHA-256), `timestamp`, `receivedAt`, `container`, `service`, `level`, `stream`, `message`, `metadata`.
- `vectorManagerConfigs`: `requestId`, `revision` (unique monotonic integer), `actor`, `operation`, `baseHash`, `hash`, `yaml`, `status` (`saved` for new versions; legacy statuses preserved on import), `createdAt`.
- `vectorManagerAudits`: `requestId`, `actor`, `operation`, `status`, `detail`, `createdAt`.

## NocoBase Variables and Secrets (`$env`) — Zero Container Env Required

No `VECTOR_*` Docker container environment variables or Compose overrides are needed on NocoBase nodes. Configure endpoints and the machine ingest token either directly in **Settings → Vector Manager → Configuration** or in NocoBase **Settings → Variables and secrets** (`@nocobase/plugin-environment-variables`):

| NocoBase Variable (`$env`) | Type | Example / Purpose |
| --- | --- | --- |
| `VECTOR_API_URL` | `default` | `http://vector:8686/health` — Vector HTTP health endpoint. |
| `VECTOR_METRICS_URL` | `default` | `http://vector:9598/metrics` — Prometheus exporter endpoint. |
| `VECTOR_INGEST_TOKEN` | `secret` | Shared machine Bearer token (`>= 32` chars) for `POST /api/vectorManager:ingestLogs`. |
| `VECTOR_RETENTION_DAYS` | `default` | Retention window in days (`1–365`, default `7`). |

Saving plain values in **Vector Manager → Configuration** automatically syncs them into NocoBase **Variables and secrets** (with `VECTOR_INGEST_TOKEN` stored as an encrypted `secret` and broadcast across HA nodes). Installing, enabling, or starting the plugin also auto-creates any missing variable of the four (`http://vector:8686/health`, `http://vector:9598/metrics`, `7`, and a generated 64-character secret `VECTOR_INGEST_TOKEN`) without overwriting existing entries. Fields also accept `{{$env.CUSTOM_NAME}}` references directly.

## Fresh Installation (Standalone Vector)

See [`docker/production-ha/vector/README.md`](../../../docker/production-ha/vector/README.md):

```powershell
Set-Location docker/production-ha/vector
./init.ps1
docker compose -f compose.yml config --quiet
docker compose -f compose.yml up -d
```

Install `plugin-vector-manager-0.3.2.tgz` on NocoBase, run `yarn nocobase upgrade`, rolling-restart `app1` then `app2` (using your pure NocoBase `compose.ha.yml` — no `nocobase.override.yml` needed), and adjust `VECTOR_INGEST_TOKEN` / URLs in **Settings → Variables and secrets** (or **Settings → Vector Manager → Configuration**).

## Upgrading from 0.2.0 & Cutover

1. **Back up legacy companion data and active YAML** before changing containers:
   ```powershell
   Set-Location docker/production-ha/vector
   node migrate-history.mjs --mode backup --dir ./backup-0.2.0 --compose ./compose.legacy-0.2.0.yml
   ```
   Export and inspect `backup-0.2.0/active-vector.yaml` (the named `vector-config` volume may differ from the seed `vector.yaml` in git).
2. **Deploy plugin 0.3.2 rolling across NocoBase nodes** (`yarn nocobase pm update` + `yarn nocobase upgrade`, recreate `app1` wait healthy, then `app2`). Existing 0.2.0 `url` and `encryptedToken` columns remain intact in `vectorManagerSettings` for rollback, and direct endpoints are never inferred from the old controller URL.
3. **Configure direct Vector endpoints & ingest token** in **Settings → Vector Manager → Configuration** (automatically synced to NocoBase **Variables and secrets**), and verify `POST /api/vectorManager:ingestLogs` works on both nodes.
4. **Import & reconcile historical logs, YAML revisions, and audits** (automatically pauses log retention during reconciliation):
   ```powershell
   node migrate-history.mjs --mode import --dir ./backup-0.2.0 --nocobase http://127.0.0.1:13000 --token <ADMIN_JWT>
   node migrate-history.mjs --mode reconcile --dir ./backup-0.2.0 --nocobase http://127.0.0.1:13000 --token <ADMIN_JWT>
   ```
5. **Switch Vector to standalone `compose.direct.yml`** preserving the `vector-buffer` volume. Once health, metrics, live ingestion, and historical queries are verified, stop `controller`, `docker-reader`, and companion `db` (`docker compose -f compose.yml stop controller docker-reader db` — never run `down -v` until retention policy expires).
6. **Rollback (if needed before retiring companion stack):** restore the backed-up Vector sink/config, reinstall `plugin-vector-manager-0.2.0.tgz` (which reads the preserved `url` + `encryptedToken` row in `vectorManagerSettings`), and reconcile any logs ingested into `vectorManagerLogs` during the window.

## Permissions and APIs

- Snippets:
  - `pm.plugin-vector-manager.access`: menu container (no API actions).
  - `pm.plugin-vector-manager.view`: `overview`, `logs`, `audit`.
  - `pm.plugin-vector-manager.control`: retained on server as `VIEW_ACTIONS` only so legacy operator roles keep read access without gaining `configure`. Bookmarked `/admin/settings/vector-manager/control` routes redirect to the overview page.
  - `pm.plugin-vector-manager.configure`: `view` actions plus `connection`, `testConnection`, `saveConnection`, `config`, `validateConfig`, `saveConfig`, `restoreConfig`, `exportConfig`, `importHistory`, `reconcileHistory`.
- Machine endpoint:
  - `POST /api/vectorManager:ingestLogs`: accepts NDJSON or JSON array (`1–100` events, max `1 MiB` raw body, `identity` encoding only), authenticated exclusively via `Authorization: Bearer <ingestToken>`. Commits transactionally with `eventId` deduplication before returning `200`.

## Validation and Packaging

Run server tests sequentially from the repository root in PowerShell:

```powershell
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/plugin.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/connection.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/ingest-and-store.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/dashboard.test.tsx --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/Configuration.test.tsx --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/registration.test.ts --run
node packages/plugins/plugin-vector-manager/scripts/typecheck.mjs
yarn eslint --fix packages/plugins/plugin-vector-manager/src
yarn nocobase build plugin-vector-manager --no-dts
```
