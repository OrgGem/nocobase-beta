# plugin-data-source-mssql

## Overview
External MSSQL data source support for NocoBase.

## Features
- **Native Integration**: Connects NocoBase to existing SQL Server / MSSQL databases.
- **Schema Synchronization**: Imports tables and views as NocoBase collections.
- **Full Relationship Support**: Handles foreign keys and relational mappings automatically.
- **Exact decimals**: DECIMAL, NUMERIC, MONEY and SMALLMONEY values are returned as strings (or null), including aggregates,
  relation loads, streaming exports and write results. Supply decimal inputs as strings to avoid JavaScript rounding before
  a request reaches the database. Numeric ordering, filtering and joins continue to use the native SQL columns.
- **Physical column metadata**: Precision/scale and computed-column definitions are imported on both single-table and bulk
  refreshes. Computed fields are displayed read-only and backend writes to them are rejected, including model and relation writes.

After upgrading to 2.0.17, refresh existing MSSQL collections to import precision/scale and computed-column metadata.
Decimal results now use strings consistently; consumers doing arithmetic must use decimal-aware arithmetic. Raw SQL issued
outside the model/repository query generator must explicitly convert decimal projections to text when exact values are needed.

## Live SQL Server integration tests

Version 2.0.18 refreshes selected computed fields directly from SQL Server's UPDATE OUTPUT, so instance/repository update
responses contain the recomputed values. This uses the write transaction without an extra read and retains decimal strings.
Unselected fields remain excluded, and bulk updates that return a count keep that contract.

The opt-in suite uses the real NocoBase 2 datasource, Sequelize and Tedious against SQL Server. It creates a randomly named
`nb_mssql_integration_*` database and drops that database in teardown, including after test failures. Use a disposable test
server and an account allowed to create/drop databases. Existing application databases are not used.

From the repository root in PowerShell, set `MSSQL_TEST_PASSWORD` to the test account's password, then run:

```powershell
$env:MSSQL_INTEGRATION = '1'
$env:MSSQL_TEST_HOST = '127.0.0.1'
$env:MSSQL_TEST_PORT = '1433'
$env:MSSQL_TEST_USER = 'sa'
$env:DB_DIALECT = 'sqlite'
$env:DB_STORAGE = ':memory:'
yarn test packages/plugins/plugin-data-source-mssql/src/server/__tests__/mssql-live.integration.test.ts --run --reporter=verbose
```

`DB_DIALECT`/`DB_STORAGE` configure the test runner's host setup; this suite explicitly connects its datasource to MSSQL.
Set `MSSQL_TEST_ENCRYPT=true` when needed. Without `MSSQL_INTEGRATION=1`, the suite is skipped. The suite covers 38-digit decimals,
MONEY/SMALLMONEY, aggregates, joins, streaming, write results, triggers, precision/scale and computed-column write protection.
See [the verified SQL Server 2019 results](docs/mssql-live-integration-2026-12-01.md).

## Usage
1. Enable the plugin.
2. Navigate to `Data Sources` -> `Add Data Source` -> `MSSQL`.
3. Provide host, port, database name, username, and password.
4. Sync the schema. NocoBase will automatically generate interfaces for your legacy MSSQL data.

In the v2 data source form (and in the Formily-based legacy v1 settings form), turn off **Load all collections**
and select only the tables or views you need. The selection is saved with the data source and only those
collections are introspected when it loads. In the v2 form, loading the table picker is deferred until it is
opened and its results are reused until connection settings change.

Discovery includes tables and views in the configured SQL Server schema (`dbo` when omitted).
Adding tables through `dataSources:loadTables` also saves them in an explicit selection.

Existing sources created before selected collections were persisted keep their previous load-all
behavior, even if **Load all collections** was turned off. Reopen the data source settings,
choose the required collections, and save to activate selected loading. An explicitly saved empty
selection loads no collections. Enabled data sources still connect when the NocoBase server starts;
this setting does not defer the data source connection itself.
