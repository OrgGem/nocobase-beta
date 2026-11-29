# Workflow vectorization implementation — 2026-11-29

Implemented `plugin-workflow-knowledge-base` 0.1.0 and upgraded the domain plugin to `plugin-knowledge-base` 1.3.0. See the adapter README for graph, persistence, operational limits and cutover sequence.

## Delivered

- Native managed graph: prepare, extract, split, native batch loop, activate, finalize. Client v1/v2 instruction registrations are independent.
- Transactional document outbox, one active run per document, revision/worker-token fences, private SQL artifacts and stage/batch checkpoints.
- Batch embeddings persist before vector writes; PGVector writes use SQL upsert and Qdrant receives deterministic IDs.
- Existing create/add/reprocess/restore/import/promote callers now request workflow work. The legacy topic only translates old messages; its direct processor and five-minute retry timer are removed.
- Native pending-job recovery, bounded retries, two background stages per node by default, abort/drain on lifecycle stop, cancellation of native executions, and recovery of abandoned legacy processing without reindexing completed or external RAG documents.
- Private collection CRUD blocked; native graph mutations blocked; execution/job reads scoped to KB access. Progress/cancel APIs and document progress modal with execution link.
- Source/LLM/vector-store fingerprints protect the staged work from configuration changes. Successful activation remains authoritative even if finalization fails.

## Verification

All server suites were run sequentially against disposable test applications; no portal stack mutation was performed.

| Check | Result |
|---|---|
| Existing Knowledge Base server suites | 97 passed; 4 opt-in external provider integration tests skipped |
| New native Workflow integration suite | 11 passed |
| Existing client security/state suite | 9 passed |
| ESLint `--fix` on touched TypeScript sources | Passed, no lint warnings |
| Strict TypeScript 5.6.3 scoped check | 0 diagnostics; 15 root source files |
| Build `plugin-knowledge-base --no-dts` | Passed: v1, v2, server, locales, externalVersion |
| Build `plugin-workflow-knowledge-base --no-dts` | Passed: v1, v2, server, locales, externalVersion |
| `npm pack` and archive structure checks | Passed for both packages |
| Duplicate domain plugin inside adapter archive | Absent |

The new integration suite covers atomic rollback, duplicate request coalescing, multiple batches, no private payload in native history, failed-write retry without repeated embeddings, cancellation/late response fencing, empty input, superseded reprocess preserving the active index, KB/execution authorization, post-activation retry, and stop/drain/restart recovery.

## Packages

- `plugin-knowledge-base-1.3.0.tgz`: 2,757,269 bytes; npm SHA-1 `91745ac324aa7fd438ee4fe6b764a53cbd4bf988`.
- `plugin-workflow-knowledge-base-0.1.0.tgz`: 35,901 bytes; npm SHA-1 `f71c0387bdf29cd0f86e49abadb54361bb99df9c`.

## Remaining runtime evidence

The tests use real local NocoBase workflow/SQL/HTTP and deterministic embedding/vector stubs. Real embedding, PGVector/Qdrant, browser UI and two-node `nocobase-portal` cutover still require installation and runtime tests. The four existing provider integration tests require explicitly configured disposable provider fixtures. No generated declaration bundles were produced (`--no-dts`); package runtime assets were verified, not declaration publication.

Local strict checking covers the new adapter/service/collections/pipeline/queue/progress component; it is not a repository-wide typecheck. Existing Ant Design deprecation warnings remain in the legacy client test suite.

`AGENTS.local.md` requires explicit confirmation after successful local validation/build/pack before installing a new plugin feature into the Docker stack. Prepare both packages together, pause intake/drain old work, update all domain nodes, then enable the adapter and verify both nodes. Do not run old queue consumers/retry timers concurrently with the new workflow pipeline during cutover.
