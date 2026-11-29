# Review: move vectorization orchestration into NocoBase Workflow

Status: reviewed design; implementation and deployment have not been performed by this review. Reviewed custom Knowledge Base version: 1.2.18, NocoBase v1/v2 checkout. Core/base plugins remain read-only.

## Current execution path

Document create/upload, pasted text, bulk import/reprocess, text-version restore and the Agent promote-to-KB tool converge on `enqueueKnowledgeBaseDocument()`.

`src/server/queue/document-vectorization.ts` publishes to `knowledge-base:document-vectorize` with `maxRetries: 0`; its consumer calls the entire `VectorizationPipeline.processDocument()` under a document lock. The default consumer concurrency is 2; message timeout and document-lock TTL are one hour.

The pipeline claims an index attempt, extracts text, splits chunks, embeds/writes vectors, activates the index revision, records text history, optionally deletes the owned source file and dispatches a webhook. A separate five-minute timer in `plugin.ts` recovers abandoned processing attempts, republishes pending documents and retries failed documents with `retryCount < 3`. It also sweeps retired vector revisions.

No native workflow execution, per-stage job history or durable intermediate extraction/chunk checkpoint currently exists for this path.

## Findings affecting migration

1. **The custom queue and retry timer own the pipeline.** Replacing the queue consumer with one workflow node calling `processDocument()` would give an execution record but would retain whole-document retries and lose stage-level recovery. The domain pipeline must expose individual operations.
2. **Index lifecycle is already the correctness boundary.** `IndexLifecycleService.begin/activate/fail/requestReprocess/recoverAbandoned` uses SQL row locks, revision and worker tokens. Search accepts only the active revision. These protections must remain, including deletion tombstones and cleanup-route fingerprints; workflow completion alone cannot authorize an index switch.
3. **Shutdown needs an explicit drain.** Retry and session-prune timers start during `load()`. Cleanup exists in `disable`, `afterDisable` and `remove`, but there is no `beforeStop` handler that cancels timers and awaits callbacks already running. Clearing an interval does not wait for its current callback. This is a lifecycle risk during reload, not a claimed reproduced live Knowledge Base failure.
4. **Post-activation effects are not recoverable separately.** Snapshot/file cleanup/webhook errors are reduced to a warning after activation, and the pipeline returns success. A workflow should preserve the successfully activated index while exposing and retrying unfinished finalization separately. It must not repeat embedding just to retry a webhook.
5. **Empty/stale outcomes need explicit states.** Empty-text and empty-chunk branches return success without checking the boolean returned by `activate()`. A superseded/deleted attempt must be classified as skipped/superseded, rather than shown as having activated an index.
6. **Execution history can expose document contents.** Raw text, chunks, embeddings and vector-provider credentials must not be placed in workflow context/job results. Keep private staged artifacts behind Knowledge Base ACLs and pass IDs/digests/counts between nodes.

## Proposed plugin boundary

- `plugin-knowledge-base` owns document CRUD/ACL, extraction, splitting, embedding/provider calls, index lifecycle, private staged artifacts and domain run state. Expose a typed vectorization service to the adapter. Keep EXTERNAL_RAG behavior separate; those documents are managed externally.
- New custom plugin `plugin-workflow-knowledge-base` owns native workflow instructions, managed workflow provisioning/validation, dispatch, execution binding, retry/cancel/recovery and v1/v2 instruction registration.
- Reuse the layout of existing custom workflow plugins. `plugin-workflow-build-guide` is the closest example for durable runs, checkpoints, pinned revisions and native execution reconciliation. `plugin-workflow-git-review` supplies useful instruction/result and workflow guard patterns. `plugin-workflow-file-ocr` demonstrates long-running native jobs and lifecycle cancellation. Reuse verified contracts, not whole copied implementations.
- The queue name can temporarily remain as a compatibility ingress translating old messages into a durable workflow request. It must never invoke the legacy pipeline once Workflow owns a document. NocoBase Workflow may still use its own internal event queue; the migration removes the Knowledge Base business consumer as the orchestration owner.

## Managed graph

```mermaid
flowchart LR
  A[Prepare immutable input and claim attempt] --> B[Extract text]
  B --> C[Split and persist chunk plan]
  C --> D[Loop: embed and upsert a bounded batch]
  D --> E[Activate index revision]
  E --> F[Finalize history, cleanup and notification]
```

Suggested instruction keys: `kb-vectorize-prepare`, `kb-vectorize-extract`, `kb-vectorize-split`, `kb-vectorize-embed`, `kb-vectorize-activate`, `kb-vectorize-finalize`. Use native loop/job structure for bounded embedding batches. Validate the managed graph and pin its workflow revision for every run.

