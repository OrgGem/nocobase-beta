// SPDX-License-Identifier: Apache-2.0

import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import React, { useEffect, useMemo, useState } from 'react';
import {
  fetchStatistics,
  formatCellValue,
  getRowKey,
  runAggregate,
  unwrapResponse,
  type AggregateDimension,
  type AggregateMeasure,
  type AggregateOrder,
  type CollectionSummary,
  type OverviewStatisticsResult,
} from '../api/database-plus';
import { useT } from '../locale';

const { Text } = Typography;

const AGGREGATIONS = ['count', 'sum', 'avg', 'min', 'max'] as const;
type Aggregation = (typeof AGGREGATIONS)[number];

const NUMERIC_TYPES = new Set([
  'integer',
  'bigInt',
  'bigint',
  'float',
  'double',
  'decimal',
  'number',
  'real',
  'smallint',
]);

const DATE_TYPES = new Set([
  'date',
  'datetime',
  'datetimeTz',
  'datetimeNoTz',
  'dateOnly',
  'time',
  'unixTimestamp',
  'createdAt',
  'updatedAt',
]);

const DATE_FORMATS = [
  { value: 'YYYY', labelKey: 'Year (YYYY)' },
  { value: 'YYYY-MM', labelKey: 'Month (YYYY-MM)' },
  { value: 'YYYY-MM-DD', labelKey: 'Day (YYYY-MM-DD)' },
  { value: 'YYYY-MM-DD HH:mm', labelKey: 'Minute (YYYY-MM-DD HH:mm)' },
  { value: 'HH:mm:ss', labelKey: 'Time (HH:mm:ss)' },
];

const LIMIT_OPTIONS = [20, 50, 100, 200, 500];

interface Row {
  [key: string]: unknown;
}

interface AggregatePaneProps {
  dataSource?: string;
  collections?: CollectionSummary[];
}

