/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import { Tag } from 'antd';
import dayjs from 'dayjs';
import { getDisplayNumber, Icon, TableColumnModel } from '@nocobase/client-v2';
import type { Collection, CollectionField, FlowModel, PropertyMetaFactory } from '@nocobase/flow-engine';
import { createRecordMetaFactory, createRecordResolveOnServerWithLocal } from '@nocobase/flow-engine';
import { Row, rowKey } from './data';

type FastFieldProps = Record<string, unknown> & {
  addonAfter?: React.ReactNode;
  addonBefore?: React.ReactNode;
  className?: string;
  clickToOpen?: boolean;
  dataSource?: unknown[];
  dateFormat?: string;
  dateOnly?: boolean;
  displayStyle?: string;
  fieldNames?: { label?: string; value?: string };
  format?: string;
  formatStyle?: 'normal' | 'scientifix';
  numberStep?: number | string;
  options?: unknown[];
  overflowMode?: string;
  picker?: string;
  prefix?: React.ReactNode;
  separator?: '0,0.00' | '0.0,00' | '0 0,00' | '0.00';
  showTime?: boolean;
  showUnchecked?: boolean;
  space?: number;
  style?: React.CSSProperties;
  suffix?: React.ReactNode;
  target?: string;
  timeFormat?: string;
  titleField?: string;
  unitConversion?: number;
  unitConversionType?: '*' | '/';
};

type EnumOptionInput =
  | string
  | number
  | boolean
  | {
      color?: string;
      icon?: unknown;
      label?: React.ReactNode;
      value?: unknown;
    };

type NormalizedEnumOption = {
  color?: string;
  icon?: unknown;
  label: React.ReactNode;
  value: unknown;
};

type ClickableFork = FlowModel & {
  onClick?: (event: React.MouseEvent, currentRecord?: unknown) => void;
};

type CollectionFieldExtended = CollectionField & {
  enum?: EnumOptionInput[];
  targetCollection?: Collection & {
    template?: string;
    titleCollectionField?: CollectionField;
    titleField?: string;
    options?: { titleField?: string };
  };
  targetCollectionTitleFieldName?: string;
  uiSchema?: { enum?: EnumOptionInput[] };
};

const KNOWN_STATIC_FIELD_FLOWS = new Set([
  'displayFieldSettings',
  'numberSettings',
  'datetimeSettings',
  'timeSettings',
  'displayCollectionSelectSettings',
  'fieldSettings',
  'textCopySettings',
]);

const SUPPORTED_FAST_FIELD_USES = new Set([
  'DisplayTextFieldModel',
  'DisplayNumberFieldModel',
  'DisplayPercentFieldModel',
  'DisplayEnumFieldModel',
  'DisplayDateTimeFieldModel',
  'DisplayTimeFieldModel',
  'DisplayCheckboxFieldModel',
  'DisplayURLFieldModel',
  'DisplayTitleFieldModel',
  'DisplayPasswordFieldModel',
  'DisplayIconFieldModel',
  'DisplayJSONFieldModel',
]);

const COLUMN_ONLY_PROP_KEYS = new Set([
  'align',
  'dataIndex',
  'editable',
  'ellipsis',
  'fixed',
  'key',
  'onCell',
  'onHeaderCell',
  'render',
  'sorter',
  'sortField',
  'title',
  'tooltip',
  'width',
]);

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasDisplayValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

function readSegments(source: unknown, segments: readonly string[]): unknown {
  let current: unknown = source;
  for (let i = 0; i < segments.length; i++) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segments[i]];
  }
  return current;
}

function getTitleFieldName(field?: CollectionFieldExtended): string | undefined {
  const target = field?.targetCollection;
  return (
    field?.targetCollectionTitleFieldName ||
    target?.titleCollectionField?.name ||
    target?.titleField ||
    target?.options?.titleField
  );
}

