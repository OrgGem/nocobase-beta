// SPDX-License-Identifier: Apache-2.0

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type FilterValue = Record<string, JsonValue>;

export type SelectOptionItem = {
  label?: JsonValue;
  value: JsonPrimitive;
  color?: string;
  [key: string]: JsonValue | undefined;
};

export type ScopeRuleOperator = '$eq' | '$ne' | '$in' | '$notIn' | '$includes' | '$empty' | '$notEmpty';

export type UnmatchedScopeBehavior = 'allWhenEmpty' | 'empty' | 'all';

export type DependencyEmptyBehavior = 'all' | 'empty';

export type OptionScopeRule = {
  sourceFieldPath: string;
  operator?: ScopeRuleOperator;
  matchValue?: JsonValue;
  allowedValues?: JsonPrimitive[];
};

export type FieldSelectionFilterParams = {
  filter?: FilterValue;
};

export type FieldSelectionOptionScopeParams = {
  sourceFieldPath?: string;
  optionPath?: string;
  rules?: OptionScopeRule[];
  unmatchedBehavior?: UnmatchedScopeBehavior;
  clearInvalidValue?: boolean;
};

export type LookupScopeCondition = {
  targetField: string;
  operator?: ScopeRuleOperator;
  valueSource?: 'field' | 'constant';
  sourceFieldPath?: string;
  constantValue?: JsonValue;
};

export type FieldSelectionLookupScopeParams = {
  enabled?: boolean;
  dataSourceKey?: string;
  sourceCollection?: string;
  valueField?: string;
  labelField?: string;
  conditions?: LookupScopeCondition[];
  filter?: FilterValue;
  whenDependencyEmpty?: DependencyEmptyBehavior;
  clearInvalidValue?: boolean;
  pageSize?: number;
};

export type V1FieldSelectionScopeConfig = {
  mode?: 'none' | 'optionScope' | 'lookupScope';
  optionScope?: FieldSelectionOptionScopeParams;
  lookupScope?: FieldSelectionLookupScopeParams;
};

export type RuntimeScopeData = {
  localRecord?: unknown;
  rootRecord?: unknown;
};

export type LookupListRequest = {
  collection: string;
  dataSourceKey?: string;
  filter?: Record<string, unknown>;
  appends?: string[];
  pageSize: number;
};

export type LookupRequester = (request: LookupListRequest) => Promise<unknown[]>;

export type LookupScopeEvaluationResult = {
  configured: boolean;
  blockedByEmptyDependency: boolean;
  options: SelectOptionItem[];
  allowedValues: JsonPrimitive[];
};
