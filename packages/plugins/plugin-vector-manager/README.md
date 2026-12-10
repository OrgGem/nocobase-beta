# Vector Manager 0.4.1

NocoBase **2.x** custom plugin (`client` v1, `client-v2`, and `server`) for **centralized multi-environment Vector agent management** and **1:1 Visual Pipeline Building**. Compatible with `timberio/vector:0.62.0-debian` and `timberio/vector:0.63.0-debian`.

**Hướng dẫn tiếng Việt:** [quản trị đa môi trường/server, thiết kế pipeline trực quan đẩy S3/NocoBase, lọc theo app/text/regex và đồng bộ hot-reload](docs/user-guide.vi.md).

## Key Capabilities in 0.4.1

1. **Multi-Environment & Multi-Server Fleet Management:**
   - Each Vector collector running on a server is registered as its own **Connection (`Vector Agent`)** grouped by **Environment** (`production`, `staging`, `uat`, `dev`, or custom tags) with its own AES-256-GCM encrypted Bearer token and retention policy.
   - Supports both **`Direct + Outbound`** mode (NocoBase probes `:8686/health` & `:9598/metrics` over internal VPC/VPN) and **`Outbound-Only`** mode (remote servers behind NAT/firewalls push logs and heartbeats outbound to NocoBase without opening inbound ports).
   - Filter logs, 24h error rates, and audit history across **All Environments**, a specific **Environment**, or a specific **Vector Agent**.
2. **1:1 Visual Pipeline Builder (`PipelineSpec ⇄ Vector YAML`):**
   - Configure native Vector pipelines directly in the UI with instant **Live Vector YAML Preview** and lossless bidirectional **`Raw YAML ⇄ Visual Builder`** reverse-mapping (existing raw sources, sinks, VRL filters, and custom Vector blocks are preserved when switching modes):
     - **Sources:** `file` (include/exclude globs, `read_from`, multiline stacktrace regex), `docker_logs` (labels, include/exclude containers), and `journald`.
     - **Transforms & VRL Filter Rules:** Filter and route by **App/Service**, **Log Level**, **Text substring**, **Regex match / noise exclusion**, plus custom VRL remap snippets.
     - **Destinations & Periodic Schedules:** Route different filter branches in parallel to **NocoBase Log Viewer** (`type: http`), **AWS S3 / MinIO** (`type: aws_s3` with date/service `key_prefix`, `gzip`/`zstd`, periodic `batch.timeout_secs` such as every 1m / 5m / 15m / 1h, and `batch.max_bytes`), **Grafana Loki**, **Elasticsearch**, and **HTTP Webhooks**, backed by disk or memory buffers.
   - **Clone Pipeline:** Copy pipeline configurations across agents in one click.
3. **Zero-Socket Remote Config Sync & Hot-Reload:**
   - Publish a configuration revision on NocoBase UI → remote agents running [`docker/production-ha/vector/compose.agent.yml`](../../../docker/production-ha/vector/compose.agent.yml) (`vector --watch-config` + `vector-sync` `curlimages/curl` sidecar) pull `GET /api/vectorManager:agentConfig` with `ETag` / `If-None-Match` (`304 Not Modified`), atomically update `/etc/vector/vector.yaml`, hot-reload Vector without losing disk buffers, and report sync status via `POST /api/vectorManager:agentHeartbeat`.
   - Seamless automatic migration from `0.3.2`: existing `'main'` connection, `$env` variables, historical logs, and revisions are preserved under the `'default'` connection.

## Private Collections

All internal collections reject generic NocoBase CRUD with `403` (even for `root`) and are accessed exclusively through audited `vectorManager:*` actions:

- `vectorManagerConnections`: per-server agent metadata, `environment`, `mode`, endpoints, `encryptedIngestToken`, `tokenHash`, `retentionDays`, `publishedRevision`, `publishedHash`, `reportedHash`, `syncStatus`, `lastHeartbeatAt`, `lastIngestAt`.
- `vectorManagerSettings`: legacy `'main'` mirror + HA `'retention'` cleanup lease.
- `vectorManagerLogs`: `connectionId`, `environment`, `eventId` (unique SHA-256), `timestamp`, `receivedAt`, `container`, `service`, `level`, `stream`, `message`, `metadata`.
- `vectorManagerConfigs`: `requestId`, `(connectionId, revision)` unique monotonic sequence, `configMode` (`builder` | `raw`), `pipelineSpec` (`JSON`), `yaml`, `hash`, `status` (`saved` | `published`).
- `vectorManagerAudits`: `requestId`, `connectionId`, `actor`, `operation`, `status`, `detail`, `createdAt`.

## Validation and Packaging

Run server tests sequentially from the repository root in PowerShell:

```powershell
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/plugin.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/connection.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/ingest-and-store.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/multi-agent-pipeline.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/dashboard.test.tsx --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/Configuration.test.tsx --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/registration.test.ts --run
node packages/plugins/plugin-vector-manager/scripts/typecheck.mjs
yarn eslint --fix packages/plugins/plugin-vector-manager/src
yarn nocobase build plugin-vector-manager --no-dts
```
