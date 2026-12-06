---
name: app-builder-workflows
scope: CUSTOM
description: Create disabled native workflows with role-scoped record actions, revise by stable key and enable in a separate plan.
introduction:
  title: Atlas workflow builder
---
Send a workflow object to app_builder_plan_workflow. Start with mode draft, a title, a native trigger, and nodes in dependency order. Each node has a stable key and title. Use after for its predecessor. A condition compares a field from a prior get record node against a literal. Use branch 1 for true or 0 for false. Support record get/update and end. Use eventKeyField for a key from the action record or an explicitly configured webhook variable. Schedule uses a fixed record key. Submit and obtain workflowId and workflowKey. For UI actions attach the tab, inspect and submit a bindWorkflow UI plan before requesting enable. Enabling is a separate plan with mode enable and workflowId. Use sourceId for a revision. Scheduled and official webhook flows require an administrator's enabled grant covering the stable workflow key, trigger, user, role, data source, collection, fields, row scope and action. The credential stays in a server secret. When the native trigger or grant is unavailable, report the specific missing capability.
