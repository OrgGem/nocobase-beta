// SPDX-License-Identifier: Apache-2.0

import {
  ApiOutlined,
  CloudDownloadOutlined,
  CloudSyncOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  EyeOutlined,
  ReloadOutlined,
  RobotOutlined,
  RollbackOutlined,
  SaveOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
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
  Tag,
  Typography,
  message,
} from 'antd';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ALL_DATASOURCES_VALUE,
  deleteLogBackup,
  downloadLogBackup,
  fetchLogBackups,
  fetchLogConfigs,
  fetchStorageOptions,
  previewLogBackup,
  restoreLogBackup,
  saveLogConfigs,
  syncExternalStorage,
  testExternalStorage,
  type LogBackupItem,
  type LogStorageMode,
  type StorageEngineOption,
} from '../../api/logs';
import { useT } from '../../locale';
import type { DiagnosticsSeed } from './AiDiagnosticsDrawer';

const { Text } = Typography;

interface ExternalStorageTabProps {
  dataSource: string;
  onDiagnose: (seed: DiagnosticsSeed) => void;
}

export default function ExternalStorageTab({ dataSource, onDiagnose }: ExternalStorageTabProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const isGlobalScope = dataSource === ALL_DATASOURCES_VALUE;

  const [storages, setStorages] = useState<StorageEngineOption[]>([]);
  const [fileManagerAvailable, setFileManagerAvailable] = useState(true);

  const [storageMode, setStorageMode] = useState<LogStorageMode>('local_only');
  const [storageName, setStorageName] = useState<string>('');
  const [subPath, setSubPath] = useState<string>('dpm-logs');
  const [hotHours, setHotHours] = useState<number>(24);
  const [externalRetentionDays, setExternalRetentionDays] = useState<number>(90);
  const [includeDbLogs, setIncludeDbLogs] = useState<boolean>(true);

  const [savingPolicy, setSavingPolicy] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [backupTypeFilter, setBackupTypeFilter] = useState<string>('all');
  const [backups, setBackups] = useState<LogBackupItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [error, setError] = useState<string>();

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<LogBackupItem | null>(null);
  const [previewLines, setPreviewLines] = useState<string[]>([]);
  const [previewKeyword, setPreviewKeyword] = useState('');
  const [previewTruncated, setPreviewTruncated] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const loadPolicyAndStorages = useCallback(async () => {
    try {
      const [storageMeta, cfgRes] = await Promise.all([fetchStorageOptions(api), fetchLogConfigs(api, dataSource)]);
      const storageList = storageMeta?.storages || [];
      setStorages(storageList);
      setFileManagerAvailable(storageMeta?.fileManagerAvailable !== false);

      const eff = cfgRes?.effective || {};
      const rawMode = eff.storage_mode;
      setStorageMode(rawMode === 'backup_copy' || rawMode === 'offload_external' ? rawMode : 'local_only');
      setStorageName(
        eff.external_storage_name || storageList.find((s) => !s.isLocal)?.name || storageList[0]?.name || '',
      );
      setSubPath(eff.external_storage_sub_path || 'dpm-logs');
      setHotHours(Number(eff.offload_local_hot_hours ?? 24));
      setExternalRetentionDays(Number(eff.external_retention_days ?? 90));
      setIncludeDbLogs(eff.external_include_db_logs !== 'false');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api, dataSource]);

  const loadBackupsPage = useCallback(
    async (targetPage = page, targetPageSize = pageSize, targetType = backupTypeFilter) => {
      setLoadingBackups(true);
      setError(undefined);
      try {
        const res = await fetchLogBackups(api, {
          dataSource,
          backupType: targetType === 'all' ? undefined : targetType,
          page: targetPage,
          pageSize: targetPageSize,
        });
        setBackups(res.rows || []);
        setTotal(res.total || 0);
        setPage(res.page || targetPage);
        setPageSize(res.pageSize || targetPageSize);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingBackups(false);
      }
    },
    [api, dataSource, page, pageSize, backupTypeFilter],
  );

  useEffect(() => {
    loadPolicyAndStorages();
    loadBackupsPage(1, 20, backupTypeFilter);
  }, [loadPolicyAndStorages, loadBackupsPage, backupTypeFilter]);

  async function handleSavePolicy() {
    if (storageMode !== 'local_only' && !storageName) {
      message.warning(t('Please select a NocoBase file storage target'));
      return;
    }
    setSavingPolicy(true);
    try {
      await saveLogConfigs(api, dataSource, {
        storage_mode: storageMode,
        external_storage_name: storageName,
        external_storage_sub_path: subPath.trim() || 'dpm-logs',
        offload_local_hot_hours: hotHours,
        external_retention_days: externalRetentionDays,
        external_include_db_logs: includeDbLogs,
      });
      message.success(t('External storage policy saved'));
      await loadPolicyAndStorages();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleTestConnection() {
    if (!storageName) {
      message.warning(t('Please select a NocoBase file storage target'));
      return;
    }
    setTestingConn(true);
    try {
      const res = await testExternalStorage(api, { storageName, subPath });
      if (res.success) {
        message.success(`${t('Storage connection verified')} (${res.storageType || storageName}, ${res.latencyMs} ms)`);
      } else {
        message.error(res.error || t('Storage connection test failed'));
      }
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingConn(false);
    }
  }

  async function handleRunSync(forceIncludeActive: boolean) {
    if (!storageName) {
      message.warning(t('Please select a NocoBase file storage target'));
      return;
    }
    const effectiveMode: LogStorageMode = storageMode === 'local_only' ? 'backup_copy' : storageMode;
    setSyncing(true);
    try {
      await saveLogConfigs(api, dataSource, {
        storage_mode: storageMode,
        external_storage_name: storageName,
        external_storage_sub_path: subPath.trim() || 'dpm-logs',
        offload_local_hot_hours: hotHours,
        external_retention_days: externalRetentionDays,
        external_include_db_logs: includeDbLogs,
      });
      const res = await syncExternalStorage(api, {
        dataSource,
        modeOverride: effectiveMode,
        storageNameOverride: storageName,
        includeActiveToday: forceIncludeActive,
        hotHoursOverride: forceIncludeActive ? 0 : undefined,
      });
      message.success(
        `${t('External storage sync completed')}: ${res.uploadedFiles} ${t('files')}, ${res.uploadedDbBatches} ${t(
          'DB batches',
        )} (${res.uploadedFormatted})`,
      );
      await loadBackupsPage(1, pageSize, backupTypeFilter);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  }

  async function handleOpenPreview(item: LogBackupItem, keyword = '') {
    setPreviewItem(item);
    setPreviewKeyword(keyword);
    setPreviewOpen(true);
    setLoadingPreview(true);
    try {
      const res = await previewLogBackup(api, { id: item.id, lines: 300, keyword: keyword || undefined });
      setPreviewLines(res.lines || []);
      setPreviewTruncated(Boolean(res.truncated));
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
      setPreviewLines([]);
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleDownload(item: LogBackupItem) {
    try {
      await downloadLogBackup(api, item.id, item.originalName || item.filename);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRestore(item: LogBackupItem) {
    try {
      const res = await restoreLogBackup(api, item.id);
      message.success(`${t('Restored records to DB')}: ${res.restoredCount} (${res.collectionName})`);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(item: LogBackupItem) {
    try {
      await deleteLogBackup(api, item.id);
      message.success(t('Backup archive deleted'));
      await loadBackupsPage(page, pageSize, backupTypeFilter);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  const selectedStorageInfo = storages.find((s) => s.name === storageName);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card
        size="small"
        title={t('External Storage & Offload Policy')}
        extra={
          <Tag color={isGlobalScope ? 'blue' : 'purple'}>
            {isGlobalScope ? t('Global default policy') : `${t('Scoped policy')}: ${dataSource}`}
          </Tag>
        }
      >
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          {!fileManagerAvailable ? (
            <Alert
              type="warning"
              showIcon
              message={t('NocoBase File Manager plugin is not available in this runtime.')}
            />
          ) : null}

          {storageMode === 'offload_external' ? (
            <Alert
              type="info"
              showIcon
              message={t(
                'Offload External mode compresses rotated log files and eligible Audit/Slow SQL records to the selected NocoBase storage, verifies SHA-256 integrity, and immediately removes local copies while keeping online preview & download available below.',
              )}
            />
          ) : null}

          {storageMode === 'offload_external' && selectedStorageInfo?.isLocal ? (
            <Alert
              type="warning"
              showIcon
              message={t(
                'Selected storage uses the local disk driver. Configure an S3, MinIO, OSS, COS, S3-Private, or SFTP-Private storage in NocoBase File Manager to offload logs off-host.',
              )}
            />
          ) : null}

          <Form layout="vertical">
            <Row gutter={[12, 8]}>
              <Col xs={24} md={8}>
                <Form.Item label={t('Storage mode')} htmlFor="dpm-ext-mode">
                  <Select
                    id="dpm-ext-mode"
                    value={storageMode}
                    onChange={(val: LogStorageMode) => setStorageMode(val)}
                    options={[
                      { value: 'local_only', label: t('Local Only (Default)') },
                      { value: 'backup_copy', label: t('Backup Copy (Keep local + archive external)') },
                      { value: 'offload_external', label: t('Offload External (Move to external & purge local)') },
                    ]}
                  />
                </Form.Item>
              </Col>

              <Col xs={24} md={8}>
                <Form.Item label={t('NocoBase File Storage target')} htmlFor="dpm-ext-storage">
                  <Select
                    id="dpm-ext-storage"
                    allowClear
                    placeholder={t('Select a storage from NocoBase File Manager')}
                    value={storageName || undefined}
                    onChange={(val) => setStorageName(val || '')}
                    options={storages.map((s) => ({
                      value: s.name,
                      label: `${s.title} (${s.name}) [${s.type}]${s.isDefault ? ' ★' : ''}`,
                    }))}
                  />
                </Form.Item>
              </Col>

              <Col xs={24} md={8}>
                <Form.Item label={t('Remote sub-path prefix')} htmlFor="dpm-ext-subpath">
                  <Input
                    id="dpm-ext-subpath"
                    value={subPath}
                    onChange={(e) => setSubPath(e.target.value)}
                    placeholder="dpm-logs"
                  />
                </Form.Item>
              </Col>

              <Col xs={12} md={6}>
                <Form.Item label={t('Local hot buffer (hours)')} htmlFor="dpm-ext-hothours">
                  <InputNumber
                    id="dpm-ext-hothours"
                    style={{ width: '100%' }}
                    min={0}
                    max={720}
                    value={hotHours}
                    onChange={(v) => setHotHours(Number(v ?? 24))}
                  />
                </Form.Item>
              </Col>

              <Col xs={12} md={6}>
                <Form.Item label={t('External retention (days)')} htmlFor="dpm-ext-retdays">
                  <InputNumber
                    id="dpm-ext-retdays"
                    style={{ width: '100%' }}
                    min={0}
                    max={3650}
                    value={externalRetentionDays}
                    onChange={(v) => setExternalRetentionDays(Number(v ?? 90))}
                  />
                </Form.Item>
              </Col>

              <Col xs={24} md={12}>
                <Form.Item label={t('Archive DB Audit & Slow SQL (.jsonl.gz)')} htmlFor="dpm-ext-db-switch">
                  <Switch id="dpm-ext-db-switch" checked={includeDbLogs} onChange={setIncludeDbLogs} />
                </Form.Item>
              </Col>
            </Row>

            <Space wrap>
              <Button
                type="primary"
                htmlType="button"
                icon={<SaveOutlined />}
                loading={savingPolicy}
                onClick={handleSavePolicy}
              >
                {t('Save storage policy')}
              </Button>
              <Button
                htmlType="button"
                icon={<ApiOutlined />}
                loading={testingConn}
                disabled={!storageName}
                onClick={handleTestConnection}
              >
                {t('Test storage connection')}
              </Button>
              <Button
                htmlType="button"
                icon={<CloudSyncOutlined />}
                loading={syncing}
                disabled={!storageName}
                onClick={() => handleRunSync(false)}
              >
                {t('Sync / Offload rotated logs')}
              </Button>
              <Popconfirm
                title={t(
                  'Archive all current logs & DB records immediately (including active today files)? In Offload mode, local copies will be truncated/cleared right after upload.',
                )}
                onConfirm={() => handleRunSync(true)}
              >
                <Button htmlType="button" icon={<CloudUploadOutlined />} loading={syncing} disabled={!storageName}>
                  {t('Force archive / offload all now')}
                </Button>
              </Popconfirm>
            </Space>
          </Form>
        </Space>
      </Card>

      {error ? <Alert role="alert" type="error" showIcon message={error} /> : null}

      <Card
        size="small"
        title={t('External Log & Audit Archives')}
        extra={
          <Space wrap>
            <Select
              aria-label={t('Archive type')}
              style={{ width: 200 }}
              value={backupTypeFilter}
              onChange={(val) => {
                setBackupTypeFilter(val);
                setPage(1);
              }}
              options={[
                { value: 'all', label: t('All archive types') },
                { value: 'log_file', label: t('Log files (.log.gz)') },
                { value: 'audit_jsonl', label: t('Audit Trail (.jsonl.gz)') },
                { value: 'slow_sql_jsonl', label: t('Slow SQL (.jsonl.gz)') },
              ]}
            />
            <Button
              htmlType="button"
              icon={<ReloadOutlined />}
              loading={loadingBackups}
              onClick={() => loadBackupsPage(page, pageSize, backupTypeFilter)}
            >
              {t('Refresh')}
            </Button>
          </Space>
        }
      >
        <div tabIndex={0} role="region" aria-label={t('External Log & Audit Archives')} style={{ overflowX: 'auto' }}>
          <Table<LogBackupItem>
            rowKey="id"
            size="small"
            loading={loadingBackups}
            scroll={{ x: 'max-content' }}
            dataSource={backups}
            locale={{
              emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No external archives yet')} />,
            }}
            pagination={{
              current: page,
              pageSize,
              total,
              showSizeChanger: true,
              onChange: (nextPage, nextSize) => loadBackupsPage(nextPage, nextSize, backupTypeFilter),
            }}
            columns={[
              {
                title: t('Time'),
                dataIndex: 'createdAt',
                key: 'createdAt',
                width: 170,
                render: (val?: string) => (val ? new Date(val).toLocaleString() : '—'),
              },
              {
                title: t('Data source'),
                dataIndex: 'dataSourceKey',
                key: 'dataSourceKey',
                width: 120,
                render: (val: string) => <Tag color="geekblue">{val === ALL_DATASOURCES_VALUE ? t('All') : val}</Tag>,
              },
              {
                title: t('Archive type'),
                dataIndex: 'backupType',
                key: 'backupType',
                width: 140,
                render: (val: LogBackupItem['backupType']) => {
                  const color = val === 'audit_jsonl' ? 'purple' : val === 'slow_sql_jsonl' ? 'volcano' : 'cyan';
                  return <Tag color={color}>{val}</Tag>;
                },
              },
              {
                title: t('Original file / batch'),
                dataIndex: 'originalName',
                key: 'originalName',
                ellipsis: true,
                render: (val: string, rec) => (
                  <Space direction="vertical" size={0}>
                    <Text code>{val}</Text>
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {`${rec.storagePath ? `${rec.storagePath}/` : ''}${rec.filename}`}
                    </Text>
                  </Space>
                ),
              },
              {
                title: t('Storage'),
                dataIndex: 'storageName',
                key: 'storageName',
                width: 150,
                render: (val: string, rec) => <Tag>{`${val} [${rec.storageType || 'storage'}]`}</Tag>,
              },
              {
                title: t('Compressed / Raw'),
                key: 'sizes',
                width: 150,
                render: (_, rec) => `${rec.sizeFormatted} / ${rec.uncompressedFormatted}`,
              },
              {
                title: t('Lines / Rows'),
                dataIndex: 'recordCount',
                key: 'recordCount',
                width: 110,
              },
              {
                title: t('Mode'),
                key: 'mode',
                width: 130,
                render: (_, rec) =>
                  rec.localPurged ? (
                    <Tag color="green">{t('Offloaded')}</Tag>
                  ) : (
                    <Tag color="blue">{t('Backup copy')}</Tag>
                  ),
              },
              {
                title: t('Actions'),
                key: 'actions',
                width: 280,
                fixed: 'right',
                render: (_, rec) => (
                  <Space size="small" wrap>
                    <Button
                      size="small"
                      htmlType="button"
                      icon={<EyeOutlined />}
                      onClick={() => handleOpenPreview(rec)}
                    >
                      {t('Preview')}
                    </Button>
                    <Button
                      size="small"
                      htmlType="button"
                      icon={<CloudDownloadOutlined />}
                      onClick={() => handleDownload(rec)}
                    >
                      {t('Download')}
                    </Button>
                    {rec.backupType === 'audit_jsonl' || rec.backupType === 'slow_sql_jsonl' ? (
                      <Popconfirm
                        title={t('Restore archived records back into the main database table?')}
                        onConfirm={() => handleRestore(rec)}
                      >
                        <Button size="small" htmlType="button" icon={<RollbackOutlined />}>
                          {t('Restore DB')}
                        </Button>
                      </Popconfirm>
                    ) : null}
                    <Popconfirm
                      title={t('Delete this archive from external storage permanently?')}
                      onConfirm={() => handleDelete(rec)}
                    >
                      <Button size="small" danger htmlType="button" icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        </div>
      </Card>

      <Modal
        open={previewOpen}
        onCancel={() => setPreviewOpen(false)}
        footer={null}
        width={920}
        title={
          previewItem
            ? `${t('Remote Archive Stream Preview')}: ${previewItem.originalName} (${previewItem.storageName})`
            : t('Remote Archive Stream Preview')
        }
      >
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
            <Space wrap>
              <Input
                aria-label={t('Keyword')}
                style={{ width: 280 }}
                placeholder={t('Filter lines inside remote .gz archive...')}
                value={previewKeyword}
                onChange={(e) => setPreviewKeyword(e.target.value)}
                onPressEnter={() => previewItem && handleOpenPreview(previewItem, previewKeyword)}
              />
              <Button
                htmlType="button"
                icon={<SearchOutlined />}
                loading={loadingPreview}
                onClick={() => previewItem && handleOpenPreview(previewItem, previewKeyword)}
              >
                {t('Search')}
              </Button>
            </Space>
            {previewLines.length > 0 && previewItem ? (
              <Button
                size="small"
                htmlType="button"
                icon={<RobotOutlined />}
                onClick={() => {
                  setPreviewOpen(false);
                  onDiagnose({
                    logText: previewLines.slice(-40).join('\n'),
                    dataSource: previewItem.dataSourceKey,
                    recordType: previewItem.backupType === 'slow_sql_jsonl' ? 'slow_sql' : 'error',
                  });
                }}
              >
                {t('AI Diagnose')}
              </Button>
            ) : null}
          </Space>

          {previewTruncated ? (
            <Alert
              type="info"
              showIcon
              message={t('Showing first 300 matching lines streamed from external storage.')}
            />
          ) : null}

          <div
            role="log"
            aria-label={t('Remote Archive Stream Preview')}
            style={{
              background: '#141414',
              color: '#d9d9d9',
              fontFamily: 'Consolas, Monaco, monospace',
              fontSize: 12,
              lineHeight: 1.55,
              padding: 12,
              borderRadius: 6,
              maxHeight: 440,
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}
          >
            {loadingPreview
              ? t('Streaming and decompressing from external storage...')
              : previewLines.length > 0
                ? previewLines.join('\n')
                : t('No matching lines')}
          </div>
        </Space>
      </Modal>
    </Space>
  );
}
