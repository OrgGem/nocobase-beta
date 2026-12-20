# NocoBase Production HA Stack

> For the current two-server AWS ALB deployment, use
> [`docker-compose.app-ha.yml`](./docker-compose.app-ha.yml) with
> [`.env.app-ha.example`](./.env.app-ha.example). The original
> `docker-compose.yml` below remains the single-host all-in-one development and
> operations stack.

## HAProxy 3.0 and Data Plane API v3

Use [docker-compose.haproxy.yml](./docker-compose.haproxy.yml) for a 3-node HA
stack (`app1`, `app2`, `app3`) behind HAProxy (set `APP3_REPLICAS=0` if you
only want 2 app nodes). Every app node coordinates startup through PostgreSQL
`pg_advisory_lock` before running `install` or `upgrade`, then starts with
plain `yarn start` (without `--quickstart`) so concurrent restarts never race
on `db.sync()` or double-load plugins. Keep the same Compose project name,
environment file and storage volumes throughout an upgrade.

### First installation

#### Option A: Single-app UI bootstrap (recommended for an empty database)

Use single-app init mode when starting from a fresh database and installing
`plugin-cluster-manager` (and other custom plugins) through the NocoBase UI
before enabling multi-node HA:

1. Set the four init variables in `.env` so only `app1` starts, `app1` uses
   the local lock adapter until Cluster Manager is enabled, and HAProxy
   temporarily routes `http://127.0.0.1:13000` directly to `app1` without
   writing or modifying `haproxy_data/haproxy.cfg`:

```env
NOCOBASE_INIT_MODE=true
APP2_REPLICAS=0
APP3_REPLICAS=0
LOCK_ADAPTER_DEFAULT=local
```

2. Start the stack and wait for `app1` and `haproxy`:

```sh
docker compose -f docker-compose.haproxy.yml config --quiet
docker compose -f docker-compose.haproxy.yml up -d
```

3. Open `http://127.0.0.1:13000` (or your `HAPROXY_HTTP_PORT`), sign in with
   `INIT_ROOT_USERNAME` / `INIT_ROOT_PASSWORD`, and install + enable
   `plugin-cluster-manager` (plus `plugin-ha-scheduler` /
   `plugin-haproxy-dataplane` if needed) from the Plugin Manager UI.
4. Remove or comment out the four init variables in `.env` (returning to the
   HA defaults `NOCOBASE_INIT_MODE=false`, `APP2_REPLICAS=1`, `APP3_REPLICAS=1`,
   `LOCK_ADAPTER_DEFAULT=redis`) and bring the cluster into HA mode:

```sh
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait app1
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait app2
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait app3
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait haproxy
```

*(You can also reuse `NOCOBASE_INIT_MODE=true` + `APP2_REPLICAS=0` +
`APP3_REPLICAS=0` later for single-app maintenance or plugin/schema updates on
an existing cluster without altering the persisted `haproxy_data/haproxy.cfg`.)*

#### Option B: Pre-seeded plugin volume

1. Prepare the environment values required by the Compose file. Place the
   built `plugin-cluster-manager` package under
   `/app/nocobase/storage/plugins/plugin-cluster-manager` on the shared
   `app_storage` volume. Install `plugin-haproxy-dataplane` alongside it if
   managing HAProxy through NocoBase.
2. For an empty database, include the available packages in
   `APPEND_PRESET_BUILT_IN_PLUGINS` in the project environment. The tested
   value with both packages installed was
   `plugin-cluster-manager,plugin-haproxy-dataplane`. This enables Cluster
   Manager during installation so the Redis lock adapter is registered.
   For an existing installation, verify Cluster Manager is enabled before
   switching health checks.
3. Run the following from the directory containing the Compose file. The
   `pg_advisory_lock` startup gate serializes DB `install`/`upgrade` across
   all nodes automatically:

```sh
docker compose -f docker-compose.haproxy.yml config --quiet
docker compose -f docker-compose.haproxy.yml up -d --wait db redis
docker compose -f docker-compose.haproxy.yml run --rm --no-deps assets
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait app1
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait app2
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait app3
docker compose -f docker-compose.haproxy.yml up -d --no-deps --wait haproxy
```

### Upgrades and readiness

