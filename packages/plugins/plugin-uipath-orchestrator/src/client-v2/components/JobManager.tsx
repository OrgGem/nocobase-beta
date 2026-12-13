// SPDX-License-Identifier: Apache-2.0

/**
 * Job Manager — read-only monitoring table with quick triage filters, duration, and 1-click execution trace
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { CorrelationTracePanel } from '../CorrelationTracePanel';
import { useCurrentInstance, type JobQuickFilter } from '../context/InstanceContext';
import { toUiPathArray, useUiPathRequest } from '../hooks/useUiPathRequest';
import { useT } from '../locale';
import {
  combineFilters,
  containsFilter,
  dateRangeFilter,
  equalsFilter,
  formatDuration,
  guidEqualsFilter,
  inFilter,
  isUuid,
} from '../utils/odataFilters';

const stateColors: Record<string, string> = {
  Faulted: 'red',
  Stopped: 'orange',
  Stopping: 'orange',
  Terminating: 'volcano',
  Running: 'blue',
  Pending: 'gold',
  Successful: 'green',
  Suspended: 'purple',
};

const JOB_STATES = [
  'Pending',
  'Running',
  'Stopping',
  'Terminating',
  'Successful',
  'Faulted',
  'Stopped',
  'Suspended',
  'Resumed',
];
const JOB_DATE_FIELDS = ['CreationTime', 'StartTime', 'EndTime'];
const JOB_SOURCES = ['Manual', 'Schedule', 'Queue', 'Agent', 'StudioWeb', 'IntegrationTrigger', 'StudioDesktop'];

function releaseSearchFilter(value?: string): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  return isUuid(text) ? equalsFilter('Release/Key', text) : containsFilter('ReleaseName', text);
}

function quickFilterToStateOData(quickFilter: JobQuickFilter): string | undefined {
  if (quickFilter === 'issues') return inFilter('State', ['Faulted', 'Stopped']);
  if (quickFilter === 'running') return equalsFilter('State', 'Running');
  if (quickFilter === 'pending') return equalsFilter('State', 'Pending');
  if (quickFilter === 'successful') return equalsFilter('State', 'Successful');
  return undefined;
}

export const JobManager: React.FC = () => {
  const t = useT();
  const { dateRange, processFilter, instanceId, folderId, folderKey, folderPath, folderReady, drilldown } =
    useCurrentInstance();
  const [quickFilter, setQuickFilter] = useState<JobQuickFilter>('all');
  const [stateFilter, setStateFilter] = useState<string | undefined>();
  const [search, setSearch] = useState('');
  const [jobKeyInput, setJobKeyInput] = useState('');
  const [jobKey, setJobKey] = useState('');
  const [source, setSource] = useState<string | undefined>();
  const [machineInput, setMachineInput] = useState('');
  const [machine, setMachine] = useState('');
  const [dateField, setDateField] = useState('CreationTime');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selectedJob, setSelectedJob] = useState<Record<string, unknown> | null>(null);
  const [drawerTab, setDrawerTab] = useState<'information' | 'trace'>('information');

  useEffect(() => {
    if (drilldown?.jobQuickFilter) {
      setQuickFilter(drilldown.jobQuickFilter);
      setStateFilter(undefined);
    }
  }, [drilldown]);

  useEffect(() => {
    const timer = window.setTimeout(() => setJobKey(jobKeyInput), 350);
    return () => window.clearTimeout(timer);
  }, [jobKeyInput]);

  useEffect(() => {
    const timer = window.setTimeout(() => setMachine(machineInput), 350);
    return () => window.clearTimeout(timer);
  }, [machineInput]);

  const filter = combineFilters([
    stateFilter ? equalsFilter('State', stateFilter) : quickFilterToStateOData(quickFilter),
    releaseSearchFilter(processFilter),
    releaseSearchFilter(search),
    guidEqualsFilter('Key', jobKey.trim() || undefined),
    equalsFilter('SourceType', source),
    containsFilter('HostMachineName', machine),
    dateRangeFilter(dateField, dateRange),
  ]);

  useEffect(() => {
    setPage(1);
  }, [filter, instanceId, folderId, folderKey]);

  const { data, meta, loading, error, refresh } = useUiPathRequest('uipathJobs', 'list', {
    filter,
    top: pageSize,
    skip: (page - 1) * pageSize,
    count: true,
    orderby: 'CreationTime desc',
  });
  const jobs = toUiPathArray<Record<string, unknown>>(data);
  const metaCount = meta && typeof meta === 'object' ? (meta as { count?: unknown }).count : undefined;
  const totalJobs =
    typeof metaCount === 'number' && Number.isFinite(metaCount)
      ? metaCount
      : (page - 1) * pageSize + jobs.length + (jobs.length === pageSize ? 1 : 0);

  const openJobDrawer = (record: Record<string, unknown>, initialTab: 'information' | 'trace') => {
    setDrawerTab(initialTab);
    setSelectedJob(record);
  };

  const columns = [
    { title: t('ID'), dataIndex: 'Id', width: 76 },
    { title: t('Process'), dataIndex: 'ReleaseName', ellipsis: true },
    {
      title: t('State'),
      dataIndex: 'State',
      width: 105,
      render: (s: string) => <Tag color={stateColors[s] || 'default'}>{s}</Tag>,
    },
    {
      title: t('Duration'),
      width: 90,
      render: (_: unknown, record: Record<string, unknown>) =>
        formatDuration(
          typeof record.StartTime === 'string' ? record.StartTime : undefined,
          typeof record.EndTime === 'string' ? record.EndTime : undefined,
          record.State === 'Running',
        ),
    },
    { title: t('Machine'), dataIndex: 'HostMachineName', width: 145, ellipsis: true },
    {
      title: t('Started'),
      dataIndex: 'StartTime',
      width: 170,
      render: (v: string) => (v ? new Date(v).toLocaleString() : '-'),
    },
    {
      title: t('Info'),
      dataIndex: 'Info',
      ellipsis: true,
      render: (v: string, record: Record<string, unknown>) =>
        v ? (
          <Typography.Text
            type={record.State === 'Faulted' || record.State === 'Stopped' ? 'danger' : undefined}
            style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {v}
          </Typography.Text>
        ) : (
          '-'
        ),
    },
    {
      title: t('Actions'),
      width: 145,
      render: (_: unknown, record: Record<string, unknown>) => {
        const label = String(record.ReleaseName || record.Id || '');
        return (
          <Space size={4}>
            <Button
              size="small"
              type={record.State === 'Faulted' || record.State === 'Stopped' ? 'primary' : 'default'}
              danger={record.State === 'Faulted'}
              aria-label={`${t('Trace')} ${label}`}
              onClick={() => openJobDrawer(record, 'trace')}
            >
              {t('Trace')}
            </Button>
            <Button
              size="small"
              aria-label={`${t('Detail')} ${label}`}
              onClick={() => openJobDrawer(record, 'information')}
            >
              {t('Detail')}
            </Button>
          </Space>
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
          aria-label={t('Quick job filter')}
          size="small"
          value={stateFilter ? 'all' : quickFilter}
          onChange={(val) => {
            setStateFilter(undefined);
            setQuickFilter(val as JobQuickFilter);
          }}
          options={[
            { label: t('All'), value: 'all' },
            { label: t('Issues (Faulted / Stopped)'), value: 'issues' },
            { label: t('Running'), value: 'running' },
            { label: t('Pending'), value: 'pending' },
            { label: t('Successful'), value: 'successful' },
          ]}
        />
        <Button size="small" onClick={() => refresh()} icon={<ReloadOutlined />}>
          {t('Refresh')}
        </Button>
      </Space>

      <Space style={{ marginBottom: 12 }} wrap size="small">
        <Input.Search
          aria-label={t('Search process name')}
          placeholder={t('Search process name')}
          style={{ width: 230 }}
          onSearch={setSearch}
          allowClear
        />
        <Select
          aria-label={t('Filter by state')}
          placeholder={t('Exact state')}
          allowClear
          style={{ width: 145 }}
          value={stateFilter}
          onChange={(val) => {
            setStateFilter(val);
            if (val) setQuickFilter('all');
          }}
          options={JOB_STATES.map((s) => ({ label: s, value: s }))}
        />
        <Input
          aria-label={t('Job Key')}
          placeholder={t('Job Key')}
          style={{ width: 180 }}
          value={jobKeyInput}
          onChange={(event) => setJobKeyInput(event.target.value)}
          allowClear
        />
        <Select
          aria-label={t('Source')}
          placeholder={t('Source')}
          allowClear
          style={{ width: 140 }}
          value={source}
          onChange={setSource}
          options={JOB_SOURCES.map((value) => ({ label: value, value }))}
        />
        <Input
          aria-label={t('Machine')}
          placeholder={t('Machine')}
          style={{ width: 160 }}
          value={machineInput}
          onChange={(event) => setMachineInput(event.target.value)}
          allowClear
        />
        <Select
          aria-label={t('Date field')}
          value={dateField}
          style={{ width: 140 }}
          onChange={setDateField}
          options={JOB_DATE_FIELDS.map((value) => ({ label: value, value }))}
        />
      </Space>

      <Table
        dataSource={jobs}
        columns={columns}
        rowKey="Id"
        loading={loading}
        size="small"
        expandable={{
          rowExpandable: (record) =>
            Boolean(record.Info || record.InputArguments || record.OutputArguments || record.Key),
          expandedRowRender: (record) => (
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              <Descriptions size="small" column={3} bordered>
                <Descriptions.Item label={t('Key')}>{String(record.Key || '-')}</Descriptions.Item>
                <Descriptions.Item label={t('Source')}>
                  {String(record.SourceType || record.Source || '-')}
                </Descriptions.Item>
                <Descriptions.Item label={t('End')}>
                  {record.EndTime ? new Date(String(record.EndTime)).toLocaleString() : '-'}
                </Descriptions.Item>
              </Descriptions>
              {record.Info ? (
                <pre
                  style={{
                    margin: 0,
                    padding: 8,
                    background: record.State === 'Faulted' || record.State === 'Stopped' ? '#fff2f0' : '#fafafa',
                    border: '1px solid #f0f0f0',
                    borderRadius: 4,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    maxHeight: 200,
                    overflow: 'auto',
                    fontSize: 12,
                  }}
                >
                  {String(record.Info)}
                </pre>
              ) : null}
            </Space>
          ),
        }}
        pagination={{
          current: page,
          pageSize,
          total: totalJobs,
          showSizeChanger: true,
          pageSizeOptions: [25, 50, 100],
          showTotal: (total) => `${total} ${t('jobs')}`,
          onChange: (nextPage, nextSize) => {
            setPage(nextSize !== pageSize ? 1 : nextPage);
            setPageSize(nextSize);
          },
        }}
      />

      <Drawer title={t('Job Detail')} open={!!selectedJob} onClose={() => setSelectedJob(null)} width={920}>
        {selectedJob && (
          <Tabs
            activeKey={drawerTab}
            onChange={(key) => setDrawerTab(key as 'information' | 'trace')}
            items={[
              {
                key: 'information',
                label: t('Information'),
                children: (
                  <Descriptions column={1} bordered size="small">
                    <Descriptions.Item label={t('ID')}>{String(selectedJob.Id ?? '-')}</Descriptions.Item>
                    <Descriptions.Item label={t('Key')}>{String(selectedJob.Key ?? '-')}</Descriptions.Item>
                    <Descriptions.Item label={t('State')}>
                      <Tag color={stateColors[String(selectedJob.State || '')]}>{String(selectedJob.State ?? '-')}</Tag>
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Process')}>{String(selectedJob.ReleaseName ?? '-')}</Descriptions.Item>
                    <Descriptions.Item label={t('Machine')}>
                      {String(selectedJob.HostMachineName ?? '-')}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Source')}>
                      {String(selectedJob.SourceType || selectedJob.Source || '-')}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Duration')}>
                      {formatDuration(
                        typeof selectedJob.StartTime === 'string' ? selectedJob.StartTime : undefined,
                        typeof selectedJob.EndTime === 'string' ? selectedJob.EndTime : undefined,
                        selectedJob.State === 'Running',
                      )}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Start')}>
                      {selectedJob.StartTime ? new Date(String(selectedJob.StartTime)).toLocaleString() : '-'}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('End')}>
                      {selectedJob.EndTime ? new Date(String(selectedJob.EndTime)).toLocaleString() : '-'}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Info')}>{String(selectedJob.Info || '-')}</Descriptions.Item>
                    <Descriptions.Item label={t('Input Args')}>
                      <pre style={{ maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
                        {String(selectedJob.InputArguments || '-')}
                      </pre>
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Output Args')}>
                      <pre style={{ maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
                        {String(selectedJob.OutputArguments || '-')}
                      </pre>
                    </Descriptions.Item>
                  </Descriptions>
                ),
              },
              {
                key: 'trace',
                label: t('Execution Trace'),
                children: (
                  <CorrelationTracePanel
                    target={{
                      kind: 'job',
                      id: selectedJob.Id as string | number | undefined,
                      jobKey: typeof selectedJob.Key === 'string' ? selectedJob.Key : undefined,
                    }}
                    instanceId={instanceId}
                    folderId={folderId}
                    folderKey={folderKey}
                    folderPath={folderPath}
                    folderReady={folderReady}
                    onCloseDrawer={() => setSelectedJob(null)}
                  />
                ),
              },
            ]}
          />
        )}
      </Drawer>
    </div>
  );
};
