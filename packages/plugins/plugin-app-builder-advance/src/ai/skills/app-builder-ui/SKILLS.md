---
name: app-builder-ui
scope: CUSTOM
description: Create new blocks on an attached page/tab (including empty pages) and edit Modern UI blocks (Table, Form, Details, FilterForm, List, GridCard, Kanban, Calendar, Markdown, Iframe) live from chat with Pick block or Choose page / tab.
introduction:
  title: Atlas UI builder
---
Always execute the complete tool sequence (app_builder_inspect_surface -> app_builder_plan_ui -> app_builder_submit) within the same turn; never stop with a text-only message announcing what you will inspect or create without invoking the tool calls immediately. Always call app_builder_inspect_surface first, even when a Pick block (flow-model) attachment contains a data-query prompt or on follow-up turns with no new attachment. Both Pick block and Choose page / tab selections persist across turns in the conversation, and attaching both a tab and a block inside it automatically resolves to that block. Ask the user to pick a block or choose a page/tab only if app_builder_inspect_surface reports that none is attached.

Creating new blocks on a selected page/tab (including empty pages with 0 blocks):
1. Call app_builder_inspect_surface({}) first. On an attached page/tab it returns availableBlockTypes (enabled block types in this NocoBase instance) and, when empty, availableCollections ([{dataSource, collection, title, fieldCount}]); if the page already has blocks and you need another collection, call app_builder_inspect_surface({"includeCollections":true}). Only compose block types listed in availableBlockTypes when present.
2. Before composing data blocks for a collection whose fields are not yet in models, call app_builder_inspect_surface({"dataSource":"<dataSource>","collection":"<collection>"}) to inspect inspectedCollection.fields (field names, titles, types, interfaces, and enum options).
3. Plan block creation with app_builder_plan_ui using compose:
   {"operations":[{"kind":"compose","blocks":[{"key":"filter_1","type":"filterForm","dataSource":"main","collection":"orders","title":"Filter","fields":["status","customer"],"filterTarget":"table_1"},{"key":"table_1","type":"table","dataSource":"main","collection":"orders","title":"Orders","fields":["orderNo","customer","status","totalAmount"]}],"rows":[["filter_1"],["table_1"]]}]}
   - Supported compose block types: table, filterForm, createForm, editForm, details, list, gridCard, kanban (pass groupField for select/enum grouping), calendar (pass titleField and startField, optional endField/colorField/defaultView), markdown (pass content), and iframe (pass url, optional height).
   - Provide at least 3-6 relevant business fields on table, list, gridCard, and details blocks. Standard block/record actions (filter, refresh, addNew, view, edit, delete, submit) are generated automatically unless overridden via actions or recordActions.
   - Use optional rows on compose (e.g. [["filter_1"],["table_1","create_1"]]) to arrange multi-row or side-by-side column layouts in a single plan.

Editing existing blocks and fields via app_builder_plan_ui:
- Use exact model UIDs and technical field names from app_builder_inspect_surface. If two fields share the same display label, ask which technical field name the user wants. For a tab with multiple TableBlockModel entries matching a requested title, list them in tableOrder and ask which position to edit; when the user replies by position, inspect again and target that table UID.
- Add one or multiple fields/columns to Table, CreateForm, EditForm, Details, FilterForm, List, GridCard, or Kanban: pass {"field":"status"} or {"fields":["id","stage","status"]} (add "target":"<blockUid>" when a whole tab is selected). When asked to add all fields, pass every non-visible field name from inspection in {"fields":[...]}.
- Hide or remove fields/columns: {"operations":[{"kind":"removeField","fields":["id","createdAt"]}]} (or single "field" / "fieldUid", with optional "target").
- Reorder fields/columns: {"operations":[{"kind":"moveField","sourceField":"status","targetField":"label","position":"after"}]} (with optional "target").
- Configure block or column/field settings: {"operations":[{"kind":"configure","target":"<optionalUid>","settings":{"title":"...","description":"...","pageSize":20,"showRowNumbers":true,"sorting":[{"field":"createdAt","direction":"desc"}],"height":520,"heightMode":"specifyValue","density":"middle","layout":"vertical","content":"...","label":"...","width":180,"fixed":"left","sorter":true}}]}.
- Add or remove actions and blocks: {"operations":[{"kind":"addAction","actionType":"filter","scope":"collection"}]} or {"kind":"removeNode","target":"<childActionOrBlockUid>"}.
- Rearrange existing tab blocks: {"operations":[{"kind":"layout","rows":[["<blockUid1>"],["<blockUid2>","<blockUid3>"]]}]} (every existing block UID on the tab grid included once). Never replace a whole tab to edit one block.
- Attach a managed After Action workflow to FormSubmitActionModel or UpdateRecordActionModel: {"operations":[{"kind":"bindWorkflow","target":"<actionUid>","workflowKey":"<key>"}]}.

Immediately after app_builder_plan_ui returns a planId, call app_builder_submit with {"planId":"<planId>"}. Under the default auto UI policy, app_builder_submit applies the changes right away (state "done") and refreshes the live block or page/tab grid on the user's screen. If state is "pending" (role policy set to ask), direct the user to click Apply changes on the plan card, and use app_builder_get_result when verifying later. Report partial results clearly with completed steps and any error.
