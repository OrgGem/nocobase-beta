// SPDX-License-Identifier: Apache-2.0

import type {
  FieldSelectionFilterParams,
  FieldSelectionLookupScopeParams,
  FieldSelectionOptionScopeParams,
  FilterValue,
  JsonPrimitive,
  JsonValue,
  LookupListRequest,
  LookupRequester,
  LookupScopeCondition,
  LookupScopeEvaluationResult,
  OptionScopeRule,
  RuntimeScopeData,
  ScopeRuleOperator,
  SelectOptionItem,
} from './types';

export const EMPTY_FILTER: FilterValue = { logic: '$and', items: [] };
export const TABLE_COLUMN_FLOW_KEY = 'fieldSelectionFilterSettings';
export const FORM_ITEM_FLOW_KEY = 'fieldSelectionFilterFormItemSettings';
export const FIELD_DATA_SCOPE_FLOW_KEY = 'selectSettings';
export const FIELD_DATA_SCOPE_STEP_KEY = 'dataScope';
export const FIELD_OPTION_SCOPE_FLOW_KEY = 'fieldSelectionOptionFilterSettings';
export const FIELD_OPTION_SCOPE_STEP_KEY = 'optionScope';
export const FIELD_LOOKUP_SCOPE_FLOW_KEY = 'fieldSelectionLookupFilterSettings';
export const FIELD_LOOKUP_SCOPE_STEP_KEY = 'lookupScope';
export const V1_SCOPE_CONFIG_PROP = 'fieldSelectionScope';

const NUMERIC_TEXT_RE = /^-?\d+(\.\d+)?$/;
const LOOKUP_CACHE_TTL_MS = 2000;

type CacheEntry = {
  expiresAt: number;
  promise: Promise<unknown[]>;
};

const lookupRequestCache = new Map<string, CacheEntry>();

export function clearLookupRequestCache(): void {
  lookupRequestCache.clear();
}

export function cloneFilterParams(params?: FieldSelectionFilterParams): FieldSelectionFilterParams {
  return JSON.parse(JSON.stringify(params || { filter: EMPTY_FILTER })) as FieldSelectionFilterParams;
}

export function cloneOptionScopeParams(params?: FieldSelectionOptionScopeParams): FieldSelectionOptionScopeParams {
  return JSON.parse(JSON.stringify(params || {})) as FieldSelectionOptionScopeParams;
}

export function cloneLookupScopeParams(params?: FieldSelectionLookupScopeParams): FieldSelectionLookupScopeParams {
  return JSON.parse(JSON.stringify(params || {})) as FieldSelectionLookupScopeParams;
}

export function readPath(source: unknown, path?: string): unknown {
  if (!path || source === null || source === undefined) {
    return undefined;
  }

  const segments = path.split('.').filter(Boolean);
  if (segments.length === 0) {
    return undefined;
  }

  const readSegments = (current: unknown, index: number): unknown => {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (index >= segments.length) {
      return current;
    }
    if (Array.isArray(current)) {
      const mapped = current
        .map((item) => readSegments(item, index))
        .flatMap((item) => (Array.isArray(item) ? item : item !== undefined ? [item] : []));
      return mapped.length > 0 ? mapped : undefined;
    }
    if (typeof current !== 'object') {
      return undefined;
    }
    return readSegments((current as Record<string, unknown>)[segments[index]], index + 1);
  };

  return readSegments(source, 0);
}

export function readScopedPath(scope: RuntimeScopeData, rawPath?: string): unknown {
  if (!rawPath) {
    return undefined;
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('$root.')) {
    return readPath(scope.rootRecord, trimmed.slice('$root.'.length));
  }
  const fromLocal = readPath(scope.localRecord, trimmed);
  if (fromLocal !== undefined) {
    return fromLocal;
  }
  if (scope.rootRecord !== undefined && scope.rootRecord !== scope.localRecord) {
    return readPath(scope.rootRecord, trimmed);
  }
  return undefined;
}

export function isEmptyScopeValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every((item) => isEmptyScopeValue(item));
  }
  return false;
}