Every app container runs an inline PostgreSQL `pg_advisory_lock` startup gate
(`PG_STARTUP_LOCK_ENABLED=true`, `PG_STARTUP_LOCK_TIMEOUT_SEC=300`) with
`SKIP_SAME_VERSION_UPGRADE=true` by default:

- On routine same-version restarts (`dbVersion === pkgVersion`), the gate skips
  `yarn nocobase upgrade` (0 `db.sync()` calls, no double plugin reload) and
  execs plain `yarn start`.
- On a NocoBase version upgrade (`dbVersion !== pkgVersion`), even if all three
  nodes start together (on one host or across three separate servers pointing
  at the same PostgreSQL), only the first node to acquire `pg_advisory_lock`
  runs `yarn nocobase upgrade`; the peer nodes wait for the lock, observe the
  updated `applicationVersion`, skip `upgrade`, and exec `yarn start`.
- To force a same-version upgrade explicitly (for example after updating a
  custom plugin with a migration outside the UI), run `yarn nocobase upgrade`
  on `app1` or temporarily set `SKIP_SAME_VERSION_UPGRADE=false`.

The initial seed only writes `haproxy.cfg` when it is absent. For an existing
`haproxy_data` volume, back up the live configuration and use a validated
Data Plane API change to add `app3` and the second expectation below in
`backend be_nocobase`. Preserve custom rules and verify all servers after
the reload. Recreating the container alone keeps the stored configuration.

```haproxy
http-check expect status 200
http-check expect rstring '"status"[[:space:]]*:[[:space:]]*"ready"'
```

All app health checks require HTTP 200 and `ready` from
`/api/clusterManagerHealth:readiness`. A 404 fails the check even if
`/api/app:getInfo` works. The proxy's own check covers its local HTTP
handler and Data Plane API port. Verify the public readiness route through
the proxy and check that all active `be_nocobase` rows show `UP` at
`http://127.0.0.1:18404/stats` (default port).

### Rolling restart

From this directory, run the script with the active project name and file.
The default mode recreates each app. Use `-Mode restart` to keep the
existing containers and their environment. Pass `-Nodes app3,app2,app1` for
the 3-node cluster:

```powershell
./scripts/rolling-restart.ps1 -ProjectName nocobase-portal -ComposeFile ./docker-compose.haproxy.yml -Nodes app3,app2,app1
```

The script checks the other node before drain and again before calling
Docker. Missing or invalid session counts, a busy node at timeout, or loss
of the healthy peer stops the rollout. Before Docker starts, the script
tries to reverse its own drain. After a Docker failure, check the drained
node and restore it to service only after confirming readiness.
`-AllowSingleNode` waives the peer requirement only. For long-lived sessions,
schedule a suitable window and increase `-DrainTimeoutSeconds` as needed.

Run the regression checks from this directory. The readiness test renders
the Compose configuration and runs its probe against a temporary loopback
server. The PowerShell test simulates the HAProxy and Docker commands.

```sh
node --test scripts/__tests__/readiness.test.cjs
pwsh -NoProfile -File scripts/__tests__/rolling-restart.test.ps1
```

## Two application servers behind AWS ALB

The new compose file is intentionally application-only. PostgreSQL, Redis and
NFS are external shared services. Run one profile on each server:

```bash
# Both servers
cp .env.app-ha.example .env.app-ha
# Edit it and use identical DB, Redis and secret values on both servers.

# Server 1
docker compose --env-file .env.app-ha \
  -f docker-compose.app-ha.yml --profile node1 up -d

# Server 2
docker compose --env-file .env.app-ha \
  -f docker-compose.app-ha.yml --profile node2 up -d
```

Register both targets in one AWS ALB target group:

```text
server-1-private-ip:13000
server-2-private-ip:13000
health check path: /api/clusterManagerHealth:readiness
success code: 200
```

Both nodes use an empty `WORKER_MODE`, so each serves HTTP/WebSocket requests
and consumes background jobs. The corresponding Redis URL for every function
must be identical across the two nodes. Different functions may use separate
Redis servers or logical databases.

The shared NFS export is mounted at `/app/nocobase/storage/plugins`. Publish a
complete plugin build to a staging release directory and switch it atomically;
do not overwrite files in place while either app is running. Restart the two
nodes one at a time, waiting for readiness `200` before draining the other node.

