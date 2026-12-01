/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  ClockCircleOutlined,
  CodeOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  FilterOutlined,
  LockOutlined,
  MinusCircleOutlined,
  PlusCircleOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SearchOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Popover,
  Progress,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  AutoRefreshInterval,
  EsDataViewRecord,
  EsFieldCapability,
  ExportFormat,
  FieldFormatType,
  FieldTopValuesResult,
  FilterOperator,
  ReportExecutionResult,
  ReportFilterItem,
  ReportRowHit,
  ReportRuntimeOverrides,
  ReportSortItem,
  ReportSpec,
  ReportTimeRange,
  ScalarFilterValue,
  TimeRangePreset,
} from '../../shared/types';
import { useT } from '../locale';
import { ElasticBasicChart, ReportHistogramStrip } from './ElasticBasicCharts';
import { ElasticKqlInput } from './ElasticKqlInput';
import { HighlightText } from './HighlightText';

const { Text } = Typography;

const VISUALLY_HIDDEN_STYLE: React.CSSProperties = {
  position: 'absolute',
  clipPath: 'inset(50%)',
  overflow: 'hidden',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  border: 0,
  whiteSpace: 'nowrap',
};

const OPERATOR_OPTIONS: Array<{ label: string; value: FilterOperator; needsValue: boolean; needsRange?: boolean }> = [
  { label: 'is (=)', value: 'eq', needsValue: true },
  { label: 'is not (!=)', value: 'ne', needsValue: true },
  { label: 'contains', value: 'contains', needsValue: true },
  { label: 'is one of (in)', value: 'in', needsValue: true },
  { label: 'is not one of', value: 'not_in', needsValue: true },
  { label: '>', value: 'gt', needsValue: true },
  { label: '>=', value: 'gte', needsValue: true },
  { label: '<', value: 'lt', needsValue: true },
  { label: '<=', value: 'lte', needsValue: true },
  { label: 'between', value: 'between', needsValue: true, needsRange: true },
  { label: 'exists', value: 'exists', needsValue: false },
  { label: 'does not exist', value: 'not_exists', needsValue: false },
];