### Persistence and dispatch

Add domain collections for vectorization runs, step checkpoints and staged artifact references. A run records document/KB IDs, input fingerprint, revision, owner token, pinned workflow revision, execution ID, status/stage, attempt limits, heartbeat and timestamps. Enforce one active run per document using a nullable unique active key and SQL transactions; do not rely solely on Redis locks.

Create the durable request in the same transaction as the relevant document mutation, then dispatch after commit. An interrupted post-commit dispatch must remain discoverable by reconciliation. Snapshot source identity/version and relevant configuration IDs/fingerprints. Resolve credentials server-side and reject an incompatible provider/configuration change rather than writing into a new target accidentally.

Store extraction output and chunk plans in shared private storage so another node can resume. Step/job results contain only identifiers, hashes, counts and sanitized error codes. Retention cleanup must not remove artifacts referenced by active or retryable runs.

### Retry, cancellation and index safety

- One retry policy belongs to the workflow adapter; remove the old timer's direct execution/retry ownership. Do not assume that registering an instruction alone adds automatic per-step retries.
- Durable checkpoints identify run, stage/batch, input fingerprint, attempt and owner token. Replay completed stages only when their outputs still match the pinned input. Native failed executions can create a successor attempt using those checkpoints.
- Use deterministic IDs for each revision/chunk. Confirm provider replay semantics on both PGVector and Qdrant. A retry may upsert the same IDs, but must not duplicate chunks or activate partial output.
- The activation node checks revision, run ownership, document state and worker token inside SQL before switching the active index. Keep the previous active index searchable until that transaction succeeds.
- Cancellation or reprocess fences the old attempt before it can activate. Abort supported in-flight calls and treat remaining provider writes as stale revision data for cleanup. Deleting a document during processing must never resurrect it.
- Finalization is checkpointed separately. Preserve a committed active index if history, source cleanup or notification fails. Webhooks require a stable delivery identifier if receivers need deduplication; a network request cannot promise exactly-once delivery without receiver cooperation.
- Reconciliation may discover undispatched runs, native jobs that need resumption and expired leases. A scheduled maintenance workflow or bounded lifecycle-managed reconciliation can do this; neither should directly run the old vectorization pipeline.

## Cutover

1. Add the typed domain operations and persistence with appropriate collection/migration handling, preserving existing APIs and document fields.
2. Add and validate the workflow adapter, including ACLs and both client runtimes. API callers continue using existing create/reprocess/restore actions; new responses/status include the run/execution reference where authorized.
3. Provision the managed workflow before switching new requests. If it is missing or disabled, return a clear blocker or retain a durable blocked request; do not silently fall back to a second execution engine.
4. Stop new legacy dispatch. Drain existing consumers before disabling them. Fence abandoned legacy attempts before recovering them into workflow runs. Keep active vector revisions intact.
5. Recover pending/retrying/failed/expired work idempotently. Retain `IndexLifecycleService.sweep()` behavior for retired vectors and tombstones.
6. Add stage/progress and “Open execution” to authorized document UI views. Apply the same Knowledge Base read/manage checks to run, execution, job and staged-artifact access.

## Required validation

- Text and file inputs, extraction fallback, empty input, multiple embedding batches and EXTERNAL_RAG exclusion.
- Duplicate dispatch from two nodes creates one active run; replayed batch writes do not duplicate chunks.
- Crash/restart between mutation and dispatch, extraction and checkpoint, vector write and checkpoint, activation and native job resume.
- Cancel/delete/reprocess during extraction or embedding; stale worker cannot activate; previous index stays searchable on failure.
- Retry budget and pinned revision handling; disabled/mutated managed workflow blocks execution safely.
- Post-activation history/cleanup/webhook failure does not repeat embedding or remove a good index.
- Cross-user ACL checks for document/run/execution/job/artifact access, plus user-file ownership and version-restore regressions.
- beforeStop/reload cancels timers and drains callbacks before database shutdown.
- Sequential server tests; v1/v2 client tests for changed UI; lint, scoped typecheck, build/pack; then explicit per-node API/UI and vector-search verification on synthetic documents.

## Portal observation

Read-only inspection of the current `nocobase-portal` main database found no Knowledge Base entry in `applicationPlugins` and no table name containing `knowledge`. The shared plugin directory contains `plugin-knowledge-base` 1.2.18, but package presence is not proof of installation/enabling. No matching Knowledge Base workflow was found in the main workflows table. Live cutover testing therefore needs to confirm the intended application and install/enable the domain plugin plus adapter and configured embedding/vector services as needed. This review did not change stack configuration, enable plugins, run vectorization or submit documents to an embedding provider.
