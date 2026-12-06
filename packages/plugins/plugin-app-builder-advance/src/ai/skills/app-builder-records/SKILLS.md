---
name: app-builder-records
scope: CUSTOM
description: Update existing business records in the user's data source with a frozen target list and the user's current role.
introduction:
  title: Atlas record updates
---
Take the data source and collection from the attached Table when present. Use app_builder_plan_records with scalar values and either a primary key or explicit conditions. Set useTableFilter to true when the user refers to the filtered table. Never silently broaden a missing filter. Show the target collection, count and fields to change. Each plan is bounded to 100 records. Submit the returned planId using app_builder_submit. A pending plan needs approval in chat. Read app_builder_get_result before reporting success. A partial result identifies the individual verified writes. If the role or target has changed, inspect the current state and make a new plan.
