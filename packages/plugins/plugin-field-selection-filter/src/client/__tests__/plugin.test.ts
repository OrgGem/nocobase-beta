// SPDX-License-Identifier: Apache-2.0

import {
  CheckboxGroupFieldModel,
  FormItemModel,
  QuickEditFormModel,
  RadioGroupFieldModel,
  RecordPickerFieldModel,
  RecordSelectFieldModel,
  SelectFieldModel,
  SubTableColumnModel,
  TableColumnModel,
  TableSelectModel,
} from '@nocobase/client-v2';
import { FlowEngine, FlowModel } from '@nocobase/flow-engine';
import React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PluginFieldSelectionFilterClientV2 from '../../client-v2/plugin';
import {
  buildLookupQueryPlan,
  clearLookupRequestCache,
  evaluateLookupScope,
  FIELD_OPTION_SCOPE_FLOW_KEY,
  FIELD_OPTION_SCOPE_STEP_KEY,
  filterOptionsByOptionScope,
} from '../../shared/scopeEngine';
import type { FieldSelectionLookupScopeParams, FieldSelectionOptionScopeParams } from '../../shared/types';
import { PluginFieldSelectionFilterClient } from '../plugin';

type FilterParams = {
  filter: {
    logic: '$and';
    items: Array<Record<string, unknown>>;
  };
};

type TestStep = {
  hideInSettings?: (ctx: { model: unknown }) => boolean | Promise<boolean>;
  beforeParamsSave?: (
    ctx: { model: unknown },
    params: FilterParams | FieldSelectionOptionScopeParams | FieldSelectionLookupScopeParams,
  ) => Promise<void>;
  handler?: (
    ctx: Record<string, unknown>,
    params?: FilterParams | FieldSelectionOptionScopeParams | FieldSelectionLookupScopeParams,
  ) => Promise<void>;
};

const params: FilterParams = {
  filter: {
    logic: '$and',
    items: [{ path: 'status', operator: '$eq', value: 'active' }],
  },
};

const optionScopeParams: FieldSelectionOptionScopeParams = {
  sourceFieldPath: 'city',
  optionPath: 'city',
  clearInvalidValue: true,
};

function createFieldModel(engine: FlowEngine, uid: string) {
  return engine.createModel<FlowModel>({
    uid,
    use: FlowModel,
  });
}

