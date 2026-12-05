// SPDX-License-Identifier: Apache-2.0

import { DeleteOutlined, FilterOutlined, PlusOutlined } from '@ant-design/icons';
import type { Field } from '@formily/core';
import { observer, useField, useFieldSchema, useForm } from '@formily/react';
import {
  ACLContext,
  CollectionFieldProvider,
  SchemaSettingsItem,
  useACLContext,
  useAPIClient,
  useCollection,
  useCollection_deprecated,
  useCollectionField,
  useCollectionManager,
  useCollectionManager_deprecated,
  useColumnSchema,
  useCompile,
  useDesignable,
  useRecord,
} from '@nocobase/client';
import { AutoComplete, Button, Card, Form, Input, Modal, Radio, Select, Space, Switch } from 'antd';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collectOptionAndLookupDependencyPaths,
  evaluateLookupScope,
  filterOptionsByOptionScope,
  isLookupScopeConfigured,
  isOptionScopeConfigured,
  normalizeCompareKey,
  readScopedPath,
  V1_SCOPE_CONFIG_PROP,
  valueExistsInAllowedList,
  valueExistsInOptions,
} from '../shared/scopeEngine';
import type {
  FieldSelectionLookupScopeParams,
  FieldSelectionOptionScopeParams,
  JsonPrimitive,
  JsonValue,
  LookupListRequest,
  LookupScopeCondition,
  OptionScopeRule,
  RuntimeScopeData,
  ScopeRuleOperator,
  SelectOptionItem,
  V1FieldSelectionScopeConfig,
} from '../shared/types';
import { useV1T } from './locale';

type V1FieldMeta = {
  name?: string;
  interface?: string;
  type?: string;
  target?: string;
  targetKey?: string;
  uiSchema?: {
    title?: string;
    enum?: Array<Record<string, JsonValue>>;
  };
};

type V1CollectionMeta = {
  name?: string;
  title?: string;
  filterTargetKey?: string;
  fields?: V1FieldMeta[];
};

type SchemaLike = {
  name?: string | number;
  'x-uid'?: string;
  'x-read-pretty'?: boolean;
  'x-collection-field'?: string;
  'x-component-props'?: Record<string, unknown>;
};

const ENUM_INTERFACES = ['select', 'multipleSelect', 'radioGroup', 'checkboxGroup'];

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

function buildV1FieldPathSuggestions(
  collectionName: string | undefined,
  getCollectionFields: (name: string) => V1FieldMeta[],
): Array<{ label: string; value: string }> {
  if (!collectionName) {
    return [];
  }
  const fields = getCollectionFields(collectionName) || [];
  const options: Array<{ label: string; value: string }> = [];
  const seen = new Set<string>();

  const add = (value: string, label: string) => {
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
    const title = field.uiSchema?.title || field.name;
    add(field.name, `${title} (${field.name})`);
    if (field.target) {
      const subFields = getCollectionFields(field.target) || [];
      for (const subField of subFields) {
        if (!subField?.name) {
          continue;
        }
        const nestedPath = `${field.name}.${subField.name}`;
        const subTitle = subField.uiSchema?.title || subField.name;
        add(nestedPath, `${title} / ${subTitle} (${nestedPath})`);
      }
    }
  }
  return options;
}