export function unwrapComparablePrimitive(value: unknown): JsonPrimitive | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const candidate = record.id ?? record.value ?? record.key ?? record.code ?? record.name;
    if (
      candidate === null ||
      typeof candidate === 'string' ||
      typeof candidate === 'number' ||
      typeof candidate === 'boolean'
    ) {
      return candidate;
    }
  }
  return undefined;
}

export function normalizeCompareKey(value: unknown): string {
  const primitive = unwrapComparablePrimitive(value);
  if (primitive !== undefined) {
    if (typeof primitive === 'number') {
      return `num:${String(primitive)}`;
    }
    if (typeof primitive === 'string' && NUMERIC_TEXT_RE.test(primitive.trim())) {
      return `num:${String(Number(primitive.trim()))}`;
    }
    return `${typeof primitive}:${String(primitive)}`;
  }
  if (value && typeof value === 'object') {
    return `obj:${JSON.stringify(value)}`;
  }
  return `undef:${String(value)}`;
}

export function valuesEqualNormalized(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) {
    return false;
  }
  return normalizeCompareKey(left) === normalizeCompareKey(right);
}

export function optionMatchesScope(optionValue: unknown, sourceValue: unknown): boolean {
  if (Array.isArray(sourceValue)) {
    return sourceValue.some((item) => optionMatchesScope(optionValue, item));
  }
  if (Array.isArray(optionValue)) {
    return optionValue.some((item) => optionMatchesScope(item, sourceValue));
  }
  return valuesEqualNormalized(optionValue, sourceValue);
}

