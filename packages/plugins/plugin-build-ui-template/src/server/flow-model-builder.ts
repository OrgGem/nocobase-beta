// SPDX-License-Identifier: Apache-2.0

import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { uid } from '@nocobase/utils';

export const PLUGIN_NAMESPACE = 'plugin-build-ui-template';

export const BLOCKED_COLLECTION_NAMES = new Set([
  'aiBuildUiTemplateSpaces',
  'aiBuildUiTemplateRuns',
  'aiBuildGuideSpaces',
  'aiBuildGuidePages',
  'aiBuildGuideRuns',
  'aiBuildGuideRunSteps',
  'aiBuildGuideRunArtifacts',
  'aiVisualizationBuilds',
  'aiVisualizationBuildSettings',
  'flowModels',
  'flowModelTemplates',
  'flowModelTemplateUsages',
  'flowModelTreePath',
  'uiSchemas',
  'uiSchemaTemplates',
  'uiSchemaTreePath',
  'applicationPlugins',
  'migrations',
]);

const BLOCKED_COLLECTION_PREFIXES = ['aiBuildUiTemplate', 'aiBuildGuide', 'flowModel', 'uiSchema'];

const SYSTEM_FIELD_NAMES = new Set([
  'id',
  'createdAt',
  'updatedAt',
  'createdBy',
  'createdById',
  'updatedBy',
  'updatedById',
]);

const DISPLAY_FIELD_MODEL_BY_INTERFACE: Record<string, string> = {
  richText: 'DisplayHtmlFieldModel',
  number: 'DisplayNumberFieldModel',
  integer: 'DisplayNumberFieldModel',
  id: 'DisplayNumberFieldModel',
  snowflakeId: 'DisplayNumberFieldModel',
  json: 'DisplayJSONFieldModel',
  select: 'DisplayEnumFieldModel',
  multipleSelect: 'DisplayEnumFieldModel',
  radioGroup: 'DisplayEnumFieldModel',
  checkboxGroup: 'DisplayEnumFieldModel',
  collection: 'DisplayEnumFieldModel',
  tableoid: 'DisplayEnumFieldModel',
  icon: 'DisplayIconFieldModel',
  checkbox: 'DisplayCheckboxFieldModel',
  password: 'DisplayPasswordFieldModel',
  percent: 'DisplayPercentFieldModel',
  date: 'DisplayDateTimeFieldModel',
  datetimeNoTz: 'DisplayDateTimeFieldModel',
  createdAt: 'DisplayDateTimeFieldModel',
  datetime: 'DisplayDateTimeFieldModel',
  updatedAt: 'DisplayDateTimeFieldModel',
  unixTimestamp: 'DisplayDateTimeFieldModel',
  input: 'DisplayTextFieldModel',
  email: 'DisplayTextFieldModel',
  phone: 'DisplayTextFieldModel',
  uuid: 'DisplayTextFieldModel',
  textarea: 'DisplayTextFieldModel',
  nanoid: 'DisplayTextFieldModel',
  url: 'DisplayURLFieldModel',
  color: 'DisplayColorFieldModel',
  time: 'DisplayTimeFieldModel',
};

const EDITABLE_FIELD_MODEL_BY_INTERFACE: Record<string, string> = {
  json: 'JsonFieldModel',
  textarea: 'TextareaFieldModel',
  icon: 'IconFieldModel',
  radioGroup: 'RadioGroupFieldModel',
  color: 'ColorFieldModel',
  select: 'SelectFieldModel',
  multipleSelect: 'SelectFieldModel',
  checkboxGroup: 'CheckboxGroupFieldModel',
  checkbox: 'CheckboxFieldModel',
  password: 'PasswordFieldModel',
  number: 'NumberFieldModel',
  integer: 'NumberFieldModel',
  id: 'NumberFieldModel',
  snowflakeId: 'NumberFieldModel',
  percent: 'PercentFieldModel',
  datetimeNoTz: 'DateTimeNoTzFieldModel',
  date: 'DateOnlyFieldModel',
  datetime: 'DateTimeTzFieldModel',
  createdAt: 'DateTimeTzFieldModel',
  updatedAt: 'DateTimeTzFieldModel',
  unixTimestamp: 'DateTimeTzFieldModel',
  time: 'TimeFieldModel',
  collection: 'CollectionSelectorFieldModel',
  tableoid: 'CollectionSelectorFieldModel',
  richText: 'RichTextFieldModel',
  input: 'InputFieldModel',
  email: 'InputFieldModel',
  phone: 'InputFieldModel',
  uuid: 'InputFieldModel',
  url: 'InputFieldModel',
  nanoid: 'InputFieldModel',
};

const ASSOCIATION_INTERFACES = new Set(['m2o', 'o2o', 'oho', 'obo', 'm2m', 'o2m', 'mbm', 'createdBy', 'updatedBy']);
const ASSOCIATION_FIELD_TYPES = new Set(['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray']);
const WIDE_FIELD_INTERFACES = new Set(['textarea', 'richText', 'json', 'markdown', 'vditor']);
const FORM_BLOCK_USES = new Set(['CreateFormModel', 'EditFormModel', 'FormBlockModel']);
const RECORD_SCOPED_BLOCK_USES = new Set(['EditFormModel', 'DetailsBlockModel']);
const SUPPORTED_BLOCK_USES = new Set([
  'CreateFormModel',
  'EditFormModel',
  'DetailsBlockModel',
  'TableBlockModel',
  'GridCardBlockModel',
  'ListBlockModel',
  'MarkdownBlockModel',
]);

