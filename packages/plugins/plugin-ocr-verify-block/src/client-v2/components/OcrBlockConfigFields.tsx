/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { observer, useForm } from '@formily/react';
import { useFlowContext } from '@nocobase/flow-engine';
import { Button, Input, Select, Space } from 'antd';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { OcrColumnMapping } from '../../shared/types';
import { useT } from '../locale';

export type FieldPickerKind = 'attachment' | 'json' | 'status' | 'scalar';

type FieldMeta = {
  name: string;
  title?: string;
  type?: string;
  interface?: string;
  target?: string;
};

type CollectionMeta = {
  name: string;
  title?: string;
  filterTargetKey?: string | string[];
  getFields?: () => FieldMeta[];
};

const RELATION_TYPES = new Set(['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray']);
const SYSTEM_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'createdById', 'updatedById']);

function useResolvedCollection(explicitCollectionName?: string): CollectionMeta | undefined {
  const ctx = useFlowContext();
  const ds = ctx.dataSourceManager?.getDataSource?.('main');
  const targetName = explicitCollectionName || ctx.collection?.name || ctx.view?.inputArgs?.collectionName;
  if (!targetName) return undefined;
  return (ds?.getCollection?.(targetName) || ctx.collection) as CollectionMeta | undefined;
}

export const CollectionPicker = observer(function CollectionPicker({
  value,
  onChange,
  disabled,
}: {
  value?: string;
  onChange?: (next?: string) => void;
  disabled?: boolean;
}) {
  const ctx = useFlowContext();
  const t = useT();
  const collections = (ctx.dataSourceManager?.getDataSource?.('main')?.getCollections?.() || []) as CollectionMeta[];

  const options = useMemo(() => {
    const list = collections.map((col) => ({
      value: col.name,
      label: col.title && col.title !== col.name ? `${col.title} (${col.name})` : col.name,
    }));
    if (value && !list.some((opt) => opt.value === value)) {
      list.unshift({ value, label: value });
    }
    return list;
  }, [collections, value]);

  if (options.length === 0) {
    return (
      <Input
        value={value || ''}
        disabled={disabled}
        placeholder={t('Collection')}
        onChange={(e) => onChange?.(e.target.value || undefined)}
      />
    );
  }

  return (
    <Select
      allowClear
      showSearch
      optionFilterProp="label"
      disabled={disabled}
      value={value || undefined}
      placeholder={ctx.collection?.name ? `${t('Current')}: ${ctx.collection.name}` : t('Select collection')}
      options={options}
      onChange={(next) => onChange?.(next || undefined)}
    />
  );
});

export const CollectionFieldPicker = observer(function CollectionFieldPicker({
  value,
  onChange,
  disabled,
  fieldKind,
  allowClear = true,
}: {
  value?: string;
  onChange?: (next?: string) => void;
  disabled?: boolean;
  fieldKind: FieldPickerKind;
  allowClear?: boolean;
}) {
  const form = useForm();
  const t = useT();
  const watchedCollection = typeof form?.values?.collection === 'string' ? form.values.collection : undefined;
  const collection = useResolvedCollection(watchedCollection);

  const options = useMemo(() => {
    const fields = collection?.getFields?.() || [];
    const filtered = fields.filter((field) => {
      if (!field?.name) return false;
      if (fieldKind === 'attachment') {
        return (
          field.target === 'attachments' ||
          field.target === 'aiFiles' ||
          field.interface === 'attachment' ||
          field.type === 'json' ||
          field.type === 'string'
        );
      }
      if (fieldKind === 'json') {
        return field.type === 'json' || field.type === 'jsonb' || field.interface === 'json';
      }
      if (fieldKind === 'status') {
        return (field.type === 'string' || field.type === 'enum') && !SYSTEM_FIELDS.has(field.name);
      }
      return !RELATION_TYPES.has(field.type || '') && !SYSTEM_FIELDS.has(field.name);
    });

    const sorted =
      fieldKind === 'attachment'
        ? [...filtered].sort((a, b) => {
            const aScore = a.target === 'attachments' || a.target === 'aiFiles' || a.interface === 'attachment' ? 0 : 1;
            const bScore = b.target === 'attachments' || b.target === 'aiFiles' || b.interface === 'attachment' ? 0 : 1;
            return aScore - bScore;
          })
        : filtered;

    const list = sorted.map((field) => ({
      value: field.name,
      label: field.title && field.title !== field.name ? `${field.title} (${field.name})` : field.name,
    }));
    if (value && !list.some((opt) => opt.value === value)) {
      list.unshift({ value, label: value });
    }
    return list;
  }, [collection, fieldKind, value]);

  if (options.length === 0) {
    return <Input value={value || ''} disabled={disabled} onChange={(e) => onChange?.(e.target.value || undefined)} />;
  }

  return (
    <Select
      allowClear={allowClear}
      showSearch
      optionFilterProp="label"
      disabled={disabled}
      value={value || undefined}
      placeholder={t('Select field')}
      options={options}
      onChange={(next) => onChange?.(next || undefined)}
    />
  );
});

