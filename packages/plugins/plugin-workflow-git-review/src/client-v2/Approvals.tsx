// SPDX-License-Identifier: Apache-2.0

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ReloadOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import {
  useWorkflowTaskRecord,
  type TaskTypeOptions,
  type WorkflowTaskActionsProps,
  type WorkflowTaskDetailModalProps,
} from '@nocobase/plugin-workflow/client-v2';
import { Alert, Button, Card, Modal, Popconfirm, Space, Spin, Tag, Typography, message, theme } from 'antd';
import { tExpr, useT } from './locale';
import { resolveWorkflowHref } from './workflowRoutes';

type ApprovalDecision = 'approve' | 'reject' | null;

type ApprovalDetail = {
  id: string | number;
  pending?: boolean;
  decision?: ApprovalDecision;
  status?: number;
  executionId?: string | number | null;
  markdown: string;
  fingerprint: string;
};

const ApprovalModalCloseContext = createContext<(() => void) | null>(null);

function renderStatusTag(
  item: { pending?: boolean; decision?: ApprovalDecision; status?: number } | undefined,
  t: (key: string) => string,
) {
  if (!item) return null;
  if (item.pending === false || (typeof item.status === 'number' && item.status !== 0)) {
    const rejected = item.decision === 'reject' || item.status === -5;
    return <Tag color={rejected ? 'error' : 'success'}>{t(rejected ? 'Rejected' : 'Approved')}</Tag>;
  }
  if (item.pending === true || item.status === 0) {
    return <Tag color="processing">{t('Pending')}</Tag>;
  }
  return null;
}

function ApprovalActions({ onlyIcon, reload }: WorkflowTaskActionsProps) {
  const t = useT();
  const [loading, setLoading] = useState(false);
  const handleRefresh = useCallback(async () => {
    if (!reload) return;
    setLoading(true);
    try {
      await reload();
    } catch (_error) {
      message.error(t('Review task is unavailable'));
    } finally {
      setLoading(false);
    }
  }, [reload, t]);

  return (
    <Button
      icon={<ReloadOutlined aria-hidden="true" />}
      loading={loading}
      onClick={handleRefresh}
      aria-label={onlyIcon ? t('Refresh') : undefined}
    >
      {onlyIcon ? null : t('Refresh')}
    </Button>
  );
}

function ApprovalItem() {
  const { record } = useWorkflowTaskRecord();
  const t = useT();
  const statusMeta = {
    pending: typeof record.pending === 'boolean' ? record.pending : undefined,
    decision:
      record.decision === 'approve' || record.decision === 'reject' ? (record.decision as ApprovalDecision) : null,
    status: typeof record.status === 'number' ? record.status : undefined,
  };
  return (
    <Card
      size="small"
      hoverable
      title={String(record.title ?? t('Review approval'))}
      extra={renderStatusTag(statusMeta, t)}
    />
  );
}

function ApprovalDetailModal(props: WorkflowTaskDetailModalProps) {
  const { children, record, mobile, onClose, title } = props;
  const { token } = theme.useToken();

  return (
    <ApprovalModalCloseContext.Provider value={onClose}>
      <Modal
        open={Boolean(record)}
        title={title}
        footer={null}
        width={780}
        onCancel={onClose}
        destroyOnClose
        styles={{
          body: {
            maxHeight: mobile ? `calc(100dvh - ${token.sizeXXL * 2}px)` : undefined,
            overflow: 'auto',
          },
        }}
      >
        {children}
      </Modal>
    </ApprovalModalCloseContext.Provider>
  );
}

function ApprovalDetailView() {
  const app = useApp();
  const t = useT();
  const onCloseModal = useContext(ApprovalModalCloseContext);
  const { record, refresh } = useWorkflowTaskRecord();
  const [detail, setDetail] = useState<ApprovalDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadDetail = async () => {
      setDetail(null);
      setLoading(true);
      try {
        const response = await app.apiClient.request({
          url: 'workflowGitReview:approval',
          params: { filterByTk: record.id },
        });
        if (!cancelled) setDetail((response.data?.data as ApprovalDetail | undefined) ?? null);
      } catch (_error) {
        if (!cancelled) message.error(t('Review task is unavailable'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadDetail();
    return () => {
      cancelled = true;
    };
  }, [app.apiClient, record.id, t]);

  const submit = async (decision: 'approve' | 'reject') => {
    if (!detail) return;
    setBusy(true);
    try {
      await app.apiClient.request({
        url: 'workflowManualTasks:submit',
        method: 'post',
        params: { filterByTk: detail.id },
        data: { result: { review: { fingerprint: detail.fingerprint }, _: decision } },
      });
      setDetail((prev) => (prev ? { ...prev, pending: false, decision } : prev));
      await refresh?.();
      onCloseModal?.();
      message.success(t('Decision submitted'));
    } catch (_error) {
      message.error(t('Could not submit the decision'));
    } finally {
      setBusy(false);
    }
  };

  if (loading)
    return (
      <Spin spinning>
        <div style={{ minHeight: 120 }} />
      </Spin>
    );
  if (!detail)
    return (
      <Spin spinning={busy}>
        <Alert type="info" message={t('Review task is unavailable')} />
      </Spin>
    );

  const isPending = detail.pending !== false;
  const executionId =
    detail.executionId ??
    (typeof record.executionId === 'string' || typeof record.executionId === 'number' ? record.executionId : null);
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Space wrap>
        {renderStatusTag(detail, t)}
        {executionId != null && (
          <Typography.Link
            href={resolveWorkflowHref('execution', executionId, app)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Tag color="purple">{`${t('Execution')} #${executionId}`}</Tag>
          </Typography.Link>
        )}
        <Typography.Text>
          {t('Review fingerprint')}: <Typography.Text code>{detail.fingerprint}</Typography.Text>
        </Typography.Text>
      </Space>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '55vh', overflow: 'auto' }}>
        {detail.markdown}
      </pre>
      {isPending ? (
        <Space>
          <Popconfirm
            title={t('Approve this exact review?')}
            onConfirm={() => submit('approve')}
            okText={t('Approve')}
            cancelText={t('Cancel')}
          >
            <Button type="primary" loading={busy}>
              {t('Approve')}
            </Button>
          </Popconfirm>
          <Popconfirm
            title={t('Reject this review?')}
            onConfirm={() => submit('reject')}
            okText={t('Reject')}
            cancelText={t('Cancel')}
          >
            <Button danger loading={busy}>
              {t('Reject')}
            </Button>
          </Popconfirm>
        </Space>
      ) : null}
    </Space>
  );
}

export const reviewApprovalTaskType: TaskTypeOptions = {
  key: 'git-review-approval',
  title: tExpr('Git review approvals'),
  collection: 'workflowGitReview',
  action: 'approvals',
  alwaysShow: true,
  useActionParams: (status, workflowKey) => ({
    ...(status === 'completed' || status === 'all' ? { status } : {}),
    ...(workflowKey ? { workflowKey } : {}),
  }),
  Actions: ApprovalActions,
  DetailModal: ApprovalDetailModal,
  Item: ApprovalItem,
  Detail: ApprovalDetailView,
  getPopupRecord: async (api, { params }) => api.resource('workflowGitReview').approval?.(params),
};
