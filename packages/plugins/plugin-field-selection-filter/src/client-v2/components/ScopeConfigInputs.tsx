// SPDX-License-Identifier: Apache-2.0

import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { FilterGroup, VariableFilterItem } from '@nocobase/client-v2';
import {
  CollectionField,
  createCollectionContextMeta,
  createCurrentRecordMetaFactory,
  createEphemeralContext,
  FlowModel,
  useFlowSettingsContext,
} from '@nocobase/flow-engine';
import { AutoComplete, Button, Card, Input, Select, Skeleton, Space } from 'antd';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  FilterValue,
  JsonPrimitive,
  JsonValue,
  LookupScopeCondition,
  OptionScopeRule,
  ScopeRuleOperator,
} from '../../shared/types';
import { useT } from '../locale';

export type CollectionFieldInfo = {
  name?: string;
  title?: string;
  interface?: string;
  target?: string;
  targetCollection?: CollectionInfo;
  enum?: Array<Record<string, JsonValue>>;
  uiSchema?: {
    enum?: Array<Record<string, JsonValue>>;
  };
  options?: {
    enum?: Array<Record<string, JsonValue>>;
    uiSchema?: {
      enum?: Array<Record<string, JsonValue>>;
    };
  };
  isAssociationField?: () => boolean;
};

export type CollectionInfo = {
  name?: string;
  title?: string;
  filterTargetKey?: string;
  dataSourceKey?: string;
  getFields?: () => CollectionFieldInfo[];
  getField?: (name: string) => CollectionFieldInfo | undefined;
};

type DataSourceInfo = {
  key?: string;
  getCollections?: () => CollectionInfo[];
  getCollection?: (name: string) => CollectionInfo | undefined;
};

type DataSourceManagerInfo = {
  getDataSource?: (key?: string) => DataSourceInfo | undefined;
  getCollections?: (dataSourceKey?: string) => CollectionInfo[];
  getCollection?: (dataSourceKeyOrName: string, collectionName?: string) => CollectionInfo | undefined;
};

type ModelWithContextLike = FlowModel & {
  collectionField?: CollectionFieldInfo;
  subModels?: {
    field?: FlowModel & { collectionField?: CollectionFieldInfo };
  };
};

type PathSuggestionOption = {
  label: string;
  value: string;
};

function resolveContainerCollectionField(model?: ModelWithContextLike): CollectionFieldInfo | undefined {
  const nestedField = model?.subModels?.field;
  const nestedModel = nestedField instanceof FlowModel ? nestedField : undefined;
  return (
    (model?.context?.collectionField as CollectionFieldInfo | undefined) ||
    model?.collectionField ||
    (nestedModel?.context?.collectionField as CollectionFieldInfo | undefined) ||
    nestedModel?.collectionField
  );
}

function resolveContainerCollection(model?: FlowModel): CollectionInfo | undefined {
  const ctx = model?.context as Record<string, unknown> | undefined;
  const blockModel = ctx?.blockModel as { collection?: CollectionInfo } | undefined;
  return (ctx?.collection as CollectionInfo | undefined) || blockModel?.collection;
}

function resolveDataSourceKey(model?: FlowModel): string {
  const collection = resolveContainerCollection(model);
  return collection?.dataSourceKey || 'main';
}

function listCollectionsFromModel(model?: FlowModel, dataSourceKey?: string): CollectionInfo[] {
  const ctx = model?.context as Record<string, unknown> | undefined;
  const dsm = ctx?.dataSourceManager as DataSourceManagerInfo | undefined;
  if (!dsm) {
    return [];
  }
  const dsKey = dataSourceKey || resolveDataSourceKey(model);
  const ds = dsm.getDataSource?.(dsKey);
  if (ds?.getCollections) {
    return ds.getCollections() || [];
  }
  if (dsm.getCollections) {
    return dsm.getCollections(dsKey) || [];
  }
  return [];
}