export type SupportedBlockUse =
  | 'CreateFormModel'
  | 'EditFormModel'
  | 'DetailsBlockModel'
  | 'TableBlockModel'
  | 'GridCardBlockModel'
  | 'ListBlockModel'
  | 'MarkdownBlockModel';

export interface CollectionFieldSummary {
  name: string;
  type: string;
  interfaceName?: string;
  title: string;
  isAssociation: boolean;
  isForeignKey: boolean;
  isSystem: boolean;
  target?: string;
}

export interface ResolvedCollectionInfo {
  dataSourceKey: string;
  collectionName: string;
  filterTargetKey: string;
  fields: CollectionFieldSummary[];
  fieldMap: Map<string, CollectionFieldSummary>;
}

export interface FlowModelNode {
  uid: string;
  use: string;
  props?: Record<string, unknown>;
  decoratorProps?: Record<string, unknown>;
  stepParams?: Record<string, unknown>;
  flowRegistry?: Record<string, unknown>;
  subModels?: Record<string, FlowModelNode | FlowModelNode[]>;
  sortIndex?: number;
}

export interface TemplateMetadata {
  useModel: string;
  type: 'block' | 'popup';
  dataSourceKey?: string;
  collectionName?: string;
  filterByTk?: string;
}

export interface BuiltTemplateArtifact {
  model: FlowModelNode;
  templateMeta: TemplateMetadata;
}

interface BlueprintFieldSpec {
  field: string;
  label?: string;
  placeholder?: string;
  required?: boolean;
  width?: number;
}

interface BlueprintSpec {
  blockType?: string;
  use?: string;
  title?: string;
  tabTitle?: string;
  columns?: number;
  rows?: unknown;
  fields?: unknown;
  includeDefaultActions?: boolean;
  markdown?: string;
  subModels?: unknown;
}

interface CollectionFieldLike {
  name?: string;
  type?: string;
  target?: string;
  foreignKey?: string;
  primaryKey?: boolean;
  options?: {
    title?: string;
    interface?: string;
    uiSchema?: { title?: string };
    primaryKey?: boolean;
    isForeignKey?: boolean;
    target?: string;
    foreignKey?: string;
  };
}

export interface CollectionLike {
  name: string;
  filterTargetKey?: string;
  options?: {
    hidden?: boolean;
    dataCategory?: string;
    autoGenId?: boolean;
    template?: string;
  };
  model?: {
    primaryKeyAttribute?: string;
  };
  fields?: Map<string, CollectionFieldLike> | CollectionFieldLike[];
}

interface AclLike {
  can(options: { role?: string; roles?: string[]; resource: string; action: string }): unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseTargetCollectionRef(rawTarget: unknown): { dataSourceKey: string; collectionName: string } | null {
  if (typeof rawTarget !== 'string') {
    return null;
  }
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return null;
  }
  const separatorIndex = trimmed.indexOf(':');
  if (separatorIndex > 0) {
    const dsKey = trimmed.slice(0, separatorIndex).trim() || 'main';
    const colName = trimmed.slice(separatorIndex + 1).trim();
    return colName ? { dataSourceKey: dsKey, collectionName: colName } : null;
  }
  return { dataSourceKey: 'main', collectionName: trimmed };
}

export function isBlockedCollectionName(collectionName: string): boolean {
  if (!collectionName) {
    return true;
  }
  if (BLOCKED_COLLECTION_NAMES.has(collectionName)) {
    return true;
  }
  return BLOCKED_COLLECTION_PREFIXES.some((prefix) => collectionName.startsWith(prefix));
}

export function isUsableCollection(collection: CollectionLike | undefined | null): collection is CollectionLike {
  if (!collection || !collection.name) {
    return false;
  }
  if (isBlockedCollectionName(collection.name)) {
    return false;
  }
  if (collection.options?.hidden === true) {
    return false;
  }
  if (collection.options?.dataCategory === 'system') {
    return false;
  }
  return true;
}

function getCurrentRoles(ctx: Context): string[] {
  const state = ctx.state as { currentRole?: unknown; currentRoles?: unknown } | undefined;
  const roles = new Set<string>();
  if (typeof state?.currentRole === 'string' && state.currentRole.trim()) {
    roles.add(state.currentRole.trim());
  }
  if (Array.isArray(state?.currentRoles)) {
    for (const role of state.currentRoles) {
      if (typeof role === 'string' && role.trim()) {
        roles.add(role.trim());
      }
    }
  }
  const headerRole = ctx.get?.('X-Role');
  if (typeof headerRole === 'string' && headerRole.trim()) {
    roles.add(headerRole.trim());
  }
  return Array.from(roles);
}

function lookupCollection(app: Application, dataSourceKey: string, collectionName: string): CollectionLike | undefined {
  const dsManager = (
    app as unknown as {
      dataSourceManager?: {
        get(
          key: string,
        ): { collectionManager?: { getCollection(name: string): CollectionLike | undefined } } | undefined;
      };
    }
  ).dataSourceManager;
  const fromDataSource = dsManager?.get(dataSourceKey)?.collectionManager?.getCollection(collectionName);
  if (fromDataSource) {
    return fromDataSource;
  }
  if (dataSourceKey === 'main') {
    return app.db.getCollection(collectionName) as unknown as CollectionLike | undefined;
  }
  return undefined;
}

function lookupAcl(app: Application, dataSourceKey: string): AclLike | undefined {
  const dsManager = (
    app as unknown as {
      dataSourceManager?: {
        get(key: string): { acl?: AclLike } | undefined;
      };
    }
  ).dataSourceManager;
  return dsManager?.get(dataSourceKey)?.acl ?? (app.acl as unknown as AclLike | undefined);
}

