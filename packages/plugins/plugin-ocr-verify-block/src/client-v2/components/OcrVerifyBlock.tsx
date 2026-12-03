/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import {
  CheckOutlined,
  CloseOutlined,
  HistoryOutlined,
  LeftOutlined,
  RightOutlined,
  SaveOutlined,
  StepForwardOutlined,
  SyncOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import { useFlowContext } from '@nocobase/flow-engine';
import { useRequest } from 'ahooks';
import { Alert, App, Button, Input, Modal, Space, Spin, Tag, Typography } from 'antd';
import React, { useEffect, useRef, useState } from 'react';
import type { VerifyAction, VerifyPayloadInput } from '../../shared/types';
import { useT } from '../locale';
import type { OcrBlockProps, OcrItem, OcrPayload, OcrQueueState, OcrSettings, OcrStatus } from '../types';
import {
  getOcrStatus,
  loadVerification,
  loadVerifyQueue,
  resolveVerificationInput,
  submitVerification,
} from '../verification';
import { ReviewEditor, itemIdentity } from './ReviewEditor';
import { VerifyHistoryDrawer } from './VerifyHistoryDrawer';

const TaskDetail = React.lazy(async () => ({ default: (await import('../ReviewTask')).TaskDetail }));

type RefreshableContext = {
  resource?: { refresh?: () => Promise<unknown> | unknown };
  parent?: RefreshableContext;
  _delegates?: RefreshableContext[];
};

function refreshParentResources(rawContext: unknown) {
  const visited = new Set<unknown>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);
    const ctx = node as RefreshableContext;
    const refreshFn = ctx.resource?.refresh;
    if (typeof refreshFn === 'function') {
      Promise.resolve(refreshFn.call(ctx.resource)).catch(() => {});
    }
    if (ctx.parent) walk(ctx.parent);
    if (Array.isArray(ctx._delegates)) {
      for (const delegate of ctx._delegates) {
        walk(delegate);
      }
    }
  };
  walk(rawContext);
}

