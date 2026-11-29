/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useState, useSyncExternalStore } from 'react';
import { Alert, Button, Card, Collapse, Modal, Space, Tag, Typography } from 'antd';
import type { ToolsUIProperties } from '@nocobase/client-v2';
import { useTranslation } from 'react-i18next';
import { NS, record, type Artifact } from '../shared/protocol';
import { clearExecutions, getExecutions, subscribeExecutions } from './executions';

function download(file: Artifact) {
  const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function SandboxResults() {
  const { t } = useTranslation(NS);
  const executions = useSyncExternalStore(subscribeExecutions, getExecutions, getExecutions);
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Alert type="info" showIcon message={t('Files and results are temporary in this browser tab')} />
      <Button onClick={clearExecutions}>{t('Clear results and cancel running code')}</Button>
      {executions.map((execution) => (
        <Card key={execution.id} size="small" title={execution.id}>
          <Space>
            <Tag>{t(execution.running ? 'Running' : execution.result?.ok ? 'Completed' : 'Failed')}</Tag>
            {execution.running && <Button onClick={() => execution.controller.abort()}>{t('Cancel')}</Button>}
          </Space>
          {execution.error && <Alert type="error" message={t(execution.error)} />}
          {execution.result && (
            <>
              <Typography.Paragraph>
                <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 300, overflow: 'auto' }}>
                  {JSON.stringify(
                    {
                      result: execution.result.result,
                      stdout: execution.result.stdout,
                      stderr: execution.result.stderr,
                      error: execution.result.error,
                    },
                    null,
                    2,
                  )}
                </pre>
              </Typography.Paragraph>
              <Space wrap>
                {execution.result.files.map((file) => (
                  <Button key={file.name} onClick={() => download(file)}>
                    {t('Download')} {file.name}
                  </Button>
                ))}
              </Space>
            </>
          )}
        </Card>
      ))}
    </Space>
  );
}

export function SandboxCard({ toolCall, decisions }: ToolsUIProperties) {
  const { t } = useTranslation(NS);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = ['init', 'interrupted', 'waiting'].includes(toolCall.invokeStatus);
  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(false);
    try {
      if (approve) await decisions.approve();
      else await decisions.reject();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card size="small" title={t('Run Python in browser')}>
      <Collapse
        items={[
          {
            key: 'code',
            label: t('Python code'),
            children: <pre style={{ whiteSpace: 'pre-wrap' }}>{String(record(toolCall.args).code ?? '')}</pre>,
          },
        ]}
      />
      {error && <Alert type="error" message={t('Failed to submit tool decision')} />}
      <Space style={{ marginTop: 8 }}>
        {pending && (
          <>
            <Button loading={busy} type="primary" onClick={() => decide(true)}>
              {t('Run')}
            </Button>
            <Button disabled={busy} onClick={() => decide(false)}>
              {t('Reject')}
            </Button>
          </>
        )}
        <Button onClick={() => setOpen(true)}>{t('Browser results')}</Button>
      </Space>
      <Modal title={t('Browser results')} open={open} onCancel={() => setOpen(false)} footer={null} width={800}>
        <SandboxResults />
      </Modal>
    </Card>
  );
}
