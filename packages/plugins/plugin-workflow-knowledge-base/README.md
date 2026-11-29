# Knowledge Base Workflows

`plugin-workflow-knowledge-base` 0.1.1 requires `plugin-knowledge-base` 1.3.1 or newer, native Workflow and Workflow Loop. Client v1 and v2 register separate instruction implementations. Validated against the local NocoBase 2.2.52 fork and the portal 2.2.49 fork.

The managed graph is prepare → extract → split → native loop (embed/upsert 32 chunks per batch) → activate → finalize. The domain plugin owns extraction, embeddings, provider writes, source files and revision fencing; this adapter owns dispatch, execution reconciliation and retry scheduling.

## Persistence and recovery

- `aiKnowledgeBaseVectorizationRuns` is a private transactional outbox with source/chunk/embedding artifacts and stage checkpoints. The document's transaction creates or supersedes the run. A nullable unique `activeKey` permits one active run per document.
- `aiKnowledgeBaseVectorizationRequests` contains only run ID, attempt and workflow revision ID. Its collection trigger creates native executions without copying source text, chunks, vectors or credentials into workflow history.
- Pending native jobs survive restarts. Reconciliation reacquires a distributed run lock and resumes from persisted checkpoints. Native executions and jobs remain the workflow engine's responsibility. Three execution attempts are allowed, with 30/60-second backoff; there is no direct-pipeline fallback.
- Domain 1.3.1 uses a 30-second worker lease, renewed every 10 seconds and checked before committing provider results. Local handles use `extend`; the portal Redis adapter renews its owner token through `acquire`. A stopped worker no longer leaves a two-hour lock. Lost ownership leaves the native job pending for recovery.
- Adapter 0.1.1 treats reconciliation lock contention as a skipped tick, including during startup. A crashed reconciliation owner can delay the next scan until its 120-second lease expires; it does not prevent the other node from becoming ready.
- Completed batch embeddings are discarded after the upsert checkpoint. Unfinished batch vectors are retained for a retry. PGVector uses an atomic SQL upsert because the installed LangChain adapter only inserts. Qdrant uses deterministic point IDs.
- Activation still requires the document revision/token. The previous index stays readable until activation. Reprocess/delete fence older work. A failed post-activation effect retries without embedding again; after the retry limit the run becomes `succeeded_with_warnings` and keeps the successful index.
- Private payloads are erased at successful/failed/cancelled settlement. Run/request metadata and native history remain for inspection. Text is limited to 20 MiB and 10,000 chunks per run. Shared SQL is the artifact store; size it for unfinished runs and backups.
- Provider calls may complete after an abort. Ownership is checked again before checkpoints and activation. An embedding response lost before its checkpoint can be recomputed; webhook delivery can repeat across a crash between delivery and checkpoint (at-least-once). This is not an exactly-once external side-effect guarantee.

## API and UI

Document table → **Vectorization workflow** displays stage, attempt, batch count, availability and **Open execution**. Authorized managers can cancel. Reprocess creates a new revision through the existing document action.

- `aiKnowledgeBaseDoc:vectorization`, `filterByTk=documentId`: non-sensitive run summary, subject to KB read access.
- `aiKnowledgeBaseDoc:cancelVectorization`, `filterByTk=documentId`: manager-only cancellation.
- `workflowKnowledgeBase:setup` and `:status`: root-only managed graph setup/status.

Generic CRUD on run/request collections is blocked. Native graph/job mutations are blocked for managed workflows; execution reads additionally obey KB permissions. Missing/disabled/modified workflow leaves requests queued with an availability warning, without using the old direct processor.

## Upgrade and cutover

1. Build/package both versions and enable Workflow + Workflow Loop. The target fork must expose the native background abort handle and resume APIs used by the adapter.
2. Pause document uploads/reprocess during cutover and drain old vectorization work. Update **all** domain-plugin nodes before enabling this adapter. Do not overlap old domain retry timers with new workflow workers.
3. Run the normal NocoBase upgrade to sync the two new collections, then enable the adapter. A validated managed graph is provisioned on startup.
4. Ensure workers serve the native workflow queue and share the application SQL database, distributed lock backend and file storage. The old `knowledge-base:document-vectorize` worker topic alone is insufficient. `KB_DOCUMENT_WORKER_CONCURRENCY` limits background stages per node (default 2, capped at 16).
5. Pending legacy documents and queue messages become outbox requests. Processing documents without a run are recovered only after the one-hour abandonment threshold. Legacy failed documents can be reprocessed explicitly; completed/EXTERNAL_RAG documents are not reindexed automatically.
6. Verify both nodes with a disposable KB/provider, a multi-batch document, retry, cancellation, reprocess and restart. Confirm source/credential absence from native execution/job responses and logs.

Do not downgrade to the direct queue worker with active workflow runs. Drain/cancel runs and disable this adapter first. The previous active index is preserved by the existing lifecycle service.

## Local validation

Run server tests sequentially:

```powershell
yarn test packages/plugins/plugin-workflow-knowledge-base/src/server/__tests__/native-workflow.integration.test.ts --run
yarn test packages/plugins/plugin-knowledge-base/src/server --run
yarn test packages/plugins/plugin-knowledge-base/src/client/__tests__/security-state.test.tsx --run
npm exec --yes --package=typescript@5.6.3 -- node packages/plugins/plugin-workflow-knowledge-base/scripts/typecheck.cjs
```

The strict typecheck covers the new adapter, new domain service/collections, replaced pipeline/queue and new progress component. Legacy domain files retain their existing typechecking scope. Native integration tests use real NocoBase workflow/SQL/HTTP with deterministic embedding/vector stubs; external PGVector/Qdrant integration needs the opt-in fixture settings in the existing provider lifecycle test.