function normalizeDisplayValue(value: unknown, field?: CollectionFieldExtended): unknown {
  if (!hasDisplayValue(value) || React.isValidElement(value)) return value;
  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return value;
  if (Array.isArray(value)) {
    const parts = value.map((item) => normalizeDisplayValue(item, field)).filter(hasDisplayValue);
    return parts.length ? parts.map(String).join(', ') : undefined;
  }
  if (value instanceof Date) return value.toISOString();
  if (isRecordObject(value)) {
    const titleFieldName = getTitleFieldName(field);
    if (titleFieldName) {
      const targetField = (field?.targetCollection?.getField?.(titleFieldName) ||
        field?.targetCollection?.titleCollectionField) as CollectionFieldExtended | undefined;
      return normalizeDisplayValue(value[titleFieldName], targetField);
    }
    return undefined;
  }
  return value;
}

function transformNestedTreeItems(inputData: unknown): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  function visit(node: unknown) {
    if (!isRecordObject(node)) return;
    if (node.parent) visit(node.parent);
    result.push(node);
  }
  if (inputData) visit(inputData);
  return result;
}

function stripTimeFromFormat(format?: string): string | undefined {
  return format ? format.replace(/\s*[Hh]{1,2}:mm(?::ss)?(?:\.SSS)?(?:\s*[aA])?/g, '').trim() : format;
}

function getPickerFormat(picker?: string): string {
  switch (picker) {
    case 'week':
      return 'YYYY[W]W';
    case 'month':
      return 'YYYY-MM';
    case 'quarter':
      return 'YYYY[Q]Q';
    case 'year':
      return 'YYYY';
    default:
      return 'YYYY-MM-DD';
  }
}

function resolveDateTimeFormat(props: FastFieldProps): string {
  const { dateOnly, picker = 'date', format, dateFormat, showTime, timeFormat } = props;
  const normalizedFormat = stripTimeFromFormat(format);
  if (picker !== 'date') {
    return dateFormat || normalizedFormat || getPickerFormat(picker);
  }
  if (!dateOnly && !dateFormat && typeof showTime === 'undefined' && !timeFormat && normalizedFormat && format) {
    return format;
  }
  const baseDateFormat = dateFormat || normalizedFormat || getPickerFormat(picker);
  if (showTime) {
    return `${baseDateFormat} ${timeFormat || 'HH:mm:ss'}`;
  }
  return baseDateFormat;
}