function V1ScopeSettingsModal(props: {
  open: boolean;
  initialConfig?: V1FieldSelectionScopeConfig;
  currentCollectionName?: string;
  collectionField?: V1FieldMeta;
  onCancel: () => void;
  onSave: (nextConfig: V1FieldSelectionScopeConfig) => void;
}) {
  const t = useV1T();
  const { collections = [], getCollectionFields } = useCollectionManager_deprecated();
  const isEnumField = Boolean(
    props.collectionField?.interface && ENUM_INTERFACES.includes(props.collectionField.interface),
  );

  const [mode, setMode] = useState<'none' | 'optionScope' | 'lookupScope'>(() => {
    if (props.initialConfig?.mode) {
      return props.initialConfig.mode;
    }
    if (isLookupScopeConfigured(props.initialConfig?.lookupScope)) {
      return 'lookupScope';
    }
    if (isOptionScopeConfigured(props.initialConfig?.optionScope)) {
      return 'optionScope';
    }
    return isEnumField ? 'optionScope' : 'lookupScope';
  });

  const [optionScope, setOptionScope] = useState<FieldSelectionOptionScopeParams>(() => ({
    unmatchedBehavior: 'allWhenEmpty',
    clearInvalidValue: true,
    rules: [],
    ...(props.initialConfig?.optionScope || {}),
  }));

  const [lookupScope, setLookupScope] = useState<FieldSelectionLookupScopeParams>(() => ({
    enabled: true,
    whenDependencyEmpty: 'all',
    clearInvalidValue: true,
    conditions: [],
    ...(props.initialConfig?.lookupScope || {}),
  }));

  const collectionOptions = useMemo(
    () =>
      (collections as V1CollectionMeta[])
        .filter((col): col is V1CollectionMeta & { name: string } => Boolean(col?.name))
        .map((col) => ({
          value: col.name,
          label: col.title ? `${col.title} (${col.name})` : col.name,
        })),
    [collections],
  );

  const currentFieldOptions = useMemo(
    () => buildV1FieldPathSuggestions(props.currentCollectionName, getCollectionFields),
    [getCollectionFields, props.currentCollectionName],
  );

  const lookupTargetFieldOptions = useMemo(
    () => buildV1FieldPathSuggestions(lookupScope.sourceCollection, getCollectionFields),
    [getCollectionFields, lookupScope.sourceCollection],
  );

  const enumChoiceOptions = useMemo(() => {
    const rawEnum = props.collectionField?.uiSchema?.enum || [];
    return rawEnum
      .filter((item) => item && item.value !== undefined && item.value !== null)
      .map((item) => ({
        label: String(item.label ?? item.value),
        value: item.value as string | number,
      }));
  }, [props.collectionField]);

  const operatorOptions = useMemo(() => buildRuleOperators(t), [t]);

  const updateOptionRule = (index: number, patch: Partial<OptionScopeRule>) => {
    const currentRules = optionScope.rules || [];
    setOptionScope({
      ...optionScope,
      rules: currentRules.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    });
  };

  const updateLookupCondition = (index: number, patch: Partial<LookupScopeCondition>) => {
    const currentConds = lookupScope.conditions || [];
    setLookupScope({
      ...lookupScope,
      conditions: currentConds.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    });
  };

  const handleConfirm = () => {
    if (mode === 'none') {
      props.onSave({ mode: 'none' });
      return;
    }
    if (mode === 'optionScope') {
      props.onSave({
        mode: 'optionScope',
        optionScope,
      });
      return;
    }
    props.onSave({
      mode: 'lookupScope',
      lookupScope: {
        ...lookupScope,
        enabled: true,
      },
    });
  };

  return (
    <Modal
      open={props.open}
      width={780}
      title={t('Set field selection filter')}
      onCancel={props.onCancel}
      onOk={handleConfirm}
      destroyOnClose
    >
      <Form layout="vertical">
        <Form.Item label={t('Filter mode')}>
          <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
            <Radio.Button value="none">{t('Disabled')}</Radio.Button>
            {isEnumField && <Radio.Button value="optionScope">{t('Enum option filter')}</Radio.Button>}
            <Radio.Button value="lookupScope">{t('Collection lookup filter')}</Radio.Button>
          </Radio.Group>
        </Form.Item>

        {mode === 'optionScope' && (
          <Space direction="vertical" style={{ width: '100%' }} size="middle">
            <Form.Item label={t('Condition rules')}>
              <Space direction="vertical" style={{ width: '100%' }} size="small">
                {(optionScope.rules || []).map((rule, idx) => {
                  const op = rule.operator || '$eq';
                  const hideMatch = op === '$empty' || op === '$notEmpty';
                  return (
                    <Card key={idx} size="small">
                      <Space direction="vertical" style={{ width: '100%' }} size={8}>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <AutoComplete
                            style={{ flex: '1 1 200px', minWidth: 180 }}
                            options={currentFieldOptions}
                            value={rule.sourceFieldPath || ''}
                            placeholder={t('Source field (e.g. division or department.division)')}
                            aria-label={t('Source field path')}
                            onChange={(val) => updateOptionRule(idx, { sourceFieldPath: val })}
                          />
                          <Select
                            style={{ width: 170 }}
                            options={operatorOptions}
                            value={op}
                            aria-label={t('Operator')}
                            onChange={(nextOp: ScopeRuleOperator) => updateOptionRule(idx, { operator: nextOp })}
                          />
                          {!hideMatch && (
                            <Input
                              style={{ flex: '1 1 140px', minWidth: 120 }}
                              value={rule.matchValue == null ? '' : String(rule.matchValue)}
                              placeholder={t('Match value')}
                              aria-label={t('Match value')}
                              onChange={(e) => updateOptionRule(idx, { matchValue: e.target.value })}
                            />
                          )}
                          <Button
                            type="text"
                            danger
                            icon={<DeleteOutlined />}
                            aria-label={t('Remove rule')}
                            onClick={() =>
                              setOptionScope({
                                ...optionScope,
                                rules: (optionScope.rules || []).filter((_, i) => i !== idx),
                              })
                            }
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
                          onChange={(vals: Array<string | number>) =>
                            updateOptionRule(idx, { allowedValues: vals as JsonPrimitive[] })
                          }
                        />
                      </Space>
                    </Card>
                  );
                })}
                <Button
                  type="dashed"
                  block
                  icon={<PlusOutlined />}
                  onClick={() =>
                    setOptionScope({
                      ...optionScope,
                      rules: [
                        ...(optionScope.rules || []),
                        { sourceFieldPath: '', operator: '$eq', matchValue: '', allowedValues: [] },
                      ],
                    })
                  }
                >
                  {t('Add condition rule')}
                </Button>
              </Space>
            </Form.Item>

            <Form.Item label={t('When no rule matches')}>
              <Select
                value={optionScope.unmatchedBehavior || 'allWhenEmpty'}
                onChange={(val) => setOptionScope({ ...optionScope, unmatchedBehavior: val })}
                options={[
                  { label: t('Show all options only when source field is empty'), value: 'allWhenEmpty' },
                  { label: t('Hide all options until a rule matches'), value: 'empty' },
                  { label: t('Show all options'), value: 'all' },
                ]}
              />
            </Form.Item>

            <Form.Item label={t('Source field path (optional option-metadata match)')}>
              <Input
                value={optionScope.sourceFieldPath || ''}
                placeholder={t('Example: city or city.id')}
                onChange={(e) => setOptionScope({ ...optionScope, sourceFieldPath: e.target.value })}
              />
            </Form.Item>

            <Form.Item label={t('Option scope path (optional option-metadata match)')}>
              <Input
                value={optionScope.optionPath || ''}
                placeholder={t('Example: city or cityId on each enum option')}
                onChange={(e) => setOptionScope({ ...optionScope, optionPath: e.target.value })}
              />
            </Form.Item>

            <Form.Item label={t('Clear value when it is outside the filtered options')} valuePropName="checked">
              <Switch
                checked={optionScope.clearInvalidValue !== false}
                onChange={(checked) => setOptionScope({ ...optionScope, clearInvalidValue: checked })}
              />
            </Form.Item>
          </Space>
        )}

        {mode === 'lookupScope' && (
          <Space direction="vertical" style={{ width: '100%' }} size="middle">
            <Form.Item label={t('Source collection')}>
              <AutoComplete
                options={collectionOptions}
                value={lookupScope.sourceCollection || ''}
                placeholder={t('Select or enter source collection (e.g. departments)')}
                aria-label={t('Source collection')}
                onChange={(val) => setLookupScope({ ...lookupScope, sourceCollection: val })}
              />
            </Form.Item>

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <Form.Item label={t('Value field')} style={{ flex: '1 1 260px', marginBottom: 0 }}>
                <AutoComplete
                  options={lookupTargetFieldOptions}
                  value={lookupScope.valueField || ''}
                  placeholder="center / center.id / id"
                  aria-label={t('Value field')}
                  onChange={(val) => setLookupScope({ ...lookupScope, valueField: val })}
                />
              </Form.Item>
              <Form.Item label={t('Label field')} style={{ flex: '1 1 260px', marginBottom: 0 }}>
                <AutoComplete
                  options={lookupTargetFieldOptions}
                  value={lookupScope.labelField || ''}
                  placeholder="center / center.name / name"
                  aria-label={t('Label field')}
                  onChange={(val) => setLookupScope({ ...lookupScope, labelField: val })}
                />
              </Form.Item>
            </div>

            <Form.Item label={t('Scope conditions')}>
              <Space direction="vertical" style={{ width: '100%' }} size="small">
                {(lookupScope.conditions || []).map((cond, idx) => {
                  const op = cond.operator || '$eq';
                  const src = cond.valueSource || 'field';
                  const hideVal = op === '$empty' || op === '$notEmpty';
                  return (
                    <Card key={idx} size="small">
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <AutoComplete
                          style={{ flex: '1 1 160px', minWidth: 140 }}
                          options={lookupTargetFieldOptions}
                          value={cond.targetField || ''}
                          placeholder={t('Source collection field (e.g. division)')}
                          aria-label={t('Source collection field')}
                          onChange={(val) => updateLookupCondition(idx, { targetField: val })}
                        />
                        <Select
                          style={{ width: 150 }}
                          options={operatorOptions}
                          value={op}
                          aria-label={t('Operator')}
                          onChange={(nextOp: ScopeRuleOperator) => updateLookupCondition(idx, { operator: nextOp })}
                        />
                        {!hideVal && (
                          <>
                            <Select
                              style={{ width: 170 }}
                              value={src}
                              aria-label={t('Value source')}
                              options={[
                                { label: t('Current record / form field'), value: 'field' },
                                { label: t('Constant value'), value: 'constant' },
                              ]}
                              onChange={(nextSrc: 'field' | 'constant') =>
                                updateLookupCondition(idx, { valueSource: nextSrc })
                              }
                            />
                            {src === 'field' ? (
                              <AutoComplete
                                style={{ flex: '1 1 170px', minWidth: 150 }}
                                options={currentFieldOptions}
                                value={cond.sourceFieldPath || ''}
                                placeholder={t('Current field (e.g. division or department.division)')}
                                aria-label={t('Source field path')}
                                onChange={(val) => updateLookupCondition(idx, { sourceFieldPath: val })}
                              />
                            ) : (
                              <Input
                                style={{ flex: '1 1 150px', minWidth: 130 }}
                                value={cond.constantValue == null ? '' : String(cond.constantValue)}
                                placeholder={t('Constant value')}
                                aria-label={t('Constant value')}
                                onChange={(e) => updateLookupCondition(idx, { constantValue: e.target.value })}
                              />
                            )}
                          </>
                        )}
                        <Button
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={t('Remove condition')}
                          onClick={() =>
                            setLookupScope({
                              ...lookupScope,
                              conditions: (lookupScope.conditions || []).filter((_, i) => i !== idx),
                            })
                          }
                        />
                      </div>
                    </Card>
                  );
                })}
                <Button
                  type="dashed"
                  block
                  icon={<PlusOutlined />}
                  onClick={() =>
                    setLookupScope({
                      ...lookupScope,
                      conditions: [
                        ...(lookupScope.conditions || []),
                        { targetField: '', operator: '$eq', valueSource: 'field', sourceFieldPath: '' },
                      ],
                    })
                  }
                >
                  {t('Add lookup condition')}
                </Button>
              </Space>
            </Form.Item>

            <Form.Item label={t('When dependent field is empty')}>
              <Select
                value={lookupScope.whenDependencyEmpty || 'all'}
                onChange={(val) => setLookupScope({ ...lookupScope, whenDependencyEmpty: val })}
                options={[
                  { label: t('Show all distinct options from source collection'), value: 'all' },
                  { label: t('Hide options until dependent field has a value'), value: 'empty' },
                ]}
              />
            </Form.Item>

            <Form.Item label={t('Clear value when it is outside the filtered options')} valuePropName="checked">
              <Switch
                checked={lookupScope.clearInvalidValue !== false}
                onChange={(checked) => setLookupScope({ ...lookupScope, clearInvalidValue: checked })}
              />
            </Form.Item>
          </Space>
        )}
      </Form>
    </Modal>
  );
}

