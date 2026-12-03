// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Dropdown,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { UploadFile } from 'antd/es/upload/interface';
import {
  CloudUploadOutlined,
  DeleteOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  StopOutlined,
  SyncOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import { formatBytes, useT } from './utils';

type ReloadTier = 'client-only' | 'server-hot-swap' | 'rolling-restart';
type PendingChangeKind = 'none' | 'client-only' | 'server-and-client' | 'schema-changed';
type HotReloadMode = 'auto' | 'client-only' | 'server-hot-swap';
type FilterCategory = 'all' | 'pending' | 'hot-reloadable' | 'restart-only';
type BatchItemStatus = 'deployed' | 'staged_new' | 'restart_required' | 'skipped' | 'failed';

interface PluginRecord {
  name: string;
  packageName?: string;
  displayName?: string;
  description?: string;
  version?: string;
  loadedVersion?: string;
  diskVersion?: string;
  enabled?: boolean;
  installed?: boolean;
  loaded?: boolean;
  protected?: boolean;
  reloadTier?: ReloadTier;
  pendingChanges?: PendingChangeKind;
  hotReloadContractSupported?: boolean;
  pureClientPlugin?: boolean;
  blockedReason?: string;
}

interface NodeAckItem {
  nodeId: string;
  hostname: string;
  role: string;
  status: 'reloaded' | 'skipped' | 'blocked' | 'failed';
  executedTier?: string;
  previousVersion?: string;
  currentVersion?: string;
  durationMs: number;
  message: string;
}

interface BatchDeployResultItem {
  fileName: string;
  name?: string;
  packageName?: string;
  previousVersion?: string | null;
  deployedVersion?: string;
  status: BatchItemStatus;
  resolvedTier?: ReloadTier;
  restartRequired: boolean;
  durationMs: number;
  message: string;
  error?: string;
  nodes?: NodeAckItem[];
}

interface BatchDeployResultRow extends BatchDeployResultItem {
  rowId: string;
}

interface OperationBanner {
  type: 'success' | 'warning' | 'error';
  title: string;
  detail?: string;
  restartRequired?: boolean;
  nodes?: NodeAckItem[];
  batchItems?: BatchDeployResultRow[];
  executionOrder?: string[];
}

interface DeployFormValues {
  autoReload: boolean;
  continueOnError: boolean;
  mode: HotReloadMode;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unwrapResponseData<T>(response: unknown): T | undefined {
  if (!isObjectRecord(response)) {
    return undefined;
  }
  const outerData = response.data;
  if (isObjectRecord(outerData) && 'data' in outerData) {
    return outerData.data as T;
  }
  return (outerData ?? response) as T;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (isObjectRecord(err)) {
    const response = isObjectRecord(err.response) ? err.response : undefined;
    const data = response && isObjectRecord(response.data) ? response.data : undefined;
    const errors = data && Array.isArray(data.errors) ? data.errors : undefined;
    const firstErr = errors && isObjectRecord(errors[0]) ? errors[0] : undefined;
    if (firstErr && typeof firstErr.message === 'string' && firstErr.message) {
      return firstErr.message;
    }
    if (typeof err.message === 'string' && err.message) {
      return err.message;
    }
  }
  return fallback;
}

export function PluginOperations() {
  const t = useT();
  const api = useApp().apiClient;
  const [loading, setLoading] = useState(false);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<FilterCategory>('all');
  const [plugins, setPlugins] = useState<PluginRecord[]>([]);
  const [banner, setBanner] = useState<OperationBanner | null>(null);
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [uploadList, setUploadList] = useState<UploadFile[]>([]);
  const [deployForm] = Form.useForm<DeployFormValues>();

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.request({ url: 'clusterManagerPlugins:list' });
      const unwrapped = unwrapResponseData<PluginRecord[] | { data?: PluginRecord[] }>(res);
      const list = Array.isArray(unwrapped)
        ? unwrapped
        : isObjectRecord(unwrapped) && Array.isArray(unwrapped.data)
          ? unwrapped.data
          : [];
      setPlugins(list);
    } catch (err: unknown) {
      message.error(getErrorMessage(err, t('Failed to load plugins')));
    } finally {
      setLoading(false);
    }
  }, [api, t]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const filteredPlugins = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return plugins.filter((plugin) => {
      if (tierFilter === 'pending' && (!plugin.pendingChanges || plugin.pendingChanges === 'none')) {
        return false;
      }
      if (
        tierFilter === 'hot-reloadable' &&
        plugin.reloadTier !== 'client-only' &&
        plugin.reloadTier !== 'server-hot-swap'
      ) {
        return false;
      }
      if (tierFilter === 'restart-only' && plugin.reloadTier !== 'rolling-restart') {
        return false;
      }
      if (!keyword) {
        return true;
      }
      return [plugin.name, plugin.packageName, plugin.displayName, plugin.description]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(keyword));
    });
  }, [plugins, search, tierFilter]);

  const totalUploadBytes = useMemo(
    () => uploadList.reduce((acc, item) => acc + (item.size || item.originFileObj?.size || 0), 0),
    [uploadList],
  );

  const handleHotReload = async (record: PluginRecord, mode: HotReloadMode = 'auto') => {
    const key = `${record.name}:hotReload`;
    setActionKey(key);
    try {
      const res = await api.request({
        url: 'clusterManagerPlugins:hotReload',
        method: 'post',
        data: { name: record.name, mode, scope: 'cluster' },
      });
      const summary = unwrapResponseData<{
        success?: boolean;
        resolvedTier?: ReloadTier;
        restartRequired?: boolean;
        fallbackReason?: string;
        nodes?: NodeAckItem[];
      }>(res);

      if (summary?.success) {
        setBanner({
          type: 'success',
          title: `${t('Hot reload succeeded')}: ${record.displayName || record.name} (${summary.resolvedTier || mode})`,
          nodes: summary.nodes,
        });
        message.success(t('Hot reload succeeded'));
      } else {
        setBanner({
          type: 'warning',
          title: `${t('Hot reload requires Rolling Restart')}: ${record.displayName || record.name}`,
          detail: summary?.fallbackReason,
          restartRequired: true,
          nodes: summary?.nodes,
        });
        message.warning(summary?.fallbackReason || t('Hot reload requires Rolling Restart'));
      }
      await fetchData();
    } catch (err: unknown) {
      const errMsg = getErrorMessage(err, t('Failed to hot reload plugin'));
      setBanner({
        type: 'error',
        title: t('Failed to hot reload plugin'),
        detail: errMsg,
      });
      message.error(errMsg);
    } finally {
      setActionKey(null);
    }
  };

  const handleRollingRestartCluster = async () => {
    setActionKey('cluster:rollingRestart');
    try {
      await api.request({
        url: 'clusterManagerCluster:restart',
        method: 'post',
        data: { hostname: '*', mode: 'hard' },
      });
      message.success(t('Rolling restart initiated across cluster nodes'));
      setBanner({
        type: 'success',
        title: t('Rolling restart initiated across cluster nodes'),
      });
    } catch (err: unknown) {
      message.error(getErrorMessage(err, t('Failed to trigger rolling restart')));
    } finally {
      setActionKey(null);
    }
  };

  const handleDeploySubmit = async () => {
    const validFiles = uploadList
      .map((item) => item.originFileObj)
      .filter((f): f is NonNullable<UploadFile['originFileObj']> => Boolean(f));

    if (validFiles.length === 0) {
      message.warning(t('Please select at least one .tgz plugin package file'));
      return;
    }

    const values = await deployForm.validateFields();
    const formData = new FormData();
    for (const file of validFiles) {
      formData.append('files', file, file.name);
    }
    formData.append('autoReload', String(values.autoReload));
    formData.append('continueOnError', String(values.continueOnError));
    formData.append('mode', values.mode);

    setDeploying(true);
    try {
      const res = await api.request({
        url: 'clusterManagerPlugins:deployPackages',
        method: 'post',
        data: formData,
      });
      const result = unwrapResponseData<{
        success?: boolean;
        partialSuccess?: boolean;
        total?: number;
        deployedCount?: number;
        restartRequiredCount?: number;
        failedCount?: number;
        restartRequired?: boolean;
        executionOrder?: string[];
        items?: BatchDeployResultItem[];
        message?: string;
      }>(res);

      const failedCount = result?.failedCount ?? 0;
      const restartNeeded = Boolean(result?.restartRequired);
      let bannerType: OperationBanner['type'] = 'success';
      if (failedCount > 0 && !result?.partialSuccess) {
        bannerType = 'error';
      } else if (failedCount > 0 || restartNeeded) {
        bannerType = 'warning';
      }

      setDeployModalOpen(false);
      setUploadList([]);
      setBanner({
        type: bannerType,
        title: t('Batch package deployment summary'),
        detail: result?.message,
        restartRequired: restartNeeded,
        batchItems: result?.items?.map((item, idx) => ({
          ...item,
          rowId: `${idx}-${item.fileName}`,
        })),
        executionOrder: result?.executionOrder,
      });

      if (failedCount === 0) {
        message.success(result?.message || t('Package deployed'));
      } else {
        message.warning(result?.message || t('Batch deployment finished with errors'));
      }
      await fetchData();
    } catch (err: unknown) {
      message.error(getErrorMessage(err, t('Failed to deploy plugin package')));
    } finally {
      setDeploying(false);
    }
  };

  const handleForceDisable = async (record: PluginRecord) => {
    const key = `${record.name}:disable`;
    setActionKey(key);
    try {
      const res = await api.request({
        url: 'clusterManagerPlugins:forceDisable',
        method: 'post',
        data: { name: record.name },
      });
      const payload = unwrapResponseData<{ message?: string }>(res);
      message.success(payload?.message || t('Plugin force disabled'));
      await fetchData();
    } catch (err: unknown) {
      message.error(getErrorMessage(err, t('Failed to force disable plugin')));
    } finally {
      setActionKey(null);
    }
  };

  const handleForceRemove = async (record: PluginRecord) => {
    const key = `${record.name}:remove`;
    setActionKey(key);
    try {
      const res = await api.request({
        url: 'clusterManagerPlugins:forceRemove',
        method: 'post',
        data: { name: record.name },
      });
      const payload = unwrapResponseData<{ message?: string }>(res);
      message.success(payload?.message || t('Plugin force removed'));
      await fetchData();
    } catch (err: unknown) {
      message.error(getErrorMessage(err, t('Failed to force remove plugin')));
    } finally {
      setActionKey(null);
    }
  };

  const renderReloadTierTag = (record: PluginRecord) => {
    if (record.reloadTier === 'client-only') {
      return <Tag color="success">{t('Client Refresh')}</Tag>;
    }
    if (record.reloadTier === 'server-hot-swap') {
      return <Tag color="geekblue">{t('Hot-Swap')}</Tag>;
    }
    const tag = <Tag color="orange">{t('Rolling Restart')}</Tag>;
    return record.blockedReason ? <Tooltip title={record.blockedReason}>{tag}</Tooltip> : tag;
  };

  const renderPendingChangeTag = (pending?: PendingChangeKind) => {
    if (!pending || pending === 'none') {
      return null;
    }
    if (pending === 'client-only') {
      return <Tag color="cyan">{t('Client update on disk')}</Tag>;
    }
    if (pending === 'server-and-client') {
      return <Tag color="gold">{t('Server update on disk')}</Tag>;
    }
    return <Tag color="volcano">{t('Schema changed on disk')}</Tag>;
  };

  const renderBatchItemStatusTag = (status: BatchItemStatus) => {
    if (status === 'deployed') {
      return <Tag color="success">{t('Hot-Deployed')}</Tag>;
    }
    if (status === 'staged_new') {
      return <Tag color="processing">{t('Staged (New)')}</Tag>;
    }
    if (status === 'restart_required') {
      return <Tag color="warning">{t('Unpacked — Needs Restart')}</Tag>;
    }
    if (status === 'skipped') {
      return <Tag color="default">{t('Skipped')}</Tag>;
    }
    return <Tag color="error">{t('Failed (Ignored)')}</Tag>;
  };

  const batchReportColumns: ColumnsType<BatchDeployResultRow> = [
    {
      title: t('Plugin'),
      key: 'pkg',
      width: 260,
      render: (_: unknown, item: BatchDeployResultItem) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{item.packageName || item.fileName}</Typography.Text>
          {item.packageName && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {item.fileName}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: t('Version'),
      key: 'ver',
      width: 150,
      render: (_: unknown, item: BatchDeployResultItem) => {
        if (!item.deployedVersion) {
          return '-';
        }
        if (item.previousVersion && item.previousVersion !== item.deployedVersion) {
          return `${item.previousVersion} → ${item.deployedVersion}`;
        }
        return item.deployedVersion;
      },
    },
    {
      title: t('Status'),
      key: 'status',
      width: 190,
      render: (_: unknown, item: BatchDeployResultItem) => (
        <Space wrap size={[4, 4]}>
          {renderBatchItemStatusTag(item.status)}
          {item.resolvedTier && <Tag>{item.resolvedTier}</Tag>}
        </Space>
      ),
    },
    {
      title: t('Details'),
      key: 'details',
      render: (_: unknown, item: BatchDeployResultItem) => (
        <Space direction="vertical" size={2}>
          <Typography.Text type={item.status === 'failed' ? 'danger' : undefined} style={{ fontSize: 12 }}>
            {`${item.message} (${item.durationMs}ms)`}
          </Typography.Text>
          {item.nodes && item.nodes.length > 0 && (
            <Space wrap size={[4, 2]}>
              {item.nodes.map((node) => (
                <Tag
                  key={node.nodeId}
                  color={node.status === 'reloaded' ? 'success' : node.status === 'skipped' ? 'default' : 'error'}
                  style={{ fontSize: 11 }}
                >
                  {`${node.hostname}: ${node.status} (${node.durationMs}ms)`}
                </Tag>
              ))}
            </Space>
          )}
        </Space>
      ),
    },
  ];

  const openDeployModal = () => {
    deployForm.setFieldsValue({
      autoReload: true,
      continueOnError: true,
      mode: 'auto',
    });
    setUploadList([]);
    setDeployModalOpen(true);
  };

  const columns: ColumnsType<PluginRecord> = [
    {
      title: t('Plugin'),
      dataIndex: 'displayName',
      key: 'displayName',
      render: (_: string | undefined, record: PluginRecord) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{record.displayName || record.name}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {record.packageName || record.name}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('Name'),
      dataIndex: 'name',
      key: 'name',
      width: 200,
      render: (name: string) => <code style={{ fontSize: 12 }}>{name}</code>,
    },
    {
      title: t('Status'),
      key: 'status',
      width: 240,
      render: (_: unknown, record: PluginRecord) => (
        <Space wrap size={[4, 4]}>
          <Tag color={record.enabled ? 'green' : 'default'}>{record.enabled ? t('Enabled') : t('Disabled')}</Tag>
          <Tag color={record.installed ? 'blue' : 'default'}>
            {record.installed ? t('Installed') : t('Not installed')}
          </Tag>
          <Tag color={record.loaded ? 'processing' : 'default'}>{record.loaded ? t('Loaded') : t('Not loaded')}</Tag>
          {record.protected && <Tag color="red">{t('Protected')}</Tag>}
        </Space>
      ),
    },
    {
      title: t('Reload Mode'),
      key: 'reloadTier',
      width: 190,
      render: (_: unknown, record: PluginRecord) => (
        <Space direction="vertical" size={2}>
          {renderReloadTierTag(record)}
          {renderPendingChangeTag(record.pendingChanges)}
        </Space>
      ),
    },
    {
      title: t('Version'),
      dataIndex: 'version',
      key: 'version',
      width: 140,
      render: (version: string | undefined, record: PluginRecord) => {
        const activeVer = record.loadedVersion || version || '-';
        if (record.diskVersion && record.loadedVersion && record.diskVersion !== record.loadedVersion) {
          return (
            <Space direction="vertical" size={0}>
              <Typography.Text>{activeVer}</Typography.Text>
              <Typography.Text type="warning" style={{ fontSize: 12 }}>
                {`→ ${record.diskVersion}`}
              </Typography.Text>
            </Space>
          );
        }
        return activeVer;
      },
    },
    {
      title: t('Description'),
      dataIndex: 'description',
      key: 'description',
      ellipsis: true,
      render: (description: string | undefined) => description || '-',
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 360,
      render: (_: unknown, record: PluginRecord) => {
        const labelTarget = record.displayName || record.name;
        const canHotReload = Boolean(record.enabled) && !record.protected && record.pendingChanges !== 'schema-changed';

        const menuItems = [
          {
            key: 'client-only',
            label: t('Refresh client bundle only'),
            onClick: () => {
              handleHotReload(record, 'client-only');
            },
          },
          ...(record.hotReloadContractSupported
            ? [
                {
                  key: 'server-hot-swap',
                  label: t('Hot-swap server & client'),
                  onClick: () => {
                    handleHotReload(record, 'server-hot-swap');
                  },
                },
              ]
            : []),
        ];

        return (
          <Space wrap size={4}>
            <Space.Compact size="small">
              <Button
                size="small"
                type={record.pendingChanges && record.pendingChanges !== 'none' ? 'primary' : 'default'}
                icon={<ThunderboltOutlined />}
                disabled={!canHotReload}
                loading={actionKey === `${record.name}:hotReload`}
                aria-label={`${t('Hot reload')} ${labelTarget}`}
                onClick={() => {
                  handleHotReload(record, 'auto');
                }}
              >
                {t('Hot reload')}
              </Button>
              <Dropdown menu={{ items: menuItems }} disabled={!canHotReload} trigger={['click']}>
                <Button
                  size="small"
                  icon={<DownOutlined />}
                  disabled={!canHotReload}
                  aria-label={`${t('Hot reload options')} ${labelTarget}`}
                />
              </Dropdown>
            </Space.Compact>

            <Popconfirm
              title={t('Force disable this plugin?')}
              description={t(
                'This updates the plugin registry directly. Restart or reload is required to fully unload runtime hooks.',
              )}
              disabled={record.protected || !record.enabled}
              onConfirm={() => handleForceDisable(record)}
              okText={t('Force disable')}
              cancelText={t('Cancel')}
            >
              <Button
                size="small"
                icon={<StopOutlined />}
                disabled={record.protected || !record.enabled}
                loading={actionKey === `${record.name}:disable`}
                aria-label={`${t('Force disable')} ${labelTarget}`}
              >
                {t('Force disable')}
              </Button>
            </Popconfirm>

            <Popconfirm
              title={t('Force remove this plugin?')}
              description={t(
                'This removes the plugin registry record. Package files are not deleted. Restart or reload is required.',
              )}
              disabled={record.protected}
              onConfirm={() => handleForceRemove(record)}
              okText={t('Force remove')}
              cancelText={t('Cancel')}
            >
              <Button
                size="small"
                danger
                icon={<DeleteOutlined />}
                disabled={record.protected}
                loading={actionKey === `${record.name}:remove`}
                aria-label={`${t('Force remove')} ${labelTarget}`}
              >
                {t('Force remove')}
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  return (
    <Spin spinning={loading}>
      <Space direction="vertical" style={{ width: '100%' }} size="middle">
        <Alert
          type="warning"
          showIcon
          icon={<ExclamationCircleOutlined />}
          message={t('Per-plugin hot reload & emergency registry operations')}
          description={t(
            'Client Refresh updates frontend bundles immediately without reloading backend plugins. Hot-Swap reloads individual server plugins that implement HotReloadablePlugin when no database schema changes exist.',
          )}
        />

        {banner && (
          <div
            role={banner.type === 'error' ? 'alert' : 'status'}
            aria-live={banner.type === 'error' ? 'assertive' : 'polite'}
          >
            <Alert
              type={banner.type}
              showIcon
              closable
              onClose={() => setBanner(null)}
              message={banner.title}
              description={
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {banner.detail && <Typography.Text>{banner.detail}</Typography.Text>}
                  {banner.executionOrder && banner.executionOrder.length > 1 && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {`${t('Execution order')}: ${banner.executionOrder.join(' → ')}`}
                    </Typography.Text>
                  )}
                  {banner.nodes && banner.nodes.length > 0 && (
                    <Space wrap size={[6, 4]}>
                      {banner.nodes.map((node) => (
                        <Tag
                          key={node.nodeId}
                          color={
                            node.status === 'reloaded' ? 'success' : node.status === 'skipped' ? 'default' : 'error'
                          }
                        >
                          {`${node.hostname} (${node.role}): ${node.status} in ${node.durationMs}ms`}
                        </Tag>
                      ))}
                    </Space>
                  )}
                  {banner.batchItems && banner.batchItems.length > 0 && (
                    <Table<BatchDeployResultRow>
                      rowKey="rowId"
                      size="small"
                      pagination={false}
                      dataSource={banner.batchItems}
                      columns={batchReportColumns}
                    />
                  )}
                </Space>
              }
              action={
                banner.restartRequired ? (
                  <Popconfirm
                    title={t('Trigger Rolling Restart across all app nodes?')}
                    onConfirm={handleRollingRestartCluster}
                    okText={t('Rolling Restart')}
                    cancelText={t('Cancel')}
                  >
                    <Button
                      size="small"
                      type="primary"
                      icon={<SyncOutlined />}
                      loading={actionKey === 'cluster:rollingRestart'}
                    >
                      {t('Rolling Restart')}
                    </Button>
                  </Popconfirm>
                ) : undefined
              }
            />
          </div>
        )}

        <Space wrap>
          <Button icon={<ReloadOutlined />} onClick={fetchData}>
            {t('Refresh')}
          </Button>
          <Button type="primary" icon={<CloudUploadOutlined />} onClick={openDeployModal}>
            {t('Upload & Deploy (.tgz)')}
          </Button>
          <Select<FilterCategory>
            value={tierFilter}
            onChange={setTierFilter}
            style={{ width: 220 }}
            aria-label={t('Filter by reload capability')}
            options={[
              { value: 'all', label: t('All plugins') },
              { value: 'pending', label: t('Pending updates on disk') },
              { value: 'hot-reloadable', label: t('Supports Hot-Reload') },
              { value: 'restart-only', label: t('Requires Rolling Restart') },
            ]}
          />
          <Input.Search
            allowClear
            placeholder={t('Search plugins')}
            aria-label={t('Search plugins')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            style={{ width: 300 }}
          />
        </Space>

        <Table<PluginRecord>
          rowKey="name"
          size="small"
          dataSource={filteredPlugins}
          columns={columns}
          pagination={{ pageSize: 20 }}
          scroll={{ x: 1300 }}
        />

        <Modal
          title={t('Upload & Hot-Deploy Plugin (.tgz)')}
          open={deployModalOpen}
          width={640}
          onCancel={() => {
            if (!deploying) {
              setDeployModalOpen(false);
            }
          }}
          onOk={handleDeploySubmit}
          confirmLoading={deploying}
          okText={uploadList.length > 1 ? `${t('Deploy packages')} (${uploadList.length})` : t('Deploy package')}
          cancelText={t('Cancel')}
          destroyOnClose
        >
          <Form<DeployFormValues>
            form={deployForm}
            layout="vertical"
            initialValues={{ autoReload: true, continueOnError: true, mode: 'auto' }}
          >
            <Form.Item label={t('Plugin archives (.tgz)')} required>
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                <Upload.Dragger
                  accept=".tgz,.tar.gz,application/gzip"
                  multiple
                  fileList={uploadList}
                  beforeUpload={(file) => {
                    setUploadList((prev) => {
                      const alreadyQueued = prev.some(
                        (existing) => existing.name === file.name && existing.size === file.size,
                      );
                      if (alreadyQueued) {
                        return prev;
                      }
                      return [
                        ...prev,
                        {
                          uid: file.uid,
                          name: file.name,
                          size: file.size,
                          status: 'done',
                          originFileObj: file,
                        },
                      ];
                    });
                    return false;
                  }}
                  onRemove={(file) => {
                    setUploadList((prev) => prev.filter((item) => item.uid !== file.uid));
                  }}
                >
                  <p className="ant-upload-drag-icon">
                    <CloudUploadOutlined aria-hidden="true" />
                  </p>
                  <p className="ant-upload-text">
                    {t('Click or drag one or multiple built .tgz plugin packages here')}
                  </p>
                  <p className="ant-upload-hint">
                    {t(
                      'Packages are automatically ordered by dependencies and deployed sequentially without pm2-restart.',
                    )}
                  </p>
                </Upload.Dragger>
                {uploadList.length > 0 && (
                  <Space size={8} style={{ justifyContent: 'space-between', width: '100%' }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {`${uploadList.length} ${t('files')} (${formatBytes(totalUploadBytes)})`}
                    </Typography.Text>
                    {uploadList.length > 1 && (
                      <Button type="link" size="small" onClick={() => setUploadList([])}>
                        {t('Clear list')}
                      </Button>
                    )}
                  </Space>
                )}
              </Space>
            </Form.Item>

            <Form.Item
              name="continueOnError"
              label={t('Ignore failed packages and continue remaining (report summary at end)')}
              valuePropName="checked"
            >
              <Switch />
            </Form.Item>

            <Form.Item name="autoReload" label={t('Automatically hot-reload after unpacking')} valuePropName="checked">
              <Switch />
            </Form.Item>

            <Form.Item name="mode" label={t('Reload strategy')} htmlFor="deploy-reload-mode">
              <Select<HotReloadMode>
                id="deploy-reload-mode"
                options={[
                  { value: 'auto', label: t('Auto (detect client vs server changes)') },
                  { value: 'client-only', label: t('Client bundle refresh only') },
                  { value: 'server-hot-swap', label: t('Server + client hot-swap (requires contract)') },
                ]}
              />
            </Form.Item>
          </Form>
        </Modal>
      </Space>
    </Spin>
  );
}
