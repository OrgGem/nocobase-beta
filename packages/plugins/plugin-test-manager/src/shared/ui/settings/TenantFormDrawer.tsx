/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Steps,
  Switch,
  Typography,
  message,
} from 'antd';
import React, { useEffect, useRef, useState } from 'react';
import { TEST_MANAGER_RESOURCE, TEST_TENANTS_COLLECTION } from '../../constants';
import { useTestManagerRuntime } from '../../runtime-context';
import type { SavedPostgresSourceSummary, TestTenantRecord } from '../../types';
import {
  IDENTIFIER_PATTERN,
  PG_SCHEMA_PATTERN,
  errorText,
  hasRunnerConnector,
  isReservedSchema,
  unwrapBody,
  type IntegrationsMetaPayload,
} from '../utils';

export interface TenantFormDrawerProps {
  open: boolean;
  tenant: TestTenantRecord | null;
  pgSources: SavedPostgresSourceSummary[];
  integrations: IntegrationsMetaPayload;
  onClose: () => void;
  /** Called after a successful save with the saved tenant id. */
  onSaved: (tenantId: number, created: boolean) => void;
}

const STEP_FIELDS: string[][] = [
  ['key', 'name', 'description', 'enabled'],
  ['isolationMode', 'sourceConnectionKey', 'postgresSchema', 'postgresDatabase', 'ddlSql'],
  [
    'executionWorkflowKey',
    'runnerWebhookUrl',
    'targetBaseUrl',
    'playwrightEndpointId',
    'playwrightStackId',
    'playwrightWaitMode',
    'callbackToken',
  ],
  [
    'gitRepositoryId',
    'gitBranch',
    'portainerPipelineId',
    'autoRunOnDeploy',
    'autoRunSuiteTags',
    'ephemeralSchemaPerRun',
    'autoDiscoverCases',
    'cancelSupersededRuns',
    'flakyAutoRetryCount',
    'allowedRoles',
  ],
];

const CREATE_DEFAULTS = {
  enabled: true,
  isolationMode: 'postgres_schema',
  autoRunOnDeploy: true,
  ephemeralSchemaPerRun: false,
  autoDiscoverCases: true,
  cancelSupersededRuns: true,
  flakyAutoRetryCount: 0,
  playwrightWaitMode: 'callback',
  autoRunSuiteTags: ['smoke'],
  allowedRoles: [],
};

