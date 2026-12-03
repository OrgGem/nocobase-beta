/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  BranchesOutlined,
  CloudUploadOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  LayoutOutlined,
  SaveOutlined,
  SendOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  CHANNELS,
  GIT_LAYOUTS,
  RUN_DIRECTIONS,
  type GitBundleLayout,
  type MigrationChannel,
} from '../../shared/constants';
import type {
  AvailableCollectionItem,
  AvailableItemsPayload,
  AvailableRouteItem,
  AvailableWorkflowItem,
  EntityId,
  TransportConfig,
} from '../../shared/types';
import {
  extractApiError,
  useMigrationApi,
  type ExternalStorageTargetOption,
  type GitRefsPayload,
  type GitRepoOption,
} from '../api';
import { useT } from '../locale';

const { Text, Title } = Typography;

const technicalInputProps = {
  autoCorrect: 'off',
  autoCapitalize: 'none',
  spellCheck: false,
} as const;

function prettifyTitle(title?: string): string {
  if (!title) return '';
  return title.replace(/\{\{t\("(.+?)"\)\}\}/g, '$1');
}

export interface ExportTabProps {
  available: AvailableItemsPayload;
  loadingItems: boolean;
  selectedCollections: string[];
  setSelectedCollections: (keys: string[]) => void;
  selectedWorkflows: EntityId[];
  setSelectedWorkflows: (keys: EntityId[]) => void;
  selectedRoutes: EntityId[];
  setSelectedRoutes: (keys: EntityId[]) => void;
  onBusyChange: (busyText: string | null) => void;
  onRunQueued: () => void;
}

