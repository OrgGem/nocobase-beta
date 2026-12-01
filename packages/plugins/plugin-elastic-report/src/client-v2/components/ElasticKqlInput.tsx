/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { SearchOutlined } from '@ant-design/icons';
import { AutoComplete, Input, Space, Spin, Tag, Typography } from 'antd';
import type { AutoCompleteProps, InputRef } from 'antd';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EsFieldCapability, FieldTopValueBucket, FieldTopValuesResult, ReportRowHit } from '../../shared/types';
import { useT } from '../locale';
import {
  type KqlSuggestionCategory,
  type KqlSuggestionItem,
  buildKqlSuggestions,
  canFetchFieldTopValues,
} from '../utils/kqlAutocomplete';

const { Text } = Typography;

const RUN_FREETEXT_SENTINEL = '__es_kql_run_freetext__';
const LOADING_VALUES_SENTINEL = '__es_kql_loading_values__';

export interface ElasticKqlInputProps {
  id?: string;
  value?: string;
  placeholder?: string;
  ariaLabel?: string;
  style?: React.CSSProperties;
  disabled?: boolean;
  fields?: EsFieldCapability[];
  sampleRows?: ReportRowHit[];
  onInspectTopValues?: (field: string) => Promise<FieldTopValuesResult>;
  onFocusEnsureFields?: () => void;
  onChange?: (nextValue: string) => void;
  onClear?: () => void;
  onSubmit?: (submittedValue: string) => void;
}