export function extractCollectionInfo(
  app: Application,
  dataSourceKey: string,
  collectionName: string,
): ResolvedCollectionInfo | null {
  const collection = lookupCollection(app, dataSourceKey, collectionName);
  if (!isUsableCollection(collection)) {
    return null;
  }

  const rawFields: CollectionFieldLike[] =
    collection.fields instanceof Map
      ? Array.from(collection.fields.values())
      : Array.isArray(collection.fields)
        ? collection.fields
        : [];

  const foreignKeys = new Set<string>();
  for (const field of rawFields) {
    const fk = field.foreignKey || field.options?.foreignKey;
    if (typeof fk === 'string' && fk.trim()) {
      foreignKeys.add(fk.trim());
    }
  }

  const fields: CollectionFieldSummary[] = [];
  const fieldMap = new Map<string, CollectionFieldSummary>();
  for (const field of rawFields) {
    const name = typeof field.name === 'string' ? field.name.trim() : '';
    if (!name) {
      continue;
    }
    const type = typeof field.type === 'string' ? field.type : 'string';
    const interfaceName = typeof field.options?.interface === 'string' ? field.options.interface.trim() : undefined;
    const title =
      (typeof field.options?.uiSchema?.title === 'string' && field.options.uiSchema.title.trim()) ||
      (typeof field.options?.title === 'string' && field.options.title.trim()) ||
      name;
    const isAssociation =
      ASSOCIATION_FIELD_TYPES.has(type) || Boolean(interfaceName && ASSOCIATION_INTERFACES.has(interfaceName));
    const isForeignKey = Boolean(field.options?.isForeignKey) || (!isAssociation && foreignKeys.has(name));
    const isSystem = SYSTEM_FIELD_NAMES.has(name);
    const target = field.target || field.options?.target;

    const summary: CollectionFieldSummary = {
      name,
      type,
      interfaceName,
      title,
      isAssociation,
      isForeignKey,
      isSystem,
      target: typeof target === 'string' ? target : undefined,
    };
    fields.push(summary);
    fieldMap.set(name, summary);
  }

  const filterTargetKey =
    (typeof collection.filterTargetKey === 'string' && collection.filterTargetKey.trim()) ||
    (typeof collection.model?.primaryKeyAttribute === 'string' && collection.model.primaryKeyAttribute.trim()) ||
    'id';

  return {
    dataSourceKey,
    collectionName: collection.name,
    filterTargetKey,
    fields,
    fieldMap,
  };
}

export function assertTargetCollectionAccess(ctx: Context, rawTarget: unknown): ResolvedCollectionInfo | null {
  const parsed = parseTargetCollectionRef(rawTarget);
  if (!parsed) {
    return null;
  }

  const app = ctx.app as Application;
  if (isBlockedCollectionName(parsed.collectionName)) {
    return ctx.throw(
      400,
      ctx.t('Collection "{{collection}}" is an internal system collection and cannot be bound to a UI template', {
        ns: PLUGIN_NAMESPACE,
        collection: parsed.collectionName,
      }),
    );
  }

  const info = extractCollectionInfo(app, parsed.dataSourceKey, parsed.collectionName);
  if (!info) {
    return ctx.throw(
      400,
      ctx.t('Collection "{{collection}}" is unavailable or cannot be used for UI templates', {
        ns: PLUGIN_NAMESPACE,
        collection: parsed.collectionName,
      }),
    );
  }

  const roles = getCurrentRoles(ctx);
  if (roles.includes('root')) {
    return info;
  }

  const acl = lookupAcl(app, parsed.dataSourceKey);
  if (acl) {
    const readableActions = ['list', 'get', 'view'];
    const canRead =
      roles.length > 0 &&
      readableActions.some((action) => Boolean(acl.can({ roles, resource: parsed.collectionName, action })));
    if (!canRead) {
      return ctx.throw(
        403,
        ctx.t('You do not have permission to read collection "{{collection}}"', {
          ns: PLUGIN_NAMESPACE,
          collection: parsed.collectionName,
        }),
      );
    }
  }

  return info;
}

export function resolveFieldModelUse(
  field: CollectionFieldSummary,
  scope: 'display' | 'editable',
  app?: Application,
): string {
  const iface = field.interfaceName || '';
  if (iface === 'attachment') {
    return scope === 'editable' ? 'UploadFieldModel' : 'DisplayPreviewFieldModel';
  }
  if (field.isAssociation) {
    if (field.target && app) {
      const targetCol = lookupCollection(app, 'main', field.target);
      if (targetCol?.options?.template === 'file') {
        return scope === 'editable' ? 'UploadFieldModel' : 'DisplayPreviewFieldModel';
      }
    }
    return scope === 'editable' ? 'RecordSelectFieldModel' : 'DisplayTextFieldModel';
  }

  if (iface) {
    const mapped =
      scope === 'editable' ? EDITABLE_FIELD_MODEL_BY_INTERFACE[iface] : DISPLAY_FIELD_MODEL_BY_INTERFACE[iface];
    if (mapped) {
      return mapped;
    }
  }

  switch (field.type) {
    case 'integer':
    case 'bigInt':
    case 'float':
    case 'double':
    case 'decimal':
      return scope === 'editable' ? 'NumberFieldModel' : 'DisplayNumberFieldModel';
    case 'boolean':
      return scope === 'editable' ? 'CheckboxFieldModel' : 'DisplayCheckboxFieldModel';
    case 'date':
    case 'dateonly':
      return scope === 'editable' ? 'DateTimeTzFieldModel' : 'DisplayDateTimeFieldModel';
    case 'json':
    case 'jsonb':
      return scope === 'editable' ? 'JsonFieldModel' : 'DisplayJSONFieldModel';
    case 'text':
      return scope === 'editable' ? 'TextareaFieldModel' : 'DisplayTextFieldModel';
    default:
      return scope === 'editable' ? 'InputFieldModel' : 'DisplayTextFieldModel';
  }
}