function VerificationSession({
  input,
  closeOnSettle,
  onSelectRecord,
}: {
  input: VerifyPayloadInput;
  closeOnSettle?: boolean;
  onSelectRecord?: (recordId: string | number) => void;
}) {
  const flowContext = useFlowContext();
  const { api } = flowContext;
  const t = useT();
  const { message } = App.useApp();
  const [payload, setPayload] = useState<OcrPayload>({});
  const [settings, setSettings] = useState<OcrSettings>({});
  const [items, setItems] = useState<OcrItem[]>([]);
  const [originals, setOriginals] = useState<Map<string, unknown>>(() => new Map());
  const [status, setStatus] = useState('');
  const [recordStatus, setRecordStatus] = useState<string | undefined>();
  const [latestReason, setLatestReason] = useState<string | undefined>();
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [autoSavedAt, setAutoSavedAt] = useState<string>('');
  const [reopened, setReopened] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [queue, setQueue] = useState<OcrQueueState | null>(null);
  const latestItemsRef = useRef<OcrItem[]>([]);
  latestItemsRef.current = items;

  const queueReq = useRequest(
    () =>
      loadVerifyQueue(api, {
        dataSource: input.dataSource,
        collection: input.collection,
        statusField: input.statusField,
        currentRecordId: input.recordId,
        categoryId: input.categoryId,
        categoryName: input.categoryName,
      }),
    {
      onSuccess: (q) => setQueue(q),
    },
  );

  const {
    loading,
    run: reload,
    runAsync: refresh,
    error,
  } = useRequest(() => loadVerification(api, input), {
    onSuccess: (result) => {
      setSettings(result.settings);
      setPayload(result.payload);
      const nextItems = result.payload.items || [];
      setItems(nextItems);
      setOriginals(new Map(nextItems.map((entry) => [itemIdentity(entry), entry.value])));
      setStatus(result.payload.ocrStatus || 'no-ocr');
      setRecordStatus(result.payload.status);
      setLatestReason(result.payload.latestReason);
      setOcrError(result.payload.ocrError || null);
      setDirty(false);
      setAutoSavedAt('');
      setReopened(false);
      setRejectReason(result.payload.latestReason || '');
    },
  });

  const acceptStatusValue = payload.acceptStatus || settings.acceptStatus || 'accepted';
  const rejectStatusValue = payload.rejectStatus || settings.rejectStatus || 'rejected';
  const isSettled = Boolean(recordStatus && (recordStatus === acceptStatusValue || recordStatus === rejectStatusValue));
  const locked = isSettled && !reopened;

  const { run: runPoll, cancel: cancelPoll } = useRequest(
    (): Promise<OcrStatus> =>
      payload.attachmentId == null ? Promise.resolve({}) : getOcrStatus(api, payload.attachmentId),
    {
      manual: true,
      pollingInterval: 3000,
      pollingWhenHidden: false,
      onSuccess: (result) => {
        if (!result?.status || result.status === 'pending-ocr') return;
        setStatus(result.status);
        setOcrError(result.error || null);
        refresh().catch(() => message.error(t('Failed to load OCR verify payload')));
      },
    },
  );

  useEffect(() => {
    if (payload.attachmentId != null && status === 'pending-ocr') runPoll();
    else cancelPoll();
    return cancelPoll;
  }, [payload.attachmentId, status, runPoll, cancelPoll]);

  const retry = useRequest(
    async () => {
      await api.request({
        url: 'filePreviewAuth:runOcr',
        method: 'post',
        data: { attachmentId: payload.attachmentId },
      });
      setStatus('pending-ocr');
      setOcrError(null);
      message.success(t('OCR job enqueued successfully'));
    },
    { manual: true, onError: () => message.error(t('Failed to trigger OCR')) },
  );

  const submit = useRequest(
    async (action: VerifyAction, options?: { reason?: string; advanceNext?: boolean; silentDraft?: boolean }) => {
      const nextCandidate = queue?.nextRecordId ?? queue?.prevRecordId ?? null;
      const result = await submitVerification(api, action, input, payload.data, latestItemsRef.current, {
        reason: options?.reason,
      });
      const updatedItems = result.items || latestItemsRef.current;
      setPayload((previous) => ({ ...previous, data: result.data, status: result.status }));
      setItems(updatedItems);
      setOriginals(new Map(updatedItems.map((entry) => [itemIdentity(entry), entry.value])));
      if (result.status !== undefined) {
        setRecordStatus(result.status);
      }
      if (action === 'reject') {
        setLatestReason(options?.reason || '');
      } else if (action === 'accept') {
        setLatestReason(undefined);
      }
      setDirty(false);
      setRejectOpen(false);
      if (action !== 'saveDraft') {
        setReopened(false);
      }

      refreshParentResources(flowContext);

      if (options?.silentDraft) {
        setAutoSavedAt(new Date().toLocaleTimeString());
        return;
      }

      const syncedCount = result.mappedColumns ? Object.keys(result.mappedColumns).length : 0;
      if (action === 'saveDraft') {
        message.success(t('Draft saved'));
      } else if (action === 'accept') {
        message.success(
          syncedCount > 0
            ? t('Record accepted ({{count}} column(s) synced)', { count: syncedCount })
            : t('Record accepted'),
        );
      } else {
        message.success(t('Record rejected'));
      }

      if (options?.advanceNext && onSelectRecord) {
        if (nextCandidate != null && String(nextCandidate) !== String(input.recordId)) {
          onSelectRecord(nextCandidate);
          return;
        }
        message.info(t('All pending records verified'));
      }

      queueReq.refresh();

      if (closeOnSettle && (action === 'accept' || action === 'reject')) {
        flowContext.view?.close?.();
      }
    },
    { manual: true, onError: () => message.error(t('Failed to submit OCR verification')) },
  );

  // Debounced auto-save when settings.autoSave is enabled
  useEffect(() => {
    if (!settings.autoSave || !dirty || locked || submit.loading) {
      return;
    }
    const timer = setTimeout(() => {
      submit.run('saveDraft', { silentDraft: true });
    }, 1500);
    return () => clearTimeout(timer);
  }, [dirty, locked, settings.autoSave, submit]);

  if (loading) return <Spin style={{ display: 'block', margin: '40px auto' }} />;
  if (error)
    return (
      <Alert
        type="error"
        showIcon
        message={t('Failed to load OCR verify payload')}
        action={<Button onClick={reload}>{t('Refresh status')}</Button>}
      />
    );
  if (status === 'pending-ocr')
    return (
      <Alert
        showIcon
        icon={<SyncOutlined spin />}
        type="info"
        message={t('Document OCR extraction in progress')}
        description={t(
          'Tesseract is parsing and extracting bounding coordinates from your document. This page will refresh automatically when processing completes.',
        )}
      />
    );
  if (status === 'failed' || (status === 'no-ocr' && !items.length))
    return (
      <Space direction="vertical" style={{ width: '100%' }}>
        <Alert
          showIcon
          type={status === 'failed' ? 'error' : 'info'}
          message={t(status === 'failed' ? 'OCR processing failed' : 'No OCR data available')}
          description={
            ocrError || t('This document has not been processed through the OCR text extraction engine yet.')
          }
        />
        <Space>
          <Button
            icon={<SyncOutlined />}
            loading={retry.loading}
            disabled={payload.attachmentId == null}
            onClick={() => retry.run()}
          >
            {t(status === 'failed' ? 'Retry OCR extraction' : 'Run OCR extraction')}
          </Button>
          <Button onClick={reload}>{t('Refresh status')}</Button>
        </Space>
      </Space>
    );

  const hasCallbackConfigured = Boolean(settings.callbackUrl || payload.category?.callbackUrl);
  const nextPendingId = queue?.nextRecordId ?? null;
  const prevPendingId = queue?.prevRecordId ?? null;
  const showQueueBar = Boolean(onSelectRecord && queue && queue.total > 1 && queue.currentIndex >= 0);

  const statusColor =
    recordStatus === acceptStatusValue ? 'success' : recordStatus === rejectStatusValue ? 'error' : 'processing';

  return (
    <Space direction="vertical" size={10} style={{ width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <Space size={6} wrap>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            #{String(input.recordId)}
          </Typography.Text>
          {recordStatus && <Tag color={statusColor}>{t(recordStatus)}</Tag>}
          {dirty && <Tag color="warning">{t('Unsaved changes')}</Tag>}
          {!dirty && autoSavedAt && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('Auto-saved at {{time}}', { time: autoSavedAt })}
            </Typography.Text>
          )}
        </Space>

        <Space size={6} wrap>
          {showQueueBar && queue && (
            <Space size={4}>
              <Button
                size="small"
                icon={<LeftOutlined />}
                aria-label={t('Previous pending record')}
                disabled={prevPendingId == null || submit.loading}
                onClick={() => prevPendingId != null && onSelectRecord?.(prevPendingId)}
              />
              <Tag style={{ marginInlineEnd: 0 }}>
                {t('Queue {{current}}/{{total}}', { current: queue.currentIndex + 1, total: queue.total })}
              </Tag>
              <Button
                size="small"
                icon={<RightOutlined />}
                aria-label={t('Next pending record')}
                disabled={nextPendingId == null || submit.loading}
                onClick={() => nextPendingId != null && onSelectRecord?.(nextPendingId)}
              />
            </Space>
          )}
          <Button size="small" icon={<HistoryOutlined />} onClick={() => setHistoryOpen(true)}>
            {t('History')}
          </Button>
        </Space>
      </div>

      {recordStatus === rejectStatusValue && latestReason && (
        <Alert type="warning" showIcon message={`${t('Rejection reason')}: ${latestReason}`} />
      )}

      <ReviewEditor
        items={items}
        originals={originals}
        settings={settings}
        pdfUrl={payload.pdfUrl}
        attachmentId={payload.attachmentId}
        filename={payload.filename}
        mimetype={payload.mimetype}
        disabled={submit.loading || locked}
        onEdit={(id, value) => {
          setItems((previous) => previous.map((item) => (itemIdentity(item) === id ? { ...item, value } : item)));
          setDirty(true);
        }}
        controls={
          <Space wrap style={{ marginBottom: 12 }}>
            {locked ? (
              <Button icon={<UnlockOutlined />} onClick={() => setReopened(true)}>
                {t('Re-open for review')}
              </Button>
            ) : (
              <>
                <Button
                  icon={<SaveOutlined />}
                  loading={submit.loading}
                  disabled={submit.loading}
                  onClick={() => submit.run('saveDraft')}
                >
                  {t('Save')}
                </Button>
                <Button
                  type="primary"
                  icon={<CheckOutlined />}
                  disabled={submit.loading}
                  onClick={() => submit.run('accept')}
                >
                  {t('Accept')}
                </Button>
                {onSelectRecord && nextPendingId != null && (
                  <Button
                    type="primary"
                    ghost
                    icon={<StepForwardOutlined />}
                    disabled={submit.loading}
                    onClick={() => submit.run('accept', { advanceNext: true })}
                  >
                    {t('Accept & Next')}
                  </Button>
                )}
                <Button danger icon={<CloseOutlined />} disabled={submit.loading} onClick={() => setRejectOpen(true)}>
                  {t('Reject')}
                </Button>
              </>
            )}
          </Space>
        }
      />

      <Modal
        open={rejectOpen && !locked}
        title={t('Reject')}
        okText={t('Reject')}
        okButtonProps={{ danger: true }}
        cancelText={t('Cancel')}
        confirmLoading={submit.loading}
        onOk={() => submit.run('reject', { reason: rejectReason })}
        onCancel={() => setRejectOpen(false)}
      >
        <Input.TextArea
          rows={3}
          aria-label={t('Rejection reason')}
          placeholder={t('Reason (optional)')}
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
        />
      </Modal>

      <VerifyHistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        api={api}
        collectionName={input.collection}
        recordId={input.recordId}
        hasCallbackConfigured={hasCallbackConfigured}
      />
    </Space>
  );
}

