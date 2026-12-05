# Field Selection Filter (`plugin-field-selection-filter`)

Dynamic selection scope filtering for **Association**, **Enum** (`select`, `multipleSelect`, `radioGroup`, `checkboxGroup`), and **Scalar** (`input`, `integer`, `number`, etc.) fields across **NocoBase UI v2 (`FlowEngine`)** and **UI v1 (`SchemaComponent`)**.

## Capabilities

1. **Association Data Scope (`Set field selection filter`)**
   - Constrains selectable records in dropdowns (`RecordSelectFieldModel`), cascade selectors (`CascadeSelectFieldModel`), table quick-edit popovers (`QuickEditFormModel`), and popup record pickers (`RecordPickerFieldModel` / `TableSelectModel`).
   - Exposes `Current record` variables on table columns and clears stale selections when dependent fields change.

2. **Enum Condition Rules & Metadata Scope (`Set enum option filter`)**
   - Works on `SelectFieldModel`, `RadioGroupFieldModel`, and `CheckboxGroupFieldModel` in **Forms, SubForms, SubTables, and Table Quick Edit** (both v2 and v1).
   - **Visual Condition Rules**: Define rules such as `division = X -> allow [Center A, Center B]` (supports nested paths like `department.division` or `$root.division`).
   - **Option Metadata Match**: Backward-compatible `sourceFieldPath` + `optionPath` matching.

3. **Collection Lookup Scope (`Set lookup scope filter`)**
   - Pulls distinct `{ label, value }` options or allowed target keys dynamically from **any collection** (e.g., `departments` holding `(division, center)` pairs) filtered by fields on the current record/form.
   - For **Scalar fields** (`string`, `integer`, `number`), renders a searchable dropdown populated from the filtered collection values without altering the underlying column type.
   - For **Association fields**, filters selectable target records by matching keys from the mapping collection (`departments.center.id` where `departments.division = currentRecord.division`).
   - Reactively re-evaluates on `formValuesChange` in Forms, SubForms, and SubTables, clearing invalid selections automatically.