## Optional Startup Guardian app-only overlay

`docker-compose.startup-guardian.yml` is an opt-in overlay for this two-app
profile only. It leaves the regular app-only compose file and the legacy
`docker-compose.yml` defaults unchanged. Do not enable it with the legacy stack
or any topology that has separate Cluster Manager workers, sandboxes, or other
processes sharing the application database. Guardian cannot prove that an
unregistered worker does not exist.

The overlay requires `STARTUP_GUARDIAN_IMAGE` to name an operator-built image
that contains `@nocobase/server` exactly `2.2.40`, Startup Guardian `0.1.0`, and
Cluster Manager `1.3.5` or later with recovery API version 1. This repository
does not identify or verify a published NocoBase `2.2.40` image. The startup
entrypoint checks the installed manifests and exported lock API before the app
starts. Missing or incompatible packages fail before `yarn start`.

First install both plugins into the app image and make them available to the
NocoBase Package Manager. The overlay enables them through
`APPEND_PRESET_LOCAL_PLUGINS`. Run the usual install/upgrade gate once with
`STARTUP_GUARDIAN_CLUSTER_MODE` unset, then confirm the main node is healthy.
Stop every app node after the migration gate has created Guardian's control
collections. From the main host, initialize the shared roster while all app
processes remain stopped:

```sh
docker compose --env-file .env.app-ha \
  -f docker-compose.app-ha.yml -f docker-compose.startup-guardian.yml \
  --profile node1 run --rm --no-deps --workdir /app/nocobase \
  --entrypoint node app-node-1 \
  ./node_modules/plugin-startup-guardian/bin/startup-guardian.cjs cluster init \
  --app-id main --deployment-id production --members main,backup \
  --all-app-nodes-stopped --app-only
```

Set the following values on both hosts. Keep the app, deployment, member roster,
database and Redis values identical; set the node ID and predecessor URL per
host. `NODE_REGISTRY_REDIS_URL` must point to the same Redis database Cluster
Manager uses for its node registry. The no-workers setting is an operator
acknowledgement after checking all processes with access to the shared DB; it is
not discovered automatically.

```env
STARTUP_GUARDIAN_IMAGE=registry.example/nocobase-app:your-2.2.40-build
STARTUP_GUARDIAN_CLUSTER_MODE=redis-postgres
STARTUP_GUARDIAN_APP_ID=main
STARTUP_GUARDIAN_DEPLOYMENT_ID=production
STARTUP_GUARDIAN_CLUSTER_MEMBERS=main,backup
STARTUP_GUARDIAN_CLUSTER_NO_WORKERS=true
NODE_REGISTRY_REDIS_URL=redis://coordination-redis.internal:6379/4
```

Use `STARTUP_GUARDIAN_NODE_ID_MAIN=main` on server 1 and
`STARTUP_GUARDIAN_NODE_ID_BACKUP=backup` on server 2. On server 2, set
`APP_START_AFTER_URL` to server 1's `/api/app:getInfo` URL. The Guardian
readiness middleware protects this resource, so the backup waits until the
main's committed decision revision is applied. Start `app-node-1` on server 1,
wait for the existing readiness check to return `200`, then start `app-node-2`
on server 2 using both compose files.

The mode is off when `STARTUP_GUARDIAN_CLUSTER_MODE` is empty. In that case the
entrypoint retains the normal `yarn start` path. When enabled, it validates the
app-only role and prerequisites, then makes Guardian the direct parent of the
NocoBase child after the existing install/upgrade and predecessor-readiness
gates. Docker's healthcheck remains a readiness check: an app held in
`recovery-required` returns `503` and is removed from routing while its Guardian
supervisor stays alive. Docker's `unless-stopped` restart policy does not restart
a container solely because it is unhealthy. This repository change has only
shell/Compose stub validation; the operator image, database, load balancer, and
production failover have not been exercised.

## Architecture

```
Client -> nginx (LB :80)
           -> app-main      (primary HTTP + WebSocket + workers)
           -> app-backup-1  (HTTP failover + workers)
           -> app-backup-2  (HTTP failover + workers)

           ├── redis 8  (cache db0 + pub/sub/queue/locks db1-db4)
           └── postgres 16 (tuned for production)
```