function getNestedValue(source: Record<string, unknown>, path: string): unknown {
  if (path in source) return source[path];
  const parts = path.split('.');
  let current: unknown = source;
  for (const part of parts) {
    if (
      current &&
      typeof current === 'object' &&
      !Array.isArray(current) &&
      part in (current as Record<string, unknown>)
    ) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function toScalarCandidate(value: unknown): ScalarFilterValue | undefined {
  if (typeof value === 'string' && value.length <= 256) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value;
  return undefined;
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatHumanBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '0 B';
  const abs = Math.abs(bytes);
  if (abs >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (abs >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (abs >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function renderFormattedCell(rawVal: unknown, formatType?: FieldFormatType): React.ReactNode {
  if (rawVal === null || rawVal === undefined) return '—';
  if (!formatType || formatType === 'auto') {
    return formatCellValue(rawVal);
  }
  if (formatType === 'duration_ms') {
    const num = Number(rawVal);
    if (!Number.isFinite(num)) return formatCellValue(rawVal);
    return num >= 1000 ? `${(num / 1000).toFixed(2)} s` : `${num} ms`;
  }
  if (formatType === 'bytes') {
    const num = Number(rawVal);
    return Number.isFinite(num) ? formatHumanBytes(num) : formatCellValue(rawVal);
  }
  if (formatType === 'percent') {
    const num = Number(rawVal);
    return Number.isFinite(num) ? `${num.toFixed(2)}%` : formatCellValue(rawVal);
  }
  if (formatType === 'number') {
    const num = Number(rawVal);
    return Number.isFinite(num) ? num.toLocaleString() : formatCellValue(rawVal);
  }
  if (formatType === 'status_badge') {
    const num = Number(rawVal);
    if (Number.isFinite(num)) {
      const color = num >= 500 ? 'error' : num >= 400 ? 'warning' : num >= 200 && num < 300 ? 'success' : 'default';
      return <Tag color={color}>{num}</Tag>;
    }
    const text = String(rawVal);
    const lower = text.toLowerCase();
    const color =
      lower.includes('err') || lower.includes('fatal') || lower.includes('crit')
        ? 'error'
        : lower.includes('warn')
          ? 'warning'
          : lower.includes('ok') || lower.includes('info')
            ? 'processing'
            : 'default';
    return <Tag color={color}>{text}</Tag>;
  }
  if (formatType === 'url') {
    const text = String(rawVal).trim();
    if (/^https?:\/\//i.test(text)) {
      return (
        <a href={text} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
          {text}
        </a>
      );
    }
    return text;
  }
  return formatCellValue(rawVal);
}

export interface ElasticReportRendererProps {
  title: string;
  spec: ReportSpec;
  dataView?: EsDataViewRecord | null;
  fields?: EsFieldCapability[];
  result?: ReportExecutionResult | null;
  loading?: boolean;
  error?: string | null;
  showToolbar?: boolean;
  compact?: boolean;
  onExecute: (overrides: ReportRuntimeOverrides) => void;
  onCrossFilter?: (filterItem: ReportFilterItem) => void;
  onInspectTopValues?: (field: string, overrides?: ReportRuntimeOverrides) => Promise<FieldTopValuesResult>;
  onExport?: (format: ExportFormat, columns?: string[], overrides?: ReportRuntimeOverrides) => Promise<void>;
}

export const ElasticReportRenderer: React.FC<ElasticReportRendererProps> = ({
  title,
  spec,
  dataView,
  fields = [],
  result,
  loading = false,
  error = null,
  showToolbar = true,
  compact = false,
  onExecute,
  onCrossFilter,
  onInspectTopValues,
  onExport,
}) => {
  const t = useT();
  const regionLabelId = useId();

  const [queryText, setQueryText] = useState<string>(spec.query ?? '');
  const [filters, setFilters] = useState<ReportFilterItem[]>(spec.filters ?? []);
  const [sort, setSort] = useState<ReportSortItem[]>(spec.sort ?? []);
  const [timeRange, setTimeRange] = useState<ReportTimeRange>(spec.timeRange ?? { preset: 'last_24h' });
  const [customColumns, setCustomColumns] = useState<string[] | null>(null);
  const [autoRefreshSec, setAutoRefreshSec] = useState<AutoRefreshInterval>(0);
  const [page, setPage] = useState<number>(1);
  const [cursorHistory, setCursorHistory] = useState<Array<Array<string | number | boolean | null>>>([]);

  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [editingFilterIdx, setEditingFilterIdx] = useState<number | null>(null);
  const [draftFilterField, setDraftFilterField] = useState<string>('');
  const [draftFilterOp, setDraftFilterOp] = useState<FilterOperator>('eq');
  const [draftFilterValue, setDraftFilterValue] = useState<string>('');
  const [draftFilterValueTo, setDraftFilterValueTo] = useState<string>('');

  const [columnsPopoverOpen, setColumnsPopoverOpen] = useState(false);
  const [fieldsExplorerOpen, setFieldsExplorerOpen] = useState(false);
  const [selectedExploreField, setSelectedExploreField] = useState<string>('');
  const [topValuesData, setTopValuesData] = useState<FieldTopValuesResult | null>(null);
  const [topValuesLoading, setTopValuesLoading] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [inspectDslOpen, setInspectDslOpen] = useState(false);
  const [selectedDoc, setSelectedDoc] = useState<ReportRowHit | null>(null);

  const serializedSpec = useMemo(() => JSON.stringify(spec), [spec]);
  const appliedSpecRef = useRef<string>(serializedSpec);

  useEffect(() => {
    if (appliedSpecRef.current === serializedSpec) {
      return;
    }
    appliedSpecRef.current = serializedSpec;
    setQueryText(spec.query ?? '');
    setFilters(spec.filters ?? []);
    setSort(spec.sort ?? []);
    setTimeRange(spec.timeRange ?? { preset: 'last_24h' });
    setCustomColumns(null);
    setPage(1);
    setCursorHistory([]);
  }, [serializedSpec, spec]);

  const buildCurrentOverrides = (nextOverrides?: Partial<ReportRuntimeOverrides>): ReportRuntimeOverrides => ({
    query: nextOverrides?.query !== undefined ? nextOverrides.query : queryText,
    filters: nextOverrides?.filters !== undefined ? nextOverrides.filters : filters,
    sort: nextOverrides?.sort !== undefined ? nextOverrides.sort : sort,
    timeRange: nextOverrides?.timeRange !== undefined ? nextOverrides.timeRange : timeRange,
    page: nextOverrides?.page ?? page,
    pageSize: spec.pageSize ?? 20,
    ...(nextOverrides?.searchAfter ? { searchAfter: nextOverrides.searchAfter } : {}),
    ...(nextOverrides?.pitId ?? result?.pitId ? { pitId: nextOverrides?.pitId ?? result?.pitId } : {}),
  });

  const triggerQuery = (nextOverrides?: Partial<ReportRuntimeOverrides>) => {
    const merged = buildCurrentOverrides({
      ...nextOverrides,
      page: nextOverrides?.page ?? 1,
    });
    onExecute(merged);
  };

  // Per-block Auto-Refresh timer (pauses automatically when browser tab is hidden)
  const triggerRef = useRef(triggerQuery);
  triggerRef.current = triggerQuery;
  useEffect(() => {
    if (!autoRefreshSec || autoRefreshSec <= 0) {
      return;
    }
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      triggerRef.current({ page });
    }, autoRefreshSec * 1000);
    return () => {
      clearInterval(timer);
    };
  }, [autoRefreshSec, page]);

  const aggregatableFields = useMemo(
    () => fields.filter((f) => f.aggregatable || Boolean(f.keywordSubfield)),
    [fields],
  );

  const selectableColumnFields = useMemo(() => fields.filter((f) => !f.isSubfield), [fields]);

  const timeRangeOptions: Array<{ label: string; value: TimeRangePreset }> = useMemo(
    () => [
      { label: t('Last 15 minutes'), value: 'last_15m' },
      { label: t('Last 1 hour'), value: 'last_1h' },
      { label: t('Last 24 hours'), value: 'last_24h' },
      { label: t('Last 7 days'), value: 'last_7d' },
      { label: t('Last 30 days'), value: 'last_30d' },
      { label: t('Last 90 days'), value: 'last_90d' },
      { label: t('All time'), value: 'all' },
      { label: t('Custom range'), value: 'custom' },
    ],
    [t],
  );

  const autoRefreshOptions: Array<{ label: string; value: AutoRefreshInterval }> = useMemo(
    () => [
      { label: t('Off'), value: 0 },
      { label: '10s', value: 10 },
      { label: '30s', value: 30 },
      { label: '1m', value: 60 },
      { label: '5m', value: 300 },
    ],
    [t],
  );

  const openAddFilterPopover = () => {
    setEditingFilterIdx(null);
    setDraftFilterOp('eq');
    setDraftFilterValue('');
    setDraftFilterValueTo('');
    setFilterPopoverOpen(true);
  };

  const openEditFilterPopover = (idx: number) => {
    const item = filters[idx];
    if (!item) return;
    setEditingFilterIdx(idx);
    setDraftFilterField(item.field);
    setDraftFilterOp(item.operator);
    setDraftFilterValue(
      Array.isArray(item.value) ? item.value.join(', ') : item.value !== undefined ? String(item.value) : '',
    );
    setDraftFilterValueTo(item.valueTo !== undefined ? String(item.valueTo) : '');
    setFilterPopoverOpen(true);
  };

  const handleSaveFilterPill = () => {
    if (!draftFilterField) return;
    const opMeta = OPERATOR_OPTIONS.find((o) => o.value === draftFilterOp);
    const parsedValue =
      draftFilterOp === 'in' || draftFilterOp === 'not_in'
        ? draftFilterValue
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)
        : draftFilterValue;
    const nextItem: ReportFilterItem = {
      id: editingFilterIdx !== null ? filters[editingFilterIdx]?.id ?? `${Date.now()}` : `${Date.now()}`,
      field: draftFilterField,
      operator: draftFilterOp,
      ...(opMeta?.needsValue ? { value: parsedValue } : {}),
      ...(opMeta?.needsRange && draftFilterValueTo ? { valueTo: draftFilterValueTo } : {}),
      enabled: true,
    };
    const updated =
      editingFilterIdx !== null
        ? filters.map((item, i) => (i === editingFilterIdx ? nextItem : item))
        : [...filters, nextItem];
    setFilters(updated);
    setPage(1);
    setCursorHistory([]);
    setFilterPopoverOpen(false);
    setEditingFilterIdx(null);
    setDraftFilterValue('');
    setDraftFilterValueTo('');
    triggerQuery({ filters: updated, page: 1 });
  };

  const applyQuickFieldFilter = useCallback(
    (field: string, operator: 'eq' | 'ne', value: ScalarFilterValue) => {
      const nextItem: ReportFilterItem = {
        id: `${Date.now()}-${field}`,
        field,
        operator,
        value,
        enabled: true,
      };
      if (onCrossFilter) {
        onCrossFilter(nextItem);
        return;
      }
      setFilters((prev) => {
        const updated = [...prev, nextItem];
        triggerRef.current({ filters: updated, page: 1 });
        return updated;
      });
      setPage(1);
      setCursorHistory([]);
    },
    [onCrossFilter],
  );

  const handleRemoveFilter = (idx: number) => {
    const updated = filters.filter((_, i) => i !== idx);
    setFilters(updated);
    setPage(1);
    setCursorHistory([]);
    triggerQuery({ filters: updated, page: 1 });
  };

  const handleReset = () => {
    const baseQuery = spec.query ?? '';
    const baseFilters = spec.filters ?? [];
    const baseSort = spec.sort ?? [];
    const baseTimeRange: ReportTimeRange = spec.timeRange ?? { preset: 'last_24h' };
    setQueryText(baseQuery);
    setFilters(baseFilters);
    setSort(baseSort);
    setTimeRange(baseTimeRange);
    setCustomColumns(null);
    setPage(1);
    setCursorHistory([]);
    onExecute({
      query: baseQuery,
      filters: baseFilters,
      sort: baseSort,
      timeRange: baseTimeRange,
      page: 1,
      pageSize: spec.pageSize ?? 20,
    });
  };

  const handleBucketDrilldown = (bucketKey: string) => {
    if (!showToolbar || spec.allowInteractiveControls === false) return;
    const bucketField = spec.chart?.bucketField || dataView?.timeField;
    if (!bucketField || spec.chart?.bucketType === 'date_histogram') return;
    const item: ReportFilterItem = {
      id: `${Date.now()}`,
      field: bucketField,
      operator: 'eq',
      value: bucketKey,
      enabled: true,
    };
    if (onCrossFilter) {
      onCrossFilter(item);
      return;
    }
    const updated = [...filters, item];
    setFilters(updated);
    triggerQuery({ filters: updated, page: 1 });
  };

  const handleSelectExploreField = async (fieldName: string) => {
    setSelectedExploreField(fieldName);
    if (!onInspectTopValues) return;
    setTopValuesLoading(true);
    try {
      const top = await onInspectTopValues(fieldName, buildCurrentOverrides());
      setTopValuesData(top);
    } catch {
      setTopValuesData(null);
    } finally {
      setTopValuesLoading(false);
    }
  };

  const activeColumns = useMemo(
    () => (customColumns && customColumns.length > 0 ? customColumns : result?.columns ?? spec.columns ?? []),
    [customColumns, result?.columns, spec.columns],
  );

  const moveColumn = (index: number, direction: -1 | 1) => {
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= activeColumns.length) return;
    const copy = [...activeColumns];
    const [picked] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, picked);
    setCustomColumns(copy);
  };

  const canInteract = showToolbar && spec.allowInteractiveControls !== false;
  const currentOpMeta = OPERATOR_OPTIONS.find((o) => o.value === draftFilterOp);

  const tableColumns: TableColumnsType<ReportRowHit> = useMemo(
    () =>
      activeColumns.map((colName) => {
        const activeSort = sort.find((s) => s.field === colName || s.field === `${colName}.keyword`);
        const canSortCol = aggregatableFields.some((f) => f.name === colName || f.name === `${colName}.keyword`);
        const colFormat = spec.fieldFormats?.[colName];
        const colWidth =
          colName === '@timestamp' ? 200 : colName === 'message' || colName.endsWith('.message') ? 320 : 165;
        return {
          title: colName,
          key: colName,
          width: colWidth,
          ellipsis: true,
          ...(canSortCol
            ? {
                sorter: true,
                sortOrder: activeSort ? (activeSort.order === 'asc' ? 'ascend' : 'descend') : null,
              }
            : {}),
          render: (_: unknown, record: ReportRowHit) => {
            const hl = record.highlights?.[colName]?.[0];
            const rawVal =
              colName === '_id'
                ? record._id
                : colName === '_index'
                  ? record._index
                  : getNestedValue(record.source, colName);
            const scalarVal = colName !== '@timestamp' ? toScalarCandidate(rawVal) : undefined;

            return (
              <span
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  width: '100%',
                  maxWidth: '100%',
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {hl ? <HighlightText text={hl} /> : renderFormattedCell(rawVal, colFormat)}
                </span>
                {canInteract && scalarVal !== undefined && (
                  <span
                    style={{ display: 'inline-flex', gap: 2, flexShrink: 0, opacity: 0.65 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Tooltip title={t('Filter for value')}>
                      <Button
                        type="text"
                        size="small"
                        aria-label={`${t('Filter for value')}: ${colName}=${String(scalarVal)}`}
                        icon={<PlusCircleOutlined style={{ fontSize: 12 }} />}
                        style={{ width: 20, height: 20, padding: 0 }}
                        onClick={() => applyQuickFieldFilter(colName, 'eq', scalarVal)}
                      />
                    </Tooltip>
                    <Tooltip title={t('Filter out value')}>
                      <Button
                        type="text"
                        size="small"
                        aria-label={`${t('Filter out value')}: ${colName}!=${String(scalarVal)}`}
                        icon={<MinusCircleOutlined style={{ fontSize: 12 }} />}
                        style={{ width: 20, height: 20, padding: 0 }}
                        onClick={() => applyQuickFieldFilter(colName, 'ne', scalarVal)}
                      />
                    </Tooltip>
                  </span>
                )}
              </span>
            );
          },
        };
      }),
    [activeColumns, aggregatableFields, applyQuickFieldFilter, canInteract, sort, spec.fieldFormats, t],
  );

  return (
    <div style={{ width: '100%', maxWidth: '100%', minWidth: 0 }}>
      {/* Polite status region announces updated hit counts for screen readers without putting aria-live on <table> */}
      <div role="status" aria-live="polite" style={VISUALLY_HIDDEN_STYLE}>
        {!loading && result ? `${title}: ${result.total} ${t('Hits')}` : ''}
      </div>

      {canInteract && (
        <div style={{ marginBottom: 12, maxWidth: '100%' }}>
          <Space wrap style={{ width: '100%', maxWidth: '100%', justifyContent: 'space-between' }}>
            <Space wrap style={{ maxWidth: '100%' }}>
              <ElasticKqlInput
                ariaLabel={t('KQL / Search Query')}
                placeholder={t('Search KQL, e.g. status >= 500 AND service: "api"')}
                value={queryText}
                fields={fields}
                sampleRows={result?.rows}
                style={{ width: compact ? 220 : 280, maxWidth: '100%' }}
                onInspectTopValues={
                  onInspectTopValues
                    ? (field) => onInspectTopValues(field, buildCurrentOverrides({ query: '' }))
                    : undefined
                }
                onChange={(nextVal) => {
                  setQueryText(nextVal);
                }}
                onClear={() => {
                  setQueryText('');
                  setPage(1);
                  setCursorHistory([]);
                  triggerQuery({ query: '', page: 1 });
                }}
                onSubmit={(submittedVal) => {
                  setPage(1);
                  setCursorHistory([]);
                  triggerQuery({ query: submittedVal, page: 1 });
                }}
              />
              {dataView?.timeField && (
                <>
                  <Select
                    aria-label={t('Time Field')}
                    value={timeRange.preset}
                    options={timeRangeOptions}
                    style={{ minWidth: 150 }}
                    onChange={(nextPreset) => {
                      const nextRange: ReportTimeRange =
                        nextPreset === 'custom'
                          ? {
                              preset: 'custom',
                              from: timeRange.from ?? spec.timeRange?.from ?? 'now-24h',
                              to: timeRange.to ?? spec.timeRange?.to ?? 'now',
                            }
                          : { preset: nextPreset };
                      setTimeRange(nextRange);
                      setPage(1);
                      setCursorHistory([]);
                      triggerQuery({ timeRange: nextRange, page: 1 });
                    }}
                  />
                  {timeRange.preset === 'custom' && (
                    <Space.Compact>
                      <Input
                        aria-label={t('From')}
                        placeholder={t('From')}
                        value={timeRange.from ?? ''}
                        style={{ width: 165 }}
                        onChange={(e) => setTimeRange((prev) => ({ ...prev, preset: 'custom', from: e.target.value }))}
                        onPressEnter={() => {
                          setPage(1);
                          setCursorHistory([]);
                          triggerQuery({ timeRange, page: 1 });
                        }}
                      />
                      <Input
                        aria-label={t('To')}
                        placeholder={t('To')}
                        value={timeRange.to ?? ''}
                        style={{ width: 165 }}
                        onChange={(e) => setTimeRange((prev) => ({ ...prev, preset: 'custom', to: e.target.value }))}
                        onPressEnter={() => {
                          setPage(1);
                          setCursorHistory([]);
                          triggerQuery({ timeRange, page: 1 });
                        }}
                      />
                    </Space.Compact>
                  )}
                </>
              )}
              <Popover
                trigger="click"
                title={editingFilterIdx !== null ? t('Edit Filter') : t('Add Filter')}
                open={filterPopoverOpen}
                onOpenChange={(open) => {
                  setFilterPopoverOpen(open);
                  if (!open) {
                    setEditingFilterIdx(null);
                  }
                }}
                content={
                  <div style={{ width: 280 }}>
                    <Form layout="vertical" size="small">
                      <Form.Item label={t('Field')} style={{ marginBottom: 8 }}>
                        <Select
                          showSearch
                          value={draftFilterField || undefined}
                          placeholder={t('Field')}
                          options={fields.map((f) => ({ label: `${f.name} (${f.type})`, value: f.name }))}
                          onChange={(val) => setDraftFilterField(val)}
                        />
                      </Form.Item>
                      <Form.Item label={t('Operator')} style={{ marginBottom: 8 }}>
                        <Select
                          value={draftFilterOp}
                          options={OPERATOR_OPTIONS.map((o) => ({ label: o.label, value: o.value }))}
                          onChange={(val) => setDraftFilterOp(val)}
                        />
                      </Form.Item>
                      {currentOpMeta?.needsValue && (
                        <Form.Item label={t('Value')} style={{ marginBottom: 8 }}>
                          <Input value={draftFilterValue} onChange={(e) => setDraftFilterValue(e.target.value)} />
                        </Form.Item>
                      )}
                      {currentOpMeta?.needsRange && (
                        <Form.Item label={t('To Value')} style={{ marginBottom: 8 }}>
                          <Input value={draftFilterValueTo} onChange={(e) => setDraftFilterValueTo(e.target.value)} />
                        </Form.Item>
                      )}
                      <Space style={{ justifyContent: 'flex-end', width: '100%' }}>
                        <Button
                          size="small"
                          onClick={() => {
                            setFilterPopoverOpen(false);
                            setEditingFilterIdx(null);
                          }}
                        >
                          {t('Cancel')}
                        </Button>
                        <Button size="small" type="primary" onClick={handleSaveFilterPill}>
                          {t('Apply')}
                        </Button>
                      </Space>
                    </Form>
                  </div>
                }
              >
                <Button icon={<FilterOutlined />} onClick={openAddFilterPopover}>
                  {t('Add Filter')}
                </Button>
              </Popover>

              {spec.visualization === 'table' && aggregatableFields.length > 0 && (
                <Select
                  allowClear
                  aria-label={t('Sort')}
                  placeholder={t('Sort')}
                  style={{ minWidth: 165 }}
                  value={sort[0] ? `${sort[0].field}:${sort[0].order}` : undefined}
                  options={aggregatableFields.slice(0, 40).flatMap((f) => [
                    { label: `${f.name} ↓`, value: `${f.name}:desc` },
                    { label: `${f.name} ↑`, value: `${f.name}:asc` },
                  ])}
                  onChange={(encoded) => {
                    if (!encoded) {
                      setSort([]);
                      setPage(1);
                      setCursorHistory([]);
                      triggerQuery({ sort: [], page: 1 });
                      return;
                    }
                    const lastColon = encoded.lastIndexOf(':');
                    const nextSort: ReportSortItem[] = [
                      {
                        field: encoded.slice(0, lastColon),
                        order: encoded.slice(lastColon + 1) === 'asc' ? 'asc' : 'desc',
                      },
                    ];
                    setSort(nextSort);
                    setPage(1);
                    setCursorHistory([]);
                    triggerQuery({ sort: nextSort, page: 1 });
                  }}
                />
              )}

              {spec.visualization === 'table' && selectableColumnFields.length > 0 && (
                <Popover
                  trigger="click"
                  title={t('Visible Columns')}
                  open={columnsPopoverOpen}
                  onOpenChange={setColumnsPopoverOpen}
                  content={
                    <div style={{ width: 280 }}>
                      <Select
                        mode="multiple"
                        style={{ width: '100%', marginBottom: 8 }}
                        value={activeColumns}
                        options={selectableColumnFields.map((f) => ({ label: f.name, value: f.name }))}
                        onChange={(cols) => setCustomColumns(cols)}
                      />
                      <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                        {activeColumns.map((col, idx) => (
                          <div
                            key={col}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '3px 0',
                              fontSize: 12,
                            }}
                          >
                            <Text ellipsis style={{ maxWidth: 190 }}>
                              {col}
                            </Text>
                            <Space size={2}>
                              <Button
                                size="small"
                                type="text"
                                aria-label={`${t('Move up')}: ${col}`}
                                disabled={idx === 0}
                                icon={<ArrowUpOutlined />}
                                onClick={() => moveColumn(idx, -1)}
                              />
                              <Button
                                size="small"
                                type="text"
                                aria-label={`${t('Move down')}: ${col}`}
                                disabled={idx === activeColumns.length - 1}
                                icon={<ArrowDownOutlined />}
                                onClick={() => moveColumn(idx, 1)}
                              />
                            </Space>
                          </div>
                        ))}
                      </div>
                    </div>
                  }
                >
                  <Button icon={<SettingOutlined />}>{t('Columns')}</Button>
                </Popover>
              )}

              {spec.visualization === 'table' && onInspectTopValues && fields.length > 0 && (
                <Button
                  icon={<DatabaseOutlined />}
                  onClick={() => {
                    setFieldsExplorerOpen(true);
                    if (!selectedExploreField && selectableColumnFields[0]) {
                      handleSelectExploreField(selectableColumnFields[0].name);
                    }
                  }}
                >
                  {t('Fields Explorer')}
                </Button>
              )}
            </Space>

            <Space wrap>
              <Select
                aria-label={t('Auto refresh')}
                suffixIcon={<ClockCircleOutlined />}
                value={autoRefreshSec}
                options={autoRefreshOptions}
                style={{ width: 92 }}
                onChange={(sec: AutoRefreshInterval) => setAutoRefreshSec(sec)}
              />
              <Button
                type="primary"
                icon={<SearchOutlined />}
                onClick={() => {
                  setPage(1);
                  setCursorHistory([]);
                  triggerQuery({ page: 1 });
                }}
              >
                {t('Search')}
              </Button>
              <Button icon={<ReloadOutlined />} aria-label={t('Refresh')} onClick={() => triggerQuery({ page })} />
              <Button icon={<RollbackOutlined />} onClick={handleReset}>
                {t('Reset')}
              </Button>
              {onExport && spec.allowExport !== false && (
                <Dropdown
                  menu={{
                    items: [
                      {
                        key: 'csv',
                        label: t('Export CSV'),
                        onClick: async () => {
                          setExporting(true);
                          try {
                            await onExport('csv', activeColumns, buildCurrentOverrides());
                          } finally {
                            setExporting(false);
                          }
                        },
                      },
                      {
                        key: 'ndjson',
                        label: t('Export NDJSON'),
                        onClick: async () => {
                          setExporting(true);
                          try {
                            await onExport('ndjson', activeColumns, buildCurrentOverrides());
                          } finally {
                            setExporting(false);
                          }
                        },
                      },
                    ],
                  }}
                >
                  <Button loading={exporting} icon={<DownloadOutlined />}>
                    {t('Export CSV')}
                  </Button>
                </Dropdown>
              )}
              {result?.compiledDsl && (
                <Button icon={<CodeOutlined />} onClick={() => setInspectDslOpen(true)}>
                  {t('Inspect DSL')}
                </Button>
              )}
            </Space>
          </Space>

          {((spec.lockedFilters?.length ?? 0) > 0 || filters.length > 0) && (
            <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {(spec.lockedFilters ?? []).map((flt, idx) => (
                <Tag key={flt.id || `locked-${flt.field}-${idx}`} icon={<LockOutlined />} color="gold">
                  {flt.field} {flt.operator}
                  {flt.value !== undefined
                    ? ` ${Array.isArray(flt.value) ? flt.value.join(', ') : String(flt.value)}`
                    : ''}
                  {flt.valueTo !== undefined ? ` .. ${String(flt.valueTo)}` : ''}
                </Tag>
              ))}
              {filters.map((flt, idx) => (
                <Tag
                  key={flt.id || `${flt.field}-${idx}`}
                  closable
                  color="processing"
                  onClose={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleRemoveFilter(idx);
                  }}
                >
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={`${t('Edit Filter')}: ${flt.field}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => openEditFilterPopover(idx)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openEditFilterPopover(idx);
                      }
                    }}
                  >
                    {flt.field} {flt.operator}
                    {flt.value !== undefined
                      ? ` ${Array.isArray(flt.value) ? flt.value.join(', ') : String(flt.value)}`
                      : ''}
                    {flt.valueTo !== undefined ? ` .. ${String(flt.valueTo)}` : ''}
                  </span>
                </Tag>
              ))}
            </div>
          )}
        </div>
      )}

      {!canInteract && (spec.lockedFilters?.length ?? 0) > 0 && (
        <div style={{ marginBottom: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {(spec.lockedFilters ?? []).map((flt, idx) => (
            <Tag key={flt.id || `locked-${flt.field}-${idx}`} icon={<LockOutlined />} color="gold">
              {flt.field} {flt.operator}
              {flt.value !== undefined ? ` ${Array.isArray(flt.value) ? flt.value.join(', ') : String(flt.value)}` : ''}
              {flt.valueTo !== undefined ? ` .. ${String(flt.valueTo)}` : ''}
            </Tag>
          ))}
        </div>
      )}

      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}

      {result && (result.timedOut || (result.shards && result.shards.failed > 0)) && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('Partial results warning')}
          description={
            <>
              {result.timedOut && <div>{t('Query timed out; displayed results may be incomplete.')}</div>}
              {result.shards && result.shards.failed > 0 && (
                <div>
                  {t('Failed shards')}: {result.shards.failed} / {result.shards.total}
                </div>
              )}
            </>
          }
        />
      )}

      <Spin spinning={loading}>
        {!result ? (
          <Empty description={t('No matching documents')} />
        ) : spec.visualization === 'table' ? (
          <div>
            {result.histogram.length > 0 && spec.chart?.showHistogram !== false && (
              <ReportHistogramStrip buckets={result.histogram} />
            )}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
                fontSize: 12,
              }}
            >
              <Text id={regionLabelId} strong>
                {title} · {t('Hits')}: {result.total.toLocaleString()}
                {result.totalRelation === 'gte' ? '+' : ''} ({result.tookMs} ms)
              </Text>
              {result.nextSearchAfter && cursorHistory.length > 0 && (
                <Button
                  size="small"
                  onClick={() => {
                    setPage(1);
                    setCursorHistory([]);
                    triggerQuery({ page: 1 });
                  }}
                >
                  {t('First page')}
                </Button>
              )}
            </div>

            <div
              role="region"
              aria-labelledby={regionLabelId}
              tabIndex={0}
              style={{ width: '100%', maxWidth: '100%', minWidth: 0, overflowX: 'auto' }}
            >
              <Table<ReportRowHit>
                size={compact ? 'small' : 'middle'}
                scroll={{ x: 'max-content' }}
                rowKey={(record) => `${record._index}:${record._id}`}
                columns={tableColumns}
                dataSource={result.rows}
                onRow={(record) => ({
                  onClick: () => setSelectedDoc(record),
                  style: { cursor: 'pointer' },
                })}
                onChange={(pagination, _tableFilters, sorter) => {
                  const singleSorter = Array.isArray(sorter) ? sorter[0] : sorter;
                  if (singleSorter && singleSorter.columnKey && singleSorter.order) {
                    const nextSort: ReportSortItem[] = [
                      {
                        field: String(singleSorter.columnKey),
                        order: singleSorter.order === 'ascend' ? 'asc' : 'desc',
                      },
                    ];
                    setSort(nextSort);
                    setPage(1);
                    setCursorHistory([]);
                    triggerQuery({ sort: nextSort, page: 1 });
                    return;
                  }

                  const nextPage = pagination.current ?? 1;
                  const pageSize = spec.pageSize ?? 20;
                  if (nextPage * pageSize > 10000 && result.nextSearchAfter) {
                    const updatedHistory = [...cursorHistory, result.nextSearchAfter];
                    setCursorHistory(updatedHistory);
                    setPage(nextPage);
                    triggerQuery({ page: nextPage, searchAfter: result.nextSearchAfter, pitId: result.pitId });
                    return;
                  }
                  setPage(nextPage);
                  triggerQuery({ page: nextPage });
                }}
                pagination={{
                  current: page,
                  pageSize: spec.pageSize ?? 20,
                  total: Math.min(result.total, 10000),
                  showSizeChanger: false,
                }}
              />
            </div>

            {result.total >= 10000 && result.nextSearchAfter && (
              <div style={{ marginTop: 8, textAlign: 'right' }}>
                <Button
                  size="small"
                  onClick={() => {
                    if (!result.nextSearchAfter) return;
                    const updatedHistory = [...cursorHistory, result.nextSearchAfter];
                    setCursorHistory(updatedHistory);
                    setPage((p) => p + 1);
                    triggerQuery({ searchAfter: result.nextSearchAfter, pitId: result.pitId });
                  }}
                >
                  {t('Next cursor page')}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <ElasticBasicChart
            title={title}
            visualization={spec.visualization}
            series={result.series}
            seriesKeys={result.seriesKeys}
            stackMode={spec.chart?.stackMode}
            metricValue={result.metricValue}
            previousMetricValue={result.previousMetricValue}
            deltaPercent={result.deltaPercent}
            metricLabel={result.metricLabel}
            metricType={spec.chart?.metricType}
            totalHits={result.total}
            totalRelation={result.totalRelation}
            onSelectBucket={handleBucketDrilldown}
          />
        )}
      </Spin>

      <Modal
        title={t('Elasticsearch Query DSL')}
        open={inspectDslOpen}
        footer={null}
        onCancel={() => setInspectDslOpen(false)}
        width="min(680px, calc(100vw - 32px))"
      >
        <pre style={{ maxHeight: 420, overflow: 'auto', fontSize: 12 }}>
          {JSON.stringify(result?.compiledDsl ?? {}, null, 2)}
        </pre>
      </Modal>

      <Drawer
        title={t('Fields Explorer')}
        open={fieldsExplorerOpen}
        onClose={() => setFieldsExplorerOpen(false)}
        width="min(420px, 92vw)"
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Select
            showSearch
            style={{ width: '100%' }}
            value={selectedExploreField || undefined}
            placeholder={t('Field')}
            options={selectableColumnFields.map((f) => ({ label: `${f.name} (${f.type})`, value: f.name }))}
            onChange={(val) => {
              handleSelectExploreField(val);
            }}
          />
          <Spin spinning={topValuesLoading}>
            {topValuesData && topValuesData.buckets.length > 0 ? (
              <Space direction="vertical" size={8} style={{ width: '100%' }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('Top values')} · {t('Hits')}: {topValuesData.totalDocs.toLocaleString()}
                </Text>
                {topValuesData.buckets.map((bucket) => (
                  <div key={bucket.value} style={{ fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text ellipsis style={{ maxWidth: 220 }}>
                        {bucket.value}
                      </Text>
                      <Space size={4}>
                        <Text type="secondary">
                          {bucket.count} ({bucket.percentage}%)
                        </Text>
                        <Button
                          type="text"
                          size="small"
                          aria-label={`${t('Filter for value')}: ${selectedExploreField}=${bucket.value}`}
                          icon={<PlusCircleOutlined />}
                          onClick={() => applyQuickFieldFilter(selectedExploreField, 'eq', bucket.value)}
                        />
                        <Button
                          type="text"
                          size="small"
                          aria-label={`${t('Filter out value')}: ${selectedExploreField}!=${bucket.value}`}
                          icon={<MinusCircleOutlined />}
                          onClick={() => applyQuickFieldFilter(selectedExploreField, 'ne', bucket.value)}
                        />
                      </Space>
                    </div>
                    <Progress percent={bucket.percentage} showInfo={false} size="small" />
                  </div>
                ))}
              </Space>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No matching documents')} />
            )}
          </Spin>
        </Space>
      </Drawer>

      <Drawer
        title={t('Document Details')}
        open={Boolean(selectedDoc)}
        onClose={() => setSelectedDoc(null)}
        width="min(640px, 94vw)"
      >
        {selectedDoc && (
          <Tabs
            items={[
              {
                key: 'table',
                label: t('Table View'),
                children: (
                  <Descriptions bordered column={1} size="small">
                    <Descriptions.Item label="_index">{selectedDoc._index}</Descriptions.Item>
                    <Descriptions.Item label="_id">{selectedDoc._id}</Descriptions.Item>
                    {Object.entries(selectedDoc.source).map(([k, v]) => (
                      <Descriptions.Item key={k} label={k}>
                        <Space>
                          <span>{formatCellValue(v)}</span>
                          {canInteract && toScalarCandidate(v) !== undefined && (
                            <>
                              <Button
                                type="text"
                                size="small"
                                icon={<PlusCircleOutlined />}
                                onClick={() =>
                                  applyQuickFieldFilter(k, 'eq', toScalarCandidate(v) as ScalarFilterValue)
                                }
                              />
                              <Button
                                type="text"
                                size="small"
                                icon={<MinusCircleOutlined />}
                                onClick={() =>
                                  applyQuickFieldFilter(k, 'ne', toScalarCandidate(v) as ScalarFilterValue)
                                }
                              />
                            </>
                          )}
                        </Space>
                      </Descriptions.Item>
                    ))}
                  </Descriptions>
                ),
              },
              {
                key: 'json',
                label: t('JSON View'),
                children: (
                  <pre style={{ maxHeight: 520, overflow: 'auto', fontSize: 12 }}>
                    {JSON.stringify(selectedDoc, null, 2)}
                  </pre>
                ),
              },
            ]}
          />
        )}
      </Drawer>
    </div>
  );
};
