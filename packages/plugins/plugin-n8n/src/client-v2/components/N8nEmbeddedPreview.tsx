// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Empty, Space, Spin, Tag, Typography } from 'antd';
import { ExportOutlined, LockOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  normalizeN8nPreviewDemoUrl,
  normalizeN8nPreviewDiffUrl,
  type N8nEmbedCommand,
} from '../../shared/embed-preview';
import { useT } from '../locale';

export interface N8nEmbeddedPreviewProps {
  previewUrl: string | null | undefined;
  command: N8nEmbedCommand | null;
  mode?: 'workflow' | 'diff';
  externalUrl?: string | null;
  height?: number | string;
  title?: string;
}

interface N8nIncomingPostMessage {
  command?: string;
  version?: string;
  message?: string;
}

export const N8nEmbeddedPreview: React.FC<N8nEmbeddedPreviewProps> = ({
  previewUrl,
  command,
  mode = 'workflow',
  externalUrl,
  height = 560,
  title,
}) => {
  const t = useT();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const [ready, setReady] = useState(false);
  const [embedError, setEmbedError] = useState<string | null>(null);

  const normalized = useMemo(() => {
    if (mode === 'diff') {
      const diff = normalizeN8nPreviewDiffUrl(previewUrl);
      return diff ? { url: diff.diffUrl, origin: diff.origin } : null;
    }
    const demo = normalizeN8nPreviewDemoUrl(previewUrl);
    return demo ? { url: demo.demoUrl, origin: demo.origin } : null;
  }, [mode, previewUrl]);

  const serializedCommand = useMemo(() => (command ? JSON.stringify(command) : null), [command]);

  const sendCommandToIframe = useCallback(() => {
    if (!normalized || !serializedCommand || !iframeRef.current?.contentWindow) {
      return;
    }
    iframeRef.current.contentWindow.postMessage(serializedCommand, normalized.origin);
  }, [normalized, serializedCommand]);

  useEffect(() => {
    setReady(false);
    setEmbedError(null);
  }, [normalized?.url, iframeKey]);

  useEffect(() => {
    if (!normalized) return undefined;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== normalized.origin) return;
      if (iframeRef.current?.contentWindow && event.source !== iframeRef.current.contentWindow) {
        return;
      }
      if (typeof event.data !== 'string' || !event.data.includes('"command"')) {
        return;
      }
      try {
        const parsed = JSON.parse(event.data) as N8nIncomingPostMessage;
        if (parsed.command === 'n8nReady') {
          setReady(true);
          setEmbedError(null);
        } else if (parsed.command === 'error' && parsed.message) {
          setEmbedError(parsed.message);
        }
      } catch {
        // Ignore unrelated postMessage frames
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [normalized]);

  useEffect(() => {
    if (ready) {
      sendCommandToIframe();
    }
  }, [ready, sendCommandToIframe]);

  if (!normalized) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('Configure Preview Server URL on the n8n instance to enable readonly embedded view.')}
      />
    );
  }

  if (!command) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('No workflow or execution data available for preview.')}
      />
    );
  }

  const iframeTitle = title || t('n8n Readonly Embedded Preview');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: '1px solid #f0f0f0',
          background: '#fafafa',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <Space size={8} wrap>
          <Tag color="geekblue" icon={<LockOutlined />}>
            {t('Readonly Embedded n8n')}
          </Tag>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {normalized.origin}
          </Typography.Text>
        </Space>
        <Space size={8}>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            aria-label={t('Reload Preview')}
            onClick={() => setIframeKey((prev) => prev + 1)}
          >
            {t('Reload Preview')}
          </Button>
          {externalUrl ? (
            <Button
              size="small"
              type="link"
              icon={<ExportOutlined />}
              href={externalUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('Open in n8n')}
            </Button>
          ) : null}
        </Space>
      </div>

      {embedError ? <Alert type="warning" showIcon style={{ margin: '8px 12px 0' }} message={embedError} /> : null}

      <div style={{ position: 'relative', flex: 1, minHeight: typeof height === 'number' ? height : 520, height }}>
        {!ready ? (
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
              <Typography.Text type="secondary">{t('Loading n8n readonly canvas...')}</Typography.Text>
            </Space>
          </div>
        ) : null}
        <iframe
          key={iframeKey}
          ref={iframeRef}
          src={normalized.url}
          title={iframeTitle}
          aria-label={iframeTitle}
          style={{
            width: '100%',
            height: '100%',
            minHeight: typeof height === 'number' ? height : 520,
            border: 0,
            display: 'block',
            background: '#fff',
          }}
        />
      </div>
    </div>
  );
};
