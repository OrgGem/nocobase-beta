/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '@nocobase/client-v2';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Descriptions, Modal, Popconfirm, Space, Spin } from 'antd';

type Progress = {
  available: boolean;
  canCancel: boolean;
  run: null | {
    status: string;
    stage: string;
    attempt: number;
    executionId?: string;
    chunkCount: number;
    completedBatches: number;
    errorCode?: string;
  };
};
export function VectorizationProgress({ documentId }: { documentId: string }) {
  const app = useApp();
  const { t } = useTranslation('plugin-knowledge-base');
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    try {
      const response = await app.apiClient.request({
        url: 'aiKnowledgeBaseDoc:vectorization',
        params: { filterByTk: documentId },
      });
      setProgress(response.data.data);
      setError(false);
    } catch {
      setError(true);
    }
  }, [app.apiClient, documentId]);
  useEffect(() => {
    if (!open) return;
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [open, load]);
  const cancel = async () => {
    try {
      await app.apiClient.request({
        url: 'aiKnowledgeBaseDoc:cancelVectorization',
        method: 'post',
        params: { filterByTk: documentId },
      });
      await load();
    } catch {
      setError(true);
    }
  };
  const run = progress?.run;
  return (
    <>
      <Button type="link" size="small" onClick={() => setOpen(true)}>
        {t('Vectorization workflow')}
      </Button>
      <Modal open={open} title={t('Vectorization workflow')} onCancel={() => setOpen(false)} footer={null}>
        <Space direction="vertical" style={{ width: '100%' }}>
          {error && <Alert type="error" message={t('Unable to load vectorization progress')} />}
          {!progress && !error && <Spin />}
          {progress && !progress.available && (
            <Alert type="warning" message={t('Enable Knowledge Base Workflows to process documents')} />
          )}
          {progress && !run && <Alert type="info" message={t('No vectorization run')} />}
          {run && (
            <Descriptions
              column={1}
              items={[
                { key: 'status', label: t('Status'), children: t(`Vectorization status: ${run.status}`) },
                { key: 'stage', label: t('Stage'), children: t(`Vectorization stage: ${run.stage}`) },
                { key: 'attempt', label: t('Attempt'), children: run.attempt },
                { key: 'chunks', label: t('Chunks'), children: run.chunkCount },
                { key: 'batches', label: t('Completed batches'), children: run.completedBatches },
              ]}
            />
          )}
          {run?.errorCode && (
            <Alert
              type="warning"
              message={t('Vectorization needs attention. Check workflow execution or reprocess the document.')}
            />
          )}
          {run?.executionId && (
            <Button type="link" href={app.getHref(`/admin/workflow/executions/${run.executionId}`)}>
              {t('Open execution')}
            </Button>
          )}
          {progress?.canCancel && (
            <Popconfirm title={t('Cancel vectorization?')} onConfirm={cancel}>
              <Button danger>{t('Cancel vectorization')}</Button>
            </Popconfirm>
          )}
        </Space>
      </Modal>
    </>
  );
}
