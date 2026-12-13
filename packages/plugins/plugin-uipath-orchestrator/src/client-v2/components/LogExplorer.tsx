/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect, useState } from 'react';
import { Alert, Button, Descriptions, Drawer, Input, Segmented, Select, Space, Table, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useCurrentInstance, type LogQuickFilter } from '../context/InstanceContext';
import { toUiPathArray, useUiPathRequest } from '../hooks/useUiPathRequest';
import { useT } from '../locale';
import { combineFilters, containsFilter, dateRangeFilter } from '../utils/odataFilters';
import { isErrorLevel, parseRawLogJson } from '../utils/traceUtils';
import { CorrelationTracePanel } from '../CorrelationTracePanel';

type UiPathLog = Record<string, unknown>;

const levelColors: Record<string, string> = {
  Error: 'red',
  Warn: 'orange',
  Info: 'blue',
  Trace: 'default',
  Fatal: 'magenta',
};

const LOG_LEVELS = ['Trace', 'Info', 'Warn', 'Error', 'Fatal'];

function quickFilterToLevelParam(quickFilter: LogQuickFilter): string | undefined {
  if (quickFilter === 'errors') return 'Error,Fatal';
  if (quickFilter === 'warnPlus') return 'Warn,Error,Fatal';
  if (quickFilter === 'info') return 'Info';
  return undefined;
}