Startup is deliberately serialized because custom plugin `load()` hooks may
also call `db.sync()`:

```text
app-main install/version check/upgrade -> healthy
app-backup-1 start                      -> healthy
app-backup-2 start                      -> healthy
nginx balances new requests across all healthy app nodes
```

`app-main` is the only migration leader. It performs a full upgrade when
`storage/.upgrading` exists, or when the image version differs from the database
version. On an ordinary same-version restart, the upgrade command exits early.
Backups run plain `yarn start` without `--quickstart` and perform an HTTP 200 +
JSON version readiness check against their predecessor before starting.

This stack is pinned to `nocobase/nocobase:2.1.30-full` via
`NOCOBASE_VERSION=2.1.30-full`. The compose fallback also uses the same tag, so
fresh deployments and existing `.env` based deployments resolve to the same
NocoBase version. All three app containers use `WORKER_MODE=''`, so they also
consume registered background queues. Worker containers spawned separately by
`plugin-cluster-manager` inherit the app container image. They are always
started with `APP_ROLE=worker`, `APP_NODE_ROLE=worker`, and `WORKER_MODE=*`
unless the worker stack explicitly narrows the queue mode. Before `yarn start`,
the managed worker branch waits for `CLUSTER_MANAGER_WORKER_READY_URL`; it exits
on timeout instead of racing the app-main migration gate.

## Quick Start

```bash
cp .env.example .env
# Edit .env with your secrets (APP_KEY, ENCRYPTION_FIELD_KEY, DB_PASSWORD)

docker compose up -d
```

## Upgrade to NocoBase 2.1.30

Before upgrading, make a database backup. NocoBase supports upgrades only; if a
rollback is required, restore the backup and start again with the previous image
tag.

```bash
cd docker/production-ha

# Confirm the target version.
grep '^NOCOBASE_VERSION=' .env

# Optional backup example. Adjust the output path for your environment.
docker compose exec postgres sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f /tmp/nocobase-before-2.1.30.dump'
docker compose cp postgres:/tmp/nocobase-before-2.1.30.dump ./nocobase-before-2.1.30.dump

# Pull and recreate the migration leader and two serialized backups.
docker compose pull app-main app-backup-1 app-backup-2
docker compose up -d app-main app-backup-1 app-backup-2 nginx

# Watch the migration leader and readiness gates.
docker compose logs -f app-main app-backup-1 app-backup-2
docker compose ps
```

If plugin-cluster-manager has created worker containers outside this compose
file, recreate those workers after `app-main` is healthy so they use the same
`2.1.30-full` image. The compose app nodes all use the same image tag.

## Install plugin-worker-monitor

After the stack is running:

```bash
# Build the plugin (from nocobase root)
yarn nocobase build plugin-worker-monitor --no-dts

# Pack it
cd packages/plugins/@nocobase/plugin-worker-monitor
npm pack

# Copy into running container and install
docker cp plugin-worker-monitor-1.0.0.tgz <container>:/tmp/
docker exec -it <container> bash -c \
  "cd /app/nocobase && yarn pm add /tmp/plugin-worker-monitor-1.0.0.tgz && yarn pm enable plugin-worker-monitor"

# Preferred: use Cluster Manager -> Hard Restart Cluster. It restarts one app
# node at a time, waits for a new healthy generation, and restarts its own
# coordinator last.

# CLI fallback: recreate one app node at a time and wait for health before
# moving to the next node. Never pass all app services to one restart command.
docker compose up -d --no-deps --force-recreate --wait app-backup-1
docker compose up -d --no-deps --force-recreate --wait app-backup-2
docker compose up -d --no-deps --force-recreate --wait app-main

# Recreate nginx last only when its configuration changed.
docker compose up -d --no-deps --force-recreate --wait nginx
```

Or add `APPEND_PRESET_LOCAL_PLUGINS=plugin-worker-monitor` in `.env` if the plugin is
already in the image's `node_modules`.

## Scaling

Add more app or worker nodes:

```yaml
# docker-compose.override.yml
services:
  app-backup-3:
    <<: *nocobase-base
    environment:
      <<: *nocobase-env
      APP_NODE_ROLE: backup
      APP_START_AFTER_URL: http://app-backup-2:13000/api/app:getInfo
      WORKER_MODE: ''
      APP_PORT: 13000
    depends_on:
      app-backup-2:
        condition: service_healthy
```

