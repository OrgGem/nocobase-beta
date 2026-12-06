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
  DatabaseOutlined,
  DeleteOutlined,
  EditOutlined,
  ExportOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Button,
  Card,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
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
  TEST_TENANTS_COLLECTION,
} from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type {
  SavedPostgresSourceSummary,
  TestCaseRecord,
  TestDatasetRecord,
  TestSuiteRecord,
  TestTenantRecord,
} from '../types';
import { TestDiffInspectorView } from './TestDiffInspectorView';
import { TestPipelineMonitorView } from './TestPipelineMonitorView';

interface RunnerWorkflowMetaItem {
  id: number;
  key: string;
  title: string;
  enabled: boolean;
}

interface IntegrationsMetaPayload {
  gitRepos: Array<{ id: number; name: string; defaultBranch: string }>;
  portainerPipelines: Array<{ id: number; name: string; branch: string }>;
  runnerWorkflows: RunnerWorkflowMetaItem[];
}

function unwrapBody<T>(resp: { data: { data?: T } | T }): T {
  const outer = resp.data;
  if (outer && typeof outer === 'object' && 'data' in outer && outer.data !== undefined) {
    return outer.data as T;
  }
  return outer as T;
}

function safeParseJsonField<T>(raw: unknown, fallback: T): T {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`Invalid JSON input: ${raw.slice(0, 80)}`);
  }
}

function resolveWorkflowCanvasHref(workflowId: number): string {
  if (typeof window !== 'undefined' && window.location?.pathname) {
    const pathname = window.location.pathname;
    if (pathname === '/v' || pathname.startsWith('/v/')) {
      return `/v/admin/settings/workflow/workflows/${workflowId}`;
    }
  }
  return `/admin/settings/workflow/workflows/${workflowId}`;
}

export interface TestManagerSettingsViewProps {
  section?: 'all' | 'tenants' | 'suites' | 'workbench';
}