export function ExportTab({
  available,
  loadingItems,
  selectedCollections,
  setSelectedCollections,
  selectedWorkflows,
  setSelectedWorkflows,
  selectedRoutes,
  setSelectedRoutes,
  onBusyChange,
  onRunQueued,
}: ExportTabProps) {
  const t = useT();
  const api = useMigrationApi();
  const colHeadingId = useId();
  const wfHeadingId = useId();
  const routeHeadingId = useId();
  const searchColId = useId();
  const searchWfId = useId();
  const searchRouteId = useId();

  const [colQuery, setColQuery] = useState('');
  const [wfQuery, setWfQuery] = useState('');
  const [routeQuery, setRouteQuery] = useState('');

  const [channel, setChannel] = useState<MigrationChannel>(CHANNELS.local);
  const [saveServerArchive, setSaveServerArchive] = useState(false);
  const [compressArchive, setCompressArchive] = useState(false);
  const [archiveFilename, setArchiveFilename] = useState('');

  const [storageTargets, setStorageTargets] = useState<ExternalStorageTargetOption[]>([]);
  const [selectedStorageKey, setSelectedStorageKey] = useState<string>('');
  const [remotePath, setRemotePath] = useState('migrations');

  const [gitRepos, setGitRepos] = useState<GitRepoOption[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState<EntityId | undefined>(undefined);
  const [gitRefs, setGitRefs] = useState<GitRefsPayload | null>(null);
  const [gitBranch, setGitBranch] = useState('main');
  const [gitTargetPath, setGitTargetPath] = useState('migrations/nocobase');
  const [gitLayout, setGitLayout] = useState<GitBundleLayout>(GIT_LAYOUTS.directory);
  const [gitCommitMsg, setGitCommitMsg] = useState('');
  const [gitPush, setGitPush] = useState(false);

  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileForm] = Form.useForm<{ name: string; description?: string }>();

  useEffect(() => {
    if (channel === CHANNELS.externalStorage) {
      api
        .listStorageTargets()
        .then((items) => {
          setStorageTargets(items);
          if (items.length > 0) {
            const firstKey = `${items[0].provider}:${String(items[0].id)}:${items[0].name}`;
            setSelectedStorageKey((prev) => prev || firstKey);
          }
        })
        .catch(() => setStorageTargets([]));
    } else if (channel === CHANNELS.git) {
      api
        .listGitRepositories()
        .then((repos) => {
          setGitRepos(repos);
          if (repos.length > 0) {
            setSelectedRepoId((prev) => {
              if (prev == null) {
                setGitBranch(repos[0].defaultBranch || 'main');
                return repos[0].id;
              }
              return prev;
            });
          }
        })
        .catch(() => setGitRepos([]));
    }
  }, [api, channel]);

  useEffect(() => {
    if (channel === CHANNELS.git && selectedRepoId != null) {
      api
        .listGitRefs(selectedRepoId)
        .then((refs) => {
          setGitRefs(refs);
          if (refs.defaultBranch) {
            setGitBranch(refs.defaultBranch);
          }
        })
        .catch(() => setGitRefs(null));
    }
  }, [api, channel, selectedRepoId]);

  const filteredCollections = useMemo(() => {
    const q = colQuery.trim().toLowerCase();
    return available.collections.filter(
      (c) => c.name.toLowerCase().includes(q) || prettifyTitle(c.title).toLowerCase().includes(q),
    );
  }, [available.collections, colQuery]);

  const filteredWorkflows = useMemo(() => {
    const q = wfQuery.trim().toLowerCase();
    return available.workflows.filter((w) => w.title.toLowerCase().includes(q) || w.key.toLowerCase().includes(q));
  }, [available.workflows, wfQuery]);

  const filteredRoutes = useMemo(() => {
    const q = routeQuery.trim().toLowerCase();
    return available.routes.filter(
      (r) => prettifyTitle(r.displayTitle).toLowerCase().includes(q) || (r.schemaUid || '').toLowerCase().includes(q),
    );
  }, [available.routes, routeQuery]);

  const buildSelection = () => ({
    collections: selectedCollections,
    workflows: selectedWorkflows,
    desktopRoutes: selectedRoutes,
  });

  const buildTransportConfig = (): TransportConfig => {
    if (channel === CHANNELS.local) {
      return {
        channel: CHANNELS.local,
        local: {
          filename: archiveFilename.trim() || undefined,
          compress: compressArchive,
        },
      };
    }
    if (channel === CHANNELS.externalStorage) {
      const target = storageTargets.find(
        (tItem) => `${tItem.provider}:${String(tItem.id)}:${tItem.name}` === selectedStorageKey,
      );
      return {
        channel: CHANNELS.externalStorage,
        externalStorage: {
          provider: target?.provider ?? 'directory',
          directoryId: target?.provider === 'directory' ? target.id : undefined,
          storageName: target?.provider === 'fileStorage' ? target.name : undefined,
          remotePath: remotePath.trim() || 'migrations',
          filename: archiveFilename.trim() || undefined,
          compress: compressArchive,
        },
      };
    }
    return {
      channel: CHANNELS.git,
      git: {
        repositoryId: selectedRepoId ?? 0,
        branch: gitBranch.trim() || 'main',
        targetPath: gitTargetPath.trim() || 'migrations/nocobase',
        layout: gitLayout,
        commitMessage: gitCommitMsg.trim() || undefined,
        push: gitPush,
      },
    };
  };

  const hasSelection = selectedCollections.length > 0 || selectedWorkflows.length > 0 || selectedRoutes.length > 0;

  const handleDirectExport = async () => {
    if (!hasSelection) {
      message.warning(t('Select at least one item to export'));
      return;
    }
    const selection = buildSelection();
    const transport = buildTransportConfig();

    onBusyChange(t('Exporting migration bundle...'));
    try {
      if (channel === CHANNELS.local && !saveServerArchive) {
        const bundle = await api.exportDirect(selection);
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = archiveFilename.trim() || `nocobase-migration-${Date.now()}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
        const summaryMsg = t(
          'Export completed: {{collections}} collections, {{workflows}} workflows, {{flowModels}} v2 pages, {{uiSchemas}} v1 schemas, {{routes}} routes.',
          {
            collections: bundle.collections?.length || 0,
            workflows: bundle.workflows?.length || 0,
            flowModels: bundle.flowModels?.length || 0,
            uiSchemas: bundle.uiSchemas?.length || 0,
            routes: bundle.desktopRoutes?.length || 0,
          },
        );
        setStatusNotice(summaryMsg);
        message.success(summaryMsg);
      } else {
        const { artifactMeta } = await api.exportToTransport(selection, transport);
        const targetInfo = artifactMeta.commitSha
          ? `${artifactMeta.path} @ ${artifactMeta.commitSha.slice(0, 8)}`
          : artifactMeta.path;
        const msg = t('Saved migration bundle to {{channel}}: {{path}}', {
          channel: artifactMeta.channel,
          path: targetInfo,
        });
        setStatusNotice(msg);
        message.success(msg);
      }
    } catch (err) {
      message.error(t('Export failed: {{message}}', { message: extractApiError(err, t('Unknown error')) }));
    } finally {
      onBusyChange(null);
    }
  };

  const handleQueueExportWorkflow = async () => {
    if (!hasSelection) {
      message.warning(t('Select at least one item to export'));
      return;
    }
    onBusyChange(t('Dispatching export workflow...'));
    try {
      const transportConfig = buildTransportConfig();
      const run = await api.enqueueRun({
        title: `Export (${channel})`,
        direction: RUN_DIRECTIONS.export,
        selection: buildSelection(),
        transportConfig,
      });
      const msg = t('Queued export workflow run #{{id}} ({{status}}).', {
        id: String(run.id),
        status: run.status,
      });
      setStatusNotice(msg);
      message.success(msg);
      onRunQueued();
    } catch (err) {
      message.error(extractApiError(err, t('Failed to queue workflow run')));
    } finally {
      onBusyChange(null);
    }
  };

  const handleSaveProfile = async () => {
    try {
      const values = await profileForm.validateFields();
      await api.createProfile({
        name: values.name.trim(),
        description: values.description?.trim() || null,
        defaultChannel: channel,
        selection: buildSelection(),
        transportConfig: buildTransportConfig(),
      });
      message.success(t('Migration profile saved.'));
      setProfileModalOpen(false);
      profileForm.resetFields();
      onRunQueued();
    } catch (err) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(extractApiError(err, t('Failed to save profile')));
    }
  };

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {statusNotice ? (
        <div role="status" aria-live="polite">
          <Alert type="success" showIcon closable onClose={() => setStatusNotice(null)} message={statusNotice} />
        </div>
      ) : null}

      <Card size="small">
        <Title level={2} id={colHeadingId} style={{ fontSize: 16, marginTop: 0 }}>
          <Space>
            <DatabaseOutlined aria-hidden="true" />
            <span>{t('Collections')}</span>
          </Space>
        </Title>
        {React.createElement(
          'search',
          { style: { marginBottom: 12 } },
          <Space wrap>
            <label htmlFor={searchColId}>{t('Filter Collections')}:</label>
            <Input.Search
              id={searchColId}
              {...technicalInputProps}
              allowClear
              placeholder="orders, customers..."
              value={colQuery}
              onChange={(e) => setColQuery(e.target.value)}
              style={{ width: 280 }}
            />
          </Space>,
        )}
        <div role="region" tabIndex={0} aria-labelledby={colHeadingId} style={{ overflowX: 'auto' }}>
          <Table<AvailableCollectionItem>
            size="small"
            rowKey="name"
            loading={loadingItems}
            dataSource={filteredCollections}
            scroll={{ x: 'max-content' }}
            rowSelection={{
              selectedRowKeys: selectedCollections,
              onChange: (keys) => setSelectedCollections(keys.map(String)),
            }}
            columns={[
              { title: t('Name'), dataIndex: 'name', key: 'name' },
              {
                title: t('Title'),
                dataIndex: 'title',
                key: 'title',
                render: (val: string) => prettifyTitle(val),
              },
              {
                title: t('Template'),
                dataIndex: 'template',
                key: 'template',
                render: (val?: string) => <Tag bordered={false}>{val || 'general'}</Tag>,
              },
              { title: t('Fields'), dataIndex: 'fields', key: 'fields' },
            ]}
          />
        </div>
      </Card>

      <Card size="small">
        <Title level={2} id={wfHeadingId} style={{ fontSize: 16, marginTop: 0 }}>
          <Space>
            <BranchesOutlined aria-hidden="true" />
            <span>{t('Workflows (Current Versions)')}</span>
          </Space>
        </Title>
        {React.createElement(
          'search',
          { style: { marginBottom: 12 } },
          <Space wrap>
            <label htmlFor={searchWfId}>{t('Filter Workflows')}:</label>
            <Input.Search
              id={searchWfId}
              {...technicalInputProps}
              allowClear
              placeholder="approval, sync..."
              value={wfQuery}
              onChange={(e) => setWfQuery(e.target.value)}
              style={{ width: 280 }}
            />
          </Space>,
        )}
        <div role="region" tabIndex={0} aria-labelledby={wfHeadingId} style={{ overflowX: 'auto' }}>
          <Table<AvailableWorkflowItem>
            size="small"
            rowKey="id"
            loading={loadingItems}
            dataSource={filteredWorkflows}
            scroll={{ x: 'max-content' }}
            rowSelection={{
              selectedRowKeys: selectedWorkflows,
              onChange: (keys) => setSelectedWorkflows(keys as EntityId[]),
            }}
            columns={[
              { title: t('Title'), dataIndex: 'title', key: 'title' },
              { title: t('Key'), dataIndex: 'key', key: 'key' },
              {
                title: t('Trigger Type'),
                dataIndex: 'type',
                key: 'type',
                render: (val: string) => <Tag bordered={false}>{val}</Tag>,
              },
              {
                title: t('Status'),
                dataIndex: 'enabled',
                key: 'enabled',
                render: (enabled: boolean) => (
                  <Tag color={enabled ? 'green' : 'default'}>{enabled ? t('Enabled') : t('Disabled')}</Tag>
                ),
              },
            ]}
          />
        </div>
      </Card>

      <Card size="small">
        <Title level={2} id={routeHeadingId} style={{ fontSize: 16, marginTop: 0 }}>
          <Space>
            <LayoutOutlined aria-hidden="true" />
            <span>{t('Desktop Routes & Pages (Modern v2 + Legacy v1)')}</span>
          </Space>
        </Title>
        {React.createElement(
          'search',
          { style: { marginBottom: 12 } },
          <Space wrap>
            <label htmlFor={searchRouteId}>{t('Filter Routes')}:</label>
            <Input.Search
              id={searchRouteId}
              {...technicalInputProps}
              allowClear
              placeholder="Dashboard, CRM..."
              value={routeQuery}
              onChange={(e) => setRouteQuery(e.target.value)}
              style={{ width: 280 }}
            />
          </Space>,
        )}
        <div role="region" tabIndex={0} aria-labelledby={routeHeadingId} style={{ overflowX: 'auto' }}>
          <Table<AvailableRouteItem>
            size="small"
            rowKey="routeId"
            loading={loadingItems}
            dataSource={filteredRoutes}
            scroll={{ x: 'max-content' }}
            rowSelection={{
              selectedRowKeys: selectedRoutes,
              onChange: (keys) => setSelectedRoutes(keys as EntityId[]),
            }}
            columns={[
              {
                title: t('Menu / Page'),
                dataIndex: 'displayTitle',
                key: 'displayTitle',
                render: (_: unknown, record: AvailableRouteItem) => (
                  <Space wrap>
                    <Text strong>{prettifyTitle(record.displayTitle)}</Text>
                    <Tag color={record.runtime === 'v2' ? 'blue' : record.runtime === 'group' ? 'gold' : 'default'}>
                      {record.runtime === 'v2'
                        ? t('Modern v2 (FlowPage)')
                        : record.runtime === 'group'
                          ? t('Menu Folder')
                          : record.runtime === 'link'
                            ? t('Link')
                            : t('Legacy v1')}
                    </Tag>
                  </Space>
                ),
              },
              {
                title: t('Nested Items'),
                dataIndex: 'childrenCount',
                key: 'childrenCount',
              },
              {
                title: t('Schema / FlowModel UID'),
                dataIndex: 'schemaUid',
                key: 'schemaUid',
                render: (val: string | null) => val || '—',
              },
            ]}
          />
        </div>
      </Card>

      <Card size="small">
        <Title level={2} style={{ fontSize: 16, marginTop: 0 }}>
          {t('Export Destination & Execution')}
        </Title>
        <Form layout="vertical">
          <Form.Item label={t('Destination Channel')}>
            <Radio.Group
              value={channel}
              onChange={(e) => setChannel(e.target.value as MigrationChannel)}
              options={[
                { value: CHANNELS.local, label: t('Local File / Server Archive') },
                {
                  value: CHANNELS.externalStorage,
                  label: t('External Storage'),
                  disabled: !available.capabilities.externalStorage && !available.capabilities.fileManagerStorage,
                },
                {
                  value: CHANNELS.git,
                  label: t('Git Manager'),
                  disabled: !available.capabilities.gitManager,
                },
              ]}
            />
          </Form.Item>

          {channel === CHANNELS.local ? (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Form.Item label={t('Custom Filename (Optional)')} style={{ marginBottom: 8 }}>
                <Input
                  {...technicalInputProps}
                  value={archiveFilename}
                  onChange={(e) => setArchiveFilename(e.target.value)}
                  placeholder="nocobase-release-bundle.json"
                  style={{ maxWidth: 420 }}
                />
              </Form.Item>
              <Space wrap>
                <Checkbox checked={saveServerArchive} onChange={(e) => setSaveServerArchive(e.target.checked)}>
                  {t('Save copy to server archive (storage/migration-manager/packages)')}
                </Checkbox>
                {saveServerArchive ? (
                  <Checkbox checked={compressArchive} onChange={(e) => setCompressArchive(e.target.checked)}>
                    {t('Compress with Gzip (.json.gz)')}
                  </Checkbox>
                ) : null}
              </Space>
            </Space>
          ) : null}

          {channel === CHANNELS.externalStorage ? (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Form.Item label={t('External Storage Target')} style={{ marginBottom: 8 }}>
                <Select
                  value={selectedStorageKey || undefined}
                  onChange={setSelectedStorageKey}
                  style={{ maxWidth: 480 }}
                  options={storageTargets.map((item) => ({
                    value: `${item.provider}:${String(item.id)}:${item.name}`,
                    label: item.title,
                  }))}
                />
              </Form.Item>
              <Space wrap>
                <Form.Item label={t('Remote Directory Path')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={remotePath}
                    onChange={(e) => setRemotePath(e.target.value)}
                    style={{ width: 260 }}
                  />
                </Form.Item>
                <Form.Item label={t('Filename')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={archiveFilename}
                    onChange={(e) => setArchiveFilename(e.target.value)}
                    placeholder="nocobase-migration.json"
                    style={{ width: 260 }}
                  />
                </Form.Item>
              </Space>
              <Checkbox checked={compressArchive} onChange={(e) => setCompressArchive(e.target.checked)}>
                {t('Compress with Gzip (.json.gz)')}
              </Checkbox>
            </Space>
          ) : null}

          {channel === CHANNELS.git ? (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Space wrap>
                <Form.Item label={t('Git Repository')} style={{ marginBottom: 8 }}>
                  <Select
                    value={selectedRepoId}
                    onChange={(val) => setSelectedRepoId(val)}
                    style={{ width: 300 }}
                    options={gitRepos.map((repo) => ({
                      value: repo.id,
                      label: `${repo.name}${repo.hasLocalClone ? '' : ` (${t('Not Cloned')})`}`,
                      disabled: !repo.hasLocalClone,
                    }))}
                  />
                </Form.Item>
                <Form.Item label={t('Target Branch')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={gitBranch}
                    onChange={(e) => setGitBranch(e.target.value)}
                    list="nb-mig-git-branches"
                    style={{ width: 200 }}
                  />
                  <datalist id="nb-mig-git-branches">
                    {(gitRefs?.branches || []).map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </Form.Item>
                <Form.Item label={t('Repository Subpath')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={gitTargetPath}
                    onChange={(e) => setGitTargetPath(e.target.value)}
                    style={{ width: 240 }}
                  />
                </Form.Item>
              </Space>
              <Form.Item label={t('Git Storage Layout')} style={{ marginBottom: 8 }}>
                <Radio.Group
                  value={gitLayout}
                  onChange={(e) => setGitLayout(e.target.value as GitBundleLayout)}
                  options={[
                    { value: GIT_LAYOUTS.directory, label: t('Structured Directory (Diff-friendly)') },
                    { value: GIT_LAYOUTS.singleFile, label: t('Single JSON File') },
                  ]}
                />
              </Form.Item>
              <Form.Item label={t('Commit Message')} style={{ marginBottom: 8 }}>
                <Input
                  value={gitCommitMsg}
                  onChange={(e) => setGitCommitMsg(e.target.value)}
                  placeholder="chore(migration): export NocoBase schema & UI configuration"
                  style={{ maxWidth: 520 }}
                />
              </Form.Item>
              <Checkbox checked={gitPush} onChange={(e) => setGitPush(e.target.checked)}>
                {t('Push commit to remote origin')}
              </Checkbox>
            </Space>
          ) : null}

          <Space wrap style={{ marginTop: 16 }}>
            <Button
              type="primary"
              icon={channel === CHANNELS.local && !saveServerArchive ? <DownloadOutlined /> : <CloudUploadOutlined />}
              onClick={handleDirectExport}
            >
              {channel === CHANNELS.local && !saveServerArchive
                ? t('Download Bundle (.json)')
                : t('Export to Selected Destination')}
            </Button>
            {(channel !== CHANNELS.local || saveServerArchive) && available.capabilities.workflow ? (
              <Button htmlType="button" icon={<SendOutlined />} onClick={handleQueueExportWorkflow}>
                {t('Run Export via Workflow')}
              </Button>
            ) : null}
            <Button
              htmlType="button"
              icon={<SaveOutlined />}
              disabled={!hasSelection}
              onClick={() => setProfileModalOpen(true)}
            >
              {t('Save Selection as Profile')}
            </Button>
          </Space>
        </Form>
      </Card>

      <Modal
        title={t('Save Migration Profile')}
        open={profileModalOpen}
        onOk={handleSaveProfile}
        onCancel={() => setProfileModalOpen(false)}
        okText={t('Save')}
        cancelText={t('Cancel')}
      >
        <Form form={profileForm} layout="vertical">
          <Form.Item
            name="name"
            label={t('Profile Name')}
            rules={[{ required: true, message: t('Profile name is required') }]}
          >
            <Input placeholder="Core CRM Staging -> Prod" />
          </Form.Item>
          <Form.Item name="description" label={t('Description')}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
