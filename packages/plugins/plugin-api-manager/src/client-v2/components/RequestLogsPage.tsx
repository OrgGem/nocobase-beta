/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Button, DatePicker, Descriptions, Drawer, Input, message, Select, Space, Table, Tag } from 'antd';
import { ClearOutlined, ReloadOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import dayjs, { Dayjs } from 'dayjs';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useT } from '../locale';
import { getErrorMessage } from '../utils/errors';

interface PartnerOption {
  id: number;
  name: string;
}

interface LogRow {
  id: number;
  requestId?: string;
  routeId?: number;
  routeName?: string;
  direction?: string;
  method?: string;
  path?: string;
  partnerId?: number;
  partner?: PartnerOption | null;
  apiKeyId?: number;
  roleName?: string;
  clientIp?: string;
  userAgent?: string;
  status?: string;
  httpStatus?: number;
  upstreamStatus?: number;
  attempt?: number;
  errorCode?: string;
  error?: string;
  requestBytes?: number;
  responseBytes?: number;
  requestSha256?: string;
  responseSha256?: string;
  requestPayload?: string;
  responsePayload?: string;
  requestHeaders?: Record<string, string> | null;
  responseHeaders?: Record<string, string> | null;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  createdAt?: string;
}

interface TextFilterState {
  routeName: string;
  path: string;
  headerName: string;
  headerValue: string;
  httpStatus: string;
  clientIp: string;
}

const EMPTY_TEXT_FILTERS: TextFilterState = {
  routeName: '',
  path: '',
  headerName: '',
  headerValue: '',
  httpStatus: '',
  clientIp: '',
};

const LOG_HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

const STATUS_COLORS: Record<string, string> = {
  ok: 'green',
  rejected: 'orange',
  failed: 'red',
};

function hasHeaderEntries(headers?: Record<string, string> | null): boolean {
  return Boolean(headers && typeof headers === 'object' && Object.keys(headers).length > 0);
}

