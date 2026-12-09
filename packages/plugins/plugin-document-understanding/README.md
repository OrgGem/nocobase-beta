# plugin-document-understanding

## Desktop workspace in 2.1.5

- Open `/admin/du` for the runtime workspace. Requests is available to authorized DU roles; Flows and Settings require plugin management permissions.
- Configure flows through Purpose → Input → Processing steps → Output → Test → Activate. Drafts autosave with version checks; immutable revisions require a successful test before activation. Previous revisions can be restored as a new draft.
- Browse requests with server pagination and status, flow, source, date and run-mode filters. Inspect submitted/effective input beside the result, preview authorized PDF/images, download JSON, view steps/history, cancel and submit human-review decisions through the existing workflow engine.
- New pipeline submissions support replay-safe submission keys. Running requests retain their admitted **flow definition**; global engine/provider configuration is still resolved by the existing runtime.
- Run NocoBase upgrade after installation to sync draft/revision collections and job metadata. Legacy pipelines remain compatible; strict input-schema validation applies to versioned flows.

Implementation details, validation and remaining scope: [Desktop implementation (Vietnamese)](docs/desktop-implementation.vi.md).

## Security fixes in 2.1.4

- Pipeline URL/path inputs must reference a READY DU artifact accessible to the execution role. Upload other files through the DU upload API or multipart input first; arbitrary paths in shared NocoBase storage are rejected.
- Callback connections reject non-public IPv4/IPv6 and DNS destinations, including IPv4-mapped IPv6. Redirects and environment proxies are disabled for these callbacks.
- Concurrent submissions share one operation per tenant and idempotency key. Upgrade preserves all existing operations and keeps the earliest operation as the owner of any duplicated key.
- Operation creation, private input, history, and artifact links commit together. Concurrent resume decisions use an atomic state/version check.

Run the normal NocoBase upgrade when installing 2.1.4 to apply the idempotency index migration.

## Overview

`plugin-document-understanding` (`v2.1.5`, for NocoBase 2.x) provides an asynchronous **Document Understanding Service, Public API Gateway, and Pipeline Orchestrator** directly inside NocoBase, compatible with the `du-rework` specification.

It runs document parsing, OCR/Vision, structured extraction, compliance/risk analysis, comparison, and domain workflows natively using NocoBase's isolated document loader (`@nocobase/ai`) and LLM services (`@nocobase/plugin-ai`), while also supporting optional API delegation to an external `du-rework` orchestrator or custom HTTP endpoints.

## Key Capabilities

- **Public `du-rework` API Gateway (`/api/du/v1/*` & `/api/v1/*`)**:
  - 2-step Upload Gateway (`POST /uploads` -> `PUT /uploads/{artifactId}/content` with `x-content-sha256` verification & `Idempotency-Key` replay).
  - Canonical action execution (`POST /businesses/{businessId}/actions/{action}`) with `Idempotency-Key` conflict detection (`409`), `documentSelection` page-range planning & `documentInputCoverage` (DI-06), and `application/problem+json` error envelopes.
  - 12-state Operation lifecycle (`GET /operations`, `GET /operations/{id}?wait=`, `POST .../cancel`, `POST .../resume` with CAS `expectedStateVersion`, `GET .../result` `ResultEnvelope`, `GET /artifacts/{id}/download`, `GET /usage/summary` & `/usage/events`).
  - Legacy compatibility facade (`POST /docs/{action}` & `POST /docs/workflows`).
  - Native NocoBase API keys (`Authorization: Bearer ...`) with role ACL, DU role policies and fail-closed tenant/business isolation. Outbound HMAC `x-du-signature` webhooks retain their separate purpose.
- **Built-in Business Engine (36 Profiles)**:
  - **`document-core@2.0.0`**: 6 core actions / 31 variants (`ingest`, `extract`, `analyze`, `transform`, `generate`, `compare`) + 3 workflows (`disbursement`, `doc-compare`, `schema-workflow`).
  - **`lc-checker@1.2.0`**: 5-step Trade Finance L/C examination against versioned UCP 600 / ISBP 821 rules (`ucp600-isbp821-v1`) with mandatory rule citations and `humanSignOffRequired`.
  - **`example-review@1.0.0`**: Multi-document compliance review with optional HITL approval.