export default function AggregatePane({ dataSource = 'main', collections }: AggregatePaneProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [collection, setCollection] = useState<string>();
  const [measures, setMeasures] = useState<AggregateMeasure[]>([]);
  const [dimensions, setDimensions] = useState<AggregateDimension[]>([]);
  const [orders, setOrders] = useState<AggregateOrder[]>([]);

  const [measureField, setMeasureField] = useState<string>();
  const [aggregation, setAggregation] = useState<Aggregation>('count');
  const [distinct, setDistinct] = useState(false);
  const [measureAlias, setMeasureAlias] = useState('');

  const [dimensionField, setDimensionField] = useState<string>();
  const [dimensionFormat, setDimensionFormat] = useState<string>();
  const [dimensionAlias, setDimensionAlias] = useState('');

  const [orderField, setOrderField] = useState<string>();
  const [orderDir, setOrderDir] = useState<'ASC' | 'DESC'>('ASC');
  const [limit, setLimit] = useState<number>(100);
  const [offset, setOffset] = useState<number>(0);
  const [filterText, setFilterText] = useState('');
  const [filterError, setFilterError] = useState<string>();

  const [rows, setRows] = useState<Row[]>([]);

  const { data: fallbackOverview } = useRequest(
    async () => unwrapResponse<OverviewStatisticsResult>(await fetchStatistics(api, '', { dataSource })),
    {
      ready: collections === undefined,
      refreshDeps: [dataSource],
    },
  );

  const collectionList = useMemo(
    () => collections ?? fallbackOverview?.collections ?? [],
    [collections, fallbackOverview?.collections],
  );

  function resetBuilderState(nextCollection?: string) {
    setCollection(nextCollection);
    setMeasures([]);
    setDimensions([]);
    setOrders([]);
    setMeasureField(undefined);
    setDistinct(false);
    setMeasureAlias('');
    setDimensionField(undefined);
    setDimensionFormat(undefined);
    setDimensionAlias('');
    setOrderField(undefined);
    setFilterText('');
    setFilterError(undefined);
    setRows([]);
  }

  useEffect(() => {
    resetBuilderState(undefined);
  }, [dataSource]);

  const selectedCollection = useMemo(
    () => collectionList.find((item) => item.name === collection),
    [collectionList, collection],
  );

  const fieldTypeMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of selectedCollection?.fields ?? []) {
      map.set(f.name, f.type);
    }
    for (const af of selectedCollection?.associationFields ?? []) {
      map.set(af.value, af.type);
    }
    return map;
  }, [selectedCollection]);

  const measureFieldOptions = useMemo(() => {
    const needsNumeric = aggregation === 'sum' || aggregation === 'avg';
    const directFields = (selectedCollection?.fields ?? []).filter((f) => !f.isAssociation);
    const assocFields = selectedCollection?.associationFields ?? [];

    const sortedDirect = [...directFields].sort((a, b) => {
      if (!needsNumeric) return 0;
      const aNum = NUMERIC_TYPES.has(a.type) ? 0 : 1;
      const bNum = NUMERIC_TYPES.has(b.type) ? 0 : 1;
      return aNum - bNum;
    });

    const groups: Array<{ label: string; options: Array<{ value: string; label: string }> }> = [];
    if (aggregation === 'count') {
      groups.push({
        label: t('Row count'),
        options: [{ value: '*', label: `* (${t('All rows')})` }],
      });
    }
    if (sortedDirect.length > 0) {
      groups.push({
        label: t('Fields'),
        options: sortedDirect.map((f) => ({
          value: f.name,
          label: `${f.title} (${f.name}) — ${f.type}`,
        })),
      });
    }
    if (assocFields.length > 0) {
      groups.push({
        label: t('Association fields'),
        options: assocFields.map((af) => ({
          value: af.value,
          label: `${af.label} — ${af.type}`,
        })),
      });
    }
    return groups;
  }, [selectedCollection, aggregation, t]);

  const dimensionFieldOptions = useMemo(() => {
    const directFields = (selectedCollection?.fields ?? []).filter((f) => !f.isAssociation);
    const assocFields = selectedCollection?.associationFields ?? [];
    const groups: Array<{ label: string; options: Array<{ value: string; label: string }> }> = [];

    if (directFields.length > 0) {
      groups.push({
        label: t('Fields'),
        options: directFields.map((f) => ({
          value: f.name,
          label: `${f.title} (${f.name}) — ${f.type}`,
        })),
      });
    }
    if (assocFields.length > 0) {
      groups.push({
        label: t('Association fields'),
        options: assocFields.map((af) => ({
          value: af.value,
          label: `${af.label} — ${af.type}`,
        })),
      });
    }
    return groups;
  }, [selectedCollection, t]);

  const isSelectedDimensionDate = useMemo(() => {
    if (!dimensionField) return false;
    const type = fieldTypeMap.get(dimensionField) ?? '';
    return DATE_TYPES.has(type) || /At$|Date$/i.test(dimensionField);
  }, [dimensionField, fieldTypeMap]);

  const orderFieldOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: Array<{ value: string; label: string }> = [];

    for (const m of measures) {
      const key = m.alias || m.field;
      if (key && key !== '*' && !seen.has(key)) {
        seen.add(key);
        options.push({ value: key, label: `${key} (${m.aggregation.toUpperCase()})` });
      }
    }
    for (const d of dimensions) {
      const key = d.alias || d.field;
      if (key && !seen.has(key)) {
        seen.add(key);
        options.push({ value: key, label: `${key} (${t('Dimension')})` });
      }
    }
    for (const f of selectedCollection?.fields ?? []) {
      if (!f.isAssociation && !seen.has(f.name)) {
        seen.add(f.name);
        options.push({ value: f.name, label: `${f.title} (${f.name})` });
      }
    }
    return options;
  }, [measures, dimensions, selectedCollection, t]);

  function parseFilterJson(raw: string): { valid: boolean; filter?: Record<string, unknown> } {
    const trimmed = raw.trim();
    if (!trimmed) return { valid: true };
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setFilterError(t('Filter must be a JSON object, e.g. {"status": "active"}'));
        return { valid: false };
      }
      setFilterError(undefined);
      return { valid: true, filter: parsed as Record<string, unknown> };
    } catch {
      setFilterError(t('Invalid JSON filter'));
      return { valid: false };
    }
  }

  const { run: executeAggregate, loading } = useRequest(
    async (parsedFilter?: Record<string, unknown>) =>
      unwrapResponse<Row[]>(
        await runAggregate(api, {
          collection,
          dataSource,
          measures,
          dimensions,
          ...(orders.length > 0 ? { orders } : {}),
          ...(parsedFilter ? { filter: parsedFilter } : {}),
          limit,
          ...(offset > 0 ? { offset } : {}),
        }),
      ),
    {
      manual: true,
      onSuccess: (result) => setRows(Array.isArray(result) ? result : []),
      onError: (err: unknown) => message.error(err instanceof Error ? err.message : String(err)),
    },
  );

  function addMeasure() {
    if (!measureField) return;
    const trimmedAlias = measureAlias.trim();
    setMeasures((current) => [
      ...current,
      {
        field: measureField,
        aggregation,
        ...(distinct ? { distinct: true } : {}),
        ...(trimmedAlias ? { alias: trimmedAlias } : {}),
      },
    ]);
    setMeasureField(undefined);
    setDistinct(false);
    setMeasureAlias('');
  }

  function addDimension() {
    if (!dimensionField) return;
    const trimmedAlias = dimensionAlias.trim();
    setDimensions((current) => [
      ...current,
      {
        field: dimensionField,
        ...(dimensionFormat ? { format: dimensionFormat } : {}),
        ...(trimmedAlias ? { alias: trimmedAlias } : {}),
      },
    ]);
    setDimensionField(undefined);
    setDimensionFormat(undefined);
    setDimensionAlias('');
  }

  function addOrder() {
    if (!orderField) return;
    setOrders((current) => [...current.filter((o) => o.field !== orderField), { field: orderField, order: orderDir }]);
    setOrderField(undefined);
  }

  function handleRun() {
    const check = parseFilterJson(filterText);
    if (!check.valid) return;
    executeAggregate(check.filter);
  }

  const columns = useMemo(
    () =>
      rows.length
        ? Object.keys(rows[0]).map((key) => ({
            title: key,
            dataIndex: key,
            key,
            ellipsis: true,
            render: (value: unknown) => formatCellValue(value),
          }))
        : [],
    [rows],
  );

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card title={t('Aggregate')} size="small">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Form layout="vertical">
            <Form.Item label={t('Select a collection')} htmlFor="dpm-agg-collection">
              <Select
                id="dpm-agg-collection"
                style={{ maxWidth: 420 }}
                showSearch
                allowClear
                optionFilterProp="label"
                placeholder={t('Select a collection')}
                value={collection}
                onChange={(nextCol: string | undefined) => resetBuilderState(nextCol)}
                options={collectionList.map((item) => ({
                  value: item.name,
                  label: `${item.title} (${item.name})`,
                }))}
              />
            </Form.Item>

            <Space wrap align="end" size="middle" style={{ marginBottom: 12 }}>
              <Form.Item label={t('Aggregation')} htmlFor="dpm-agg-func" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-agg-func"
                  style={{ width: 130 }}
                  disabled={!collection}
                  value={aggregation}
                  onChange={(nextAgg: Aggregation) => {
                    setAggregation(nextAgg);
                    if (nextAgg !== 'count' && measureField === '*') {
                      setMeasureField(undefined);
                    }
                  }}
                  options={AGGREGATIONS.map((value) => ({ value, label: value.toUpperCase() }))}
                />
              </Form.Item>

              <Form.Item label={t('Field')} htmlFor="dpm-agg-measure-field" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-agg-measure-field"
                  style={{ minWidth: 260 }}
                  showSearch
                  allowClear
                  disabled={!collection}
                  optionFilterProp="label"
                  placeholder={t('Select field')}
                  value={measureField}
                  onChange={setMeasureField}
                  options={measureFieldOptions}
                />
              </Form.Item>

              <Form.Item label={t('Alias')} htmlFor="dpm-agg-measure-alias" style={{ marginBottom: 0 }}>
                <Input
                  id="dpm-agg-measure-alias"
                  style={{ width: 160 }}
                  disabled={!collection}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={t('Optional alias')}
                  value={measureAlias}
                  onChange={(e) => setMeasureAlias(e.target.value)}
                />
              </Form.Item>

              <Form.Item style={{ marginBottom: 0 }}>
                <Checkbox
                  disabled={!collection || measureField === '*'}
                  checked={distinct}
                  onChange={(e) => setDistinct(e.target.checked)}
                >
                  {t('Distinct')}
                </Checkbox>
              </Form.Item>

              <Form.Item style={{ marginBottom: 0 }}>
                <Button htmlType="button" onClick={addMeasure} disabled={!collection || !measureField}>
                  {t('Add measure')}
                </Button>
              </Form.Item>
            </Space>

            <Space wrap align="end" size="middle" style={{ marginBottom: 12 }}>
              <Form.Item label={t('Dimension field')} htmlFor="dpm-agg-dim-field" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-agg-dim-field"
                  style={{ minWidth: 260 }}
                  showSearch
                  allowClear
                  disabled={!collection}
                  optionFilterProp="label"
                  placeholder={t('Select dimension field')}
                  value={dimensionField}
                  onChange={(val: string | undefined) => {
                    setDimensionField(val);
                    setDimensionFormat(undefined);
                  }}
                  options={dimensionFieldOptions}
                />
              </Form.Item>

              <Form.Item label={t('Date format')} htmlFor="dpm-agg-dim-format" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-agg-dim-format"
                  style={{ minWidth: 190 }}
                  allowClear
                  disabled={!collection || !dimensionField || !isSelectedDimensionDate}
                  placeholder={t('Date granularity')}
                  value={dimensionFormat}
                  onChange={setDimensionFormat}
                  options={DATE_FORMATS.map((f) => ({ value: f.value, label: t(f.labelKey) }))}
                />
              </Form.Item>

              <Form.Item label={t('Alias')} htmlFor="dpm-agg-dim-alias" style={{ marginBottom: 0 }}>
                <Input
                  id="dpm-agg-dim-alias"
                  style={{ width: 160 }}
                  disabled={!collection}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={t('Optional alias')}
                  value={dimensionAlias}
                  onChange={(e) => setDimensionAlias(e.target.value)}
                />
              </Form.Item>

              <Form.Item style={{ marginBottom: 0 }}>
                <Button htmlType="button" onClick={addDimension} disabled={!collection || !dimensionField}>
                  {t('Add dimension')}
                </Button>
              </Form.Item>
            </Space>

            <Space wrap align="end" size="middle" style={{ marginBottom: 12 }}>
              <Form.Item label={t('Sort field')} htmlFor="dpm-agg-order-field" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-agg-order-field"
                  style={{ minWidth: 220 }}
                  showSearch
                  allowClear
                  disabled={!collection}
                  optionFilterProp="label"
                  placeholder={t('Select sort field')}
                  value={orderField}
                  onChange={setOrderField}
                  options={orderFieldOptions}
                />
              </Form.Item>

              <Form.Item label={t('Sort direction')} htmlFor="dpm-agg-order-dir" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-agg-order-dir"
                  style={{ width: 110 }}
                  disabled={!collection}
                  value={orderDir}
                  onChange={setOrderDir}
                  options={[
                    { value: 'ASC', label: 'ASC' },
                    { value: 'DESC', label: 'DESC' },
                  ]}
                />
              </Form.Item>

              <Form.Item style={{ marginBottom: 0 }}>
                <Button htmlType="button" disabled={!collection || !orderField} onClick={addOrder}>
                  {t('Add sort')}
                </Button>
              </Form.Item>

              <Form.Item label={t('Limit')} htmlFor="dpm-agg-limit" style={{ marginBottom: 0 }}>
                <Select
                  id="dpm-agg-limit"
                  style={{ width: 100 }}
                  disabled={!collection}
                  value={limit}
                  onChange={setLimit}
                  options={LIMIT_OPTIONS.map((n) => ({ value: n, label: String(n) }))}
                />
              </Form.Item>

              <Form.Item label={t('Offset')} htmlFor="dpm-agg-offset" style={{ marginBottom: 0 }}>
                <InputNumber
                  id="dpm-agg-offset"
                  min={0}
                  style={{ width: 100 }}
                  disabled={!collection}
                  value={offset}
                  onChange={(val) => setOffset(typeof val === 'number' ? val : 0)}
                />
              </Form.Item>
            </Space>

            <Form.Item
              label={t('Filter (JSON)')}
              htmlFor="dpm-agg-filter"
              validateStatus={filterError ? 'error' : undefined}
              help={filterError}
              style={{ maxWidth: 560, marginBottom: 12 }}
            >
              <Input
                id="dpm-agg-filter"
                disabled={!collection}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={filterError ? true : undefined}
                placeholder='{"status": "active"}'
                value={filterText}
                onChange={(e) => {
                  setFilterText(e.target.value);
                  if (filterError) setFilterError(undefined);
                }}
                onBlur={() => parseFilterJson(filterText)}
              />
            </Form.Item>
          </Form>

          {measures.length > 0 || dimensions.length > 0 || orders.length > 0 ? (
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              {measures.length > 0 ? (
                <div>
                  <Text strong style={{ marginRight: 8 }}>
                    {t('Measures')}:
                  </Text>
                  {measures.map((measure, index) => (
                    <Tag
                      key={`${measure.aggregation}-${measure.field}-${index}`}
                      color="blue"
                      closable
                      onClose={(e) => {
                        e.preventDefault();
                        setMeasures((prev) => prev.filter((_, i) => i !== index));
                      }}
                    >
                      {`${measure.aggregation.toUpperCase()}(${measure.distinct ? 'DISTINCT ' : ''}${measure.field})${
                        measure.alias ? ` AS ${measure.alias}` : ''
                      }`}
                    </Tag>
                  ))}
                </div>
              ) : null}

              {dimensions.length > 0 ? (
                <div>
                  <Text strong style={{ marginRight: 8 }}>
                    {t('Dimensions')}:
                  </Text>
                  {dimensions.map((dim, index) => (
                    <Tag
                      key={`${dim.field}-${dim.format ?? ''}-${index}`}
                      color="geekblue"
                      closable
                      onClose={(e) => {
                        e.preventDefault();
                        setDimensions((prev) => prev.filter((_, i) => i !== index));
                      }}
                    >
                      {`${dim.field}${dim.format ? ` [${dim.format}]` : ''}${dim.alias ? ` AS ${dim.alias}` : ''}`}
                    </Tag>
                  ))}
                </div>
              ) : null}

              {orders.length > 0 ? (
                <div>
                  <Text strong style={{ marginRight: 8 }}>
                    {t('Sort')}:
                  </Text>
                  {orders.map((ord, index) => (
                    <Tag
                      key={`${ord.field}-${ord.order}`}
                      closable
                      onClose={(e) => {
                        e.preventDefault();
                        setOrders((prev) => prev.filter((_, i) => i !== index));
                      }}
                    >
                      {`${ord.field} ${ord.order}`}
                    </Tag>
                  ))}
                </div>
              ) : null}
            </Space>
          ) : null}

          <Space wrap>
            <Button
              type="primary"
              htmlType="button"
              loading={loading}
              disabled={!collection || (!measures.length && !dimensions.length)}
              onClick={handleRun}
            >
              {t('Run query')}
            </Button>
            <Button
              htmlType="button"
              disabled={!measures.length && !dimensions.length && !orders.length && !rows.length}
              onClick={() => resetBuilderState(collection)}
            >
              {t('Clear')}
            </Button>
          </Space>
        </Space>
      </Card>

      <Card
        title={t('Results')}
        size="small"
        extra={rows.length > 0 ? <Tag color="blue">{`${t('Row count')}: ${rows.length}`}</Tag> : null}
      >
        <div tabIndex={0} role="region" aria-label={t('Results')} style={{ overflowX: 'auto' }}>
          <Table<Row>
            rowKey={getRowKey}
            size="small"
            scroll={{ x: 'max-content' }}
            dataSource={rows}
            columns={columns}
            pagination={{ pageSize: 20, hideOnSinglePage: true }}
          />
        </div>
      </Card>
    </Space>
  );
}
