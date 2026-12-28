# External PostgreSQL data source

Version 2.4.0 targets NocoBase 2.2.x and provides configuration for both the v1 and v2 clients. Enable the Data Source Manager and this plugin, then add an external PostgreSQL connection in Data Source Manager. You can reuse a saved External PostgreSQL connection (server-side credential hydration) or enter a new connection.

The connection form accepts a PostgreSQL schema and can load all collections or selected tables and views. Loading a table or view registers its schema for use in NocoBase without changing the PostgreSQL object. Existing datasource configurations keep the `postgres-external` type.

When SSL is enabled, the connection verifies the PostgreSQL server certificate. Supply a CA certificate in PEM format when the server certificate uses a private CA.

Deleting a collection through the plugin deletes the corresponding PostgreSQL table or view. The cascade option defaults to off, so PostgreSQL rejects deletion when dependent objects exist. Selecting cascade also drops dependent objects. SQL collections and imported views are read-only for record operations.

## PostgreSQL collection event

Enable Workflow and select **PostgreSQL collection event** in either workflow designer. This trigger accepts tables and views loaded by this External PostgreSQL plugin (`postgres-external`) with a single record key. The main data source, other connectors, SQL query collections and composite keys are excluded.

### Configure a workflow

1. Select the collection. For a view such as `order_view` over `orders`, enter `orders` as the source table without a schema prefix. Specify the source key column if the view renames it. Its value must identify exactly one view row.
2. Choose **After record added**, **After record updated**, **After record added or updated** (the default), or **After record deleted**. You can select the operation when creating a workflow or in the trigger node.
3. Set up notifications as described below. INSERT and UPDATE share one setup and key per source table. DELETE needs a separate setup for each table or view you want to monitor.
4. For inserts and updates, optionally choose **Changed fields**, add conditions, and preload associations. An update must change at least one selected field. Leave the selection empty for all updates. Inserts bypass the changed-field check. Conditions apply to both operations.
5. Use **Trigger data** (`$context.data`) in downstream nodes. The variables `$context.operation`, `$context.schema` and `$context.table` describe the source event. Run a manual test by selecting a record or entering its key, even before enabling the workflow. The test reloads current data, checks conditions and includes associations. It does not compare changed fields because there is no previous record in a manual run.
6. Enable the workflow and commit a write from a separate SQL session. Check the workflow execution history. All writers, including NocoBase, can generate events. Keep one workflow for each intended action to avoid duplicate effects from a separate built-in collection workflow.

For example, choose **After record updated**, select `status` as the changed field, add the condition `status = paid`, and preload `customer`. The workflow runs when the status becomes paid. An edit to another column on a paid order does not start it.

### One-time database setup

PostgreSQL has built-in LISTEN/NOTIFY. The supplied SQL targets PostgreSQL 14+ and needs no extension, server configuration change or database restart. Connect directly to the primary database or use a session pool. Transaction pooling cannot maintain the LISTEN session.

Select **Set up notifications** and confirm the table and key. Automatic setup runs with the saved PostgreSQL credentials. It requires the NocoBase `root` role, PostgreSQL ownership of the source table (including permission to comment on its triggers), and USAGE and CREATE privileges in the schema. For INSERT and UPDATE it creates a shared `nocobase_notify_change()` function and a `nocobase_notify_change` trigger on the selected source table in one transaction. Repeating the action reuses a matching setup. It refuses conflicts with existing objects. This change persists if you cancel workflow editing. Merely enabling a workflow never runs setup SQL.

If the data source is read-only or an earlier setup exists, expand **PostgreSQL setup SQL**. Ask the database owner to review the script, check the schema, physical table and key column, and run it in the source database. Replace `<schema>` if shown. The manual INSERT/UPDATE script uses CREATE OR REPLACE, so verify the existing object names before running it. The DELETE script refuses to replace conflicting objects.

**Upgrading from 2.2.0** preserves existing workflow configurations and the `postgres-notify` type. The old SQL still sends insert and update events. To filter updates by changed fields, have the database owner review and apply the new SQL. The old setup lacks column-change metadata and the ownership marker, so the automatic setup action will refuse to replace it.

Disable the workflow to stop processing. After disabling all workflows using a source table, the owner can remove the table trigger, for example with `DROP TRIGGER IF EXISTS nocobase_notify_change ON "public"."orders";`. Keep the schema function while other tables depend on it.