Then update `nginx.conf` upstream:
```nginx
upstream apps {
    least_conn;
    server app-main:13000 max_fails=1 fail_timeout=5s;
    server app-backup-1:13000 max_fails=1 fail_timeout=5s;
    server app-backup-2:13000 max_fails=1 fail_timeout=5s;
    server app-backup-3:13000 max_fails=1 fail_timeout=5s;
}
```

## Key Environment Variables

| Variable | Purpose |
|---|---|
| `WORKER_MODE=!` | HTTP only, no background jobs |
| `WORKER_MODE=*` | Background jobs only, no HTTP |
| `CLUSTER_MANAGER_WORKER_READY_URL` | Deployment-specific app-main readiness endpoint for dynamic workers |
| `CLUSTER_MANAGER_WORKER_IMAGE` | Optional explicit worker image; otherwise Docker inherits app-main's image |
| `CACHE_DEFAULT_STORE=redis` | Use Redis for caching |
| `REDIS_URL` | Redis for pub/sub + queue coordination |
| `CACHE_REDIS_URL` | Redis for cache storage |

## What Workers Process

| Service Key | Description |
|---|---|
| `workflow:process` | Async workflow executions |
| `async-task:process` | Import/export and other async tasks |

## Redis Monitoring

The `plugin-worker-monitor` provides a settings page at:
**Settings → Worker Monitor → Redis Monitor**

Shows: memory, ops/sec, hit rate, connected clients, pub/sub channels, slow log.

## Knowledge Base with Qdrant

This stack includes Qdrant as the default vector database for
`plugin-knowledge-base`:

| Service | Internal URL | Host debug URL |
|---|---|---|
| `qdrant` | `http://qdrant:6333` | `http://127.0.0.1:6333` |

On startup, `plugin-knowledge-base` can seed:

- vector database: `Default Qdrant`
- vector store: `Default Qdrant Vector Store`
- Qdrant collection: `nocobase_knowledge_base`

Set an embedding service/model in `.env` to seed the vector store automatically:

```env
KB_DEFAULT_EMBEDDING_LLM_SERVICE=<your-llm-service-name>
KB_DEFAULT_EMBEDDING_MODEL=<your-embedding-model>
```

The selected LLM service should expose an OpenAI-compatible embedding API via
`options.baseURL`/`options.baseUrl` and `options.apiKey` if required. Different
embedding models are supported; choose a model whose output dimension matches
the Qdrant collection you use.

Create a normal NocoBase knowledge base with:

| Field | Value |
|---|---|
| Type | `LOCAL` or `WEB_CLIENT_EMBED` |
| Vector Store | `Default Qdrant Vector Store` |

## External RAG HTTP

Use `EXTERNAL_RAG` only when retrieval is delegated to a separate HTTP service.
For services that need NocoBase to forward an embedding model config, use the
generic provider `openai-compatible`:

| Field | Value |
|---|---|
| Type | `EXTERNAL_RAG` |
| Provider | `openai-compatible` |
| API URL | external search endpoint |
| API key | optional bearer token |
| Namespace | e.g. `nocobase` or a per-KB namespace |
| Embedding LLM Service | your configured OpenAI-compatible embedding service |
| Embedding Model | any supported embedding model |

The service should expose:

- `POST /ingest`: `{ namespace, source, content | fileUrl, metadata }`
- `POST /delete`: `{ namespace, sourceId }`
- `POST /search`: `{ query, topK, scoreThreshold, namespace, filter, embedding? }`

Example ingest:

```bash
curl -X POST http://127.0.0.1:8008/ingest \
  -H 'Content-Type: application/json' \
  -d '{
    "namespace": "nocobase",
    "source": { "id": "file-123", "filename": "contract.txt" },
    "content": "Contract text to index",
    "metadata": { "fileId": "123", "filename": "contract.txt" }
  }'
```

Search results return `content`, `score`, and metadata such as `sourceId`,
`filename`, `collection`, and `recordId`, matching the `EXTERNAL_RAG` contract
used by `plugin-knowledge-base`.
