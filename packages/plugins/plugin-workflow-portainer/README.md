# plugin-workflow-portainer

NocoBase 2.x workflow integration (`client` v1, `client-v2`, and `server`) for orchestrating CI/CD builds, redeployments, and lifecycle controls on **Portainer** environments and stacks.

## Features

- **Portainer Instance Management (`portainerInstances`)**:
  - Store Portainer URLs and Personal Access Tokens (`X-API-Key`) encrypted at rest (`aesEncryptor`) and masked in API responses.
  - Test connectivity (`GET /api/status` & `GET /api/endpoints`) and browse Environments + Stacks directly from Plugin Settings.
  - Optional self-signed TLS support (`:9443`) and fallback Git credentials.
- **Workflow Node: `Run / Redeploy Stack` (`portainer-stack-redeploy`)**:
  - Select **Portainer Instance → Environment (`endpointId`) → Stack (`stackId`)** via live cascading dropdowns or bind dynamic workflow variables (`{{...}}`).
  - **Git-backed Stacks**: Triggers `PUT /api/stacks/{id}/git/redeploy?endpointId={endpointId}`, preserving existing Portainer `GitCredentialID` / repository settings while allowing optional branch/tag overrides (`gitReference`).
  - **Separate Compose Deploy Stacks**: Automatically detects non-Git stacks, fetches `GET /api/stacks/{id}/file`, and updates via `PUT /api/stacks/{id}?endpointId={endpointId}` with optional `repullImage` and `prune` flags.
  - **Stack Webhooks**: Supports triggering `/api/stacks/webhooks/{token}?tag=...` without exposing `X-API-Key`.
  - **Full Environment Variable Control**: `Merge & override` (preserving existing Portainer Stack `Env` keys) or `Replace all`, one-click **Load Env from Stack**, Key–Value pairs with `Secret` log redaction, multi-line `.env` input, and dynamic JSON variables.
  - **Asynchronous Settlement**: Runs as a non-blocking background workflow job and polls asynchronous Portainer deployments (`Status = 3` Deploying → `1` Active / `4` Error) before advancing downstream nodes.
- **Workflow Node: `Control / Inspect Stack` (`portainer-stack-control`)**:
  - Supports **Inspect Stack & Health** (container running/total counts and Docker health states), **Start Stack**, and **Stop Stack**.
- **Scheduled Git Build & Deploy Pipelines (`portainerGitPipelines` / `portainerGitPipelineRuns`)**:
  - Polls Git branches via `plugin-git-manager`, runs Step 1 Build Stack (`settlement` or `container_exit_zero`) and optional Step 2 Runtime Compose Stack redeploy with dynamic `GIT_COMMIT_SHA`, `GIT_SHORT_SHA`, `GIT_BRANCH`, and `IMAGE_TAG` templating.
  - When an enabled CI pipeline uses `gate_deploy` or `manual_on_diff_mismatch`, keep the linked Portainer pipeline in build-only mode (`deployEnabled=false`). Portainer rejects attempts to re-enable runtime auto-deploy and checks the link again before updating the runtime stack. Use CI Gate to review and promote the tested build.
  - **Live Build & Deploy Logs**: Streams redacted pipeline stage progress and live build/runtime container logs (`getPipelineRunLogs`) while runs are in progress, and persists build log snapshots on each run record.
- **Docker Image Management & Volume Retention (`Docker Images` tab)**:
  - Lists Docker images via Portainer's Docker proxy API (`/api/endpoints/{id}/docker/images/...`), correlates images to the Git flow/run that built them, and detects container in-use status.
  - Supports **Retag / Add Tag / Untag** (`POST .../images/{id}/tag`, `DELETE .../images/{ref}`) and **Rule-based Unused Image Cleanup** (`keepLatestCount`, `maxAgeDays`, `protectedTags`, dangling `<none>` prune, and BuildKit cache prune) both on demand (with Dry-Run Preview) and automatically after successful pipeline runs.

## Runtime deployment cooldown (0.7.9)

In the Git pipeline editor, under **Step 2**, **Wait for Portainer cooldown and retry** is on by default for both new and existing pipelines. **Extra wait after cooldown (seconds)** adds a safety margin of 0–300 seconds, with a default of 2. No delay is added on a normal deployment.

When Portainer explicitly reports a Docker host deployment cooldown, the pipeline waits for the reported time plus the margin. For example, a 28-second cooldown with the default margin means a 30-second wait. Look for `[DEPLOY_COOLDOWN]` in the run log. A retry resends the same runtime stack request with the same environment, image tag and pull policy. It never reruns the builder. Configure an immutable tag in the runtime stack to keep it pinned to the original image.

The setting covers a rejected runtime update and a cooldown returned later in the deployment status. Every wait, retry and health check shares the **Deploy timeout (ms)** budget. Canceling the run, activating a CI gate or running out of time stops the retry. Other errors, including network failures and ambiguous responses, fail the run. Build steps, webhooks and standalone workflow nodes keep their original behavior.

Use the normal plugin upgrade procedure to add the two settings to existing pipelines. The change applies to new runs. It does not resume a previously failed run. For an older failed run, deploy the runtime stack using the image tag recorded by its successful build, following any configured approval policy.

## Build & Test

```powershell
yarn test packages/plugins/plugin-workflow-portainer/src/server/__tests__/portainer-workflow.test.ts --run
yarn test packages/plugins/plugin-workflow-portainer/src/client-v2/__tests__/workflow-registration.test.tsx --run
yarn nocobase build plugin-workflow-portainer --no-dts
```

## License

Apache-2.0
