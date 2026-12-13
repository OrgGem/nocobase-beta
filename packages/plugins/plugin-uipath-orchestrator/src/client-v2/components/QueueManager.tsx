// SPDX-License-Identifier: Apache-2.0

/**
 * Queue Manager — items-first triage table with queue name resolution, exception details, and 1-click trace
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Input,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useCurrentInstance, type QueueQuickFilter } from '../context/InstanceContext';
import { toUiPathArray, useUiPathRequest } from '../hooks/useUiPathRequest';
import { useT } from '../locale';
import { QueueItemTracePanel } from './QueueItemTracePanel';
import { combineFilters, containsFilter, dateRangeFilter, equalsFilter, inFilter } from '../utils/odataFilters';

const statusColors: Record<string, string> = {
  New: 'blue',
  InProgress: 'processing',
  Failed: 'red',
  Successful: 'green',
  Abandoned: 'gold',
  Retried: 'orange',
  Deleted: 'default',
};
const QUEUE_PRIORITIES = ['Low', 'Normal', 'High'];
const QUEUE_DATE_FIELDS = ['CreationTime', 'StartProcessing', 'EndProcessing'];

function quickFilterToQueueOData(quickFilter: QueueQuickFilter): string | undefined {
  if (quickFilter === 'failed') return inFilter('Status', ['Failed', 'Abandoned']);
  if (quickFilter === 'appException') return equalsFilter('ProcessingExceptionType', 'ApplicationException');
  if (quickFilter === 'businessException') return equalsFilter('ProcessingExceptionType', 'BusinessException');
  if (quickFilter === 'abandoned') return equalsFilter('Status', 'Abandoned');
  if (quickFilter === 'retried') return equalsFilter('Status', 'Retried');
  if (quickFilter === 'active') return inFilter('Status', ['New', 'InProgress']);
  return undefined;
}

export const QueueManager: React.FC = () => {
  const t = useT();
  const { instanceId, folderId, folderKey, dateRange, queueFilter, drilldown } = useCurrentInstance();
  const [subTab, setSubTab] = useState<'items' | 'definitions'>('items');
  const [quickFilter, setQuickFilter] = useState<QueueQuickFilter>('all');
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [priorityFilter, setPriorityFilter] = useState<string | undefined>();
  const [queueDefinitionId, setQueueDefinitionId] = useState<number | undefined>();
  const [referenceInput, setReferenceInput] = useState('');
  const [reference, setReference] = useState('');
  const [exceptionOnly, setExceptionOnly] = useState(false);
  const [dateField, setDateField] = useState('CreationTime');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selectedItem, setSelectedItem] = useState<Record<string, unknown> | null>(null);
  const [drawerTab, setDrawerTab] = useState<'info' | 'trace'>('info');

  useEffect(() => {
    if (drilldown?.queueQuickFilter) {
      setSubTab('items');
      setQuickFilter(drilldown.queueQuickFilter);
      setStatusFilter(undefined);
    }
  }, [drilldown]);

  useEffect(() => {
    const timer = window.setTimeout(() => setReference(referenceInput), 350);
    return () => window.clearTimeout(timer);
  }, [referenceInput]);

  const definitionFilter = containsFilter('Name', queueFilter);
  const itemFilter = combineFilters([
    statusFilter ? equalsFilter('Status', statusFilter) : quickFilterToQueueOData(quickFilter),
    equalsFilter('Priority', priorityFilter),
    equalsFilter('QueueDefinitionId', queueDefinitionId),
    queueFilter && /^\d+$/.test(queueFilter.trim())
      ? equalsFilter('QueueDefinitionId', Number(queueFilter.trim()))
      : containsFilter('Reference', queueFilter),
    containsFilter('Reference', reference),
    exceptionOnly ? 'ProcessingExceptionType ne null' : undefined,
    dateRangeFilter(dateField, dateRange),
  ]);

  useEffect(() => {
    setPage(1);
  }, [itemFilter, instanceId, folderId, folderKey]);

  const {
    data: defs,
    loading: defsLoading,
    error: defsError,
  } = useUiPathRequest('uipathQueues', 'definitions', {
    filter: definitionFilter,
    top: 100,
    orderby: 'Name asc',
  });
  const {
    data: items,
    meta: itemsMeta,
    loading: itemsLoading,
    error: itemsError,
    refresh,
  } = useUiPathRequest('uipathQueues', 'items', {
    filter: itemFilter,
    top: pageSize,
    skip: (page - 1) * pageSize,
    count: true,
    orderby: 'CreationTime desc',
  });
  const definitions = toUiPathArray<Record<string, unknown>>(defs);
  const queueItems = toUiPathArray<Record<string, unknown>>(items);
  const itemsMetaCount =
    itemsMeta && typeof itemsMeta === 'object' ? (itemsMeta as { count?: unknown }).count : undefined;
  const totalItems =
    typeof itemsMetaCount === 'number' && Number.isFinite(itemsMetaCount)
      ? itemsMetaCount
      : (page - 1) * pageSize + queueItems.length + (queueItems.length === pageSize ? 1 : 0);

  const queueNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const def of definitions) {
      const id = Number(def.Id);
      if (Number.isFinite(id) && typeof def.Name === 'string' && def.Name) {
        map.set(id, def.Name);
      }
    }
    return map;
  }, [definitions]);

  const openItemDrawer = (record: Record<string, unknown>, initialTab: 'info' | 'trace') => {
    setDrawerTab(initialTab);
    setSelectedItem(record);
  };

  const defColumns = [
    { title: t('Name'), dataIndex: 'Name' },
    { title: t('Description'), dataIndex: 'Description', ellipsis: true },
    { title: t('Max Retries'), dataIndex: 'MaxNumberOfRetries', width: 100 },
    {
      title: t('Auto Retry'),
      dataIndex: 'AcceptAutomaticallyRetry',
      width: 100,
      render: (v: boolean) => (v ? t('Yes') : t('No')),
    },
  ];

  const itemColumns = [
    { title: t('ID'), dataIndex: 'Id', width: 76 },
    {
      title: t('Status'),
      dataIndex: 'Status',
      width: 105,
      render: (s: string) => <Tag color={statusColors[s]}>{s}</Tag>,
    },
    {
      title: t('Queue'),
      dataIndex: 'QueueDefinitionId',
      width: 150,
      ellipsis: true,
      render: (id: number) => queueNameById.get(Number(id)) || (id ? `#${id}` : '-'),
    },
    { title: t('Reference'), dataIndex: 'Reference', width: 150, ellipsis: true, render: (v: string) => v || '-' },
    {
      title: t('Exception'),
      dataIndex: 'ProcessingExceptionType',
      ellipsis: true,
      render: (exType: string | null, rec: Record<string, unknown>) => {
        const procEx =
          rec.ProcessingException && typeof rec.ProcessingException === 'object'
            ? (rec.ProcessingException as Record<string, unknown>)
            : null;
        const reason = typeof procEx?.Reason === 'string' ? procEx.Reason : '';
        if (!exType && !reason) return '-';
        const isApp = exType === 'ApplicationException';
        const isBiz = exType === 'BusinessException';
        return (
          <Space size={6} style={{ maxWidth: '100%' }}>
            {exType ? (
              <Tag color={isApp ? 'red' : isBiz ? 'orange' : 'volcano'}>
                {isApp ? t('AppEx') : isBiz ? t('BizEx') : exType}
              </Tag>
            ) : null}
            {reason ? (
              <Typography.Text
                type="danger"
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {reason}
              </Typography.Text>
            ) : null}
          </Space>
        );
      },
    },
    { title: t('Retry'), dataIndex: 'RetryNumber', width: 60 },
    {
      title: t('Created'),
      dataIndex: 'CreationTime',
      width: 165,
      render: (v: string) => (v ? new Date(v).toLocaleString() : '-'),
    },
    {
      title: t('Actions'),
      width: 145,
      render: (_: unknown, rec: Record<string, unknown>) => {
        const label = String(rec.Reference || rec.Id || '');
        const isIssue = rec.Status === 'Failed' || rec.Status === 'Abandoned';
        return (
          <Space size={4}>
            <Button
              size="small"
              type={isIssue ? 'primary' : 'default'}
              danger={rec.Status === 'Failed'}
              aria-label={`${t('Trace')} ${label}`}
              onClick={() => openItemDrawer(rec, 'trace')}
            >
              {t('Trace')}
            </Button>
            <Button size="small" aria-label={`${t('Detail')} ${label}`} onClick={() => openItemDrawer(rec, 'info')}>
              {t('Detail')}
            </Button>
          </Space>
        );
      },
    },
  ];

  return (
    <div>
      <Tabs
        activeKey={subTab}
        onChange={(key) => setSubTab(key as 'items' | 'definitions')}
        items={[
          {
            key: 'items',
            label: t('Queue Items'),
            children: (
              <>
                {itemsError ? (
                  <Alert
                    type="error"
                    showIcon
                    message={t('Failed')}
                    description={itemsError.message}
                    style={{ marginBottom: 12 }}
                  />
                ) : null}
                <Space style={{ marginBottom: 12, width: '100%', justifyContent: 'space-between' }} wrap size="small">
                  <Segmented
                    aria-label={t('Quick queue item filter')}
                    size="small"
                    value={statusFilter ? 'all' : quickFilter}
                    onChange={(val) => {
                      setStatusFilter(undefined);
                      setQuickFilter(val as QueueQuickFilter);
                    }}
                    options={[
                      { label: t('All'), value: 'all' },
                      { label: t('Failed / Abandoned'), value: 'failed' },
                      { label: t('App Exception'), value: 'appException' },
                      { label: t('Business Exception'), value: 'businessException' },
                      { label: t('Retried'), value: 'retried' },
                      { label: t('Active'), value: 'active' },
                    ]}
                  />
                  <Button size="small" onClick={() => refresh()} icon={<ReloadOutlined />}>
                    {t('Refresh')}
                  </Button>
                </Space>
                <Space style={{ marginBottom: 12 }} wrap size="small">
                  <Select
                    aria-label={t('Queue')}
                    placeholder={t('Queue')}
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    style={{ width: 210 }}
                    value={queueDefinitionId}
                    onChange={setQueueDefinitionId}
                    options={definitions.map((definition) => ({
                      label: String(definition.Name || definition.Id),
                      value: Number(definition.Id),
                    }))}
                  />
                  <Select
                    aria-label={t('Status')}
                    placeholder={t('Exact status')}
                    allowClear
                    style={{ width: 135 }}
                    value={statusFilter}
                    onChange={(val) => {
                      setStatusFilter(val);
                      if (val) setQuickFilter('all');
                    }}
                    options={['New', 'InProgress', 'Failed', 'Successful', 'Abandoned', 'Retried'].map((s) => ({
                      label: s,
                      value: s,
                    }))}
                  />
                  <Select
                    aria-label={t('Priority')}
                    placeholder={t('Priority')}
                    allowClear
                    style={{ width: 115 }}
                    value={priorityFilter}
                    onChange={setPriorityFilter}
                    options={QUEUE_PRIORITIES.map((value) => ({ label: value, value }))}
                  />
                  <Input
                    aria-label={t('Reference')}
                    placeholder={t('Reference')}
                    style={{ width: 175 }}
                    value={referenceInput}
                    onChange={(event) => setReferenceInput(event.target.value)}
                    allowClear
                  />
                  <Select
                    aria-label={t('Date field')}
                    value={dateField}
                    style={{ width: 150 }}
                    onChange={setDateField}
                    options={QUEUE_DATE_FIELDS.map((value) => ({ label: value, value }))}
                  />
                  <Space size={6}>
                    <Switch
                      aria-label={t('Exceptions only')}
                      size="small"
                      checked={exceptionOnly}
                      onChange={setExceptionOnly}
                    />
                    <span>{t('Exceptions only')}</span>
                  </Space>
                </Space>
                <Table
                  dataSource={queueItems}
                  columns={itemColumns}
                  rowKey="Id"
                  loading={itemsLoading}
                  size="small"
                  expandable={{
                    rowExpandable: (rec) => Boolean(rec.ProcessingException || rec.SpecificContent),
                    expandedRowRender: (rec) => (
                      <Space direction="vertical" size="small" style={{ width: '100%' }}>
                        {rec.ProcessingException ? (
                          <div>
                            <Typography.Text strong type="danger">
                              {t('Exception')}
                            </Typography.Text>
                            <pre
                              style={{
                                marginTop: 4,
                                marginBottom: 0,
                                padding: 8,
                                background: '#fff2f0',
                                border: '1px solid #ffccc7',
                                borderRadius: 4,
                                maxHeight: 200,
                                overflow: 'auto',
                                fontSize: 12,
                              }}
                            >
                              {JSON.stringify(rec.ProcessingException, null, 2)}
                            </pre>
                          </div>
                        ) : null}
                        {rec.SpecificContent ? (
                          <div>
                            <Typography.Text strong>{t('Specific Content')}</Typography.Text>
                            <pre
                              style={{
                                marginTop: 4,
                                marginBottom: 0,
                                padding: 8,
                                background: '#fafafa',
                                border: '1px solid #f0f0f0',
                                borderRadius: 4,
                                maxHeight: 200,
                                overflow: 'auto',
                                fontSize: 12,
                              }}
                            >
                              {JSON.stringify(rec.SpecificContent, null, 2)}
                            </pre>
                          </div>
                        ) : null}
                      </Space>
                    ),
                  }}
                  pagination={{
                    current: page,
                    pageSize,
                    total: totalItems,
                    showSizeChanger: true,
                    pageSizeOptions: [25, 50, 100],
                    onChange: (nextPage, nextSize) => {
                      setPage(nextSize !== pageSize ? 1 : nextPage);
                      setPageSize(nextSize);
                    },
                  }}
                />
              </>
            ),
          },
          {
            key: 'definitions',
            label: t('Queue Definitions'),
            children: (
              <>
                {defsError ? (
                  <Alert
                    type="error"
                    showIcon
                    message={t('Failed')}
                    description={defsError.message}
                    style={{ marginBottom: 12 }}
                  />
                ) : null}
                <Table dataSource={definitions} columns={defColumns} rowKey="Id" loading={defsLoading} size="small" />
              </>
            ),
          },
        ]}
      />

      <Drawer title={t('Queue Item Detail')} open={!!selectedItem} onClose={() => setSelectedItem(null)} width={920}>
        {selectedItem && (
          <Tabs
            activeKey={drawerTab}
            onChange={(key) => setDrawerTab(key as 'info' | 'trace')}
            items={[
              {
                key: 'info',
                label: t('Information'),
                children: (
                  <Descriptions column={1} bordered size="small">
                    <Descriptions.Item label={t('ID')}>{String(selectedItem.Id ?? '-')}</Descriptions.Item>
                    <Descriptions.Item label={t('Queue')}>
                      {queueNameById.get(Number(selectedItem.QueueDefinitionId)) ||
                        String(selectedItem.QueueDefinitionId ?? '-')}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Status')}>
                      <Tag color={statusColors[String(selectedItem.Status || '')]}>
                        {String(selectedItem.Status ?? '-')}
                      </Tag>
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Reference')}>
                      {String(selectedItem.Reference || '-')}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Priority')}>{String(selectedItem.Priority ?? '-')}</Descriptions.Item>
                    <Descriptions.Item label={t('Retry')}>{String(selectedItem.RetryNumber ?? 0)}</Descriptions.Item>
                    <Descriptions.Item label={t('Specific Content')}>
                      <pre style={{ maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
                        {JSON.stringify(selectedItem.SpecificContent, null, 2)}
                      </pre>
                    </Descriptions.Item>
                    {Boolean(selectedItem.ProcessingException) && (
                      <Descriptions.Item label={t('Exception')}>
                        <pre style={{ maxHeight: 200, overflow: 'auto', fontSize: 12, color: '#cf1322' }}>
                          {JSON.stringify(selectedItem.ProcessingException, null, 2)}
                        </pre>
                      </Descriptions.Item>
                    )}
                  </Descriptions>
                ),
              },
              {
                key: 'trace',
                label: t('Execution Trace'),
                children: (
                  <QueueItemTracePanel itemId={Number(selectedItem.Id)} onCloseDrawer={() => setSelectedItem(null)} />
                ),
              },
            ]}
          />
        )}
      </Drawer>
    </div>
  );
};
