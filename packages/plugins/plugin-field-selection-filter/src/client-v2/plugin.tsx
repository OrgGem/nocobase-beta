// SPDX-License-Identifier: Apache-2.0

import {
  CascadeSelectFieldModel,
  CascadeSelectListFieldModel,
  CheckboxGroupFieldModel,
  FormItemModel,
  Plugin,
  QuickEditFormModel,
  RadioGroupFieldModel,
  RecordPickerFieldModel,
  RecordSelectFieldModel,
  SelectFieldModel,
  SubTableColumnModel,
  TableColumnModel,
  TableSelectModel,
} from '@nocobase/client-v2';
import { defineAction, FlowEngine, FlowModel } from '@nocobase/flow-engine';
import React from 'react';
import {
  cloneFilterParams,
  cloneLookupScopeParams,
  cloneOptionScopeParams,
  collectOptionAndLookupDependencyPaths,
  EMPTY_FILTER,
  evaluateLookupScope,
  FIELD_DATA_SCOPE_FLOW_KEY,
  FIELD_DATA_SCOPE_STEP_KEY,
  FIELD_LOOKUP_SCOPE_FLOW_KEY,
  FIELD_LOOKUP_SCOPE_STEP_KEY,
  FIELD_OPTION_SCOPE_FLOW_KEY,
  FIELD_OPTION_SCOPE_STEP_KEY,
  filterOptionsByOptionScope,
  FORM_ITEM_FLOW_KEY,
  isLookupScopeConfigured,
  isOptionScopeConfigured,
  normalizeCompareKey,
  readScopedPath,
  TABLE_COLUMN_FLOW_KEY,
  valueExistsInAllowedList,
  valueExistsInOptions,
} from '../shared/scopeEngine';
import type {
  FieldSelectionFilterParams,
  FieldSelectionLookupScopeParams,
  FieldSelectionOptionScopeParams,
  JsonValue,
  LookupListRequest,
  LookupRequester,
  RuntimeScopeData,
} from '../shared/types';
import {
  CollectionFieldInfo,
  CollectionInfo,
  CollectionNameSelectInput,
  DataScopeFilterInput,
  LookupConditionsInput,
  OptionRulesInput,
  TargetCollectionFieldInput,
} from './components/ScopeConfigInputs';
import { tExpr } from './locale';

type CollectionFieldLike = CollectionFieldInfo & {
  type?: string;
  targetKey?: string;
  dataSourceKey?: string;
};

type FieldModelLike = FlowModel & {
  collectionField?: CollectionFieldLike;
  resource?: {
    addFilterGroup?: (key: string, filter: Record<string, unknown>) => void;
    removeFilterGroup?: (key: string) => void;
    refresh?: () => Promise<unknown>;
  };
  setDataSource?: (data: unknown[]) => void;
  change?: (value?: unknown) => void;
  selectedRows?: { value?: unknown };
};

type ContainerModelLike = FlowModel & {
  associationPathName?: string;
  collectionField?: CollectionFieldLike;
  subModels?: {
    field?: FieldModelLike;
    fields?: FieldModelLike | FieldModelLike[];
  };
  setSubModel?: (subKey: string, options: Record<string, unknown>) => FlowModel;
};

type ApiClientLike = {
  request: (config: {
    url: string;
    method?: string;
    params?: Record<string, unknown>;
    headers?: Record<string, string>;
  }) => Promise<{ data?: { data?: unknown[] } }>;
};

type EmitterLike = {
  on?: (event: string, fn: (payload?: unknown) => void) => void;
  off?: (event: string, fn: (payload?: unknown) => void) => void;
};

type FlowRuntimeContextLike<TModel = FlowModel> = {
  model: TModel;
  app?: {
    apiClient?: ApiClientLike;
  };
  api?: ApiClientLike;
  engine?: {
    getModel?: (uid: string, useCache?: boolean) => FlowModel | undefined;
    emitter?: EmitterLike;
  };
  inputArgs?: Record<string, unknown>;
  item?: { value?: unknown; parentItem?: { value?: unknown } };
  record?: unknown;
  runAction?: (key: string, params?: unknown) => Promise<unknown>;
  view?: {
    inputArgs?: Record<string, unknown>;
  };
};

type ReactiveBindingState = {
  depsKey: string;
  snapshot: string;
  dispose: () => void;
};

const SUB_TABLE_COLUMN_FLOW_KEY = 'fieldSelectionFilterSubTableSettings';
const RECORD_PICKER_FLOW_KEY = 'fieldSelectionFilterPickerSettings';
const LOOKUP_FILTER_GROUP_KEY = '__plugin_field_selection_lookup__';

const ASSOCIATION_INTERFACES = [
  'obo',
  'oho',
  'o2o',
  'o2m',
  'm2m',
  'm2o',
  'linkTo',
  'snapshot',
  'createdBy',
  'updatedBy',
  'mbm',
];
const ENUM_SELECTION_INTERFACES = ['select', 'multipleSelect', 'radioGroup', 'checkboxGroup'];
const SCALAR_LOOKUP_INTERFACES = [
  'input',
  'textarea',
  'integer',
  'bigInt',
  'number',
  'percent',
  'email',
  'phone',
  'url',
  'nanoid',
  'uuid',
];
const SCALAR_EDITOR_USES = ['InputFieldModel', 'TextareaFieldModel', 'NumberFieldModel', 'PercentFieldModel'];

const originalOptionCache = new WeakMap<FlowModel, Array<Record<string, JsonValue>>>();
const originalEditorUseCache = new WeakMap<FlowModel, string>();
const reactiveBindingsCache = new WeakMap<FlowModel, Map<string, ReactiveBindingState>>();
const dropdownRefreshHookCache = new WeakSet<FlowModel>();

function getNestedFieldModel(model?: FlowModel): FieldModelLike | undefined {
  const field = (model as ContainerModelLike | undefined)?.subModels?.field;
  return field instanceof FlowModel ? (field as FieldModelLike) : undefined;
}

function getFirstSubModel(
  model: ContainerModelLike | undefined,
  subModelKey: 'field' | 'fields',
): FieldModelLike | undefined {
  const subModelValue = model?.subModels?.[subModelKey];
  const subModel = Array.isArray(subModelValue) ? subModelValue[0] : subModelValue;
  return subModel instanceof FlowModel ? (subModel as FieldModelLike) : undefined;
}

function getCollectionField(model?: FlowModel): CollectionFieldLike | undefined {
  const container = model as ContainerModelLike | undefined;
  const fieldModel = getNestedFieldModel(model);
  const parentModel = model?.parent as ContainerModelLike | undefined;
  return (
    (container?.context?.collectionField as CollectionFieldLike | undefined) ||
    container?.collectionField ||
    (fieldModel?.context?.collectionField as CollectionFieldLike | undefined) ||
    fieldModel?.collectionField ||
    (parentModel?.context?.collectionField as CollectionFieldLike | undefined) ||
    parentModel?.collectionField
  );
}

function getTargetCollectionName(collectionField?: CollectionFieldLike): string | undefined {
  const target = collectionField?.target || collectionField?.targetCollection;
  return typeof target === 'string' ? target : target?.name;
}

function isAssociationSelectionField(collectionField?: CollectionFieldLike): boolean {
  if (!getTargetCollectionName(collectionField)) {
    return false;
  }
  if (typeof collectionField?.isAssociationField === 'function') {
    return collectionField.isAssociationField();
  }
  return !collectionField?.interface || ASSOCIATION_INTERFACES.includes(collectionField.interface);
}

function isEnumSelectionField(collectionField?: CollectionFieldLike): boolean {
  return Boolean(collectionField?.interface && ENUM_SELECTION_INTERFACES.includes(collectionField.interface));
}