export const ColumnMappingsInput = observer(function ColumnMappingsInput({
  value,
  onChange,
  disabled,
  collectionName,
}: {
  value?: OcrColumnMapping;
  onChange?: (next: OcrColumnMapping) => void;
  disabled?: boolean;
  collectionName?: string;
}) {
  const form = useForm();
  const t = useT();
  const watchedCollection =
    collectionName ?? (typeof form?.values?.collection === 'string' ? form.values.collection : undefined);
  const collection = useResolvedCollection(watchedCollection);

  const scalarOptions = useMemo(() => {
    const pk = typeof collection?.filterTargetKey === 'string' ? collection.filterTargetKey : 'id';
    const fields = (collection?.getFields?.() || []).filter(
      (field) =>
        field?.name && field.name !== pk && !RELATION_TYPES.has(field.type || '') && !SYSTEM_FIELDS.has(field.name),
    );
    return fields.map((field) => ({
      value: field.name,
      label: field.title && field.title !== field.name ? `${field.title} (${field.name})` : field.name,
    }));
  }, [collection]);

  type MappingRow = { rowId: number; ocrKey: string; colName: string };
  const nextRowIdRef = useRef(1);
  const lastSerializedRef = useRef<string>('');
  const [rows, setRows] = useState<MappingRow[]>(() => {
    const entries = value && typeof value === 'object' ? Object.entries(value) : [];
    return entries.map(([ocrKey, colName]) => ({
      rowId: nextRowIdRef.current++,
      ocrKey,
      colName,
    }));
  });

  useEffect(() => {
    const serialized = JSON.stringify(value || {});
    if (serialized === lastSerializedRef.current) return;
    lastSerializedRef.current = serialized;
    const entries = value && typeof value === 'object' ? Object.entries(value) : [];
    setRows(
      entries.map(([ocrKey, colName]) => ({
        rowId: nextRowIdRef.current++,
        ocrKey,
        colName,
      })),
    );
  }, [value]);

  const commitRows = (nextRows: MappingRow[]) => {
    setRows(nextRows);
    const nextMap: OcrColumnMapping = {};
    for (const row of nextRows) {
      const cleanKey = row.ocrKey.trim();
      const cleanCol = row.colName.trim();
      if (cleanKey && cleanCol) {
        nextMap[cleanKey] = cleanCol;
      }
    }
    lastSerializedRef.current = JSON.stringify(nextMap);
    onChange?.(nextMap);
  };

  const handleAdd = () => {
    commitRows([...rows, { rowId: nextRowIdRef.current++, ocrKey: '', colName: '' }]);
  };

  const handleChangeKey = (index: number, nextKey: string) => {
    commitRows(rows.map((r, i) => (i === index ? { ...r, ocrKey: nextKey } : r)));
  };

  const handleChangeCol = (index: number, nextCol: string) => {
    commitRows(rows.map((r, i) => (i === index ? { ...r, colName: nextCol } : r)));
  };

  const handleRemove = (index: number) => {
    commitRows(rows.filter((_, i) => i !== index));
  };

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      {rows.map(({ rowId, ocrKey, colName }, idx) => (
        <div key={rowId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Input
            aria-label={t('OCR field key or ID')}
            placeholder={t('OCR field key or ID')}
            value={ocrKey}
            disabled={disabled}
            style={{ flex: 1 }}
            onChange={(e) => handleChangeKey(idx, e.target.value)}
          />
          <span aria-hidden="true">→</span>
          {scalarOptions.length > 0 ? (
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              aria-label={t('Target column')}
              placeholder={t('Target column')}
              value={colName || undefined}
              disabled={disabled}
              style={{ flex: 1 }}
              options={
                colName && !scalarOptions.some((opt) => opt.value === colName)
                  ? [{ value: colName, label: colName }, ...scalarOptions]
                  : scalarOptions
              }
              onChange={(next) => handleChangeCol(idx, next || '')}
            />
          ) : (
            <Input
              aria-label={t('Target column')}
              placeholder={t('Target column')}
              value={colName}
              disabled={disabled}
              style={{ flex: 1 }}
              onChange={(e) => handleChangeCol(idx, e.target.value)}
            />
          )}
          <Button
            type="text"
            danger
            icon={<DeleteOutlined />}
            aria-label={t('Delete')}
            disabled={disabled}
            onClick={() => handleRemove(idx)}
          />
        </div>
      ))}
      <Button type="dashed" size="small" icon={<PlusOutlined />} disabled={disabled} onClick={handleAdd}>
        {t('Add column mapping')}
      </Button>
    </Space>
  );
});
