/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { useApp } from '@nocobase/client-v2';
import type { useWorkflowTaskRecord } from '@nocobase/plugin-workflow/client-v2';
import type { TaskTypeOptions } from '@nocobase/plugin-workflow/client-v2';
import { Alert, App, Button, Input, Modal, Space, Spin, Tag, Typography } from 'antd';
import React, { useState } from 'react';
import { useRequest } from 'ahooks';
import type { ReviewDecision, ReviewEdit } from '../shared/workflow';
import { ReviewEditor, itemIdentity } from './components/ReviewEditor';
import type { OcrItem, OcrSettings } from './types';
import { useT } from './locale';

type Detail =
  | { ocr: false }
  | (OcrSettings & {
      ocr: true;
      title: string;
      attachmentId?: string | number;
      filename?: string;
      mimetype?: string;
      reviewer: string;
      pdfUrl: string;
      items: OcrItem[];
      edits: ReviewEdit[];
      decision?: string;
      reviewedAt?: string;
      reason?: string;
      readOnly: boolean;
      status: number;
    });
type Review = Extract<Detail, { ocr: true }>;
function ReviewTask({ taskId, detail, refresh }: { taskId: string; detail: Review; refresh: () => Promise<void> }) {
  const api = useApp().apiClient;
  const t = useT();
  const { message } = App.useApp();
  const [edits, setEdits] = useState<Map<string, string>>(() => new Map(detail.edits.map((e) => [e.path, e.value])));
  const [reason, setReason] = useState(detail.reason || '');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [final, setFinal] = useState<ReviewDecision>();
  const originals = new Map(detail.items.map((item) => [itemIdentity(item), item.value]));
  const displayedEdits = detail.readOnly ? new Map(detail.edits.map((e) => [e.path, e.value])) : edits;
  const items = detail.items.map((item) =>
    displayedEdits.has(itemIdentity(item)) ? { ...item, value: displayedEdits.get(itemIdentity(item)) } : item,
  );
  const { run, loading } = useRequest(
    async (action: ReviewDecision) => {
      await api.request({
        url: 'workflowManualTasks:submit',
        method: 'post',
        params: { filterByTk: taskId },
        data: {
          result: {
            _: action,
            ocr: {
              edits: Array.from(edits, ([path, value]) => ({ path, value })),
              ...(action === 'reject' ? { reason } : {}),
            },
          },
        },
      });
      setDirty(false);
      setRejectOpen(false);
      if (action !== 'saveDraft') setFinal(action);
      message.success(
        t(action === 'saveDraft' ? 'Draft saved' : action === 'accept' ? 'Record accepted' : 'Record rejected'),
      );
      await refresh().catch(() => message.warning(t('Failed to refresh task status')));
    },
    {
      manual: true,
      onError: async () => {
        message.error(t('Failed to submit OCR verification'));
        await refresh().catch(() => undefined);
      },
    },
  );
  const closed = detail.readOnly || Boolean(final);
  const status =
    detail.decision ||
    (final === 'accept' ? 'accepted' : final === 'reject' ? 'rejected' : closed ? 'Closed' : 'Pending review');
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Typography.Title level={4}>{detail.title}</Typography.Title>
      <Space>
        <Tag>{t(status)}</Tag>
        {detail.filename && <Typography.Text>{detail.filename}</Typography.Text>}
        {t('Reviewer')}: {detail.reviewer}
        {detail.reviewedAt && <time>{new Date(detail.reviewedAt).toLocaleString()}</time>}
      </Space>
      {detail.reason && (
        <Typography.Text>
          {t('Rejection reason')}: {detail.reason}
        </Typography.Text>
      )}
      <ReviewEditor
        items={items}
        settings={detail}
        pdfUrl={detail.pdfUrl}
        attachmentId={detail.attachmentId}
        filename={detail.filename}
        mimetype={detail.mimetype}
        originals={originals}
        disabled={closed || loading}
        onEdit={(path, value) => {
          setEdits((prev) => new Map(prev).set(path, value));
          setDirty(true);
        }}
        controls={
          !closed && (
            <Space wrap>
              {dirty && <Typography.Text>{t('Unsaved changes')}</Typography.Text>}
              <Button disabled={loading} onClick={() => run('saveDraft')}>
                {t('Save draft')}
              </Button>
              <Button danger disabled={loading} onClick={() => setRejectOpen(true)}>
                {t('Reject')}
              </Button>
              <Button type="primary" disabled={loading} onClick={() => run('accept')}>
                {t('Accept')}
              </Button>
            </Space>
          )
        }
      />
      <Modal
        open={rejectOpen && !closed}
        title={t('Reject')}
        okText={t('Reject')}
        cancelText={t('Cancel')}
        confirmLoading={loading}
        onOk={() => run('reject')}
        onCancel={() => setRejectOpen(false)}
      >
        <Input.TextArea
          aria-label={t('Rejection reason')}
          placeholder={t('Reason (optional)')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Modal>
    </Space>
  );
}

export function TaskDetail({
  id,
  original: Original,
  refreshList,
}: {
  id: string;
  original?: TaskTypeOptions['Detail'];
  refreshList?: () => Promise<void>;
}) {
  const api = useApp().apiClient;
  const t = useT();
  const { data, error, refreshAsync, refresh } = useRequest(async () => {
    const response = await api.request<unknown, { data: { data: Detail } }>({
      url: 'ocrReviewTasks:detail',
      params: { filterByTk: id },
      method: 'get',
    });
    return response.data.data;
  });
  if (!data && error)
    return (
      <Alert
        type="error"
        message={t('Failed to load OCR verify payload')}
        action={<Button onClick={refresh}>{t('Refresh status')}</Button>}
      />
    );
  if (!data) return <Spin />;
  if (!data.ocr) return Original ? <Original /> : <Alert type="info" message={t('Select an OCR review task')} />;
  return (
    <ReviewTask
      taskId={id}
      detail={data}
      refresh={async () => {
        await refreshAsync();
        await refreshList?.();
      }}
    />
  );
}
export function withReviewDetail(
  Original: TaskTypeOptions['Detail'],
  useRecord: typeof useWorkflowTaskRecord,
): TaskTypeOptions['Detail'] {
  return function ManualDetail() {
    const { record, refresh } = useRecord();
    return <TaskDetail key={String(record.id)} id={String(record.id)} original={Original} refreshList={refresh} />;
  };
}
