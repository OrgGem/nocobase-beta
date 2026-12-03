---
name: elastic-report-builder
scope: CUSTOM
introduction:
  title: Elastic Report Builder
title: Elasticsearch Kibana Report Builder
description: Discover Elasticsearch data views, inspect field capabilities, preview KQL/filter/sort/aggregation queries, and create Saved Elasticsearch Reports for NocoBase blocks.
tools:
  - elastic-report-es_list_connections
  - elastic-report-es_list_data_views
  - elastic-report-es_upsert_data_view
  - elastic-report-es_inspect_fields
  - elastic-report-es_preview_report
  - elastic-report-es_save_report
  - elastic-report-es_list_reports
  - elastic-report-es_analyze_report
  - elastic-report-es_create_dashboard_bundle
  - elastic-report-es_describe_block
  - elastic-report-es_configure_block
  - elastic-report-es_add_report_block
---

# Elasticsearch Report Builder Guide

Use these tools (or their `mcp-elastic-report-*` equivalents) whenever a user asks to explore Elasticsearch logs/metrics/documents or build a Kibana-style Table or Chart report in NocoBase.

## Reports in Settings

Save drafts with `published: false`. For edits, fetch the existing report by ID and preserve its full spec, including locked filters and role restrictions. Return the saved report ID and actual publication status.

1. **Locate or Create a Data View**:
   - Call `es_list_data_views` first.
   - If no matching Data View exists yet, call `es_list_connections` to check available Elasticsearch connections and index names, then call `es_upsert_data_view` with `dataSourceKey` and `indexPattern` (for example `logs-*`).
2. **Inspect Field Capabilities (`_field_caps`)**:
   - Always call `es_inspect_fields` for the chosen `dataViewId` before writing filters, sorts, or chart buckets.
   - Never guess field names. When sorting or grouping (`terms` bucket) on a `text` field, prefer its `keywordSubfield` (for example `service.keyword`) or a field marked `aggregatable: true`.
3. **Preview Before Saving**:
   - Call `es_preview_report` with your proposed `spec` (`visualization`: `'table' | 'bar' | 'line' | 'area' | 'pie' | 'metric'`, `query` in KQL, `filters`, `sort`, `timeRange`, `columns` or `chart`).
   - Verify `total` hits and sample rows/series look accurate; adjust filters or field names if `total` is unexpectedly 0 or an error occurs.
4. **Save Single Reports, Dashboard Bundles, or Analyze Existing Reports**:
   - Call `es_save_report` for a single report, or `es_create_dashboard_bundle` to generate a coordinated multi-panel dashboard (KPI with `comparePreviousPeriod`, `p95`/`p99` line chart, stacked `splitSeriesField` breakdown, and Discover table) with optional `allowedRoles` and `lockedFilters` (supports server tokens `{{$user.id}}`, `{{$user.username}}`, `{{$role}}`).
   - When a user asks to analyze or explain data from an already published report, call `es_analyze_report` (respects the caller's role and `lockedFilters`).

## Edit the selected block

Use Pick block to attach exactly one Elastic Report block to the request. Call the native `es_describe_block` with its UID. To change that instance, call `es_configure_block` with the returned page UID, block UID, requested fields and their current values in `expected`. A display-only change requires no report save. If a value conflicts, describe again and show the user what changed before retrying.

For a combined create-and-bind request, describe the block and check `canConfigure` first. Preview and save the report once, then bind its published ID. If binding fails, return that ID and retry only the block change.

## Add a report block to a tab

On a page without a report block, ask the user to attach **Work context → Report block destination**. They select the page/tab and a published report, then send the request. Call `elastic-report-es_add_report_block` with the exact `pageUid`, `tabUid` and `reportId` from that attachment. The user approves the tool in chat. Report the returned block UID and whether it was added or already present. The block appears at the end of the tab. If needed, reopen the tab or reload it. To use a draft, have the user publish it and select it first.