function isLookupCapableField(collectionField?: CollectionFieldLike): boolean {
  if (!collectionField) {
    return false;
  }
  if (isAssociationSelectionField(collectionField) || isEnumSelectionField(collectionField)) {
    return true;
  }
  return !collectionField.interface || SCALAR_LOOKUP_INTERFACES.includes(collectionField.interface);
}

function isAssociationSelectionTableColumn(model?: FlowModel): boolean {
  const columnModel = model as ContainerModelLike | undefined;
  if (!columnModel || columnModel.use !== 'TableColumnModel' || columnModel.associationPathName) {
    return false;
  }
  if (!getNestedFieldModel(columnModel)) {
    return false;
  }
  return isAssociationSelectionField(getCollectionField(columnModel));
}

function isEnumSelectionContainer(model: FlowModel | undefined, expectedUse: string): boolean {
  const container = model as ContainerModelLike | undefined;
  if (!container || container.use !== expectedUse || container.associationPathName) {
    return false;
  }
  if (!getNestedFieldModel(container)) {
    return false;
  }
  return isEnumSelectionField(getCollectionField(container));
}

function isLookupCapableContainer(model: FlowModel | undefined, expectedUse: string): boolean {
  const container = model as ContainerModelLike | undefined;
  if (!container || container.use !== expectedUse || container.associationPathName) {
    return false;
  }
  if (!getNestedFieldModel(container)) {
    return false;
  }
  return isLookupCapableField(getCollectionField(container));
}

function getFieldDataScopeParams(fieldModel?: FieldModelLike): FieldSelectionFilterParams | undefined {
  return fieldModel?.getStepParams?.(FIELD_DATA_SCOPE_FLOW_KEY, FIELD_DATA_SCOPE_STEP_KEY);
}

function getFieldOptionScopeParams(fieldModel?: FieldModelLike): FieldSelectionOptionScopeParams | undefined {
  return fieldModel?.getStepParams?.(FIELD_OPTION_SCOPE_FLOW_KEY, FIELD_OPTION_SCOPE_STEP_KEY);
}

function getFieldLookupScopeParams(fieldModel?: FieldModelLike): FieldSelectionLookupScopeParams | undefined {
  return fieldModel?.getStepParams?.(FIELD_LOOKUP_SCOPE_FLOW_KEY, FIELD_LOOKUP_SCOPE_STEP_KEY);
}

function getContainerStepParams<TParams>(model: FlowModel | undefined, stepKey: string): TParams | undefined {
  return (
    (model?.getStepParams?.(TABLE_COLUMN_FLOW_KEY, stepKey) as TParams | undefined) ||
    (model?.getStepParams?.(FORM_ITEM_FLOW_KEY, stepKey) as TParams | undefined) ||
    (model?.getStepParams?.(SUB_TABLE_COLUMN_FLOW_KEY, stepKey) as TParams | undefined)
  );
}

function resolveEffectiveDataScopeParams(sourceFieldModel?: FieldModelLike): FieldSelectionFilterParams | undefined {
  return (
    getFieldDataScopeParams(sourceFieldModel) ||
    getContainerStepParams<FieldSelectionFilterParams>(
      sourceFieldModel?.parent as FlowModel | undefined,
      FIELD_DATA_SCOPE_STEP_KEY,
    )
  );
}

function resolveEffectiveOptionScopeParams(
  sourceFieldModel?: FieldModelLike,
): FieldSelectionOptionScopeParams | undefined {
  return (
    getFieldOptionScopeParams(sourceFieldModel) ||
    getContainerStepParams<FieldSelectionOptionScopeParams>(
      sourceFieldModel?.parent as FlowModel | undefined,
      FIELD_OPTION_SCOPE_STEP_KEY,
    )
  );
}

function resolveEffectiveLookupScopeParams(
  sourceFieldModel?: FieldModelLike,
): FieldSelectionLookupScopeParams | undefined {
  return (
    getFieldLookupScopeParams(sourceFieldModel) ||
    getContainerStepParams<FieldSelectionLookupScopeParams>(
      sourceFieldModel?.parent as FlowModel | undefined,
      FIELD_LOOKUP_SCOPE_STEP_KEY,
    )
  );
}

function hasSelectionFilterConfig(model?: FlowModel, fieldModel?: FieldModelLike): boolean {
  return Boolean(
    getContainerStepParams<FieldSelectionFilterParams>(model, FIELD_DATA_SCOPE_STEP_KEY) ||
      getFieldDataScopeParams(fieldModel),
  );
}

function syncFieldDataScopeParams(fieldModel: FieldModelLike | undefined, params?: FieldSelectionFilterParams): void {
  if (!fieldModel) {
    return;
  }
  fieldModel.setStepParams(FIELD_DATA_SCOPE_FLOW_KEY, FIELD_DATA_SCOPE_STEP_KEY, cloneFilterParams(params));
}

function syncFieldOptionScopeParams(
  fieldModel: FieldModelLike | undefined,
  params?: FieldSelectionOptionScopeParams,
): void {
  if (!fieldModel) {
    return;
  }
  fieldModel.setStepParams(FIELD_OPTION_SCOPE_FLOW_KEY, FIELD_OPTION_SCOPE_STEP_KEY, cloneOptionScopeParams(params));
}

function syncFieldLookupScopeParams(
  fieldModel: FieldModelLike | undefined,
  params?: FieldSelectionLookupScopeParams,
): void {
  if (!fieldModel) {
    return;
  }
  fieldModel.setStepParams(FIELD_LOOKUP_SCOPE_FLOW_KEY, FIELD_LOOKUP_SCOPE_STEP_KEY, cloneLookupScopeParams(params));
}

function getFieldOriginalOptions(
  model: FlowModel,
  collectionField?: CollectionFieldLike,
): Array<Record<string, JsonValue>> {
  const enumOptions =
    collectionField?.uiSchema?.enum ||
    collectionField?.enum ||
    collectionField?.options?.uiSchema?.enum ||
    collectionField?.options?.enum;
  if (Array.isArray(enumOptions) && enumOptions.length > 0) {
    return enumOptions.map((option) => ({ ...option }));
  }

  const cached = originalOptionCache.get(model);
  if (cached) {
    return cached.map((option) => ({ ...option }));
  }

  const masterModel = (model as FlowModel & { master?: FieldModelLike }).master;
  if (masterModel) {
    const masterCached = originalOptionCache.get(masterModel);
    if (masterCached) {
      return masterCached.map((option) => ({ ...option }));
    }
  }

  const propsOptions = (model as FieldModelLike).props?.options ?? masterModel?.props?.options;
  if (Array.isArray(propsOptions) && propsOptions.length > 0) {
    const cloned = (propsOptions as Array<Record<string, JsonValue>>).map((option) => ({ ...option }));
    originalOptionCache.set(model, cloned);
    if (masterModel && !originalOptionCache.has(masterModel)) {
      originalOptionCache.set(masterModel, cloned);
    }
    return cloned.map((option) => ({ ...option }));
  }

  return [];
}

function mergeRecordAndFormValues(record: unknown, formValues: unknown): unknown {
  const recObj =
    record && typeof record === 'object' && !Array.isArray(record) ? (record as Record<string, unknown>) : undefined;
  const formObj =
    formValues && typeof formValues === 'object' && !Array.isArray(formValues)
      ? (formValues as Record<string, unknown>)
      : undefined;
  if (recObj && formObj) {
    return { ...recObj, ...formObj };
  }
  return formObj || recObj;
}

function traversePathSegments(source: unknown, segments: ReadonlyArray<string | number>): unknown {
  let cursor: unknown = source;
  for (const key of segments) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') {
      return undefined;
    }
    if (Array.isArray(cursor)) {
      const idx = typeof key === 'number' ? key : Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) {
        return undefined;
      }
      cursor = cursor[idx];
    } else {
      cursor = (cursor as Record<string, unknown>)[String(key)];
    }
  }
  return cursor && typeof cursor === 'object' && !Array.isArray(cursor) ? cursor : undefined;
}

