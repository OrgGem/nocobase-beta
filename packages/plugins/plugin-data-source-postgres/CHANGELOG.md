# Changelog

## [2.4.0]

- Added **After record deleted** for external PostgreSQL tables and ordinary views. The workflow receives the previous record, and a manual test simulates the event using an existing record.
- Added opt-in DELETE setup independent of INSERT and UPDATE. PostgreSQL stores snapshots in the source schema and sends only an event reference and routing metadata on the notification channel.

## [2.3.0]

- Aligned PostgreSQL insert and update workflows with the collection event configuration, changed fields, conditions, association preloading and manual record selection.
- Added optional root-only setup of the source function and trigger, a source key override for views, and changed-column metadata in the SQL script.
- Retained the existing workflow type. Upgrade the 2.2.0 source SQL before using changed-field filters.

## [2.2.0]

- Added the asynchronous PostgreSQL notification workflow trigger to v1 and v2 for external PostgreSQL tables and views with a single record key.
- Added a copyable setup script, shared LISTEN sessions with reconnect, and per-workflow deduplication for notifications with event IDs.

## [2.0.0]

- Targets NocoBase 2.2.x with both legacy client (v1) and FlowEngine client (v2) data source settings and collection management.
- Introspects external PostgreSQL tables, views, and materialized views with schema selection, batched identity/relkind metadata queries, and partial table selection (`selectedCollections` / `loadTables`).
- Manages physical PostgreSQL tables, columns, unique indexes, and foreign keys within transactions using advisory locks, synchronized across HA instances via `syncMessageManager`.
- Provides read-only SQL collections validated by PostgreSQL-aware lexical checking and executed inside `READ ONLY` transactions, plus transactional adjacency-list tree collections with recursive CTE cycle detection and tree queries.
