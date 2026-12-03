/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { CheckCircleOutlined, PlayCircleOutlined, SendOutlined, UploadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Form,
  Input,
  Radio,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
  message,
} from 'antd';
import React, { useEffect, useId, useState } from 'react';
import { CHANNELS, MAX_BUNDLE_BYTES, RUN_DIRECTIONS, type MigrationChannel } from '../../shared/constants';
import type {
  AvailableItemsPayload,
  EntityId,
  FieldConflict,
  ImportExecutionResult,
  MigrationBundle,
  TransportConfig,
  ValidationResult,
} from '../../shared/types';
import {
  extractApiError,
  useMigrationApi,
  type ExternalStorageFileOption,
  type ExternalStorageTargetOption,
  type GitRefsPayload,
  type GitRepoOption,
  type LocalArchiveOption,
} from '../api';
import { useT } from '../locale';

const { Title, Text } = Typography;

const technicalInputProps = {
  autoCorrect: 'off',
  autoCapitalize: 'none',
  spellCheck: false,
} as const;

export async function parseUploadedBundleBytes(
  bytes: Uint8Array,
  fileName: string,
  maxBytes = MAX_BUNDLE_BYTES,
): Promise<MigrationBundle> {
  const isGzip =
    (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) || fileName.toLowerCase().endsWith('.gz');

  let jsonBytes = bytes;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined' || typeof ReadableStream === 'undefined') {
      throw new Error('Gzip decompression is not supported in this browser');
    }
    const inputStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    const stream = inputStream.pipeThrough(
      new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    );
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (let step = await reader.read(); !step.done; step = await reader.read()) {
        if (step.value) {
          total += step.value.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            throw new Error('Decompressed migration bundle exceeds maximum allowed size');
          }
          chunks.push(step.value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    jsonBytes = merged;
  } else if (bytes.byteLength > maxBytes) {
    throw new Error('Migration bundle exceeds maximum allowed size');
  }

  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes);
  const parsed: unknown = JSON.parse(decoded);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Migration bundle root must be a JSON object');
  }
  return parsed as MigrationBundle;
}

async function readUploadedBundleFile(file: File): Promise<MigrationBundle> {
  if (file.size > MAX_BUNDLE_BYTES) {
    throw new Error('Migration bundle exceeds maximum allowed size');
  }
  const buffer = await file.arrayBuffer();
  return await parseUploadedBundleBytes(new Uint8Array(buffer), file.name, MAX_BUNDLE_BYTES);
}

export interface ImportTabProps {
  available: AvailableItemsPayload;
  onBusyChange: (busyText: string | null) => void;
  onImportApplied: () => void;
}

