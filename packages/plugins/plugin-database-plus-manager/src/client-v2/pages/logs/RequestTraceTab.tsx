// SPDX-License-Identifier: Apache-2.0

import { DeploymentUnitOutlined, RobotOutlined, SearchOutlined } from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import { Alert, Button, Card, Col, Empty, Input, List, Row, Space, Tag, Timeline, Typography } from 'antd';
import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchRecentTraces,
  fetchTraceDetail,
  type TraceDetailResult,
  type TraceSummaryItem,
  type TraceTimelineEvent,
} from '../../api/logs';
import { useT } from '../../locale';
import type { DiagnosticsSeed } from './AiDiagnosticsDrawer';

const { Text } = Typography;

interface RequestTraceTabProps {
  dataSource: string;
  initialReqId?: string;
  onDiagnose: (seed: DiagnosticsSeed) => void;
}

function timelineColor(type: TraceTimelineEvent['type']): string {
  switch (type) {
    case 'inbound':
      return 'blue';
    case 'sql':
      return 'orange';
    case 'audit':
      return 'purple';
    case 'error':
      return 'red';
    case 'outbound':
      return 'green';
    default:
      return 'gray';
  }
}

export default function RequestTraceTab({ dataSource, initialReqId, onDiagnose }: RequestTraceTabProps) {
  const ctx = useFlowContext();
  const t = useT();
  const api = ctx.api;

  const [recentList, setRecentList] = useState<TraceSummaryItem[]>([]);
  const [reqIdInput, setReqIdInput] = useState(initialReqId || '');
  const [detail, setDetail] = useState<TraceDetailResult>();
  const [loadingList, setLoadingList] = useState(false);
  const [loadingTrace, setLoadingTrace] = useState(false);
  const [error, setError] = useState<string>();

  const inspectReqId = useCallback(
    async (targetReqId: string) => {
      const clean = targetReqId.trim();
      if (!clean) return;
      setReqIdInput(clean);
      setLoadingTrace(true);
      setError(undefined);
      try {
        const res = await fetchTraceDetail(api, clean);
        setDetail(res);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingTrace(false);
      }
    },
    [api],
  );

  const loadRecent = useCallback(async () => {
    setLoadingList(true);
    try {
      const items = await fetchRecentTraces(api, dataSource, 30);
      setRecentList(items);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingList(false);
    }
  }, [api, dataSource]);

  useEffect(() => {
    loadRecent();
  }, [loadRecent]);

  useEffect(() => {
    if (initialReqId) {
      inspectReqId(initialReqId);
    }
  }, [initialReqId, inspectReqId]);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small" title={t('End-to-End Request Waterfall Trace')}>
        <Space wrap>
          <Input
            aria-label={t('Enter ReqId')}
            style={{ width: 340 }}
            value={reqIdInput}
            onChange={(e) => setReqIdInput(e.target.value)}
            onPressEnter={() => inspectReqId(reqIdInput)}
            placeholder={t('Enter ReqId')}
          />
          <Button
            type="primary"
            htmlType="button"
            icon={<SearchOutlined />}
            loading={loadingTrace}
            onClick={() => inspectReqId(reqIdInput)}
          >
            {t('Trace request')}
          </Button>
          <Button htmlType="button" loading={loadingList} onClick={loadRecent}>
            {t('Refresh recent')}
          </Button>
          {detail?.found ? (
            <Button
              htmlType="button"
              icon={<RobotOutlined />}
              onClick={() =>
                onDiagnose({
                  logText: JSON.stringify(
                    {
                      summary: detail.summary,
                      timeline: detail.timeline,
                    },
                    null,
                    2,
                  ),
                  dataSource: detail.summary.dataSourceKey || dataSource,
                  collectionName: detail.summary.collectionName,
                  recordType: 'trace',
                  reqId: detail.reqId,
                })
              }
            >
              {t('AI Diagnose')}
            </Button>
          ) : null}
        </Space>
      </Card>

      {error ? <Alert role="alert" type="error" showIcon message={error} /> : null}

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={9}>
          <Card size="small" title={t('Recent requests')} loading={loadingList}>
            {recentList.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              <List
                size="small"
                style={{ maxHeight: 540, overflowY: 'auto' }}
                dataSource={recentList}
                renderItem={(item) => (
                  <List.Item
                    style={{
                      cursor: 'pointer',
                      background: detail?.reqId === item.reqId ? 'rgba(22, 119, 255, 0.08)' : undefined,
                      padding: '8px',
                      borderRadius: 6,
                    }}
                    onClick={() => inspectReqId(item.reqId)}
                  >
                    <Space direction="vertical" size={2} style={{ width: '100%' }}>
                      <Space wrap size={4}>
                        <Tag color={item.statusCode >= 400 ? 'red' : 'green'}>{item.statusCode}</Tag>
                        <Tag color="geekblue">{item.dataSourceKey}</Tag>
                        <Text strong>{`${item.method} ${item.collectionName || item.path}`}</Text>
                      </Space>
                      <Space wrap size={8}>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {item.reqId.slice(0, 16)}
                        </Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {`${item.durationMs} ms · ${item.username}`}
                        </Text>
                      </Space>
                    </Space>
                  </List.Item>
                )}
              />
            )}
          </Card>
        </Col>

        <Col xs={24} lg={15}>
          <Card
            size="small"
            loading={loadingTrace}
            title={
              <Space>
                <DeploymentUnitOutlined />
                <span>{detail?.reqId ? `${t('Lifecycle waterfall')}: ${detail.reqId}` : t('Lifecycle waterfall')}</span>
              </Space>
            }
          >
            {!detail || !detail.found ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('Select a request to view its waterfall trace')}
              />
            ) : (
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                <Space wrap>
                  {detail.summary.dataSourceKey ? <Tag color="geekblue">{detail.summary.dataSourceKey}</Tag> : null}
                  {detail.summary.statusCode ? (
                    <Tag color={detail.summary.isError ? 'red' : 'green'}>{`HTTP ${detail.summary.statusCode}`}</Tag>
                  ) : null}
                  {detail.summary.durationMs !== undefined ? <Tag>{`${detail.summary.durationMs} ms`}</Tag> : null}
                  {detail.summary.username ? <Tag>{detail.summary.username}</Tag> : null}
                </Space>

                <Timeline
                  items={detail.timeline.map((ev) => ({
                    color: timelineColor(ev.type),
                    children: (
                      <Space direction="vertical" size={2} style={{ width: '100%' }}>
                        <Space wrap size="small">
                          <Text strong>{ev.title}</Text>
                          {ev.dataSourceKey ? <Tag>{ev.dataSourceKey}</Tag> : null}
                          {ev.durationMs !== undefined ? <Tag color="orange">{`${ev.durationMs} ms`}</Tag> : null}
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {ev.time}
                          </Text>
                        </Space>
                        {ev.detail ? (
                          <pre
                            style={{
                              margin: 0,
                              padding: 6,
                              borderRadius: 4,
                              background: 'rgba(0,0,0,0.03)',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-all',
                              fontSize: 12,
                            }}
                          >
                            {ev.detail}
                          </pre>
                        ) : null}
                      </Space>
                    ),
                  }))}
                />
              </Space>
            )}
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