function parseSubTableFieldIndex(rawFieldIndex: unknown): Array<string | number> | undefined {
  if (!Array.isArray(rawFieldIndex) || rawFieldIndex.length === 0) {
    return undefined;
  }
  const segments: Array<string | number> = [];
  for (const token of rawFieldIndex) {
    if (typeof token !== 'string' || !token.includes(':')) {
      continue;
    }
    const colonPos = token.lastIndexOf(':');
    const assocPath = token.slice(0, colonPos).trim();
    const rowIdx = Number(token.slice(colonPos + 1));
    if (!assocPath || !Number.isInteger(rowIdx) || rowIdx < 0) {
      continue;
    }
    for (const part of assocPath.split('.').filter(Boolean)) {
      segments.push(part);
    }
    segments.push(rowIdx);
  }
  return segments.length > 0 ? segments : undefined;
}

function resolveNestedFormSlice(rootRecord: unknown, fieldPathArray: unknown): unknown {
  if (!rootRecord || typeof rootRecord !== 'object' || !Array.isArray(fieldPathArray) || fieldPathArray.length <= 1) {
    return undefined;
  }
  const parentPath = fieldPathArray.slice(0, -1) as Array<string | number>;
  return traversePathSegments(rootRecord, parentPath);
}

type FormInstanceLike = {
  getFieldsValue?: (allTables?: boolean) => unknown;
  getFieldValue?: (namePath: string | Array<string | number>) => unknown;
  setFieldValue?: (namePath: string | Array<string | number>, value: unknown) => void;
};

type FormBlockModelLike = FlowModel & {
  emitter?: EmitterLike;
  disposed?: boolean;
  formValueRuntime?: {
    getFormValuesSnapshot?: () => unknown;
  };
  resource?: {
    getData?: () => unknown;
  };
  setFieldValue?: (namePath: string | Array<string | number>, value: unknown) => void;
};

function findContextValueFromAncestors(model: FlowModel | undefined, key: string): unknown {
  let cursor: FlowModel | undefined = model;
  while (cursor) {
    const ctxObj = cursor.context as Record<string, unknown> | undefined;
    try {
      const val = ctxObj?.[key];
      if (val !== undefined) {
        return val;
      }
    } catch {
      // ignore lazy context getter errors during detached init
    }
    cursor = cursor.parent as FlowModel | undefined;
  }
  return undefined;
}

function findFormBlockModel(model: FlowModel | undefined): FormBlockModelLike | undefined {
  const fromContext = findContextValueFromAncestors(model, 'blockModel') as FormBlockModelLike | undefined;
  if (fromContext?.emitter?.on) {
    return fromContext;
  }

  let matched: FormBlockModelLike | undefined;
  let cursor: FlowModel | undefined = model;
  while (cursor) {
    const candidate = cursor as FormBlockModelLike;
    if (
      candidate.emitter?.on &&
      (Boolean(candidate.formValueRuntime) || typeof candidate.setFieldValue === 'function')
    ) {
      matched = candidate;
      break;
    }
    cursor = cursor.parent as FlowModel | undefined;
  }
  if (matched) {
    return matched;
  }

  cursor = model;
  let topmostWithForm: FormBlockModelLike | undefined;
  while (cursor) {
    const candidate = cursor as FormBlockModelLike;
    const candidateCtx = candidate.context as Record<string, unknown> | undefined;
    if (candidate.emitter?.on && (Boolean(candidateCtx?.form) || typeof candidateCtx?.setFormValues === 'function')) {
      topmostWithForm = candidate;
    }
    cursor = cursor.parent as FlowModel | undefined;
  }

  return topmostWithForm ?? fromContext;
}

function findFormInstance(model: FlowModel | undefined, blockModel?: FormBlockModelLike): FormInstanceLike | undefined {
  const direct = findContextValueFromAncestors(model, 'form') as FormInstanceLike | undefined;
  if (direct) {
    return direct;
  }
  const blockCtx = blockModel?.context as Record<string, unknown> | undefined;
  return blockCtx?.form as FormInstanceLike | undefined;
}

function getLeafFieldName(fieldModel: FieldModelLike): string | undefined {
  const cfName = getCollectionField(fieldModel)?.name;
  if (typeof cfName === 'string' && cfName) {
    return cfName;
  }
  const propName = fieldModel.props?.name;
  if (typeof propName === 'string' && propName) {
    return propName.split('.').pop();
  }
  const parentFieldPath = (fieldModel.parent as { fieldPath?: string } | undefined)?.fieldPath;
  if (typeof parentFieldPath === 'string' && parentFieldPath) {
    return parentFieldPath.split('.').pop();
  }
  return undefined;
}

function isUnforkedSubTableTemplateField(fieldModel: FieldModelLike | undefined): boolean {
  if (!fieldModel) {
    return false;
  }
  const parentUse = (fieldModel.parent as FlowModel | undefined)?.use;
  const isFork = Boolean((fieldModel as FlowModel & { isFork?: boolean }).isFork);
  const hasFieldIndex = Boolean(parseSubTableFieldIndex(findContextValueFromAncestors(fieldModel, 'fieldIndex')));
  return parentUse === 'SubTableColumnModel' && !isFork && !hasFieldIndex;
}

function getFieldFormNamePath(fieldModel: FieldModelLike): string | Array<string | number> | undefined {
  const subTableRowPath = parseSubTableFieldIndex(findContextValueFromAncestors(fieldModel, 'fieldIndex'));
  if (subTableRowPath) {
    const leaf = getLeafFieldName(fieldModel);
    if (leaf) {
      return [...subTableRowPath, leaf];
    }
  }

  if ((fieldModel.parent as FlowModel | undefined)?.use === 'SubTableColumnModel') {
    const pathArrFromFork = findContextValueFromAncestors(fieldModel, 'fieldPathArray');
    if (
      Array.isArray(pathArrFromFork) &&
      pathArrFromFork.some((seg) => typeof seg === 'number' || /^\d+$/.test(String(seg)))
    ) {
      return pathArrFromFork.map((seg) =>
        typeof seg === 'number' ? seg : /^\d+$/.test(String(seg)) ? Number(seg) : String(seg),
      );
    }
    return undefined;
  }

  const pathArr = findContextValueFromAncestors(fieldModel, 'fieldPathArray');
  if (Array.isArray(pathArr) && pathArr.length > 0) {
    const clean = pathArr.filter((seg): seg is string | number => typeof seg === 'string' || typeof seg === 'number');
    if (clean.length === 1) {
      return clean[0];
    }
    if (clean.length > 1) {
      return clean;
    }
  }

  const propName = fieldModel.props?.name;
  if (typeof propName === 'string' && propName) {
    return propName.includes('.') ? propName.split('.') : propName;
  }
  if (Array.isArray(propName) && propName.length > 0) {
    return propName as Array<string | number>;
  }

  const parentFieldPath = (fieldModel.parent as { fieldPath?: string } | undefined)?.fieldPath;
  if (typeof parentFieldPath === 'string' && parentFieldPath) {
    return parentFieldPath.includes('.') ? parentFieldPath.split('.') : parentFieldPath;
  }

  return undefined;
}