export function buildDefaultSystemPrompt(): string {
  return [
    'You are a NocoBase v2 UI template architect.',
    'Return ONLY one valid JSON object (no markdown fences, no commentary) matching this blueprint schema:',
    '{',
    '  "blockType": "CreateFormModel" | "EditFormModel" | "DetailsBlockModel" | "TableBlockModel" | "GridCardBlockModel" | "ListBlockModel" | "MarkdownBlockModel",',
    '  "title": "Optional block title",',
    '  "tabTitle": "Optional popup tab title when generating a Popup template",',
    '  "columns": 1 | 2 | 3,',
    '  "rows": [["fieldA", "fieldB"], ["wideFieldC"]],',
    '  "fields": [{ "field": "fieldA", "required": true, "placeholder": "..." }],',
    '  "includeDefaultActions": true,',
    '  "markdown": "Used only when blockType is MarkdownBlockModel or no collection is bound"',
    '}',
    'Rules:',
    '- Use ONLY exact field names from the provided collection fields list.',
    '- Choose blockType to match the user request: CreateFormModel for new-record forms, EditFormModel for edit forms, DetailsBlockModel for read-only detail views, TableBlockModel for tables/lists of rows, GridCardBlockModel for card grids, MarkdownBlockModel when no collection is provided.',
    '- Group related fields logically into rows (1 to 3 fields per row; place long text / richText / json fields on their own full-width row).',
  ].join('\n');
}

function inferBlockUseFromRequirements(
  requestedUse: string | undefined,
  requirements: string,
  hasCollection: boolean,
): SupportedBlockUse {
  if (!hasCollection) {
    return 'MarkdownBlockModel';
  }
  if (requestedUse && SUPPORTED_BLOCK_USES.has(requestedUse) && requestedUse !== 'MarkdownBlockModel') {
    return requestedUse as SupportedBlockUse;
  }
  const lower = `${requestedUse || ''} ${requirements}`.toLowerCase();
  if (/\b(table|list\s+table|danh\s+sách|bảng)\b/.test(lower)) {
    return 'TableBlockModel';
  }
  if (/\b(card|grid\s*card|kpi|thẻ)\b/.test(lower)) {
    return 'GridCardBlockModel';
  }
  if (/\b(detail|details|view|read[-\s]?only|chi\s+tiết|xem)\b/.test(lower)) {
    return 'DetailsBlockModel';
  }
  if (/\b(edit|update|chỉnh\s+sửa|cập\s+nhật)\b/.test(lower)) {
    return 'EditFormModel';
  }
  if (/\b(form|create|add|submit|feedback|contact|biểu\s+mẫu|tạo\s+mới|thêm)\b/.test(lower)) {
    return 'CreateFormModel';
  }
  return 'DetailsBlockModel';
}

function selectBusinessFields(collection: ResolvedCollectionInfo, editable: boolean): CollectionFieldSummary[] {
  const preferred = collection.fields.filter(
    (field) => !field.isForeignKey && !field.isSystem && (!editable || field.type !== 'hasMany'),
  );
  if (preferred.length > 0) {
    return preferred.slice(0, 12);
  }
  return collection.fields.filter((field) => !field.isForeignKey).slice(0, 12);
}

function buildGridLayout(rowGroups: string[][]): {
  rows: Record<string, string[][]>;
  sizes: Record<string, number[]>;
  rowOrder: string[];
} {
  const rows: Record<string, string[][]> = {};
  const sizes: Record<string, number[]> = {};
  const rowOrder: string[] = [];

  for (const group of rowGroups) {
    const validUids = group.filter(Boolean);
    if (validUids.length === 0) {
      continue;
    }
    const rowId = uid();
    rowOrder.push(rowId);
    rows[rowId] = validUids.map((itemUid) => [itemUid]);
    const count = validUids.length;
    if (count === 1) {
      sizes[rowId] = [24];
    } else if (count === 2) {
      sizes[rowId] = [12, 12];
    } else if (count === 3) {
      sizes[rowId] = [8, 8, 8];
    } else {
      const base = Math.floor(24 / count);
      const remainder = 24 - base * count;
      sizes[rowId] = validUids.map((_, index) => (index === 0 ? base + remainder : base));
    }
  }

  return { rows, sizes, rowOrder };
}

function parseBlueprintFieldSpecs(
  rawFields: unknown,
  rawRows: unknown,
): {
  specsByField: Map<string, BlueprintFieldSpec>;
  orderedFields: string[];
  explicitRows: string[][];
} {
  const specsByField = new Map<string, BlueprintFieldSpec>();
  const orderedFields: string[] = [];

  const registerName = (name: string, extra?: Partial<BlueprintFieldSpec>) => {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    const existing = specsByField.get(trimmed);
    if (!existing) {
      orderedFields.push(trimmed);
      specsByField.set(trimmed, { field: trimmed, ...extra });
    } else if (extra) {
      specsByField.set(trimmed, { ...existing, ...extra });
    }
  };

  if (Array.isArray(rawFields)) {
    for (const entry of rawFields) {
      if (typeof entry === 'string') {
        registerName(entry);
      } else if (isRecord(entry) && typeof entry.field === 'string') {
        registerName(entry.field, {
          label: typeof entry.label === 'string' ? entry.label.trim() || undefined : undefined,
          placeholder: typeof entry.placeholder === 'string' ? entry.placeholder.trim() || undefined : undefined,
          required: typeof entry.required === 'boolean' ? entry.required : undefined,
          width: typeof entry.width === 'number' && Number.isFinite(entry.width) ? entry.width : undefined,
        });
      }
    }
  }

  const explicitRows: string[][] = [];
  if (Array.isArray(rawRows)) {
    for (const row of rawRows) {
      if (!Array.isArray(row)) {
        continue;
      }
      const names: string[] = [];
      for (const cell of row) {
        if (typeof cell === 'string' && cell.trim()) {
          registerName(cell);
          names.push(cell.trim());
        } else if (isRecord(cell) && typeof cell.field === 'string' && cell.field.trim()) {
          registerName(cell.field);
          names.push(cell.field.trim());
        }
      }
      if (names.length > 0) {
        explicitRows.push(names);
      }
    }
  }

  return { specsByField, orderedFields, explicitRows };
}

