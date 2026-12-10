/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { ExportOutlined, LockOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Empty, Space, Spin, Tag, Typography } from 'antd';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isPlainRecord } from '../diff';
import { useTestManagerRuntime } from '../runtime-context';
import type { N8nExecutionReference, TestCaseResultRecord, TestRunRecord } from '../types';
import { errorText, unwrapBody } from './utils';

interface N8nEmbedContextPayload {
  instanceId: number;
  instanceName: string;
  baseUrl?: string | null;
  previewUrl?: string | null;
  demoUrl?: string | null;
  previewOrigin?: string | null;
  externalUrl?: string | null;
  mode: 'execution' | 'workflow';
  executionId?: string | null;
  workflowId?: string | null;
  workflowName?: string | null;
  status?: string | null;
  embedCommand?: Record<string, unknown> | null;
}

interface IncomingN8nMessage {
  command?: string;
  message?: string;
}

export function extractN8nExecutionRef(
  run?: TestRunRecord | null,
  result?: TestCaseResultRecord | null,
): N8nExecutionReference | null {
  if (result?.artifacts && (result.artifacts.n8nExecutionId || result.artifacts.n8nWorkflowId)) {
    return {
      n8nInstanceId: result.artifacts.n8nInstanceId ?? null,
      n8nWorkflowId: result.artifacts.n8nWorkflowId ?? null,
      n8nWorkflowName: result.artifacts.n8nWorkflowName ?? null,
      n8nExecutionId: result.artifacts.n8nExecutionId ?? null,
    };
  }

  const snap = run?.environmentSnapshot;
  if (isPlainRecord(snap) && isPlainRecord(snap.n8nExecution)) {
    const raw = snap.n8nExecution;
    if (raw.n8nExecutionId || raw.n8nWorkflowId) {
      return {
        n8nInstanceId: typeof raw.n8nInstanceId === 'number' ? raw.n8nInstanceId : null,
        n8nWorkflowId: raw.n8nWorkflowId ? String(raw.n8nWorkflowId) : null,
        n8nWorkflowName: raw.n8nWorkflowName ? String(raw.n8nWorkflowName) : null,
        n8nExecutionId: raw.n8nExecutionId ? String(raw.n8nExecutionId) : null,
      };
    }
  }

  const receiptReportId = run?.ingestReceipts?.find(
    (item) => typeof item.reportId === 'string' && item.reportId.startsWith('n8n-exec-'),
  )?.reportId;
  if (receiptReportId) {
    const execId = receiptReportId.slice('n8n-exec-'.length).trim();
    if (execId) {
      return { n8nExecutionId: execId };
    }
  }

  return null;
}

export interface N8nExecutionEmbedCardProps {
  reference: N8nExecutionReference;
  height?: number;
}

