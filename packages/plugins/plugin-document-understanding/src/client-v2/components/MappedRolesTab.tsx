// SPDX-License-Identifier: Apache-2.0
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Input,
  message,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useFlowContext } from '@nocobase/flow-engine';
import { useT } from '../locale';
import { errorMessage, unwrapData } from '../types';

export interface MappedRolePolicyRow {
  id: number;
  roleName: string;
  roleTitle: string;
  roleExists: boolean;
  enabled: boolean;
  tenantId: string;
  description: string;
  runtimeActions: string[];
  allowedBusinesses: string[];
  allowedActions: string[];
  allowedPipelineIds: number[];
  allowedPipelines: Array<{ id: number; name: string }>;
  lockedFields: string[];
  requestDefaultsCount: number;
  userCount: number;
  apiKeyCount: number;
  updatedAt: string | null;
  createdAt: string | null;
}

const RUNTIME_ACTIONS = [
  'upload',
  'submit',
  'read',
  'download',
  'cancel',
  'resume',
  'usage',
  'executePipeline',
] as const;

const RUNTIME_ACTION_COLORS: Record<string, string> = {
  upload: 'blue',
  submit: 'cyan',
  read: 'green',
  download: 'geekblue',
  cancel: 'orange',
  resume: 'gold',
  usage: 'purple',
  executePipeline: 'magenta',
};

export interface MappedRolesTabProps {
  onOpenRole: (roleName?: string) => void;
  onPolicyChanged?: () => void;
}

