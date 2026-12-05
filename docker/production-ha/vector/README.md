# Standalone Vector Collector for NocoBase Vector Manager (0.3.0+)

Target architecture requires **only Vector** on the collector side (`timberio/vector:0.62.0-debian` or `timberio/vector:0.63.0-debian`). NocoBase reads `/health` (`:8686`) and Prometheus `/metrics` (`:9598`) directly from Vector over the shared Docker network, while Vector pushes NDJSON log batches to `POST /api/vectorManager:ingestLogs` on NocoBase.

```text
NocoBase log files (read-only mount) → Vector (disk buffer) → POST /api/vectorManager:ingestLogs → NocoBase DB
NocoBase UI (v1/v2) → NocoBase ACL/API → GET http://vector:8686/health & http://vector:9598/metrics
```

## 1. Fresh Installation (Standalone Vector Only)

1. Generate `.env` and `.secrets/ingest-token` (idempotent; preserves existing secrets):
   ```powershell
   Set-Location docker/production-ha/vector
   ./init.ps1
   ```
2. Verify `NOCOBASE_NETWORK` and `NOCOBASE_STORAGE_VOLUME` in `.env` match your NocoBase Compose stack.
3. Validate and start standalone Vector (`compose.direct.yml` mounts NocoBase's storage volume read-only at `/var/log/nocobase:ro`, preserves the `vector-buffer` disk buffer volume, and never mounts `/var/run/docker.sock`):
   ```powershell
   docker compose -f compose.yml config --quiet
   docker compose -f compose.yml up -d
   docker compose -f compose.yml exec vector vector validate --no-environment --skip-healthchecks /etc/vector/vector.yaml
   ```
   - **Optional `docker_logs` source:** If your deployment must collect container stdout/stderr from services that do not write log files, review the host security boundary of granting Docker socket read access to Vector, set `include_labels` in `vector.direct.docker.yaml`, and combine `-f compose.yml -f compose.direct.docker-logs.yml`. Never grant Docker socket access to NocoBase for Vector Manager.
4. Install `plugin-vector-manager-0.3.2.tgz` on NocoBase, run `yarn nocobase upgrade`, and rolling-restart `app1` then `app2` with your pure NocoBase `compose.ha.yml` (no `VECTOR_*` Docker container env overrides or `nocobase.override.yml` needed). On install/startup, the plugin auto-creates `VECTOR_API_URL`, `VECTOR_METRICS_URL`, `VECTOR_RETENTION_DAYS`, and `VECTOR_INGEST_TOKEN` (`secret`) in **Settings → Variables and secrets** if missing — update `VECTOR_INGEST_TOKEN` (or `.secrets/ingest-token`) so both sides match.

## 2. Cutover from 0.2.0 Companion Stack (`controller` + `docker-reader` + `db`)

Keep the existing `compose.legacy-0.2.0.yml` companion services available until cutover verification completes:

1. **Back up companion PostgreSQL, revisions, audits, and the live `/etc/vector/vector.yaml` on volume** (active volume config may differ from `./vector.yaml` in git):
   ```powershell
   node migrate-history.mjs --mode backup --dir ./backup-0.2.0 --compose ./compose.legacy-0.2.0.yml
   ```
2. **Deploy `plugin-vector-manager-0.3.2.tgz` rolling across `app1` and `app2`**, configure direct endpoints + ingest token in NocoBase UI (**Variables and secrets**), and verify both nodes accept `POST /api/vectorManager:ingestLogs`.
3. **Import and reconcile history** (resumable via `import-checkpoint.json`; pauses retention cleanup during verification):
   ```powershell
   node migrate-history.mjs --mode import --dir ./backup-0.2.0 --nocobase http://127.0.0.1:13000 --token <ADMIN_JWT>
   node migrate-history.mjs --mode reconcile --dir ./backup-0.2.0 --nocobase http://127.0.0.1:13000 --token <ADMIN_JWT>
   ```
4. **Switch Vector to `compose.direct.yml`** keeping the existing `vector-buffer` volume so buffered events are preserved.
5. **Retire companion services** after verifying health, metrics, live ingestion, deduplication across nodes, and historical search:
   ```powershell
   docker compose -f compose.yml stop controller docker-reader db
   ```
   Preserve `logs-db`, `vector-config`, and `./backup-0.2.0` per your data retention policy; never run `docker compose down -v` during cutover.
6. **Rollback:** If verification fails, switch Vector back to `compose.yml`, reinstall `plugin-vector-manager-0.2.0.tgz` (legacy `url` and `encryptedToken` remain intact in `vectorManagerSettings`), and retain `./backup-0.2.0` plus any newly ingested rows in `vectorManagerLogs`.