function getRuntimeScopeData(
  ctx: FlowRuntimeContextLike,
  model: FieldModelLike,
  payloadOverrideValues?: unknown,
): RuntimeScopeData {
  const blockModel = findFormBlockModel(model);
  const form = findFormInstance(model, blockModel);
  const runtimeSnapshot = blockModel?.formValueRuntime?.getFormValuesSnapshot?.();
  const formValues = payloadOverrideValues ?? form?.getFieldsValue?.(true) ?? runtimeSnapshot;
  const baseRecord = ctx.record ?? findContextValueFromAncestors(model, 'record') ?? blockModel?.resource?.getData?.();
  const rootRecord = mergeRecordAndFormValues(baseRecord, formValues);

  const subTableRowPath = parseSubTableFieldIndex(findContextValueFromAncestors(model, 'fieldIndex'));
  const subTableSlice = subTableRowPath ? traversePathSegments(rootRecord, subTableRowPath) : undefined;
  const itemFromCtx = ctx.item ?? (findContextValueFromAncestors(model, 'item') as { value?: unknown } | undefined);
  const itemObj =
    payloadOverrideValues !== undefined && subTableSlice ? subTableSlice : itemFromCtx?.value ?? subTableSlice;
  const currentObj = findContextValueFromAncestors(model, 'currentObject');
  const pathSlice = resolveNestedFormSlice(rootRecord, findContextValueFromAncestors(model, 'fieldPathArray'));
  const localRecord = itemObj ?? currentObj ?? pathSlice ?? rootRecord;

  return {
    localRecord,
    rootRecord: rootRecord ?? localRecord,
  };
}

function createApiLookupRequester(ctx: FlowRuntimeContextLike, model: FlowModel): LookupRequester | undefined {
  const ancestorApi = findContextValueFromAncestors(model, 'api') as ApiClientLike | undefined;
  const ancestorApp = findContextValueFromAncestors(model, 'app') as { apiClient?: ApiClientLike } | undefined;
  const engineCtx = model.flowEngine?.context as Record<string, unknown> | undefined;
  const appFromEngine = engineCtx?.app as { apiClient?: ApiClientLike } | undefined;

  const apiClient =
    ctx.api ||
    ctx.app?.apiClient ||
    ancestorApi ||
    ancestorApp?.apiClient ||
    (engineCtx?.api as ApiClientLike | undefined) ||
    appFromEngine?.apiClient;

  if (!apiClient?.request) {
    return undefined;
  }

  return async (req: LookupListRequest) => {
    const defaultDs = getCollectionField(model)?.dataSourceKey || 'main';
    const dsKey = req.dataSourceKey || defaultDs;
    const headers: Record<string, string> | undefined =
      dsKey && dsKey !== 'main' ? { 'x-data-source': dsKey } : undefined;
    const response = await apiClient.request({
      url: `${req.collection}:list`,
      method: 'get',
      params: {
        paginate: false,
        pageSize: req.pageSize,
        ...(req.filter ? { filter: req.filter } : {}),
        ...(req.appends?.length ? { appends: req.appends } : {}),
      },
      ...(headers ? { headers } : {}),
    });
    const rows = response?.data?.data;
    return Array.isArray(rows) ? rows : [];
  };
}

function computeDepsSnapshot(scope: RuntimeScopeData, depPaths: string[]): string {
  return depPaths.map((path) => `${path}=${normalizeCompareKey(readScopedPath(scope, path))}`).join('|');
}

function bindFormValuesReactiveRefresh(
  ctx: FlowRuntimeContextLike,
  fieldModel: FieldModelLike,
  bindingKey: string,
  depPaths: string[],
  onDependencyChanged: (payloadValues?: unknown) => Promise<void>,
): void {
  let map = reactiveBindingsCache.get(fieldModel);
  if (!map) {
    map = new Map<string, ReactiveBindingState>();
    reactiveBindingsCache.set(fieldModel, map);
  }

  if (depPaths.length === 0) {
    const prev = map.get(bindingKey);
    prev?.dispose();
    return;
  }

  const blockModel = findFormBlockModel(fieldModel);
  if (!blockModel?.emitter?.on) {
    return;
  }

  const depsKey = `${blockModel.uid}:${depPaths.slice().sort().join(',')}`;
  const currentScope = getRuntimeScopeData(ctx, fieldModel);
  const currentSnapshot = computeDepsSnapshot(currentScope, depPaths);
  const existing = map.get(bindingKey);
  if (existing && existing.depsKey === depsKey) {
    existing.snapshot = currentSnapshot;
    return;
  }
  existing?.dispose();

  const engineEmitter = fieldModel.flowEngine?.emitter || ctx.engine?.emitter;
  const state: ReactiveBindingState = {
    depsKey,
    snapshot: currentSnapshot,
    dispose: () => {},
  };

  const listener = (payload?: unknown) => {
    if ((fieldModel as FlowModel & { disposed?: boolean }).disposed || blockModel.disposed) {
      state.dispose();
      return;
    }
    const payloadObj = payload as { allValues?: unknown; values?: unknown } | undefined;
    const payloadValues = payloadObj?.allValues ?? payloadObj?.values;
    const nextScope = getRuntimeScopeData({ model: fieldModel }, fieldModel, payloadValues);
    const nextSnapshot = computeDepsSnapshot(nextScope, depPaths);
    if (nextSnapshot === state.snapshot) {
      return;
    }
    state.snapshot = nextSnapshot;
    onDependencyChanged(payloadValues).catch(() => {});
  };

  const cleanupOnLifecycle = (payload?: unknown) => {
    const target = (payload as { model?: FlowModel } | undefined)?.model;
    if (target === fieldModel || target === blockModel) {
      state.dispose();
    }
  };

  state.dispose = () => {
    blockModel.emitter?.off?.('formValuesChange', listener);
    engineEmitter?.off?.('model:unmounted', cleanupOnLifecycle);
    engineEmitter?.off?.('model:destroyed', cleanupOnLifecycle);
    if (map?.get(bindingKey) === state) {
      map.delete(bindingKey);
    }
  };

  map.set(bindingKey, state);
  blockModel.emitter.on('formValuesChange', listener);
  engineEmitter?.on?.('model:unmounted', cleanupOnLifecycle);
  engineEmitter?.on?.('model:destroyed', cleanupOnLifecycle);
}

function readCurrentFieldValue(fieldModel: FieldModelLike): unknown {
  if (fieldModel.props?.value !== undefined) {
    return fieldModel.props.value;
  }
  const namePath = getFieldFormNamePath(fieldModel);
  if (namePath === undefined) {
    return undefined;
  }
  const blockModel = findFormBlockModel(fieldModel);
  const form = findFormInstance(fieldModel, blockModel);
  return form?.getFieldValue?.(namePath);
}

function clearFieldInvalidSelection(fieldModel: FieldModelLike, isMultiHint = false): void {
  const currentValue = readCurrentFieldValue(fieldModel);
  if (currentValue === undefined || currentValue === null || currentValue === '') {
    return;
  }
  if (Array.isArray(currentValue) && currentValue.length === 0) {
    return;
  }
  const emptyNext = Array.isArray(currentValue) || isMultiHint ? [] : undefined;
  if (typeof fieldModel.props?.onChange === 'function') {
    fieldModel.props.onChange(emptyNext);
  } else if (typeof fieldModel.change === 'function') {
    fieldModel.change(emptyNext);
  }

  const namePath = getFieldFormNamePath(fieldModel);
  if (namePath !== undefined) {
    const blockModel = findFormBlockModel(fieldModel);
    const form = findFormInstance(fieldModel, blockModel);
    const formClearValue = Array.isArray(currentValue) || isMultiHint ? [] : null;
    if (typeof blockModel?.setFieldValue === 'function') {
      blockModel.setFieldValue(namePath, formClearValue);
    } else if (typeof form?.setFieldValue === 'function') {
      form.setFieldValue(namePath, formClearValue);
    }
  }
}