function parseListInput(expected: unknown): unknown[] {
  if (Array.isArray(expected)) {
    return expected;
  }
  if (typeof expected === 'string') {
    return expected
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return expected === undefined ? [] : [expected];
}

export function evaluateRuleCondition(
  actualValue: unknown,
  operator: ScopeRuleOperator = '$eq',
  expectedValue?: unknown,
): boolean {
  if (operator === '$empty') {
    return isEmptyScopeValue(actualValue);
  }
  if (operator === '$notEmpty') {
    return !isEmptyScopeValue(actualValue);
  }
  if (isEmptyScopeValue(actualValue)) {
    return false;
  }

  switch (operator) {
    case '$eq':
      return optionMatchesScope(expectedValue, actualValue);
    case '$ne':
      return !optionMatchesScope(expectedValue, actualValue);
    case '$in': {
      const candidates = parseListInput(expectedValue);
      if (Array.isArray(actualValue)) {
        return actualValue.some((item) => candidates.some((candidate) => valuesEqualNormalized(item, candidate)));
      }
      return candidates.some((candidate) => valuesEqualNormalized(actualValue, candidate));
    }
    case '$notIn': {
      const candidates = parseListInput(expectedValue);
      if (Array.isArray(actualValue)) {
        return actualValue.every((item) => !candidates.some((candidate) => valuesEqualNormalized(item, candidate)));
      }
      return !candidates.some((candidate) => valuesEqualNormalized(actualValue, candidate));
    }
    case '$includes': {
      const needle = String(unwrapComparablePrimitive(expectedValue) ?? expectedValue ?? '');
      if (!needle) {
        return false;
      }
      if (Array.isArray(actualValue)) {
        return actualValue.some((item) => String(unwrapComparablePrimitive(item) ?? item ?? '').includes(needle));
      }
      return String(unwrapComparablePrimitive(actualValue) ?? actualValue ?? '').includes(needle);
    }
    default:
      return false;
  }
}

export function hasValidOptionRules(rules?: OptionScopeRule[]): rules is OptionScopeRule[] {
  return Array.isArray(rules) && rules.some((rule) => Boolean(rule?.sourceFieldPath?.trim()));
}

export function isOptionScopeConfigured(config?: FieldSelectionOptionScopeParams): boolean {
  if (!config) {
    return false;
  }
  const hasMetadataScope = Boolean(config.sourceFieldPath?.trim() && config.optionPath?.trim());
  return hasMetadataScope || hasValidOptionRules(config.rules);
}

export function filterOptionsByOptionScope<TOption extends Record<string, JsonValue | undefined>>(
  originalOptions: TOption[],
  config: FieldSelectionOptionScopeParams | undefined,
  scope: RuntimeScopeData,
): { configured: boolean; options: TOption[] } {
  if (!isOptionScopeConfigured(config) || !config) {
    return { configured: false, options: originalOptions };
  }

  let current = originalOptions;

  if (config.sourceFieldPath?.trim() && config.optionPath?.trim()) {
    const sourceValue = readScopedPath(scope, config.sourceFieldPath);
    if (!isEmptyScopeValue(sourceValue)) {
      current = current.filter((option) => optionMatchesScope(readPath(option, config.optionPath), sourceValue));
    } else if (config.unmatchedBehavior === 'empty') {
      current = [];
    }
  }

  if (hasValidOptionRules(config.rules)) {
    const activeRules = config.rules.filter((rule) => Boolean(rule?.sourceFieldPath?.trim()));
    const matchedAllowedKeys = new Set<string>();
    let matchedAnyRule = false;
    let anySourceHasValue = false;

    for (const rule of activeRules) {
      const sourceValue = readScopedPath(scope, rule.sourceFieldPath);
      if (!isEmptyScopeValue(sourceValue)) {
        anySourceHasValue = true;
      }
      if (evaluateRuleCondition(sourceValue, rule.operator || '$eq', rule.matchValue)) {
        matchedAnyRule = true;
        for (const allowed of rule.allowedValues || []) {
          matchedAllowedKeys.add(normalizeCompareKey(allowed));
        }
      }
    }

    if (matchedAnyRule) {
      current = current.filter((option) => matchedAllowedKeys.has(normalizeCompareKey(option.value)));
    } else {
      const unmatchedBehavior = config.unmatchedBehavior || 'allWhenEmpty';
      if (unmatchedBehavior === 'empty') {
        current = [];
      } else if (unmatchedBehavior === 'allWhenEmpty' && anySourceHasValue) {
        current = [];
      }
    }
  }

  return { configured: true, options: current };
}

export function valueExistsInOptions(
  value: unknown,
  options: Array<Record<string, JsonValue | undefined>>,
  targetKey = 'id',
): boolean {
  if (value === undefined || value === null || value === '') {
    return true;
  }
  const allowedKeys = new Set(options.map((option) => normalizeCompareKey(option.value)));
  const checkSingle = (item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      const candidate = record[targetKey] ?? record.value ?? record.id;
      return allowedKeys.has(normalizeCompareKey(candidate));
    }
    return allowedKeys.has(normalizeCompareKey(item));
  };

  if (Array.isArray(value)) {
    return value.every(checkSingle);
  }
  return checkSingle(value);
}

export function valueExistsInAllowedList(value: unknown, allowedValues: JsonPrimitive[], targetKey = 'id'): boolean {
  if (value === undefined || value === null || value === '') {
    return true;
  }
  const allowedKeys = new Set(allowedValues.map((item) => normalizeCompareKey(item)));
  const checkSingle = (item: unknown) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      const candidate = record[targetKey] ?? record.id ?? record.value;
      return allowedKeys.has(normalizeCompareKey(candidate));
    }
    return allowedKeys.has(normalizeCompareKey(item));
  };

  if (Array.isArray(value)) {
    return value.every(checkSingle);
  }
  return checkSingle(value);
}

function buildNestedFieldCondition(
  fieldPath: string,
  operatorClause: Record<string, unknown>,
): Record<string, unknown> {
  const parts = fieldPath.split('.').filter(Boolean);
  return parts.reduceRight<Record<string, unknown>>((acc, segment) => ({ [segment]: acc }), operatorClause);
}

function extractAppendPrefix(fieldPath?: string): string | undefined {
  if (!fieldPath) {
    return undefined;
  }
  const parts = fieldPath.trim().split('.').filter(Boolean);
  if (parts.length <= 1) {
    return undefined;
  }
  return parts.slice(0, -1).join('.');
}

