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
  EditOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import { Alert, Button, Card, Descriptions, Drawer, Space, Steps, Table, Tabs, Tag, Typography, message } from 'antd';
import React, { useCallback, useEffect, useState } from 'react';
import {
  TEST_CASES_COLLECTION,
  TEST_MANAGER_RESOURCE,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
} from '../../constants';
import { useTestManagerRuntime } from '../../runtime-context';
import type { TestRunRecord, TestTenantRecord } from '../../types';
import { WorkflowBadge, useWorkflowByKey } from '../common';
import { RunPreviewModal, type RunScope } from '../RunPreviewModal';
import { TestPipelineMonitorView, renderVerdictTag } from '../TestPipelineMonitorView';
import { errorText, formatDateTime, hasRunnerConnector, unwrapBody, type IntegrationsMetaPayload } from '../utils';
import { CatalogSection } from './CatalogSection';

interface TenantStoreAuditReport {
  externalStoreActive: boolean;
  externalStoreVerified: boolean;
  healthy: boolean;
  collections: Record<string, { mainCount: number; externalCount: number; checkpointStatus: string }>;
  orphanOutboxRunIds: number[];
  missingOutboxRunIds: number[];
}

interface ReadinessState {
  suites: number;
  cases: number;
  latestRun: TestRunRecord | null;
}

export interface TenantDetailDrawerProps {
  tenant: TestTenantRecord | null;
  integrations: IntegrationsMetaPayload;
  initialTab?: 'overview' | 'catalog' | 'runs';
  onClose: () => void;
  onEdit: (tenant: TestTenantRecord) => void;
  /** Called after server-side tenant state changed (schema init, workflow link…). */
  onTenantChanged: () => Promise<void> | void;
}

