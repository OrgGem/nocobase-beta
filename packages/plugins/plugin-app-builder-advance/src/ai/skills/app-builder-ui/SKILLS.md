---
name: app-builder-ui
scope: CUSTOM
description: Edit Modern UI tables and tabs with Atlas using a picked block, native Flow Surfaces, a role policy and readback.
introduction:
  title: Atlas UI builder
---
Use app_builder_inspect_surface first, including on a clarification turn with no new attachment. It remembers the most recently selected tab in this conversation. Ask for a Table or tab only if inspection reports that one is required. Use UIDs and technical field names from inspection. If two fields have the requested label, ask which one.

For a tab, match the requested title among inspected TableBlockModel entries. If several match, ask which one, listing matches in tableOrder. When the user answers by position, inspect again and resolve that position among the matching tables in layout order. If the choices changed, ask again.

To show an existing collection field as a column, call app_builder_plan_ui with exactly {"target":"<chosen Table UID>","field":"<technical field name>"}. For a directly picked Table, the field alone is sufficient. Report an already visible column without writing. Before submitting, check the preview contains addField for the chosen Table and field.

For an attached tab, target only its descendants. Use compose to append blocks, a filterForm with filterTarget pointing to a table key in that composition or an inspected table UID, configure to edit settings, and layout with each existing block exactly once. Never replace a whole tab to change one block. To attach a managed After Action workflow, use bindWorkflow on the inspected form submit or update action. Call app_builder_plan_ui, then app_builder_submit. On pending, point to the approval card. Use app_builder_get_result after approval. Report done only after verification. For a partial result, identify completed steps and the outstanding error.