export const TestManagerSettingsView: React.FC<TestManagerSettingsViewProps> = ({ section = 'all' }) => {
  const { api, t } = useTestManagerRuntime();
  const [tenants, setTenants] = useState<TestTenantRecord[]>([]);
  const [pgSources, setPgSources] = useState<SavedPostgresSourceSummary[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationsMetaPayload>({
    gitRepos: [],
    portainerPipelines: [],
    runnerWorkflows: [],
  });

  const [activeTenantId, setActiveTenantId] = useState<number | null>(null);
  const [suites, setSuites] = useState<TestSuiteRecord[]>([]);
  const [datasets, setDatasets] = useState<TestDatasetRecord[]>([]);
  const [cases, setCases] = useState<TestCaseRecord[]>([]);

  const [loading, setLoading] = useState(false);
  const [busyTenantAction, setBusyTenantAction] = useState<string | null>(null);

  const [tenantModalOpen, setTenantModalOpen] = useState(false);
  const [editingTenant, setEditingTenant] = useState<TestTenantRecord | null>(null);
  const [tenantForm] = Form.useForm();

  const [suiteModalOpen, setSuiteModalOpen] = useState(false);
  const [suiteForm] = Form.useForm();

  const [datasetModalOpen, setDatasetModalOpen] = useState(false);
  const [datasetForm] = Form.useForm();

  const [caseModalOpen, setCaseModalOpen] = useState(false);
  const [caseForm] = Form.useForm();

  const workflowByKey = useMemo(() => {
    const map = new Map<string, RunnerWorkflowMetaItem>();
    for (const item of integrations.runnerWorkflows || []) {
      if (item.key) {
        map.set(item.key, item);
      }
    }
    return map;
  }, [integrations.runnerWorkflows]);

  const loadTenantsAndMeta = useCallback(async () => {
    setLoading(true);
    try {
      const [tenantsResp, sourcesResp, metaResp] = await Promise.all([
        api.request<{ data?: TestTenantRecord[] }>({
          url: `${TEST_TENANTS_COLLECTION}:list`,
          method: 'get',
          params: { sort: ['id'], pageSize: 100 },
        }),
        api
          .request<{ data?: SavedPostgresSourceSummary[] }>({
            url: `${TEST_MANAGER_RESOURCE}:listPostgresSources`,
            method: 'get',
          })
          .catch(() => ({ data: { data: [] as SavedPostgresSourceSummary[] } })),
        api
          .request<{ data?: IntegrationsMetaPayload }>({
            url: `${TEST_MANAGER_RESOURCE}:listIntegrationsMeta`,
            method: 'get',
          })
          .catch(() => ({
            data: { data: { gitRepos: [], portainerPipelines: [], runnerWorkflows: [] } as IntegrationsMetaPayload },
          })),
      ]);

      const tenantList = unwrapBody<TestTenantRecord[]>(tenantsResp) || [];
      setTenants(tenantList);
      setPgSources(unwrapBody<SavedPostgresSourceSummary[]>(sourcesResp) || []);
      const parsedMeta = unwrapBody<IntegrationsMetaPayload>(metaResp);
      setIntegrations({
        gitRepos: parsedMeta?.gitRepos || [],
        portainerPipelines: parsedMeta?.portainerPipelines || [],
        runnerWorkflows: parsedMeta?.runnerWorkflows || [],
      });

      if (tenantList.length > 0 && (!activeTenantId || !tenantList.some((item) => item.id === activeTenantId))) {
        setActiveTenantId(tenantList[0].id);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [activeTenantId, api]);

  const loadCatalogForTenant = useCallback(async () => {
    if (!activeTenantId) {
      setSuites([]);
      setDatasets([]);
      setCases([]);
      return;
    }
    try {
      const [sResp, dResp, cResp] = await Promise.all([
        api.request<{ data?: TestSuiteRecord[] }>({
          url: `${TEST_SUITES_COLLECTION}:list`,
          method: 'get',
          params: { filter: { tenantId: activeTenantId }, pageSize: 100 },
        }),
        api.request<{ data?: TestDatasetRecord[] }>({
          url: `${TEST_DATASETS_COLLECTION}:list`,
          method: 'get',
          params: { filter: { tenantId: activeTenantId }, pageSize: 100 },
        }),
        api.request<{ data?: TestCaseRecord[] }>({
          url: `${TEST_CASES_COLLECTION}:list`,
          method: 'get',
          params: { filter: { tenantId: activeTenantId }, pageSize: 200 },
        }),
      ]);
      setSuites(unwrapBody<TestSuiteRecord[]>(sResp) || []);
      setDatasets(unwrapBody<TestDatasetRecord[]>(dResp) || []);
      setCases(unwrapBody<TestCaseRecord[]>(cResp) || []);
    } catch {
      // Keep non-blocking
    }
  }, [activeTenantId, api]);

  useEffect(() => {
    loadTenantsAndMeta().catch(() => undefined);
  }, [loadTenantsAndMeta]);

  useEffect(() => {
    loadCatalogForTenant().catch(() => undefined);
  }, [loadCatalogForTenant]);

  const openCreateTenant = () => {
    setEditingTenant(null);
    tenantForm.resetFields();
    tenantForm.setFieldsValue({
      enabled: true,
      isolationMode: 'postgres_schema',
      autoRunOnDeploy: true,
      ephemeralSchemaPerRun: false,
      autoDiscoverCases: true,
      cancelSupersededRuns: true,
      flakyAutoRetryCount: 0,
      playwrightWaitMode: 'callback',
    });
    setTenantModalOpen(true);
  };

  const openEditTenant = (record: TestTenantRecord) => {
    setEditingTenant(record);
    tenantForm.setFieldsValue({
      ...record,
      allowedRolesText: Array.isArray(record.allowedRoles) ? record.allowedRoles.join(', ') : '',
    });
    setTenantModalOpen(true);
  };

  const handleSaveTenant = async () => {
    const raw = (await tenantForm.validateFields()) as Record<string, unknown>;
    const rolesText = String(raw.allowedRolesText ?? '').trim();
    const allowedRoles = rolesText
      ? rolesText
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const payload = { ...raw, allowedRoles };
    delete payload.allowedRolesText;

    if (editingTenant) {
      await api.request({
        url: `${TEST_TENANTS_COLLECTION}:update`,
        method: 'post',
        params: { filterByTk: editingTenant.id },
        data: payload,
      });
    } else {
      await api.request({
        url: `${TEST_TENANTS_COLLECTION}:create`,
        method: 'post',
        data: payload,
      });
    }
    message.success(t('Tenant saved successfully'));
    setTenantModalOpen(false);
    await loadTenantsAndMeta();
  };

  const handleInitSchema = async (tenant: TestTenantRecord) => {
    setBusyTenantAction(`init-${tenant.id}`);
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:initTenantSchema`,
        method: 'post',
        data: { tenantId: tenant.id },
      });
      message.success(t('Schema initialized and external datasource synced'));
      await loadTenantsAndMeta();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyTenantAction(null);
    }
  };

  const handleInitRunnerWorkflow = async (tenantId: number, suiteId?: number) => {
    const actionKey = suiteId ? `wf-suite-${suiteId}` : `wf-tenant-${tenantId}`;
    setBusyTenantAction(actionKey);
    try {
      await api.request({
        url: `${TEST_MANAGER_RESOURCE}:initRunnerWorkflow`,
        method: 'post',
        data: { tenantId, ...(suiteId ? { suiteId } : {}) },
      });
      message.success(t('Runner workflow initialized and linked'));
      await Promise.all([loadTenantsAndMeta(), loadCatalogForTenant()]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyTenantAction(null);
    }
  };

  const handleDeleteTenant = async (tenantId: number) => {
    await api.request({
      url: `${TEST_TENANTS_COLLECTION}:destroy`,
      method: 'post',
      params: { filterByTk: tenantId },
    });
    await loadTenantsAndMeta();
  };

  const handleSaveSuite = async () => {
    if (!activeTenantId) return;
    const vals = (await suiteForm.validateFields()) as Record<string, unknown>;
    const tagsText = String(vals.tagsText ?? '').trim();
    const tags = tagsText
      ? tagsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : ['smoke'];
    delete vals.tagsText;
    await api.request({
      url: `${TEST_SUITES_COLLECTION}:create`,
      method: 'post',
      data: { ...vals, tags, tenantId: activeTenantId, enabled: true },
    });
    setSuiteModalOpen(false);
    suiteForm.resetFields();
    await loadCatalogForTenant();
  };

  const handleSaveDataset = async () => {
    if (!activeTenantId) return;
    const vals = (await datasetForm.validateFields()) as Record<string, unknown>;
    const payload = {
      tenantId: activeTenantId,
      name: vals.name,
      description: vals.description,
      seedTables: safeParseJsonField(vals.seedTablesJson, []),
      seedSql: vals.seedSql || null,
      inputPayload: safeParseJsonField(vals.inputPayloadJson, {}),
      expectedOutput: safeParseJsonField(vals.expectedOutputJson, null),
      expectedDbState: safeParseJsonField(vals.expectedDbStateJson, []),
      diffRules: safeParseJsonField(vals.diffRulesJson, {
        ignoreFields: ['id', 'createdAt', 'updatedAt'],
        numericTolerance: 0,
      }),
    };
    await api.request({
      url: `${TEST_DATASETS_COLLECTION}:create`,
      method: 'post',
      data: payload,
    });
    setDatasetModalOpen(false);
    datasetForm.resetFields();
    await loadCatalogForTenant();
  };

  const handleSaveCase = async () => {
    if (!activeTenantId) return;
    const vals = (await caseForm.validateFields()) as Record<string, unknown>;
    const payload = {
      tenantId: activeTenantId,
      suiteId: Number(vals.suiteId),
      datasetId: vals.datasetId ? Number(vals.datasetId) : null,
      code: vals.code,
      title: vals.title,
      runnerMode: vals.runnerMode || null,
      httpMethod: vals.httpMethod || 'POST',
      endpointPath: vals.endpointPath || null,
      playwrightGrep: vals.playwrightGrep || null,
      enabled: true,
    };
    await api.request({
      url: `${TEST_CASES_COLLECTION}:create`,
      method: 'post',
      data: payload,
    });
    setCaseModalOpen(false);
    caseForm.resetFields();
    await loadCatalogForTenant();
  };

  const renderWorkflowBadge = (wfKey?: string | null) => {
    if (!wfKey) return null;
    const meta = workflowByKey.get(wfKey);
    return (
      <Space size={4} wrap>
        <Tag color="purple">{wfKey}</Tag>
        {meta ? (
          <Typography.Link href={resolveWorkflowCanvasHref(meta.id)} target="_blank">
            <ExportOutlined /> {t('Open Workflow')}
          </Typography.Link>
        ) : null}
      </Space>
    );
  };

  const tenantColumns: ColumnsType<TestTenantRecord> = [
    {
      title: t('Tenant Key'),
      dataIndex: 'key',
      render: (key: string) => <Typography.Text code>{key}</Typography.Text>,
    },
    {
      title: t('Tenant Name'),
      dataIndex: 'name',
    },
    {
      title: t('PostgreSQL Schema Name'),
      key: 'schema',
      render: (_, row) => (
        <Space size={4}>
          <Tag color="geekblue">{row.postgresSchema}</Tag>
          {row.schemaInitialized ? (
            <Tag color="success">{t('Schema Initialized')}</Tag>
          ) : (
            <Tag>{t('Not Initialized')}</Tag>
          )}
        </Space>
      ),
    },
    {
      title: t('Runner Workflow'),
      key: 'connector',
      render: (_, row) => (
        <Space size={4} wrap>
          {row.executionWorkflowKey ? renderWorkflowBadge(row.executionWorkflowKey) : null}
          {row.runnerWebhookUrl ? <Tag color="cyan">Webhook</Tag> : null}
          {!row.executionWorkflowKey && !row.runnerWebhookUrl ? (
            <Typography.Text type="secondary">-</Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Auto-run on Portainer Deploy'),
      dataIndex: 'autoRunOnDeploy',
      width: 170,
      render: (val: boolean, row) => (
        <Space size={4}>
          <Tag color={val ? 'green' : 'default'}>{val ? 'AUTO' : 'MANUAL'}</Tag>
          {row.portainerPipelineId ? <Tag>Pipeline #{row.portainerPipelineId}</Tag> : null}
        </Space>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 390,
      render: (_, row) => (
        <Space size={6} wrap>
          <Button
            size="small"
            type="primary"
            ghost
            icon={<SyncOutlined />}
            loading={busyTenantAction === `init-${row.id}`}
            onClick={() => handleInitSchema(row)}
          >
            {t('Init / Sync Schema')}
          </Button>
          <Button
            size="small"
            icon={<ApartmentOutlined />}
            loading={busyTenantAction === `wf-tenant-${row.id}`}
            onClick={() => handleInitRunnerWorkflow(row.id)}
          >
            {t('Init Runner Workflow')}
          </Button>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEditTenant(row)} />
          <Popconfirm title={t('Delete')} onConfirm={() => handleDeleteTenant(row.id)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const renderTenantsSection = () => (
    <Card
      size="small"
      title={t('Tenants & Postgres Schema')}
      extra={
        <Space>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreateTenant}>
            {t('Create Tenant')}
          </Button>
          <Button
            icon={<ReloadOutlined spin={loading} />}
            onClick={() => {
              loadTenantsAndMeta().catch(() => undefined);
            }}
          />
        </Space>
      }
    >
      <Table<TestTenantRecord>
        rowKey="id"
        size="small"
        loading={loading}
        columns={tenantColumns}
        dataSource={tenants}
      />
    </Card>
  );

  const renderSuitesSection = () => (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
        <Space>
          <DatabaseOutlined />
          <Typography.Text strong>{t('Select Tenant')}:</Typography.Text>
          <Select
            style={{ minWidth: 220 }}
            value={activeTenantId ?? undefined}
            options={tenants.map((item) => ({
              label: `${item.name} (${item.postgresSchema})`,
              value: item.id,
            }))}
            onChange={(val) => setActiveTenantId(val)}
          />
        </Space>
        <Space>
          <Button icon={<PlusOutlined />} disabled={!activeTenantId} onClick={() => setSuiteModalOpen(true)}>
            {t('Add Suite')}
          </Button>
          <Button icon={<PlusOutlined />} disabled={!activeTenantId} onClick={() => setDatasetModalOpen(true)}>
            {t('Add Dataset')}
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={!activeTenantId || suites.length === 0}
            onClick={() => setCaseModalOpen(true)}
          >
            {t('Add Case')}
          </Button>
        </Space>
      </Flex>

      <Card size="small" title={t('Test Suites')}>
        <Table<TestSuiteRecord>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={suites}
          columns={[
            { title: 'Key', dataIndex: 'key', width: 140 },
            { title: 'Name', dataIndex: 'name' },
            { title: 'Kind', dataIndex: 'kind', width: 100, render: (k: string) => <Tag color="blue">{k}</Tag> },
            { title: 'Connector', dataIndex: 'runnerMode', width: 165, render: (r: string) => <Tag>{r}</Tag> },
            {
              title: t('Runner Workflow'),
              key: 'target',
              render: (_, s) => (
                <Space size={4} wrap>
                  {s.executionWorkflowKey ? renderWorkflowBadge(s.executionWorkflowKey) : null}
                  {s.runnerWebhookUrl ? <Tag color="cyan">{s.runnerWebhookUrl}</Tag> : null}
                  {!s.executionWorkflowKey && !s.runnerWebhookUrl ? (
                    <Typography.Text type="secondary">Inherit Tenant</Typography.Text>
                  ) : null}
                </Space>
              ),
            },
            {
              title: 'Tags',
              dataIndex: 'tags',
              render: (tags?: string[]) => (tags || []).map((tag) => <Tag key={tag}>{tag}</Tag>),
            },
            {
              title: 'Actions',
              key: 'suiteActions',
              width: 190,
              render: (_, s) => (
                <Button
                  size="small"
                  icon={<ApartmentOutlined />}
                  loading={busyTenantAction === `wf-suite-${s.id}`}
                  onClick={() => handleInitRunnerWorkflow(s.tenantId, s.id)}
                >
                  {t('Init Runner Workflow')}
                </Button>
              ),
            },
          ]}
        />
      </Card>

      <Card size="small" title={t('Test Datasets')}>
        <Table<TestDatasetRecord>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={datasets}
          columns={[
            { title: '#', dataIndex: 'id', width: 70 },
            { title: 'Name', dataIndex: 'name' },
            {
              title: 'Seed Tables',
              key: 'seed',
              render: (_, d) => (
                <Typography.Text type="secondary">
                  {Array.isArray(d.seedTables) ? `${d.seedTables.length} table(s)` : '0'}
                </Typography.Text>
              ),
            },
            {
              title: 'DB Assertions',
              key: 'dbAssert',
              render: (_, d) => (
                <Typography.Text type="secondary">
                  {Array.isArray(d.expectedDbState) ? `${d.expectedDbState.length} check(s)` : '0'}
                </Typography.Text>
              ),
            },
            {
              title: 'Baseline',
              dataIndex: 'baselineVersion',
              width: 110,
              render: (ver: number) => <Tag color="purple">v{ver || 1}</Tag>,
            },
          ]}
        />
      </Card>

      <Card size="small" title={t('Test Cases')}>
        <Table<TestCaseRecord>
          rowKey="id"
          size="small"
          dataSource={cases}
          columns={[
            {
              title: 'Code',
              dataIndex: 'code',
              width: 150,
              render: (c: string) => <Typography.Text code>{c}</Typography.Text>,
            },
            { title: 'Title', dataIndex: 'title' },
            { title: 'Suite ID', dataIndex: 'suiteId', width: 85 },
            { title: 'Dataset ID', dataIndex: 'datasetId', width: 95, render: (id?: number) => id || '-' },
            {
              title: t('API Endpoint / External Spec'),
              key: 'spec',
              width: 240,
              render: (_, c) => (
                <Space size={4} wrap>
                  {c.endpointPath ? (
                    <Tag color="blue">
                      {(c.httpMethod || 'POST').toUpperCase()} {c.endpointPath}
                    </Tag>
                  ) : null}
                  {c.playwrightGrep ? <Tag color="geekblue">{c.playwrightGrep}</Tag> : null}
                  {!c.endpointPath && !c.playwrightGrep ? <Typography.Text type="secondary">-</Typography.Text> : null}
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </Space>
  );

  const renderWorkbenchSection = () => (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <TestPipelineMonitorView autoRefreshSec={15} />
      <TestDiffInspectorView />
    </Space>
  );

  return (
    <div>
      {section === 'tenants' ? renderTenantsSection() : null}
      {section === 'suites' ? renderSuitesSection() : null}
      {section === 'workbench' ? renderWorkbenchSection() : null}
      {section === 'all' ? (
        <Tabs
          items={[
            {
              key: 'tenants',
              label: t('Tenants & Postgres Schema'),
              children: renderTenantsSection(),
            },
            {
              key: 'suites',
              label: t('Suites, Cases & Datasets'),
              children: renderSuitesSection(),
            },
            {
              key: 'workbench',
              label: (
                <Space size={4}>
                  <PlayCircleOutlined />
                  <span>{t('Runs & Diff Workbench')}</span>
                </Space>
              ),
              children: renderWorkbenchSection(),
            },
          ]}
        />
      ) : null}

      <Modal
        open={tenantModalOpen}
        title={editingTenant ? t('Edit Tenant') : t('Create Tenant')}
        width={720}
        onCancel={() => setTenantModalOpen(false)}
        onOk={() => {
          handleSaveTenant().catch((error) => {
            message.error(error instanceof Error ? error.message : String(error));
          });
        }}
      >
        <Form form={tenantForm} layout="vertical">
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="key" label={t('Tenant Key')} rules={[{ required: true }]}>
              <Input placeholder="qa_checkout" disabled={Boolean(editingTenant)} />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="name" label={t('Tenant Name')} rules={[{ required: true }]}>
              <Input placeholder="QA Checkout Team" />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="isolationMode" label={t('Isolation Mode')}>
              <Select
                options={[
                  {
                    label: t('Isolated Postgres Schema (Shared Connection)'),
                    value: 'postgres_schema',
                  },
                  {
                    label: t('Separate Postgres Database'),
                    value: 'postgres_database',
                  },
                ]}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="sourceConnectionKey" label={t('Base PostgreSQL Connection')}>
              <Select
                allowClear
                placeholder="Select External PostgreSQL Datasource"
                options={pgSources.map((src) => ({
                  label: `${src.displayName} (${src.host}:${src.port}/${src.database})`,
                  value: src.key,
                }))}
              />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item
              style={{ flex: 1 }}
              name="postgresSchema"
              label={t('PostgreSQL Schema Name')}
              rules={[{ required: true }]}
            >
              <Input placeholder="test_qa_checkout" />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="postgresDatabase" label={t('Override Database Name')}>
              <Input placeholder="Optional separate database name" />
            </Form.Item>
          </Flex>

          <Form.Item name="ddlSql" label={t('DDL SQL Baseline')}>
            <Input.TextArea
              rows={3}
              placeholder="CREATE TABLE IF NOT EXISTS orders (id SERIAL PRIMARY KEY, code TEXT, total NUMERIC);"
            />
          </Form.Item>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="gitRepositoryId" label={t('Git Repository')}>
              <Select
                allowClear
                options={integrations.gitRepos.map((repo) => ({
                  label: repo.name,
                  value: repo.id,
                }))}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="gitBranch" label={t('Git Branch')}>
              <Input placeholder="staging" />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="portainerPipelineId" label={t('Portainer Git Pipeline')}>
              <Select
                allowClear
                options={integrations.portainerPipelines.map((p) => ({
                  label: `${p.name} (${p.branch})`,
                  value: p.id,
                }))}
              />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 2 }} name="targetBaseUrl" label={t('Target Base URL')}>
              <Input placeholder="http://staging-app:13000" />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="autoRunOnDeploy"
              label={t('Auto-run on Portainer Deploy')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
          </Flex>

          <Flex gap={12} wrap="wrap">
            <Form.Item
              style={{ flex: 1 }}
              name="ephemeralSchemaPerRun"
              label={t('Ephemeral Schema per CI Run')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="autoDiscoverCases"
              label={t('Auto-discover CI Cases')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="cancelSupersededRuns"
              label={t('Cancel Superseded PR Runs')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            <Form.Item style={{ width: 170 }} name="flakyAutoRetryCount" label={t('Flaky Auto-Retry')}>
              <InputNumber style={{ width: '100%' }} min={0} max={3} />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="executionWorkflowKey" label={t('Runner Workflow')}>
              <Select
                allowClear
                showSearch
                placeholder="Select or click Init Runner Workflow"
                options={integrations.runnerWorkflows.map((wf) => ({
                  label: `${wf.title} (${wf.key})`,
                  value: wf.key,
                }))}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="runnerWebhookUrl" label={t('Outbound Runner Webhook URL')}>
              <Input placeholder="https://runner-service.internal/hooks/execute" />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="playwrightEndpointId" label={t('Playwright Endpoint ID')}>
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="playwrightStackId" label={t('Playwright Stack ID')}>
              <InputNumber style={{ width: '100%' }} min={1} />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="playwrightWaitMode" label={t('Playwright Wait Mode')}>
              <Select
                options={[
                  { label: t('Callback Webhook'), value: 'callback' },
                  { label: t('Container Exit Zero'), value: 'container_exit_zero' },
                ]}
              />
            </Form.Item>
          </Flex>

          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="callbackToken" label={t('Callback Secret Token')}>
              <Input.Password placeholder="HMAC / Bearer secret for runner webhook" />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="allowedRolesText" label={t('Allowed Roles (JSON or comma-separated)')}>
              <Input placeholder="qa_member, developer" />
            </Form.Item>
          </Flex>
        </Form>
      </Modal>

      <Modal
        open={suiteModalOpen}
        title={t('Add Suite')}
        width={620}
        onCancel={() => setSuiteModalOpen(false)}
        onOk={() => {
          handleSaveSuite().catch((err) => message.error(err instanceof Error ? err.message : String(err)));
        }}
      >
        <Form
          form={suiteForm}
          layout="vertical"
          initialValues={{ kind: 'api', runnerMode: 'workflow_dispatch', tagsText: 'smoke' }}
        >
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="key" label="Suite Key" rules={[{ required: true }]}>
              <Input placeholder="orders_api_smoke" />
            </Form.Item>
            <Form.Item style={{ flex: 2 }} name="name" label="Suite Name" rules={[{ required: true }]}>
              <Input placeholder="Orders API Post-Deploy Suite" />
            </Form.Item>
          </Flex>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="kind" label="Suite Kind">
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
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="executionWorkflowKey" label={t('Runner Workflow')}>
              <Select
                allowClear
                showSearch
                placeholder="Inherit Tenant Workflow"
                options={integrations.runnerWorkflows.map((wf) => ({
                  label: `${wf.title} (${wf.key})`,
                  value: wf.key,
                }))}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="runnerWebhookUrl" label={t('Outbound Runner Webhook URL')}>
              <Input placeholder="Optional override webhook URL" />
            </Form.Item>
          </Flex>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="gitFilePath" label="Git Spec File Path">
              <Input placeholder="tests/orders.spec.ts" />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="tagsText" label="Tags (comma-separated)">
              <Input placeholder="smoke, critical" />
            </Form.Item>
          </Flex>
        </Form>
      </Modal>

      <Modal
        open={datasetModalOpen}
        title={t('Add Dataset')}
        width={680}
        onCancel={() => setDatasetModalOpen(false)}
        onOk={() => {
          handleSaveDataset().catch((err) => message.error(err instanceof Error ? err.message : String(err)));
        }}
      >
        <Form form={datasetForm} layout="vertical">
          <Form.Item name="name" label="Dataset Name" rules={[{ required: true }]}>
            <Input placeholder="Golden Order Fixture #1" />
          </Form.Item>
          <Form.Item name="seedTablesJson" label="Seed Tables JSON">
            <Input.TextArea
              rows={3}
              placeholder='[{"table":"orders","truncateFirst":true,"rows":[{"code":"ORD-01","total":150}]}]'
            />
          </Form.Item>
          <Form.Item name="inputPayloadJson" label="Input Payload JSON (forwarded in Run Manifest)">
            <Input.TextArea rows={2} placeholder='{"code":"ORD-01"}' />
          </Form.Item>
          <Form.Item name="expectedOutputJson" label="Expected Output JSON">
            <Input.TextArea rows={2} placeholder='{"ok":true}' />
          </Form.Item>
          <Form.Item name="expectedDbStateJson" label="Expected PostgreSQL State JSON">
            <Input.TextArea
              rows={3}
              placeholder='[{"table":"orders","orderBy":"code","expectedRows":[{"code":"ORD-01","total":150}]}]'
            />
          </Form.Item>
          <Form.Item name="diffRulesJson" label="Diff Rules JSON">
            <Input.TextArea
              rows={2}
              placeholder='{"ignoreFields":["id","createdAt","updatedAt"],"numericTolerance":0.01}'
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={caseModalOpen}
        title={t('Add Case')}
        width={640}
        onCancel={() => setCaseModalOpen(false)}
        onOk={() => {
          handleSaveCase().catch((err) => message.error(err instanceof Error ? err.message : String(err)));
        }}
      >
        <Form form={caseForm} layout="vertical" initialValues={{ httpMethod: 'POST' }}>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="suiteId" label="Suite" rules={[{ required: true }]}>
              <Select options={suites.map((s) => ({ label: s.name, value: s.id }))} />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="datasetId" label="Dataset (Optional)">
              <Select allowClear options={datasets.map((d) => ({ label: d.name, value: d.id }))} />
            </Form.Item>
          </Flex>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="code" label="Case Code" rules={[{ required: true }]}>
              <Input placeholder="TC-ORD-01" />
            </Form.Item>
            <Form.Item style={{ flex: 2 }} name="title" label="Case Title" rules={[{ required: true }]}>
              <Input placeholder="Create order via API workflow and verify PostgreSQL row" />
            </Form.Item>
          </Flex>
          <Flex gap={12}>
            <Form.Item style={{ width: 130 }} name="httpMethod" label={t('HTTP Method')}>
              <Select
                options={[
                  { label: 'GET', value: 'GET' },
                  { label: 'POST', value: 'POST' },
                  { label: 'PUT', value: 'PUT' },
                  { label: 'PATCH', value: 'PATCH' },
                  { label: 'DELETE', value: 'DELETE' },
                ]}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="endpointPath" label={t('API Endpoint Path')}>
              <Input placeholder="/api/orders:create" />
            </Form.Item>
          </Flex>
          <Form.Item name="playwrightGrep" label={t('External Runner Selector / Playwright Grep')}>
            <Input placeholder="@smoke orders" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default TestManagerSettingsView;