export const MappedRolesTab = ({ onOpenRole, onPolicyChanged }: MappedRolesTabProps) => {
  const { api } = useFlowContext();
  const t = useT();
  const [rows, setRows] = useState<MappedRolePolicyRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyRole, setBusyRole] = useState<string>();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled' | 'missing'>('all');
  const [tenantFilter, setTenantFilter] = useState<string>();
  const [actionFilter, setActionFilter] = useState<string>();
  const [businessFilter, setBusinessFilter] = useState<string>();
  const [pipelineFilter, setPipelineFilter] = useState<number>();

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    try {
      const response = await api.request({ url: 'docUnderstanding:listRolePolicies' });
      setRows(unwrapData<MappedRolePolicyRow[]>(response, []));
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    loadPolicies();
  }, [loadPolicies]);

  const handleToggle = async (record: MappedRolePolicyRow, enabled: boolean) => {
    setBusyRole(record.roleName);
    try {
      await api.request({
        url: 'docUnderstanding:toggleRolePolicy',
        method: 'POST',
        data: { roleName: record.roleName, enabled },
      });
      setRows((prev) => prev.map((item) => (item.roleName === record.roleName ? { ...item, enabled } : item)));
      message.success(t(enabled ? 'Role DU policy enabled' : 'Role DU policy disabled'));
      onPolicyChanged?.();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusyRole(undefined);
    }
  };

  const handleDelete = async (record: MappedRolePolicyRow) => {
    setBusyRole(record.roleName);
    try {
      await api.request({
        url: 'docUnderstanding:deleteRolePolicy',
        method: 'POST',
        data: { roleName: record.roleName },
      });
      setRows((prev) => prev.filter((item) => item.roleName !== record.roleName));
      message.success(t('Role mapping removed'));
      onPolicyChanged?.();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusyRole(undefined);
    }
  };

  const tenantOptions = useMemo(
    () =>
      [...new Set(rows.map((row) => row.tenantId).filter(Boolean))]
        .sort()
        .map((tenant) => ({ value: tenant, label: tenant })),
    [rows],
  );

  const businessOptions = useMemo(
    () =>
      [...new Set(rows.flatMap((row) => row.allowedBusinesses).filter(Boolean))]
        .sort()
        .map((biz) => ({ value: biz, label: biz })),
    [rows],
  );

  const pipelineOptions = useMemo(() => {
    const byId = new Map<number, string>();
    for (const row of rows) {
      for (const pipe of row.allowedPipelines || []) {
        if (!byId.has(pipe.id)) byId.set(pipe.id, pipe.name);
      }
    }
    return [...byId.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([id, name]) => ({ value: id, label: `#${id} — ${name}` }));
  }, [rows]);

  const filteredRows = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (keyword) {
        const haystack = [row.roleName, row.roleTitle, row.tenantId, row.description].join(' ').toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      if (statusFilter === 'active' && !row.enabled) return false;
      if (statusFilter === 'disabled' && row.enabled) return false;
      if (statusFilter === 'missing' && row.roleExists) return false;
      if (tenantFilter && row.tenantId !== tenantFilter) return false;
      if (actionFilter && !row.runtimeActions.includes(actionFilter)) return false;
      if (businessFilter && !row.allowedBusinesses.includes(businessFilter)) return false;
      if (pipelineFilter !== undefined && !row.allowedPipelineIds.includes(pipelineFilter)) return false;
      return true;
    });
  }, [rows, search, statusFilter, tenantFilter, actionFilter, businessFilter, pipelineFilter]);

  const activeCount = rows.filter((row) => row.enabled).length;
  const disabledCount = rows.length - activeCount;
  const missingCount = rows.filter((row) => !row.roleExists).length;
  const hasFilters = Boolean(
    search.trim() ||
      statusFilter !== 'all' ||
      tenantFilter ||
      actionFilter ||
      businessFilter ||
      pipelineFilter !== undefined,
  );

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setTenantFilter(undefined);
    setActionFilter(undefined);
    setBusinessFilter(undefined);
    setPipelineFilter(undefined);
  };

  const columns: ColumnsType<MappedRolePolicyRow> = [
    {
      title: t('Role'),
      dataIndex: 'roleName',
      width: 240,
      render: (_, record) => (
        <Space direction="vertical" size={2}>
          <Space size={6} wrap>
            <Typography.Text strong>{record.roleTitle || record.roleName}</Typography.Text>
            <Tag>{record.roleName}</Tag>
            {!record.roleExists && <Tag color="red">{t('Missing NocoBase role')}</Tag>}
          </Space>
          {record.description && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {record.description}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: t('Status'),
      dataIndex: 'enabled',
      width: 150,
      render: (_, record) => (
        <Space onClick={(event) => event.stopPropagation()}>
          <Switch
            size="small"
            checked={record.enabled}
            loading={busyRole === record.roleName}
            disabled={!record.roleExists && !record.enabled}
            aria-label={`${t('Toggle DU policy')} ${record.roleName}`}
            onChange={(checked) => handleToggle(record, checked)}
          />
          <Tag color={record.enabled ? 'success' : 'default'}>{t(record.enabled ? 'Active' : 'Inactive')}</Tag>
        </Space>
      ),
    },
    {
      title: t('Tenant ID'),
      dataIndex: 'tenantId',
      width: 150,
      render: (value: string) => <Tag color="processing">{value}</Tag>,
    },
    {
      title: t('Active DU features'),
      dataIndex: 'runtimeActions',
      width: 290,
      render: (actions: string[]) =>
        actions.length > 0 ? (
          <Space size={[4, 4]} wrap>
            {actions.map((action) => (
              <Tag key={action} color={RUNTIME_ACTION_COLORS[action] || 'default'}>
                {t(`DU permission ${action}`)}
              </Tag>
            ))}
          </Space>
        ) : (
          <Typography.Text type="secondary">{t('No runtime permissions')}</Typography.Text>
        ),
    },
    {
      title: t('Businesses & Pipelines'),
      key: 'scope',
      width: 250,
      render: (_, record) => (
        <Space direction="vertical" size={4}>
          {record.allowedBusinesses.length > 0 && (
            <Space size={[4, 4]} wrap>
              {record.allowedBusinesses.map((biz) => (
                <Tag key={biz}>{biz}</Tag>
              ))}
            </Space>
          )}
          {record.allowedPipelines.length > 0 && (
            <Space size={[4, 4]} wrap>
              {record.allowedPipelines.map((pipe) => (
                <Tag key={pipe.id} color="volcano">
                  #{pipe.id} {pipe.name}
                </Tag>
              ))}
            </Space>
          )}
          {record.allowedBusinesses.length === 0 && record.allowedPipelines.length === 0 && (
            <Typography.Text type="secondary">{t('No business or pipeline scope')}</Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: t('Bindings'),
      key: 'bindings',
      width: 140,
      render: (_, record) => (
        <Space direction="vertical" size={2}>
          <Typography.Text style={{ fontSize: 12 }}>
            {t('Users')}: <strong>{record.userCount}</strong>
          </Typography.Text>
          <Typography.Text style={{ fontSize: 12 }}>
            {t('API keys')}: <strong>{record.apiKeyCount}</strong>
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Updated'),
      dataIndex: 'updatedAt',
      width: 160,
      render: (value: string | null) =>
        value ? (
          <Tooltip title={value}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {new Date(value).toLocaleString()}
            </Typography.Text>
          </Tooltip>
        ) : (
          '—'
        ),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 155,
      fixed: 'right',
      render: (_, record) => (
        <Space onClick={(event) => event.stopPropagation()}>
          <Button type="link" size="small" onClick={() => onOpenRole(record.roleName)}>
            {t('Configure')}
          </Button>
          <Popconfirm
            title={t('Remove this role mapping from Document Understanding?')}
            description={t('This removes the DU policy and revokes DU runtime permissions from the NocoBase role.')}
            onConfirm={() => handleDelete(record)}
          >
            <Button type="link" size="small" danger loading={busyRole === record.roleName}>
              {t('Remove')}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {missingCount > 0 && (
        <Alert
          type="warning"
          showIcon
          message={t('Some mapped roles no longer exist in NocoBase')}
          description={t('Remove orphaned mappings or recreate the NocoBase role before enabling them again.')}
        />
      )}

      <Card
        title={
          <Space wrap>
            <span>{t('Mapped DU roles')}</span>
            <Tag>{`${t('Total')}: ${rows.length}`}</Tag>
            <Tag color="success">{`${t('Active')}: ${activeCount}`}</Tag>
            <Tag>{`${t('Inactive')}: ${disabledCount}`}</Tag>
          </Space>
        }
        extra={
          <Space wrap>
            <Button onClick={loadPolicies} loading={loading}>
              {t('Refresh')}
            </Button>
            <Button type="primary" onClick={() => onOpenRole(undefined)}>
              {t('+ Map NocoBase role')}
            </Button>
          </Space>
        }
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text type="secondary">
            {t('Click any row to open full permissions and integration settings for that role.')}
          </Typography.Text>

          <Space wrap style={{ width: '100%' }}>
            <Input.Search
              allowClear
              aria-label={t('Search mapped roles')}
              placeholder={t('Search role, tenant, or note')}
              style={{ width: 240 }}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Select
              aria-label={t('Filter by status')}
              style={{ width: 170 }}
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: t('All statuses') },
                { value: 'active', label: t('Active') },
                { value: 'disabled', label: t('Inactive') },
                { value: 'missing', label: t('Missing NocoBase role') },
              ]}
            />
            <Select
              allowClear
              showSearch
              aria-label={t('Filter by tenant')}
              placeholder={t('Tenant ID')}
              style={{ width: 170 }}
              value={tenantFilter}
              onChange={setTenantFilter}
              options={tenantOptions}
            />
            <Select
              allowClear
              showSearch
              aria-label={t('Filter by active feature')}
              placeholder={t('Active DU features')}
              style={{ width: 200 }}
              value={actionFilter}
              onChange={setActionFilter}
              optionFilterProp="label"
              options={RUNTIME_ACTIONS.map((action) => ({
                value: action,
                label: t(`DU permission ${action}`),
              }))}
            />
            <Select
              allowClear
              showSearch
              aria-label={t('Filter by business')}
              placeholder={t('Allowed businesses')}
              style={{ width: 180 }}
              value={businessFilter}
              onChange={setBusinessFilter}
              options={businessOptions}
            />
            <Select
              allowClear
              showSearch
              aria-label={t('Filter by pipeline')}
              placeholder={t('Pipeline')}
              style={{ width: 200 }}
              value={pipelineFilter}
              onChange={setPipelineFilter}
              optionFilterProp="label"
              options={pipelineOptions}
            />
            {hasFilters && <Button onClick={resetFilters}>{t('Clear filters')}</Button>}
          </Space>

          <Table<MappedRolePolicyRow>
            rowKey="roleName"
            loading={loading}
            dataSource={filteredRows}
            columns={columns}
            scroll={{ x: 1320 }}
            pagination={{ pageSize: 10, showSizeChanger: true }}
            locale={{
              emptyText: t('No roles mapped to Document Understanding yet.'),
            }}
            onRow={(record) => ({
              onClick: () => onOpenRole(record.roleName),
              style: { cursor: 'pointer' },
            })}
          />
        </Space>
      </Card>
    </Space>
  );
};
