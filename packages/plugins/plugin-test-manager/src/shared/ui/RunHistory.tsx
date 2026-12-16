/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Grid,
  Input,
  Pagination,
  Row,
  Select,
  Space,
  Tag,
  Typography,
  theme,
} from 'antd';
import React, { useEffect, useRef, useState } from 'react';
import { TEST_RUNS_COLLECTION } from '../constants';
import { useTestManagerRuntime } from '../runtime-context';
import type { PipelineMonitorPayload, TestRunRecord, TestTenantRecord } from '../types';
import { RunDetailDrawer, type RunDetailDrawerProps } from './RunDetailDrawer';
import { errorText, formatDateTime, unwrapBody } from './utils';
import { renderVerdictTag } from './verdict';

type Props = Pick<RunDetailDrawerProps, 'busy' | 'onCancelRun' | 'onRerunFailed'> & {
  tenant: TestTenantRecord;
  monitor: PipelineMonitorPayload;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
};

const pageSize = 10;

export const RunHistory: React.FC<Props> = ({ tenant, monitor, selectedId, onSelect, ...actions }) => {
  const { api, t } = useTestManagerRuntime();
  const { token } = theme.useToken();
  const wide = Grid.useBreakpoint().lg;
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<{ rows: TestRunRecord[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const heading = useRef<HTMLDivElement>(null);
  const filtered = Boolean(search.trim() || status !== 'all');

  useEffect(() => {
    let active = true;
    const q = search.trim().replace(/^#/, '');
    const filter: Record<string, unknown> = { tenantId: tenant.id, runKind: { $in: ['test_suite', null] } };
    if (q) {
      filter.$or = [
        ...(Number.isSafeInteger(Number(q)) ? [{ id: Number(q) }] : []),
        { gitBranch: { $includes: q } },
        { gitCommitSha: { $includes: q } },
        { gitCommitMessage: { $includes: q } },
      ];
    }
    if (status === 'attention') {
      filter.$and = [
        {
          $or: [
            { verdict: { $in: ['failed', 'diff_mismatch', 'error'] } },
            { verdictReasonCode: 'FLAKY_RECOVERED' },
            { ciGateStatus: { $in: ['gate_blocked', 'waiting_manual_approval'] } },
          ],
        },
      ];
    } else if (status !== 'all') {
      filter.verdict = status;
    }
    const load = async () => {
      const resp = await api.request<{ data?: TestRunRecord[]; meta?: { count?: number } }>({
        url: `${TEST_RUNS_COLLECTION}:list`,
        method: 'get',
        params: { filter, sort: ['-id'], page, pageSize },
      });
      if (!active) return;
      const rows = (unwrapBody<TestRunRecord[]>(resp) || []).filter((row) => row.tenantId === tenant.id);
      const total = resp.data.meta?.count ?? rows.length;
      // A direct link can point beyond the latest page.
      if (selectedId && !rows.some((row) => row.id === selectedId)) {
        const linked = await api.request<{ data?: TestRunRecord }>({
          url: `${TEST_RUNS_COLLECTION}:get`,
          method: 'get',
          params: { filterByTk: selectedId, filter: { tenantId: tenant.id } },
        });
        if (!active) return;
        const run = unwrapBody<TestRunRecord>(linked);
        if (run?.tenantId === tenant.id && run.id === selectedId && (!run.runKind || run.runKind === 'test_suite'))
          rows.unshift(run);
      }
      setHistory({ rows, total });
      setError('');
    };
    const timer = setTimeout(
      () => {
        load().catch((reason) => {
          if (active) setError(errorText(reason));
        });
      },
      q ? 250 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, monitor, page, search, selectedId, status, tenant.id]);

  const rows = history?.rows || [];
  const selected = selectedId ? rows.find((row) => row.id === selectedId) : rows[0];
  const clear = (nextPage = 1) => {
    setPage(nextPage);
    setHistory(null);
    setError('');
    onSelect(null);
  };
  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={8} xl={7}>
        <Card size="small">
          <Space direction="vertical" style={{ width: '100%' }}>
            <Input.Search
              value={search}
              allowClear
              aria-label={t('Search runs')}
              placeholder={t('Run ID, SHA, branch or commit')}
              onChange={(e) => {
                setSearch(e.target.value);
                clear();
              }}
            />
            <Select
              aria-label={t('Filter runs')}
              value={status}
              style={{ width: '100%' }}
              onChange={(value) => {
                setStatus(value);
                clear();
              }}
              options={[
                { value: 'all', label: t('All statuses') },
                { value: 'attention', label: t('Needs attention') },
                { value: 'running', label: t('RUNNING') },
                { value: 'queued', label: t('QUEUED') },
                { value: 'passed', label: t('PASSED') },
                { value: 'failed', label: t('FAILED') },
                { value: 'error', label: t('ERROR') },
                { value: 'diff_mismatch', label: t('DIFF MISMATCH') },
                { value: 'canceled', label: t('CANCELED') },
              ]}
            />
            {error ? <Alert type="error" showIcon message={error} /> : null}
            <Flex
              vertical={wide}
              style={
                wide ? { maxHeight: '65vh', overflowY: 'auto' } : { overflowX: 'auto', scrollSnapType: 'x mandatory' }
              }
            >
              {rows.map((run) => (
                <Button
                  type="text"
                  block
                  key={run.id}
                  aria-current={selected?.id === run.id ? 'true' : undefined}
                  onClick={() => {
                    onSelect(run.id);
                    if (!wide) heading.current?.focus();
                  }}
                  style={{
                    flex: wide ? '0 0 auto' : '0 0 83%',
                    scrollSnapAlign: 'start',
                    height: 'auto',
                    display: 'block',
                    textAlign: 'start',
                    whiteSpace: 'normal',
                    padding: token.paddingSM,
                    borderBlockEnd: `1px solid ${token.colorBorderSecondary}`,
                    background: selected?.id === run.id ? token.colorPrimaryBg : undefined,
                    borderInlineStart: `3px solid ${selected?.id === run.id ? token.colorPrimary : 'transparent'}`,
                  }}
                >
                  <Flex justify="space-between" wrap="wrap" align="center">
                    <Typography.Text code>#{run.id}</Typography.Text>
                    <Flex gap={4} wrap="wrap">
                      {run.ciGateStatus === 'waiting_manual_approval' ? (
                        <Tag color="warning">{t('Awaiting approval')}</Tag>
                      ) : (
                        renderVerdictTag(run.verdict)
                      )}
                      {(run.verdictReasonCode === 'FLAKY_RECOVERED' || Boolean(run.summaryMetrics?.flaky)) &&
                        renderVerdictTag('flaky')}
                    </Flex>
                  </Flex>
                  <Typography.Text strong style={{ display: 'block', overflowWrap: 'anywhere', marginBlock: 6 }}>
                    {run.gitCommitMessage?.split('\n')[0] || run.gitBranch || run.triggerSource}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM, overflowWrap: 'anywhere' }}>
                    {[run.gitBranch, run.gitCommitSha?.slice(0, 8), formatDateTime(run.createdAt)]
                      .filter(Boolean)
                      .join(' · ')}
                  </Typography.Text>
                </Button>
              ))}
            </Flex>
            <Pagination
              size="small"
              simple
              current={page}
              pageSize={pageSize}
              total={history?.total || 0}
              hideOnSinglePage
              onChange={clear}
              showSizeChanger={false}
            />
          </Space>
        </Card>
      </Col>
      <Col xs={24} lg={16} xl={17}>
        <div role="region" tabIndex={-1} ref={heading} aria-label={t('Run details')}>
          {selected && !error ? (
            <RunDetailDrawer
              key={selected.id}
              inline
              run={selected}
              tenantKey={tenant.key}
              onClose={() => onSelect(null)}
              {...actions}
            />
          ) : (
            !error && (
              <Empty
                description={
                  !history
                    ? t('Loading results…')
                    : selectedId
                      ? t('Run unavailable for this tenant.')
                      : filtered
                        ? t('No runs match the filters.')
                        : t('No test runs recorded for this tenant yet.')
                }
              />
            )
          )}
        </div>
      </Col>
    </Row>
  );
};