function V1ScopeSettingsMenuItem() {
  const t = useV1T();
  const acl = useACLContext();
  const field = useField<Field>();
  const rawSchema = useFieldSchema() as unknown as SchemaLike;
  const { fieldSchema: columnFieldSchema, collectionField: columnCollectionField } = useColumnSchema() || {};
  const targetSchema = (columnFieldSchema as unknown as SchemaLike | undefined) || rawSchema;
  const directCollectionField = useCollectionField() as V1FieldMeta | undefined;
  const { name: collectionName, getField } = useCollection_deprecated();
  const { getCollectionJoinField } = useCollectionManager_deprecated();
  const { dn } = useDesignable();
  const [open, setOpen] = useState(false);

  const resolvedCollectionField =
    (columnCollectionField as V1FieldMeta | undefined) ||
    directCollectionField ||
    (targetSchema?.name ? (getField(String(targetSchema.name)) as V1FieldMeta | undefined) : undefined) ||
    (targetSchema?.['x-collection-field']
      ? (getCollectionJoinField(targetSchema['x-collection-field']) as V1FieldMeta | undefined)
      : undefined);

  const existingConfig = targetSchema?.['x-component-props']?.[V1_SCOPE_CONFIG_PROP] as
    | V1FieldSelectionScopeConfig
    | undefined;

  const handleSave = (nextConfig: V1FieldSelectionScopeConfig) => {
    const prevProps = { ...(targetSchema?.['x-component-props'] || {}) };
    if (!nextConfig.mode || nextConfig.mode === 'none') {
      delete prevProps[V1_SCOPE_CONFIG_PROP];
    } else {
      prevProps[V1_SCOPE_CONFIG_PROP] = nextConfig;
    }

    targetSchema['x-component-props'] = prevProps;
    if (field) {
      field.componentProps = {
        ...(field.componentProps || {}),
        [V1_SCOPE_CONFIG_PROP]: prevProps[V1_SCOPE_CONFIG_PROP],
      };
    }

    if (targetSchema?.['x-uid']) {
      dn.emit('patch', {
        schema: {
          'x-uid': targetSchema['x-uid'],
          'x-component-props': prevProps,
        },
      });
      dn.refresh();
    }
    setOpen(false);
  };

  return (
    <>
      <SchemaSettingsItem
        title={t('Set field selection filter')}
        icon={<FilterOutlined />}
        onClick={() => setOpen(true)}
      />
      {open && (
        <ACLContext.Provider value={acl}>
          <V1ScopeSettingsModal
            open={open}
            initialConfig={existingConfig}
            currentCollectionName={collectionName}
            collectionField={resolvedCollectionField}
            onCancel={() => setOpen(false)}
            onSave={handleSave}
          />
        </ACLContext.Provider>
      )}
    </>
  );
}