function ensureSelectDropdownOpenRefresh(fieldModel: FieldModelLike): void {
  if (isUnforkedSubTableTemplateField(fieldModel) || dropdownRefreshHookCache.has(fieldModel)) {
    return;
  }
  const modelUse = fieldModel.use || fieldModel.constructor?.name || '';
  if (modelUse !== 'SelectFieldModel') {
    return;
  }
  dropdownRefreshHookCache.add(fieldModel);
  const prevHandler = (fieldModel as FlowModel & { localProps?: Record<string, unknown> }).localProps
    ?.onDropdownVisibleChange as ((open: boolean) => void) | undefined;
  fieldModel.setProps({
    onDropdownVisibleChange: (open: boolean) => {
      prevHandler?.(open);
      if (!open) {
        return;
      }
      // Run after blur commits pending SubTable cell values to the parent Ant Design form
      setTimeout(() => {
        const optCfg = resolveEffectiveOptionScopeParams(fieldModel);
        if (isOptionScopeConfigured(optCfg)) {
          runEnumOptionScopeStep({ model: fieldModel }, optCfg).catch(() => {});
        }
        const lkpCfg = resolveEffectiveLookupScopeParams(fieldModel);
        if (isLookupScopeConfigured(lkpCfg)) {
          runSelectableOptionsLookupStep({ model: fieldModel }, lkpCfg).catch(() => {});
        }
      }, 0);
    },
  });
}

async function runEnumOptionScopeStep(
  ctx: FlowRuntimeContextLike<FieldModelLike>,
  params?: FieldSelectionOptionScopeParams,
  payloadOverrideValues?: unknown,
): Promise<void> {
  const fieldModel = ctx.model;
  if (isUnforkedSubTableTemplateField(fieldModel)) {
    return;
  }
  const config = params || resolveEffectiveOptionScopeParams(fieldModel);
  const lookupConfig = resolveEffectiveLookupScopeParams(fieldModel);
  const originalOptions = getFieldOriginalOptions(fieldModel, getCollectionField(fieldModel));

  if (!isOptionScopeConfigured(config)) {
    bindFormValuesReactiveRefresh(ctx, fieldModel, 'optionScope', [], async () => {});
    if (!isLookupScopeConfigured(lookupConfig)) {
      fieldModel.setProps({ options: originalOptions });
    }
    return;
  }

  ensureSelectDropdownOpenRefresh(fieldModel);
  const scope = getRuntimeScopeData(ctx, fieldModel, payloadOverrideValues);
  const { options: filteredOptions } = filterOptionsByOptionScope(originalOptions, config, scope);
  fieldModel.setProps({ options: filteredOptions });

  const currentValue = readCurrentFieldValue(fieldModel);
  if (
    config?.clearInvalidValue !== false &&
    currentValue !== undefined &&
    currentValue !== null &&
    currentValue !== '' &&
    !valueExistsInOptions(currentValue, filteredOptions)
  ) {
    clearFieldInvalidSelection(fieldModel);
  }

  const depPaths = collectOptionAndLookupDependencyPaths(config, undefined);
  bindFormValuesReactiveRefresh(ctx, fieldModel, 'optionScope', depPaths, async (nextPayloadValues) => {
    await runEnumOptionScopeStep({ model: fieldModel }, undefined, nextPayloadValues);
  });
}

async function runSelectableOptionsLookupStep(
  ctx: FlowRuntimeContextLike<FieldModelLike>,
  params?: FieldSelectionLookupScopeParams,
  payloadOverrideValues?: unknown,
): Promise<void> {
  const fieldModel = ctx.model;
  if (isUnforkedSubTableTemplateField(fieldModel)) {
    return;
  }
  const config = params || resolveEffectiveLookupScopeParams(fieldModel);
  if (!isLookupScopeConfigured(config)) {
    bindFormValuesReactiveRefresh(ctx, fieldModel, 'lookupScope', [], async () => {});
    return;
  }

  ensureSelectDropdownOpenRefresh(fieldModel);

  const depPaths = collectOptionAndLookupDependencyPaths(undefined, config);
  bindFormValuesReactiveRefresh(ctx, fieldModel, 'lookupScope', depPaths, async (nextPayloadValues) => {
    await runSelectableOptionsLookupStep({ model: fieldModel }, undefined, nextPayloadValues);
  });

  const requester = createApiLookupRequester(ctx, fieldModel);
  if (!requester) {
    return;
  }

  const scope = getRuntimeScopeData(ctx, fieldModel, payloadOverrideValues);
  const result = await evaluateLookupScope(requester, config, scope);
  if (!result.configured) {
    return;
  }

  fieldModel.setProps({
    options: result.options,
    showSearch: true,
    allowClear: true,
    optionFilterProp: 'label',
  });

  const currentValue = readCurrentFieldValue(fieldModel);
  if (
    config?.clearInvalidValue !== false &&
    currentValue !== undefined &&
    !valueExistsInOptions(currentValue, result.options)
  ) {
    clearFieldInvalidSelection(fieldModel);
  }
}

function buildAssociationEmptySentinelFilter(collectionField?: CollectionFieldLike): Record<string, unknown> {
  const targetCollection = collectionField?.targetCollection as
    | (CollectionInfo & { getField?: (n: string) => { type?: string } | undefined })
    | undefined;
  const targetKey = collectionField?.targetKey || targetCollection?.filterTargetKey || 'id';
  const keyField = targetCollection?.getField?.(targetKey);
  const keyType = keyField?.type || collectionField?.type;
  const impossibleValue =
    keyType === 'bigInt' || keyType === 'integer' || keyType === 'number' ? -999999999 : '__nb_empty_lookup_scope__';
  return {
    [targetKey]: {
      $eq: impossibleValue,
    },
  };
}

async function runAssociationLookupStep(
  ctx: FlowRuntimeContextLike<FieldModelLike>,
  params?: FieldSelectionLookupScopeParams,
  payloadOverrideValues?: unknown,
): Promise<void> {
  const fieldModel = ctx.model;
  if (isUnforkedSubTableTemplateField(fieldModel)) {
    return;
  }
  const config = params || resolveEffectiveLookupScopeParams(fieldModel);
  const resource = fieldModel.resource;

  if (!isLookupScopeConfigured(config)) {
    bindFormValuesReactiveRefresh(ctx, fieldModel, 'lookupScope', [], async () => {});
    resource?.removeFilterGroup?.(LOOKUP_FILTER_GROUP_KEY);
    return;
  }

  const depPaths = collectOptionAndLookupDependencyPaths(undefined, config);
  bindFormValuesReactiveRefresh(ctx, fieldModel, 'lookupScope', depPaths, async (nextPayloadValues) => {
    await runAssociationLookupStep({ model: fieldModel }, undefined, nextPayloadValues);
  });

  const requester = createApiLookupRequester(ctx, fieldModel);
  if (!requester) {
    return;
  }

  const scope = getRuntimeScopeData(ctx, fieldModel, payloadOverrideValues);
  const result = await evaluateLookupScope(requester, config, scope);
  if (!result.configured) {
    return;
  }

  const collectionField = getCollectionField(fieldModel);
  const targetKey = collectionField?.targetKey || collectionField?.targetCollection?.filterTargetKey || 'id';

  if (resource?.addFilterGroup) {
    if (result.allowedValues.length > 0) {
      resource.addFilterGroup(LOOKUP_FILTER_GROUP_KEY, {
        [`${targetKey}.$in`]: result.allowedValues,
      });
    } else {
      resource.addFilterGroup(LOOKUP_FILTER_GROUP_KEY, buildAssociationEmptySentinelFilter(collectionField));
    }
    if (typeof fieldModel.setDataSource === 'function') {
      fieldModel.setDataSource([]);
    }
  }

  const currentValue = readCurrentFieldValue(fieldModel);
  if (
    config?.clearInvalidValue !== false &&
    currentValue !== undefined &&
    !valueExistsInAllowedList(currentValue, result.allowedValues, targetKey)
  ) {
    clearFieldInvalidSelection(fieldModel);
  }
}