function buildFieldWrapperNode(options: {
  wrapperUse: 'FormItemModel' | 'DetailsItemModel' | 'TableColumnModel';
  scope: 'display' | 'editable';
  collection: ResolvedCollectionInfo;
  field: CollectionFieldSummary;
  spec?: BlueprintFieldSpec;
  app?: Application;
}): FlowModelNode {
  const wrapperUid = uid();
  const innerUid = uid();
  const fieldUse = resolveFieldModelUse(options.field, options.scope, options.app);
  const initPayload = {
    dataSourceKey: options.collection.dataSourceKey,
    collectionName: options.collection.collectionName,
    fieldPath: options.field.name,
  };

  const wrapperProps: Record<string, unknown> = {};
  const fieldProps: Record<string, unknown> = {};
  const wrapperStepParams: Record<string, unknown> = {
    fieldSettings: { init: initPayload },
  };

  if (options.spec?.label) {
    if (options.wrapperUse === 'TableColumnModel') {
      wrapperStepParams.tableColumnSettings = { title: { title: options.spec.label } };
    } else {
      wrapperProps.label = options.spec.label;
    }
  }
  if (options.spec?.width && options.wrapperUse === 'TableColumnModel') {
    wrapperProps.width = options.spec.width;
  }
  if (options.scope === 'editable') {
    if (options.spec?.placeholder) {
      fieldProps.placeholder = options.spec.placeholder;
    }
    if (options.spec?.required === true) {
      wrapperProps.required = true;
    }
  }

  return {
    uid: wrapperUid,
    use: options.wrapperUse,
    props: wrapperProps,
    stepParams: wrapperStepParams,
    subModels: {
      field: {
        uid: innerUid,
        use: fieldUse,
        props: fieldProps,
        stepParams: {
          fieldSettings: { init: { ...initPayload } },
        },
      },
    },
  };
}

function buildDefaultActionsForBlock(
  blockUse: SupportedBlockUse,
  resourceInit: Record<string, unknown>,
): FlowModelNode[] {
  if (FORM_BLOCK_USES.has(blockUse)) {
    return [
      {
        uid: uid(),
        use: 'FormSubmitActionModel',
        props: {
          title: '{{t("Submit")}}',
          type: 'primary',
          htmlType: 'submit',
        },
        stepParams: {
          buttonSettings: {
            general: {
              title: '{{t("Submit")}}',
              type: 'primary',
            },
          },
          submitSettings: {
            confirm: {
              enable: false,
              title: '{{t("Submit record")}}',
              content: '{{t("Are you sure you want to save it?")}}',
            },
          },
        },
      },
    ];
  }

  if (blockUse === 'TableBlockModel') {
    return [
      {
        uid: uid(),
        use: 'FilterActionModel',
        props: {
          title: '{{t("Filter")}}',
          icon: 'FilterOutlined',
        },
        stepParams: {
          buttonSettings: {
            general: {
              title: '{{t("Filter")}}',
              icon: 'FilterOutlined',
            },
          },
        },
      },
      {
        uid: uid(),
        use: 'RefreshActionModel',
        props: {
          title: '{{t("Refresh")}}',
          icon: 'ReloadOutlined',
        },
        stepParams: {
          buttonSettings: {
            general: {
              title: '{{t("Refresh")}}',
              icon: 'ReloadOutlined',
            },
          },
        },
      },
      ...(resourceInit.collectionName
        ? [
            {
              uid: uid(),
              use: 'AddNewActionModel',
              props: {
                type: 'primary',
                title: '{{t("Add new")}}',
                icon: 'PlusOutlined',
              },
              stepParams: {
                buttonSettings: {
                  general: {
                    type: 'primary',
                    title: '{{t("Add new")}}',
                    icon: 'PlusOutlined',
                  },
                },
                popupSettings: {
                  openView: {
                    mode: 'drawer',
                    size: 'medium',
                    pageModelClass: 'ChildPageModel',
                    dataSourceKey: resourceInit.dataSourceKey,
                    collectionName: resourceInit.collectionName,
                  },
                },
              },
            },
          ]
        : []),
    ];
  }

  return [];
}

