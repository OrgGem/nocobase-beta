// SPDX-License-Identifier: Apache-2.0

import { DiffOutlined, DownloadOutlined, RobotOutlined, SearchOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { formatCellValue } from '../../api/database-plus';
import { downloadAuditExport, fetchAuditLogs, type AuditLogRecord } from '../../api/logs';
import { useT } from '../../locale';
import type { DiagnosticsSeed } from './AiDiagnosticsDrawer';

const { Text } = Typography;

interface AuditTrailTabProps {
  dataSource: string;
  onOpenTrace: (reqId: string) => void;
  onDiagnose: (seed: DiagnosticsSeed) => void;
}

export default function AuditTrailTab({ dataSource, onOpenTrace, onDiagnose }: AuditTrailTabProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [collectionName, setCollectionName] = useState('');
  const [actionName, setActionName] = useState<string>();
  const [username, setUsername] = useState('');
  const [reqId, setReqId] = useState('');
  const [statusCategory, setStatusCategory] = useState<'all' | 'success' | 'error'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [rows, setRows] = useState<AuditLogRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [activeRecord, setActiveRecord] = useState<AuditLogRecord | null>(null);

  const loadAuditPage = useCallback(
    async (targetPage: number, targetSize: number) => {
      setLoading(true);
      setError(undefined);
      try {
        const res = await fetchAuditLogs(api, {
          dataSource,
          collectionName: collectionName.trim() || undefined,
          actionName: actionName || undefined,
          username: username.trim() || undefined,
          reqId: reqId.trim() || undefined,
          statusCategory,
          page: targetPage,
          pageSize: targetSize,
        });
        setRows(res?.rows || []);
        setTotal(res?.total || 0);
        setPage(targetPage);
        setPageSize(targetSize);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [api, dataSource, collectionName, actionName, username, reqId, statusCategory],
  );

  useEffect(() => {
    async function initialFetch() {
      setLoading(true);
      setError(undefined);
      try {
        const res = await fetchAuditLogs(api, { dataSource, page: 1, pageSize: 20 });
        setRows(res?.rows || []);
        setTotal(res?.total || 0);
        setPage(1);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    }
    initialFetch();
  }, [api, dataSource]);

  async function handleExport(format: 'csv' | 'json') {
    try {
      await downloadAuditExport(api, {
        format,
        dataSource,
        collectionName: collectionName.trim() || undefined,
        actionName,
        username: username.trim() || undefined,
        reqId: reqId.trim() || undefined,
        statusCategory,
      });
    } catch (err: unknown) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  }

  const diffRows = useMemo(() => {
    if (!activeRecord?.diff) return [];
    return Object.entries(activeRecord.diff).map(([field, pair]) => ({
      field,
      oldValue: pair?.old,
      newValue: pair?.new,
    }));
  }, [activeRecord]);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small" title={t('Operation Audit Trail & Diff')}>
        <Form layout="inline">
          <Form.Item label={t('Collections')} htmlFor="dpm-audit-col">
            <Input
              id="dpm-audit-col"
              style={{ width: 150 }}
              value={collectionName}
              onChange={(e) => setCollectionName(e.target.value)}
              placeholder="orders"
            />
          </Form.Item>

          <Form.Item label={t('Action')} htmlFor="dpm-audit-action">
            <Select
              id="dpm-audit-action"
              allowClear
              style={{ width: 140 }}
              value={actionName}
              onChange={setActionName}
              placeholder={t('All actions')}
              options={[
                'create',
                'update',
                'destroy',
                'set',
                'add',
                'remove',
                'batchCreate',
                'batchUpdate',
                'batchDestroy',
              ].map((a) => ({ value: a, label: a }))}
            />
          </Form.Item>

          <Form.Item label={t('User')} htmlFor="dpm-audit-user">
            <Input
              id="dpm-audit-user"
              style={{ width: 140 }}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
            />
          </Form.Item>

          <Form.Item label={t('Status')} htmlFor="dpm-audit-status">
            <Select
              id="dpm-audit-status"
              style={{ width: 130 }}
              value={statusCategory}
              onChange={setStatusCategory}
              options={[
                { value: 'all', label: t('All statuses') },
                { value: 'success', label: '2xx / 3xx' },
                { value: 'error', label: '4xx / 5xx' },
              ]}
            />
          </Form.Item>

          <Form.Item label={t('ReqId')} htmlFor="dpm-audit-reqid">
            <Input
              id="dpm-audit-reqid"
              style={{ width: 150 }}
              value={reqId}
              onChange={(e) => setReqId(e.target.value)}
              placeholder="req-..."
            />
          </Form.Item>

          <Form.Item>
            <Space wrap>
              <Button
                type="primary"
                htmlType="button"
                icon={<SearchOutlined />}
                loading={loading}
                onClick={() => loadAuditPage(1, pageSize)}
              >
                {t('Search')}
              </Button>
              <Button htmlType="button" icon={<DownloadOutlined />} onClick={() => handleExport('csv')}>
                CSV
              </Button>
              <Button htmlType="button" icon={<DownloadOutlined />} onClick={() => handleExport('json')}>
                JSON
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Card>

      {error ? <Alert role="alert" type="error" showIcon message={error} /> : null}

      <div tabIndex={0} role="region" aria-label={t('Operation Audit Trail & Diff')} style={{ overflowX: 'auto' }}>
        <Table<AuditLogRecord>
          rowKey="id"
          size="small"
          loading={loading}
          scroll={{ x: 'max-content' }}
          dataSource={rows}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (nextPage, nextSize) => loadAuditPage(nextPage, nextSize),
          }}
          columns={[
            {
              title: t('Time'),
              dataIndex: 'createdAt',
              key: 'createdAt',
              width: 175,
              render: (v?: string) => (v ? new Date(v).toLocaleString() : '—'),
            },
            {
              title: t('Data source'),
              dataIndex: 'dataSourceKey',
              key: 'dataSourceKey',
              width: 120,
              render: (v: string) => <Tag color="geekblue">{v || 'main'}</Tag>,
            },
            {
              title: t('User'),
              dataIndex: 'userUsername',
              key: 'userUsername',
              width: 130,
              render: (v?: string, rec?: AuditLogRecord) => `${v || 'Anonymous'}${rec?.ip ? ` (${rec.ip})` : ''}`,
            },
            {
              title: t('Collections'),
              dataIndex: 'collectionName',
              key: 'collectionName',
              width: 140,
              render: (v?: string) => (v ? <Tag>{v}</Tag> : '—'),
            },
            {
              title: t('Action'),
              dataIndex: 'actionName',
              key: 'actionName',
              width: 110,
              render: (v?: string) => <Tag color="blue">{v || '—'}</Tag>,
            },
            {
              title: t('Record ID'),
              dataIndex: 'recordId',
              key: 'recordId',
              width: 100,
              render: (v?: string | null) => v || '—',
            },
            {
              title: t('Status'),
              dataIndex: 'statusCode',
              key: 'statusCode',
              width: 90,
              render: (code = 200) => <Tag color={code >= 400 ? 'red' : 'green'}>{code}</Tag>,
            },
            {
              title: t('Duration'),
              dataIndex: 'durationMs',
              key: 'durationMs',
              width: 100,
              render: (ms = 0) => `${ms} ms`,
            },
            {
              title: t('Actions'),
              key: 'actions',
              width: 240,
              render: (_, record) => (
                <Space size="small" wrap>
                  <Button
                    size="small"
                    htmlType="button"
                    icon={<DiffOutlined />}
                    onClick={() => setActiveRecord(record)}
                  >
                    {t('Diff')}
                  </Button>
                  {record.reqId ? (
                    <Button size="small" htmlType="button" onClick={() => onOpenTrace(record.reqId)}>
                      {t('Trace')}
                    </Button>
                  ) : null}
                  {(record.statusCode ?? 200) >= 400 ? (
                    <Button
                      size="small"
                      htmlType="button"
                      icon={<RobotOutlined />}
                      onClick={() =>
                        onDiagnose({
                          logText: JSON.stringify(
                            {
                              path: record.path,
                              method: record.method,
                              statusCode: record.statusCode,
                              errorMessage: record.errorMessage,
                              params: record.params,
                            },
                            null,
                            2,
                          ),
                          dataSource: record.dataSourceKey,
                          collectionName: record.collectionName,
                          recordType: 'audit',
                          reqId: record.reqId,
                        })
                      }
                    >
                      AI
                    </Button>
                  ) : null}
                </Space>
              ),
            },
          ]}
        />
      </div>

      <Modal
        open={Boolean(activeRecord)}
        onCancel={() => setActiveRecord(null)}
        footer={null}
        width={780}
        title={
          activeRecord
            ? `${t('Visual Field Diff')} — [${activeRecord.dataSourceKey}] ${activeRecord.collectionName || ''}:${
                activeRecord.actionName || ''
              }`
            : t('Visual Field Diff')
        }
      >
        {activeRecord ? (
          <Tabs
            items={[
              {
                key: 'diff',
                label: `${t('Changed fields')} (${diffRows.length})`,
                children:
                  diffRows.length === 0 ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No field-level diff recorded')} />
                  ) : (
                    <Table
                      rowKey="field"
                      size="small"
                      pagination={false}
                      dataSource={diffRows}
                      columns={[
                        { title: t('Field'), dataIndex: 'field', key: 'field', width: 180 },
                        {
                          title: t('Old value'),
                          dataIndex: 'oldValue',
                          key: 'oldValue',
                          render: (v: unknown) => <Text type="danger">{formatCellValue(v)}</Text>,
                        },
                        {
                          title: t('New value'),
                          dataIndex: 'newValue',
                          key: 'newValue',
                          render: (v: unknown) => <Text type="success">{formatCellValue(v)}</Text>,
                        },
                      ]}
                    />
                  ),
              },
              {
                key: 'snapshots',
                label: t('Snapshots & Params'),
                children: (
                  <pre
                    style={{
                      maxHeight: 400,
                      overflow: 'auto',
                      padding: 12,
                      borderRadius: 6,
                      background: 'rgba(0,0,0,0.03)',
                      fontSize: 12,
                    }}
                  >
                    {JSON.stringify(
                      {
                        reqId: activeRecord.reqId,
                        params: activeRecord.params,
                        beforeData: activeRecord.beforeData,
                        afterData: activeRecord.afterData,
                        errorMessage: activeRecord.errorMessage,
                      },
                      null,
                      2,
                    )}
                  </pre>
                ),
              },
            ]}
          />
        ) : null}
      </Modal>
    </Space>
  );
}
