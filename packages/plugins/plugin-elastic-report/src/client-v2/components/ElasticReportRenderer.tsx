/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CodeOutlined, FilterOutlined, ReloadOutlined, RollbackOutlined, SearchOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Popover,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  EsDataViewRecord,
  EsFieldCapability,
  FilterOperator,
  ReportExecutionResult,
  ReportFilterItem,
  ReportRowHit,
  ReportRuntimeOverrides,
  ReportSortItem,
  ReportSpec,
  TimeRangePreset,
} from '../../shared/types';
import { useT } from '../locale';
import { ElasticBasicChart, ReportHistogramStrip } from './ElasticBasicCharts';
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
}) => {
  const t = useT();
  const regionLabelId = useId();

  const [queryText, setQueryText] = useState<string>(spec.query ?? '');
  const [filters, setFilters] = useState<ReportFilterItem[]>(spec.filters ?? []);
  const [sort, setSort] = useState<ReportSortItem[]>(spec.sort ?? []);
  const [timePreset, setTimePreset] = useState<TimeRangePreset>(spec.timeRange?.preset ?? 'last_24h');
  const [page, setPage] = useState<number>(1);
  const [cursorHistory, setCursorHistory] = useState<Array<Array<string | number | boolean | null>>>([]);

  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [editingFilterIdx, setEditingFilterIdx] = useState<number | null>(null);
  const [draftFilterField, setDraftFilterField] = useState<string>('');
  const [draftFilterOp, setDraftFilterOp] = useState<FilterOperator>('eq');
  const [draftFilterValue, setDraftFilterValue] = useState<string>('');
  const [draftFilterValueTo, setDraftFilterValueTo] = useState<string>('');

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
    setTimePreset(spec.timeRange?.preset ?? 'last_24h');
    setPage(1);
    setCursorHistory([]);
  }, [serializedSpec, spec]);

  const aggregatableFields = useMemo(
    () => fields.filter((f) => f.aggregatable || Boolean(f.keywordSubfield)),
    [fields],
  );

  const timeRangeOptions: Array<{ label: string; value: TimeRangePreset }> = useMemo(
    () => [
      { label: t('Last 15 minutes'), value: 'last_15m' },
      { label: t('Last 1 hour'), value: 'last_1h' },
      { label: t('Last 24 hours'), value: 'last_24h' },
      { label: t('Last 7 days'), value: 'last_7d' },
      { label: t('Last 30 days'), value: 'last_30d' },
      { label: t('Last 90 days'), value: 'last_90d' },
      { label: t('All time'), value: 'all' },
    ],
    [t],
  );

  const triggerQuery = (nextOverrides?: Partial<ReportRuntimeOverrides>) => {
    const merged: ReportRuntimeOverrides = {
      query: nextOverrides?.query !== undefined ? nextOverrides.query : queryText,
      filters: nextOverrides?.filters !== undefined ? nextOverrides.filters : filters,
      sort: nextOverrides?.sort !== undefined ? nextOverrides.sort : sort,
      timeRange: nextOverrides?.timeRange !== undefined ? nextOverrides.timeRange : { preset: timePreset },
      page: nextOverrides?.page ?? 1,
      pageSize: spec.pageSize ?? 20,
      ...(nextOverrides?.searchAfter ? { searchAfter: nextOverrides.searchAfter } : {}),
    };
    onExecute(merged);
  };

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
    const basePreset = spec.timeRange?.preset ?? 'last_24h';
    setQueryText(baseQuery);
    setFilters(baseFilters);
    setSort(baseSort);
    setTimePreset(basePreset);
    setPage(1);
    setCursorHistory([]);
    onExecute({
      query: baseQuery,
      filters: baseFilters,
      sort: baseSort,
      timeRange: spec.timeRange ?? { preset: basePreset },
      page: 1,
      pageSize: spec.pageSize ?? 20,
    });
  };

  const handleBucketDrilldown = (bucketKey: string) => {
    if (!showToolbar || spec.allowInteractiveControls === false) return;
    const bucketField = spec.chart?.bucketField || dataView?.timeField;
    if (!bucketField || spec.chart?.bucketType === 'date_histogram') return;
    const updated: ReportFilterItem[] = [
      ...filters,
      { id: `${Date.now()}`, field: bucketField, operator: 'eq', value: bucketKey, enabled: true },
    ];
    setFilters(updated);
    triggerQuery({ filters: updated, page: 1 });
  };

  const activeColumns = useMemo(() => result?.columns ?? spec.columns ?? [], [result?.columns, spec.columns]);

  const tableColumns: TableColumnsType<ReportRowHit> = useMemo(
    () =>
      activeColumns.map((colName) => {
        const activeSort = sort.find((s) => s.field === colName || s.field === `${colName}.keyword`);
        const canSortCol = aggregatableFields.some((f) => f.name === colName || f.name === `${colName}.keyword`);
        return {
          title: colName,
          key: colName,
          ellipsis: true,
          ...(canSortCol
            ? {
                sorter: true,
                sortOrder: activeSort ? (activeSort.order === 'asc' ? 'ascend' : 'descend') : null,
              }
            : {}),
          render: (_: unknown, record: ReportRowHit) => {
            const hl = record.highlights?.[colName]?.[0];
            if (hl) {
              return <HighlightText text={hl} />;
            }
            const rawVal =
              colName === '_id'
                ? record._id
                : colName === '_index'
                  ? record._index
                  : getNestedValue(record.source, colName);
            return <span>{formatCellValue(rawVal)}</span>;
          },
        };
      }),
    [activeColumns, aggregatableFields, sort],
  );

  const canInteract = showToolbar && spec.allowInteractiveControls !== false;
  const currentOpMeta = OPERATOR_OPTIONS.find((o) => o.value === draftFilterOp);

  return (
    <div>
      {/* Polite status region announces updated hit counts for screen readers without putting aria-live on <table> */}
      <div role="status" aria-live="polite" style={VISUALLY_HIDDEN_STYLE}>
        {!loading && result ? `${title}: ${result.total} ${t('Hits')}` : ''}
      </div>

      {canInteract && (
        <div style={{ marginBottom: 12 }}>
          <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
            <Space wrap>
              <Input
                allowClear
                aria-label={t('KQL / Search Query')}
                placeholder={t('Search KQL, e.g. status >= 500 AND service: "api"')}
                prefix={<SearchOutlined aria-hidden="true" />}
                value={queryText}
                style={{ minWidth: compact ? 220 : 320 }}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setQueryText(nextVal);
                  if (nextVal === '' && e.type === 'click') {
                    setPage(1);
                    setCursorHistory([]);
                    triggerQuery({ query: '', page: 1 });
                  }
                }}
                onPressEnter={() => {
                  setPage(1);
                  setCursorHistory([]);
                  triggerQuery({ query: queryText, page: 1 });
                }}
              />
              {dataView?.timeField && (
                <Select
                  aria-label={t('Time Field')}
                  value={timePreset}
                  options={timeRangeOptions}
                  style={{ minWidth: 150 }}
                  onChange={(nextPreset) => {
                    setTimePreset(nextPreset);
                    setPage(1);
                    setCursorHistory([]);
                    triggerQuery({ timeRange: { preset: nextPreset }, page: 1 });
                  }}
                />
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
                  style={{ minWidth: 170 }}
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
            </Space>

            <Space>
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
              {result?.compiledDsl && (
                <Button icon={<CodeOutlined />} onClick={() => setInspectDslOpen(true)}>
                  {t('Inspect DSL')}
                </Button>
              )}
            </Space>
          </Space>

          {filters.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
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

      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}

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
              style={{ overflowX: 'auto', maxInlineSize: '100%', containerType: 'inline-size' }}
            >
              <Table<ReportRowHit>
                size={compact ? 'small' : 'middle'}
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
                    triggerQuery({ page: nextPage, searchAfter: result.nextSearchAfter });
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
                    triggerQuery({ searchAfter: result.nextSearchAfter });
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
            metricValue={result.metricValue}
            metricLabel={result.metricLabel}
            totalHits={result.total}
            onSelectBucket={handleBucketDrilldown}
          />
        )}
      </Spin>

      <Modal
        title={t('Elasticsearch Query DSL')}
        open={inspectDslOpen}
        footer={null}
        onCancel={() => setInspectDslOpen(false)}
        width={680}
      >
        <pre style={{ maxHeight: 420, overflow: 'auto', fontSize: 12 }}>
          {JSON.stringify(result?.compiledDsl ?? {}, null, 2)}
        </pre>
      </Modal>

      <Drawer
        title={t('Document Details')}
        open={Boolean(selectedDoc)}
        onClose={() => setSelectedDoc(null)}
        width={640}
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
                        {formatCellValue(v)}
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