function hasValidSubModelStructure(raw: Record<string, unknown>): boolean {
  if (!isRecord(raw.subModels)) {
    return false;
  }
  const use = typeof raw.use === 'string' ? raw.use : '';
  if (use === 'ChildPageModel') {
    return Array.isArray(raw.subModels.tabs) && raw.subModels.tabs.length > 0;
  }
  if (use === 'TableBlockModel') {
    return (
      Array.isArray(raw.subModels.columns) &&
      raw.subModels.columns.some(
        (col) => isRecord(col) && (col.use === 'TableColumnModel' || col.use === 'TableActionsColumnModel'),
      )
    );
  }
  if (FORM_BLOCK_USES.has(use) || use === 'DetailsBlockModel') {
    const grid = raw.subModels.grid;
    if (!isRecord(grid) || !isRecord(grid.subModels) || !Array.isArray(grid.subModels.items)) {
      return false;
    }
    const expectedWrapper = FORM_BLOCK_USES.has(use) ? 'FormItemModel' : 'DetailsItemModel';
    return (
      grid.subModels.items.length > 0 &&
      grid.subModels.items.every((item) => isRecord(item) && item.use === expectedWrapper && isRecord(item.subModels))
    );
  }
  return false;
}

function sanitizeCustomFlowModelTree(
  rawNode: Record<string, unknown>,
  collection: ResolvedCollectionInfo | null,
  templateType: 'block' | 'popup',
): FlowModelNode {
  const uidMap = new Map<string, string>();

  const collectAndAssignUids = (node: Record<string, unknown>): FlowModelNode => {
    const rawUid = typeof node.uid === 'string' && node.uid.trim() ? node.uid.trim() : undefined;
    const nextUid = uid();
    if (rawUid) {
      uidMap.set(rawUid, nextUid);
    }

    let nextUse = typeof node.use === 'string' && node.use.trim() ? node.use.trim() : 'DetailsBlockModel';
    if (nextUse === 'ReferenceFormGridModel') {
      nextUse = 'FormGridModel';
    }

    const sanitized: FlowModelNode = {
      uid: nextUid,
      use: nextUse,
    };

    if (isRecord(node.props)) {
      sanitized.props = structuredClone(node.props);
    }
    if (isRecord(node.decoratorProps)) {
      sanitized.decoratorProps = structuredClone(node.decoratorProps);
    }
    if (isRecord(node.stepParams)) {
      sanitized.stepParams = structuredClone(node.stepParams);
    }
    if (isRecord(node.flowRegistry)) {
      sanitized.flowRegistry = structuredClone(node.flowRegistry);
    }

    if (isRecord(node.subModels)) {
      const nextSubs: Record<string, FlowModelNode | FlowModelNode[]> = {};
      for (const [subKey, subVal] of Object.entries(node.subModels)) {
        if (Array.isArray(subVal)) {
          nextSubs[subKey] = subVal.filter(isRecord).map((child) => {
            const converted = collectAndAssignUids(child);
            if (nextUse === 'DetailsBlockModel' && subKey === 'grid' && converted.use === 'FormGridModel') {
              converted.use = 'DetailsGridModel';
            }
            return converted;
          });
        } else if (isRecord(subVal)) {
          const converted = collectAndAssignUids(subVal);
          if (nextUse === 'DetailsBlockModel' && subKey === 'grid' && converted.use === 'FormGridModel') {
            converted.use = 'DetailsGridModel';
          }
          nextSubs[subKey] = converted;
        }
      }
      if (Object.keys(nextSubs).length > 0) {
        sanitized.subModels = nextSubs;
      }
    }

    return sanitized;
  };

  const replaceGridLayoutUids = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return uidMap.get(value) ?? value;
    }
    if (Array.isArray(value)) {
      return value.map(replaceGridLayoutUids);
    }
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        out[key] = replaceGridLayoutUids(item);
      }
      return out;
    }
    return value;
  };

  const ensureGridAndResource = (node: FlowModelNode, inRecordPopup: boolean) => {
    if (collection && SUPPORTED_BLOCK_USES.has(node.use) && node.use !== 'MarkdownBlockModel') {
      const stepParams = isRecord(node.stepParams) ? node.stepParams : {};
      const resourceSettings = isRecord(stepParams.resourceSettings) ? stepParams.resourceSettings : {};
      const existingInit = isRecord(resourceSettings.init) ? resourceSettings.init : {};
      const nextInit: Record<string, unknown> = {
        ...existingInit,
        dataSourceKey: collection.dataSourceKey,
        collectionName: collection.collectionName,
      };
      if (inRecordPopup && RECORD_SCOPED_BLOCK_USES.has(node.use) && !nextInit.filterByTk) {
        nextInit.filterByTk = '{{ctx.view.inputArgs.filterByTk}}';
      }
      node.stepParams = {
        ...stepParams,
        resourceSettings: {
          ...resourceSettings,
          init: nextInit,
        },
      };
    }

    if (
      (node.use === 'FormGridModel' || node.use === 'DetailsGridModel' || node.use === 'BlockGridModel') &&
      node.subModels &&
      Array.isArray(node.subModels.items)
    ) {
      const itemUids = node.subModels.items.map((item) => item.uid);
      const stepParams = isRecord(node.stepParams) ? node.stepParams : {};
      const gridSettings = isRecord(stepParams.gridSettings) ? stepParams.gridSettings : {};
      const existingGrid = isRecord(gridSettings.grid)
        ? (replaceGridLayoutUids(gridSettings.grid) as Record<string, unknown>)
        : null;
      const layout =
        existingGrid && isRecord(existingGrid.rows) && Object.keys(existingGrid.rows).length > 0
          ? existingGrid
          : buildGridLayout(itemUids.map((id) => [id]));
      node.props = { ...(node.props || {}), ...layout };
      node.stepParams = {
        ...stepParams,
        gridSettings: {
          ...gridSettings,
          grid: layout,
        },
      };
    }

    if (node.subModels) {
      for (const subVal of Object.values(node.subModels)) {
        const list = Array.isArray(subVal) ? subVal : [subVal];
        for (const child of list) {
          ensureGridAndResource(child, inRecordPopup);
        }
      }
    }
  };

  const root = collectAndAssignUids(rawNode);
  ensureGridAndResource(root, templateType === 'popup');
  return root;
}

