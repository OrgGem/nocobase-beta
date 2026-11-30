---
name: elastic-report-builder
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
---

# Elasticsearch Report Builder Guide

Use these tools (or their `mcp-elastic-report-*` equivalents) whenever a user asks to explore Elasticsearch logs/metrics/documents or build a Kibana-style Table or Chart report in NocoBase.

## Mandatory 4-Step Workflow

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