export const N8nExecutionEmbedCard: React.FC<N8nExecutionEmbedCardProps> = ({ reference, height = 460 }) => {
  const { api, t } = useTestManagerRuntime();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [contextData, setContextData] = useState<N8nEmbedContextPayload | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const [iframeReady, setIframeReady] = useState(false);
  const [iframeError, setIframeError] = useState<string | null>(null);

  const loadContext = useCallback(async () => {
    if (!reference.n8nExecutionId && !reference.n8nWorkflowId) return;
    setLoading(true);
    setFetchError(null);
    try {
      const resp = await api.request<{ data?: N8nEmbedContextPayload }>({
        url: 'n8nExecutions:embedContext',
        method: 'get',
        params: {
          ...(reference.n8nInstanceId ? { instanceId: reference.n8nInstanceId } : {}),
          ...(reference.n8nExecutionId ? { executionId: reference.n8nExecutionId } : {}),
          ...(reference.n8nWorkflowId ? { workflowId: reference.n8nWorkflowId } : {}),
        },
      });
      const payload = unwrapBody<N8nEmbedContextPayload>(resp) ?? null;
      setContextData(payload);
    } catch (err) {
      setFetchError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [api, reference.n8nExecutionId, reference.n8nInstanceId, reference.n8nWorkflowId]);

  useEffect(() => {
    loadContext().catch(() => undefined);
  }, [loadContext]);

  const serializedCommand = useMemo(
    () => (contextData?.embedCommand ? JSON.stringify(contextData.embedCommand) : null),
    [contextData?.embedCommand],
  );

  useEffect(() => {
    setIframeReady(false);
    setIframeError(null);
  }, [contextData?.demoUrl, iframeKey]);

  useEffect(() => {
    const previewOrigin = contextData?.previewOrigin;
    if (!previewOrigin) return undefined;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== previewOrigin) return;
      if (iframeRef.current?.contentWindow && event.source !== iframeRef.current.contentWindow) {
        return;
      }
      if (typeof event.data !== 'string' || !event.data.includes('"command"')) {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as IncomingN8nMessage;
        if (parsed.command === 'n8nReady') {
          setIframeReady(true);
          setIframeError(null);
        } else if (parsed.command === 'error' && parsed.message) {
          setIframeError(parsed.message);
        }
      } catch {
        // Ignore unrelated postMessage frames
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [contextData?.previewOrigin, serializedCommand]);

  useEffect(() => {
    if (iframeReady && serializedCommand && contextData?.previewOrigin && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(serializedCommand, contextData.previewOrigin);
    }
  }, [contextData?.previewOrigin, iframeReady, serializedCommand]);

  const statusTagColor = contextData?.status === 'success' ? 'green' : contextData?.status === 'error' ? 'red' : 'blue';

  return (
    <Card
      size="small"
      title={
        <Space wrap size={8}>
          <Tag color="geekblue" icon={<LockOutlined />}>
            {t('n8n Execution (Readonly)')}
          </Tag>
          {contextData?.workflowName || reference.n8nWorkflowName ? (
            <Typography.Text strong>{contextData?.workflowName || reference.n8nWorkflowName}</Typography.Text>
          ) : null}
          {reference.n8nExecutionId ? <Tag>#{reference.n8nExecutionId}</Tag> : null}
          {contextData?.status ? <Tag color={statusTagColor}>{contextData.status}</Tag> : null}
        </Space>
      }
      extra={
        <Space size={6}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            aria-label={t('Reload Preview')}
            onClick={() => {
              loadContext().catch(() => undefined);
              setIframeKey((prev) => prev + 1);
            }}
          >
            {t('Reload Preview')}
          </Button>
          {contextData?.externalUrl ? (
            <Button
              size="small"
              type="link"
              icon={<ExportOutlined />}
              href={contextData.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('Open in n8n')}
            </Button>
          ) : null}
        </Space>
      }
      styles={{ body: { padding: contextData?.demoUrl && contextData?.embedCommand ? 0 : 12 } }}
    >
      {fetchError ? <Alert type="warning" showIcon message={fetchError} /> : null}
      {iframeError ? <Alert type="warning" showIcon style={{ margin: 8 }} message={iframeError} /> : null}

      {loading && !contextData ? (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Space direction="vertical" align="center" size={8}>
            <Spin />
            <Typography.Text type="secondary">{t('Loading n8n execution preview...')}</Typography.Text>
          </Space>
        </div>
      ) : !fetchError && contextData && (!contextData.demoUrl || !contextData.embedCommand) ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('Configure Preview Server URL on the n8n instance to enable readonly embedded view.')}
        />
      ) : contextData?.demoUrl && contextData.embedCommand ? (
        <div style={{ position: 'relative', height, width: '100%' }}>
          {!iframeReady ? (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'rgba(255, 255, 255, 0.78)',
                zIndex: 2,
              }}
            >
              <Space direction="vertical" align="center" size={8}>
                <Spin />
                <Typography.Text type="secondary">{t('Loading n8n execution preview...')}</Typography.Text>
              </Space>
            </div>
          ) : null}
          <iframe
            key={iframeKey}
            ref={iframeRef}
            src={contextData.demoUrl}
            title={t('n8n Execution (Readonly)')}
            aria-label={t('n8n Execution (Readonly)')}
            style={{ width: '100%', height: '100%', border: 0, display: 'block', background: '#fff' }}
          />
        </div>
      ) : null}
    </Card>
  );
};