function normalizeConditionFilterClause(
  condition: LookupScopeCondition,
  rawValue: unknown,
): Record<string, unknown> | null {
  const targetField = condition.targetField?.trim();
  if (!targetField) {
    return null;
  }
  const operator = condition.operator || '$eq';
  if (operator === '$empty') {
    return buildNestedFieldCondition(targetField, { $empty: true });
  }
  if (operator === '$notEmpty') {
    return buildNestedFieldCondition(targetField, { $notEmpty: true });
  }

  if (Array.isArray(rawValue)) {
    const primitives = rawValue
      .map((item) => unwrapComparablePrimitive(item))
      .filter((item): item is Exclude<JsonPrimitive, null> => item !== undefined && item !== null && item !== '');
    if (primitives.length === 0) {
      return null;
    }
    const listOp = operator === '$ne' || operator === '$notIn' ? '$notIn' : '$in';
    return buildNestedFieldCondition(targetField, { [listOp]: primitives });
  }

  if (operator === '$in' || operator === '$notIn') {
    const listValues = parseListInput(rawValue)
      .map((item) => unwrapComparablePrimitive(item))
      .filter((item): item is Exclude<JsonPrimitive, null> => item !== undefined && item !== null && item !== '');
    if (listValues.length === 0) {
      return null;
    }
    return buildNestedFieldCondition(targetField, { [operator]: listValues });
  }

  const primitive = unwrapComparablePrimitive(rawValue);
  if (primitive === undefined || primitive === null || primitive === '') {
    return null;
  }
  return buildNestedFieldCondition(targetField, { [operator]: primitive });
}

export function isLookupScopeConfigured(config?: FieldSelectionLookupScopeParams): boolean {
  if (!config || config.enabled === false) {
    return false;
  }
  return Boolean(config.sourceCollection?.trim() && config.valueField?.trim());
}

export function collectOptionAndLookupDependencyPaths(
  optionConfig?: FieldSelectionOptionScopeParams,
  lookupConfig?: FieldSelectionLookupScopeParams,
): string[] {
  const paths = new Set<string>();
  if (optionConfig?.sourceFieldPath?.trim()) {
    paths.add(optionConfig.sourceFieldPath.trim());
  }
  for (const rule of optionConfig?.rules || []) {
    if (rule?.sourceFieldPath?.trim()) {
      paths.add(rule.sourceFieldPath.trim());
    }
  }
  if (isLookupScopeConfigured(lookupConfig)) {
    for (const cond of lookupConfig?.conditions || []) {
      if ((cond.valueSource || 'field') === 'field' && cond.sourceFieldPath?.trim()) {
        paths.add(cond.sourceFieldPath.trim());
      }
    }
  }
  return Array.from(paths);
}

export function buildLookupQueryPlan(
  config: FieldSelectionLookupScopeParams | undefined,
  scope: RuntimeScopeData,
): { configured: boolean; blockedByEmptyDependency: boolean; request?: LookupListRequest } {
  if (!isLookupScopeConfigured(config) || !config?.sourceCollection || !config.valueField) {
    return { configured: false, blockedByEmptyDependency: false };
  }

  const sourceCollection = config.sourceCollection.trim();
  const valueField = config.valueField.trim();
  const labelField = (config.labelField || valueField).trim();
  const clauses: Record<string, unknown>[] = [];

  if (config.filter && Object.keys(config.filter).length > 0) {
    const items = config.filter.items;
    if (!Array.isArray(items) || items.length > 0) {
      clauses.push(config.filter);
    }
  }

  for (const cond of config.conditions || []) {
    if (!cond?.targetField?.trim()) {
      continue;
    }
    const operator = cond.operator || '$eq';
    const isFieldSource = (cond.valueSource || 'field') === 'field';
    const rawValue = isFieldSource ? readScopedPath(scope, cond.sourceFieldPath) : cond.constantValue;

    if (operator !== '$empty' && operator !== '$notEmpty' && isFieldSource && isEmptyScopeValue(rawValue)) {
      if (config.whenDependencyEmpty === 'empty') {
        return { configured: true, blockedByEmptyDependency: true };
      }
      continue;
    }

    const clause = normalizeConditionFilterClause(cond, rawValue);
    if (clause) {
      clauses.push(clause);
    }
  }

  const appendsSet = new Set<string>();
  const valueAppend = extractAppendPrefix(valueField);
  const labelAppend = extractAppendPrefix(labelField);
  if (valueAppend) {
    appendsSet.add(valueAppend);
  }
  if (labelAppend) {
    appendsSet.add(labelAppend);
  }

  const filter = clauses.length === 0 ? undefined : clauses.length === 1 ? clauses[0] : { $and: clauses };
  const pageSize = typeof config.pageSize === 'number' && config.pageSize > 0 ? Math.min(config.pageSize, 1000) : 200;

  return {
    configured: true,
    blockedByEmptyDependency: false,
    request: {
      collection: sourceCollection,
      dataSourceKey: config.dataSourceKey?.trim() || undefined,
      filter,
      appends: appendsSet.size > 0 ? Array.from(appendsSet) : undefined,
      pageSize,
    },
  };
}