function isTranslationTemplate(value: unknown): value is string {
  return typeof value === 'string' && /\{\{\s*t\s*\(/.test(value);
}

function translateMaybeTemplate(value: unknown, translate: (key: string) => string): unknown {
  if (typeof value === 'string' && value.startsWith('{{') && value.endsWith('}}')) {
    return translate(value);
  }
  return value;
}

function buildEnumOptionMap(
  rawOptions: unknown,
  translate: (key: string) => string,
): Map<string, NormalizedEnumOption> {
  const map = new Map<string, NormalizedEnumOption>();
  if (!Array.isArray(rawOptions)) return map;
  for (const raw of rawOptions as EnumOptionInput[]) {
    let option: NormalizedEnumOption;
    if (isRecordObject(raw)) {
      const value = typeof raw.value === 'undefined' ? raw.label : raw.value;
      const rawLabel = typeof raw.label === 'undefined' ? String(value ?? '') : raw.label;
      const label = isTranslationTemplate(rawLabel) ? translate(rawLabel) : (rawLabel as React.ReactNode);
      option = {
        value,
        label,
        color: typeof raw.color === 'string' ? raw.color : undefined,
        icon: raw.icon,
      };
    } else {
      const text = String(raw);
      option = { value: raw, label: isTranslationTemplate(text) ? translate(text) : text };
    }
    map.set(String(option.value), option);
  }
  return map;
}

function renderOptionIcon(icon: unknown): React.ReactNode {
  if (!icon) return undefined;
  if (typeof icon === 'string') return <Icon type={icon} />;
  if (React.isValidElement(icon)) return icon;
  return undefined;
}

function resolveFieldUse(field: FlowModel): string | undefined {
  if (typeof field.use === 'string' && field.use) return field.use;
  const ctorName = field.constructor?.name;
  return ctorName && ctorName !== 'Object' ? ctorName : undefined;
}

function getColumnFieldModel(column: TableColumnModel): FlowModel | undefined {
  const field = column.subModels?.field;
  if (!field || Array.isArray(field)) return undefined;
  return field;
}

export function canFastRenderTableColumn(column: FlowModel): column is TableColumnModel {
  if (!(column instanceof TableColumnModel)) return false;
  if (column.constructor !== TableColumnModel) return false;
  if (column.hidden || Reflect.get(column, '__autoFlowError') || !column.collectionField) return false;

  const field = getColumnFieldModel(column);
  if (!field) return false;

  const fieldUse = resolveFieldUse(field);
  if (!fieldUse || !SUPPORTED_FAST_FIELD_USES.has(fieldUse)) return false;

  if (field.flowRegistry && field.flowRegistry.getFlows().size > 0) return false;

  const beforeRenderFlows = typeof field.getEventFlows === 'function' ? field.getEventFlows('beforeRender') : [];
  for (const flow of beforeRenderFlows) {
    if (!KNOWN_STATIC_FIELD_FLOWS.has(flow.key)) return false;
  }

  // Respect @nocobase/plugin-text-copy when the copy button is explicitly enabled on a text column.
  const copyStep = field.getStepParams?.('textCopySettings', 'displayCopyButton') as
    | { displayCopyButton?: boolean }
    | undefined;
  const fieldProps = field.getProps?.() as { displayCopyButton?: boolean } | undefined;
  if (copyStep?.displayCopyButton === true || fieldProps?.displayCopyButton === true) {
    return false;
  }

  if (fieldUse === 'DisplayEnumFieldModel') {
    const iface = column.collectionField.interface;
    if (iface === 'collection' || iface === 'tableoid') {
      const merged = mergeDisplayProps(column, field);
      if (!Array.isArray(merged.dataSource) && !Array.isArray(merged.options)) return false;
    }
  }

  return true;
}

function createRecordContextMeta(fork: FlowModel): PropertyMetaFactory {
  return createRecordMetaFactory(
    () => (fork.context as { collection?: Collection }).collection,
    fork.context.t('Current record'),
    (ctx) => {
      try {
        const coll = (ctx as { collection?: Collection }).collection;
        const rec = (ctx as { record?: Row }).record;
        const name = coll?.name;
        const dataSourceKey = coll?.dataSourceKey;
        const filterByTk = coll?.getFilterByTK?.(rec);
        if (!name || typeof filterByTk === 'undefined' || filterByTk === null) return undefined;
        return { collection: name, dataSourceKey, filterByTk };
      } catch {
        return undefined;
      }
    },
  );
}

function invokeFieldClickToOpen(
  column: TableColumnModel,
  field: FlowModel,
  record: Row,
  index: number,
  event: React.MouseEvent,
  itemRecord?: unknown,
) {
  const collection = column.context.collection as Collection | undefined;
  const keyField = collection?.filterTargetKey || 'id';
  const rk = rowKey(record, keyField);
  const recordIndex = (record.__index as string | number | undefined) ?? index;
  const fork = field.createFork({}, `${recordIndex}_${String(rk)}`) as ClickableFork;
  const recordMeta = createRecordContextMeta(fork);
  fork.context.defineProperty('record', {
    get: () => record,
    resolveOnServer: createRecordResolveOnServerWithLocal(
      () => (fork.context as { collection?: Collection }).collection,
      () => record,
    ),
    meta: recordMeta,
    cache: false,
  });
  fork.context.defineProperty('recordIndex', {
    get: () => recordIndex,
  });
  fork.onClick?.(event, itemRecord);
}

function mergeDisplayProps(column: TableColumnModel, field: FlowModel): FastFieldProps {
  const merged: FastFieldProps = {};
  const colProps = column.props as Record<string, unknown>;
  for (const key of Object.keys(colProps)) {
    if (!COLUMN_ONLY_PROP_KEYS.has(key)) {
      merged[key] = colProps[key];
    }
  }
  const fieldProps = field.getProps() as Record<string, unknown>;
  for (const key of Object.keys(fieldProps)) {
    if (fieldProps[key] !== undefined) {
      merged[key] = fieldProps[key];
    }
  }
  return merged;
}

const SCIENTIFIC_NOTATION_RE = /^([^<]+)×10<sup>(-?\d+)<\/sup>$/;
const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

function renderFormattedNumber(formattedStr: string): { node: React.ReactNode; isScientific: boolean } {
  const match = SCIENTIFIC_NOTATION_RE.exec(formattedStr);
  if (match) {
    return {
      node: (
        <>
          {match[1]}×10<sup>{match[2]}</sup>
        </>
      ),
      isScientific: true,
    };
  }
  return { node: formattedStr, isScientific: false };
}

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return SAFE_URL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

function formatPercentInput(value: unknown): number | null {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return null;
  return Number((num * 100).toPrecision(12));
}

export function createFastColumnRenderer(
  column: TableColumnModel,
): (value: unknown, record: Row, index: number) => React.ReactNode {
  const field = getColumnFieldModel(column);
  const fieldUse = field ? resolveFieldUse(field) : undefined;
  if (!field || !fieldUse) {
    return () => null;
  }
  const collectionField = column.collectionField as CollectionFieldExtended;
  const props = mergeDisplayProps(column, field);
  const translate = (key: string) => {
    if (typeof field.translate === 'function') return field.translate(key);
    if (typeof column.context?.t === 'function') return column.context.t(key);
    return key;
  };

  const prefixFieldPath = column.context?.prefixFieldPath;
  const rawNamePath =
    prefixFieldPath && column.fieldPath?.startsWith(`${prefixFieldPath}.`)
      ? column.fieldPath.replace(`${prefixFieldPath}.`, '')
      : column.fieldPath || (typeof column.props.dataIndex === 'string' ? column.props.dataIndex : '');
  const segments = rawNamePath ? rawNamePath.split('.') : [];

  const overflowMode = typeof props.overflowMode === 'string' ? props.overflowMode : 'ellipsis';
  const wrapText = overflowMode === 'wrap';
  const isEllipsis = overflowMode === 'ellipsis';
  const clickToOpen = props.clickToOpen === true;
  const isTagDisplay = props.displayStyle === 'tag';
  const titleField =
    typeof props.titleField === 'string' && props.titleField
      ? props.titleField
      : typeof props.fieldNames?.label === 'string' && props.fieldNames.label
        ? props.fieldNames.label
        : undefined;
  const titleCollectionField = titleField
    ? ((collectionField.targetCollection?.getField?.(titleField) || collectionField) as CollectionFieldExtended)
    : collectionField;
  const isTreeTarget = collectionField.targetCollection?.template === 'tree';

  const enumMap =
    fieldUse === 'DisplayEnumFieldModel'
      ? buildEnumOptionMap(
          props.dataSource || props.options || collectionField.enum || collectionField.uiSchema?.enum,
          translate,
        )
      : undefined;
  const dateFormat = fieldUse === 'DisplayDateTimeFieldModel' ? resolveDateTimeFormat(props) : undefined;
  const timeFormat =
    fieldUse === 'DisplayTimeFieldModel' ? String(props.timeFormat || props.format || 'HH:mm:ss') : undefined;
  const numberConfig =
    fieldUse === 'DisplayNumberFieldModel' || fieldUse === 'DisplayPercentFieldModel'
      ? {
          formatStyle: props.formatStyle,
          unitConversion: props.unitConversion,
          unitConversionType: props.unitConversionType,
          separator: props.separator,
          numberStep: props.numberStep as number | undefined,
        }
      : undefined;
  const percentAddonBefore = props.addonBefore ?? '';
  const percentAddonAfter = props.addonAfter ?? '%';
  const textStyle = props.style;
  const textClassName = props.className;

  function renderPrimitiveValue(displayValue: unknown): { node: React.ReactNode; plainText?: string } {
    switch (fieldUse) {
      case 'DisplayTextFieldModel': {
        if (!hasDisplayValue(displayValue)) return { node: null };
        const translated = translateMaybeTemplate(displayValue, translate);
        const text = String(translated);
        const node =
          props.prefix || props.suffix || textStyle || textClassName ? (
            <span className={textClassName} style={textStyle}>
              {props.prefix}
              {text}
              {props.suffix}
            </span>
          ) : (
            text
          );
        return {
          node,
          plainText:
            typeof props.prefix === 'string' || typeof props.suffix === 'string'
              ? `${typeof props.prefix === 'string' ? props.prefix : ''}${text}${
                  typeof props.suffix === 'string' ? props.suffix : ''
                }`
              : text,
        };
      }

      case 'DisplayTitleFieldModel': {
        if (!hasDisplayValue(displayValue)) return { node: null };
        const text = String(displayValue);
        return { node: text, plainText: text };
      }

      case 'DisplayNumberFieldModel': {
        if (!hasDisplayValue(displayValue)) return { node: null };
        const formatted = getDisplayNumber({ ...numberConfig, value: displayValue });
        if (formatted === null || formatted === undefined || formatted === '') return { node: null };
        const formattedStr = String(formatted);
        const { node: valueNode, isScientific } = renderFormattedNumber(formattedStr);
        const node =
          props.addonBefore || props.addonAfter || textStyle || textClassName ? (
            <span className={textClassName} style={textStyle}>
              {props.addonBefore}
              {valueNode}
              {props.addonAfter}
            </span>
          ) : (
            valueNode
          );
        return { node, plainText: isScientific ? undefined : formattedStr };
      }

      case 'DisplayPercentFieldModel': {
        if (displayValue === null || displayValue === undefined || displayValue === '') return { node: null };
        const scaled = formatPercentInput(displayValue);
        if (scaled === null) return { node: null };
        const formatted = getDisplayNumber({ ...numberConfig, value: scaled });
        if (formatted === null || formatted === undefined || formatted === '') return { node: null };
        const formattedStr = String(formatted);
        const { node: valueNode, isScientific } = renderFormattedNumber(formattedStr);
        const node = (
          <span className={textClassName} style={textStyle}>
            {percentAddonBefore}
            {valueNode}
            {percentAddonAfter}
          </span>
        );
        return {
          node,
          plainText:
            isScientific || typeof percentAddonBefore !== 'string' || typeof percentAddonAfter !== 'string'
              ? undefined
              : `${percentAddonBefore}${formattedStr}${percentAddonAfter}`,
        };
      }

      case 'DisplayDateTimeFieldModel': {
        if (!displayValue) return { node: null };
        const parsed = dayjs(displayValue as string | number | Date);
        const formatted = parsed.isValid() ? parsed.format(dateFormat) : '';
        const node =
          textClassName || textStyle ? (
            <span className={textClassName} style={textStyle}>
              {formatted}
            </span>
          ) : (
            formatted
          );
        return { node, plainText: formatted || undefined };
      }

      case 'DisplayTimeFieldModel': {
        if (!displayValue) return { node: null };
        const parsed = dayjs(String(displayValue), 'HH:mm:ss');
        const formatted = parsed.isValid() ? parsed.format(timeFormat) : String(displayValue);
        const node =
          props.prefix || props.suffix || textClassName || textStyle ? (
            <span className={textClassName} style={textStyle}>
              {props.prefix}
              {formatted}
              {props.suffix}
            </span>
          ) : (
            formatted
          );
        return { node, plainText: formatted };
      }

      case 'DisplayURLFieldModel': {
        if (!hasDisplayValue(displayValue)) return { node: null };
        const href = String(displayValue);
        if (!isSafeHref(href)) {
          return {
            node: (
              <span className={textClassName} style={{ ...(textStyle || {}), overflowWrap: 'anywhere' }}>
                {href}
              </span>
            ),
            plainText: href,
          };
        }
        return {
          node: (
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={href.trim()}
              className={textClassName}
              style={{ ...(textStyle || {}), overflowWrap: 'anywhere' }}
              onClick={(event) => event.stopPropagation()}
            >
              {href}
            </a>
          ),
          plainText: href,
        };
      }

      default:
        return { node: hasDisplayValue(displayValue) ? String(displayValue) : null };
    }
  }

  function renderEnumValues(rawValue: unknown): React.ReactNode {
    if (rawValue === null || rawValue === undefined || rawValue === '') return null;
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    if (values.length === 0) return null;
    return values.map((item, idx) => {
      const option = enumMap?.get(String(item));
      const label = option ? option.label : String(item ?? '');
      const key = `${String(option?.value ?? item)}-${idx}`;
      return (
        <Tag key={key} color={option?.color} icon={renderOptionIcon(option?.icon)}>
          {label}
        </Tag>
      );
    });
  }

  function renderStyledItem(
    rawItemValue: unknown,
    rowRecord: Row,
    rowIndex: number,
    itemRecord?: unknown,
    isToMany?: boolean,
  ): { node: React.ReactNode; plainText?: string } {
    if (fieldUse === 'DisplayEnumFieldModel') {
      const empty =
        rawItemValue === null ||
        rawItemValue === undefined ||
        rawItemValue === '' ||
        (Array.isArray(rawItemValue) && rawItemValue.length === 0);
      const rendered = empty ? (itemRecord ? 'N/A' : null) : renderEnumValues(rawItemValue);
      if (!rendered) return { node: null };
      if (clickToOpen) {
        return {
          node: (
            <a
              className="nb-table-optimizer-link"
              style={isToMany ? { display: 'inline-block' } : undefined}
              onClick={(event) => {
                event.stopPropagation();
                invokeFieldClickToOpen(column, field, rowRecord, rowIndex, event, itemRecord);
              }}
            >
              {rendered}
            </a>
          ),
        };
      }
      return { node: rendered };
    }

    const displayValue = normalizeDisplayValue(rawItemValue, titleCollectionField);
    if (!hasDisplayValue(displayValue) && isRecordObject(rawItemValue) && props.target) {
      return { node: null };
    }
    const { node: primitiveNode, plainText } = renderPrimitiveValue(displayValue);
    const hasVal = hasDisplayValue(displayValue);
    const display = itemRecord ? (hasVal ? primitiveNode : 'N/A') : primitiveNode;
    if (display === null || display === undefined) return { node: null };

    if (isTagDisplay) {
      if (!hasVal) return { node: null };
      return {
        node: (
          <Tag
            className={clickToOpen ? 'nb-table-optimizer-clickable-tag' : undefined}
            style={isToMany ? { display: 'inline-block' } : undefined}
            onClick={
              clickToOpen
                ? (event) => {
                    event.stopPropagation();
                    invokeFieldClickToOpen(column, field, rowRecord, rowIndex, event, itemRecord);
                  }
                : undefined
            }
          >
            {display}
          </Tag>
        ),
        plainText,
      };
    }

    if (clickToOpen) {
      return {
        node: (
          <a
            className="nb-table-optimizer-link"
            style={isToMany ? { display: 'inline-block' } : undefined}
            onClick={(event) => {
              event.stopPropagation();
              invokeFieldClickToOpen(column, field, rowRecord, rowIndex, event, itemRecord);
            }}
          >
            {display}
          </a>
        ),
        plainText,
      };
    }

    return { node: display, plainText };
  }

  return function fastRenderCell(_value: unknown, record: Row, index: number): React.ReactNode {
    const rawValue = segments.length > 0 ? readSegments(record, segments) : _value;

    if (fieldUse === 'DisplayCheckboxFieldModel') {
      if (rawValue) {
        return <CheckOutlined className={textClassName} style={{ color: '#52c41a', ...(textStyle || {}) }} />;
      }
      return props.showUnchecked ? (
        <CloseOutlined className={textClassName} style={{ color: '#ff4d4f', ...(textStyle || {}) }} />
      ) : (
        <span
          className={`nb-table-optimizer-checkbox-off${textClassName ? ` ${textClassName}` : ''}`}
          style={textStyle}
          aria-hidden="true"
        />
      );
    }

    if (fieldUse === 'DisplayPasswordFieldModel') {
      return rawValue ? (
        <span className={textClassName} style={textStyle}>
          ********
        </span>
      ) : null;
    }

    if (fieldUse === 'DisplayIconFieldModel') {
      return typeof rawValue === 'string' && rawValue ? (
        <Icon type={rawValue} className={textClassName} style={textStyle} />
      ) : null;
    }

    if (fieldUse === 'DisplayJSONFieldModel') {
      if (rawValue === undefined || rawValue === null) return null;
      let content = '';
      try {
        content = JSON.stringify(rawValue, null, typeof props.space === 'number' ? props.space : 2);
      } catch {
        content = translate('Invalid JSON format');
      }
      if (isEllipsis) {
        return (
          <span className={`nb-table-optimizer-json nb-table-optimizer-ellipsis`} style={textStyle} title={content}>
            {content}
          </span>
        );
      }
      return (
        <pre className="nb-table-optimizer-json-pre" style={textStyle}>
          {content}
        </pre>
      );
    }

    if (titleField) {
      if (rawValue === null || rawValue === undefined) return null;
      const items = Array.isArray(rawValue) ? rawValue : [rawValue];
      if (items.length === 0) return null;
      const isToMany = Array.isArray(rawValue);
      const nodes: React.ReactNode[] = [];
      const textParts: string[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        let itemVal: unknown;
        if (isTreeTarget && !isTagDisplay) {
          const nested = transformNestedTreeItems(item);
          itemVal = nested.length ? nested.map((node) => node[titleField]).join(' / ') : null;
        } else {
          itemVal = isRecordObject(item) ? item[titleField] : undefined;
        }
        const rendered = renderStyledItem(itemVal, record, index, item, isToMany);
        if (rendered.node !== null && rendered.node !== undefined) {
          if (i > 0 && !isTagDisplay) {
            nodes.push(<React.Fragment key={`sep-${i}`}>, </React.Fragment>);
          }
          nodes.push(<React.Fragment key={`item-${i}`}>{rendered.node}</React.Fragment>);
          if (rendered.plainText) textParts.push(rendered.plainText);
        }
      }
      if (nodes.length === 0) return null;
      const titleAttr = isEllipsis && textParts.length > 0 ? textParts.join(', ') : undefined;
      return (
        <span className={wrapText ? 'nb-table-optimizer-wrap' : 'nb-table-optimizer-ellipsis'} title={titleAttr}>
          {nodes}
        </span>
      );
    }

    const rendered = renderStyledItem(rawValue, record, index);
    if (rendered.node === null || rendered.node === undefined) return null;

    return (
      <span
        className={wrapText ? 'nb-table-optimizer-wrap' : 'nb-table-optimizer-ellipsis'}
        title={isEllipsis ? rendered.plainText : undefined}
      >
        {rendered.node}
      </span>
    );
  };
}