export const TenantDetailDrawer: React.FC<TenantDetailDrawerProps> = ({
  tenant,
  integrations,
  initialTab = 'overview',
  onClose,
  onEdit,
  onTenantChanged,
}) => {
  const { api, t } = useTestManagerRuntime();
  const workflowByKey = useWorkflowByKey(integrations.runnerWorkflows);
  const [tab, setTab] = useState<string>(initialTab);
  const [readiness, setReadiness] = useState<ReadinessState>({ suites: 0, cases: 0, latestRun: null });
  const [scope, setScope] = useState<RunScope | null>(null);
  const [initialRunId, setInitialRunId] = useState<number>();
  const [busy, setBusy] = useState<string | null>(null);
  const [audit, setAudit] = useState<TenantStoreAuditReport | null>(null);
  const tenantId = tenant?.id;

  useEffect(() => {
    setTab(initialTab);
    setScope(null);
    setInitialRunId(undefined);
    setAudit(null);
  }, [initialTab, tenantId]);

  const loadReadiness = useCallback(async () => {
    if (!tenantId) return;
    const count = async (url: string) => {
      const resp = await api.request<{ data?: unknown[]; meta?: { count?: number } }>({
        url: `${url}:list`,
        method: 'get',
        params: { filter: { tenantId }, pageSize: 1 },
      });
      const body = resp.data;
      return Number(body?.meta?.count ?? (Array.isArray(body?.data) ? body.data.length : 0));
    };
    try {
      const [suites, cases, runsResp] = await Promise.all([
        count(TEST_SUITES_COLLECTION),
        count(TEST_CASES_COLLECTION),
        api.request<{ data?: TestRunRecord[] }>({
          url: `${TEST_RUNS_COLLECTION}:list`,
          method: 'get',
          params: { filter: { tenantId, runKind: { $in: ['test_suite', null] } }, sort: ['-id'], pageSize: 1 },
        }),
      ]);
      setReadiness({ suites, cases, latestRun: (unwrapBody<TestRunRecord[]>(runsResp) || [])[0] ?? null });
    } catch {
      // Readiness is advisory; keep the drawer usable.
    }
  }, [api, tenantId]);

  useEffect(() => {
    loadReadiness().catch(() => undefined);
  }, [loadReadiness]);

  const callAction = async (key: string, action: string, data: Record<string, unknown>, successText: string) => {
    setBusy(key);
    try {
      const resp = await api.request({ url: `${TEST_MANAGER_RESOURCE}:${action}`, method: 'post', data });
      message.success(successText);
      await onTenantChanged();
      await loadReadiness();
      return resp;
    } catch (error) {
      message.error(errorText(error));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const runAudit = async () => {
    if (!tenant) return;
    setBusy('audit');
    try {
      const resp = await api.request<{ data?: TenantStoreAuditReport }>({
        url: `${TEST_MANAGER_RESOURCE}:auditTenantStore`,
        method: 'post',
        data: { tenantId: tenant.id },
      });
      setAudit(unwrapBody<TenantStoreAuditReport>(resp));
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  if (!tenant) {
    return <Drawer open={false} onClose={onClose} />;
  }

  const connectorReady = hasRunnerConnector(tenant);
  const checks: Array<{ done: boolean; title: string; description: React.ReactNode }> = [
    {
      done: true,
      title: t('Tenant created'),
      description: <Typography.Text type="secondary">{formatDateTime(tenant.createdAt)}</Typography.Text>,
    },
    {
      done: tenant.schemaInitialized,
      title: t('PostgreSQL schema initialized'),
      description: (
        <Space wrap>
          <Typography.Text type="secondary">
            {tenant.schemaInitialized
              ? `${tenant.postgresSchema} · ${formatDateTime(tenant.lastSchemaSyncAt)}`
              : t('Creates the schema and applies the DDL baseline.')}
          </Typography.Text>
          <Button
            size="small"
            type={tenant.schemaInitialized ? 'default' : 'primary'}
            icon={<SyncOutlined />}
            loading={busy === 'schema'}
            onClick={() =>
              callAction(
                'schema',
                'initTenantSchema',
                { tenantId: tenant.id },
                t('Schema initialized and external datasource synced'),
              )
            }
          >
            {tenant.schemaInitialized ? t('Re-sync Schema') : t('Init / Sync Schema')}
          </Button>
        </Space>
      ),
    },
    {
      done: connectorReady,
      title: t('Runner connector configured'),
      description: connectorReady ? (
        <Space wrap>
          {tenant.executionWorkflowKey ? (
            <WorkflowBadge workflowKey={tenant.executionWorkflowKey} workflowByKey={workflowByKey} t={t} />
          ) : null}
          {tenant.runnerWebhookUrl ? <Tag color="cyan">{t('Outbound Webhook')}</Tag> : null}
          {tenant.playwrightStackId ? <Tag color="geekblue">{t('Portainer Test Stack')}</Tag> : null}
        </Space>
      ) : (
        <Space wrap>
          <Typography.Text type="secondary">{t('Tells the tenant how to execute test cases.')}</Typography.Text>
          <Button
            size="small"
            type="primary"
            icon={<ApartmentOutlined />}
            loading={busy === 'workflow'}
            onClick={() =>
              callAction(
                'workflow',
                'initRunnerWorkflow',
                { tenantId: tenant.id },
                t('Runner workflow initialized and linked'),
              )
            }
          >
            {t('Init Runner Workflow')}
          </Button>
          <Button size="small" onClick={() => onEdit(tenant)}>
            {t('Configure manually')}
          </Button>
        </Space>
      ),
    },
    {
      done: readiness.suites > 0 && readiness.cases > 0,
      title: t('Test catalog defined'),
      description: (
        <Space wrap>
          <Typography.Text type="secondary">
            {t('{{suites}} suite(s), {{cases}} case(s)', { suites: readiness.suites, cases: readiness.cases })}
          </Typography.Text>
          <Button size="small" icon={<PlusOutlined />} onClick={() => setTab('catalog')}>
            {t('Open catalog')}
          </Button>
        </Space>
      ),
    },
    {
      done: Boolean(readiness.latestRun),
      title: t('First test run'),
      description: readiness.latestRun ? (
        <Space wrap>
          <Typography.Text type="secondary">
            #{readiness.latestRun.id} · {formatDateTime(readiness.latestRun.createdAt)}
          </Typography.Text>
          {renderVerdictTag(readiness.latestRun.verdict)}
          <Button size="small" onClick={() => setTab('runs')}>
            {t('View runs')}
          </Button>
        </Space>
      ) : (
        <Button
          size="small"
          type="primary"
          icon={<PlayCircleOutlined />}
          disabled={!tenant.schemaInitialized || !connectorReady || readiness.cases === 0}
          onClick={() => setScope({ smokeOnly: false })}
        >
          {t('Dispatch All Suites')}
        </Button>
      ),
    },
  ];
  const firstPending = checks.findIndex((c) => !c.done);
  const allReady = firstPending === -1;

  const overview = (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {!tenant.enabled ? <Alert type="warning" showIcon message={t('This tenant is disabled.')} /> : null}
      <Card size="small" title={allReady ? t('Setup complete') : t('Setup checklist')}>
        <Steps
          direction="vertical"
          size="small"
          current={allReady ? checks.length : firstPending}
          items={checks.map((c, index) => ({
            title: c.title,
            description: c.description,
            status: c.done ? 'finish' : index === firstPending ? 'process' : 'wait',
          }))}
        />
      </Card>

      <Card size="small" title={t('Configuration')}>
        <Descriptions size="small" column={2} bordered>
          <Descriptions.Item label={t('Tenant Key')}>
            <Typography.Text code copyable>
              {tenant.key}
            </Typography.Text>
          </Descriptions.Item>
          <Descriptions.Item label={t('Isolation Mode')}>
            {tenant.isolationMode === 'postgres_database'
              ? t('Separate Postgres Database')
              : t('Isolated Postgres Schema (Shared Connection)')}
          </Descriptions.Item>
          <Descriptions.Item label={t('Base PostgreSQL Connection')}>
            {tenant.sourceConnectionKey || t('Main database')}
          </Descriptions.Item>
          <Descriptions.Item label={t('PostgreSQL Schema Name')}>
            <Tag color="geekblue">{tenant.postgresSchema}</Tag>
            {tenant.postgresDatabase ? <Tag>{tenant.postgresDatabase}</Tag> : null}
          </Descriptions.Item>
          <Descriptions.Item label={t('Git Branch')}>{tenant.gitBranch || '-'}</Descriptions.Item>
          <Descriptions.Item label={t('Target Base URL')}>{tenant.targetBaseUrl || '-'}</Descriptions.Item>
          <Descriptions.Item label={t('Auto-run on Portainer Deploy')}>
            {tenant.autoRunOnDeploy ? <Tag color="green">{t('On')}</Tag> : <Tag>{t('Off')}</Tag>}
            {(tenant.autoRunSuiteTags || []).map((tag) => (
              <Tag key={tag}>{tag}</Tag>
            ))}
          </Descriptions.Item>
          <Descriptions.Item label={t('Flaky Auto-Retry')}>{tenant.flakyAutoRetryCount ?? 0}</Descriptions.Item>
          <Descriptions.Item label={t('Allowed Roles')} span={2}>
            {(tenant.allowedRoles || []).length > 0
              ? (tenant.allowedRoles || []).map((r) => <Tag key={r}>{r}</Tag>)
              : t('All signed-in users')}
          </Descriptions.Item>
          {tenant.description ? (
            <Descriptions.Item label={t('Description')} span={2}>
              {tenant.description}
            </Descriptions.Item>
          ) : null}
        </Descriptions>
      </Card>

      <Card
        size="small"
        title={t('Metadata store integrity')}
        extra={
          <Button size="small" icon={<SafetyCertificateOutlined />} loading={busy === 'audit'} onClick={runAudit}>
            {t('Run audit')}
          </Button>
        }
      >
        {audit ? (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Alert
              type={audit.healthy ? 'success' : 'error'}
              showIcon
              message={audit.healthy ? t('Store is healthy') : t('Store has inconsistencies')}
              description={
                audit.externalStoreActive
                  ? t('Catalog and history are stored in the external PostgreSQL data source.')
                  : t('Catalog and history are stored in the main database.')
              }
            />
            <Table
              size="small"
              pagination={false}
              rowKey="name"
              dataSource={Object.entries(audit.collections).map(([name, v]) => ({ name, ...v }))}
              columns={[
                { title: t('Collection'), dataIndex: 'name' },
                { title: t('Main DB'), dataIndex: 'mainCount', width: 90 },
                { title: t('External'), dataIndex: 'externalCount', width: 90 },
                {
                  title: t('Migration'),
                  dataIndex: 'checkpointStatus',
                  width: 120,
                  render: (s: string) => (
                    <Tag color={s === 'conflict' ? 'red' : s === 'done' ? 'green' : 'default'}>{s}</Tag>
                  ),
                },
              ]}
            />
            {audit.orphanOutboxRunIds.length + audit.missingOutboxRunIds.length > 0 ? (
              <Typography.Text type="warning">
                {t('Outbox mismatches')}: {[...audit.orphanOutboxRunIds, ...audit.missingOutboxRunIds].join(', ')}
              </Typography.Text>
            ) : null}
          </Space>
        ) : (
          <Typography.Text type="secondary">
            {t('Compares record counts between the main database and the tenant store.')}
          </Typography.Text>
        )}
      </Card>
    </Space>
  );

  return (
    <Drawer
      open
      width="min(1200px, 92vw)"
      onClose={onClose}
      title={
        <Space wrap>
          <span>{tenant.name}</span>
          <Typography.Text type="secondary" code>
            {tenant.key}
          </Typography.Text>
          {tenant.schemaInitialized ? (
            <Tag color="success">{t('Schema Initialized')}</Tag>
          ) : (
            <Tag color="warning">{t('Not Initialized')}</Tag>
          )}
        </Space>
      }
      extra={
        <Button icon={<EditOutlined />} onClick={() => onEdit(tenant)}>
          {t('Edit')}
        </Button>
      }
    >
      {scope && (
        <RunPreviewModal
          tenant={tenant}
          scope={scope}
          onClose={() => setScope(null)}
          onQueued={(id) => {
            setScope(null);
            setInitialRunId(id);
            setTab('runs');
            loadReadiness().catch(() => undefined);
          }}
        />
      )}
      <Tabs
        activeKey={tab}
        onChange={setTab}
        destroyInactiveTabPane
        items={[
          { key: 'overview', label: t('Overview'), children: overview },
          {
            key: 'catalog',
            label: t('Suites, Cases & Datasets'),
            children: (
              <CatalogSection
                tenant={tenant}
                integrations={integrations}
                onChanged={() => {
                  loadReadiness().catch(() => undefined);
                }}
              />
            ),
          },
          {
            key: 'runs',
            label: t('Runs & Diff Workbench'),
            children: (
              <TestPipelineMonitorView
                key={tenant.id}
                workbench
                initialRunId={initialRunId}
                tenantKey={tenant.key}
                autoRefreshSec={15}
              />
            ),
          },
        ]}
      />
    </Drawer>
  );
};