export const ElasticKqlInput: React.FC<ElasticKqlInputProps> = ({
  id,
  value = '',
  placeholder,
  ariaLabel,
  style,
  disabled = false,
  fields = [],
  sampleRows,
  onInspectTopValues,
  onFocusEnsureFields,
  onChange,
  onClear,
  onSubmit,
}) => {
  const t = useT();
  const inputRef = useRef<InputRef>(null);

  const [open, setOpen] = useState(false);
  const [cursorPos, setCursorPos] = useState<number>(value.length);
  const [topValuesCache, setTopValuesCache] = useState<Record<string, FieldTopValueBucket[]>>({});
  const [loadingField, setLoadingField] = useState<string | null>(null);

  const inFlightFieldsRef = useRef<Set<string>>(new Set());
  const onInspectRef = useRef(onInspectTopValues);
  onInspectRef.current = onInspectTopValues;

  const justSelectedOptionRef = useRef(false);
  const keepOpenAfterSelectRef = useRef(false);
  const lastCompositionEndAtRef = useRef<number | null>(null);

  // Reset cached top values when field schema changes (e.g. switching Data View or Report)
  const fieldsSignature = useMemo(() => fields.map((f) => `${f.name}:${f.type}`).join('|'), [fields]);
  useEffect(() => {
    setTopValuesCache({});
    inFlightFieldsRef.current.clear();
    setLoadingField(null);
  }, [fieldsSignature]);

  // Clamp cursor position if external value shrinks
  const effectiveCursorPos = Math.min(cursorPos, value.length);

  const prelim = useMemo(
    () =>
      buildKqlSuggestions({
        input: value,
        cursorPos: effectiveCursorPos,
        fields,
        sampleRows,
        t,
      }),
    [effectiveCursorPos, fields, sampleRows, t, value],
  );

  const activeValueField = prelim.context.stage === 'value' ? prelim.context.field : undefined;
  const activeValueFieldMeta = prelim.context.fieldMeta;

  // Lazy-fetch top field values from Elasticsearch when user enters value position
  useEffect(() => {
    if (!open || !activeValueField || !onInspectRef.current) {
      return;
    }
    if (!canFetchFieldTopValues(activeValueFieldMeta)) {
      return;
    }
    if (activeValueField in topValuesCache || inFlightFieldsRef.current.has(activeValueField)) {
      return;
    }

    let cancelled = false;
    inFlightFieldsRef.current.add(activeValueField);
    setLoadingField(activeValueField);

    const loadFieldValues = async () => {
      try {
        const res = await onInspectRef.current?.(activeValueField);
        if (!cancelled) {
          setTopValuesCache((prev) => ({
            ...prev,
            [activeValueField]: res?.buckets ?? [],
          }));
        }
      } catch {
        if (!cancelled) {
          setTopValuesCache((prev) => ({
            ...prev,
            [activeValueField]: [],
          }));
        }
      } finally {
        inFlightFieldsRef.current.delete(activeValueField);
        if (!cancelled) {
          setLoadingField((prev) => (prev === activeValueField ? null : prev));
        }
      }
    };

    loadFieldValues();
    return () => {
      cancelled = true;
    };
  }, [activeValueField, activeValueFieldMeta, open, topValuesCache]);

  const { context, items } = useMemo(
    () =>
      buildKqlSuggestions({
        input: value,
        cursorPos: effectiveCursorPos,
        fields,
        topValueBuckets: activeValueField ? topValuesCache[activeValueField] ?? [] : [],
        sampleRows,
        t,
      }),
    [activeValueField, effectiveCursorPos, fields, sampleRows, t, topValuesCache, value],
  );

  const { groupedOptions, itemByOptionValue } = useMemo(() => {
    const map = new Map<string, KqlSuggestionItem>();
    const byCat = new Map<
      KqlSuggestionCategory,
      Array<{ value: string; label: React.ReactNode; disabled?: boolean }>
    >();

    const pushRow = (
      cat: KqlSuggestionCategory,
      row: { value: string; label: React.ReactNode; disabled?: boolean },
    ) => {
      const list = byCat.get(cat) ?? [];
      list.push(row);
      byCat.set(cat, list);
    };

    if (context.stage === 'value' && activeValueField && loadingField === activeValueField) {
      pushRow('value', {
        value: LOADING_VALUES_SENTINEL,
        disabled: true,
        label: (
          <Space size={6}>
            <Spin size="small" />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('Loading field values...')}
            </Text>
          </Space>
        ),
      });
    }

    for (const item of items) {
      const optionValue = item.submitImmediately ? RUN_FREETEXT_SENTINEL : item.nextQuery;
      if (map.has(optionValue)) continue;
      map.set(optionValue, item);

      pushRow(item.category, {
        value: optionValue,
        label: (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              width: '100%',
              minWidth: 0,
            }}
          >
            <Text
              code
              style={{
                fontSize: 12,
                margin: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: '58%',
              }}
            >
              {item.displayToken}
            </Text>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                minWidth: 0,
                flexShrink: 1,
                overflow: 'hidden',
              }}
            >
              {item.badge && (
                <Tag bordered={false} style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}>
                  {item.badge}
                </Tag>
              )}
              <Text
                type="secondary"
                style={{
                  fontSize: 12,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {item.description}
              </Text>
            </span>
          </div>
        ),
      });
    }

    const categoryOrder: Array<{ cat: KqlSuggestionCategory; title: string }> = [
      {
        cat: 'field',
        title: !value.trim()
          ? `${t('Suggested Fields')} — ${t('Type keywords freely or select a field below')}`
          : t('Suggested Fields'),
      },
      { cat: 'operator', title: t('Comparisons & Operators') },
      { cat: 'value', title: t('Suggested Values') },
      { cat: 'connector', title: t('Combine Conditions') },
      { cat: 'free_text', title: t('Free-text Search') },
    ];

    const groups: NonNullable<AutoCompleteProps['options']> = [];
    for (const { cat, title } of categoryOrder) {
      const rows = byCat.get(cat);
      if (rows && rows.length > 0) {
        groups.push({
          label: (
            <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>
              {title}
            </Text>
          ),
          options: rows,
        });
      }
    }

    return { groupedOptions: groups, itemByOptionValue: map };
  }, [activeValueField, context.stage, items, loadingField, t, value]);

  const syncCursorFromDom = (target?: HTMLInputElement | null) => {
    const el = target ?? inputRef.current?.input ?? null;
    if (el && typeof el.selectionStart === 'number') {
      setCursorPos(el.selectionStart);
    }
  };

  const handleSelect = (selectedVal: string) => {
    const picked = itemByOptionValue.get(selectedVal);
    justSelectedOptionRef.current = true;
    queueMicrotask(() => {
      justSelectedOptionRef.current = false;
    });

    if (!picked) {
      return;
    }

    if (picked.submitImmediately) {
      keepOpenAfterSelectRef.current = false;
      setOpen(false);
      onSubmit?.(value);
      return;
    }

    setCursorPos(picked.nextCursor);
    onChange?.(picked.nextQuery);

    if (picked.keepOpen) {
      keepOpenAfterSelectRef.current = true;
      setOpen(true);
    } else {
      keepOpenAfterSelectRef.current = false;
      setOpen(false);
    }

    const focusAndPlaceCaret = () => {
      const el = inputRef.current?.input;
      if (el) {
        el.focus();
        try {
          el.setSelectionRange(picked.nextCursor, picked.nextCursor);
        } catch {
          // Ignore selection errors on unsupported input types
        }
      }
    };

    focusAndPlaceCaret();
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(focusAndPlaceCaret);
    }
  };

  return (
    <AutoComplete
      id={id}
      value={value}
      options={groupedOptions}
      open={open && groupedOptions.length > 0}
      disabled={disabled}
      filterOption={false}
      defaultActiveFirstOption={false}
      popupMatchSelectWidth={false}
      dropdownStyle={{ minWidth: 320, maxWidth: 'min(480px, calc(100vw - 32px))' }}
      style={style}
      onDropdownVisibleChange={(nextVisible) => {
        if (!nextVisible && keepOpenAfterSelectRef.current) {
          keepOpenAfterSelectRef.current = false;
          setOpen(true);
          return;
        }
        setOpen(nextVisible);
      }}
      onChange={(nextVal) => {
        if (nextVal === RUN_FREETEXT_SENTINEL || nextVal === LOADING_VALUES_SENTINEL) {
          return;
        }
        onChange?.(nextVal);
      }}
      onSelect={handleSelect}
    >
      <Input
        ref={inputRef}
        allowClear
        aria-label={ariaLabel ?? t('KQL / Search Query')}
        placeholder={placeholder ?? t('Search KQL, e.g. status >= 500 AND service: "api"')}
        prefix={<SearchOutlined aria-hidden="true" />}
        onFocus={(e) => {
          onFocusEnsureFields?.();
          syncCursorFromDom(e.currentTarget);
          setOpen(true);
        }}
        onClick={(e) => {
          syncCursorFromDom(e.currentTarget);
        }}
        onChange={(e) => {
          const nextVal = e.target.value;
          setCursorPos(e.target.selectionStart ?? nextVal.length);
          if (nextVal === '' && e.type === 'click') {
            onClear?.();
          }
        }}
        onKeyUp={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
            syncCursorFromDom(e.currentTarget);
          }
        }}
        onCompositionEnd={(e) => {
          lastCompositionEndAtRef.current = e.timeStamp;
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (justSelectedOptionRef.current) {
              justSelectedOptionRef.current = false;
              e.preventDefault();
              return;
            }
            // IME-safe Enter guard (modern-web-guidance: ime-safe-enter-submit)
            if (
              e.nativeEvent.isComposing ||
              e.keyCode === 229 ||
              (lastCompositionEndAtRef.current !== null && Math.abs(e.timeStamp - lastCompositionEndAtRef.current) < 50)
            ) {
              e.preventDefault();
              return;
            }
            e.preventDefault();
            keepOpenAfterSelectRef.current = false;
            setOpen(false);
            onSubmit?.(value);
          }
        }}
      />
    </AutoComplete>
  );
};