function wrapBlockInPopupPage(block: FlowModelNode, pageTitle?: string, tabTitle?: string): FlowModelNode {
  const pageUid = uid();
  const tabUid = uid();
  const gridUid = uid();
  const resolvedTabTitle = tabTitle || pageTitle || '{{t("Details")}}';
  const gridLayout = buildGridLayout([[block.uid]]);

  return {
    uid: pageUid,
    use: 'ChildPageModel',
    props: {
      ...(pageTitle ? { title: pageTitle } : {}),
      displayTitle: Boolean(pageTitle),
      enableTabs: false,
    },
    stepParams: {
      pageSettings: {
        general: {
          ...(pageTitle ? { title: pageTitle } : {}),
          displayTitle: Boolean(pageTitle),
          enableTabs: false,
        },
      },
    },
    subModels: {
      tabs: [
        {
          uid: tabUid,
          use: 'ChildPageTabModel',
          props: {
            title: resolvedTabTitle,
          },
          stepParams: {
            pageTabSettings: {
              tab: {
                title: resolvedTabTitle,
              },
            },
          },
          subModels: {
            grid: {
              uid: gridUid,
              use: 'BlockGridModel',
              props: { ...gridLayout },
              stepParams: {
                gridSettings: {
                  grid: gridLayout,
                },
              },
              subModels: {
                items: [block],
              },
            },
          },
        },
      ],
    },
  };
}

function derivePopupActionUse(blockUse: string): { useModel: string; needsRecordFilter: boolean } {
  if (blockUse === 'CreateFormModel') {
    return { useModel: 'AddNewActionModel', needsRecordFilter: false };
  }
  if (blockUse === 'EditFormModel') {
    return { useModel: 'EditActionModel', needsRecordFilter: true };
  }
  if (blockUse === 'DetailsBlockModel') {
    return { useModel: 'ViewActionModel', needsRecordFilter: true };
  }
  return { useModel: 'PopupCollectionActionModel', needsRecordFilter: false };
}