### Delete events

Choose **After record deleted** and run **Set up notifications** even if INSERT/UPDATE is already configured. Existing workflows and their triggers are unchanged. An AFTER DELETE trigger captures the previous table row. For an ordinary view, a BEFORE DELETE trigger selects the matching projection by key and an AFTER DELETE trigger confirms the deletion. Only rows visible in the view trigger its workflow. Use a stable, unique source key and a view that exposes it. Materialized views, TRUNCATE and soft deletes are outside this mode. To handle soft deletes, monitor updates to the relevant column.

After commit, `$context.operation` is `DELETE` and `$context.data` contains the old record. The record is available even if the key was reused. As with the built-in collection delete event, changed fields, conditions and association preloads are unavailable. A manual test uses the current record to simulate the event. The trigger itself never deletes the selected record. Workflow actions still run.

- Setup creates `nocobase_delete_events` and `nocobase_capture_delete()` in the source schema. Install using a trusted, non-superuser owner with SELECT on the target, including any view. Use the same owner for subsequent DELETE setups in that schema. The function runs as its owner with a restricted search path. Normal writers need no snapshot privileges. The script revokes public access to the function and table. Review any default grants to other roles.
- For a separate read-only datasource account, grant it SELECT on the snapshot table, for example `GRANT SELECT ON "public".nocobase_delete_events TO "nocobase_reader";`. This permits reading **all** captured data in that schema. Only grant it if that scope is appropriate. Setup requires full SELECT on the chosen target and refuses direct capture of tables with row-level security. For restricted data, configure a dedicated view with the intended permissions and projection. Check its visibility as the function owner.
- Setup records the visible, loaded physical columns. Review this list in the SQL when using manual setup. After changing field visibility or columns, have the owner remove the relevant DELETE triggers and repeat setup to update the captured fields. A view key matching multiple records causes the event to be skipped.
- DELETE notifications only carry an event ID and routing metadata. The plugin checks the target and keys, ignores expired snapshots and supplies loaded fields to workflows. Snapshots expire one hour after capture. Each subsequent delete cleans up to 100 expired entries. During idle periods expired data can remain. If strict retention is needed, schedule a purge such as `DELETE FROM "public".nocobase_delete_events WHERE created_at < now() - interval '1 hour';`. Workflow execution history has its own retention policy.
- Disabling workflows stops processing. To stop capturing data too, remove the corresponding triggers on the source table. The table trigger is `nocobase_delete_after`. A view uses the names `nocobase_delete_before_` and `nocobase_delete_after_` suffixed with the PostgreSQL `md5` of the view name. Review triggers in `pg_trigger` before dropping them. Remove the shared function and snapshot table only after all their triggers are gone.

### Delivery and limitations

- PostgreSQL sends notifications after commit. The workflow is asynchronous and cannot roll back a write. A rolled-back transaction sends no event. For INSERT and UPDATE the trigger reads the latest committed row. Rows that disappeared or no longer match the view are skipped. DELETE uses the stored snapshot. Capture errors produce a PostgreSQL warning and the delete can still proceed.
- A view maps to one base table in the same schema. For changed-field filters use matching physical column names or the mapped key. Computed view fields and writes to other tables in a join cannot be inferred. Materialized views must already be refreshed. For partitioned parents, adapt the SQL to emit the configured table name instead of the physical partition name.
- Each app instance uses one dedicated connection per subscribed external source, reusing the saved credentials and TLS settings. Use a direct connection or session pooling compatible with LISTEN. The listener closes when the last workflow is disabled and reconnects on network errors. Notifications during outages are not replayed. Use a durable outbox if every change must be retained.
- For INSERT and UPDATE, channel `nocobase_changes` carries `schema`, `table`, `operation`, `id`, `eventId` and, on updates, a `changed` list of physical column names. String keys preserve large integer IDs. The generated UUID supports duplicate suppression per workflow while the execution is retained. Custom senders omitting `eventId` lose this protection. At 8000 bytes the script omits the changed list, then skips the notification if it still exceeds the limit. Workflows with selected fields skip updates lacking that list.
- Only use this channel with trusted users of the external database. Other database sessions can observe keys and column names or send notifications. Records are read using the datasource account. Restrict its privileges. Avoid writing back to the watched table without a condition that prevents repeated triggering.