export function ImportTab({ available, onBusyChange, onImportApplied }: ImportTabProps) {
  const t = useT();
  const api = useMigrationApi();
  const conflictTableHeadingId = useId();

  const [channel, setChannel] = useState<MigrationChannel>(CHANNELS.local);
  const [localSourceMode, setLocalSourceMode] = useState<'upload' | 'archive'>('upload');
  const [uploadedBundle, setUploadedBundle] = useState<MigrationBundle | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string>('');
  const [localArchives, setLocalArchives] = useState<LocalArchiveOption[]>([]);
  const [selectedArchiveName, setSelectedArchiveName] = useState<string>('');

  const [storageTargets, setStorageTargets] = useState<ExternalStorageTargetOption[]>([]);
  const [selectedStorageKey, setSelectedStorageKey] = useState<string>('');
  const [storageSubPath, setStorageSubPath] = useState('migrations');
  const [directoryFiles, setDirectoryFiles] = useState<ExternalStorageFileOption[]>([]);
  const [remoteFilePath, setRemoteFilePath] = useState('');

  const [gitRepos, setGitRepos] = useState<GitRepoOption[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState<EntityId | undefined>(undefined);
  const [gitRefs, setGitRefs] = useState<GitRefsPayload | null>(null);
  const [gitRef, setGitRef] = useState('main');
  const [gitTargetPath, setGitTargetPath] = useState('migrations/nocobase');
  const [fetchBeforeRead, setFetchBeforeRead] = useState(false);

  const [overwrite, setOverwrite] = useState(false);
  const [preserveWorkflowEnabled, setPreserveWorkflowEnabled] = useState(false);
  const [requireApproval, setRequireApproval] = useState(false);
  const [approverIdsInput, setApproverIdsInput] = useState('1');

  const [validationState, setValidationState] = useState<ValidationResult | null>(null);
  const [loadedBundle, setLoadedBundle] = useState<MigrationBundle | null>(null);
  const [executionResult, setExecutionResult] = useState<ImportExecutionResult | null>(null);

  useEffect(() => {
    if (channel === CHANNELS.local && localSourceMode === 'archive') {
      api
        .listLocalArchives()
        .then((items) => {
          setLocalArchives(items);
          if (items.length > 0) {
            setSelectedArchiveName((prev) => prev || items[0].filename);
          }
        })
        .catch(() => setLocalArchives([]));
    } else if (channel === CHANNELS.externalStorage) {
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
                setGitRef(repos[0].defaultBranch || 'main');
                return repos[0].id;
              }
              return prev;
            });
          }
        })
        .catch(() => setGitRepos([]));
    }
  }, [api, channel, localSourceMode]);

  useEffect(() => {
    const selectedTarget = storageTargets.find(
      (item) => `${item.provider}:${String(item.id)}:${item.name}` === selectedStorageKey,
    );
    if (channel === CHANNELS.externalStorage && selectedTarget?.provider === 'directory') {
      api
        .listStorageFiles(selectedTarget.id, storageSubPath)
        .then((files) => setDirectoryFiles(files.filter((f) => f.type === 'file')))
        .catch(() => setDirectoryFiles([]));
    } else {
      setDirectoryFiles([]);
    }
  }, [api, channel, selectedStorageKey, storageSubPath, storageTargets]);

  useEffect(() => {
    if (channel === CHANNELS.git && selectedRepoId != null) {
      api
        .listGitRefs(selectedRepoId)
        .then((refs) => {
          setGitRefs(refs);
          if (refs.defaultBranch) {
            setGitRef(refs.defaultBranch);
          }
        })
        .catch(() => setGitRefs(null));
    }
  }, [api, channel, selectedRepoId]);

  const buildSourcePayload = (): { bundle?: MigrationBundle; transport?: TransportConfig } => {
    if (channel === CHANNELS.local && localSourceMode === 'upload') {
      return { bundle: uploadedBundle ?? undefined };
    }
    if (channel === CHANNELS.local) {
      return {
        transport: {
          channel: CHANNELS.local,
          local: { filename: selectedArchiveName },
        },
      };
    }
    if (channel === CHANNELS.externalStorage) {
      const target = storageTargets.find(
        (item) => `${item.provider}:${String(item.id)}:${item.name}` === selectedStorageKey,
      );
      return {
        transport: {
          channel: CHANNELS.externalStorage,
          externalStorage: {
            provider: target?.provider ?? 'directory',
            directoryId: target?.provider === 'directory' ? target.id : undefined,
            storageName: target?.provider === 'fileStorage' ? target.name : undefined,
            remotePath: remoteFilePath.trim(),
          },
        },
      };
    }
    return {
      transport: {
        channel: CHANNELS.git,
        git: {
          repositoryId: selectedRepoId ?? 0,
          ref: gitRef.trim() || 'main',
          targetPath: gitTargetPath.trim() || 'migrations/nocobase',
          fetchBeforeRead,
        },
      },
    };
  };

  const processUploadedFile = async (file: File) => {
    try {
      const parsed = await readUploadedBundleFile(file);
      setUploadedBundle(parsed);
      setUploadedFileName(file.name);
      setValidationState(null);
      setLoadedBundle(null);
      setExecutionResult(null);
      message.success(t('Loaded file: {{name}}', { name: file.name }));
    } catch {
      message.error(t('Invalid or corrupt JSON migration file'));
    }
  };

  const handleFileUpload = (file: File) => {
    processUploadedFile(file);
    return false;
  };

  const handleValidateAndPreview = async () => {
    const source = buildSourcePayload();
    if (!source.bundle && !source.transport) {
      message.warning(t('Please upload or select a migration source first'));
      return;
    }
    onBusyChange(t('Validating migration bundle & computing schema diff...'));
    try {
      const { validation, bundle } = await api.validate(source);
      setValidationState(validation);
      setLoadedBundle(bundle);
      setExecutionResult(null);
      message.info(
        t('Validation complete: {{conflicts}} conflict(s), {{warnings}} warning(s).', {
          conflicts: validation.conflicts.length,
          warnings: validation.warnings.length,
        }),
      );
    } catch (err) {
      message.error(extractApiError(err, t('Validation failed')));
    } finally {
      onBusyChange(null);
    }
  };

  const handleApplyDirect = async () => {
    const source = loadedBundle ? { bundle: loadedBundle } : buildSourcePayload();
    if (!source.bundle && !source.transport) {
      message.warning(t('Please upload or select a migration source first'));
      return;
    }
    onBusyChange(t('Importing & synchronizing runtime metadata (zero-downtime)...'));
    try {
      const result = await api.runImport({
        ...source,
        options: {
          preview: false,
          overwrite,
          preserveWorkflowEnabled,
        },
      });
      setExecutionResult(result);
      setValidationState(result.validation);
      if (result.success) {
        message.success(result.message);
        onImportApplied();
      } else {
        message.error(result.message);
      }
    } catch (err) {
      message.error(t('Import failed: {{message}}', { message: extractApiError(err, t('Unknown error')) }));
    } finally {
      onBusyChange(null);
    }
  };

  const handleQueueImportWorkflow = async () => {
    const source = buildSourcePayload();
    if (!source.transport) {
      message.warning(
        t('Workflow-queued imports require a server-accessible source (Local Archive, External Storage, or Git).'),
      );
      return;
    }
    const approverIds = approverIdsInput
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);

    onBusyChange(t('Queueing import workflow...'));
    try {
      const run = await api.enqueueRun({
        title: `Import (${channel})`,
        direction: RUN_DIRECTIONS.import,
        requireApproval,
        approverIds,
        transportConfig: source.transport,
        importOptions: {
          overwrite,
          preserveWorkflowEnabled,
        },
      });
      message.success(
        t('Queued import workflow run #{{id}} ({{status}}).', {
          id: String(run.id),
          status: run.status,
        }),
      );
      onImportApplied();
    } catch (err) {
      message.error(extractApiError(err, t('Failed to queue workflow run')));
    } finally {
      onBusyChange(null);
    }
  };

  const canQueueWorkflow =
    available.capabilities.workflow && !(channel === CHANNELS.local && localSourceMode === 'upload');

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Card size="small">
        <Title level={2} style={{ fontSize: 16, marginTop: 0 }}>
          {t('1. Select Migration Source')}
        </Title>
        <Form layout="vertical">
          <Form.Item label={t('Source Channel')}>
            <Radio.Group
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value as MigrationChannel);
                setValidationState(null);
                setLoadedBundle(null);
                setExecutionResult(null);
              }}
              options={[
                { value: CHANNELS.local, label: t('Local Upload / Archive') },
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
              <Radio.Group
                value={localSourceMode}
                onChange={(e) => setLocalSourceMode(e.target.value as 'upload' | 'archive')}
                options={[
                  { value: 'upload', label: t('Upload Browser File (.json / .json.gz)') },
                  { value: 'archive', label: t('Select Server Archive') },
                ]}
              />
              {localSourceMode === 'upload' ? (
                <Space wrap>
                  <Upload
                    accept=".json,.gz,application/json,application/gzip"
                    beforeUpload={handleFileUpload}
                    showUploadList={false}
                  >
                    <Button htmlType="button" icon={<UploadOutlined />}>
                      {t('Choose Migration File (.json / .json.gz)')}
                    </Button>
                  </Upload>
                  {uploadedFileName ? <Tag color="blue">{uploadedFileName}</Tag> : null}
                </Space>
              ) : (
                <Form.Item label={t('Server Archive Package')} style={{ marginBottom: 0 }}>
                  <Select
                    value={selectedArchiveName || undefined}
                    onChange={setSelectedArchiveName}
                    style={{ maxWidth: 440 }}
                    options={localArchives.map((a) => ({
                      value: a.filename,
                      label: `${a.filename} (${Math.ceil(a.sizeBytes / 1024)} KB)`,
                    }))}
                  />
                </Form.Item>
              )}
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
                <Form.Item label={t('Browse Folder')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={storageSubPath}
                    onChange={(e) => setStorageSubPath(e.target.value)}
                    style={{ width: 220 }}
                  />
                </Form.Item>
                {directoryFiles.length > 0 ? (
                  <Form.Item label={t('Detected Bundle Files')} style={{ marginBottom: 8 }}>
                    <Select
                      value={remoteFilePath || undefined}
                      onChange={setRemoteFilePath}
                      style={{ width: 300 }}
                      options={directoryFiles.map((f) => ({ value: f.path, label: f.name }))}
                    />
                  </Form.Item>
                ) : null}
                <Form.Item label={t('Remote Bundle Path')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={remoteFilePath}
                    onChange={(e) => setRemoteFilePath(e.target.value)}
                    placeholder="migrations/nocobase-migration.json"
                    style={{ width: 300 }}
                  />
                </Form.Item>
              </Space>
            </Space>
          ) : null}

          {channel === CHANNELS.git ? (
            <Space direction="vertical" style={{ width: '100%' }}>
              <Space wrap>
                <Form.Item label={t('Git Repository')} style={{ marginBottom: 8 }}>
                  <Select
                    value={selectedRepoId}
                    onChange={setSelectedRepoId}
                    style={{ width: 300 }}
                    options={gitRepos.map((repo) => ({
                      value: repo.id,
                      label: `${repo.name}${repo.hasLocalClone ? '' : ` (${t('Not Cloned')})`}`,
                      disabled: !repo.hasLocalClone,
                    }))}
                  />
                </Form.Item>
                <Form.Item label={t('Branch / Tag / Commit SHA')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={gitRef}
                    onChange={(e) => setGitRef(e.target.value)}
                    list="nb-mig-import-refs"
                    style={{ width: 220 }}
                  />
                  <datalist id="nb-mig-import-refs">
                    {[...(gitRefs?.branches || []), ...(gitRefs?.tags || [])].map((r) => (
                      <option key={r} value={r} />
                    ))}
                  </datalist>
                </Form.Item>
                <Form.Item label={t('Path in Repository')} style={{ marginBottom: 8 }}>
                  <Input
                    {...technicalInputProps}
                    value={gitTargetPath}
                    onChange={(e) => setGitTargetPath(e.target.value)}
                    style={{ width: 260 }}
                  />
                </Form.Item>
              </Space>
              <Checkbox checked={fetchBeforeRead} onChange={(e) => setFetchBeforeRead(e.target.checked)}>
                {t('Fetch latest commits from origin before reading')}
              </Checkbox>
            </Space>
          ) : null}
        </Form>
      </Card>

      <Card size="small">
        <Title level={2} style={{ fontSize: 16, marginTop: 0 }}>
          {t('2. Import Rules & Governance')}
        </Title>
        <Space direction="vertical" style={{ width: '100%' }}>
          <Checkbox checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)}>
            {t('Overwrite existing items (update existing fields, workflows, routes, FlowModels, and UI schemas)')}
          </Checkbox>
          <Checkbox checked={preserveWorkflowEnabled} onChange={(e) => setPreserveWorkflowEnabled(e.target.checked)}>
            {t('Preserve workflow enabled state (otherwise newly imported workflows start disabled for safety)')}
          </Checkbox>
          {canQueueWorkflow && available.capabilities.manualApproval ? (
            <Space wrap align="center">
              <Checkbox checked={requireApproval} onChange={(e) => setRequireApproval(e.target.checked)}>
                {t('Require Manual Todo approval before applying import')}
              </Checkbox>
              {requireApproval ? (
                <Space>
                  <label htmlFor="nb-mig-approver-ids">{t('Approver User IDs (comma-separated)')}:</label>
                  <Input
                    id="nb-mig-approver-ids"
                    {...technicalInputProps}
                    value={approverIdsInput}
                    onChange={(e) => setApproverIdsInput(e.target.value)}
                    style={{ width: 160 }}
                  />
                </Space>
              ) : null}
            </Space>
          ) : null}

          <Space wrap style={{ marginTop: 12 }}>
            <Button htmlType="button" icon={<CheckCircleOutlined />} onClick={handleValidateAndPreview}>
              {t('Validate & Diff Preview')}
            </Button>
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              disabled={Boolean(validationState && !validationState.valid)}
              onClick={handleApplyDirect}
            >
              {t('Apply Migration Now')}
            </Button>
            {canQueueWorkflow ? (
              <Button htmlType="button" icon={<SendOutlined />} onClick={handleQueueImportWorkflow}>
                {requireApproval ? t('Submit for Approval & Import') : t('Run Import via Workflow')}
              </Button>
            ) : null}
          </Space>
        </Space>
      </Card>

      {validationState ? (
        <div role="status" aria-live="polite">
          <Card size="small">
            <Title level={2} style={{ fontSize: 16, marginTop: 0 }}>
              {t('Validation & Conflict Diff Report')}
            </Title>
            <Descriptions bordered size="small" column={{ xs: 1, sm: 3, md: 5 }} style={{ marginBottom: 12 }}>
              <Descriptions.Item label={t('Collections')}>{validationState.counts.collections}</Descriptions.Item>
              <Descriptions.Item label={t('Workflows')}>{validationState.counts.workflows}</Descriptions.Item>
              <Descriptions.Item label={t('FlowModels (v2)')}>{validationState.counts.flowModels}</Descriptions.Item>
              <Descriptions.Item label={t('UI Schemas (v1)')}>{validationState.counts.uiSchemas}</Descriptions.Item>
              <Descriptions.Item label={t('Routes')}>{validationState.counts.desktopRoutes}</Descriptions.Item>
            </Descriptions>

            {validationState.errors.length > 0 ? (
              <Alert
                type="error"
                showIcon
                style={{ marginBottom: 12 }}
                message={t('Validation Errors (Import Blocked)')}
                description={
                  <ul style={{ margin: 0, paddingInlineStart: 20 }}>
                    {validationState.errors.map((err, idx) => (
                      <li key={`${err.name}-${idx}`}>
                        <Text code>{err.name}</Text>: {err.message}
                      </li>
                    ))}
                  </ul>
                }
              />
            ) : null}

            {validationState.conflicts.length > 0 ? (
              <div style={{ marginBottom: 12 }}>
                <Title level={3} id={conflictTableHeadingId} style={{ fontSize: 14 }}>
                  {t('Detected Field Schema Conflicts')}
                </Title>
                <div role="region" tabIndex={0} aria-labelledby={conflictTableHeadingId} style={{ overflowX: 'auto' }}>
                  <Table<FieldConflict>
                    size="small"
                    pagination={false}
                    rowKey={(row) => `${row.collection}.${row.field}`}
                    dataSource={validationState.conflicts}
                    scroll={{ x: 'max-content' }}
                    columns={[
                      { title: t('Collection'), dataIndex: 'collection', key: 'collection' },
                      { title: t('Field'), dataIndex: 'field', key: 'field' },
                      {
                        title: t('Current Target'),
                        key: 'current',
                        render: (_: unknown, row: FieldConflict) => <Text code>{JSON.stringify(row.current)}</Text>,
                      },
                      {
                        title: t('Incoming Bundle'),
                        key: 'incoming',
                        render: (_: unknown, row: FieldConflict) => <Text code>{JSON.stringify(row.incoming)}</Text>,
                      },
                    ]}
                  />
                </div>
              </div>
            ) : null}

            {validationState.warnings.length > 0 ? (
              <Alert
                type="warning"
                showIcon
                message={t('Existing Items Notice')}
                description={
                  <ul style={{ margin: 0, paddingInlineStart: 20 }}>
                    {validationState.warnings.map((w, idx) => (
                      <li key={`${w.name}-${idx}`}>
                        <Text strong>{w.name}</Text>: {w.message}
                      </li>
                    ))}
                  </ul>
                }
              />
            ) : null}
          </Card>
        </div>
      ) : null}

      {executionResult ? (
        <div role="status" aria-live="polite">
          <Alert
            type={executionResult.success ? 'success' : 'error'}
            showIcon
            message={executionResult.message}
            description={t('Created: {{created}}, Updated: {{updated}}, Skipped: {{skipped}}, Failed: {{failed}}', {
              created: executionResult.summary.totalCreated,
              updated: executionResult.summary.totalUpdated,
              skipped: executionResult.summary.totalSkipped,
              failed: executionResult.summary.totalFailed,
            })}
          />
        </div>
      ) : null}
    </Space>
  );
}