export function extractDistinctLookupOptions(
  rows: unknown[],
  valueField: string,
  labelField?: string,
): { options: SelectOptionItem[]; allowedValues: JsonPrimitive[] } {
  const effectiveLabelField = (labelField || valueField).trim();
  const seenKeys = new Set<string>();
  const options: SelectOptionItem[] = [];
  const allowedValues: JsonPrimitive[] = [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      continue;
    }
    const rawVal = readPath(row, valueField);
    const rawLabel = readPath(row, effectiveLabelField);
    const valItems = Array.isArray(rawVal) ? rawVal : [rawVal];
    const labelItems = Array.isArray(rawLabel) ? rawLabel : [rawLabel];

    valItems.forEach((valItem, index) => {
      const primitiveVal = unwrapComparablePrimitive(valItem);
      if (primitiveVal === undefined || primitiveVal === null || primitiveVal === '') {
        return;
      }
      const key = normalizeCompareKey(primitiveVal);
      if (seenKeys.has(key)) {
        return;
      }
      seenKeys.add(key);

      const pairedLabelCandidate = labelItems[index] ?? labelItems[0] ?? primitiveVal;
      const primitiveLabel = unwrapComparablePrimitive(pairedLabelCandidate);
      const labelText =
        primitiveLabel !== undefined && primitiveLabel !== null ? String(primitiveLabel) : String(primitiveVal);

      options.push({
        label: labelText,
        value: primitiveVal,
      });
      allowedValues.push(primitiveVal);
    });
  }

  return { options, allowedValues };
}

export async function evaluateLookupScope(
  requester: LookupRequester,
  config: FieldSelectionLookupScopeParams | undefined,
  scope: RuntimeScopeData,
): Promise<LookupScopeEvaluationResult> {
  const plan = buildLookupQueryPlan(config, scope);
  if (!plan.configured) {
    return {
      configured: false,
      blockedByEmptyDependency: false,
      options: [],
      allowedValues: [],
    };
  }

  if (plan.blockedByEmptyDependency || !plan.request || !config?.valueField) {
    return {
      configured: true,
      blockedByEmptyDependency: true,
      options: [],
      allowedValues: [],
    };
  }

  const cacheKey = JSON.stringify(plan.request);
  const now = Date.now();
  let cached = lookupRequestCache.get(cacheKey);
  if (!cached || cached.expiresAt <= now) {
    const promise = requester(plan.request).catch((err) => {
      lookupRequestCache.delete(cacheKey);
      throw err;
    });
    cached = {
      expiresAt: now + LOOKUP_CACHE_TTL_MS,
      promise,
    };
    lookupRequestCache.set(cacheKey, cached);
  }

  const rows = await cached.promise;
  const extracted = extractDistinctLookupOptions(rows, config.valueField.trim(), config.labelField);
  return {
    configured: true,
    blockedByEmptyDependency: false,
    options: extracted.options,
    allowedValues: extracted.allowedValues,
  };
}
