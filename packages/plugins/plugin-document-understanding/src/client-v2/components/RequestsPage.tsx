// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from 'react';
import { Alert, Button, DatePicker, Drawer, Input, Select, Space, Table, Tag } from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import { RequestPage, WorkspaceRequest, WorkspaceRuntimeContext } from '../../shared/workspace';
import { errorMessage, formatDateTime, unwrapData } from '../types';
import { useT } from '../locale';
import { RequestInspector } from './RequestInspector';
import { RequestComposer } from './RequestComposer';

function initialQuery() {
  return new URLSearchParams(window.location.search);
}

export function RequestsPage({ roleName }: { roleName: string }) {
  const { api } = useFlowContext();
  const t = useT();
  const [page, setPage] = useState(Number(initialQuery().get('duPage')) || 1);
  const [pageSize, setPageSize] = useState(25);
  const [status, setStatus] = useState<string | undefined>(initialQuery().get('duStatus') || undefined);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<string>('production');
  const [source, setSource] = useState<string>();
  const [pipelineId, setPipelineId] = useState<number>();
  const [dates, setDates] = useState<{ from?: string; to?: string }>({});
  const [flows, setFlows] = useState<Array<{ id: number; name: string }>>([]);
  const [runtime, setRuntime] = useState<WorkspaceRuntimeContext>();
  const [active, setActive] = useState<number | undefined>(Number(initialQuery().get('duRequest')) || undefined);
  const [creating, setCreating] = useState(false);
  const [data, setData] = useState<RequestPage>({ items: [], count: 0, page: 1, pageSize: 25 });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let disposed = false;
    Promise.all([
      api.request({ url: 'docUnderstanding:listWorkspaceFlows', headers: { 'X-DU-Role': roleName } }),
      api.request({ url: 'docUnderstanding:getWorkspaceRuntimeContext', headers: { 'X-DU-Role': roleName } }),
    ])
      .then(([list, context]) => {
        if (!disposed) {
          setFlows(unwrapData<Array<{ id: number; name: string }>>(list, []));
          setRuntime(unwrapData<WorkspaceRuntimeContext | undefined>(context, undefined));
        }
      })
      .catch((cause) => {
        if (!disposed) setError(errorMessage(cause));
      });
    return () => {
      disposed = true;
    };
  }, [api, roleName]);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('duPage', String(page));
    if (status) url.searchParams.set('duStatus', status);
    else url.searchParams.delete('duStatus');
    if (active) url.searchParams.set('duRequest', String(active));
    else url.searchParams.delete('duRequest');
    window.history.replaceState(null, '', url);
  }, [page, status, active]);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const res = await api.request({
          url: 'docUnderstanding:listRequests',
          headers: { 'X-DU-Role': roleName },
          params: { page, pageSize, filter: { status, search, runMode: mode, source, pipelineId, ...dates } },
        });
        if (!disposed) {
          setData(unwrapData<RequestPage>(res, { items: [], count: 0, page, pageSize }));
          setError('');
        }
      } catch (cause) {
        if (!disposed) setError(errorMessage(cause));
      } finally {
        if (!disposed) {
          setLoading(false);
          timer = setTimeout(tick, 10000);
        }
      }
    }
    function tick() {
      if (document.hidden) timer = setTimeout(tick, 10000);
      else load();
    }
    setLoading(true);
    load();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [api, roleName, page, pageSize, status, search, mode, source, pipelineId, dates, revision]);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Button
          type="primary"
          disabled={!runtime?.runtimeActions.includes('executePipeline')}
          onClick={() => setCreating(true)}
        >
          {t('New request')}
        </Button>
        <Input.Search
          allowClear
          placeholder={t('Search request or correlation ID')}
          onSearch={(value) => {
            setSearch(value);
            setPage(1);
          }}
          style={{ width: 300 }}
        />
        <Select
          aria-label={t('Status')}
          placeholder={t('All statuses')}
          allowClear
          style={{ width: 180 }}
          value={status}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
          options={[
            'pending',
            'queued',
            'running',
            'polling',
            'waiting_input',
            'completed',
            'failed',
            'cancelled',
            'timeout',
          ].map((value) => ({ value, label: t(value) }))}
        />
        <Select
          aria-label={t('Run mode')}
          value={mode}
          onChange={(value) => {
            setMode(value);
            setPage(1);
          }}
          options={[
            { value: 'production', label: t('Production') },
            { value: 'test', label: t('Test runs') },
          ]}
        />
        <Button onClick={() => setRevision((value) => value + 1)}>{t('Refresh')}</Button>
      </Space>
      <Space wrap>
        <Select
          aria-label={t('Flow')}
          placeholder={t('All flows')}
          allowClear
          style={{ width: 260 }}
          value={pipelineId}
          options={flows.map((flow) => ({ value: flow.id, label: flow.name }))}
          onChange={(value) => {
            setPipelineId(value);
            setPage(1);
          }}
        />
        <Select
          aria-label={t('Source')}
          placeholder={t('All sources')}
          allowClear
          style={{ width: 160 }}
          value={source}
          options={['pipeline', 'public_api', 'legacy_api', 'admin_ui', 'workflow', 'ai_tool'].map((value) => ({
            value,
            label: t(value),
          }))}
          onChange={(value) => {
            setSource(value);
            setPage(1);
          }}
        />
        <DatePicker.RangePicker
          onChange={(value) => {
            setDates({ from: value?.[0]?.startOf('day').toISOString(), to: value?.[1]?.endOf('day').toISOString() });
            setPage(1);
          }}
        />
      </Space>
      {error && <Alert type="error" message={t(error)} />}
      <Table<WorkspaceRequest>
        rowKey="id"
        size="middle"
        loading={loading}
        dataSource={data.items}
        scroll={{ x: 950 }}
        pagination={{
          current: page,
          pageSize,
          total: data.count,
          showSizeChanger: true,
          pageSizeOptions: [25, 50, 100],
          onChange: (next, size) => {
            setPage(next);
            setPageSize(size);
          },
        }}
        columns={[
          {
            title: t('Request'),
            dataIndex: 'id',
            width: 130,
            render: (id: number) => (
              <Button type="link" onClick={() => setActive(id)}>
                #{id}
              </Button>
            ),
          },
          { title: t('Flow'), render: (_, row) => row.flowName || `${row.businessId || ''}/${row.action || ''}` },
          {
            title: t('Status'),
            dataIndex: 'status',
            render: (value: string) => (
              <Tag color={value === 'failed' ? 'error' : value === 'completed' ? 'success' : 'processing'}>
                {t(value)}
              </Tag>
            ),
          },
          { title: t('Source'), dataIndex: 'source', render: (value: string) => t(value) },
          { title: t('Started'), dataIndex: 'startedAt', render: formatDateTime },
          { title: t('Completed'), dataIndex: 'completedAt', render: formatDateTime },
        ]}
      />
      <Drawer
        width="96vw"
        open={Boolean(active)}
        title={`${t('Request')} #${active || ''}`}
        onClose={() => setActive(undefined)}
        destroyOnClose
      >
        {active && (
          <RequestInspector
            key={`${roleName}:${active}`}
            id={active}
            roleName={roleName}
            onChange={() => setRevision((value) => value + 1)}
          />
        )}
      </Drawer>
      {creating && (
        <RequestComposer
          roleName={roleName}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setActive(id);
            setRevision((value) => value + 1);
          }}
        />
      )}
    </Space>
  );
}