export function buildTemplateArtifact(options: {
  parsedOutput: unknown;
  templateType: 'block' | 'popup';
  spaceTitle?: string;
  promptRequirements?: string;
  collection: ResolvedCollectionInfo | null;
  app?: Application;
}): BuiltTemplateArtifact {
  const { parsedOutput, templateType, spaceTitle, promptRequirements = '', collection, app } = options;
  const rawObject = isRecord(parsedOutput) ? parsedOutput : {};

  if (hasValidSubModelStructure(rawObject)) {
    const sanitized = sanitizeCustomFlowModelTree(rawObject, collection, templateType);
    if (templateType === 'popup') {
      const popupRoot =
        sanitized.use === 'ChildPageModel' ? sanitized : wrapBlockInPopupPage(sanitized, spaceTitle, spaceTitle);
      const innerUse = sanitized.use === 'ChildPageModel' ? 'DetailsBlockModel' : sanitized.use;
      const popupScene = derivePopupActionUse(innerUse);
      return {
        model: popupRoot,
        templateMeta: {
          useModel: popupScene.useModel,
          type: 'popup',
          dataSourceKey: collection?.dataSourceKey,
          collectionName: collection?.collectionName,
          filterByTk:
            popupScene.needsRecordFilter && collection ? `{{ ctx.record.${collection.filterTargetKey} }}` : undefined,
        },
      };
    }

    return {
      model: sanitized,
      templateMeta: {
        useModel: sanitized.use,
        type: 'block',
        dataSourceKey: collection?.dataSourceKey,
        collectionName: collection?.collectionName,
      },
    };
  }

  const blueprint = rawObject as BlueprintSpec;
  const blockUse = inferBlockUseFromRequirements(
    typeof blueprint.blockType === 'string'
      ? blueprint.blockType
      : typeof blueprint.use === 'string'
        ? blueprint.use
        : undefined,
    promptRequirements,
    Boolean(collection),
  );

  const blockTitle =
    (typeof blueprint.title === 'string' && blueprint.title.trim()) || (spaceTitle && spaceTitle.trim()) || undefined;

  let blockNode: FlowModelNode;

  if (!collection || blockUse === 'MarkdownBlockModel') {
    const content =
      (typeof blueprint.markdown === 'string' && blueprint.markdown.trim()) ||
      `### ${blockTitle || 'UI Template'}\n\n${promptRequirements || ''}`.trim();
    blockNode = {
      uid: uid(),
      use: 'MarkdownBlockModel',
      props: {
        content,
      },
      decoratorProps: blockTitle ? { title: blockTitle } : {},
      stepParams: {
        ...(blockTitle ? { cardSettings: { titleDescription: { title: blockTitle } } } : {}),
        markdownBlockSettings: {
          editMarkdown: {
            content,
          },
        },
      },
    };
  } else {
    const editable = FORM_BLOCK_USES.has(blockUse);
    const scope: 'display' | 'editable' = editable ? 'editable' : 'display';
    const { specsByField, orderedFields, explicitRows } = parseBlueprintFieldSpecs(blueprint.fields, blueprint.rows);

    const selectedFields: CollectionFieldSummary[] = [];
    for (const name of orderedFields) {
      const matched = collection.fieldMap.get(name);
      if (matched && !selectedFields.some((item) => item.name === matched.name)) {
        selectedFields.push(matched);
      }
    }
    if (selectedFields.length === 0) {
      selectedFields.push(...selectBusinessFields(collection, editable));
    }

    const isRecordPopupBlock = templateType === 'popup' && RECORD_SCOPED_BLOCK_USES.has(blockUse);
    const resourceInit: Record<string, unknown> = {
      dataSourceKey: collection.dataSourceKey,
      collectionName: collection.collectionName,
      ...(isRecordPopupBlock ? { filterByTk: '{{ctx.view.inputArgs.filterByTk}}' } : {}),
    };

    const actions =
      blueprint.includeDefaultActions === false ? [] : buildDefaultActionsForBlock(blockUse, resourceInit);

    if (blockUse === 'TableBlockModel') {
      const columnNodes = selectedFields.map((field) =>
        buildFieldWrapperNode({
          wrapperUse: 'TableColumnModel',
          scope: 'display',
          collection,
          field,
          spec: specsByField.get(field.name),
          app,
        }),
      );
      blockNode = {
        uid: uid(),
        use: 'TableBlockModel',
        props: {},
        decoratorProps: blockTitle ? { title: blockTitle } : {},
        stepParams: {
          resourceSettings: { init: resourceInit },
          ...(blockTitle ? { cardSettings: { titleDescription: { title: blockTitle } } } : {}),
        },
        subModels: {
          columns: columnNodes,
          ...(actions.length > 0 ? { actions } : {}),
        },
      };
    } else {
      const wrapperUse = editable ? 'FormItemModel' : 'DetailsItemModel';
      const itemByField = new Map<string, FlowModelNode>();
      const itemNodes: FlowModelNode[] = [];

      for (const field of selectedFields) {
        const wrapper = buildFieldWrapperNode({
          wrapperUse,
          scope,
          collection,
          field,
          spec: specsByField.get(field.name),
          app,
        });
        itemByField.set(field.name, wrapper);
        itemNodes.push(wrapper);
      }

      const requestedCols =
        typeof blueprint.columns === 'number' && blueprint.columns >= 1 && blueprint.columns <= 3
          ? Math.floor(blueprint.columns)
          : 2;

      const rowUidGroups: string[][] = [];
      const placedFieldNames = new Set<string>();

      for (const rowNames of explicitRows) {
        const rowUids: string[] = [];
        for (const name of rowNames) {
          const item = itemByField.get(name);
          if (item && !placedFieldNames.has(name)) {
            placedFieldNames.add(name);
            rowUids.push(item.uid);
          }
        }
        if (rowUids.length > 0) {
          rowUidGroups.push(rowUids);
        }
      }

      let currentRow: string[] = [];
      for (const field of selectedFields) {
        if (placedFieldNames.has(field.name)) {
          continue;
        }
        const item = itemByField.get(field.name);
        if (!item) {
          continue;
        }
        const isWide =
          Boolean(field.interfaceName && WIDE_FIELD_INTERFACES.has(field.interfaceName)) || field.type === 'text';
        if (isWide) {
          if (currentRow.length > 0) {
            rowUidGroups.push(currentRow);
            currentRow = [];
          }
          rowUidGroups.push([item.uid]);
          continue;
        }
        currentRow.push(item.uid);
        if (currentRow.length >= requestedCols) {
          rowUidGroups.push(currentRow);
          currentRow = [];
        }
      }
      if (currentRow.length > 0) {
        rowUidGroups.push(currentRow);
      }

      const gridLayout = buildGridLayout(rowUidGroups);
      const gridNode: FlowModelNode = {
        uid: uid(),
        use: editable ? 'FormGridModel' : 'DetailsGridModel',
        props: { ...gridLayout },
        stepParams: {
          gridSettings: {
            grid: gridLayout,
          },
        },
        subModels: {
          items: itemNodes,
        },
      };

      if (blockUse === 'GridCardBlockModel' || blockUse === 'ListBlockModel') {
        const itemWrapperUse = blockUse === 'GridCardBlockModel' ? 'GridCardItemModel' : 'ListItemModel';
        blockNode = {
          uid: uid(),
          use: blockUse,
          props: {},
          decoratorProps: blockTitle ? { title: blockTitle } : {},
          stepParams: {
            resourceSettings: { init: resourceInit },
            ...(blockTitle ? { cardSettings: { titleDescription: { title: blockTitle } } } : {}),
          },
          subModels: {
            item: {
              uid: uid(),
              use: itemWrapperUse,
              subModels: {
                grid: gridNode,
              },
            },
          },
        };
      } else {
        blockNode = {
          uid: uid(),
          use: blockUse,
          props: {},
          decoratorProps: blockTitle ? { title: blockTitle } : {},
          stepParams: {
            resourceSettings: { init: resourceInit },
            ...(blockTitle ? { cardSettings: { titleDescription: { title: blockTitle } } } : {}),
          },
          subModels: {
            grid: gridNode,
            ...(actions.length > 0 ? { actions } : {}),
          },
        };
      }
    }
  }

  if (templateType === 'popup') {
    const tabTitle = (typeof blueprint.tabTitle === 'string' && blueprint.tabTitle.trim()) || blockTitle;
    const popupRoot = wrapBlockInPopupPage(blockNode, blockTitle, tabTitle);
    const popupScene = derivePopupActionUse(blockNode.use);
    return {
      model: popupRoot,
      templateMeta: {
        useModel: popupScene.useModel,
        type: 'popup',
        dataSourceKey: collection?.dataSourceKey,
        collectionName: collection?.collectionName,
        filterByTk:
          popupScene.needsRecordFilter && collection ? `{{ ctx.record.${collection.filterTargetKey} }}` : undefined,
      },
    };
  }

  return {
    model: blockNode,
    templateMeta: {
      useModel: blockNode.use,
      type: 'block',
      dataSourceKey: collection?.dataSourceKey,
      collectionName: collection?.collectionName,
    },
  };
}