describe('PluginFieldSelectionFilterClient', () => {
  beforeAll(async () => {
    await PluginFieldSelectionFilterClient.prototype.load.call({
      flowEngine: {
        registerActions: vi.fn(),
      },
    } as unknown as PluginFieldSelectionFilterClient);
  });

  beforeEach(() => {
    clearLookupRequestCache();
  });

  it('shows the setting only for association table columns', async () => {
    const engine = new FlowEngine();
    const associationField = createFieldModel(engine, 'association-field');
    associationField.context.defineProperty('collectionField', {
      value: {
        isAssociationField: () => false,
      },
    });
    const scalarField = createFieldModel(engine, 'scalar-field');
    scalarField.context.defineProperty('collectionField', {
      value: {
        isAssociationField: () => false,
      },
    });
    const step = TableColumnModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')?.steps
      ?.dataScope as TestStep;

    expect(
      await step.hideInSettings?.({
        model: {
          use: 'TableColumnModel',
          collectionField: {
            target: 'departments',
            isAssociationField: () => true,
          },
          subModels: { field: associationField },
        },
      }),
    ).toBe(false);
    expect(
      await step.hideInSettings?.({
        model: {
          use: 'TableColumnModel',
          subModels: { field: scalarField },
        },
      }),
    ).toBe(true);
  });

  it('persists the table-column filter on its nested field model', async () => {
    const engine = new FlowEngine();
    const field = createFieldModel(engine, 'persisted-field');
    const saveStepParams = vi.spyOn(field, 'saveStepParams').mockResolvedValue(undefined);
    const step = TableColumnModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')?.steps
      ?.dataScope as TestStep;

    await step.beforeParamsSave?.(
      {
        model: {
          use: 'TableColumnModel',
          subModels: { field },
        },
      },
      params,
    );

    expect(field.getStepParams('selectSettings', 'dataScope')).toEqual(params);
    expect(saveStepParams).toHaveBeenCalledOnce();
  });

  it('propagates the configured filter into the quick-edit field model', async () => {
    const engine = new FlowEngine();
    const sourceField = createFieldModel(engine, 'quick-edit-source');
    sourceField.setStepParams('selectSettings', 'dataScope', params);
    const getModel = vi.spyOn(engine, 'getModel');
    const quickEditField = createFieldModel(engine, 'quick-edit-target');
    const dispatchEvent = vi.spyOn(quickEditField, 'dispatchEvent').mockResolvedValue(undefined);
    const step = QuickEditFormModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')?.steps
      ?.dataScope as TestStep;

    await step.handler?.({
      engine,
      inputArgs: {
        sourceFieldModelUid: sourceField.uid,
      },
      model: {
        subModels: {
          fields: [quickEditField],
        },
      },
    });

    expect(quickEditField.getStepParams('selectSettings', 'dataScope')).toEqual(params);
    expect(getModel).toHaveBeenCalledWith(sourceField.uid, true);
    expect(dispatchEvent).toHaveBeenCalledWith('beforeRender', undefined, { useCache: false });
  });

  it('filters enum options from the current record value', async () => {
    const engine = new FlowEngine();
    const field = createFieldModel(engine, 'district-field');
    const onChange = vi.fn();
    field.context.defineProperty('collectionField', {
      value: {
        interface: 'select',
        uiSchema: {
          enum: [
            { label: 'Ba Dinh', value: 'ba_dinh', city: 'hanoi' },
            { label: 'Dong Da', value: 'dong_da', city: 'hanoi' },
            { label: 'District 1', value: 'district_1', city: 'hcm' },
          ],
        },
      },
    });
    field.setProps({ value: 'district_1', onChange });
    const step = SelectFieldModel.globalFlowRegistry.getFlow('fieldSelectionOptionFilterSettings')?.steps
      ?.optionScope as TestStep;

    await step.handler?.(
      {
        model: field,
        record: {
          city: 'hanoi',
        },
      },
      optionScopeParams,
    );

    expect(field.props.options).toEqual([
      { label: 'Ba Dinh', value: 'ba_dinh', city: 'hanoi' },
      { label: 'Dong Da', value: 'dong_da', city: 'hanoi' },
    ]);
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it('propagates enum option filters into the quick-edit field model', async () => {
    const engine = new FlowEngine();
    const sourceField = createFieldModel(engine, 'quick-edit-enum-source');
    sourceField.setStepParams('fieldSelectionOptionFilterSettings', 'optionScope', optionScopeParams);
    const quickEditField = createFieldModel(engine, 'quick-edit-enum-target');
    const dispatchEvent = vi.spyOn(quickEditField, 'dispatchEvent').mockResolvedValue(undefined);
    const step = QuickEditFormModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')?.steps
      ?.dataScope as TestStep;

    await step.handler?.({
      engine,
      inputArgs: {
        sourceFieldModelUid: sourceField.uid,
      },
      model: {
        subModels: {
          fields: [quickEditField],
        },
      },
    });

    expect(quickEditField.getStepParams('fieldSelectionOptionFilterSettings', 'optionScope')).toEqual(
      optionScopeParams,
    );
    expect(dispatchEvent).toHaveBeenCalledWith('beforeRender', undefined, { useCache: false });
  });

  it('loads the flow registrations from the native client-v2 entry', async () => {
    const registerActions = vi.fn();
    await PluginFieldSelectionFilterClientV2.prototype.load.call({
      flowEngine: { registerActions },
    } as unknown as PluginFieldSelectionFilterClientV2);
    expect(registerActions).toHaveBeenCalled();
    expect(QuickEditFormModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')).toBeDefined();
    expect(TableSelectModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')).toBeDefined();
    expect(FormItemModel.globalFlowRegistry.getFlow('fieldSelectionFilterFormItemSettings')).toBeDefined();
    expect(SubTableColumnModel.globalFlowRegistry.getFlow('fieldSelectionFilterSubTableSettings')).toBeDefined();
    expect(RecordPickerFieldModel.globalFlowRegistry.getFlow('fieldSelectionFilterPickerSettings')).toBeDefined();
  });

  it('applies the source field filter to the popup record-picker table', async () => {
    const engine = new FlowEngine();
    const sourceField = createFieldModel(engine, 'record-picker-source');
    sourceField.setStepParams('selectSettings', 'dataScope', params);
    const getModel = vi.fn().mockReturnValue(sourceField);
    const runAction = vi.fn().mockResolvedValue(undefined);
    const step = TableSelectModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')?.steps
      ?.dataScope as TestStep;

    await step.handler?.({
      engine: {
        getModel,
      },
      runAction,
      view: {
        inputArgs: {
          parentId: sourceField.uid,
        },
      },
    });

    expect(getModel).toHaveBeenCalledWith(sourceField.uid, true);
    expect(runAction).toHaveBeenCalledWith('dataScope', params);
  });

  it('filters RadioGroup and CheckboxGroup options via condition rules and reacts to formValuesChange', async () => {
    const engine = new FlowEngine();
    const radioField = createFieldModel(engine, 'center-radio');
    const checkboxField = createFieldModel(engine, 'center-checkbox');
    const onRadioChange = vi.fn();
    const onCheckboxChange = vi.fn();

    let liveFormValues: Record<string, unknown> = { division: 'div_x' };
    const listeners = new Set<() => void>();
    const fakeBlockModel = {
      uid: 'form-block-1',
      context: {
        form: {
          getFieldsValue: () => liveFormValues,
        },
      },
      emitter: {
        on: (_event: string, fn: () => void) => listeners.add(fn),
        off: (_event: string, fn: () => void) => listeners.delete(fn),
      },
    };

    const centerChoices = [
      { label: 'Center 1', value: 'c1' },
      { label: 'Center 2', value: 'c2' },
      { label: 'Center 3', value: 'c3' },
    ];

    for (const [model, iface, val, onChange] of [
      [radioField, 'radioGroup', 'c3', onRadioChange],
      [checkboxField, 'checkboxGroup', ['c1', 'c3'], onCheckboxChange],
    ] as const) {
      model.context.defineProperty('collectionField', {
        value: {
          interface: iface,
          uiSchema: { enum: centerChoices },
        },
      });
      model.context.defineProperty('blockModel', {
        value: fakeBlockModel,
      });
      model.setProps({ value: val, onChange });
    }

    const ruleConfig: FieldSelectionOptionScopeParams = {
      rules: [
        {
          sourceFieldPath: 'division',
          operator: '$eq',
          matchValue: 'div_x',
          allowedValues: ['c1', 'c2'],
        },
        {
          sourceFieldPath: 'division',
          operator: '$eq',
          matchValue: 'div_y',
          allowedValues: ['c3'],
        },
      ],
      unmatchedBehavior: 'allWhenEmpty',
      clearInvalidValue: true,
    };

    radioField.setStepParams('fieldSelectionOptionFilterSettings', 'optionScope', ruleConfig);
    checkboxField.setStepParams('fieldSelectionOptionFilterSettings', 'optionScope', ruleConfig);

    const radioStep = RadioGroupFieldModel.globalFlowRegistry.getFlow('fieldSelectionOptionFilterSettings')?.steps
      ?.optionScope as TestStep;
    const checkboxStep = CheckboxGroupFieldModel.globalFlowRegistry.getFlow('fieldSelectionOptionFilterSettings')?.steps
      ?.optionScope as TestStep;

    await radioStep.handler?.({ model: radioField }, ruleConfig);
    await checkboxStep.handler?.({ model: checkboxField }, ruleConfig);

    expect(radioField.props.options).toEqual([centerChoices[0], centerChoices[1]]);
    expect(checkboxField.props.options).toEqual([centerChoices[0], centerChoices[1]]);
    expect(onRadioChange).toHaveBeenCalledWith(undefined);
    expect(onCheckboxChange).toHaveBeenCalledWith([]);

    // Now simulate changing division on the form to div_y -> reactive listener updates options immediately
    liveFormValues = { division: 'div_y' };
    for (const listener of listeners) {
      listener();
    }
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(radioField.props.options).toEqual([centerChoices[2]]);
    expect(checkboxField.props.options).toEqual([centerChoices[2]]);
  });

  it('supports lookupScope from a related mapping collection (departments -> division/center) on scalar quick-edit and association fields', async () => {
    const engine = new FlowEngine();
    engine.registerModels({ SelectFieldModel });

    const apiRequest = vi.fn().mockResolvedValue({
      data: {
        data: [
          { id: 10, division: 'div_x', center: 'Center Alpha', centerObj: { id: 101, name: 'Center Alpha' } },
          { id: 11, division: 'div_x', center: 'Center Beta', centerObj: { id: 102, name: 'Center Beta' } },
          { id: 12, division: 'div_x', center: 'Center Alpha', centerObj: { id: 101, name: 'Center Alpha' } },
        ],
      },
    });

    const lookupParams: FieldSelectionLookupScopeParams = {
      enabled: true,
      sourceCollection: 'departments',
      valueField: 'center',
      labelField: 'center',
      conditions: [
        {
          targetField: 'division',
          operator: '$eq',
          valueSource: 'field',
          sourceFieldPath: 'department.division',
        },
      ],
      whenDependencyEmpty: 'empty',
      clearInvalidValue: true,
    };

    // 1. Verify QuickEditFormModel swaps a scalar InputFieldModel into SelectFieldModel and populates distinct centers
    const sourceColumnField = createFieldModel(engine, 'table-col-center');
    sourceColumnField.setStepParams('fieldSelectionLookupFilterSettings', 'lookupScope', lookupParams);

    const quickEditInput = engine.createModel({
      uid: 'quick-edit-scalar-input',
      use: FlowModel,
      props: { value: 'Invalid Center', onChange: vi.fn() },
    });
    Object.defineProperty(quickEditInput, 'use', { value: 'InputFieldModel' });

    let swappedModel: FlowModel | undefined;
    const quickEditStep = QuickEditFormModel.globalFlowRegistry.getFlow('fieldSelectionFilterSettings')?.steps
      ?.dataScope as TestStep;

    await quickEditStep.handler?.({
      engine,
      inputArgs: {
        sourceFieldModelUid: sourceColumnField.uid,
      },
      model: {
        subModels: {
          fields: [quickEditInput],
        },
        setSubModel: (_key: string, opts: Record<string, unknown>) => {
          swappedModel = engine.createModel({
            uid: 'quick-edit-swapped-select',
            use: 'SelectFieldModel',
            props: opts.props as Record<string, unknown>,
          });
          swappedModel.context.defineProperty('api', { value: { request: apiRequest } });
          swappedModel.context.defineProperty('record', {
            value: { department: { division: 'div_x' } },
          });
          return swappedModel;
        },
      },
    });

    expect(swappedModel).toBeDefined();
    expect(apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'departments:list',
        params: expect.objectContaining({
          filter: { division: { $eq: 'div_x' } },
        }),
      }),
    );
    expect(swappedModel?.props.options).toEqual([
      { label: 'Center Alpha', value: 'Center Alpha' },
      { label: 'Center Beta', value: 'Center Beta' },
    ]);
    expect(swappedModel?.props.onChange).toHaveBeenCalledWith(undefined);

    // 2. Verify Association RecordSelectFieldModel applies allowed target keys onto resource.addFilterGroup
    const assocField = createFieldModel(engine, 'assoc-center-field') as FlowModel & {
      resource?: { addFilterGroup: ReturnType<typeof vi.fn>; removeFilterGroup: ReturnType<typeof vi.fn> };
    };
    const addFilterGroup = vi.fn();
    const removeFilterGroup = vi.fn();
    assocField.resource = { addFilterGroup, removeFilterGroup };
    assocField.context.defineProperty('collectionField', {
      value: {
        target: 'centers',
        targetKey: 'id',
        isAssociationField: () => true,
      },
    });

    const assocLookupParams: FieldSelectionLookupScopeParams = {
      enabled: true,
      sourceCollection: 'departments',
      valueField: 'centerObj.id',
      labelField: 'centerObj.name',
      conditions: [
        {
          targetField: 'division',
          operator: '$eq',
          valueSource: 'field',
          sourceFieldPath: 'division',
        },
      ],
    };

    const assocLookupStep = RecordSelectFieldModel.globalFlowRegistry.getFlow('fieldSelectionLookupFilterSettings')
      ?.steps?.lookupScope as TestStep;

    await assocLookupStep.handler?.(
      {
        model: assocField,
        api: { request: apiRequest },
        record: { division: { id: 'div_x', name: 'Division X' } },
      },
      assocLookupParams,
    );

    expect(addFilterGroup).toHaveBeenCalledWith('__plugin_field_selection_lookup__', {
      'id.$in': [101, 102],
    });
  });

  it('registers v1 SchemaComponent wrapper and SchemaSettings items on client load', async () => {
    const DummyCollectionField: React.FC<Record<string, unknown>> = () => null;
    const addComponents = vi.fn();
    const addItem = vi.fn();

    await PluginFieldSelectionFilterClient.prototype.load.call({
      flowEngine: {
        registerActions: vi.fn(),
      },
      app: {
        components: {
          CollectionField: DummyCollectionField,
        },
        addComponents,
      },
      schemaSettingsManager: {
        has: () => true,
        addItem,
      },
    } as unknown as PluginFieldSelectionFilterClient);

    expect(addComponents).toHaveBeenCalledOnce();
    expect(addComponents.mock.calls[0][0]).toHaveProperty('CollectionField');
    expect(addItem).toHaveBeenCalledWith(
      'fieldSettings:FormItem',
      'decoratorOptions.fieldSelectionScopeFilter',
      expect.objectContaining({ type: 'item' }),
    );
    expect(addItem).toHaveBeenCalledWith(
      'fieldSettings:TableColumn',
      'decoratorOptions.fieldSelectionScopeFilter',
      expect.objectContaining({ type: 'item' }),
    );
  });

  it('resolves v1 collectionField via x-collection-field, preserves FormItem title, and overrides BaseCollectionField dataSource effect', async () => {
    const { createForm } = await import('@formily/core');
    const { FormProvider, createSchemaField } = await import('@formily/react');
    const { CollectionManagerContext, APIClientContext } = await import('@nocobase/client');
    const { render, waitFor } = await import('@testing-library/react');
    const { createScopedV1CollectionField } = await import('../v1ScopeIntegration');

    const fullEnum = [
      { label: 'Center Software', value: 'Center Software' },
      { label: 'Center Accounting', value: 'Center Accounting' },
    ];

    const form = createForm({ values: { division: 'IT' } });

    const BaseSimulatingV1CollectionField: React.FC<Record<string, unknown>> = () => {
      React.useEffect(() => {
        const enumField = form.query('center_enum').take();
        if (enumField && 'dataSource' in enumField) {
          enumField.dataSource = fullEnum;
        }
      }, []);
      return React.createElement('div', { 'data-testid': 'base-enum-field' });
    };

    const ScopedField = createScopedV1CollectionField(BaseSimulatingV1CollectionField);
    const SchemaField = createSchemaField({
      components: {
        ScopedField,
      },
    });

    const schema = {
      type: 'object',
      properties: {
        center_enum: {
          type: 'string',
          'x-component': 'ScopedField',
          'x-collection-field': 'records.center_enum',
          'x-component-props': {
            fieldSelectionScope: {
              mode: 'optionScope',
              optionScope: {
                rules: [
                  {
                    sourceFieldPath: 'division',
                    operator: '$eq',
                    matchValue: 'IT',
                    allowedValues: ['Center Software'],
                  },
                ],
              },
            },
          },
        },
        center_lookup: {
          type: 'string',
          'x-component': 'ScopedField',
          'x-collection-field': 'records.center_lookup',
          'x-component-props': {
            fieldSelectionScope: {
              mode: 'lookupScope',
              lookupScope: {
                enabled: true,
                sourceCollection: 'departments',
                valueField: 'center',
                labelField: 'center',
                conditions: [
                  {
                    targetField: 'division',
                    operator: '$eq',
                    valueSource: 'field',
                    sourceFieldPath: 'division',
                  },
                ],
              },
            },
          },
        },
      },
    };

    const fieldMap: Record<string, Record<string, unknown>> = {
      'records.center_enum': {
        name: 'center_enum',
        interface: 'select',
        uiSchema: { title: 'Center (Enum Rule)', enum: fullEnum },
      },
      'records.center_lookup': {
        name: 'center_lookup',
        interface: 'input',
        uiSchema: { title: 'Center (Dept Lookup)' },
      },
    };

    const cmValue = {
      getCollectionField: (joinName: string) => fieldMap[joinName],
      getCollection: () => ({ name: 'records', filterTargetKey: 'id' }),
    };

    const apiMock = {
      request: vi.fn().mockResolvedValue({
        data: {
          data: [{ division: 'IT', center: 'Center Software' }],
        },
      }),
    };

    render(
      React.createElement(
        APIClientContext.Provider,
        { value: apiMock as unknown as React.ContextType<typeof APIClientContext> },
        React.createElement(
          CollectionManagerContext.Provider,
          { value: cmValue as unknown as React.ContextType<typeof CollectionManagerContext> },
          React.createElement(FormProvider, { form }, React.createElement(SchemaField, { schema })),
        ),
      ),
    );

    await waitFor(() => {
      const enumField = form.query('center_enum').take();
      const lookupField = form.query('center_lookup').take();
      expect(enumField && 'dataSource' in enumField ? enumField.dataSource : undefined).toEqual([
        { label: 'Center Software', value: 'Center Software' },
      ]);
      expect(lookupField?.title).toBe('Center (Dept Lookup)');
      expect(lookupField && 'dataSource' in lookupField ? lookupField.dataSource : undefined).toEqual([
        { label: 'Center Software', value: 'Center Software' },
      ]);
    });
  });

  it('handles SubForm/SubTable local vs root scope paths and empty-dependency blocking in shared scopeEngine', async () => {
    const options = [
      { label: 'C1', value: 1 },
      { label: 'C2', value: 2 },
    ];
    const filtered = filterOptionsByOptionScope(
      options,
      {
        rules: [
          {
            sourceFieldPath: 'division',
            operator: '$eq',
            matchValue: '10',
            allowedValues: [1],
          },
        ],
      },
      {
        localRecord: { division: { id: 10, title: 'Div 10' } },
        rootRecord: { division: { id: 99, title: 'Root Div' } },
      },
    );
    expect(filtered.options).toEqual([{ label: 'C1', value: 1 }]);

    const blockedPlan = buildLookupQueryPlan(
      {
        enabled: true,
        sourceCollection: 'departments',
        valueField: 'center',
        whenDependencyEmpty: 'empty',
        conditions: [{ targetField: 'division', operator: '$eq', valueSource: 'field', sourceFieldPath: 'division' }],
      },
      { localRecord: {}, rootRecord: {} },
    );
    expect(blockedPlan.blockedByEmptyDependency).toBe(true);

    const requester = vi.fn();
    const blockedEval = await evaluateLookupScope(
      requester,
      {
        enabled: true,
        sourceCollection: 'departments',
        valueField: 'center',
        whenDependencyEmpty: 'empty',
        conditions: [{ targetField: 'division', operator: '$eq', valueSource: 'field', sourceFieldPath: 'division' }],
      },
      { localRecord: {}, rootRecord: {} },
    );
    expect(blockedEval.options).toEqual([]);
    expect(requester).not.toHaveBeenCalled();
  });

  it('resolves nested SubTable row slices via fieldIndex and clears invalid row-level values on formValuesChange', async () => {
    const engine = new FlowEngine();
    const listeners: Array<(payload?: unknown) => void> = [];
    const setFieldValue = vi.fn();
    let formData: Record<string, unknown> = {
      projectCode: 'PRJ-1',
      items: [
        { division: 'IT', center_enum: 'Center Software' },
        { division: 'Finance', center_enum: 'Center Accounting' },
      ],
    };

    const formBlock = engine.createModel<FlowModel>({
      uid: 'subtable-parent-form-block',
      use: FlowModel,
    });
    Object.assign(formBlock, {
      emitter: {
        on: (_ev: string, fn: (p?: unknown) => void) => listeners.push(fn),
        off: vi.fn(),
      },
      setFieldValue,
    });
    formBlock.context.defineProperty('form', {
      value: {
        getFieldsValue: () => formData,
        getFieldValue: (namePath: string | Array<string | number>) => {
          if (Array.isArray(namePath) && namePath[0] === 'items' && typeof namePath[1] === 'number') {
            const items = formData.items as Array<Record<string, unknown>>;
            return items[namePath[1]]?.[String(namePath[2])];
          }
          return undefined;
        },
        setFieldValue,
      },
    });

    const rowForkCol = engine.createModel<FlowModel>({
      uid: 'subtable-col-row-0',
      use: SubTableColumnModel,
    });
    rowForkCol.setParent(formBlock);
    rowForkCol.context.defineProperty('fieldIndex', {
      value: ['items:0'],
    });
    rowForkCol.context.defineProperty('collectionField', {
      value: {
        name: 'center_enum',
        interface: 'select',
        uiSchema: {
          enum: [
            { label: 'Center Software', value: 'Center Software' },
            { label: 'Center Accounting', value: 'Center Accounting' },
          ],
        },
      },
    });

    const rowField = engine.createModel<FlowModel>({
      uid: 'subtable-select-row-0',
      use: SelectFieldModel,
    });
    rowField.setParent(rowForkCol);

    const ruleConfig: FieldSelectionOptionScopeParams = {
      rules: [
        {
          sourceFieldPath: 'division',
          operator: '$eq',
          matchValue: 'IT',
          allowedValues: ['Center Software'],
        },
        {
          sourceFieldPath: 'division',
          operator: '$eq',
          matchValue: 'Finance',
          allowedValues: ['Center Accounting'],
        },
      ],
      clearInvalidValue: true,
    };
    rowField.setStepParams(FIELD_OPTION_SCOPE_FLOW_KEY, FIELD_OPTION_SCOPE_STEP_KEY, ruleConfig);

    const step = SelectFieldModel.globalFlowRegistry.getFlow(FIELD_OPTION_SCOPE_FLOW_KEY)?.steps?.[
      FIELD_OPTION_SCOPE_STEP_KEY
    ] as TestStep;
    await step.handler?.({ model: rowField }, ruleConfig);

    expect(rowField.props.options).toEqual([{ label: 'Center Software', value: 'Center Software' }]);
    expect(setFieldValue).not.toHaveBeenCalled();

    // Switch row 0 division from IT -> Finance while row 1 remains untouched
    formData = {
      projectCode: 'PRJ-1',
      items: [
        { division: 'Finance', center_enum: 'Center Software' },
        { division: 'Finance', center_enum: 'Center Accounting' },
      ],
    };
    for (const listener of listeners) {
      listener({ allValues: formData });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(rowField.props.options).toEqual([{ label: 'Center Accounting', value: 'Center Accounting' }]);
    expect(setFieldValue).toHaveBeenCalledWith(['items', 0, 'center_enum'], null);
  });
});