function getCollectionByName(
  model: FlowModel | undefined,
  collectionName?: string,
  dataSourceKey?: string,
): CollectionInfo | undefined {
  if (!collectionName) {
    return undefined;
  }
  const ctx = model?.context as Record<string, unknown> | undefined;
  const dsm = ctx?.dataSourceManager as DataSourceManagerInfo | undefined;
  if (!dsm) {
    return undefined;
  }
  const dsKey = dataSourceKey || resolveDataSourceKey(model);
  const ds = dsm.getDataSource?.(dsKey);
  if (ds?.getCollection) {
    return ds.getCollection(collectionName);
  }
  return dsm.getCollection?.(dsKey, collectionName) || dsm.getCollection?.(collectionName);
}

export function buildFieldPathOptions(collection?: CollectionInfo, includeNested = true): PathSuggestionOption[] {
  const fields = collection?.getFields?.() || [];
  const options: PathSuggestionOption[] = [];
  const seen = new Set<string>();

  const pushOption = (value: string, label: string) => {
    if (!value || seen.has(value)) {
      return;
    }
    seen.add(value);
    options.push({ value, label });
  };

  for (const field of fields) {
    if (!field?.name) {
      continue;
    }
    const baseLabel = field.title ? `${field.title} (${field.name})` : field.name;
    pushOption(field.name, baseLabel);

    if (includeNested && field.targetCollection?.getFields) {
      for (const subField of field.targetCollection.getFields()) {
        if (!subField?.name) {
          continue;
        }
        const nestedPath = `${field.name}.${subField.name}`;
        const nestedLabel = `${field.title || field.name} / ${subField.title || subField.name} (${nestedPath})`;
        pushOption(nestedPath, nestedLabel);
      }
    }
  }

  return options;
}

function buildFallbackFilterModel(sourceModel: FlowModel, collectionField?: CollectionFieldInfo): FlowModel {
  const filterModel = new FlowModel({
    uid: `${sourceModel.uid}-field-selection-filter-context`,
    flowEngine: sourceModel.flowEngine,
  });
  filterModel.context.addDelegate(sourceModel.context);
  filterModel.context.defineProperty('collection', {
    get: () => collectionField?.targetCollection,
    cache: false,
  });
  return filterModel;
}