export const RequestLogsPage: React.FC = () => {
  const t = useT();
  const app = useApp();
  const api = app.apiClient;

  const [rows, setRows] = useState<LogRow[]>([]);
  const [partners, setPartners] = useState<PartnerOption[]>([]);
  const [loading, setLoading] = useState(false);

  const [textFilters, setTextFilters] = useState<TextFilterState>(EMPTY_TEXT_FILTERS);
  const [debouncedText, setDebouncedText] = useState<TextFilterState>(EMPTY_TEXT_FILTERS);
  const [directionFilter, setDirectionFilter] = useState<string | undefined>();
  const [methodFilter, setMethodFilter] = useState<string | undefined>();
  const [partnerFilter, setPartnerFilter] = useState<number | undefined>();
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);

  const [detail, setDetail] = useState<LogRow | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 20;

  useEffect(() => {
    const loadPartners = async () => {
      try {
        const res = await api.request({ url: 'apiPartners:list', params: { paginate: false } });
        setPartners((res?.data?.data ?? []) as PartnerOption[]);
      } catch {
        setPartners([]);
      }
    };
    loadPartners();
  }, [api]);

  // Debounce free-text metadata filters so typing does not fire one list request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedText(textFilters);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [textFilters]);

  const partnerMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const p of partners) {
      map.set(p.id, p.name);
    }
    return map;
  }, [partners]);

  const resolvePartnerLabel = useCallback(
    (record: LogRow): string => {
      if (record.partner?.name) return record.partner.name;
      if (record.partnerId != null) {
        return partnerMap.get(Number(record.partnerId)) ?? `#${record.partnerId}`;
      }
      return '-';
    },
    [partnerMap],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const filter: Record<string, unknown> = {};
      const routeTrimmed = debouncedText.routeName.trim();
      const pathTrimmed = debouncedText.path.trim();
      const ipTrimmed = debouncedText.clientIp.trim();
      const httpStatusTrimmed = debouncedText.httpStatus.trim();
      const headerNameTrimmed = debouncedText.headerName.trim();
      const headerValueTrimmed = debouncedText.headerValue.trim();

      if (routeTrimmed) filter.routeName = { $includes: routeTrimmed };
      if (pathTrimmed) filter.path = { $includes: pathTrimmed };
      if (ipTrimmed) filter.clientIp = { $includes: ipTrimmed };
      if (directionFilter) filter.direction = directionFilter;
      if (methodFilter) filter.method = methodFilter;
      if (partnerFilter != null) filter.partnerId = partnerFilter;
      if (statusFilter) filter.status = statusFilter;
      if (httpStatusTrimmed && /^\d{1,3}$/.test(httpStatusTrimmed)) {
        filter.httpStatus = Number(httpStatusTrimmed);
      }
      if (range && range[0] && range[1]) {
        filter.createdAt = { $gte: range[0].toISOString(), $lte: range[1].toISOString() };
      }

      const params: Record<string, unknown> = {
        page,
        pageSize,
        sort: ['-createdAt'],
        appends: ['partner'],
        filter,
      };
      if (headerNameTrimmed) params.headerName = headerNameTrimmed;
      if (headerValueTrimmed) params.headerValue = headerValueTrimmed;

      const res = await api.request({
        url: 'apiRequestLogs:list',
        params,
      });
      setRows((res?.data?.data ?? []) as LogRow[]);
      const meta = res?.data?.meta as { count?: number; totalPage?: number; pageSize?: number } | undefined;
      setTotal(meta?.count ?? (meta?.totalPage ?? 0) * (meta?.pageSize ?? pageSize));
    } catch (err) {
      message.error(getErrorMessage(err, t('Failed to load request logs') as string));
    } finally {
      setLoading(false);
    }
  }, [api, t, debouncedText, directionFilter, methodFilter, partnerFilter, statusFilter, range, page]);

  useEffect(() => {
    load();
  }, [load]);

  const hasActiveFilters = Boolean(
    textFilters.routeName ||
      textFilters.path ||
      textFilters.headerName ||
      textFilters.headerValue ||
      textFilters.httpStatus ||
      textFilters.clientIp ||
      directionFilter ||
      methodFilter ||
      partnerFilter != null ||
      statusFilter ||
      (range && (range[0] || range[1])),
  );

  const handleResetFilters = () => {
    setTextFilters(EMPTY_TEXT_FILTERS);
    setDebouncedText(EMPTY_TEXT_FILTERS);
    setDirectionFilter(undefined);
    setMethodFilter(undefined);
    setPartnerFilter(undefined);
    setStatusFilter(undefined);
    setRange(null);
    setPage(1);
  };

  const updateTextField = (key: keyof TextFilterState, value: string) => {
    setTextFilters((prev) => ({ ...prev, [key]: value }));
  };

  const columns = [
    {
      title: t('Time') as string,
      dataIndex: 'createdAt',
      key: 'createdAt',
      render: (v?: string) => (v ? dayjs(v).format('YYYY-MM-DD HH:mm:ss') : '-'),
    },
    { title: t('Route') as string, dataIndex: 'routeName', key: 'routeName', ellipsis: true },
    {
      title: t('Partner') as string,
      key: 'partner',
      ellipsis: true,
      render: (_: unknown, record: LogRow) => resolvePartnerLabel(record),
    },
    {
      title: t('Direction') as string,
      dataIndex: 'direction',
      key: 'direction',
      render: (v?: string) => (v ? <Tag color={v === 'inbound' ? 'green' : 'geekblue'}>{v}</Tag> : '-'),
    },
    { title: t('Method') as string, dataIndex: 'method', key: 'method' },
    { title: t('Path') as string, dataIndex: 'path', key: 'path', ellipsis: true },
    {
      title: t('Status') as string,
      dataIndex: 'status',
      key: 'status',
      render: (v?: string) => <Tag color={STATUS_COLORS[v ?? ''] ?? 'default'}>{v ?? '-'}</Tag>,
    },
    { title: t('HTTP') as string, dataIndex: 'httpStatus', key: 'httpStatus' },
    {
      title: t('Duration (ms)') as string,
      dataIndex: 'durationMs',
      key: 'durationMs',
    },
    {
      title: t('Actions') as string,
      key: 'actions',
      render: (_: unknown, record: LogRow) => (
        <Button
          size="small"
          htmlType="button"
          aria-label={`${t('Detail') as string} #${record.id}`}
          onClick={() => setDetail(record)}
        >
          {t('Detail')}
        </Button>
      ),
    },
  ];

  return (
    <div>
      {React.createElement(
        'search',
        { 'aria-label': t('Search filters') as string },
        <Space style={{ marginBottom: 16 }} wrap>
          <Input
            allowClear
            aria-label={t('Filter by route name') as string}
            placeholder={t('Filter by route name') as string}
            value={textFilters.routeName}
            onChange={(e) => updateTextField('routeName', e.target.value)}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            style={{ width: 170 }}
          />
          <Select
            allowClear
            aria-label={t('Direction') as string}
            placeholder={t('Direction') as string}
            value={directionFilter}
            onChange={(v) => {
              setPage(1);
              setDirectionFilter(v);
            }}
            options={[
              { value: 'inbound', label: t('Inbound') as string },
              { value: 'outbound', label: t('Outbound') as string },
            ]}
            style={{ width: 130 }}
          />
          <Select
            allowClear
            aria-label={t('Method') as string}
            placeholder={t('Method') as string}
            value={methodFilter}
            onChange={(v) => {
              setPage(1);
              setMethodFilter(v);
            }}
            options={LOG_HTTP_METHODS.map((m) => ({ value: m, label: m }))}
            style={{ width: 120 }}
          />
          <Input
            allowClear
            aria-label={t('Filter by path') as string}
            placeholder={t('Filter by path') as string}
            value={textFilters.path}
            onChange={(e) => updateTextField('path', e.target.value)}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            style={{ width: 180 }}
          />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label={t('Partner') as string}
            placeholder={t('Partner') as string}
            value={partnerFilter}
            onChange={(v) => {
              setPage(1);
              setPartnerFilter(v);
            }}
            options={partners.map((p) => ({ value: p.id, label: p.name }))}
            style={{ width: 160 }}
          />
          <Input
            allowClear
            aria-label={t('Header name') as string}
            placeholder={t('Header name') as string}
            value={textFilters.headerName}
            onChange={(e) => updateTextField('headerName', e.target.value)}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            style={{ width: 160 }}
          />
          <Input
            allowClear
            aria-label={t('Header value (or Name: value)') as string}
            placeholder={t('Header value (or Name: value)') as string}
            value={textFilters.headerValue}
            onChange={(e) => updateTextField('headerValue', e.target.value)}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            style={{ width: 210 }}
          />
          <Select
            allowClear
            aria-label={t('Status') as string}
            placeholder={t('Status') as string}
            value={statusFilter}
            onChange={(v) => {
              setPage(1);
              setStatusFilter(v);
            }}
            options={['ok', 'rejected', 'failed'].map((s) => ({ value: s, label: s }))}
            style={{ width: 125 }}
          />
          <Input
            allowClear
            inputMode="numeric"
            aria-label={t('HTTP Status') as string}
            placeholder={t('HTTP Status') as string}
            value={textFilters.httpStatus}
            onChange={(e) => updateTextField('httpStatus', e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            style={{ width: 120 }}
          />
          <Input
            allowClear
            aria-label={t('Filter by client IP') as string}
            placeholder={t('Filter by client IP') as string}
            value={textFilters.clientIp}
            onChange={(e) => updateTextField('clientIp', e.target.value)}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            style={{ width: 145 }}
          />
          <DatePicker.RangePicker
            showTime
            aria-label={t('Time range') as string}
            value={range as [Dayjs, Dayjs] | undefined}
            onChange={(v) => {
              setPage(1);
              setRange(v as [Dayjs | null, Dayjs | null] | null);
            }}
          />
          {hasActiveFilters && (
            <Button htmlType="button" icon={<ClearOutlined />} onClick={handleResetFilters}>
              {t('Reset filters')}
            </Button>
          )}
          <Button htmlType="button" icon={<ReloadOutlined />} onClick={load}>
            {t('Refresh')}
          </Button>
        </Space>,
      )}
      <Table
        rowKey="id"
        columns={columns}
        dataSource={rows}
        loading={loading}
        pagination={{
          current: page,
          pageSize,
          total,
          onChange: (p) => setPage(p),
          showSizeChanger: false,
        }}
      />
      <Drawer
        title={`${t('Request Log') as string} #${detail?.id ?? ''}`}
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        width={680}
      >
        {detail && (
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label={t('Request ID') as string}>{detail.requestId ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Route') as string}>{detail.routeName ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Partner') as string}>{resolvePartnerLabel(detail)}</Descriptions.Item>
            {detail.roleName && <Descriptions.Item label={t('Role') as string}>{detail.roleName}</Descriptions.Item>}
            <Descriptions.Item label={t('Direction') as string}>{detail.direction ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Method') as string}>{detail.method ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Path') as string}>{detail.path ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Client IP') as string}>{detail.clientIp ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('User Agent') as string}>{detail.userAgent ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Status') as string}>{detail.status ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('HTTP Status') as string}>{detail.httpStatus ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Upstream Status') as string}>{detail.upstreamStatus ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Attempt') as string}>{detail.attempt ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Error Code') as string}>{detail.errorCode ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Error') as string}>{detail.error ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Request Bytes') as string}>{detail.requestBytes ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Response Bytes') as string}>{detail.responseBytes ?? '-'}</Descriptions.Item>
            <Descriptions.Item label={t('Request SHA-256') as string}>
              <code>{detail.requestSha256 ?? '-'}</code>
            </Descriptions.Item>
            <Descriptions.Item label={t('Response SHA-256') as string}>
              <code>{detail.responseSha256 ?? '-'}</code>
            </Descriptions.Item>
            <Descriptions.Item label={t('Started At') as string}>
              {detail.startedAt ? dayjs(detail.startedAt).format('YYYY-MM-DD HH:mm:ss.SSS') : '-'}
            </Descriptions.Item>
            <Descriptions.Item label={t('Finished At') as string}>
              {detail.finishedAt ? dayjs(detail.finishedAt).format('YYYY-MM-DD HH:mm:ss.SSS') : '-'}
            </Descriptions.Item>
            <Descriptions.Item label={t('Duration (ms)') as string}>{detail.durationMs ?? '-'}</Descriptions.Item>
            {hasHeaderEntries(detail.requestHeaders) && (
              <Descriptions.Item label={t('Request Headers') as string}>
                <pre style={{ maxHeight: 200, overflow: 'auto', margin: 0, fontSize: 12 }}>
                  {JSON.stringify(detail.requestHeaders, null, 2)}
                </pre>
              </Descriptions.Item>
            )}
            {hasHeaderEntries(detail.responseHeaders) && (
              <Descriptions.Item label={t('Response Headers') as string}>
                <pre style={{ maxHeight: 200, overflow: 'auto', margin: 0, fontSize: 12 }}>
                  {JSON.stringify(detail.responseHeaders, null, 2)}
                </pre>
              </Descriptions.Item>
            )}
            {detail.requestPayload != null && (
              <Descriptions.Item label={t('Request Payload') as string}>
                <pre style={{ maxHeight: 200, overflow: 'auto', margin: 0, fontSize: 12 }}>{detail.requestPayload}</pre>
              </Descriptions.Item>
            )}
            {detail.responsePayload != null && (
              <Descriptions.Item label={t('Response Payload') as string}>
                <pre style={{ maxHeight: 200, overflow: 'auto', margin: 0, fontSize: 12 }}>
                  {detail.responsePayload}
                </pre>
              </Descriptions.Item>
            )}
          </Descriptions>
        )}
      </Drawer>
    </div>
  );
};

export default RequestLogsPage;
