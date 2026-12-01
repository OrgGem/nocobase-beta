/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  BucketAggType,
  CalendarIntervalOption,
  ChartStackMode,
  EsConnectionHealthResult,
  EsConnectionSummary,
  EsDataViewRecord,
  EsFieldCapability,
  EsReportRecord,
  FieldFormatType,
  FilterOperator,
  ID,
  MetricAggType,
  RecordContextBinding,
  ReportExecutionResult,
  ReportFilterItem,
  ReportRuntimeOverrides,
  ReportSortItem,
  ReportSpec,
  ReportVisualizationType,
  RoleSummary,
  TimeRangePreset,
} from '../../shared/types';
import {
  executeReportPreview,
  fetchAllReports,
  fetchAvailableRoles,
  fetchDataViewFields,
  fetchDataViews,
  fetchEsConnections,
  fetchEsIndices,
  fetchFieldTopValues,
  fetchMcpInfo,
  persistReport,
  removeDataView,
  removeReport,
  saveDataView,
  testEsConnection,
  type ApiClientLike,
  type McpInfoPayload,
} from '../api';
import { ElasticKqlInput } from '../components/ElasticKqlInput';
import { ElasticReportRenderer } from '../components/ElasticReportRenderer';
import { useT } from '../locale';

const { Paragraph, Text } = Typography;

interface FilterFormRow {
  field: string;
  operator: FilterOperator;
  value?: string;
  valueTo?: string;
}

interface ReportEditorFormValues {
  title: string;
  description?: string;
  dataViewId: ID;
  published: boolean;
  allowedRoles?: string[];
  visualization: ReportVisualizationType;
  query?: string;
  timePreset: TimeRangePreset;
  timeFrom?: string;
  timeTo?: string;
  filters?: FilterFormRow[];
  lockedFilters?: FilterFormRow[];
  sort?: Array<{
    field: string;
    order: 'asc' | 'desc';
  }>;
  columns?: string[];
  fieldFormats?: Array<{
    field: string;
    format: FieldFormatType;
  }>;
  contextBindings?: RecordContextBinding[];
  pageSize: number;
  showHistogram: boolean;
  allowInteractiveControls: boolean;
  allowExport: boolean;
  bucketType: BucketAggType;
  bucketField?: string;
  calendarInterval: CalendarIntervalOption;
  topN: number;
  metricType: MetricAggType;
  metricField?: string;
  metricLabel?: string;
  splitSeriesField?: string;
  stackMode?: ChartStackMode;
  comparePreviousPeriod?: boolean;
}

interface DataViewFormValues {
  title: string;
  dataSourceKey: string;
  indexPattern: string;
  timeField?: string;
  description?: string;
  allowedRoles?: string[];
}

const FILTER_OPERATOR_ITEMS: Array<{ label: string; value: FilterOperator }> = [
  { label: 'is (=)', value: 'eq' },
  { label: 'is not (!=)', value: 'ne' },
  { label: 'contains', value: 'contains' },
  { label: 'in (comma-separated)', value: 'in' },
  { label: 'not in', value: 'not_in' },
  { label: '>', value: 'gt' },
  { label: '>=', value: 'gte' },
  { label: '<', value: 'lt' },
  { label: '<=', value: 'lte' },
  { label: 'between', value: 'between' },
  { label: 'exists', value: 'exists' },
  { label: 'does not exist', value: 'not_exists' },
];

function mapFilterRows(rows: FilterFormRow[] | undefined, prefix: string): ReportFilterItem[] {
  return (rows ?? [])
    .filter((f) => Boolean(f?.field))
    .map((f, idx) => ({
      id: `${prefix}-${idx}`,
      field: f.field,
      operator: f.operator || 'eq',
      ...(f.value !== undefined && f.value !== '' ? { value: f.value } : {}),
      ...(f.valueTo !== undefined && f.valueTo !== '' ? { valueTo: f.valueTo } : {}),
      enabled: true,
    }));
}

function formValuesToSpec(values: ReportEditorFormValues): ReportSpec {
  const filters = mapFilterRows(values.filters, 'flt');
  const lockedFilters = mapFilterRows(values.lockedFilters, 'locked');

  const sort: ReportSortItem[] = (values.sort ?? [])
    .filter((s) => Boolean(s?.field))
    .map((s) => ({
      field: s.field,
      order: s.order === 'asc' ? 'asc' : 'desc',
    }));

  const preset = values.timePreset || 'last_24h';
  const timeRange =
    preset === 'custom'
      ? {
          preset: 'custom' as const,
          ...(values.timeFrom?.trim() ? { from: values.timeFrom.trim() } : {}),
          ...(values.timeTo?.trim() ? { to: values.timeTo.trim() } : {}),
        }
      : { preset };

  const fieldFormatsMap: Record<string, FieldFormatType> = {};
  for (const row of values.fieldFormats ?? []) {
    if (row?.field && row.format && row.format !== 'auto') {
      fieldFormatsMap[row.field] = row.format;
    }
  }
  const contextBindings = (values.contextBindings ?? []).filter(
    (b) => Boolean(b?.esField?.trim()) && Boolean(b?.recordFieldPath?.trim()),
  );

  return {
    visualization: values.visualization || 'table',
    query: values.query?.trim() ?? '',
    queryMode: 'kql',
    filters,
    lockedFilters,
    sort,
    timeRange,
    columns: values.columns ?? [],
    ...(Object.keys(fieldFormatsMap).length > 0 ? { fieldFormats: fieldFormatsMap } : {}),
    ...(contextBindings.length > 0 ? { contextBindings } : {}),
    pageSize: values.pageSize || 20,
    allowInteractiveControls: values.allowInteractiveControls !== false,
    allowExport: values.allowExport !== false,
    chart: {
      bucketType: values.bucketType || 'date_histogram',
      ...(values.bucketField ? { bucketField: values.bucketField } : {}),
      calendarInterval: values.calendarInterval || 'auto',
      topN: values.topN || 10,
      metricType: values.metricType || 'count',
      ...(values.metricField ? { metricField: values.metricField } : {}),
      ...(values.metricLabel ? { metricLabel: values.metricLabel } : {}),
      showHistogram: values.showHistogram !== false,
      ...(values.splitSeriesField ? { splitSeriesField: values.splitSeriesField } : {}),
      ...(values.stackMode && values.stackMode !== 'none' ? { stackMode: values.stackMode } : {}),
      ...(values.comparePreviousPeriod === true ? { comparePreviousPeriod: true } : {}),
    },
  };
}