function buildV1RuntimeScopeData(
  form: ReturnType<typeof useForm>,
  field: Field | undefined,
  record: Record<string, unknown> | undefined,
): RuntimeScopeData {
  const formValues = form?.values as Record<string, unknown> | undefined;
  const parentRecord =
    record && typeof record.__parent === 'object' && record.__parent !== null
      ? (record.__parent as Record<string, unknown>)
      : record;
  const rootRecord = parentRecord && formValues ? { ...parentRecord, ...formValues } : formValues || parentRecord;

  let localSlice: unknown;
  const segments = field?.path?.segments;
  if (Array.isArray(segments) && segments.length > 1 && form?.getValuesIn) {
    const parentSegments = segments.slice(0, -1).join('.');
    const candidate = form.getValuesIn(parentSegments);
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      localSlice = candidate;
    }
  }

  const cleanRecord =
    record && Object.keys(record).some((key) => key !== '__parent' && key !== '__collectionName') ? record : undefined;

  return {
    localRecord: localSlice ?? cleanRecord ?? rootRecord,
    rootRecord,
  };
}

export function createScopedV1CollectionField(BaseCollectionField: React.ComponentType<Record<string, unknown>>) {
  const ActiveScopedCollectionField = observer(
    (props: { scopeConfig: V1FieldSelectionScopeConfig; passthroughProps: Record<string, unknown> }) => {
      const { scopeConfig, passthroughProps } = props;
      const field = useField<Field>();
      const fieldSchema = useFieldSchema() as unknown as SchemaLike;
      const form = useForm();
      const record = useRecord() as Record<string, unknown> | undefined;
      const directCollectionField = useCollectionField() as V1FieldMeta | undefined;
      const currentCollection = useCollection();
      const collectionManager = useCollectionManager();
      const compile = useCompile();
      const apiClient = useAPIClient();

      const collectionField =
        directCollectionField ||
        (fieldSchema?.name
          ? (currentCollection?.getField?.(String(fieldSchema.name)) as V1FieldMeta | undefined)
          : undefined) ||
        (fieldSchema?.['x-collection-field']
          ? (collectionManager?.getCollectionField?.(fieldSchema['x-collection-field']) as V1FieldMeta | undefined)
          : undefined);

      const scopeData = buildV1RuntimeScopeData(form, field, record);
      const depPaths = collectOptionAndLookupDependencyPaths(scopeConfig.optionScope, scopeConfig.lookupScope);
      const depSignature = depPaths
        .map((path) => `${path}=${normalizeCompareKey(readScopedPath(scopeData, path))}`)
        .join('|');

      const [lookupState, setLookupState] = useState<{
        ready: boolean;
        options: SelectOptionItem[];
        allowedValues: JsonPrimitive[];
      }>({
        ready: false,
        options: [],
        allowedValues: [],
      });

      const latestScopeRef = useRef(scopeData);
      latestScopeRef.current = scopeData;

      const activeLookupConfig = scopeConfig.mode === 'lookupScope' ? scopeConfig.lookupScope : undefined;
      const lookupConfigKey = activeLookupConfig ? JSON.stringify(activeLookupConfig) : '';

      useEffect(() => {
        if (!field || !collectionField?.uiSchema) {
          return;
        }
        const uiSchemaRecord = collectionField.uiSchema as Record<string, unknown>;
        if (field.title === undefined && uiSchemaRecord.title !== undefined) {
          field.title =
            typeof compile === 'function' ? String(compile(uiSchemaRecord.title)) : String(uiSchemaRecord.title);
        }
        if (field.description === undefined && uiSchemaRecord.description !== undefined) {
          field.description =
            typeof compile === 'function'
              ? String(compile(uiSchemaRecord.description))
              : String(uiSchemaRecord.description);
        }
        const schemaRecord = fieldSchema as Record<string, unknown> | undefined;
        if (schemaRecord?.required === undefined && uiSchemaRecord.required !== undefined) {
          field.required = Boolean(uiSchemaRecord.required);
        }
      }, [collectionField, compile, field, fieldSchema]);

      useEffect(() => {
        if (!activeLookupConfig || !isLookupScopeConfigured(activeLookupConfig) || !apiClient?.request) {
          setLookupState({ ready: false, options: [], allowedValues: [] });
          return;
        }

        let cancelled = false;
        const runLookup = async () => {
          const result = await evaluateLookupScope(
            async (req: LookupListRequest) => {
              const headers =
                req.dataSourceKey && req.dataSourceKey !== 'main' ? { 'x-data-source': req.dataSourceKey } : undefined;
              const res = await apiClient.request({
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
              const rows = res?.data?.data;
              return Array.isArray(rows) ? rows : [];
            },
            activeLookupConfig,
            latestScopeRef.current,
          );

          if (!cancelled && result.configured) {
            setLookupState({
              ready: true,
              options: result.options,
              allowedValues: result.allowedValues,
            });
          }
        };

        runLookup().catch(() => {
          if (!cancelled) {
            setLookupState({ ready: true, options: [], allowedValues: [] });
          }
        });

        return () => {
          cancelled = true;
        };
      }, [activeLookupConfig, apiClient, depSignature, lookupConfigKey]);

      const optionScopeFiltered = useMemo(() => {
        if (scopeConfig.mode !== 'optionScope' || !isOptionScopeConfigured(scopeConfig.optionScope)) {
          return undefined;
        }
        const baseOptions =
          collectionField?.uiSchema?.enum ||
          ((field?.data as { dataSource?: Array<Record<string, JsonValue>> } | undefined)?.dataSource ?? []);
        const activeScope = depSignature ? latestScopeRef.current : latestScopeRef.current;
        return filterOptionsByOptionScope(baseOptions, scopeConfig.optionScope, activeScope).options;
      }, [collectionField?.uiSchema?.enum, depSignature, field?.data, scopeConfig.mode, scopeConfig.optionScope]);

      useEffect(() => {
        if (!field) {
          return;
        }
        const onChange = passthroughProps.onChange as ((val: unknown) => void) | undefined;

        if (optionScopeFiltered) {
          field.dataSource = optionScopeFiltered;
          if (
            scopeConfig.optionScope?.clearInvalidValue !== false &&
            field.value !== undefined &&
            field.value !== null &&
            field.value !== '' &&
            !valueExistsInOptions(field.value, optionScopeFiltered)
          ) {
            const cleared = Array.isArray(field.value) ? [] : null;
            field.setValue(cleared);
            onChange?.(cleared);
          }
          return;
        }

        if (scopeConfig.mode === 'lookupScope' && isLookupScopeConfigured(scopeConfig.lookupScope)) {
          if (collectionField?.target) {
            const targetCol = collectionManager?.getCollection?.(collectionField.target) as
              | V1CollectionMeta
              | undefined;
            const targetKey = collectionField.targetKey || targetCol?.filterTargetKey || 'id';
            if (
              lookupState.ready &&
              scopeConfig.lookupScope.clearInvalidValue !== false &&
              field.value !== undefined &&
              field.value !== null &&
              !valueExistsInAllowedList(field.value, lookupState.allowedValues, targetKey)
            ) {
              const cleared = Array.isArray(field.value) ? [] : null;
              field.setValue(cleared);
              onChange?.(cleared);
            }
            return;
          }

          field.dataSource = lookupState.options;
          if (
            lookupState.ready &&
            scopeConfig.lookupScope.clearInvalidValue !== false &&
            field.value !== undefined &&
            field.value !== null &&
            field.value !== '' &&
            !valueExistsInOptions(field.value, lookupState.options)
          ) {
            const cleared = Array.isArray(field.value) ? [] : undefined;
            field.setValue(cleared);
            onChange?.(cleared);
          }
        }
      }, [
        collectionField?.target,
        collectionField?.targetKey,
        collectionManager,
        field,
        lookupState.allowedValues,
        lookupState.options,
        lookupState.ready,
        optionScopeFiltered,
        passthroughProps.onChange,
        scopeConfig.lookupScope,
        scopeConfig.mode,
        scopeConfig.optionScope,
      ]);

      if (optionScopeFiltered) {
        field.dataSource = optionScopeFiltered;
        return <BaseCollectionField {...passthroughProps} options={optionScopeFiltered} />;
      }

      if (scopeConfig.mode === 'lookupScope' && isLookupScopeConfigured(scopeConfig.lookupScope)) {
        const isAssociation = Boolean(collectionField?.target);
        if (isAssociation) {
          const targetCol = collectionField?.target
            ? (collectionManager?.getCollection?.(collectionField.target) as V1CollectionMeta | undefined)
            : undefined;
          const targetKey = collectionField?.targetKey || targetCol?.filterTargetKey || 'id';

          const lookupClause = !lookupState.ready
            ? undefined
            : lookupState.allowedValues.length > 0
              ? { [`${targetKey}.$in`]: lookupState.allowedValues }
              : { [targetKey]: { $eq: -999999999 } };

          const prevService = (passthroughProps.service || field.componentProps?.service) as
            | { params?: { filter?: Record<string, unknown>; [key: string]: unknown }; [key: string]: unknown }
            | undefined;
          const prevFilter = prevService?.params?.filter;
          const nextFilter =
            lookupClause && prevFilter && Object.keys(prevFilter).length > 0
              ? { $and: [prevFilter, lookupClause] }
              : lookupClause || prevFilter;

          const mergedService = {
            ...(prevService || {}),
            params: {
              ...(prevService?.params || {}),
              ...(nextFilter ? { filter: nextFilter } : {}),
            },
          };

          return <BaseCollectionField {...passthroughProps} service={mergedService} />;
        }

        const options = lookupState.options;
        field.dataSource = options;

        const iface = collectionField?.interface || '';
        if (iface === 'radioGroup' || iface === 'checkboxGroup') {
          return <BaseCollectionField {...passthroughProps} options={options} />;
        }

        const isMultiple = iface === 'multipleSelect';
        const currentValue = passthroughProps.value !== undefined ? passthroughProps.value : field.value;
        const onChange = passthroughProps.onChange as ((val: unknown) => void) | undefined;
        const getPopupContainer =
          typeof passthroughProps.getContainer === 'function'
            ? (passthroughProps.getContainer as () => HTMLElement)
            : undefined;

        return (
          <CollectionFieldProvider name={fieldSchema?.name} field={fieldSchema?.['x-collection-field']}>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              style={{ width: '100%' }}
              getPopupContainer={getPopupContainer}
              disabled={Boolean(field.disabled || passthroughProps.disabled || fieldSchema?.['x-read-pretty'])}
              mode={isMultiple ? 'multiple' : undefined}
              value={currentValue as string | number | Array<string | number> | undefined}
              options={options.map((opt) => ({
                label: String(opt.label ?? opt.value),
                value: opt.value as string | number,
              }))}
              onChange={(nextVal) => {
                field.setValue(nextVal);
                onChange?.(nextVal);
              }}
            />
          </CollectionFieldProvider>
        );
      }

      return <BaseCollectionField {...passthroughProps} />;
    },
  );

  const ScopedCollectionFieldWrapper: React.FC<Record<string, unknown>> & { displayName?: string } = observer(
    (props: Record<string, unknown>) => {
      const field = useField<Field>();
      const fieldSchema = useFieldSchema() as unknown as SchemaLike | undefined;
      const scopeConfig = (props[V1_SCOPE_CONFIG_PROP] ||
        fieldSchema?.['x-component-props']?.[V1_SCOPE_CONFIG_PROP] ||
        field?.componentProps?.[V1_SCOPE_CONFIG_PROP]) as V1FieldSelectionScopeConfig | undefined;

      const isReadPretty = Boolean(field?.readPretty || fieldSchema?.['x-read-pretty']);
      if (!scopeConfig || !scopeConfig.mode || scopeConfig.mode === 'none' || isReadPretty) {
        return <BaseCollectionField {...props} />;
      }

      const passthroughProps = { ...props };
      delete passthroughProps[V1_SCOPE_CONFIG_PROP];

      return <ActiveScopedCollectionField scopeConfig={scopeConfig} passthroughProps={passthroughProps} />;
    },
  );

  ScopedCollectionFieldWrapper.displayName = 'ScopedCollectionFieldWrapper';
  return ScopedCollectionFieldWrapper;
}

type AppLike = {
  components?: Record<string, React.ComponentType<Record<string, unknown>>>;
  addComponents?: (components: Record<string, React.ComponentType<Record<string, unknown>>>) => void;
};

type SchemaSettingsManagerLike = {
  has?: (name: string) => boolean;
  addItem?: (schemaSettingsName: string, itemName: string, data: Record<string, unknown>) => void;
};

export function registerV1FieldSelectionFilter(app?: AppLike, schemaSettingsManager?: SchemaSettingsManagerLike): void {
  const existingCollectionField = app?.components?.CollectionField;
  if (app?.addComponents && existingCollectionField) {
    app.addComponents({
      CollectionField: createScopedV1CollectionField(existingCollectionField),
    });
  }

  if (schemaSettingsManager?.addItem) {
    const itemConfig = {
      type: 'item',
      Component: V1ScopeSettingsMenuItem,
    };
    if (!schemaSettingsManager.has || schemaSettingsManager.has('fieldSettings:FormItem')) {
      schemaSettingsManager.addItem('fieldSettings:FormItem', 'decoratorOptions.fieldSelectionScopeFilter', itemConfig);
    }
    if (!schemaSettingsManager.has || schemaSettingsManager.has('fieldSettings:TableColumn')) {
      schemaSettingsManager.addItem(
        'fieldSettings:TableColumn',
        'decoratorOptions.fieldSelectionScopeFilter',
        itemConfig,
      );
    }
  }
}
