# Portal reload and typecheck validation — 2026-11-29

Follow-up: the storage/signing observations below were subsequently resolved and tested in [Portal shared storage and signing](portal-storage-signing-validation-20261129.md), including the 0.2.13 Markdown artifact fix.

Validated on `nocobase-portal` (runtime 2.2.49) after the user confirmed the other deployment had finished. Local checkout contracts are 2.2.52. No upstream packages were changed.

## Installed versions

| Plugin | Version |
| --- | --- |
| plugin-skill-registry | 0.2.12 |
| plugin-agent-orchestrator | 1.2.6 |
| plugin-build-guide-block | 1.2.2 |
| plugin-workflow-build-guide | 0.2.1 |

All four packages built and packed successfully. Client v1/v2, server, locales and externalVersion artifacts were checked. Installed server artifact hashes match local builds. Shared plugin storage was followed by rolling process restarts, then a separate Skill Registry package hot reload on each node. Each operation waited for three consecutive actual HTTP 200 responses from `/api/app:getInfo`.

## Fixes

- Skill Registry maintenance starts after the application starts, coalesces concurrent ticks, cancels its cron registration and drains in-flight maintenance before database shutdown. Disable/destroy removes its application listeners; stop/start remains supported.
- Skill Hub tracks and cancels its startup timeout, poller and cleanup timer, drains asynchronous callbacks before database shutdown, and handles background rejections. The complete PostgreSQL suite originally exposed callbacks querying an already-closed database; the final run has no unhandled errors.
- Markdown skill updates return the saved model, and the UI sends `markdownSkillId` in the request body. Publishing locks the complete namespace/slug identity.
- Strict typing repairs cover resource contexts, repository filters/IDs, unknown data narrowing, initialization and client contracts across these four plugins. Embed Settings test fixtures now provide the enabled-plugin API and ACL context and verify that stale root keys do not expand into unselected child pages.

## Local verification

| Plugin | Server tests | Client tests |
| --- | ---: | ---: |
| Agent Orchestrator | 384 | 64 |
| Skill Registry | 183 | 17 |
| Build Guide Block | 26 | 18 |
| Workflow Build Guide | 12 | 3 |

605 server and 102 client tests passed in the final relevant runs. Server suites ran sequentially. Agent server tests used a disposable PostgreSQL 16 database because SQLite encountered concurrent transaction locking. Client totals combine the full suites' passing files with reruns of corrected files; the Agent v1 fixture rerun passed 19 tests, and the new Markdown page test passed. The disposable PostgreSQL container and its volume were removed afterward.

Touched TypeScript/TSX/CJS files passed `yarn eslint --fix --no-ignore`; `git diff --check` passed.

Reproduce the scoped source typecheck from the repository root:

```powershell
npm exec --yes --package=typescript@5.6.3 -- node --max-old-space-size=14000 packages/plugins/plugin-agent-orchestrator/scripts/typecheck-portal.cjs
```

Result: 339 source roots, **0 diagnostics**, strict mode enabled. The script uses source aliases, resolves missing server aliases and targets ES2022. It checks owned plugin source and consumes upstream types; it does not claim that the entire monorepo or test fixtures are type-error-free. The root tsconfig was not weakened or modified.

## Live API and UI

Temporary Nginx routing explicitly selected app1 (`172.18.0.4:13000`) and app2 (`172.18.0.6:13000`). Tests used the existing authenticated browser session without exporting credentials.

On each node:

- Auth, registry readiness, source list, agent loop list, workflow status and guide list returned 200. Anonymous registry source access returned 401.
- Created a private synthetic Markdown skill, updated it, verified the returned saved model and read its content from the opposite node. IDs 1 and 2 remain under namespace `portal-reload-test` for inspection.
- Loaded the actual Markdown UI, edited content, saved and reopened it. Persisted content reads `Verified via UI on app1` / `Verified via UI on app2`. Per-node backend logs confirm HTTP 200 and the correct `markdownSkillId`.
- Native Monitor loaded. Build Guide manager displayed completed/published status for both workflows.
- Triggered the existing synthetic pencil-guide fixture through the native workflow and verified completed prepare, plan, chapter and publish steps, each with attempt 1.

| Trigger | Run ID | Native execution | Published Markdown |
| --- | --- | --- | ---: |
| app1 | e9d5dde1-d303-4dd1-bb14-1cdf4c8e1af4 | 400271060500480 | 285 characters |
| app2 | a5c04ec5-19ae-4643-a389-d71465adb04c | 400271215755264 | 300 characters |

Both runs used the existing managed workflow `400264672706560`, with no blockers. No production agent run or private document processing was triggered.

After the process restarts and explicit hot reloads, the approximately five-minute observation window ending 00:52:09 +07:00 contained zero maintenance/poller/approval errors from the four target plugins. Both containers were healthy. This is bounded smoke testing, not a load or soak test.

## Remaining observations and cleanup

- Skill Registry readiness returns `ready: true` but `status: degraded`: artifact storage is reported as process-local and signing is unsigned; operation locks and rate limiting are shared. This deployment's readiness configuration was not changed by the reload fix.
- One `Document Understanding: job maintenance sweep failed` warning queried a closed database during app1 reload at 00:47:11 +07:00. That plugin belongs to the other deployment task and was not modified here.
- The browser console still has the existing missing favicon 404 and duplicate upstream FlowEngine registration warnings. No target-plugin client exception was observed.
- Backup directory: `C:/Users/Gem/nocobase-portal/backup-registry-reload-20261129/`, containing the pre-change database dump, four-plugin archive, compose/Nginx configuration and bounded reload logs.
- Nginx was restored byte-for-byte (SHA256 `3BDCAE2DE57794041090471032D7C1A01FA66C02A7DE46C169A0572B6E879F5A`). The temporary served validation HTML and its browser tab were removed. Existing data volumes were preserved.
- No commit or push was performed; unrelated working-tree changes were preserved.
