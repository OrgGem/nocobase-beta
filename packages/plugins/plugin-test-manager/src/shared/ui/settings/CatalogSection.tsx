/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  ApartmentOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Badge,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  TEST_CASES_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_RESOURCE,
  TEST_SUITES_COLLECTION,
} from '../../constants';
import { useTestManagerRuntime } from '../../runtime-context';
import type { TestCaseRecord, TestDatasetRecord, TestSuiteRecord, TestTenantRecord } from '../../types';
import { RunPreviewModal, type RunScope } from '../RunPreviewModal';
import { JsonTextArea, WorkflowBadge, jsonRule, useWorkflowByKey } from '../common';
import {
  IDENTIFIER_PATTERN,
  errorText,
  formatDateTime,
  formatJson,
  parseJsonText,
  testSettingsHref,
  unwrapBody,
  type IntegrationsMetaPayload,
} from '../utils';

type CatalogCollection = typeof TEST_SUITES_COLLECTION | typeof TEST_CASES_COLLECTION | typeof TEST_DATASETS_COLLECTION;

const SEED_EXAMPLE = [{ table: 'orders', truncateFirst: true, rows: [{ code: 'ORD-01', total: 150 }] }];
const INPUT_EXAMPLE = { code: 'ORD-01' };
const OUTPUT_EXAMPLE = { ok: true };
const DB_STATE_EXAMPLE = [{ table: 'orders', orderBy: 'code', expectedRows: [{ code: 'ORD-01', total: 150 }] }];
const DIFF_RULES_DEFAULT = { ignoreFields: ['id', 'createdAt', 'updatedAt'], numericTolerance: 0 };

const METHOD_COLORS: Record<string, string> = {
  GET: 'green',
  POST: 'blue',
  PUT: 'orange',
  PATCH: 'gold',
  DELETE: 'red',
};

export interface CatalogSectionProps {
  tenant: TestTenantRecord;
  integrations: IntegrationsMetaPayload;
  /** Fired after the catalog changes, so parents can refresh counts. */
  onChanged?: () => void;
}

interface EditorState<T> {
  open: boolean;
  record: T | null;
  /** True when the record is a copy to be created as new. */
  duplicate?: boolean;
}