export const ElasticReportManager: React.FC = () => {
  const t = useT();
  const app = useApp();
  const api = app.apiClient as unknown as ApiClientLike;
  const { message } = App.useApp();

  const [connections, setConnections] = useState<EsConnectionSummary[]>([]);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [dataViews, setDataViews] = useState<EsDataViewRecord[]>([]);
  const [reports, setReports] = useState<EsReportRecord[]>([]);
  const [mcpInfo, setMcpInfo] = useState<McpInfoPayload | null>(null);
  const [loadingList, setLoadingList] = useState(false);

  // Data View modal state
  const [dvModalOpen, setDvModalOpen] = useState(false);
  const [editingDataView, setEditingDataView] = useState<EsDataViewRecord | null>(null);
  const [dvSaving, setDvSaving] = useState(false);
  const [matchedIndices, setMatchedIndices] = useState<string[]>([]);
  const [loadingIndices, setLoadingIndices] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connHealth, setConnHealth] = useState<EsConnectionHealthResult | null>(null);
  const [dvForm] = Form.useForm<DataViewFormValues>();

  // Report Studio drawer state
  const [studioOpen, setStudioOpen] = useState(false);
  const [editingReport, setEditingReport] = useState<EsReportRecord | null>(null);
  const [studioFields, setStudioFields] = useState<EsFieldCapability[]>([]);
  const [studioPreviewSpec, setStudioPreviewSpec] = useState<ReportSpec>({ visualization: 'table' });
  const [previewResult, setPreviewResult] = useState<ReportExecutionResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [savingReport, setSavingReport] = useState(false);
  const [reportForm] = Form.useForm<ReportEditorFormValues>();

  const watchedVisualization = Form.useWatch('visualization', reportForm) ?? 'table';
  const watchedDataViewId = Form.useWatch('dataViewId', reportForm);
  const watchedTimePreset = Form.useWatch('timePreset', reportForm) ?? 'last_24h';
  const watchedBucketType = Form.useWatch('bucketType', reportForm) ?? 'date_histogram';
  const watchedMetricType = Form.useWatch('metricType', reportForm) ?? 'count';

  const roleOptions = useMemo(
    () =>
      roles.map((r) => ({
        label: r.title && r.title !== r.name ? `${r.title} (${r.name})` : r.name,
        value: r.name,
      })),
    [roles],
  );

  const loadAll = useCallback(async () => {
    setLoadingList(true);
    try {
      const [connList, roleList, dvList, reportList, mcpData] = await Promise.all([
        fetchEsConnections(api).catch(() => []),
        fetchAvailableRoles(api).catch(() => []),
        fetchDataViews(api).catch(() => []),
        fetchAllReports(api).catch(() => []),
        fetchMcpInfo(api).catch(() => null),
      ]);
      setConnections(connList);
      setRoles(roleList);
      setDataViews(dvList);
      setReports(reportList);
      setMcpInfo(mcpData);
    } finally {
      setLoadingList(false);
    }
  }, [api]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!studioOpen || watchedDataViewId === undefined || watchedDataViewId === null) {
      setStudioFields([]);
      return;
    }
    let cancelled = false;
    fetchDataViewFields(api, watchedDataViewId, false)
      .then((res) => {
        if (!cancelled) setStudioFields(res.fields ?? []);
      })
      .catch(() => {
        if (!cancelled) setStudioFields([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, studioOpen, watchedDataViewId]);

  const selectedDataView = useMemo(
    () => dataViews.find((dv) => String(dv.id) === String(watchedDataViewId)) ?? null,
    [dataViews, watchedDataViewId],
  );

  const aggregatableStudioFields = useMemo(
    () => studioFields.filter((f) => f.aggregatable || Boolean(f.keywordSubfield)),
    [studioFields],
  );

  const numericStudioFields = useMemo(
    () =>
      studioFields.filter((f) =>
        ['long', 'integer', 'short', 'byte', 'double', 'float', 'half_float', 'scaled_float'].includes(f.type),
      ),
    [studioFields],
  );

  const openNewDataViewModal = () => {
    setEditingDataView(null);
    setMatchedIndices([]);
    setConnHealth(null);
    dvForm.resetFields();
    dvForm.setFieldsValue({
      dataSourceKey: connections[0]?.key,
      indexPattern: '*',
      timeField: '@timestamp',
      allowedRoles: [],
    });
    setDvModalOpen(true);
  };

  const openEditDataViewModal = (record: EsDataViewRecord) => {
    setEditingDataView(record);
    setMatchedIndices([]);
    setConnHealth(null);
    dvForm.setFieldsValue({
      title: record.title,
      dataSourceKey: record.dataSourceKey,
      indexPattern: record.indexPattern,
      timeField: record.timeField ?? '',
      description: record.description ?? '',
      allowedRoles: record.allowedRoles ?? [],
    });
    setDvModalOpen(true);
  };

  const handleBrowseIndices = async () => {
    const dsKey = dvForm.getFieldValue('dataSourceKey');
    const pattern = dvForm.getFieldValue('indexPattern') || '*';
    if (!dsKey) return;
    setLoadingIndices(true);
    try {
      const list = await fetchEsIndices(api, dsKey, pattern);
      setMatchedIndices(list);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingIndices(false);
    }
  };

  const handleTestDvConnection = async () => {
    const dsKey = dvForm.getFieldValue('dataSourceKey');
    const pattern = dvForm.getFieldValue('indexPattern') || '*';
    if (!dsKey) return;
    setTestingConn(true);
    setConnHealth(null);
    try {
      const res = await testEsConnection(api, dsKey, pattern);
      setConnHealth(res);
      message.success(t('Connection verified'));
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingConn(false);
    }
  };

  const handleSaveDataView = async () => {
    try {
      const values = await dvForm.validateFields();
      setDvSaving(true);
      await saveDataView(api, {
        ...(editingDataView ? { id: editingDataView.id } : {}),
        title: values.title,
        dataSourceKey: values.dataSourceKey,
        indexPattern: values.indexPattern,
        timeField: values.timeField || null,
        description: values.description || null,
        allowedRoles: values.allowedRoles ?? [],
      });
      message.success(t('Saved successfully'));
      setDvModalOpen(false);
      await loadAll();
    } catch (err) {
      if (err instanceof Error && 'message' in err) {
        message.error(err.message);
      }
    } finally {
      setDvSaving(false);
    }
  };

  const openNewReportStudio = () => {
    setEditingReport(null);
    setPreviewResult(null);
    setPreviewError(null);
    reportForm.resetFields();
    reportForm.setFieldsValue({
      title: '',
      dataViewId: dataViews[0]?.id,
      published: true,
      allowedRoles: [],
      visualization: 'table',
      query: '',
      timePreset: 'last_24h',
      timeFrom: '',
      timeTo: '',
      filters: [],
      lockedFilters: [],
      sort: [],
      columns: [],
      fieldFormats: [],
      contextBindings: [],
      pageSize: 20,
      showHistogram: true,
      allowInteractiveControls: true,
      allowExport: true,
      bucketType: 'date_histogram',
      calendarInterval: 'auto',
      topN: 10,
      metricType: 'count',
      stackMode: 'none',
      comparePreviousPeriod: false,
    });
    setStudioPreviewSpec({
      visualization: 'table',
      query: '',
      queryMode: 'kql',
      filters: [],
      lockedFilters: [],
      sort: [],
      timeRange: { preset: 'last_24h' },
      columns: [],
      pageSize: 20,
      allowInteractiveControls: true,
      allowExport: true,
      chart: {
        bucketType: 'date_histogram',
        calendarInterval: 'auto',
        topN: 10,
        metricType: 'count',
        showHistogram: true,
      },
    });
    setStudioOpen(true);
  };

  const openEditReportStudio = (record: EsReportRecord) => {
    setEditingReport(record);
    setPreviewResult(null);
    setPreviewError(null);
    const spec = record.spec;
    setStudioPreviewSpec(spec);
    reportForm.setFieldsValue({
      title: record.title,
      description: record.description ?? '',
      dataViewId: record.dataViewId,
      published: record.published !== false,
      allowedRoles: record.allowedRoles ?? [],
      visualization: spec.visualization ?? 'table',
      query: spec.query ?? '',
      timePreset: spec.timeRange?.preset ?? 'last_24h',
      timeFrom: spec.timeRange?.from ?? '',
      timeTo: spec.timeRange?.to ?? '',
      filters: (spec.filters ?? []).map((f) => ({
        field: f.field,
        operator: f.operator,
        value: Array.isArray(f.value) ? f.value.join(', ') : f.value !== undefined ? String(f.value) : '',
        valueTo: f.valueTo !== undefined ? String(f.valueTo) : '',
      })),
      lockedFilters: (spec.lockedFilters ?? []).map((f) => ({
        field: f.field,
        operator: f.operator,
        value: Array.isArray(f.value) ? f.value.join(', ') : f.value !== undefined ? String(f.value) : '',
        valueTo: f.valueTo !== undefined ? String(f.valueTo) : '',
      })),
      sort: spec.sort ?? [],
      columns: spec.columns ?? [],
      fieldFormats: Object.entries(spec.fieldFormats ?? {}).map(([field, format]) => ({ field, format })),
      contextBindings: spec.contextBindings ?? [],
      pageSize: spec.pageSize ?? 20,
      showHistogram: spec.chart?.showHistogram !== false,
      allowInteractiveControls: spec.allowInteractiveControls !== false,
      allowExport: spec.allowExport !== false,
      bucketType: spec.chart?.bucketType ?? 'date_histogram',
      bucketField: spec.chart?.bucketField,
      calendarInterval: spec.chart?.calendarInterval ?? 'auto',
      topN: spec.chart?.topN ?? 10,
      metricType: spec.chart?.metricType ?? 'count',
      metricField: spec.chart?.metricField,
      metricLabel: spec.chart?.metricLabel,
      splitSeriesField: spec.chart?.splitSeriesField,
      stackMode: spec.chart?.stackMode ?? 'none',
      comparePreviousPeriod: spec.chart?.comparePreviousPeriod === true,
    });
    setStudioOpen(true);
  };

  const handleRunStudioPreview = async (overrides?: ReportRuntimeOverrides) => {
    const values = reportForm.getFieldsValue(true) as ReportEditorFormValues;
    if (values.dataViewId === undefined || values.dataViewId === null) {
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const spec = formValuesToSpec(values);
      if (!overrides) {
        setStudioPreviewSpec(spec);
      }
      const res = await executeReportPreview(api, values.dataViewId, spec, overrides);
      setPreviewResult(res.result);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSaveReport = async () => {
    try {
      const values = await reportForm.validateFields();
      setSavingReport(true);
      const spec = formValuesToSpec(values);
      await persistReport(api, {
        ...(editingReport ? { id: editingReport.id } : {}),
        title: values.title,
        description: values.description || null,
        dataViewId: values.dataViewId,
        published: values.published !== false,
        allowedRoles: values.allowedRoles ?? [],
        spec,
      });
      message.success(t('Saved successfully'));
      setStudioOpen(false);
      await loadAll();
    } catch (err) {
      if (err instanceof Error && 'message' in err) {
        message.error(err.message);
      }
    } finally {
      setSavingReport(false);
    }
  };

  const reportColumns: TableColumnsType<EsReportRecord> = [
    {
      title: t('Title'),
      dataIndex: 'title',
      key: 'title',
      render: (val: string, row) => (
        <Space direction="vertical" size={0}>
          <Text strong>{val}</Text>
          {row.description && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.description}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: t('Visualization'),
      dataIndex: 'visualization',
      key: 'visualization',
      width: 140,
      render: (val: string) => <Tag color="blue">{String(val).toUpperCase()}</Tag>,
    },
    {
      title: t('Data View'),
      key: 'dataView',
      render: (_: unknown, row) =>
        row.dataView ? `${row.dataView.title} (${row.dataView.indexPattern})` : String(row.dataViewId),
    },
    {
      title: t('Allowed Roles'),
      key: 'allowedRoles',
      width: 180,
      render: (_: unknown, row) =>
        row.allowedRoles && row.allowedRoles.length > 0 ? (
          <Space wrap size={[4, 4]}>
            {row.allowedRoles.map((r) => (
              <Tag key={r}>{r}</Tag>
            ))}
          </Space>
        ) : (
          <Text type="secondary">{t('All roles')}</Text>
        ),
    },
    {
      title: t('Published'),
      dataIndex: 'published',
      key: 'published',
      width: 120,
      render: (pub: boolean) => <Tag color={pub ? 'success' : 'default'}>{pub ? t('Published') : t('Draft')}</Tag>,
    },
    {
      title: '',
      key: 'actions',
      width: 180,
      render: (_: unknown, row) => (
        <Space>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEditReportStudio(row)}>
            {t('Edit')}
          </Button>
          <Popconfirm
            title={t('Confirm delete?')}
            onConfirm={async () => {
              await removeReport(api, row.id);
              message.success(t('Deleted successfully'));
              await loadAll();
            }}
          >
            <Button size="small" danger icon={<DeleteOutlined />}>
              {t('Delete')}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const dataViewColumns: TableColumnsType<EsDataViewRecord> = [
    { title: t('Title'), dataIndex: 'title', key: 'title' },
    { title: t('Data Source (Elasticsearch)'), dataIndex: 'dataSourceKey', key: 'dataSourceKey' },
    {
      title: t('Index Pattern'),
      dataIndex: 'indexPattern',
      key: 'indexPattern',
      render: (val: string) => <Tag>{val}</Tag>,
    },
    { title: t('Time Field'), dataIndex: 'timeField', key: 'timeField', render: (v?: string | null) => v || '—' },
    {
      title: t('Allowed Roles'),
      key: 'allowedRoles',
      width: 180,
      render: (_: unknown, row) =>
        row.allowedRoles && row.allowedRoles.length > 0 ? (
          <Space wrap size={[4, 4]}>
            {row.allowedRoles.map((r) => (
              <Tag key={r}>{r}</Tag>
            ))}
          </Space>
        ) : (
          <Text type="secondary">{t('All roles')}</Text>
        ),
    },
    {
      title: t('Fields'),
      key: 'fieldCount',
      width: 110,
      render: (_: unknown, row) => row.cachedFields?.length ?? 0,
    },
    {
      title: '',
      key: 'actions',
      width: 260,
      render: (_: unknown, row) => (
        <Space>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={async () => {
              await fetchDataViewFields(api, row.id, true);
              message.success(t('Saved successfully'));
              await loadAll();
            }}
          >
            {t('Refresh Fields')}
          </Button>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEditDataViewModal(row)}>
            {t('Edit')}
          </Button>
          <Popconfirm
            title={t('Confirm delete?')}
            onConfirm={async () => {
              await removeDataView(api, row.id);
              message.success(t('Deleted successfully'));
              await loadAll();
            }}
          >
            <Button size="small" danger icon={<DeleteOutlined />} aria-label={t('Delete')} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Card variant="borderless">
      <Tabs
        items={[
          {
            key: 'reports',
            label: t('Reports'),
            children: (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
                  <Space>
                    <Button type="primary" icon={<PlusOutlined />} onClick={openNewReportStudio}>
                      {t('New Report')}
                    </Button>
                    <Button icon={<ReloadOutlined />} onClick={loadAll}>
                      {t('Refresh')}
                    </Button>
                  </Space>
                </div>
                <Table<EsReportRecord>
                  rowKey="id"
                  scroll={{ x: 'max-content' }}
                  loading={loadingList}
                  columns={reportColumns}
                  dataSource={reports}
                />
              </div>
            ),
          },
          {
            key: 'dataViews',
            label: t('Data Views'),
            children: (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
                  <Space>
                    <Button type="primary" icon={<PlusOutlined />} onClick={openNewDataViewModal}>
                      {t('New Data View')}
                    </Button>
                    <Button icon={<ReloadOutlined />} onClick={loadAll}>
                      {t('Refresh')}
                    </Button>
                  </Space>
                </div>
                <Table<EsDataViewRecord>
                  rowKey="id"
                  scroll={{ x: 'max-content' }}
                  loading={loadingList}
                  columns={dataViewColumns}
                  dataSource={dataViews}
                />
              </div>
            ),
          },
          {
            key: 'mcp',
            label: t('MCP & AI Employee'),
            children: (
              <Space direction="vertical" size={16} style={{ width: '100%' }}>
                <Alert
                  type="info"
                  showIcon
                  message={t('AI Employee Usage')}
                  description={t(
                    'This plugin automatically registers the elastic-report MCP server (with user context) and AI Employee tools so AI agents can inspect fields, preview Elasticsearch queries, and publish Saved Reports ready to select in blocks.',
                  )}
                />
                {mcpInfo && (
                  <Descriptions bordered column={1} size="small">
                    <Descriptions.Item label={t('MCP Server Name')}>
                      <Tag color="purple">{mcpInfo.serverName}</Tag>
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Dedicated MCP Endpoint')}>
                      <Space>
                        <code>{mcpInfo.endpointPath}</code>
                        <Button
                          size="small"
                          icon={<CopyOutlined />}
                          onClick={() => {
                            navigator.clipboard?.writeText(window.location.origin + mcpInfo.endpointPath);
                            message.success(t('Copied to clipboard'));
                          }}
                        >
                          {t('Copy')}
                        </Button>
                      </Space>
                    </Descriptions.Item>
                  </Descriptions>
                )}
                <Card size="small" title={t('Exposed MCP Tools')}>
                  <Table
                    size="small"
                    rowKey="name"
                    pagination={false}
                    dataSource={mcpInfo?.tools ?? []}
                    columns={[
                      {
                        title: 'Tool',
                        dataIndex: 'name',
                        key: 'name',
                        width: 220,
                        render: (v: string) => <code>{v}</code>,
                      },
                      { title: t('Description'), dataIndex: 'description', key: 'description' },
                    ]}
                  />
                </Card>
              </Space>
            ),
          },
        ]}
      />

      {/* Data View Modal */}
      <Modal
        title={editingDataView ? t('Edit Data View') : t('New Data View')}
        open={dvModalOpen}
        confirmLoading={dvSaving}
        onCancel={() => setDvModalOpen(false)}
        onOk={handleSaveDataView}
        width={600}
        style={{ maxWidth: 'calc(100vw - 32px)' }}
        centered
      >
        <Form form={dvForm} layout="vertical">
          <Form.Item name="title" label={t('Title')} rules={[{ required: true }]}>
            <Input placeholder="Application Logs" />
          </Form.Item>
          <Form.Item
            name="dataSourceKey"
            label={t('Data Source (Elasticsearch)')}
            rules={[{ required: true }]}
            extra={t(
              'Configure Elasticsearch 8.x TLS, CA Fingerprint, API Key, or Bearer Token in Data Source Manager',
            )}
          >
            <Select
              onChange={() => setConnHealth(null)}
              options={connections.map((c) => {
                const badgeParts = [
                  c.endpointMode === 'cloud' ? 'Cloud' : 'Nodes',
                  c.authMode && c.authMode !== 'none' ? c.authMode : undefined,
                  c.tlsMode === 'caFingerprint'
                    ? 'CA-FP'
                    : c.tlsMode === 'caCert'
                      ? 'CA-PEM'
                      : c.tlsMode === 'skip'
                        ? 'No-TLS-Verify'
                        : undefined,
                ].filter(Boolean);
                return {
                  label: `${c.displayName} (${c.key})${badgeParts.length ? ` · [${badgeParts.join(' / ')}]` : ''}`,
                  value: c.key,
                };
              })}
            />
          </Form.Item>
          <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Button size="small" loading={testingConn} onClick={handleTestDvConnection}>
              {t('Test Connection')}
            </Button>
            {connHealth?.ok && (
              <Tag color="success">
                {t('Connection verified')}
                {connHealth.clusterName ? `: ${connHealth.clusterName}` : ''}
                {connHealth.version ? ` (v${connHealth.version})` : ''}
                {connHealth.limitedPrivileges ? ` · ${t('Index-scoped role')}` : ''}
              </Tag>
            )}
          </div>
          <Form.Item name="indexPattern" label={t('Index Pattern')} rules={[{ required: true }]}>
            <Space.Compact style={{ width: '100%' }}>
              <Input placeholder="logs-*" />
              <Button loading={loadingIndices} icon={<EyeOutlined />} onClick={handleBrowseIndices}>
                {t('Browse Indices')}
              </Button>
            </Space.Compact>
          </Form.Item>
          {matchedIndices.length > 0 && (
            <Paragraph style={{ fontSize: 12 }}>
              <Text strong>{t('Matching Indices')}: </Text>
              {matchedIndices.slice(0, 20).map((idx) => (
                <Tag key={idx} style={{ marginBottom: 4 }}>
                  {idx}
                </Tag>
              ))}
            </Paragraph>
          )}
          <Form.Item name="timeField" label={t('Time Field')}>
            <Input placeholder="@timestamp" />
          </Form.Item>
          <Form.Item name="allowedRoles" label={t('Allowed Roles')}>
            <Select
              mode="tags"
              allowClear
              placeholder={t('Leave empty to allow all authenticated users')}
              options={roleOptions}
            />
          </Form.Item>
          <Form.Item name="description" label={t('Description')}>
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Report Studio Drawer */}
      <Drawer
        title={editingReport ? t('Edit Report') : t('New Report')}
        open={studioOpen}
        onClose={() => setStudioOpen(false)}
        width="min(1080px, 96vw)"
        extra={
          <Space>
            <Button icon={<PlayCircleOutlined />} loading={previewLoading} onClick={() => handleRunStudioPreview()}>
              {t('Run Preview')}
            </Button>
            <Button type="primary" loading={savingReport} onClick={handleSaveReport}>
              {t('Save')}
            </Button>
          </Space>
        }
      >
        <Form form={reportForm} layout="vertical">
          <Row gutter={16}>
            <Col xs={24} md={10}>
              <Form.Item name="title" label={t('Title')} rules={[{ required: true }]}>
                <Input placeholder="HTTP 5xx Error Logs" />
              </Form.Item>
            </Col>
            <Col xs={24} md={7}>
              <Form.Item name="dataViewId" label={t('Data View')} rules={[{ required: true }]}>
                <Select
                  options={dataViews.map((dv) => ({
                    label: `${dv.title} (${dv.indexPattern})`,
                    value: dv.id,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={7}>
              <Form.Item name="visualization" label={t('Visualization')} rules={[{ required: true }]}>
                <Select
                  options={[
                    { label: t('Table (Discover)'), value: 'table' },
                    { label: t('Bar Chart'), value: 'bar' },
                    { label: t('Line Chart'), value: 'line' },
                    { label: t('Area Chart'), value: 'area' },
                    { label: t('Pie Chart'), value: 'pie' },
                    { label: t('Metric KPI'), value: 'metric' },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col xs={24} md={10}>
              <Form.Item name="query" label={t('KQL / Search Query')}>
                <ElasticKqlInput
                  placeholder={t('Search KQL, e.g. status >= 500 AND service: "api"')}
                  fields={studioFields}
                  sampleRows={previewResult?.rows}
                  style={{ width: '100%' }}
                  onInspectTopValues={
                    watchedDataViewId !== undefined && watchedDataViewId !== null
                      ? (field) =>
                          fetchFieldTopValues(api, {
                            dataViewId: watchedDataViewId,
                            field,
                            size: 12,
                          })
                      : undefined
                  }
                  onSubmit={() => {
                    handleRunStudioPreview();
                  }}
                />
              </Form.Item>
            </Col>
            <Col xs={12} md={5}>
              <Form.Item name="timePreset" label={t('Time Field')}>
                <Select
                  options={[
                    { label: t('Last 15 minutes'), value: 'last_15m' },
                    { label: t('Last 1 hour'), value: 'last_1h' },
                    { label: t('Last 24 hours'), value: 'last_24h' },
                    { label: t('Last 7 days'), value: 'last_7d' },
                    { label: t('Last 30 days'), value: 'last_30d' },
                    { label: t('Last 90 days'), value: 'last_90d' },
                    { label: t('All time'), value: 'all' },
                    { label: t('Custom range'), value: 'custom' },
                  ]}
                />
              </Form.Item>
            </Col>
            <Col xs={12} md={6}>
              <Form.Item name="allowedRoles" label={t('Allowed Roles')}>
                <Select
                  mode="tags"
                  allowClear
                  placeholder={t('Leave empty to allow all authenticated users')}
                  options={roleOptions}
                />
              </Form.Item>
            </Col>
            <Col xs={12} md={3}>
              <Form.Item name="published" label={t('Published')} valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
          </Row>

          {watchedTimePreset === 'custom' && (
            <Row gutter={16}>
              <Col xs={12} md={6}>
                <Form.Item name="timeFrom" label={t('From')}>
                  <Input placeholder="2026-11-29T00:00:00Z / now-24h" />
                </Form.Item>
              </Col>
              <Col xs={12} md={6}>
                <Form.Item name="timeTo" label={t('To')}>
                  <Input placeholder="2026-11-30T00:00:00Z / now" />
                </Form.Item>
              </Col>
            </Row>
          )}

          {/* Mandatory Server-Enforced Locked Filters Builder */}
          <Card size="small" title={t('Locked Security Filters (Server-enforced)')} style={{ marginBottom: 12 }}>
            <Form.List name="lockedFilters">
              {(lockedList, { add, remove }) => (
                <Space direction="vertical" style={{ width: '100%' }}>
                  {lockedList.map(({ key, name }) => (
                    <Space key={key} wrap align="baseline">
                      <Form.Item name={[name, 'field']} style={{ marginBottom: 0, minWidth: 190 }}>
                        <Select
                          showSearch
                          placeholder={t('Field')}
                          options={studioFields.map((f) => ({ label: `${f.name} (${f.type})`, value: f.name }))}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'operator']} style={{ marginBottom: 0, minWidth: 160 }}>
                        <Select options={FILTER_OPERATOR_ITEMS} />
                      </Form.Item>
                      <Form.Item name={[name, 'value']} style={{ marginBottom: 0 }}>
                        <Input placeholder={t('Value')} />
                      </Form.Item>
                      <Form.Item name={[name, 'valueTo']} style={{ marginBottom: 0 }}>
                        <Input placeholder={t('To Value')} style={{ width: 120 }} />
                      </Form.Item>
                      <Button size="small" danger icon={<DeleteOutlined />} onClick={() => remove(name)} />
                    </Space>
                  ))}
                  <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => add({ operator: 'eq' })}>
                    {t('Add Locked Filter')}
                  </Button>
                </Space>
              )}
            </Form.List>
          </Card>

          {/* Structured Filters Builder */}
          <Card size="small" title={t('Add Filter')} style={{ marginBottom: 12 }}>
            <Form.List name="filters">
              {(fieldsList, { add, remove }) => (
                <Space direction="vertical" style={{ width: '100%' }}>
                  {fieldsList.map(({ key, name }) => (
                    <Space key={key} wrap align="baseline">
                      <Form.Item name={[name, 'field']} style={{ marginBottom: 0, minWidth: 190 }}>
                        <Select
                          showSearch
                          placeholder={t('Field')}
                          options={studioFields.map((f) => ({ label: `${f.name} (${f.type})`, value: f.name }))}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'operator']} style={{ marginBottom: 0, minWidth: 160 }}>
                        <Select options={FILTER_OPERATOR_ITEMS} />
                      </Form.Item>
                      <Form.Item name={[name, 'value']} style={{ marginBottom: 0 }}>
                        <Input placeholder={t('Value')} />
                      </Form.Item>
                      <Form.Item name={[name, 'valueTo']} style={{ marginBottom: 0 }}>
                        <Input placeholder={t('To Value')} style={{ width: 120 }} />
                      </Form.Item>
                      <Button size="small" danger icon={<DeleteOutlined />} onClick={() => remove(name)} />
                    </Space>
                  ))}
                  <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => add({ operator: 'eq' })}>
                    {t('Add Filter')}
                  </Button>
                </Space>
              )}
            </Form.List>
          </Card>

          {watchedVisualization === 'table' ? (
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item name="columns" label={t('Columns')}>
                  <Select
                    mode="multiple"
                    allowClear
                    placeholder={t('Auto-detect columns from documents')}
                    options={studioFields.filter((f) => !f.isSubfield).map((f) => ({ label: f.name, value: f.name }))}
                  />
                </Form.Item>
                <Card size="small" title={t('Sort')} style={{ marginBottom: 12 }}>
                  <Form.List name="sort">
                    {(sortList, { add, remove }) => (
                      <Space direction="vertical" style={{ width: '100%' }}>
                        {sortList.map(({ key, name }) => (
                          <Space key={key} align="baseline">
                            <Form.Item name={[name, 'field']} style={{ marginBottom: 0, minWidth: 200 }}>
                              <Select
                                showSearch
                                placeholder={t('Field')}
                                options={aggregatableStudioFields.map((f) => ({
                                  label: f.keywordSubfield ? `${f.name} (${f.keywordSubfield})` : f.name,
                                  value: f.keywordSubfield || f.name,
                                }))}
                              />
                            </Form.Item>
                            <Form.Item name={[name, 'order']} style={{ marginBottom: 0, minWidth: 130 }}>
                              <Select
                                options={[
                                  { label: t('Descending'), value: 'desc' },
                                  { label: t('Ascending'), value: 'asc' },
                                ]}
                              />
                            </Form.Item>
                            <Button size="small" danger icon={<DeleteOutlined />} onClick={() => remove(name)} />
                          </Space>
                        ))}
                        <Button
                          size="small"
                          type="dashed"
                          icon={<PlusOutlined />}
                          onClick={() => add({ order: 'desc' })}
                        >
                          {t('Add Sort')}
                        </Button>
                      </Space>
                    )}
                  </Form.List>
                </Card>
              </Col>
              <Col xs={24} md={12}>
                <Row gutter={12}>
                  <Col span={6}>
                    <Form.Item name="pageSize" label={t('Page Size')}>
                      <InputNumber min={5} max={200} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col span={6}>
                    <Form.Item
                      name="showHistogram"
                      label={t('Show time histogram above table')}
                      valuePropName="checked"
                    >
                      <Switch />
                    </Form.Item>
                  </Col>
                  <Col span={6}>
                    <Form.Item
                      name="allowInteractiveControls"
                      label={t('Allow interactive search/filter on block')}
                      valuePropName="checked"
                    >
                      <Switch />
                    </Form.Item>
                  </Col>
                  <Col span={6}>
                    <Form.Item name="allowExport" label={t('Allow data export on block')} valuePropName="checked">
                      <Switch />
                    </Form.Item>
                  </Col>
                </Row>
                <Card size="small" title={t('Field Formats')} style={{ marginBottom: 12 }}>
                  <Form.List name="fieldFormats">
                    {(fmtList, { add, remove }) => (
                      <Space direction="vertical" style={{ width: '100%' }}>
                        {fmtList.map(({ key, name }) => (
                          <Space key={key} align="baseline">
                            <Form.Item name={[name, 'field']} style={{ marginBottom: 0, minWidth: 170 }}>
                              <Select
                                showSearch
                                placeholder={t('Field')}
                                options={studioFields
                                  .filter((f) => !f.isSubfield)
                                  .map((f) => ({ label: f.name, value: f.name }))}
                              />
                            </Form.Item>
                            <Form.Item name={[name, 'format']} style={{ marginBottom: 0, minWidth: 160 }}>
                              <Select
                                options={[
                                  { label: t('Duration (ms)'), value: 'duration_ms' },
                                  { label: t('Bytes'), value: 'bytes' },
                                  { label: t('Percent (%)'), value: 'percent' },
                                  { label: t('Number'), value: 'number' },
                                  { label: t('Status Badge'), value: 'status_badge' },
                                  { label: t('URL Link'), value: 'url' },
                                ]}
                              />
                            </Form.Item>
                            <Button size="small" danger icon={<DeleteOutlined />} onClick={() => remove(name)} />
                          </Space>
                        ))}
                        <Button
                          size="small"
                          type="dashed"
                          icon={<PlusOutlined />}
                          onClick={() => add({ format: 'status_badge' })}
                        >
                          {t('Add Field Format')}
                        </Button>
                      </Space>
                    )}
                  </Form.List>
                </Card>
                <Form.Item name="description" label={t('Description')}>
                  <Input.TextArea rows={2} />
                </Form.Item>
              </Col>
            </Row>
          ) : (
            <Card size="small" style={{ marginBottom: 12 }}>
              <Row gutter={16}>
                {watchedVisualization !== 'metric' && (
                  <>
                    <Col xs={12} md={6}>
                      <Form.Item name="bucketType" label={t('Bucket Type')}>
                        <Select
                          options={[
                            { label: t('Date Histogram'), value: 'date_histogram' },
                            { label: t('Top Terms'), value: 'terms' },
                          ]}
                        />
                      </Form.Item>
                    </Col>
                    <Col xs={12} md={6}>
                      <Form.Item name="bucketField" label={t('Bucket Field')}>
                        <Select
                          showSearch
                          allowClear
                          options={aggregatableStudioFields.map((f) => ({
                            label: f.keywordSubfield ? `${f.name} → ${f.keywordSubfield}` : f.name,
                            value: f.keywordSubfield || f.name,
                          }))}
                        />
                      </Form.Item>
                    </Col>
                    {watchedBucketType === 'date_histogram' ? (
                      <Col xs={12} md={4}>
                        <Form.Item name="calendarInterval" label={t('Interval')}>
                          <Select
                            options={[
                              { label: 'Auto', value: 'auto' },
                              { label: '1m', value: '1m' },
                              { label: '5m', value: '5m' },
                              { label: '15m', value: '15m' },
                              { label: '1h', value: '1h' },
                              { label: '1d', value: '1d' },
                              { label: '1w', value: '1w' },
                              { label: '1M', value: '1M' },
                            ]}
                          />
                        </Form.Item>
                      </Col>
                    ) : (
                      <Col xs={12} md={4}>
                        <Form.Item name="topN" label={t('Top N')}>
                          <InputNumber min={1} max={50} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                    )}
                    {watchedVisualization !== 'pie' && (
                      <>
                        <Col xs={12} md={4}>
                          <Form.Item name="splitSeriesField" label={t('Split Series Field')}>
                            <Select
                              showSearch
                              allowClear
                              options={aggregatableStudioFields.map((f) => ({
                                label: f.keywordSubfield ? `${f.name} → ${f.keywordSubfield}` : f.name,
                                value: f.keywordSubfield || f.name,
                              }))}
                            />
                          </Form.Item>
                        </Col>
                        <Col xs={12} md={4}>
                          <Form.Item name="stackMode" label={t('Stack Mode')}>
                            <Select
                              options={[
                                { label: t('Grouped'), value: 'none' },
                                { label: t('Stacked'), value: 'stacked' },
                                { label: t('100% Stacked'), value: 'percent' },
                              ]}
                            />
                          </Form.Item>
                        </Col>
                      </>
                    )}
                  </>
                )}
                <Col xs={12} md={4}>
                  <Form.Item name="metricType" label={t('Metric')}>
                    <Select
                      options={[
                        { label: 'Count', value: 'count' },
                        { label: 'Sum', value: 'sum' },
                        { label: 'Average', value: 'avg' },
                        { label: 'Min', value: 'min' },
                        { label: 'Max', value: 'max' },
                        { label: 'P50 (Median)', value: 'p50' },
                        { label: 'P95', value: 'p95' },
                        { label: 'P99', value: 'p99' },
                        { label: 'Unique (Cardinality)', value: 'cardinality' },
                      ]}
                    />
                  </Form.Item>
                </Col>
                {watchedMetricType !== 'count' && (
                  <Col xs={12} md={4}>
                    <Form.Item name="metricField" label={t('Metric Field')}>
                      <Select
                        showSearch
                        options={(watchedMetricType === 'cardinality'
                          ? aggregatableStudioFields
                          : numericStudioFields.length > 0
                            ? numericStudioFields
                            : aggregatableStudioFields
                        ).map((f) => ({
                          label: f.name,
                          value: f.keywordSubfield || f.name,
                        }))}
                      />
                    </Form.Item>
                  </Col>
                )}
                <Col xs={12} md={6}>
                  <Form.Item name="metricLabel" label={t('Metric Label')}>
                    <Input placeholder="Requests / Latency (ms)" />
                  </Form.Item>
                </Col>
                {watchedVisualization === 'metric' && (
                  <Col xs={12} md={5}>
                    <Form.Item
                      name="comparePreviousPeriod"
                      label={t('Compare previous period')}
                      valuePropName="checked"
                    >
                      <Switch />
                    </Form.Item>
                  </Col>
                )}
                <Col xs={12} md={5}>
                  <Form.Item
                    name="allowInteractiveControls"
                    label={t('Allow interactive search/filter on block')}
                    valuePropName="checked"
                  >
                    <Switch />
                  </Form.Item>
                </Col>
              </Row>
            </Card>
          )}

          <Card size="small" title={t('Record Context Bindings')} style={{ marginBottom: 12 }}>
            <Form.List name="contextBindings">
              {(ctxList, { add, remove }) => (
                <Space direction="vertical" style={{ width: '100%' }}>
                  {ctxList.map(({ key, name }) => (
                    <Space key={key} wrap align="baseline">
                      <Form.Item name={[name, 'esField']} style={{ marginBottom: 0, minWidth: 200 }}>
                        <Select
                          showSearch
                          placeholder={t('Field')}
                          options={studioFields.map((f) => ({ label: `${f.name} (${f.type})`, value: f.name }))}
                        />
                      </Form.Item>
                      <Form.Item name={[name, 'recordFieldPath']} style={{ marginBottom: 0, minWidth: 220 }}>
                        <Input placeholder={t('Record Field Path')} />
                      </Form.Item>
                      <Button size="small" danger icon={<DeleteOutlined />} onClick={() => remove(name)} />
                    </Space>
                  ))}
                  <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => add()}>
                    {t('Add Context Binding')}
                  </Button>
                </Space>
              )}
            </Form.List>
          </Card>
        </Form>

        <Divider orientation="left">{t('Preview')}</Divider>
        <ElasticReportRenderer
          title={reportForm.getFieldValue('title') || t('Preview')}
          spec={studioPreviewSpec}
          dataView={selectedDataView}
          fields={studioFields}
          result={previewResult}
          loading={previewLoading}
          error={previewError}
          showToolbar={true}
          onExecute={(overrides) => {
            handleRunStudioPreview(overrides);
          }}
          onInspectTopValues={
            watchedDataViewId !== undefined && watchedDataViewId !== null
              ? (field, overrides) =>
                  fetchFieldTopValues(api, {
                    dataViewId: watchedDataViewId,
                    field,
                    size: 8,
                    overrides,
                  })
              : undefined
          }
        />
      </Drawer>
    </Card>
  );
};

export default ElasticReportManager;
