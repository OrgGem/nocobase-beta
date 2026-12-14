# plugin-data-cloner

## Overview
Gradually clone data from one SQL/MSSQL datasource to another in configurable batches, orchestrated synchronously across cluster workers via **NocoBase Workflow** (`@nocobase/plugin-workflow`).

## Features
- **Native NocoBase Workflow Orchestration**: Provisions a managed asynchronous `collection` workflow (`data-cloner` / instruction `data-cloner-sync`) backed by a durable `clone_task_runs` outbox, deduplicating concurrent triggers and serializing execution across HA workers via `data-cloner:capacity`.
- **Cross-Dialect Schema Validation**: Inspects tables, columns, and primary keys across MSSQL, PostgreSQL, MySQL, MariaDB, and SQLite before cloning.
- **Incremental Batch Sync**: Copies large datasets in configurable chunks (`chunkSize`, default `1000`) in the configured order. All remaining primary key columns break ties between rows. After a crash the engine recovers the last ordered key from the target. Tables without a primary key require a unique, non-null sort column.
- **Resuming older tasks** requires an unambiguous checkpoint. If a task saved only one value for a composite key, verify the existing target and start a new task with an empty target. Serialized checkpoints must fit the existing 255-character field.
- **MSSQL Identity Safe**: Executes `SET IDENTITY_INSERT ON/OFF` and `bulkInsert` inside a single pinned database transaction per chunk.
- **Dual Client UI (v1 & v2)**: Plugin settings page + Workflow node registration protected by ACL snippet `pm.plugin-data-cloner` with multilingual support (`en-US`, `zh-CN`, `vi-VN`).
