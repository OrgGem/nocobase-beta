# MSSQL 2.0.18: fresh computed values in update responses

Verified on 2026-12-01 (Asia/Bangkok), NocoBase 2.2.52, Sequelize 6, SQL Server 2019.

## Problem and change

Before the fix, updating quantity from 3 to 4 at price `12.3456` returned the previous computed total `37.0368`; a subsequent read returned `49.3824`. A real-server regression test reproduced this failure before the change.

The plugin now requests SQL Server OUTPUT for computed attributes already selected on the updated instance, restores exact decimal strings, and copies the returned computed values into the instance before Sequelize completes the update. NocoBase's repository and HTTP response consequently receive `49.3824` immediately. This is local to the MSSQL datasource's Sequelize instance; no NocoBase core, upstream plugin or global Sequelize implementation is modified.

The write transaction is preserved and no follow-up SELECT is needed. Physical column aliases, persisted and virtual computed columns, `hooks: false`, nulls and `updateMany` are covered. Unselected computed fields are not exposed, and bulk updates retain their affected-row-count contract. For models configured with `hasTrigger`, returning all SQL attributes supplies the types required by Sequelize 6's OUTPUT INTO temporary table; only the originally selected computed fields are copied to the response instance.

This uses SQL Server OUTPUT semantics: values reflect the update before any AFTER trigger changes the same row again. The trigger test verifies OUTPUT INTO with a real no-op trigger; it does not promise a post-trigger reread.

## Verification

- The opted-in real SQL Server suite passes all 15 tests using temporary databases, deleted in teardown.
- Full plugin suite passes: **19 files, 220 tests**, including the 15 real-server tests, run sequentially in 133.02 seconds.
- ESLint with `--fix` passes for the changed implementation and integration test.
- Named build `yarn nocobase build plugin-data-source-mssql --no-dts` succeeds for server, legacy client and client-v2. Tedious and its 50 transitive dependencies are included by the plugin's existing packaging script.
- Semantic TypeScript validation is not clean at workspace level: TypeScript 5.9.3 reports existing core/plugin contract diagnostics; there are no diagnostics for `mssql-decimal.ts`. The installed TypeScript 5.1.3 also encounters the existing `@types/sanitize-html` syntax incompatibility. The bundle build does not establish a clean typecheck.

The 15 live tests cover exact DECIMAL(38,8), NUMERIC(38,38), MONEY/SMALLMONEY, aggregates, joins, streaming, insert/update/bulk insert/MERGE results, precision/scale, computed write rejection, immediate repository update responses, rollback with hooks disabled, selected attributes, bulk affected counts, column aliases, updateMany and trigger-backed updates including null values.

## Reproduction

Follow the environment setup in the README, then run from the repository root:

```powershell
yarn test packages/plugins/plugin-data-source-mssql --run --reporter=dot
```

Set `MSSQL_INTEGRATION=1` and the documented `MSSQL_TEST_*` connection variables for real-server coverage. The integration test creates only randomly named `nb_mssql_integration_*` databases on that test server. It must not be pointed at an unapproved production SQL Server.

This package contains the updated integration-test source and this report. Docker deployment verification is recorded separately after installation to avoid modifying the tested archive.