export function DataScopeFilterInput(props: { value?: FilterValue; onChange?: (value: FilterValue) => void }) {
  const flowContext = useFlowSettingsContext<ModelWithContextLike>();
  const model = flowContext.model;
  const collectionField = resolveContainerCollectionField(model);
  const nestedField = model?.subModels?.field;
  const sourceModel = nestedField instanceof FlowModel ? nestedField : model;
  const [scopedModel, setScopedModel] = useState<FlowModel | null>(null);
  const [hasEphemeralMeta, setHasEphemeralMeta] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const setupScopedModel = async () => {
      const sourceCollection = resolveContainerCollection(model);
      const targetCollection = (collectionField as CollectionField | undefined)?.targetCollection ?? null;
      if (!sourceCollection || !targetCollection || typeof createEphemeralContext !== 'function') {
        if (!cancelled) {
          setHasEphemeralMeta(false);
          setScopedModel(buildFallbackFilterModel(sourceModel, collectionField));
        }
        return;
      }

      try {
        const getTarget = () => (collectionField as CollectionField | undefined)?.targetCollection ?? null;
        const getSource = () => (resolveContainerCollection(model) as ReturnType<typeof getTarget>) ?? null;
        const scopedContext = await createEphemeralContext(model.context, {
          defineProperties: {
            collection: {
              get: getTarget,
              meta: createCollectionContextMeta(getTarget, 'Current collection'),
            },
            record: {
              get: () => undefined,
              meta: createCurrentRecordMetaFactory(model.context, getSource),
            },
          },
        });
        if (cancelled) {
          return;
        }
        const proxiedModel = new Proxy(sourceModel, {
          get(target, key, receiver) {
            if (key === 'context') {
              return scopedContext;
            }
            const val = Reflect.get(target, key, receiver);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
        setHasEphemeralMeta(true);
        setScopedModel(proxiedModel);
      } catch {
        if (!cancelled) {
          setHasEphemeralMeta(false);
          setScopedModel(buildFallbackFilterModel(sourceModel, collectionField));
        }
      }
    };

    setupScopedModel();

    return () => {
      cancelled = true;
    };
  }, [collectionField, model, sourceModel]);

  const rightMetaTree = useCallback(() => scopedModel?.context.getPropertyMetaTree?.() ?? [], [scopedModel]);

  if (!scopedModel) {
    return <Skeleton.Input active size="small" />;
  }

  return (
    <FilterGroup
      value={props.value}
      onChange={props.onChange}
      FilterItem={(filterItemProps) => (
        <VariableFilterItem
          {...filterItemProps}
          model={scopedModel}
          rightAsVariable
          rightMetaTree={hasEphemeralMeta ? rightMetaTree : undefined}
        />
      )}
    />
  );
}

function buildRuleOperators(t: (key: string) => string): Array<{ label: string; value: ScopeRuleOperator }> {
  return [
    { label: t('Equals'), value: '$eq' },
    { label: t('Not equals'), value: '$ne' },
    { label: t('In list (comma separated)'), value: '$in' },
    { label: t('Not in list (comma separated)'), value: '$notIn' },
    { label: t('Contains'), value: '$includes' },
    { label: t('Is empty'), value: '$empty' },
    { label: t('Is not empty'), value: '$notEmpty' },
  ];
}

export function OptionRulesInput(props: { value?: OptionScopeRule[]; onChange?: (value: OptionScopeRule[]) => void }) {
  const t = useT();
  const flowContext = useFlowSettingsContext<ModelWithContextLike>();
  const rules = Array.isArray(props.value) ? props.value : [];
  const collection = resolveContainerCollection(flowContext.model);
  const collectionField = resolveContainerCollectionField(flowContext.model);
  const sourceFieldOptions = useMemo(() => buildFieldPathOptions(collection, true), [collection]);
  const operatorOptions = useMemo(() => buildRuleOperators(t), [t]);

  const enumChoiceOptions = useMemo(() => {
    const rawEnum =
      collectionField?.uiSchema?.enum ||
      collectionField?.enum ||
      collectionField?.options?.uiSchema?.enum ||
      collectionField?.options?.enum ||
      [];
    return rawEnum
      .filter((item) => item && item.value !== undefined && item.value !== null)
      .map((item) => ({
        label: String(item.label ?? item.value),
        value: item.value as string | number,
      }));
  }, [collectionField]);

  const updateRule = (index: number, patch: Partial<OptionScopeRule>) => {
    const next = rules.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
    props.onChange?.(next);
  };

  const removeRule = (index: number) => {
    props.onChange?.(rules.filter((_, idx) => idx !== index));
  };

  const addRule = () => {
    props.onChange?.([
      ...rules,
      {
        sourceFieldPath: '',
        operator: '$eq',
        matchValue: '',
        allowedValues: [],
      },
    ]);
  };

  return (
    <section aria-label={t('Condition rules')}>
      <Space direction="vertical" style={{ width: '100%' }} size="small">
        {rules.map((rule, index) => {
          const operator = rule.operator || '$eq';
          const hideMatchValue = operator === '$empty' || operator === '$notEmpty';
          return (
            <Card key={index} size="small">
              <Space direction="vertical" style={{ width: '100%' }} size={8}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <AutoComplete
                    style={{ flex: '1 1 200px', minWidth: 180 }}
                    options={sourceFieldOptions}
                    value={rule.sourceFieldPath || ''}
                    placeholder={t('Source field (e.g. division or department.division)')}
                    aria-label={t('Source field path')}
                    filterOption={(inputValue, option) =>
                      String(option?.label ?? '')
                        .toLowerCase()
                        .includes(inputValue.toLowerCase()) ||
                      String(option?.value ?? '')
                        .toLowerCase()
                        .includes(inputValue.toLowerCase())
                    }
                    onChange={(nextPath) => updateRule(index, { sourceFieldPath: nextPath })}
                  />
                  <Select
                    style={{ width: 170 }}
                    options={operatorOptions}
                    value={operator}
                    aria-label={t('Operator')}
                    onChange={(nextOp: ScopeRuleOperator) => updateRule(index, { operator: nextOp })}
                  />
                  {!hideMatchValue && (
                    <Input
                      style={{ flex: '1 1 150px', minWidth: 130 }}
                      value={rule.matchValue == null ? '' : String(rule.matchValue)}
                      placeholder={t('Match value')}
                      aria-label={t('Match value')}
                      onChange={(e) => updateRule(index, { matchValue: e.target.value })}
                    />
                  )}
                  <Button
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={t('Remove rule')}
                    onClick={() => removeRule(index)}
                  />
                </div>
                <Select
                  mode="multiple"
                  allowClear
                  style={{ width: '100%' }}
                  options={enumChoiceOptions}
                  value={(rule.allowedValues || []) as Array<string | number>}
                  placeholder={t('Allowed options when condition matches')}
                  aria-label={t('Allowed options when condition matches')}
                  onChange={(nextValues: Array<string | number>) =>
                    updateRule(index, { allowedValues: nextValues as JsonPrimitive[] })
                  }
                />
              </Space>
            </Card>
          );
        })}
        <Button type="dashed" block icon={<PlusOutlined />} onClick={addRule}>
          {t('Add condition rule')}
        </Button>
      </Space>
    </section>
  );
}

export function CollectionNameSelectInput(props: { value?: string; onChange?: (value: string) => void }) {
  const t = useT();
  const flowContext = useFlowSettingsContext<ModelWithContextLike>();
  const collections = useMemo(() => listCollectionsFromModel(flowContext.model), [flowContext.model]);
  const options = useMemo(
    () =>
      collections
        .filter((col): col is CollectionInfo & { name: string } => Boolean(col?.name))
        .map((col) => ({
          value: col.name,
          label: col.title ? `${col.title} (${col.name})` : col.name,
        })),
    [collections],
  );

  return (
    <AutoComplete
      style={{ width: '100%' }}
      options={options}
      value={props.value || ''}
      placeholder={t('Select or enter source collection (e.g. departments)')}
      aria-label={t('Source collection')}
      filterOption={(inputValue, option) =>
        String(option?.label ?? '')
          .toLowerCase()
          .includes(inputValue.toLowerCase()) ||
        String(option?.value ?? '')
          .toLowerCase()
          .includes(inputValue.toLowerCase())
      }
      onChange={(next) => props.onChange?.(next)}
    />
  );
}

export function TargetCollectionFieldInput(props: {
  sourceCollection?: string;
  value?: string;
  placeholder?: string;
  onChange?: (value: string) => void;
}) {
  const flowContext = useFlowSettingsContext<ModelWithContextLike>();
  const targetCollection = useMemo(
    () => getCollectionByName(flowContext.model, props.sourceCollection),
    [flowContext.model, props.sourceCollection],
  );
  const options = useMemo(() => buildFieldPathOptions(targetCollection, true), [targetCollection]);

  return (
    <AutoComplete
      style={{ width: '100%' }}
      options={options}
      value={props.value || ''}
      placeholder={props.placeholder}
      filterOption={(inputValue, option) =>
        String(option?.label ?? '')
          .toLowerCase()
          .includes(inputValue.toLowerCase()) ||
        String(option?.value ?? '')
          .toLowerCase()
          .includes(inputValue.toLowerCase())
      }
      onChange={(next) => props.onChange?.(next)}
    />
  );
}

export function LookupConditionsInput(props: {
  sourceCollection?: string;
  value?: LookupScopeCondition[];
  onChange?: (value: LookupScopeCondition[]) => void;
}) {
  const t = useT();
  const flowContext = useFlowSettingsContext<ModelWithContextLike>();
  const conditions = Array.isArray(props.value) ? props.value : [];
  const currentCollection = resolveContainerCollection(flowContext.model);
  const targetCollection = useMemo(
    () => getCollectionByName(flowContext.model, props.sourceCollection),
    [flowContext.model, props.sourceCollection],
  );
  const targetFieldOptions = useMemo(() => buildFieldPathOptions(targetCollection, true), [targetCollection]);
  const sourceFieldOptions = useMemo(() => buildFieldPathOptions(currentCollection, true), [currentCollection]);
  const operatorOptions = useMemo(() => buildRuleOperators(t), [t]);
  const valueSourceOptions = useMemo(
    () => [
      { label: t('Current record / form field'), value: 'field' as const },
      { label: t('Constant value'), value: 'constant' as const },
    ],
    [t],
  );

  const updateCondition = (index: number, patch: Partial<LookupScopeCondition>) => {
    const next = conditions.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
    props.onChange?.(next);
  };

  const removeCondition = (index: number) => {
    props.onChange?.(conditions.filter((_, idx) => idx !== index));
  };

  const addCondition = () => {
    props.onChange?.([
      ...conditions,
      {
        targetField: '',
        operator: '$eq',
        valueSource: 'field',
        sourceFieldPath: '',
      },
    ]);
  };

  return (
    <section aria-label={t('Lookup scope conditions')}>
      <Space direction="vertical" style={{ width: '100%' }} size="small">
        {conditions.map((cond, index) => {
          const operator = cond.operator || '$eq';
          const valueSource = cond.valueSource || 'field';
          const hideValue = operator === '$empty' || operator === '$notEmpty';
          return (
            <Card key={index} size="small">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <AutoComplete
                  style={{ flex: '1 1 170px', minWidth: 150 }}
                  options={targetFieldOptions}
                  value={cond.targetField || ''}
                  placeholder={t('Source collection field (e.g. division)')}
                  aria-label={t('Source collection field')}
                  filterOption={(inputValue, option) =>
                    String(option?.label ?? '')
                      .toLowerCase()
                      .includes(inputValue.toLowerCase()) ||
                    String(option?.value ?? '')
                      .toLowerCase()
                      .includes(inputValue.toLowerCase())
                  }
                  onChange={(next) => updateCondition(index, { targetField: next })}
                />
                <Select
                  style={{ width: 150 }}
                  options={operatorOptions}
                  value={operator}
                  aria-label={t('Operator')}
                  onChange={(nextOp: ScopeRuleOperator) => updateCondition(index, { operator: nextOp })}
                />
                {!hideValue && (
                  <>
                    <Select
                      style={{ width: 170 }}
                      options={valueSourceOptions}
                      value={valueSource}
                      aria-label={t('Value source')}
                      onChange={(nextSource: 'field' | 'constant') =>
                        updateCondition(index, { valueSource: nextSource })
                      }
                    />
                    {valueSource === 'field' ? (
                      <AutoComplete
                        style={{ flex: '1 1 180px', minWidth: 160 }}
                        options={sourceFieldOptions}
                        value={cond.sourceFieldPath || ''}
                        placeholder={t('Current field (e.g. division or department.division)')}
                        aria-label={t('Source field path')}
                        filterOption={(inputValue, option) =>
                          String(option?.label ?? '')
                            .toLowerCase()
                            .includes(inputValue.toLowerCase()) ||
                          String(option?.value ?? '')
                            .toLowerCase()
                            .includes(inputValue.toLowerCase())
                        }
                        onChange={(next) => updateCondition(index, { sourceFieldPath: next })}
                      />
                    ) : (
                      <Input
                        style={{ flex: '1 1 160px', minWidth: 140 }}
                        value={cond.constantValue == null ? '' : String(cond.constantValue)}
                        placeholder={t('Constant value')}
                        aria-label={t('Constant value')}
                        onChange={(e) => updateCondition(index, { constantValue: e.target.value })}
                      />
                    )}
                  </>
                )}
                <Button
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  aria-label={t('Remove condition')}
                  onClick={() => removeCondition(index)}
                />
              </div>
            </Card>
          );
        })}
        <Button type="dashed" block icon={<PlusOutlined />} onClick={addCondition}>
          {t('Add lookup condition')}
        </Button>
      </Space>
    </section>
  );
}
