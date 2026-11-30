# Portal deployment validation — 2026-11-29 (Asia/Bangkok)

## Deployed versions

| Plugin | Version |
| --- | --- |
| plugin-agent-orchestrator | 1.2.5 |
| plugin-build-guide-block | 1.2.1 |
| plugin-workflow-build-guide | 0.2.0 |

Stack: `C:/Users/Gem/nocobase-portal`, NocoBase 2.2.49, image `nocobase-ocr:2.2.49`.
Both `nocobase-portal-app1-1` and `nocobase-portal-app2-1` report HTTP 200 at `/api/app:getInfo` and Docker healthy.

## Findings and corrections

- The workflow adapter was enabled while the domain plugin was absent from applicationPlugins. No aiBuildGuide tables existed. Installed/enabled the domain plugin and verified all five collections. Reconciliation now checks domain readiness; root setup reports a dependency error rather than repeatedly dereferencing an absent repository.
- AgentOrchestrator's beforeStop method was not registered on the application's beforeStop event. The old loop timer continued after reinitialization closed its database. The plugin now stops its scheduler and drains its loop worker on that event, removes lifecycle handlers on destruction, and stops on disable. The worker skips claims after shutdown, releases a claim returned during shutdown, and drains its heartbeat before releasing leases.
- New builds always use the managed native workflow. The Space default, API guard, migration, and both client forms use workflow; historical runs retain their own engine and legacy recovery remains available.
- Live UI testing found cached running status surviving publication because activeRunId had already been cleared. Both clients now fetch the final status and continue polling while their latest cached run is still active.

## Validation

79 tests passed across nine files: loop worker execution (11), approval expiry (7), governance/lifecycle integration (5), domain server suites (26 across three files), native workflow integration (12), v1 manager (10), v2 manager (8).

ESLint --fix passed on touched TypeScript/TSX, including an explicit --no-ignore invocation for actions/build.ts. Builds and npm pack succeeded; both client bundles, server bundle, locales and externalVersion.js were verified. git diff --check passed.

Standalone typechecking is not green in this checkout: the repository compiler cannot parse the installed @types/sanitize-html import-attributes syntax. A temporary TypeScript 5.9.3 check gets past that but reports missing upstream NocoBase declaration files. No upstream source, dependencies or compiler configuration were changed to mask these problems.

### Live API and UI

Requests were routed explicitly to app1 (172.18.0.4:13000) and app2 (172.18.0.6:13000) using a temporary Nginx header map. The existing authenticated portal session was used; credentials were neither displayed nor saved.

On each node:

- Anonymous list: 401. Agent loop list: 200.
- Managed workflow setup under the user's existing root role: 200, enabled, no blockers, same revision. Setup under admin rather than root correctly returned 403.
- Creating a Space with legacy engine through the API persisted workflow.
- Concurrent build requests produced one 200 and one 409, creating a single run.
- Status and published Markdown returned 200. Each run completed prepare, plan, chapter and publish exactly once.
- The native v2 manager loaded, displayed workflow status, edited and saved a title, with per-node requests verified in backend logs. AgentOrchestrator Native Monitor also loaded.

Managed workflow: `400264672706560`, key `workflow-build-guide-managed`.

| Trigger | Run | Native execution |
| --- | --- | --- |
| app1 API | 71fef6f6-88f9-4760-8b47-c5afc2ac8d63 | 400264674803712 |
| app2 API | 17fb5416-7bba-4cc9-859f-5141a817c9c6 | 400264903327744 |
| app1 UI | c7dd8a91-5f9e-4df7-afe8-d154d0e996ea | 400265090039808 |
| app1 UI, final status regression | 129f1a76-09ea-426b-bf3d-2b01dc63b8e6 | 400265752608768 |

All four runs are completed; all four executions have status 1 (Resolved). The last run switched to completed in the open UI without a reload. Its Open execution link displayed the resolved native graph: prepare → plan → loop/write chapter → publish.

Two clearly named synthetic pencil-sorting guide fixtures remain for inspection: `s1utokrn5ze` and `udkivwvcedh`. They used the existing configured model; no private documents were submitted. Production agent execution was not triggered by the agent-loop read-only smoke checks. Cancellation/retry/failure paths are covered by integration tests, not destructive live experiments.

No recurrence of Build Guide reconciliation, AgentOrchestrator approval expiry sweep, or loop poll errors was found on either node in the final four-minute log window, including the final app1 plugin reload and app2 rolling restart. This is a bounded smoke check, not a load or long-duration soak test.

Other existing issues observed outside these changes: a skill-registry maintenance callback reported a closed database during reload; the browser console showed a missing favicon and duplicate upstream FlowEngine registration warnings. These are not represented as fixed here. No Build Guide bundle/runtime error was observed in the UI.

## Backup and cleanup

Pre-change database dump, plugin archive, compose and Nginx configuration: `C:/Users/Gem/nocobase-portal/backup-build-guide-20261128/` (backup began before midnight).

Nginx was restored byte-for-byte, SHA256 `3BDCAE2DE57794041090471032D7C1A01FA66C02A7DE46C169A0572B6E879F5A`.
The temporary served validation HTML was removed and its browser tab closed. Shared data volumes and existing records were preserved. No git commit or push was performed.