function ensureEditableContainerLookupFieldModel(
  container: ContainerModelLike,
  lookupConfig?: FieldSelectionLookupScopeParams,
): FieldModelLike | undefined {
  const currentField = getNestedFieldModel(container);
  if (!currentField) {
    return undefined;
  }

  const isReadPretty =
    Boolean(container.props?.readPretty) ||
    (container.context as Record<string, unknown> | undefined)?.pattern === 'readPretty';

  const currentUse = currentField.use || currentField.constructor?.name || '';
  const configured = isLookupScopeConfigured(lookupConfig);

  if (
    configured &&
    !isReadPretty &&
    SCALAR_EDITOR_USES.includes(currentUse) &&
    typeof container.setSubModel === 'function'
  ) {
    if (!originalEditorUseCache.has(container)) {
      originalEditorUseCache.set(container, currentUse);
    }
    const nextField = container.setSubModel('field', {
      use: 'SelectFieldModel',
      props: {
        ...(currentField.props || {}),
        allowClear: true,
        showSearch: true,
        optionFilterProp: 'label',
      },
      stepParams: (currentField as FlowModel & { stepParams?: Record<string, unknown> }).stepParams || {},
    }) as FieldModelLike;
    syncFieldLookupScopeParams(nextField, lookupConfig);
    return nextField;
  }

  const previousUse = originalEditorUseCache.get(container);
  if (!configured && previousUse && typeof container.setSubModel === 'function') {
    originalEditorUseCache.delete(container);
    const restoredField = container.setSubModel('field', {
      use: previousUse,
      props: currentField.props || {},
      stepParams: (currentField as FlowModel & { stepParams?: Record<string, unknown> }).stepParams || {},
    }) as FieldModelLike;
    return restoredField;
  }

  return currentField;
}

const fieldSelectionDataScope = defineAction<ContainerModelLike>({
  name: 'fieldSelectionDataScope',
  title: tExpr('Set field selection filter'),
  uiMode: {
    type: 'dialog',
    props: {
      width: 800,
    },
  },
  uiSchema: {
    filter: {
      type: 'object',
      'x-decorator': 'FormItem',
      'x-component': DataScopeFilterInput,
    },
  },
  defaultParams(ctx) {
    const fieldModel = getNestedFieldModel(ctx.model) || (ctx.model as unknown as FieldModelLike);
    return resolveEffectiveDataScopeParams(fieldModel) || { filter: EMPTY_FILTER };
  },
  useRawParams: true,
  async handler(ctx, params: FieldSelectionFilterParams) {
    const fieldModel = getNestedFieldModel(ctx.model);
    if (!hasSelectionFilterConfig(ctx.model, fieldModel)) {
      return;
    }
    syncFieldDataScopeParams(fieldModel, params);
    if (fieldModel?.getFlow(FIELD_DATA_SCOPE_FLOW_KEY)) {
      await fieldModel.applyFlow(FIELD_DATA_SCOPE_FLOW_KEY);
    }
  },
});

