# Live SQL Server integration verification — 2026-12-01

All **10 integration tests passed** against a real SQL Server 2019 Developer instance, version `15.0.4455.2`, using
NocoBase `@nocobase/database` 2.2.52, Sequelize 6.35.2 and Tedious 18.6.2. Plugin runtime: 2.0.17.

The test used an isolated Docker container from the locally available `mcr.microsoft.com/mssql/server:2019-latest` image,
bound to a random localhost port. Each run creates its own randomly named SQL Server database, introspects physical tables
through `MssqlExternalDataSource.load()`, and uses actual model/repository queries. Query execution and returned rows are
not mocked. The computed-write test spies on `sequelize.query` without replacing its implementation to prove rejection
occurs before SQL execution.

| Coverage | Observed result |
| --- | --- |
| DECIMAL(38,8) | `999999999999999999999999999999.12345678` and its negative returned unchanged as strings; NULL remained null |
| NUMERIC(38,38) | `0.00000000000000000000000000000000000001` and its negative retained all digits |
| Native driver control | The same DECIMAL read through unconverted raw SQL became a JavaScript number and lost digits; the plugin model/repository read preserved the exact SQL value |
| MONEY / SMALLMONEY | Positive/negative boundaries and `0.0001` retained all four fractional digits |
| Filtering / ordering | Exact equality matched; numeric ascending order placed `2` before `10` and the large decimal |
| Aggregates | SUM, AVG, MIN, MAX, DISTINCT SUM and grouped SUM returned exact strings |
| Pagination / relations | Parent and eager-loaded child decimal values survived a paginated join |
| Streaming | An unkeyed table streamed through Tedious in chunks of one with exact positive/negative values and NULL |
| Column metadata | Single-table and bulk introspection agreed on DECIMAL(38,8), NUMERIC(38,38), MONEY(19,4), SMALLMONEY(10,4) and DECIMAL(19,4) |
| Computed metadata | Persisted and non-persisted computed columns had precision 28, scale 4, their expressions, correct persistence flags, and read-only UI metadata |
| Write results | INSERT, UPDATE, bulk INSERT and MERGE/upsert retained exact decimal strings in OUTPUT and persisted data |
| Trigger results | INSERT/UPDATE on a table with a real trigger retained decimal precision through OUTPUT INTO |
| Computed protection | Explicit create/update/bulk-create/upsert/increment writes raised `MssqlComputedColumnError` before SQL; updating base columns recalculated both computed columns correctly |

Command: `yarn test packages/plugins/plugin-data-source-mssql/src/server/__tests__/mssql-live.integration.test.ts --run --reporter=verbose`
with the opt-in connection variables described in the README. Result: **1 test file passed, 10 tests passed**.

ESLint passed for the new test. No runtime implementation or NocoBase core changes were needed. The suite removed its
database after the run; a separate query confirmed zero remaining `nb_mssql_integration_*` databases. The temporary
SQL Server container was then removed. No plugin was installed into the running NocoBase Docker stack.

This verifies the server datasource/model/repository layer on SQL Server 2019. It does not cover browser UI, deployed
HTTP endpoints, other SQL Server versions, or arbitrary raw SQL outside the plugin's model query generator.