export const TenantFormDrawer: React.FC<TenantFormDrawerProps> = ({
  open,
  tenant,
  pgSources,
  integrations,
  onClose,
  onSaved,
}) => {
  const { api, t } = useTestManagerRuntime();
  const [form] = Form.useForm();
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [initSchemaAfter, setInitSchemaAfter] = useState(true);
  const [initWorkflowAfter, setInitWorkflowAfter] = useState(true);
  const schemaTouched = useRef(false);
  const isEdit = Boolean(tenant);

  const isolationMode = Form.useWatch('isolationMode', form);
  const workflowKey = Form.useWatch('executionWorkflowKey', form);
  const webhookUrl = Form.useWatch('runnerWebhookUrl', form);
  const stackId = Form.useWatch('playwrightStackId', form);
  const connectorPicked = hasRunnerConnector({
    executionWorkflowKey: workflowKey,
    runnerWebhookUrl: webhookUrl,
    playwrightStackId: stackId,
  });

  useEffect(() => {
    if (!open) return;
    setStep(0);
    schemaTouched.current = isEdit;
    form.resetFields();
    if (tenant) {
      form.setFieldsValue({
        ...tenant,
        allowedRoles: Array.isArray(tenant.allowedRoles) ? tenant.allowedRoles : [],
        autoRunSuiteTags: Array.isArray(tenant.autoRunSuiteTags) ? tenant.autoRunSuiteTags : [],
      });
    } else {
      form.setFieldsValue(CREATE_DEFAULTS);
      setInitSchemaAfter(true);
      setInitWorkflowAfter(true);
    }
  }, [form, isEdit, open, tenant]);

  const onKeyChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (schemaTouched.current) return;
    const key = e.target.value.trim().toLowerCase();
    form.setFieldValue('postgresSchema', key ? `test_${key}`.slice(0, 63) : '');
  };

  const goNext = async () => {
    try {
      await form.validateFields(STEP_FIELDS[step]);
      setStep((s) => Math.min(s + 1, STEP_FIELDS.length - 1));
    } catch {
      // Validation messages render inline.
    }
  };

  const jumpToFirstInvalidStep = (fieldName: unknown) => {
    const name = Array.isArray(fieldName) ? String(fieldName[0]) : String(fieldName);
    const idx = STEP_FIELDS.findIndex((fields) => fields.includes(name));
    if (idx >= 0) setStep(idx);
  };

  const runPostCreateInit = async (tenantId: number) => {
    if (initSchemaAfter) {
      try {
        await api.request({ url: `${TEST_MANAGER_RESOURCE}:initTenantSchema`, method: 'post', data: { tenantId } });
        message.success(t('Schema initialized and external datasource synced'));
      } catch (error) {
        message.warning(`${t('Schema initialization failed')}: ${errorText(error)}`);
      }
    }
    if (initWorkflowAfter && !connectorPicked) {
      try {
        await api.request({ url: `${TEST_MANAGER_RESOURCE}:initRunnerWorkflow`, method: 'post', data: { tenantId } });
        message.success(t('Runner workflow initialized and linked'));
      } catch (error) {
        message.warning(`${t('Runner workflow initialization failed')}: ${errorText(error)}`);
      }
    }
  };

  const handleSave = async () => {
    let values: Record<string, unknown>;
    try {
      values = (await form.validateFields()) as Record<string, unknown>;
    } catch (error) {
      const first = (error as { errorFields?: Array<{ name: unknown }> })?.errorFields?.[0];
      if (first) jumpToFirstInvalidStep(first.name);
      return;
    }
    const payload: Record<string, unknown> = { ...values };
    if (payload.isolationMode !== 'postgres_database') {
      payload.postgresDatabase = null;
    }
    setSaving(true);
    try {
      if (tenant) {
        await api.request({
          url: `${TEST_TENANTS_COLLECTION}:update`,
          method: 'post',
          params: { filterByTk: tenant.id },
          data: payload,
        });
        message.success(t('Tenant saved successfully'));
        onSaved(tenant.id, false);
      } else {
        const resp = await api.request<{ data?: TestTenantRecord }>({
          url: `${TEST_TENANTS_COLLECTION}:create`,
          method: 'post',
          data: payload,
        });
        const created = unwrapBody<TestTenantRecord>(resp);
        message.success(t('Tenant saved successfully'));
        if (created?.id) {
          await runPostCreateInit(created.id);
          onSaved(created.id, true);
        }
      }
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setSaving(false);
    }
  };

  const pane = (index: number): React.CSSProperties => ({ display: step === index ? 'block' : 'none' });
  const isLast = step === STEP_FIELDS.length - 1;

  const footer = (
    <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
      <Typography.Text type="secondary">
        {t('Step {{current}} of {{total}}', { current: step + 1, total: STEP_FIELDS.length })}
      </Typography.Text>
      <Space>
        <Button onClick={onClose}>{t('Cancel')}</Button>
        {step > 0 ? <Button onClick={() => setStep(step - 1)}>{t('Back')}</Button> : null}
        {!isLast ? (
          <Button type={isEdit ? 'default' : 'primary'} onClick={goNext}>
            {t('Next')}
          </Button>
        ) : null}
        {isEdit || isLast ? (
          <Button type="primary" loading={saving} onClick={handleSave}>
            {isEdit ? t('Save') : t('Create Tenant')}
          </Button>
        ) : null}
      </Space>
    </Flex>
  );

  return (
    <Drawer
      open={open}
      width="min(1040px, 92vw)"
      destroyOnClose={false}
      title={isEdit ? `${t('Edit Tenant')}: ${tenant?.name}` : t('Create Tenant')}
      onClose={onClose}
      footer={footer}
    >
      <Steps
        size="small"
        current={step}
        onChange={isEdit ? setStep : undefined}
        style={{ marginBottom: 24 }}
        items={[
          { title: t('Basics') },
          { title: t('Database') },
          { title: t('Execution') },
          { title: t('Automation & Access') },
        ]}
      />
      <Form form={form} layout="vertical" requiredMark="optional">
        <div style={pane(0)}>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            message={t(
              'A tenant is an isolated test environment: its own PostgreSQL schema, test catalog, runner and run history.',
            )}
          />
          <Flex gap={12}>
            <Form.Item
              style={{ flex: 1 }}
              name="key"
              label={t('Tenant Key')}
              tooltip={t('Lowercase identifier used in APIs and CI. Cannot be changed later.')}
              rules={[
                { required: true, message: t('Tenant Key is required') },
                { pattern: IDENTIFIER_PATTERN, message: t('Use lowercase letters, digits and underscores') },
                { max: 64 },
              ]}
            >
              <Input placeholder="qa_checkout" disabled={isEdit} onChange={onKeyChange} />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="name"
              label={t('Tenant Name')}
              rules={[{ required: true, message: t('Tenant Name is required') }, { max: 128 }]}
            >
              <Input placeholder="QA Checkout Team" />
            </Form.Item>
          </Flex>
          <Form.Item name="description" label={t('Description')}>
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </div>

        <div style={pane(1)}>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="isolationMode" label={t('Isolation Mode')}>
              <Select
                options={[
                  { label: t('Isolated Postgres Schema (Shared Connection)'), value: 'postgres_schema' },
                  { label: t('Separate Postgres Database'), value: 'postgres_database' },
                ]}
              />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="sourceConnectionKey"
              label={t('Base PostgreSQL Connection')}
              tooltip={t('Leave empty to use the main NocoBase database connection.')}
            >
              <Select
                allowClear
                placeholder={t('Main database')}
                notFoundContent={t('No external PostgreSQL data source found')}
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
              tooltip={t('Generated from the tenant key; edit to override.')}
              rules={[
                { required: true, message: t('PostgreSQL Schema Name is required') },
                { pattern: PG_SCHEMA_PATTERN, message: t('Use lowercase letters, digits and underscores') },
                {
                  validator: async (_r, value: string) => {
                    if (value && isReservedSchema(value)) throw new Error(t('This schema name is reserved'));
                  },
                },
              ]}
            >
              <Input
                placeholder="test_qa_checkout"
                onChange={() => {
                  schemaTouched.current = true;
                }}
              />
            </Form.Item>
            {isolationMode === 'postgres_database' ? (
              <Form.Item
                style={{ flex: 1 }}
                name="postgresDatabase"
                label={t('Override Database Name')}
                rules={[{ required: true, message: t('Database name is required for this isolation mode') }]}
              >
                <Input placeholder="qa_checkout_db" />
              </Form.Item>
            ) : null}
          </Flex>
          <Form.Item
            name="ddlSql"
            label={t('DDL SQL Baseline')}
            tooltip={t('Applied when the schema is initialized or synced. Use idempotent statements.')}
          >
            <Input.TextArea
              rows={5}
              style={{ fontFamily: 'monospace', fontSize: 12 }}
              placeholder="CREATE TABLE IF NOT EXISTS orders (id SERIAL PRIMARY KEY, code TEXT, total NUMERIC);"
            />
          </Form.Item>
        </div>

        <div style={pane(2)}>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            message={t('Choose how test cases are executed. Suites can override this connector.')}
            description={t(
              'Pick an existing runner workflow, an outbound webhook, or a Portainer Playwright stack. Leave all empty to create a managed runner workflow automatically.',
            )}
          />
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="executionWorkflowKey" label={t('Runner Workflow')}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder={t('Select runner workflow')}
                options={integrations.runnerWorkflows.map((wf) => ({
                  label: `${wf.title} (${wf.key})${wf.enabled ? '' : ` - ${t('Disabled')}`}`,
                  value: wf.key,
                }))}
              />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="runnerWebhookUrl"
              label={t('Outbound Runner Webhook URL')}
              rules={[{ type: 'url', message: t('Enter a valid URL') }]}
            >
              <Input placeholder="https://runner-service.internal/hooks/execute" />
            </Form.Item>
          </Flex>
          <Form.Item
            name="targetBaseUrl"
            label={t('Target Base URL')}
            tooltip={t('Base URL of the application under test, forwarded to runners.')}
            rules={[{ type: 'url', message: t('Enter a valid URL') }]}
          >
            <Input placeholder="http://staging-app:13000" />
          </Form.Item>
          <Typography.Text strong>{t('Portainer Test Stack')}</Typography.Text>
          <Flex gap={12} style={{ marginTop: 8 }}>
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
          <Form.Item
            name="callbackToken"
            label={t('Callback Secret Token')}
            tooltip={t('Runners must send this secret when posting results back. Leave unchanged to keep it.')}
          >
            <Input.Password autoComplete="new-password" placeholder={t('HMAC / Bearer secret for runner webhook')} />
          </Form.Item>
        </div>

        <div style={pane(3)}>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="gitRepositoryId" label={t('Git Repository')}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={integrations.gitRepos.map((repo) => ({ label: repo.name, value: repo.id }))}
                onChange={(id: number | undefined) => {
                  const repo = integrations.gitRepos.find((r) => r.id === id);
                  if (repo && !form.getFieldValue('gitBranch')) form.setFieldValue('gitBranch', repo.defaultBranch);
                }}
              />
            </Form.Item>
            <Form.Item style={{ flex: 1 }} name="gitBranch" label={t('Git Branch')}>
              <Input placeholder="staging" />
            </Form.Item>
          </Flex>
          <Flex gap={12}>
            <Form.Item style={{ flex: 1 }} name="portainerPipelineId" label={t('Portainer Git Pipeline')}>
              <Select
                allowClear
                options={integrations.portainerPipelines.map((p) => ({
                  label: `${p.name} (${p.branch})`,
                  value: p.id,
                }))}
              />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="autoRunSuiteTags"
              label={t('Auto-run Suite Tags')}
              tooltip={t('Suites with these tags run automatically after a deploy.')}
            >
              <Select mode="tags" tokenSeparators={[',']} placeholder="smoke" />
            </Form.Item>
          </Flex>
          <Flex gap={12} wrap="wrap">
            <Form.Item
              style={{ flex: 1, minWidth: 160 }}
              name="autoRunOnDeploy"
              label={t('Auto-run on Portainer Deploy')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            <Form.Item
              style={{ flex: 1, minWidth: 160 }}
              name="ephemeralSchemaPerRun"
              label={t('Ephemeral Schema per CI Run')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            <Form.Item
              style={{ flex: 1, minWidth: 160 }}
              name="autoDiscoverCases"
              label={t('Auto-discover CI Cases')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
            <Form.Item
              style={{ flex: 1, minWidth: 160 }}
              name="cancelSupersededRuns"
              label={t('Cancel Superseded PR Runs')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>
          </Flex>
          <Flex gap={12}>
            <Form.Item
              style={{ width: 180 }}
              name="flakyAutoRetryCount"
              label={t('Flaky Auto-Retry')}
              tooltip={t('How many times a failed case is retried before it counts as failed (0-3).')}
            >
              <InputNumber style={{ width: '100%' }} min={0} max={3} />
            </Form.Item>
            <Form.Item
              style={{ flex: 1 }}
              name="allowedRoles"
              label={t('Allowed Roles')}
              tooltip={t('Roles that can see and run this tenant. Leave empty to allow every signed-in user.')}
            >
              <Select mode="tags" tokenSeparators={[',']} placeholder="qa_member, developer" />
            </Form.Item>
          </Flex>

          {!isEdit ? (
            <Alert
              type="success"
              style={{ marginTop: 8 }}
              message={t('After creating')}
              description={
                <Space direction="vertical" size={4}>
                  <Checkbox checked={initSchemaAfter} onChange={(e) => setInitSchemaAfter(e.target.checked)}>
                    {t('Initialize the PostgreSQL schema now')}
                  </Checkbox>
                  <Checkbox
                    checked={initWorkflowAfter && !connectorPicked}
                    disabled={connectorPicked}
                    onChange={(e) => setInitWorkflowAfter(e.target.checked)}
                  >
                    {connectorPicked
                      ? t('A runner connector is already selected')
                      : t('Create and link a managed runner workflow')}
                  </Checkbox>
                </Space>
              }
            />
          ) : null}
        </div>
      </Form>
    </Drawer>
  );
};