export function OcrVerifyBlock(props: OcrBlockProps) {
  const context = useFlowContext();
  const t = useT();
  const taskMode = props.sourceMode === 'workflowTask';
  const baseInput = resolveVerificationInput(taskMode ? {} : props, {
    record: context.record,
    collection: context.collection,
    inputArgs: context.view?.inputArgs,
  });

  const [queueRecordId, setQueueRecordId] = useState<string | number | undefined>(undefined);
  useEffect(() => {
    setQueueRecordId(undefined);
  }, [baseInput.collection, baseInput.recordId]);

  if (taskMode) {
    if (baseInput.dataSource !== 'main' || baseInput.collection !== 'workflowManualTasks' || baseInput.recordId == null)
      return <Alert type="info" message={t('Select an OCR review task')} />;
    return (
      <React.Suspense fallback={<Spin />}>
        <TaskDetail key={baseInput.recordId} id={String(baseInput.recordId)} />
      </React.Suspense>
    );
  }
  if (!baseInput.pdfField || !baseInput.jsonField)
    return <Alert type="warning" message={t('Configure PDF field and OCR JSON field in OCR Verify block settings')} />;
  if (baseInput.dataSource !== 'main')
    return <Alert type="warning" message={t('OCR verification supports the main data source only')} />;

  const effectiveRecordId = queueRecordId ?? baseInput.recordId;
  if (!baseInput.collection || effectiveRecordId == null || effectiveRecordId === '')
    return <Alert type="warning" message={t('No current record is available for this OCR Verify block')} />;

  const effectiveInput: VerifyPayloadInput = {
    ...(baseInput as VerifyPayloadInput),
    recordId: effectiveRecordId,
  };

  return (
    <VerificationSession
      key={JSON.stringify(effectiveInput)}
      input={effectiveInput}
      closeOnSettle={props.closeOnSettle}
      onSelectRecord={(nextId) => setQueueRecordId(nextId)}
    />
  );
}