export const LogExplorer: React.FC = () => {
  const t = useT();
  const { dateRange, processFilter, queueFilter, instanceId, folderId, folderKey, folderPath, folderReady, drilldown } =
    useCurrentInstance();
  const [quickFilter, setQuickFilter] = useState<LogQuickFilter>('all');
  const [exactLevel, setExactLevel] = useState<string | undefined>();
  const [search, setSearch] = useState('');
  const [processInput, setProcessInput] = useState('');
  const [jobKeyInput, setJobKeyInput] = useState('');
  const [jobKey, setJobKey] = useState('');
  const [queueItem, setQueueItem] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [tracingLog, setTracingLog] = useState<UiPathLog | null>(null);

  useEffect(() => {
    if (!drilldown) return;
    if (drilldown.logQuickFilter) {
      setQuickFilter(drilldown.logQuickFilter);
      setExactLevel(undefined);
    }
    if (drilldown.logJobKey !== undefined) {
      setJobKeyInput(drilldown.logJobKey);
      setJobKey(drilldown.logJobKey);
    }
    if (drilldown.logQueueItem !== undefined) {
      setQueueItem(drilldown.logQueueItem);
    }
  }, [drilldown]);

  useEffect(() => {
    const timer = window.setTimeout(() => setJobKey(jobKeyInput), 350);
    return () => window.clearTimeout(timer);
  }, [jobKeyInput]);

  const effectiveLevel = exactLevel || quickFilterToLevelParam(quickFilter);
  const extraODataFilter = combineFilters([
    containsFilter('ProcessName', processInput || processFilter),
    dateRangeFilter('TimeStamp', dateRange),
  ]);

  useEffect(() => {
    setPage(1);
  }, [effectiveLevel, jobKey, search, queueItem, queueFilter, extraODataFilter, instanceId, folderId, folderKey]);

  const { data, meta, loading, error, refresh } = useUiPathRequest('uipathRobotLogs', 'search', {
    level: effectiveLevel,
    jobKey: jobKey.trim() || undefined,
    message: search || undefined,
    queueItem: queueItem || queueFilter || undefined,
    filter: extraODataFilter,
    top: pageSize,
    skip: (page - 1) * pageSize,
    count: true,
    orderby: 'TimeStamp desc',
  });
  const logs = toUiPathArray<UiPathLog>(data);
  const metaCount = meta && typeof meta === 'object' ? (meta as { count?: unknown }).count : undefined;
  const totalLogs =
    typeof metaCount === 'number' && Number.isFinite(metaCount)
      ? metaCount
      : (page - 1) * pageSize + logs.length + (logs.length === pageSize ? 1 : 0);
  const jobKeys =
    meta && typeof meta === 'object' && Array.isArray((meta as { jobKeys?: unknown }).jobKeys)
      ? (meta as { jobKeys: string[] }).jobKeys
      : [];

  const columns = [
    {
      title: t('Level'),
      dataIndex: 'Level',
      width: 82,
      render: (value: string) => <Tag color={levelColors[value] || 'default'}>{value}</Tag>,
    },
    {
      title: t('Time'),
      dataIndex: 'TimeStamp',
      width: 170,
      render: (value: string) => (value ? new Date(value).toLocaleString() : '-'),
    },
    { title: t('Process'), dataIndex: 'ProcessName', width: 170, ellipsis: true },
    { title: t('Robot'), dataIndex: 'RobotName', width: 130, ellipsis: true },
    {
      title: t('Machine'),
      dataIndex: 'HostMachineName',
      width: 135,
      ellipsis: true,
      render: (_: unknown, record: UiPathLog) => String(record.HostMachineName || record.MachineName || '-'),
    },
    {
      title: t('Message'),
      dataIndex: 'Message',
      ellipsis: true,
      render: (value: string, record: UiPathLog) => {
        const isErr = record.Level === 'Error' || record.Level === 'Fatal';
        return (
          <Typography.Text
            type={isErr ? 'danger' : undefined}
            style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {value || '-'}
          </Typography.Text>
        );
      },
    },
    {
      title: t('Job Key'),
      dataIndex: 'JobKey',
      width: 135,
      ellipsis: true,
      render: (value: string) =>
        value ? (
          <Button
            type="link"
            size="small"
            style={{ padding: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}
            aria-label={`${t('Filter by Job Key')} ${value}`}
            onClick={() => {
              setJobKeyInput(value);
              setJobKey(value);
            }}
          >
            {value}
          </Button>
        ) : (
          '-'
        ),
    },
    {
      title: t('Actions'),
      width: 105,
      render: (_: unknown, record: UiPathLog) => {
        const label = String(record.ProcessName || record.Id || '');
        const isErr = record.Level === 'Error' || record.Level === 'Fatal';
        return (
          <Button
            size="small"
            type={isErr ? 'primary' : 'default'}
            danger={isErr}
            aria-label={`${t('Trace')} ${label}`}
            onClick={() => setTracingLog(record)}
          >
            {t('Trace')}
          </Button>
        );
      },
    },
  ];

  return (
    <div>
      {error ? (
        <Alert type="error" showIcon message={t('Failed')} description={error.message} style={{ marginBottom: 12 }} />
      ) : null}

      <Space style={{ marginBottom: 12, width: '100%', justifyContent: 'space-between' }} wrap size="small">
        <Segmented
          aria-label={t('Quick log level filter')}
          size="small"
          value={exactLevel ? 'all' : quickFilter}
          onChange={(val) => {
            setExactLevel(undefined);
            setQuickFilter(val as LogQuickFilter);
          }}
          options={[
            { label: t('All'), value: 'all' },
            { label: t('Error + Fatal'), value: 'errors' },
            { label: t('Warn+'), value: 'warnPlus' },
            { label: t('Info'), value: 'info' },
          ]}
        />
        <Button size="small" onClick={() => refresh()} icon={<ReloadOutlined />}>
          {t('Refresh')}
        </Button>
      </Space>

      <Space style={{ marginBottom: 12 }} wrap size="small">
        <Select
          aria-label={t('Log level')}
          placeholder={t('Exact level')}
          allowClear
          style={{ width: 125 }}
          value={exactLevel}
          onChange={(val) => {
            setExactLevel(val);
            if (val) setQuickFilter('all');
          }}
          options={LOG_LEVELS.map((value) => ({ label: value, value }))}
        />
        <Input.Search
          aria-label={t('Search process name')}
          placeholder={t('Search process name')}
          style={{ width: 190 }}
          onSearch={setProcessInput}
          allowClear
        />
        <Input
          aria-label={t('Job Key')}
          placeholder={t('Job Key')}
          style={{ width: 185 }}
          value={jobKeyInput}
          onChange={(event) => setJobKeyInput(event.target.value)}
          allowClear
        />
        <Input.Search
          aria-label={t('Queue item ID/key/reference')}
          placeholder={t('Queue item ID/key/reference')}
          style={{ width: 225 }}
          value={queueItem}
          onChange={(event) => setQueueItem(event.target.value)}
          onSearch={setQueueItem}
          allowClear
        />
        <Input.Search
          aria-label={t('Search message')}
          placeholder={t('Search message')}
          style={{ width: 230 }}
          onSearch={setSearch}
          allowClear
        />
      </Space>
      {jobKeys.length ? (
        <Space style={{ marginBottom: 12 }} wrap>
          <span>{t('Resolved job keys')}:</span>
          {jobKeys.map((key) => (
            <Button
              key={key}
              size="small"
              onClick={() => {
                setJobKeyInput(key);
                setJobKey(key);
              }}
            >
              {key}
            </Button>
          ))}
        </Space>
      ) : null}
      {meta && Array.isArray((meta as { diagnostics?: string[] }).diagnostics)
        ? (meta as { diagnostics: string[] }).diagnostics.map((reason) => (
            <Alert key={reason} type="warning" message={t(reason)} style={{ marginBottom: 12 }} />
          ))
        : null}
      <Table
        dataSource={logs}
        columns={columns}
        rowKey={(record) => String(record.Id)}
        loading={loading}
        size="small"
        expandable={{
          expandedRowRender: (record) => {
            const rawJson = parseRawLogJson(record);
            return (
              <Space direction="vertical" size="small" style={{ width: '100%' }}>
                <Descriptions size="small" column={3} bordered>
                  <Descriptions.Item label={t('Process')}>{String(record.ProcessName || '-')}</Descriptions.Item>
                  <Descriptions.Item label={t('Robot')}>{String(record.RobotName || '-')}</Descriptions.Item>
                  <Descriptions.Item label={t('Job Key')}>{String(record.JobKey || '-')}</Descriptions.Item>
                </Descriptions>
                <pre
                  style={{
                    margin: 0,
                    padding: 8,
                    background: isErrorLevel(record.Level) ? '#fff2f0' : '#fafafa',
                    border: '1px solid #f0f0f0',
                    borderRadius: 4,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    maxHeight: 220,
                    overflow: 'auto',
                    fontSize: 12,
                  }}
                >
                  {String(record.Message || '-')}
                </pre>
                {rawJson ? (
                  <div>
                    <Typography.Text strong>{t('Raw Message JSON')}</Typography.Text>
                    <pre
                      style={{
                        marginTop: 4,
                        marginBottom: 0,
                        padding: 8,
                        background: '#fafafa',
                        border: '1px solid #f0f0f0',
                        borderRadius: 4,
                        maxHeight: 220,
                        overflow: 'auto',
                        fontSize: 12,
                      }}
                    >
                      {JSON.stringify(rawJson, null, 2)}
                    </pre>
                  </div>
                ) : null}
              </Space>
            );
          },
        }}
        pagination={{
          current: page,
          pageSize,
          total: totalLogs,
          showSizeChanger: true,
          pageSizeOptions: [25, 50, 100],
          onChange: (nextPage, nextSize) => {
            setPage(nextSize !== pageSize ? 1 : nextPage);
            setPageSize(nextSize);
          },
        }}
        scroll={{ x: 1200 }}
      />
      <Drawer title={t('Execution Trace')} open={Boolean(tracingLog)} onClose={() => setTracingLog(null)} width={920}>
        {tracingLog ? (
          <CorrelationTracePanel
            target={{ kind: 'log', log: tracingLog }}
            instanceId={instanceId}
            folderId={folderId}
            folderKey={folderKey}
            folderPath={folderPath}
            folderReady={folderReady}
            onCloseDrawer={() => setTracingLog(null)}
          />
        ) : null}
      </Drawer>
    </div>
  );
};
