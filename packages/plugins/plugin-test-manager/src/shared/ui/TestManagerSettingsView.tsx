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
  ExperimentOutlined,
  MoreOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Button,
  Card,
  Dropdown,
  Empty,
  Flex,
  Input,
  Modal,
  Select,
  Space,
  Steps,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TEST_MANAGER_RESOURCE, TEST_TENANTS_COLLECTION } from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type { SavedPostgresSourceSummary, TestTenantRecord } from '../types';
import { WorkflowBadge, useWorkflowByKey } from './common';
import { CatalogSection } from './settings/CatalogSection';
import { TenantDetailDrawer } from './settings/TenantDetailDrawer';
import { TenantFormDrawer } from './settings/TenantFormDrawer';
import { TestDiffInspectorView } from './TestDiffInspectorView';
import { TestPipelineMonitorView } from './TestPipelineMonitorView';
import {
  EMPTY_INTEGRATIONS,
  errorText,
  formatDateTime,
  hasRunnerConnector,
  unwrapBody,
  type IntegrationsMetaPayload,
} from './utils';

export interface TestManagerSettingsViewProps {
  section?: 'all' | 'tenants' | 'suites' | 'workbench';
}

type DetailTab = 'overview' | 'catalog' | 'runs';

export const TestManagerSettingsView: React.FC<TestManagerSettingsViewProps> = ({ section = 'all' }) => {
  const { api, t } = useTestManagerRuntime();
  const [tenants, setTenants] = useState<TestTenantRecord[]>([]);
  const [pgSources, setPgSources] = useState<SavedPostgresSourceSummary[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationsMetaPayload>(EMPTY_INTEGRATIONS);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [catalogTenantId, setCatalogTenantId] = useState<number | null>(null);
  const [formState, setFormState] = useState<{ open: boolean; tenant: TestTenantRecord | null }>({
    open: false,
    tenant: null,
  });
  const [detail, setDetail] = useState<{ tenantId: number; tab: DetailTab } | null>(null);

  const workflowByKey = useWorkflowByKey(integrations.runnerWorkflows);

  const loadTenantsAndMeta = useCallback(async () => {
    setLoading(true);
    try {
      const [tenantsResp, sourcesResp, metaResp] = await Promise.all([
        api.request<{ data?: TestTenantRecord[] }>({
          url: `${TEST_TENANTS_COLLECTION}:list`,
          method: 'get',
          params: { sort: ['id'], pageSize: 200 },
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
          .catch(() => ({ data: { data: EMPTY_INTEGRATIONS } })),
      ]);
      const tenantList = unwrapBody<TestTenantRecord[]>(tenantsResp) || [];
      setTenants(tenantList);
      setPgSources(unwrapBody<SavedPostgresSourceSummary[]>(sourcesResp) || []);
      const meta = unwrapBody<IntegrationsMetaPayload>(metaResp);
      setIntegrations({
        gitRepos: meta?.gitRepos || [],
        portainerPipelines: meta?.portainerPipelines || [],
        runnerWorkflows: meta?.runnerWorkflows || [],
      });
      setCatalogTenantId((current) =>
        current && tenantList.some((item) => item.id === current) ? current : tenantList[0]?.id ?? null,
      );
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadTenantsAndMeta().catch(() => undefined);
  }, [loadTenantsAndMeta]);

  const tenantById = useMemo(() => new Map(tenants.map((item) => [item.id, item])), [tenants]);
  const detailTenant = detail ? tenantById.get(detail.tenantId) ?? null : null;
  const catalogTenant = catalogTenantId ? tenantById.get(catalogTenantId) ?? null : null;

  const filteredTenants = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tenants;
    return tenants.filter((item) =>
      [item.key, item.name, item.postgresSchema, item.gitBranch]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [search, tenants]);

  const runTenantAction = async (key: string, action: string, data: Record<string, unknown>, successText: string) => {
    setBusyAction(key);
    try {
      await api.request({ url: `${TEST_MANAGER_RESOURCE}:${action}`, method: 'post', data });
      message.success(successText);
      await loadTenantsAndMeta();
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setBusyAction(null);
    }
  };

  const confirmDeleteTenant = (tenant: TestTenantRecord) => {
    Modal.confirm({
      title: t('Delete tenant "{{name}}"?', { name: tenant.name }),
      content: t(
        'The tenant configuration is removed. The PostgreSQL schema and stored run history are not dropped automatically.',
      ),
      okText: t('Delete'),
      okButtonProps: { danger: true },
      cancelText: t('Cancel'),
      onOk: async () => {
        try {
          await api.request({
            url: `${TEST_TENANTS_COLLECTION}:destroy`,
            method: 'post',
            params: { filterByTk: tenant.id },
          });
          message.success(t('Deleted'));
          if (detail?.tenantId === tenant.id) setDetail(null);
          await loadTenantsAndMeta();
        } catch (error) {
          message.error(errorText(error));
        }
      },
    });
  };

  const openDetail = (tenantId: number, tab: DetailTab = 'overview') => setDetail({ tenantId, tab });

  const readinessTag = (row: TestTenantRecord) => {
    if (!row.enabled) return <Tag>{t('Disabled')}</Tag>;
    if (!row.schemaInitialized) return <Tag color="warning">{t('Needs schema init')}</Tag>;
    if (!hasRunnerConnector(row)) return <Tag color="warning">{t('Needs runner')}</Tag>;
    return <Tag color="success">{t('Ready')}</Tag>;
  };

  const tenantColumns: ColumnsType<TestTenantRecord> = [
    {
      title: t('Tenant'),
      key: 'tenant',
      render: (_, row) => (
        <Space direction="vertical" size={0}>
          <Typography.Link strong onClick={() => openDetail(row.id)}>
            {row.name}
          </Typography.Link>
          <Typography.Text type="secondary" code>
            {row.key}
          </Typography.Text>
        </Space>
      ),
    },
    { title: t('Status'), key: 'status', width: 150, render: (_, row) => readinessTag(row) },
    {
      title: t('PostgreSQL Schema Name'),
      key: 'schema',
      render: (_, row) => (
        <Space direction="vertical" size={0}>
          <Tag color={row.schemaInitialized ? 'geekblue' : 'default'}>{row.postgresSchema}</Tag>
          {row.lastSchemaSyncAt ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatDateTime(row.lastSchemaSyncAt)}
            </Typography.Text>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('Runner Workflow'),
      key: 'connector',
      render: (_, row) => (
        <Space size={4} wrap>
          <WorkflowBadge workflowKey={row.executionWorkflowKey} workflowByKey={workflowByKey} t={t} />
          {row.runnerWebhookUrl ? <Tag color="cyan">{t('Outbound Webhook')}</Tag> : null}
          {row.playwrightStackId ? <Tag color="geekblue">{t('Portainer Test Stack')}</Tag> : null}
          {!hasRunnerConnector(row) ? <Typography.Text type="secondary">-</Typography.Text> : null}
        </Space>
      ),
    },
    {
      title: t('Auto-run on Portainer Deploy'),
      dataIndex: 'autoRunOnDeploy',
      width: 170,
      render: (val: boolean, row) => (
        <Space size={4} wrap>
          <Tag color={val ? 'green' : 'default'}>{val ? t('On') : t('Off')}</Tag>
          {row.gitBranch ? <Tag>{row.gitBranch}</Tag> : null}
        </Space>
      ),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 200,
      render: (_, row) => (
        <Space size={4}>
          <Button size="small" type="primary" ghost onClick={() => openDetail(row.id)}>
            {t('Open')}
          </Button>
          <Tooltip title={t('Edit')}>
            <Button
              size="small"
              aria-label={t('Edit')}
              icon={<EditOutlined />}
              onClick={() => setFormState({ open: true, tenant: row })}
            />
          </Tooltip>
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'schema', icon: <SyncOutlined />, label: t('Init / Sync Schema') },
                { key: 'workflow', icon: <ApartmentOutlined />, label: t('Init Runner Workflow') },
                { key: 'catalog', icon: <DatabaseOutlined />, label: t('Suites, Cases & Datasets') },
                { key: 'runs', icon: <PlayCircleOutlined />, label: t('Runs & Diff Workbench') },
                { type: 'divider' },
                { key: 'delete', icon: <DeleteOutlined />, label: t('Delete'), danger: true },
              ],
              onClick: ({ key }) => {
                if (key === 'schema') {
                  runTenantAction(
                    `schema-${row.id}`,
                    'initTenantSchema',
                    { tenantId: row.id },
                    t('Schema initialized and external datasource synced'),
                  );
                } else if (key === 'workflow') {
                  runTenantAction(
                    `wf-${row.id}`,
                    'initRunnerWorkflow',
                    { tenantId: row.id },
                    t('Runner workflow initialized and linked'),
                  );
                } else if (key === 'catalog' || key === 'runs') {
                  openDetail(row.id, key);
                } else if (key === 'delete') {
                  confirmDeleteTenant(row);
                }
              },
            }}
          >
            <Button
              size="small"
              aria-label={t('More actions')}
              icon={<MoreOutlined />}
              loading={busyAction === `schema-${row.id}` || busyAction === `wf-${row.id}`}
            />
          </Dropdown>
        </Space>
      ),
    },
  ];

  const onboardingEmpty = (
    <Empty
      image={<ExperimentOutlined style={{ fontSize: 48, color: '#8c8c8c' }} />}
      description={
        <Space direction="vertical" size="middle" style={{ maxWidth: 560 }}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('Set up your first test tenant')}
          </Typography.Title>
          <Steps
            size="small"
            direction="vertical"
            current={0}
            items={[
              { title: t('Create a tenant'), description: t('Isolated PostgreSQL schema and runner settings.') },
              { title: t('Define the catalog'), description: t('Suites, cases and datasets with expected results.') },
              { title: t('Run and review'), description: t('Dispatch runs, inspect diffs and approve baselines.') },
            ]}
          />
        </Space>
      }
    >
      <Button type="primary" icon={<PlusOutlined />} onClick={() => setFormState({ open: true, tenant: null })}>
        {t('Create Tenant')}
      </Button>
    </Empty>
  );

  const renderTenantsSection = () => (
    <Card
      size="small"
      title={t('Tenants & Postgres Schema')}
      extra={
        <Space>
          <Input.Search
            allowClear
            size="small"
            aria-label={t('Search tenants')}
            placeholder={t('Search tenants')}
            style={{ width: 200 }}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setFormState({ open: true, tenant: null })}>
            {t('Create Tenant')}
          </Button>
          <Button
            aria-label={t('Refresh')}
            icon={<ReloadOutlined spin={loading} />}
            onClick={() => {
              loadTenantsAndMeta().catch(() => undefined);
            }}
          />
        </Space>
      }
    >
      {!loading && tenants.length === 0 ? (
        onboardingEmpty
      ) : (
        <Table<TestTenantRecord>
          rowKey="id"
          size="small"
          loading={loading}
          columns={tenantColumns}
          dataSource={filteredTenants}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
        />
      )}
    </Card>
  );

  const renderSuitesSection = () => (
    <Card
      size="small"
      title={
        <Space wrap>
          <DatabaseOutlined />
          <Typography.Text strong>{t('Select Tenant')}:</Typography.Text>
          <Select
            aria-label={t('Select Tenant')}
            style={{ minWidth: 260 }}
            value={catalogTenantId ?? undefined}
            placeholder={t('Select Tenant')}
            showSearch
            optionFilterProp="label"
            options={tenants.map((item) => ({ label: `${item.name} (${item.key})`, value: item.id }))}
            onChange={(val: number) => setCatalogTenantId(val)}
          />
          {catalogTenant && !catalogTenant.schemaInitialized ? (
            <Tag color="warning">{t('Needs schema init')}</Tag>
          ) : null}
        </Space>
      }
      extra={
        catalogTenant ? (
          <Button size="small" onClick={() => openDetail(catalogTenant.id)}>
            {t('Tenant details')}
          </Button>
        ) : null
      }
    >
      {catalogTenant ? (
        <CatalogSection key={catalogTenant.id} tenant={catalogTenant} integrations={integrations} />
      ) : loading ? null : (
        onboardingEmpty
      )}
    </Card>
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
            { key: 'tenants', label: t('Tenants & Postgres Schema'), children: renderTenantsSection() },
            { key: 'suites', label: t('Suites, Cases & Datasets'), children: renderSuitesSection() },
            {
              key: 'workbench',
              label: (
                <Flex gap={4} align="center">
                  <PlayCircleOutlined />
                  <span>{t('Runs & Diff Workbench')}</span>
                </Flex>
              ),
              children: renderWorkbenchSection(),
            },
          ]}
        />
      ) : null}

      <TenantFormDrawer
        open={formState.open}
        tenant={formState.tenant}
        pgSources={pgSources}
        integrations={integrations}
        onClose={() => setFormState({ open: false, tenant: null })}
        onSaved={(tenantId, created) => {
          setFormState({ open: false, tenant: null });
          loadTenantsAndMeta()
            .then(() => {
              if (created) {
                setCatalogTenantId(tenantId);
                openDetail(tenantId);
              }
            })
            .catch(() => undefined);
        }}
      />

      <TenantDetailDrawer
        tenant={detailTenant}
        integrations={integrations}
        initialTab={detail?.tab}
        onClose={() => setDetail(null)}
        onEdit={(tenant) => setFormState({ open: true, tenant })}
        onTenantChanged={loadTenantsAndMeta}
      />
    </div>
  );
};

export default TestManagerSettingsView;