const fieldSelectionOptionScope = defineAction<ContainerModelLike>({
  name: 'fieldSelectionOptionScope',
  title: tExpr('Set enum option filter'),
  uiMode: {
    type: 'dialog',
    props: {
      width: 720,
    },
  },
  uiSchema: {
    rules: {
      type: 'array',
      title: tExpr('Condition rules'),
      'x-decorator': 'FormItem',
      'x-component': OptionRulesInput,
    },
    unmatchedBehavior: {
      type: 'string',
      title: tExpr('When no rule matches'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      enum: [
        { label: tExpr('Show all options only when source field is empty'), value: 'allWhenEmpty' },
        { label: tExpr('Hide all options until a rule matches'), value: 'empty' },
        { label: tExpr('Show all options'), value: 'all' },
      ],
    },
    sourceFieldPath: {
      type: 'string',
      title: tExpr('Source field path (optional option-metadata match)'),
      'x-decorator': 'FormItem',
      'x-component': 'Input',
      description: tExpr('Example: city or city.id'),
    },
    optionPath: {
      type: 'string',
      title: tExpr('Option scope path (optional option-metadata match)'),
      'x-decorator': 'FormItem',
      'x-component': 'Input',
      description: tExpr('Example: city or cityId on each enum option'),
    },
    clearInvalidValue: {
      type: 'boolean',
      title: tExpr('Clear value when it is outside the filtered options'),
      'x-decorator': 'FormItem',
      'x-component': 'Switch',
    },
  },
  defaultParams(ctx) {
    const existing = resolveEffectiveOptionScopeParams(getNestedFieldModel(ctx.model));
    return {
      unmatchedBehavior: 'allWhenEmpty',
      clearInvalidValue: true,
      ...(existing || {}),
    };
  },
  useRawParams: true,
  async handler(ctx, params: FieldSelectionOptionScopeParams) {
    const fieldModel = getNestedFieldModel(ctx.model);
    syncFieldOptionScopeParams(fieldModel, params);
    if (fieldModel?.getFlow(FIELD_OPTION_SCOPE_FLOW_KEY)) {
      await fieldModel.applyFlow(FIELD_OPTION_SCOPE_FLOW_KEY);
    }
  },
});

const fieldSelectionLookupScope = defineAction<ContainerModelLike>({
  name: 'fieldSelectionLookupScope',
  title: tExpr('Set lookup scope filter'),
  uiMode: {
    type: 'dialog',
    props: {
      width: 780,
    },
  },
  uiSchema: {
    enabled: {
      type: 'boolean',
      title: tExpr('Enable collection lookup scope'),
      'x-decorator': 'FormItem',
      'x-component': 'Switch',
    },
    sourceCollection: {
      type: 'string',
      title: tExpr('Source collection'),
      'x-decorator': 'FormItem',
      'x-component': CollectionNameSelectInput,
      description: tExpr('Collection providing selectable values or mapping (e.g. departments)'),
    },
    valueField: {
      type: 'string',
      title: tExpr('Value field'),
      'x-decorator': 'FormItem',
      'x-component': function ValueFieldComponent(props: { value?: string; onChange?: (v: string) => void }) {
        return (
          <TargetCollectionFieldInput
            value={props.value}
            onChange={props.onChange}
            placeholder="center / center.id / id"
          />
        );
      },
      'x-reactions': [
        {
          dependencies: ['sourceCollection'],
          fulfill: {
            state: {
              componentProps: {
                sourceCollection: '{{$deps[0]}}',
              },
            },
          },
        },
      ],
      description: tExpr('Field in source collection used as option value or target key (e.g. center or center.id)'),
    },
    labelField: {
      type: 'string',
      title: tExpr('Label field'),
      'x-decorator': 'FormItem',
      'x-component': function LabelFieldComponent(props: { value?: string; onChange?: (v: string) => void }) {
        return (
          <TargetCollectionFieldInput
            value={props.value}
            onChange={props.onChange}
            placeholder="center / center.name / name"
          />
        );
      },
      'x-reactions': [
        {
          dependencies: ['sourceCollection'],
          fulfill: {
            state: {
              componentProps: {
                sourceCollection: '{{$deps[0]}}',
              },
            },
          },
        },
      ],
      description: tExpr('Field in source collection displayed as label (defaults to value field)'),
    },
    conditions: {
      type: 'array',
      title: tExpr('Scope conditions'),
      'x-decorator': 'FormItem',
      'x-component': LookupConditionsInput,
      'x-reactions': [
        {
          dependencies: ['sourceCollection'],
          fulfill: {
            state: {
              componentProps: {
                sourceCollection: '{{$deps[0]}}',
              },
            },
          },
        },
      ],
    },
    whenDependencyEmpty: {
      type: 'string',
      title: tExpr('When dependent field is empty'),
      'x-decorator': 'FormItem',
      'x-component': 'Select',
      enum: [
        { label: tExpr('Show all distinct options from source collection'), value: 'all' },
        { label: tExpr('Hide options until dependent field has a value'), value: 'empty' },
      ],
    },
    clearInvalidValue: {
      type: 'boolean',
      title: tExpr('Clear value when it is outside the filtered options'),
      'x-decorator': 'FormItem',
      'x-component': 'Switch',
    },
  },
  defaultParams(ctx) {
    const existing = resolveEffectiveLookupScopeParams(getNestedFieldModel(ctx.model));
    return {
      enabled: true,
      whenDependencyEmpty: 'all',
      clearInvalidValue: true,
      ...(existing || {}),
    };
  },
  useRawParams: true,
  async handler(ctx, params: FieldSelectionLookupScopeParams) {
    const container = ctx.model;
    const fieldModel =
      container.use === 'FormItemModel' || container.use === 'SubTableColumnModel'
        ? ensureEditableContainerLookupFieldModel(container, params)
        : getNestedFieldModel(container);
    syncFieldLookupScopeParams(fieldModel, params);
    if (fieldModel?.getFlow(FIELD_LOOKUP_SCOPE_FLOW_KEY)) {
      await fieldModel.applyFlow(FIELD_LOOKUP_SCOPE_FLOW_KEY);
    }
  },
});

function createEditableContainerSteps(expectedUse: string) {
  return {
    optionScope: {
      use: 'fieldSelectionOptionScope',
      title: tExpr('Set enum option filter'),
      hideInSettings(ctx: FlowRuntimeContextLike) {
        return !isEnumSelectionContainer(ctx.model, expectedUse);
      },
      async beforeParamsSave(ctx: FlowRuntimeContextLike, params: FieldSelectionOptionScopeParams) {
        const fieldModel = getNestedFieldModel(ctx.model);
        syncFieldOptionScopeParams(fieldModel, params);
        await fieldModel?.saveStepParams?.();
      },
      async handler(ctx: FlowRuntimeContextLike, params: FieldSelectionOptionScopeParams) {
        const fieldModel = getNestedFieldModel(ctx.model);
        syncFieldOptionScopeParams(fieldModel, params);
        if (fieldModel?.getFlow(FIELD_OPTION_SCOPE_FLOW_KEY)) {
          await fieldModel.applyFlow(FIELD_OPTION_SCOPE_FLOW_KEY);
        }
      },
    },
    lookupScope: {
      use: 'fieldSelectionLookupScope',
      title: tExpr('Set lookup scope filter'),
      hideInSettings(ctx: FlowRuntimeContextLike) {
        return !isLookupCapableContainer(ctx.model, expectedUse);
      },
      async beforeParamsSave(ctx: FlowRuntimeContextLike, params: FieldSelectionLookupScopeParams) {
        const fieldModel = getNestedFieldModel(ctx.model);
        syncFieldLookupScopeParams(fieldModel, params);
        await fieldModel?.saveStepParams?.();
      },
      async handler(ctx: FlowRuntimeContextLike, params: FieldSelectionLookupScopeParams) {
        const container = ctx.model as ContainerModelLike;
        const fieldModel = ensureEditableContainerLookupFieldModel(container, params);
        syncFieldLookupScopeParams(fieldModel, params);
        if (fieldModel?.getFlow(FIELD_LOOKUP_SCOPE_FLOW_KEY)) {
          await fieldModel.applyFlow(FIELD_LOOKUP_SCOPE_FLOW_KEY);
        }
      },
    },
  };
}

export function registerFieldSelectionFilterFlows(flowEngine?: {
  registerActions?: (actions: Record<string, unknown>) => void;
}): void {
  flowEngine?.registerActions?.({
    fieldSelectionDataScope,
    fieldSelectionOptionScope,
    fieldSelectionLookupScope,
  });

  const enumFieldModels = [SelectFieldModel, RadioGroupFieldModel, CheckboxGroupFieldModel];
  for (const EnumModel of enumFieldModels) {
    EnumModel.registerFlow({
      key: FIELD_OPTION_SCOPE_FLOW_KEY,
      sort: 805,
      on: {
        eventName: 'beforeRender',
        phase: 'afterAllFlows',
      },
      steps: {
        optionScope: {
          title: tExpr('Enum option filter'),
          async handler(ctx: FlowRuntimeContextLike<FieldModelLike>, params: FieldSelectionOptionScopeParams) {
            await runEnumOptionScopeStep(ctx, params);
          },
        },
      },
    });

    EnumModel.registerFlow({
      key: FIELD_LOOKUP_SCOPE_FLOW_KEY,
      sort: 806,
      on: {
        eventName: 'beforeRender',
        phase: 'afterAllFlows',
      },
      steps: {
        lookupScope: {
          title: tExpr('Lookup scope filter'),
          async handler(ctx: FlowRuntimeContextLike<FieldModelLike>, params: FieldSelectionLookupScopeParams) {
            await runSelectableOptionsLookupStep(ctx, params);
          },
        },
      },
    });
  }

  SelectFieldModel.registerFlow({
    key: `${FIELD_LOOKUP_SCOPE_FLOW_KEY}DropdownOpen`,
    on: 'dropdownOpen',
    sort: 50,
    steps: {
      refreshOnDropdownOpen: {
        async handler(ctx: FlowRuntimeContextLike<FieldModelLike>) {
          const optParams = resolveEffectiveOptionScopeParams(ctx.model);
          if (isOptionScopeConfigured(optParams)) {
            await runEnumOptionScopeStep(ctx, optParams);
          }
          const lkpParams = resolveEffectiveLookupScopeParams(ctx.model);
          if (isLookupScopeConfigured(lkpParams)) {
            await runSelectableOptionsLookupStep(ctx, lkpParams);
          }
        },
      },
    },
  });

  const associationSelectModels = [RecordSelectFieldModel, CascadeSelectFieldModel, CascadeSelectListFieldModel];
  for (const AssocModel of associationSelectModels) {
    AssocModel.registerFlow({
      key: FIELD_LOOKUP_SCOPE_FLOW_KEY,
      sort: 806,
      on: {
        eventName: 'beforeRender',
        phase: 'afterAllFlows',
      },
      steps: {
        lookupScope: {
          title: tExpr('Lookup scope filter'),
          async handler(ctx: FlowRuntimeContextLike<FieldModelLike>, params: FieldSelectionLookupScopeParams) {
            await runAssociationLookupStep(ctx, params);
          },
        },
      },
    });

    AssocModel.registerFlow({
      key: `${FIELD_LOOKUP_SCOPE_FLOW_KEY}DropdownOpen`,
      on: 'dropdownOpen',
      sort: 50,
      steps: {
        lookupScopeOnOpen: {
          async handler(ctx: FlowRuntimeContextLike<FieldModelLike>) {
            await runAssociationLookupStep(ctx, undefined);
          },
        },
      },
    });
  }

  RecordPickerFieldModel.registerFlow({
    key: RECORD_PICKER_FLOW_KEY,
    sort: 505,
    steps: {
      dataScope: {
        use: 'fieldSelectionDataScope',
        title: tExpr('Set field selection filter'),
        hideInSettings(ctx: FlowRuntimeContextLike) {
          return !isAssociationSelectionField(getCollectionField(ctx.model));
        },
        async beforeParamsSave(ctx: FlowRuntimeContextLike, params: FieldSelectionFilterParams) {
          const fieldModel = ctx.model as FieldModelLike;
          syncFieldDataScopeParams(fieldModel, params);
          await fieldModel.saveStepParams?.();
        },
        async handler(ctx: FlowRuntimeContextLike, params: FieldSelectionFilterParams) {
          const fieldModel = ctx.model as FieldModelLike;
          if (!params && !getFieldDataScopeParams(fieldModel)) {
            return;
          }
          syncFieldDataScopeParams(fieldModel, params);
        },
      },
    },
  });

  RecordPickerFieldModel.registerFlow({
    key: FIELD_LOOKUP_SCOPE_FLOW_KEY,
    sort: 806,
    on: {
      eventName: 'beforeRender',
      phase: 'afterAllFlows',
    },
    steps: {
      lookupScope: {
        title: tExpr('Lookup scope filter'),
        async handler(ctx: FlowRuntimeContextLike<FieldModelLike>, params: FieldSelectionLookupScopeParams) {
          await runAssociationLookupStep(ctx, params);
        },
      },
    },
  });

  TableColumnModel.registerFlow({
    key: TABLE_COLUMN_FLOW_KEY,
    sort: 505,
    steps: {
      dataScope: {
        use: 'fieldSelectionDataScope',
        title: tExpr('Set field selection filter'),
        hideInSettings(ctx: FlowRuntimeContextLike) {
          return !isAssociationSelectionTableColumn(ctx.model);
        },
        async beforeParamsSave(ctx: FlowRuntimeContextLike, params: FieldSelectionFilterParams) {
          const fieldModel = getNestedFieldModel(ctx.model);
          syncFieldDataScopeParams(fieldModel, params);
          await fieldModel?.saveStepParams?.();
        },
        async handler(ctx: FlowRuntimeContextLike, params: FieldSelectionFilterParams) {
          const fieldModel = getNestedFieldModel(ctx.model);
          if (!hasSelectionFilterConfig(ctx.model, fieldModel)) {
            return;
          }
          syncFieldDataScopeParams(fieldModel, params);
          if (fieldModel?.getFlow(FIELD_DATA_SCOPE_FLOW_KEY)) {
            await fieldModel.applyFlow(FIELD_DATA_SCOPE_FLOW_KEY);
          }
        },
      },
      optionScope: {
        use: 'fieldSelectionOptionScope',
        title: tExpr('Set enum option filter'),
        hideInSettings(ctx: FlowRuntimeContextLike) {
          return !isEnumSelectionContainer(ctx.model, 'TableColumnModel');
        },
        async beforeParamsSave(ctx: FlowRuntimeContextLike, params: FieldSelectionOptionScopeParams) {
          const fieldModel = getNestedFieldModel(ctx.model);
          syncFieldOptionScopeParams(fieldModel, params);
          await fieldModel?.saveStepParams?.();
        },
        async handler(ctx: FlowRuntimeContextLike, params: FieldSelectionOptionScopeParams) {
          const fieldModel = getNestedFieldModel(ctx.model);
          syncFieldOptionScopeParams(fieldModel, params);
          if (fieldModel?.getFlow(FIELD_OPTION_SCOPE_FLOW_KEY)) {
            await fieldModel.applyFlow(FIELD_OPTION_SCOPE_FLOW_KEY);
          }
        },
      },
      lookupScope: {
        use: 'fieldSelectionLookupScope',
        title: tExpr('Set lookup scope filter'),
        hideInSettings(ctx: FlowRuntimeContextLike) {
          return !isLookupCapableContainer(ctx.model, 'TableColumnModel');
        },
        async beforeParamsSave(ctx: FlowRuntimeContextLike, params: FieldSelectionLookupScopeParams) {
          const fieldModel = getNestedFieldModel(ctx.model);
          syncFieldLookupScopeParams(fieldModel, params);
          await fieldModel?.saveStepParams?.();
        },
        async handler(ctx: FlowRuntimeContextLike, params: FieldSelectionLookupScopeParams) {
          const fieldModel = getNestedFieldModel(ctx.model);
          syncFieldLookupScopeParams(fieldModel, params);
        },
      },
    },
  });

  FormItemModel.registerFlow({
    key: FORM_ITEM_FLOW_KEY,
    sort: 505,
    steps: createEditableContainerSteps('FormItemModel'),
  });

  SubTableColumnModel.registerFlow({
    key: SUB_TABLE_COLUMN_FLOW_KEY,
    sort: 505,
    steps: createEditableContainerSteps('SubTableColumnModel'),
  });

  QuickEditFormModel.registerFlow({
    key: TABLE_COLUMN_FLOW_KEY,
    sort: 105,
    on: {
      eventName: 'beforeRender',
      phase: 'afterFlow',
      flowKey: 'quickEditFormSettings',
    },
    steps: {
      dataScope: {
        title: tExpr('Field selection filter'),
        async handler(ctx: FlowRuntimeContextLike<ContainerModelLike>) {
          const sourceFieldModelUid = ctx.inputArgs?.sourceFieldModelUid;
          const sourceFieldModel =
            typeof sourceFieldModelUid === 'string' && ctx.engine?.getModel
              ? (ctx.engine.getModel(sourceFieldModelUid, true) as FieldModelLike | undefined)
              : undefined;
          const params = resolveEffectiveDataScopeParams(sourceFieldModel);
          const optionParams = resolveEffectiveOptionScopeParams(sourceFieldModel);
          const lookupParams = resolveEffectiveLookupScopeParams(sourceFieldModel);
          if (!params && !optionParams && !isLookupScopeConfigured(lookupParams)) {
            return;
          }

          let quickEditField = getFirstSubModel(ctx.model, 'fields');
          if (
            quickEditField &&
            isLookupScopeConfigured(lookupParams) &&
            SCALAR_EDITOR_USES.includes(quickEditField.use || quickEditField.constructor?.name || '') &&
            typeof ctx.model.setSubModel === 'function'
          ) {
            quickEditField = ctx.model.setSubModel('fields', {
              use: 'SelectFieldModel',
              props: {
                ...(quickEditField.props || {}),
                allowClear: true,
                showSearch: true,
                optionFilterProp: 'label',
                placement: 'topLeft',
              },
              stepParams: (quickEditField as FlowModel & { stepParams?: Record<string, unknown> }).stepParams || {},
            }) as FieldModelLike;
          }

          if (params) {
            syncFieldDataScopeParams(quickEditField, params);
          }
          if (optionParams) {
            syncFieldOptionScopeParams(quickEditField, optionParams);
          }
          if (lookupParams) {
            syncFieldLookupScopeParams(quickEditField, lookupParams);
          }
          await quickEditField?.dispatchEvent?.('beforeRender', undefined, { useCache: false });
        },
      },
    },
  });

  TableSelectModel.registerFlow({
    key: TABLE_COLUMN_FLOW_KEY,
    sort: 505,
    steps: {
      dataScope: {
        title: tExpr('Field selection filter'),
        async handler(ctx: FlowRuntimeContextLike<FieldModelLike>) {
          const sourceFieldModelUid = ctx.view?.inputArgs?.parentId;
          const sourceFieldModel =
            typeof sourceFieldModelUid === 'string' && ctx.engine?.getModel
              ? (ctx.engine.getModel(sourceFieldModelUid, true) as FieldModelLike | undefined)
              : undefined;
          const params = resolveEffectiveDataScopeParams(sourceFieldModel);
          if (params && ctx.runAction) {
            await ctx.runAction('dataScope', params);
          }

          const lookupParams = resolveEffectiveLookupScopeParams(sourceFieldModel);
          if (sourceFieldModel && isLookupScopeConfigured(lookupParams) && ctx.model?.resource?.addFilterGroup) {
            const requester = createApiLookupRequester(ctx, sourceFieldModel);
            if (requester) {
              const scope = getRuntimeScopeData({ model: sourceFieldModel }, sourceFieldModel);
              const result = await evaluateLookupScope(requester, lookupParams, scope);
              const collectionField = getCollectionField(sourceFieldModel);
              const targetKey =
                collectionField?.targetKey || collectionField?.targetCollection?.filterTargetKey || 'id';
              if (result.allowedValues.length > 0) {
                ctx.model.resource.addFilterGroup(LOOKUP_FILTER_GROUP_KEY, {
                  [`${targetKey}.$in`]: result.allowedValues,
                });
              } else {
                ctx.model.resource.addFilterGroup(
                  LOOKUP_FILTER_GROUP_KEY,
                  buildAssociationEmptySentinelFilter(collectionField),
                );
              }
            }
          }
        },
      },
    },
  });
}

export class PluginFieldSelectionFilterClient extends Plugin {
  declare flowEngine: FlowEngine;

  async load() {
    registerFieldSelectionFilterFlows(this.flowEngine);
  }
}

export default PluginFieldSelectionFilterClient;