export const CatalogSection: React.FC<CatalogSectionProps> = ({ tenant, integrations, onChanged }) => {
  const { api, t, app } = useTestManagerRuntime();
  const tenantId = tenant.id;
  const workflowByKey = useWorkflowByKey(integrations.runnerWorkflows);

  const [suites, setSuites] = useState<TestSuiteRecord[]>([]);
  const [datasets, setDatasets] = useState<TestDatasetRecord[]>([]);
  const [cases, setCases] = useState<TestCaseRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('cases');
  const [search, setSearch] = useState('');
  const [suiteFilter, setSuiteFilter] = useState<number | undefined>(undefined);
  const [scope, setScope] = useState<RunScope | null>(null);
  const [queuedRunId, setQueuedRunId] = useState<number | null>(null);
  const [selectedCaseIds, setSelectedCaseIds] = useState<number[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const [suiteEditor, setSuiteEditor] = useState<EditorState<TestSuiteRecord>>({ open: false, record: null });
  const [datasetEditor, setDatasetEditor] = useState<EditorState<TestDatasetRecord>>({ open: false, record: null });
  const [caseEditor, setCaseEditor] = useState<EditorState<TestCaseRecord>>({ open: false, record: null });
  const [viewDataset, setViewDataset] = useState<TestDatasetRecord | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const listOf = <T,>(url: string, pageSize: number) =>
        api
          .request<{ data?: T[] }>({ url: `${url}:list`, method: 'get', params: { filter: { tenantId }, pageSize } })
          .then((resp) => unwrapBody<T[]>(resp) || []);
      const [s, d, c] = await Promise.all([
        listOf<TestSuiteRecord>(TEST_SUITES_COLLECTION, 200),
        listOf<TestDatasetRecord>(TEST_DATASETS_COLLECTION, 200),
        listOf<TestCaseRecord>(TEST_CASES_COLLECTION, 500),
      ]);
      setSuites(s);
      setDatasets(d);
      setCases(c.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id));
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setLoading(false);
    }
  }, [api, tenantId]);

  useEffect(() => {
    setSelectedCaseIds([]);
    setSuiteFilter(undefined);
    load().catch(() => undefined);
  }, [load]);

  const afterChange = async () => {
    await load();
    onChanged?.();
  };

  const saveRecord = async (collection: CatalogCollection, id: number | null, data: Record<string, unknown>) => {
    if (id) {
      await api.request({
        url: `${collection}:update`,
        method: 'post',
        params: { filterByTk: id, filter: { tenantId } },
        data: { ...data, tenantId },
      });
    } else {
      await api.request({ url: `${collection}:create`, method: 'post', data: { ...data, tenantId } });
    }
  };

  const destroyRecord = async (collection: CatalogCollection, id: number) => {
    try {
      await api.request({
        url: `${collection}:destroy`,
        method: 'post',
        params: { filterByTk: id, filter: { tenantId } },
      });
      message.success(t('Deleted'));
      await afterChange();
    } catch (error) {
      message.error(errorText(error));
    }
  };

  const toggleEnabled = async (collection: CatalogCollection, id: number, enabled: boolean) => {
    try {
      await saveRecord(collection, id, { enabled });
      await load();
    } catch (error) {
      message.error(errorText(error));
    }
  };

  const initSuiteWorkflow = async (suite: TestSuiteRecord) => {
    setBusy(`wf-${suite.id}`);
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:initRunnerWorkflow`,
        method: 'post',
        data: { tenantId, suiteId: suite.id },
      });
      message.success(t('Runner workflow initialized and linked'));
      await afterChange();
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const suiteById = useMemo(() => new Map(suites.map((s) => [s.id, s])), [suites]);
  const datasetById = useMemo(() => new Map(datasets.map((d) => [d.id, d])), [datasets]);
  const caseCountBySuite = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of cases) map.set(c.suiteId, (map.get(c.suiteId) ?? 0) + 1);
    return map;
  }, [cases]);
  const caseCountByDataset = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of cases) if (c.datasetId) map.set(c.datasetId, (map.get(c.datasetId) ?? 0) + 1);
    return map;
  }, [cases]);

  const filteredCases = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cases.filter((c) => {
      if (suiteFilter && c.suiteId !== suiteFilter) return false;
      if (!q) return true;
      return [c.code, c.title, c.endpointPath, c.playwrightGrep, ...(c.tags || [])]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [cases, search, suiteFilter]);

  const runnerModeLabel = (mode?: string | null) => {
    switch (mode) {
      case 'workflow_dispatch':
        return t('NocoBase Runner Workflow');
      case 'outbound_webhook':
        return t('Outbound Webhook');
      case 'playwright_portainer':
        return t('Portainer Test Stack');
      case 'webhook_ingest':
        return t('Passive Webhook Ingest');
      default:
        return mode || '-';
    }
  };

  const kindTag = (kind?: string) => (
    <Tag color={kind === 'e2e_ui' ? 'magenta' : kind === 'unit' ? 'cyan' : 'blue'}>
      {kind === 'e2e_ui' ? 'E2E UI' : kind === 'unit' ? 'Unit' : 'API'}
    </Tag>
  );

  // ---------- Cases ----------
  const caseColumns: ColumnsType<TestCaseRecord> = [
    {
      title: t('Case'),
      key: 'case',
      render: (_, c) => (
        <Space direction="vertical" size={0}>
          <Space size={4}>
            <Typography.Text code>{c.code}</Typography.Text>
            {c.autoDiscovered ? <Tag color="default">{t('Auto-discovered')}</Tag> : null}
          </Space>
          <Typography.Text type={c.enabled ? undefined : 'secondary'}>{c.title}</Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Suite'),
      dataIndex: 'suiteId',
      width: 200,
      render: (id: number) => {
        const s = suiteById.get(id);
        return s ? (
          <Space size={4}>
            {kindTag(s.kind)}
            <Typography.Text ellipsis style={{ maxWidth: 130 }}>
              {s.name}
            </Typography.Text>
          </Space>
        ) : (
          <Tag color="red">#{id}</Tag>
        );
      },
    },
    {
      title: t('Target'),
      key: 'spec',
      width: 240,
      render: (_, c) => (
        <Space size={4} wrap>
          {c.endpointPath ? (
            <Tag color={METHOD_COLORS[(c.httpMethod || 'POST').toUpperCase()]}>
              {(c.httpMethod || 'POST').toUpperCase()} {c.endpointPath}
            </Tag>
          ) : null}
          {c.playwrightGrep ? <Tag color="geekblue">{c.playwrightGrep}</Tag> : null}
          {!c.endpointPath && !c.playwrightGrep ? <Typography.Text type="secondary">-</Typography.Text> : null}
        </Space>
      ),
    },
    {
      title: t('Dataset'),
      dataIndex: 'datasetId',
      width: 160,
      render: (id?: number | null) => {
        if (!id) return <Typography.Text type="secondary">-</Typography.Text>;
        const d = datasetById.get(id);
        return d ? (
          <Typography.Link onClick={() => setViewDataset(d)}>{d.name}</Typography.Link>
        ) : (
          <Tag color="red">#{id}</Tag>
        );
      },
    },
    {
      title: t('Enabled'),
      dataIndex: 'enabled',
      width: 80,
      render: (enabled: boolean, c) => (
        <Switch
          size="small"
          checked={enabled}
          aria-label={t('Enabled')}
          onChange={(checked) => toggleEnabled(TEST_CASES_COLLECTION, c.id, checked)}
        />
      ),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 160,
      render: (_, c) => (
        <Space size={2}>
          <Tooltip title={t('Run this case')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Run this case')}
              icon={<PlayCircleOutlined />}
              disabled={!c.enabled || !suiteById.get(c.suiteId)?.enabled}
              onClick={() => setScope({ suiteId: c.suiteId, onlyCaseIds: [c.id] })}
            />
          </Tooltip>
          <Tooltip title={t('Edit')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Edit')}
              icon={<EditOutlined />}
              onClick={() => setCaseEditor({ open: true, record: c })}
            />
          </Tooltip>
          <Tooltip title={t('Duplicate')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Duplicate')}
              icon={<CopyOutlined />}
              onClick={() => setCaseEditor({ open: true, record: c, duplicate: true })}
            />
          </Tooltip>
          <Popconfirm
            title={t('Delete this case?')}
            description={t('Past run results are kept.')}
            onConfirm={() => destroyRecord(TEST_CASES_COLLECTION, c.id)}
          >
            <Button size="small" type="text" danger aria-label={t('Delete')} icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const renderCaseDetail = (c: TestCaseRecord) => {
    const d = c.datasetId ? datasetById.get(c.datasetId) : undefined;
    return (
      <Descriptions size="small" column={2} bordered>
        <Descriptions.Item label={t('Execution Connector')}>
          {c.runnerMode ? runnerModeLabel(c.runnerMode) : t('Inherit suite')}
        </Descriptions.Item>
        <Descriptions.Item label={t('Required Layers')}>
          {(c.requiredLayers || []).length > 0 ? (c.requiredLayers || []).map((l) => <Tag key={l}>{l}</Tag>) : '-'}
        </Descriptions.Item>
        <Descriptions.Item label={t('Tags')}>
          {(c.tags || []).length > 0 ? (c.tags || []).map((tag) => <Tag key={tag}>{tag}</Tag>) : '-'}
        </Descriptions.Item>
        <Descriptions.Item label={t('Updated At')}>{formatDateTime(c.updatedAt)}</Descriptions.Item>
        {d ? (
          <>
            <Descriptions.Item label={t('Input Payload')}>
              <pre style={{ margin: 0, fontSize: 12, maxHeight: 160, overflow: 'auto' }}>
                {formatJson(d.inputPayload) || '-'}
              </pre>
            </Descriptions.Item>
            <Descriptions.Item label={t('Expected Output')}>
              <pre style={{ margin: 0, fontSize: 12, maxHeight: 160, overflow: 'auto' }}>
                {formatJson(d.expectedOutput) || '-'}
              </pre>
            </Descriptions.Item>
          </>
        ) : null}
      </Descriptions>
    );
  };

  // ---------- Suites ----------
  const suiteColumns: ColumnsType<TestSuiteRecord> = [
    {
      title: t('Suite'),
      key: 'suite',
      render: (_, s) => (
        <Space direction="vertical" size={0}>
          <Space size={4}>
            <Typography.Text strong>{s.name}</Typography.Text>
            {kindTag(s.kind)}
          </Space>
          <Typography.Text type="secondary" code>
            {s.key}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Execution Connector'),
      key: 'connector',
      render: (_, s) => (
        <Space direction="vertical" size={2}>
          <Tag>{runnerModeLabel(s.runnerMode)}</Tag>
          {s.executionWorkflowKey ? (
            <WorkflowBadge workflowKey={s.executionWorkflowKey} workflowByKey={workflowByKey} t={t} />
          ) : null}
          {s.runnerWebhookUrl ? (
            <Typography.Text type="secondary" ellipsis style={{ maxWidth: 240 }}>
              {s.runnerWebhookUrl}
            </Typography.Text>
          ) : null}
          {!s.executionWorkflowKey && !s.runnerWebhookUrl ? (
            <Typography.Text type="secondary">{t('Inherit Tenant')}</Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Tags'),
      dataIndex: 'tags',
      width: 160,
      render: (tags?: string[]) => (tags || []).map((tag) => <Tag key={tag}>{tag}</Tag>),
    },
    {
      title: t('Cases'),
      key: 'cases',
      width: 80,
      render: (_, s) => (
        <Typography.Link
          onClick={() => {
            setSuiteFilter(s.id);
            setActiveTab('cases');
          }}
        >
          {caseCountBySuite.get(s.id) ?? 0}
        </Typography.Link>
      ),
    },
    {
      title: t('Enabled'),
      dataIndex: 'enabled',
      width: 80,
      render: (enabled: boolean, s) => (
        <Switch
          size="small"
          checked={enabled}
          aria-label={t('Enabled')}
          onChange={(checked) => toggleEnabled(TEST_SUITES_COLLECTION, s.id, checked)}
        />
      ),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 170,
      render: (_, s) => (
        <Space size={2}>
          <Tooltip title={t('Run suite')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Run suite')}
              icon={<PlayCircleOutlined />}
              disabled={!s.enabled || !caseCountBySuite.get(s.id)}
              onClick={() => setScope({ suiteId: s.id })}
            />
          </Tooltip>
          <Tooltip title={t('Init Runner Workflow')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Init Runner Workflow')}
              icon={<ApartmentOutlined />}
              loading={busy === `wf-${s.id}`}
              onClick={() => initSuiteWorkflow(s)}
            />
          </Tooltip>
          <Tooltip title={t('Edit')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Edit')}
              icon={<EditOutlined />}
              onClick={() => setSuiteEditor({ open: true, record: s })}
            />
          </Tooltip>
          <Popconfirm
            title={t('Delete this suite?')}
            description={
              caseCountBySuite.get(s.id)
                ? t('{{count}} case(s) in this suite will stop running.', { count: caseCountBySuite.get(s.id) })
                : undefined
            }
            onConfirm={() => destroyRecord(TEST_SUITES_COLLECTION, s.id)}
          >
            <Button size="small" type="text" danger aria-label={t('Delete')} icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  // ---------- Datasets ----------
  const datasetColumns: ColumnsType<TestDatasetRecord> = [
    {
      title: t('Dataset'),
      key: 'name',
      render: (_, d) => (
        <Space direction="vertical" size={0}>
          <Typography.Link strong onClick={() => setViewDataset(d)}>
            {d.name}
          </Typography.Link>
          {d.description ? <Typography.Text type="secondary">{d.description}</Typography.Text> : null}
        </Space>
      ),
    },
    {
      title: t('Seed Tables'),
      key: 'seed',
      width: 110,
      render: (_, d) => (Array.isArray(d.seedTables) ? d.seedTables.length : 0),
    },
    {
      title: t('DB Assertions'),
      key: 'dbAssert',
      width: 120,
      render: (_, d) => (Array.isArray(d.expectedDbState) ? d.expectedDbState.length : 0),
    },
    {
      title: t('Baseline'),
      key: 'baseline',
      width: 200,
      render: (_, d) => (
        <Space size={4} wrap>
          <Tag color="purple">v{d.baselineVersion || 1}</Tag>
          {d.lastApprovedAt ? (
            <Tooltip title={formatDateTime(d.lastApprovedAt)}>
              <Typography.Text type="secondary">{d.lastApprovedBy || '-'}</Typography.Text>
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
    { title: t('Used by'), key: 'used', width: 90, render: (_, d) => caseCountByDataset.get(d.id) ?? 0 },
    {
      title: t('Actions'),
      key: 'actions',
      width: 150,
      render: (_, d) => (
        <Space size={2}>
          <Tooltip title={t('View')}>
            <Button
              size="small"
              type="text"
              aria-label={t('View')}
              icon={<EyeOutlined />}
              onClick={() => setViewDataset(d)}
            />
          </Tooltip>
          <Tooltip title={t('Edit')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Edit')}
              icon={<EditOutlined />}
              onClick={() => setDatasetEditor({ open: true, record: d })}
            />
          </Tooltip>
          <Tooltip title={t('Duplicate')}>
            <Button
              size="small"
              type="text"
              aria-label={t('Duplicate')}
              icon={<CopyOutlined />}
              onClick={() => setDatasetEditor({ open: true, record: d, duplicate: true })}
            />
          </Tooltip>
          <Popconfirm
            title={t('Delete this dataset?')}
            description={
              caseCountByDataset.get(d.id)
                ? t('{{count}} case(s) use this dataset.', { count: caseCountByDataset.get(d.id) })
                : undefined
            }
            onConfirm={() => destroyRecord(TEST_DATASETS_COLLECTION, d.id)}
          >
            <Button size="small" type="text" danger aria-label={t('Delete')} icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const noSuites = suites.length === 0;

  const casesTab = (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {noSuites && !loading ? (
        <Alert
          type="info"
          showIcon
          message={t('Create a suite first')}
          description={t('Cases belong to a suite, which decides how they are executed.')}
          action={
            <Button type="primary" size="small" onClick={() => setSuiteEditor({ open: true, record: null })}>
              {t('Add Suite')}
            </Button>
          }
        />
      ) : null}
      <Flex justify="space-between" wrap="wrap" gap={8}>
        <Space wrap>
          <Input.Search
            allowClear
            aria-label={t('Search cases')}
            placeholder={t('Search code, title, endpoint or tag')}
            style={{ width: 280 }}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            allowClear
            aria-label={t('Filter by suite')}
            placeholder={t('All suites')}
            style={{ minWidth: 200 }}
            value={suiteFilter}
            onChange={(v) => {
              setSelectedCaseIds([]);
              setSuiteFilter(v);
            }}
            options={suites.map((s) => ({ label: s.name, value: s.id }))}
          />
        </Space>
        <Space wrap>
          {selectedCaseIds.length > 0 ? (
            <Button icon={<PlayCircleOutlined />} onClick={() => setScope({ onlyCaseIds: selectedCaseIds })}>
              {t('Run {{count}} selected', { count: selectedCaseIds.length })}
            </Button>
          ) : null}
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={noSuites}
            onClick={() => setCaseEditor({ open: true, record: null })}
          >
            {t('Add Case')}
          </Button>
        </Space>
      </Flex>
      <Table<TestCaseRecord>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={filteredCases}
        columns={caseColumns}
        pagination={{ pageSize: 20, size: 'small', hideOnSinglePage: true }}
        rowSelection={{
          selectedRowKeys: selectedCaseIds,
          onChange: (keys) => setSelectedCaseIds(keys.map(Number)),
          getCheckboxProps: (c) => ({
            disabled: !c.enabled || !suiteById.get(c.suiteId)?.enabled,
            'aria-label': c.code,
          }),
        }}
        expandable={{ expandedRowRender: renderCaseDetail }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={search || suiteFilter ? t('No cases match the filter') : t('No test cases yet')}
            />
          ),
        }}
      />
    </Space>
  );

  const suitesTab = (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Flex justify="flex-end">
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setSuiteEditor({ open: true, record: null })}>
          {t('Add Suite')}
        </Button>
      </Flex>
      <Table<TestSuiteRecord>
        rowKey="id"
        size="small"
        loading={loading}
        pagination={false}
        dataSource={suites}
        columns={suiteColumns}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No test suites yet')} /> }}
      />
    </Space>
  );

  const datasetsTab = (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
        <Typography.Text type="secondary">
          {t('Datasets hold seed data and the expected output / database state that results are compared against.')}
        </Typography.Text>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setDatasetEditor({ open: true, record: null })}>
          {t('Add Dataset')}
        </Button>
      </Flex>
      <Table<TestDatasetRecord>
        rowKey="id"
        size="small"
        loading={loading}
        pagination={false}
        dataSource={datasets}
        columns={datasetColumns}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No datasets yet')} /> }}
      />
    </Space>
  );

  const tabLabel = (label: string, count: number) => (
    <Space size={6}>
      {label}
      <Badge count={count} showZero color="#8c8c8c" overflowCount={999} />
    </Space>
  );

  return (
    <>
      {scope && (
        <RunPreviewModal
          tenant={tenant}
          scope={scope}
          onClose={() => setScope(null)}
          onQueued={(id) => {
            if (scope.onlyCaseIds === selectedCaseIds) setSelectedCaseIds([]);
            setQueuedRunId(id);
            setScope(null);
          }}
        />
      )}
      {queuedRunId && (
        <Alert
          showIcon
          type="success"
          role="status"
          message={t('Run #{{id}} queued', { id: queuedRunId })}
          action={
            <Typography.Link href={testSettingsHref('workbench', { tenantId, testRunId: queuedRunId }, app)}>
              {t('Open run')}
            </Typography.Link>
          }
        />
      )}
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        tabBarExtraContent={
          <Button
            aria-label={t('Refresh')}
            icon={<ReloadOutlined spin={loading} />}
            onClick={() => {
              load().catch(() => undefined);
            }}
          />
        }
        items={[
          { key: 'cases', label: tabLabel(t('Test Cases'), cases.length), children: casesTab },
          { key: 'suites', label: tabLabel(t('Test Suites'), suites.length), children: suitesTab },
          { key: 'datasets', label: tabLabel(t('Test Datasets'), datasets.length), children: datasetsTab },
        ]}
      />

      <SuiteEditorModal
        state={suiteEditor}
        integrations={integrations}
        onClose={() => setSuiteEditor({ open: false, record: null })}
        onSubmit={async (id, data) => {
          await saveRecord(TEST_SUITES_COLLECTION, id, data);
          setSuiteEditor({ open: false, record: null });
          message.success(t('Saved'));
          await afterChange();
        }}
      />
      <CaseEditorModal
        state={caseEditor}
        suites={suites}
        datasets={datasets}
        defaultSuiteId={suiteFilter}
        onClose={() => setCaseEditor({ open: false, record: null })}
        onSubmit={async (id, data) => {
          await saveRecord(TEST_CASES_COLLECTION, id, data);
          setCaseEditor({ open: false, record: null });
          message.success(t('Saved'));
          await afterChange();
        }}
      />
      <DatasetEditorDrawer
        state={datasetEditor}
        onClose={() => setDatasetEditor({ open: false, record: null })}
        onSubmit={async (id, data) => {
          await saveRecord(TEST_DATASETS_COLLECTION, id, data);
          setDatasetEditor({ open: false, record: null });
          message.success(t('Saved'));
          await afterChange();
        }}
      />
      <Drawer
        open={Boolean(viewDataset)}
        width="min(1040px, 92vw)"
        title={viewDataset?.name}
        onClose={() => setViewDataset(null)}
        extra={
          viewDataset ? (
            <Button
              icon={<EditOutlined />}
              onClick={() => {
                setDatasetEditor({ open: true, record: viewDataset });
                setViewDataset(null);
              }}
            >
              {t('Edit')}
            </Button>
          ) : null
        }
      >
        {viewDataset ? (
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label={t('Description')}>{viewDataset.description || '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Baseline')}>
              v{viewDataset.baselineVersion || 1}
              {viewDataset.lastApprovedBy
                ? ` · ${viewDataset.lastApprovedBy} · ${formatDateTime(viewDataset.lastApprovedAt)}`
                : ''}
            </Descriptions.Item>
            {(
              [
                ['Seed Tables', viewDataset.seedTables],
                ['Seed SQL', viewDataset.seedSql],
                ['Input Payload', viewDataset.inputPayload],
                ['Expected Output', viewDataset.expectedOutput],
                ['Expected PostgreSQL State', viewDataset.expectedDbState],
                ['Diff Rules', viewDataset.diffRules],
              ] as Array<[string, unknown]>
            ).map(([label, value]) => (
              <Descriptions.Item key={label} label={t(label)}>
                <pre style={{ margin: 0, fontSize: 12, maxHeight: 360, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                  {typeof value === 'string' ? value : formatJson(value) || '-'}
                </pre>
              </Descriptions.Item>
            ))}
          </Descriptions>
        ) : null}
      </Drawer>
    </>
  );
};

// ---------------------------------------------------------------------------
// Editors
// ---------------------------------------------------------------------------

type SubmitFn = (id: number | null, data: Record<string, unknown>) => Promise<void>;

function useEditorSubmit(onSubmit: SubmitFn) {
  const [saving, setSaving] = useState(false);
  const submit = async (id: number | null, data: Record<string, unknown>) => {
    setSaving(true);
    try {
      await onSubmit(id, data);
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  return { saving, submit };
}

const SuiteEditorModal: React.FC<{
  state: EditorState<TestSuiteRecord>;
  integrations: IntegrationsMetaPayload;
  onClose: () => void;
  onSubmit: SubmitFn;
}> = ({ state, integrations, onClose, onSubmit }) => {
  const { t } = useTestManagerRuntime();
  const [form] = Form.useForm();
  const runnerMode = Form.useWatch('runnerMode', form);
  const { saving, submit } = useEditorSubmit(onSubmit);
  const editing = state.record && !state.duplicate ? state.record : null;

  useEffect(() => {
    if (!state.open) return;
    form.resetFields();
    form.setFieldsValue(
      state.record
        ? {
            ...state.record,
            key: state.duplicate ? `${state.record.key}_copy` : state.record.key,
            name: state.duplicate ? `${state.record.name} (copy)` : state.record.name,
          }
        : { kind: 'api', runnerMode: 'workflow_dispatch', tags: ['smoke'], enabled: true },
    );
  }, [form, state]);

  const handleOk = async () => {
    const values = (await form.validateFields()) as Record<string, unknown>;
    await submit(editing?.id ?? null, {
      ...values,
      tags: Array.isArray(values.tags) ? values.tags : [],
      executionWorkflowKey: values.executionWorkflowKey || null,
      runnerWebhookUrl: values.runnerWebhookUrl || null,
      gitFilePath: values.gitFilePath || null,
    });
  };

  return (
    <Drawer
      open={state.open}
      title={editing ? `${t('Edit Suite')}: ${editing.name}` : t('Add Suite')}
      width="min(920px, 92vw)"
      onClose={onClose}
      extra={
        <Space>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            type="primary"
            loading={saving}
            onClick={() => {
              handleOk().catch(() => undefined);
            }}
          >
            {t('Save')}
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical" requiredMark="optional">
        <Flex gap={12}>
          <Form.Item
            style={{ flex: 1 }}
            name="key"
            label={t('Suite Key')}
            rules={[
              { required: true, message: t('Suite Key is required') },
              { pattern: IDENTIFIER_PATTERN, message: t('Use lowercase letters, digits and underscores') },
            ]}
          >
            <Input placeholder="orders_api_smoke" disabled={Boolean(editing)} />
          </Form.Item>
          <Form.Item
            style={{ flex: 2 }}
            name="name"
            label={t('Suite Name')}
            rules={[{ required: true, message: t('Suite Name is required') }]}
          >
            <Input placeholder="Orders API Post-Deploy Suite" />
          </Form.Item>
        </Flex>
        <Flex gap={12}>
          <Form.Item style={{ flex: 1 }} name="kind" label={t('Suite Kind')}>
            <Select
              options={[
                { label: 'API', value: 'api' },
                { label: 'Unit', value: 'unit' },
                { label: 'E2E UI', value: 'e2e_ui' },
              ]}
            />
          </Form.Item>
          <Form.Item style={{ flex: 2 }} name="runnerMode" label={t('Execution Connector')}>
            <Select
              options={[
                { label: t('NocoBase Runner Workflow'), value: 'workflow_dispatch' },
                { label: t('Outbound Webhook'), value: 'outbound_webhook' },
                { label: t('Portainer Test Stack'), value: 'playwright_portainer' },
                { label: t('Passive Webhook Ingest'), value: 'webhook_ingest' },
              ]}
            />
          </Form.Item>
        </Flex>
        {runnerMode === 'workflow_dispatch' ? (
          <Form.Item
            name="executionWorkflowKey"
            label={t('Runner Workflow')}
            tooltip={t('Leave empty to use the tenant runner workflow.')}
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t('Inherit Tenant')}
              options={integrations.runnerWorkflows.map((wf) => ({ label: `${wf.title} (${wf.key})`, value: wf.key }))}
            />
          </Form.Item>
        ) : null}
        {runnerMode === 'outbound_webhook' ? (
          <Form.Item
            name="runnerWebhookUrl"
            label={t('Outbound Runner Webhook URL')}
            tooltip={t('Leave empty to use the tenant webhook.')}
            rules={[{ type: 'url', message: t('Enter a valid URL') }]}
          >
            <Input placeholder="https://runner-service.internal/hooks/execute" />
          </Form.Item>
        ) : null}
        {runnerMode === 'webhook_ingest' ? (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            message={t('Results are pushed by your CI to the ingestResults endpoint; nothing is dispatched.')}
          />
        ) : null}
        <Flex gap={12}>
          <Form.Item style={{ flex: 1 }} name="gitFilePath" label={t('Git Spec File Path')}>
            <Input placeholder="tests/orders.spec.ts" />
          </Form.Item>
          <Form.Item style={{ flex: 1 }} name="tags" label={t('Tags')} tooltip={t('Tag "smoke" marks smoke suites.')}>
            <Select mode="tags" tokenSeparators={[',']} placeholder="smoke, critical" />
          </Form.Item>
        </Flex>
        <Form.Item name="description" label={t('Description')}>
          <Input.TextArea rows={2} />
        </Form.Item>
        <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Drawer>
  );
};

const CaseEditorModal: React.FC<{
  state: EditorState<TestCaseRecord>;
  suites: TestSuiteRecord[];
  datasets: TestDatasetRecord[];
  defaultSuiteId?: number;
  onClose: () => void;
  onSubmit: SubmitFn;
}> = ({ state, suites, datasets, defaultSuiteId, onClose, onSubmit }) => {
  const { t } = useTestManagerRuntime();
  const [form] = Form.useForm();
  const suiteId = Form.useWatch('suiteId', form);
  const { saving, submit } = useEditorSubmit(onSubmit);
  const editing = state.record && !state.duplicate ? state.record : null;
  const kind = suites.find((s) => s.id === suiteId)?.kind;
  const showApi = !kind || kind === 'api';
  const showSelector = !kind || kind !== 'api';

  useEffect(() => {
    if (!state.open) return;
    form.resetFields();
    form.setFieldsValue(
      state.record
        ? {
            ...state.record,
            code: state.duplicate ? `${state.record.code}-COPY` : state.record.code,
          }
        : {
            suiteId: defaultSuiteId ?? suites[0]?.id,
            httpMethod: 'POST',
            enabled: true,
            requiredLayers: [],
            tags: [],
          },
    );
  }, [defaultSuiteId, form, state, suites]);

  const handleOk = async () => {
    const values = (await form.validateFields()) as Record<string, unknown>;
    await submit(editing?.id ?? null, {
      ...values,
      suiteId: Number(values.suiteId),
      datasetId: values.datasetId ? Number(values.datasetId) : null,
      runnerMode: values.runnerMode || null,
      httpMethod: values.httpMethod || 'POST',
      endpointPath: values.endpointPath || null,
      playwrightGrep: values.playwrightGrep || null,
      requiredLayers: Array.isArray(values.requiredLayers) ? values.requiredLayers : [],
      tags: Array.isArray(values.tags) ? values.tags : [],
    });
  };

  return (
    <Drawer
      open={state.open}
      title={editing ? `${t('Edit Case')}: ${editing.code}` : t('Add Case')}
      width="min(960px, 92vw)"
      onClose={onClose}
      extra={
        <Space>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button
            type="primary"
            loading={saving}
            onClick={() => {
              handleOk().catch(() => undefined);
            }}
          >
            {t('Save')}
          </Button>
        </Space>
      }
    >
      <Form form={form} layout="vertical" requiredMark="optional">
        <Flex gap={12}>
          <Form.Item
            style={{ flex: 1 }}
            name="suiteId"
            label={t('Suite')}
            rules={[{ required: true, message: t('Suite is required') }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              options={suites.map((s) => ({ label: `${s.name} (${s.kind})`, value: s.id }))}
            />
          </Form.Item>
          <Form.Item
            style={{ flex: 1 }}
            name="datasetId"
            label={t('Dataset')}
            tooltip={t('Seed data and expected results used to evaluate this case.')}
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t('No dataset')}
              options={datasets.map((d) => ({ label: d.name, value: d.id }))}
            />
          </Form.Item>
        </Flex>
        <Flex gap={12}>
          <Form.Item
            style={{ flex: 1 }}
            name="code"
            label={t('Case Code')}
            tooltip={t('Unique within the tenant; CI reports match cases by this code.')}
            rules={[{ required: true, message: t('Case Code is required') }, { max: 200 }]}
          >
            <Input placeholder="TC-ORD-01" />
          </Form.Item>
          <Form.Item
            style={{ flex: 2 }}
            name="title"
            label={t('Case Title')}
            rules={[{ required: true, message: t('Case Title is required') }]}
          >
            <Input placeholder="Create order via API workflow and verify PostgreSQL row" />
          </Form.Item>
        </Flex>
        {showApi ? (
          <Flex gap={12}>
            <Form.Item style={{ width: 130 }} name="httpMethod" label={t('HTTP Method')}>
              <Select options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ label: m, value: m }))} />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="endpointPath" label={t('API Endpoint Path')}>
              <Input placeholder="/api/orders:create" />
            </Form.Item>
          </Flex>
        ) : null}
        {showSelector ? (
          <Form.Item
            name="playwrightGrep"
            label={t('External Runner Selector / Playwright Grep')}
            tooltip={t('Passed to the runner to select this test, e.g. a Playwright --grep pattern.')}
          >
            <Input placeholder="@smoke orders" />
          </Form.Item>
        ) : null}
        <Flex gap={12}>
          <Form.Item
            style={{ flex: 1 }}
            name="requiredLayers"
            label={t('Required Layers')}
            tooltip={t('The run fails if evidence for these layers is missing.')}
          >
            <Select
              mode="multiple"
              allowClear
              options={[
                { label: t('Output'), value: 'output' },
                { label: t('Database'), value: 'database' },
                { label: 'UI', value: 'ui' },
              ]}
            />
          </Form.Item>
          <Form.Item style={{ flex: 1 }} name="runnerMode" label={t('Execution Connector')}>
            <Select
              allowClear
              placeholder={t('Inherit suite')}
              options={[
                { label: t('NocoBase Runner Workflow'), value: 'workflow_dispatch' },
                { label: t('Outbound Webhook'), value: 'outbound_webhook' },
                { label: t('Portainer Test Stack'), value: 'playwright_portainer' },
                { label: t('Passive Webhook Ingest'), value: 'webhook_ingest' },
              ]}
            />
          </Form.Item>
        </Flex>
        <Flex gap={12} align="flex-end">
          <Form.Item style={{ flex: 1 }} name="tags" label={t('Tags')}>
            <Select mode="tags" tokenSeparators={[',']} />
          </Form.Item>
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Flex>
      </Form>
    </Drawer>
  );
};

const DatasetEditorDrawer: React.FC<{
  state: EditorState<TestDatasetRecord>;
  onClose: () => void;
  onSubmit: SubmitFn;
}> = ({ state, onClose, onSubmit }) => {
  const { t } = useTestManagerRuntime();
  const [form] = Form.useForm();
  const { saving, submit } = useEditorSubmit(onSubmit);
  const editing = state.record && !state.duplicate ? state.record : null;

  useEffect(() => {
    if (!state.open) return;
    form.resetFields();
    const r = state.record;
    const { expectedHttpStatus, ...rules } = r?.diffRules ?? { ...DIFF_RULES_DEFAULT, expectedHttpStatus: undefined };
    form.setFieldsValue({
      name: r ? (state.duplicate ? `${r.name} (copy)` : r.name) : '',
      description: r?.description ?? '',
      seedTablesJson: formatJson(r?.seedTables),
      seedSql: r?.seedSql ?? '',
      inputPayloadJson: formatJson(r?.inputPayload),
      expectedOutputJson: formatJson(r?.expectedOutput),
      expectedDbStateJson: formatJson(r?.expectedDbState),
      expectedHttpStatus,
      diffRulesJson: formatJson(rules),
    });
  }, [form, state]);

  const handleSave = async () => {
    let vals: Record<string, unknown>;
    try {
      vals = (await form.validateFields()) as Record<string, unknown>;
    } catch (error) {
      const first = (error as { errorFields?: Array<{ errors?: string[] }> })?.errorFields?.[0];
      if (first?.errors?.[0]) message.error(first.errors[0]);
      return;
    }
    await submit(editing?.id ?? null, {
      ...(editing ? { baselineVersion: editing.baselineVersion ?? 1 } : {}),
      name: vals.name,
      description: vals.description || null,
      seedTables: parseJsonText(vals.seedTablesJson, []),
      seedSql: vals.seedSql || null,
      inputPayload: parseJsonText(vals.inputPayloadJson, {}),
      expectedOutput: parseJsonText(vals.expectedOutputJson, null),
      expectedDbState: parseJsonText(vals.expectedDbStateJson, []),
      diffRules: {
        ...parseJsonText(vals.diffRulesJson, DIFF_RULES_DEFAULT),
        ...(vals.expectedHttpStatus != null ? { expectedHttpStatus: vals.expectedHttpStatus } : {}),
      },
    });
  };

  return (
    <Drawer
      open={state.open}
      width="min(1040px, 92vw)"
      title={editing ? `${t('Edit Dataset')}: ${editing.name}` : t('Add Dataset')}
      onClose={onClose}
      extra={
        <Space>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button type="primary" loading={saving} onClick={handleSave}>
            {t('Save')}
          </Button>
        </Space>
      }
    >
      {editing ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('Editing expected values changes the baseline used by future runs.')}
        />
      ) : null}
      <Form form={form} layout="vertical" requiredMark="optional">
        <Form.Item
          name="name"
          label={t('Dataset Name')}
          rules={[{ required: true, message: t('Dataset Name is required') }]}
        >
          <Input placeholder="Golden Order Fixture #1" />
        </Form.Item>
        <Form.Item name="description" label={t('Description')}>
          <Input.TextArea rows={2} />
        </Form.Item>
        <Tabs
          items={[
            {
              key: 'seed',
              label: t('1. Seed'),
              forceRender: true,
              children: (
                <>
                  <Form.Item
                    name="seedTablesJson"
                    label={t('Seed Tables')}
                    tooltip={t('Rows inserted into the tenant schema before the case runs.')}
                    rules={[jsonRule(t, 'array')]}
                  >
                    <JsonTextArea t={t} rows={6} example={SEED_EXAMPLE} aria-label={t('Seed Tables')} />
                  </Form.Item>
                  <Form.Item
                    name="seedSql"
                    label={t('Seed SQL')}
                    tooltip={t('Optional SQL executed after seed tables.')}
                  >
                    <Input.TextArea rows={4} style={{ fontFamily: 'monospace', fontSize: 12 }} />
                  </Form.Item>
                </>
              ),
            },
            {
              key: 'input',
              label: t('2. Input'),
              forceRender: true,
              children: (
                <Form.Item
                  name="inputPayloadJson"
                  label={t('Input Payload')}
                  tooltip={t('Forwarded to the runner in the Run Manifest.')}
                  rules={[jsonRule(t, 'object')]}
                >
                  <JsonTextArea t={t} rows={8} example={INPUT_EXAMPLE} aria-label={t('Input Payload')} />
                </Form.Item>
              ),
            },
            {
              key: 'expected',
              label: t('3. Expected'),
              forceRender: true,
              children: (
                <>
                  <Form.Item
                    name="expectedHttpStatus"
                    label={t('Expected HTTP status')}
                    extra={t(
                      'Leave empty to require a 2xx response. For a negative test, enter an exact status such as 404.',
                    )}
                  >
                    <InputNumber min={100} max={599} precision={0} placeholder="2xx" />
                  </Form.Item>
                  <Form.Item name="expectedOutputJson" label={t('Expected Output')} rules={[jsonRule(t)]}>
                    <JsonTextArea t={t} rows={6} example={OUTPUT_EXAMPLE} aria-label={t('Expected Output')} />
                  </Form.Item>
                  <Form.Item
                    name="expectedDbStateJson"
                    label={t('Expected PostgreSQL State')}
                    tooltip={t('Rows that must exist in the tenant schema after the case runs.')}
                    rules={[jsonRule(t, 'array')]}
                  >
                    <JsonTextArea
                      t={t}
                      rows={6}
                      example={DB_STATE_EXAMPLE}
                      aria-label={t('Expected PostgreSQL State')}
                    />
                  </Form.Item>
                </>
              ),
            },
            {
              key: 'rules',
              label: t('4. Diff Rules'),
              forceRender: true,
              children: (
                <Form.Item
                  name="diffRulesJson"
                  label={t('Diff Rules')}
                  tooltip={t('Fields to ignore and numeric tolerance when comparing results.')}
                  rules={[jsonRule(t, 'object')]}
                >
                  <JsonTextArea t={t} rows={6} example={DIFF_RULES_DEFAULT} aria-label={t('Diff Rules')} />
                </Form.Item>
              ),
            },
          ]}
        />
      </Form>
    </Drawer>
  );
};