- **Ecosystem Integrations & Default Workflow Queue**:
  - **Managed NocoBase Workflow Queue (`plugin-workflow-document-understanding`)**: Operations and multi-step pipelines execute asynchronously by default on two protected NocoBase workflows (`workflow-du-operation-managed` and `workflow-du-pipeline-managed` via `@nocobase/plugin-workflow` + `@nocobase/plugin-workflow-loop`), storing sensitive inputs/callbacks/authorization snapshots in `doc_understanding_checkpoints` outside `executions.context`.
  - **NocoBase Workflow Node (`document-understanding`)** for both modern (`client-v2`) and legacy (`client`) user workflows (authenticated via role-bound **DU workflow service identities**).
  - **Dynamic AI Tools (`@nocobase/plugin-ai`)** exposing enabled pipelines with typed JSON Schemas and page selection.


Version policy: keep the plugin on `2.x.x`, below the deployed NocoBase version, and prefer a patch increment from the current plugin version (`2.1.0` → `2.1.1` for this change).

## Authentication in 2.1.1 (breaking change)

DU no longer issues keys or accepts `X-API-Key` / `du_live_*`, including mixed credentials. Use the existing NocoBase **API keys** plugin to create, expire and revoke credentials. A native key stays bound to its role even if the caller supplies `X-Role` or `X-DU-Role`. Sessions and AI tools use the authenticated user and one explicitly selected role; roles are not merged for DU.

1. Enable the official ACL, auth and API keys plugins. Assign a dedicated service role to the service user.
2. Open **Users & permissions → Role → Document Understanding**, or **Document Understanding → API Keys**, and configure the DU policy. Grant runtime actions separately from DU settings administration. Every role has exactly one tenant; missing/disabled policies deny access, including for root. NocoBase root retains its native ACL semantics once its DU policy is enabled.
3. Open **Settings → API keys** as the service user and issue a key for that role. If needed, grant that user the native API keys management permission separately.
4. Send `Authorization: Bearer <NocoBase API key>` to the existing DU URLs. Remove `X-API-Key`. Omit `X-Tenant-Id`, or send exactly the tenant configured in the role policy. Tenant overrides are rejected.
5. For the DU UI, select **DU execution role**. Only enabled policies belonging to the signed-in user appear. AI tools use the trusted request context; model arguments cannot select an actor.

The policy includes `enabled`, `tenantId`, `allowedBusinesses`, `allowedActions`, `allowedPipelineIds`, `requestDefaults`, and `lockedFields`. Business actions accept an action name, `businessId:action`, or `*`. Empty allowlists deny access. Pipeline IDs are explicit positive integers. Locked fields are top-level input keys with defaults and are enforced on submission and resume. Runtime permissions are native role ACL snippets: `du.document-understanding.runtime.{upload,submit,read,download,cancel,resume,usage,executePipeline}`. Legacy `pm.document-understanding.runtime.*` grants remain supported; saving a role policy writes the runtime namespace so normal `!pm.*` exclusions can keep plugin administration disabled. Policy and runtime grants can be saved together through `docUnderstanding:saveRolePolicy` by a DU administrator.

Operations and usage queries are scoped before pagination/aggregation. Pipeline jobs are scoped by tenant and the allowed pipeline IDs; business history is scoped by business/action. Unattached uploads belong to their creating user; linked artifacts require access to the owning operation and cannot be overwritten. Generic HTTP CRUD on DU internal collections is blocked, including for root; administrators use DU actions.

For background user workflow nodes (`document-understanding`), a DU administrator must configure **Service Config → DU workflow service identities** with the stable workflow key, service user ID and role. That role must belong to the user and have an enabled DU policy. Anyone able to edit a bound workflow can execute using that identity. Node parameters cannot override this binding. (The two internal queue workflows `workflow-du-operation-managed` and `workflow-du-pipeline-managed` managed by `plugin-workflow-document-understanding` execute already-authorized operations/pipelines using their saved authorization snapshot and must not be added to `workflowActors`.) Accepted jobs keep an internal authorization snapshot, without the token, so native-key expiry/revocation does not cancel accepted work. New requests and resume re-check current permissions. Audit rows record the user, role, auth type and a non-secret credential fingerprint.

## Cutover from DU 2.x

This release does not provide dual authentication. Coordinate deployment and client configuration in one maintenance window; see [the cutover runbook](docs/nocobase-api-keys-cutover.md).

The upgrade migration marks existing DU keys revoked and preserves their prior status and profile metadata. **Legacy DU profiles** supports preview and explicit import into a selected role. Imported policies are disabled and do not grant runtime ACL or pipeline access. Existing different policies are never overwritten by import. Key hashes are not returned by the metadata API. Historical operations/jobs/artifacts are retained; legacy records without a DU actor snapshot should finish before upgrading or be resubmitted after cutover.

Outbound service `authKey`, custom HTTP credentials and webhook secrets are not NocoBase inbound keys and remain configured for their respective providers.
