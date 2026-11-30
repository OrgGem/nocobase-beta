// SPDX-License-Identifier: Apache-2.0

import { ClearOutlined, DownloadOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  InputNumber,
  Popconfirm,
  Row,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  message,
} from 'antd';
import React, { useCallback, useEffect, useState } from 'react';
import type { CollectionSummary } from '../../api/database-plus';
import {
  ALL_DATASOURCES_VALUE,
  fetchLogConfigs,
  fetchStorageStats,
  resetScopedLogConfigs,
  runCleanBatch,
  runCleanLogs,
  saveLogConfigs,
  type StorageStatsResponse,
} from '../../api/logs';
import { useT } from '../../locale';

interface RuntimeConfigTabProps {
  dataSource: string;
  collections: CollectionSummary[];
}

function parseJsonArray(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export default function RuntimeConfigTab({ dataSource, collections }: RuntimeConfigTabProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [loggerLevel, setLoggerLevel] = useState('info');
  const [sqlLogging, setSqlLogging] = useState(true);
  const [slowEnabled, setSlowEnabled] = useState(true);
  const [slowThresholdMs, setSlowThresholdMs] = useState(500);
  const [auditEnabled, setAuditEnabled] = useState(true);
  const [recordDiff, setRecordDiff] = useState(true);
  const [zeroDiffSkip, setZeroDiffSkip] = useState(true);
  const [auditWhitelist, setAuditWhitelist] = useState<string[]>([]);
  const [auditExcluded, setAuditExcluded] = useState<string[]>([]);
  const [retentionDays, setRetentionDays] = useState(15);
  const [maxDiskMb, setMaxDiskMb] = useState(2048);
  const [autoCleanEnabled, setAutoCleanEnabled] = useState(true);

  const [hasOverrides, setHasOverrides] = useState(false);
  const [storage, setStorage] = useState<StorageStatsResponse>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const isScopedDataSource = dataSource !== ALL_DATASOURCES_VALUE;

  const loadConfigAndStorage = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, statsRes] = await Promise.all([
        fetchLogConfigs(api, dataSource),
        fetchStorageStats(api, dataSource),
      ]);
      const eff = cfgRes.effective || {};
      setHasOverrides(Object.keys(cfgRes.overrides || {}).length > 0);
      setLoggerLevel(eff.logger_level || 'info');
      setSqlLogging(eff.sql_logging !== 'false');
      setSlowEnabled(eff.slow_query_enabled !== 'false');
      setSlowThresholdMs(Number(eff.slow_query_threshold_ms || 500));
      setAuditEnabled(eff.audit_log_enabled !== 'false');
      setRecordDiff(eff.audit_record_diff !== 'false');
      setZeroDiffSkip(eff.audit_zero_diff_skip !== 'false');
      setAuditWhitelist(parseJsonArray(eff.audit_collections));
      setAuditExcluded(parseJsonArray(eff.audit_exclude_collections));
      setRetentionDays(Number(eff.retention_days || 15));
      setMaxDiskMb(Number(eff.max_disk_size_mb || 2048));
      setAutoCleanEnabled(eff.auto_clean_enabled !== 'false');
      setStorage(statsRes);
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api, dataSource]);

  useEffect(() => {
    loadConfigAndStorage();
  }, [loadConfigAndStorage]);

  async function handleSave() {
    setSaving(true);
    try {
      await saveLogConfigs(api, dataSource, {
        ...(dataSource === ALL_DATASOURCES_VALUE || dataSource === 'main' ? { logger_level: loggerLevel } : {}),
        sql_logging: sqlLogging,
        slow_query_enabled: slowEnabled,
        slow_query_threshold_ms: slowThresholdMs,
        audit_log_enabled: auditEnabled,
        audit_record_diff: recordDiff,
        audit_zero_diff_skip: zeroDiffSkip,
        audit_collections: auditWhitelist,
        audit_exclude_collections: auditExcluded,
        retention_days: retentionDays,
        max_disk_size_mb: maxDiskMb,
        auto_clean_enabled: autoCleanEnabled,
      });
      message.success(t('Runtime log configuration applied without restart'));
      await loadConfigAndStorage();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleResetOverrides() {
    if (!isScopedDataSource) return;
    try {
      await resetScopedLogConfigs(api, dataSource);
      message.success(t('Data source overrides reset to global defaults'));
      await loadConfigAndStorage();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRunCleanup() {
    setCleaning(true);
    try {
      const res = await runCleanLogs(api, dataSource);
      message.success(
        `${t('Cleanup completed')}: ${res.deletedCount} files (${res.freedFormatted}), ${res.dbDeletedCount} DB rows`,
      );
      await loadConfigAndStorage();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCleaning(false);
    }
  }

  async function handlePurgeTable(collectionName: string) {
    setCleaning(true);
    try {
      let loops = 0;
      let remaining = 1;
      while (remaining > 0 && loops < 10) {
        const res = await runCleanBatch(api, { collectionName, limit: 25_000, dataSource });
        remaining = res.remainingCount;
        loops += 1;
      }
      message.success(`${t('Cleared records in')} ${collectionName}`);
      await loadConfigAndStorage();
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCleaning(false);
    }
  }

  const collectionSelectOptions = collections.map((c) => ({
    value: c.name,
    label: `${c.title} (${c.name})`,
  }));

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        message={
          isScopedDataSource
            ? `${t('Configuring overrides for data source')}: ${dataSource}`
            : t('Configuring global default settings across all data sources')
        }
      />

      <Card
        size="small"
        loading={loading}
        title={t('Runtime Logger & Audit Configuration')}
        extra={
          hasOverrides && isScopedDataSource ? (
            <Popconfirm title={t('Reset overrides for this data source?')} onConfirm={handleResetOverrides}>
              <Button size="small" htmlType="button" icon={<ReloadOutlined />}>
                {t('Reset overrides')}
              </Button>
            </Popconfirm>
          ) : null
        }
      >
        <Form layout="vertical">
          <Row gutter={[16, 8]}>
            <Col xs={24} sm={12} md={6}>
              <Form.Item label={t('Global Winston log level')} htmlFor="dpm-cfg-level">
                <Select
                  id="dpm-cfg-level"
                  disabled={isScopedDataSource && dataSource !== 'main'}
                  value={loggerLevel}
                  onChange={setLoggerLevel}
                  options={['trace', 'debug', 'info', 'warn', 'error'].map((lvl) => ({
                    value: lvl,
                    label: lvl.toUpperCase(),
                  }))}
                />
              </Form.Item>
            </Col>

            <Col xs={12} sm={6} md={4}>
              <Form.Item label={t('SQL query logging')} htmlFor="dpm-cfg-sql">
                <Switch id="dpm-cfg-sql" checked={sqlLogging} onChange={setSqlLogging} />
              </Form.Item>
            </Col>

            <Col xs={12} sm={6} md={4}>
              <Form.Item label={t('Slow SQL monitor')} htmlFor="dpm-cfg-slow">
                <Switch id="dpm-cfg-slow" checked={slowEnabled} onChange={setSlowEnabled} />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={5}>
              <Form.Item label={t('Slow SQL threshold (ms)')} htmlFor="dpm-cfg-slow-ms">
                <InputNumber
                  id="dpm-cfg-slow-ms"
                  min={20}
                  max={60000}
                  step={50}
                  style={{ width: '100%' }}
                  value={slowThresholdMs}
                  onChange={(v) => setSlowThresholdMs(Number(v ?? 500))}
                />
              </Form.Item>
            </Col>

            <Col xs={12} sm={6} md={5}>
              <Form.Item label={t('Operation audit trail')} htmlFor="dpm-cfg-audit">
                <Switch id="dpm-cfg-audit" checked={auditEnabled} onChange={setAuditEnabled} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={[16, 8]}>
            <Col xs={12} sm={6} md={4}>
              <Form.Item label={t('Record field diff')} htmlFor="dpm-cfg-diff">
                <Switch id="dpm-cfg-diff" checked={recordDiff} onChange={setRecordDiff} />
              </Form.Item>
            </Col>

            <Col xs={12} sm={6} md={4}>
              <Form.Item label={t('Skip zero-diff updates')} htmlFor="dpm-cfg-zerodiff">
                <Switch id="dpm-cfg-zerodiff" checked={zeroDiffSkip} onChange={setZeroDiffSkip} />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item label={t('Audit collection whitelist')} htmlFor="dpm-cfg-whitelist">
                <Select
                  id="dpm-cfg-whitelist"
                  mode="tags"
                  allowClear
                  value={auditWhitelist}
                  onChange={setAuditWhitelist}
                  options={collectionSelectOptions}
                  placeholder={t('Empty = audit all non-system collections')}
                />
              </Form.Item>
            </Col>

            <Col xs={24} sm={12} md={8}>
              <Form.Item label={t('Excluded audit collections')} htmlFor="dpm-cfg-exclude">
                <Select
                  id="dpm-cfg-exclude"
                  mode="tags"
                  allowClear
                  value={auditExcluded}
                  onChange={setAuditExcluded}
                  options={collectionSelectOptions}
                  placeholder={t('Collections to exclude from audit')}
                />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={[16, 8]}>
            <Col xs={12} sm={8} md={5}>
              <Form.Item label={t('Retention days')} htmlFor="dpm-cfg-ret-days">
                <InputNumber
                  id="dpm-cfg-ret-days"
                  min={1}
                  max={3650}
                  style={{ width: '100%' }}
                  value={retentionDays}
                  onChange={(v) => setRetentionDays(Number(v ?? 15))}
                />
              </Form.Item>
            </Col>

            <Col xs={12} sm={8} md={5}>
              <Form.Item label={t('Disk quota ceiling (MB)')} htmlFor="dpm-cfg-disk-mb">
                <InputNumber
                  id="dpm-cfg-disk-mb"
                  min={128}
                  max={102400}
                  step={256}
                  style={{ width: '100%' }}
                  value={maxDiskMb}
                  onChange={(v) => setMaxDiskMb(Number(v ?? 2048))}
                />
              </Form.Item>
            </Col>

            <Col xs={12} sm={8} md={5}>
              <Form.Item label={t('HA scheduled cleanup')} htmlFor="dpm-cfg-autoclean">
                <Switch id="dpm-cfg-autoclean" checked={autoCleanEnabled} onChange={setAutoCleanEnabled} />
              </Form.Item>
            </Col>
          </Row>

          <Button type="primary" htmlType="button" icon={<SaveOutlined />} loading={saving} onClick={handleSave}>
            {t('Apply & Save')}
          </Button>
        </Form>
      </Card>

      <Card
        size="small"
        loading={loading}
        title={t('Storage Footprint & Lifecycle Archiving')}
        extra={
          <Space wrap>
            <Button
              size="small"
              htmlType="button"
              icon={<DownloadOutlined />}
              onClick={() =>
                window.open(
                  `/api/databasePlusManager:logsDownload?dataSource=${encodeURIComponent(dataSource)}`,
                  '_blank',
                  'noopener,noreferrer',
                )
              }
            >
              {t('Export .tar.gz archive')}
            </Button>
            <Popconfirm title={t('Clean expired files and DB rows now?')} onConfirm={handleRunCleanup}>
              <Button size="small" htmlType="button" icon={<ClearOutlined />} loading={cleaning}>
                {t('Clean expired now')}
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Row gutter={[12, 12]}>
            <Col xs={12} md={6}>
              <Statistic title={t('Total footprint')} value={storage?.totalSizeFormatted || '0 B'} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic
                title={t('Log files')}
                value={`${storage?.fileStats.totalFiles ?? 0} (${storage?.fileStats.totalSizeFormatted || '0 B'})`}
              />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title={t('Stored DB rows')} value={storage?.dbStats.totalRows ?? 0} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title={t('Estimated DB size')} value={storage?.dbStats.estimatedSizeFormatted || '0 B'} />
            </Col>
          </Row>

          <Table
            rowKey="collection"
            size="small"
            pagination={false}
            dataSource={storage?.dbStats.tables || []}
            columns={[
              { title: t('Internal storage table (main DB)'), dataIndex: 'collection', key: 'collection' },
              { title: t('Row count'), dataIndex: 'count', key: 'count', width: 130 },
              {
                title: t('Estimated size'),
                dataIndex: 'estimatedFormatted',
                key: 'estimatedFormatted',
                width: 150,
                render: (v: string) => <Tag>{v}</Tag>,
              },
              {
                title: t('Actions'),
                key: 'actions',
                width: 160,
                render: (_, rec) => (
                  <Popconfirm
                    title={t('Purge records in this table for the selected scope?')}
                    onConfirm={() => handlePurgeTable(rec.collection)}
                  >
                    <Button danger size="small" htmlType="button" loading={cleaning} disabled={rec.count === 0}>
                      {t('Purge rows')}
                    </Button>
                  </Popconfirm>
                ),
              },
            ]}
          />
        </Space>
      </Card>
    </Space>
  );
}
