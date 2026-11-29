// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useState } from 'react';
import { BranchesOutlined, CloudUploadOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  useAPIClient,
  useActionContext,
  useApp,
  useCollectionRecordData,
  useListBlockContext,
  type APIClient,
} from '@nocobase/client';
import { Instruction, usePopupRecordContext, useTasksCountsContext } from '@nocobase/plugin-workflow/client';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Typography,
  message,
} from 'antd';
import { useNavigate } from 'react-router-dom';
import { NAMESPACE, tExpr } from '../client-v2/locale';
import {
  GIT_SUBTREE_APPROVAL_TASK_TYPE,
  GIT_SUBTREE_PREPARE_INSTRUCTION,
  GIT_SUBTREE_PUBLISH_INSTRUCTION,
  type SubtreeApprovalDetail,
} from '../client-v2/subtree-workflow';

type ApprovalDecision = 'approve' | 'reject' | null;

interface SubtreeApprovalRecord {
  id?: string | number;
  title?: string;
  pending?: boolean;
  decision?: ApprovalDecision;
  status?: number;
  executionId?: string | number;
  runId?: string | number;
}

export interface V1TaskTypeOptions {
  key: string;
  title: string;
  collection: string;
  action?: string;
  useActionParams: (status: string, workflowKey?: string) => Record<string, unknown>;
  Actions?: React.ComponentType<{ onlyIcon?: boolean }>;
  Item: React.ComponentType;
  Detail: React.ComponentType;
  getPopupRecord?: (apiClient: APIClient, context: { params: Record<string, unknown> }) => Promise<unknown>;
  alwaysShow?: boolean;
}

export interface WorkflowClientV1Like {
  registerInstruction?: (type: string, instruction: Instruction | { new (): Instruction }) => void;
  registerTaskType?: (key: string, option: V1TaskTypeOptions) => void;
}

function useV1T() {
  const app = useApp();
  return useCallback((key: string) => app.i18n.t(key, { ns: [NAMESPACE, 'client'] }) as string, [app.i18n]);
}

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
    return <Tag color="processing">{t('Pending approval')}</Tag>;
  }
  return null;
}

const ManagedSubtreeNodeFieldsetV1: React.FC = () => {
  const t = useV1T();
  return (
    <Alert
      type="info"
      showIcon
      message={t(
        'This node is managed by Git Manager to execute queued subtree splits on workflow workers. No manual configuration is required.',
      )}
    />
  );
};

export class GitSubtreePrepareInstructionV1 extends Instruction {
  type = GIT_SUBTREE_PREPARE_INSTRUCTION;
  title = tExpr('Prepare Git subtree split');
  description = tExpr('Fetch source/target refs, compute split or merge commit, and pin temporary ref.');
  group = 'extended';
  icon = (<BranchesOutlined />);
  FieldsetLoader = async () => ({ default: ManagedSubtreeNodeFieldsetV1 });

  useVariables({ key, title }: { key: string; title: string }) {
    return {
      value: key,
      label: title,
      children: [
        { value: 'runId', label: tExpr('Run ID') },
        { value: 'repositoryName', label: tExpr('Repository') },
        { value: 'sourceBranch', label: tExpr('Source branch') },
        { value: 'targetBranch', label: tExpr('Target branch') },
        { value: 'policy', label: tExpr('Policy') },
        { value: 'relationship', label: tExpr('Relationship') },
        { value: 'sourceSha', label: tExpr('Source SHA') },
        { value: 'splitSha', label: tExpr('Split SHA') },
        { value: 'targetBeforeSha', label: tExpr('Target before') },
        { value: 'candidateAfterSha', label: tExpr('Candidate target SHA') },
        { value: 'approvalRequired', label: tExpr('Approval required') },
        { value: 'approverIds', label: tExpr('Approvers') },
        { value: 'taskTitle', label: tExpr('Task title') },
      ],
    };
  }
}

export class GitSubtreePublishInstructionV1 extends Instruction {
  type = GIT_SUBTREE_PUBLISH_INSTRUCTION;
  title = tExpr('Publish Git subtree target');
  description = tExpr('Verify remote target CAS and push or update the target branch.');
  group = 'extended';
  icon = (<CloudUploadOutlined />);
  FieldsetLoader = async () => ({ default: ManagedSubtreeNodeFieldsetV1 });
}

function useSubtreeApprovalActionParams(status: string, workflowKey?: string): Record<string, unknown> {
  return {
    ...(status === 'completed' || status === 'all' ? { status } : {}),
    ...(workflowKey ? { workflowKey } : {}),
  };
}

function SubtreeApprovalActionsV1({ onlyIcon }: { onlyIcon?: boolean }) {
  const t = useV1T();
  const listContext = useListBlockContext() as { service?: { refresh?: () => void; loading?: boolean } } | undefined;
  const { reload } = useTasksCountsContext();
  const handleRefresh = useCallback(() => {
    listContext?.service?.refresh?.();
    reload();
  }, [listContext?.service, reload]);

  return (
    <Button
      icon={<ReloadOutlined aria-hidden="true" />}
      loading={Boolean(listContext?.service?.loading)}
      onClick={handleRefresh}
      aria-label={t('Refresh')}
    >
      {onlyIcon ? null : t('Refresh')}
    </Button>
  );
}

function SubtreeApprovalItemV1() {
  const record = useCollectionRecordData() as SubtreeApprovalRecord | undefined;
  const navigate = useNavigate();
  const { setRecord } = usePopupRecordContext();
  const t = useV1T();

  const openApproval = useCallback(() => {
    if (record?.id == null) return;
    setRecord(record);
    navigate(`./${encodeURIComponent(String(record.id))}`);
  }, [navigate, record, setRecord]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        openApproval();
      } else if (event.key === ' ') {
        event.preventDefault();
      }
    },
    [openApproval],
  );

  const handleKeyUp = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === ' ') {
        event.preventDefault();
        openApproval();
      }
    },
    [openApproval],
  );

  const title = String(record?.title ?? t('Subtree approval'));
  return (
    <Card
      size="small"
      hoverable
      role="button"
      tabIndex={0}
      aria-label={title}
      title={title}
      extra={renderStatusTag(record, t)}
      onClick={openApproval}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
    />
  );
}

function SubtreeApprovalDetailModalV1() {
  const apiClient = useAPIClient();
  const t = useV1T();
  const record = useCollectionRecordData() as SubtreeApprovalRecord | undefined;
  const { visible, setVisible, openMode } = useActionContext();
  const listContext = useListBlockContext() as { service?: { refresh?: () => void } } | undefined;
  const { reload: reloadCounts } = useTasksCountsContext();
  const [detail, setDetail] = useState<SubtreeApprovalDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (record?.id == null) {
      setDetail(null);
      setLoading(false);
      return;
    }
    const loadDetail = async () => {
      setDetail(null);
      setLoading(true);
      try {
        const response = await apiClient.request({
          url: 'gitManager:subtreeApproval',
          params: { filterByTk: record.id },
        });
        const payload = (response.data?.data ?? response.data) as SubtreeApprovalDetail | undefined;
        if (!cancelled) setDetail(payload ?? null);
      } catch {
        if (!cancelled) message.error(t('Subtree approval task is unavailable'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadDetail();
    return () => {
      cancelled = true;
    };
  }, [apiClient, record?.id, t]);

  const submitDecision = async (decision: 'approve' | 'reject') => {
    if (!detail) return;
    setBusy(true);
    try {
      await apiClient.request({
        url: 'workflowManualTasks:submit',
        method: 'post',
        params: { filterByTk: detail.id },
        data: {
          result: {
            subtree: { candidateAfterSha: detail.candidateAfterSha },
            _: decision,
          },
        },
      });
      setDetail((prev) => (prev ? { ...prev, pending: false, decision } : prev));
      setVisible(false);
      listContext?.service?.refresh?.();
      reloadCounts();
      message.success(t(decision === 'approve' ? 'Subtree sync approved' : 'Subtree sync rejected'));
    } catch {
      message.error(t('Could not submit the decision'));
    } finally {
      setBusy(false);
    }
  };

  const title = String(detail?.title ?? record?.title ?? t('Subtree approval'));
  const isPending = detail?.pending !== false;
  const content = loading ? (
    <Spin spinning>
      <div style={{ minHeight: 120 }} />
    </Spin>
  ) : !detail ? (
    <Alert type="info" message={t('Subtree approval task is unavailable')} />
  ) : (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {detail.policy === 'replace' && (
        <Alert type="warning" showIcon message={t('Replace target may discard target-only commits')} />
      )}
      <Descriptions bordered size="small" column={1}>
        <Descriptions.Item label={t('Status')}>{renderStatusTag(detail, t)}</Descriptions.Item>
        <Descriptions.Item label={t('Repository')}>{detail.repositoryName}</Descriptions.Item>
        <Descriptions.Item label={t('Name')}>{detail.configName}</Descriptions.Item>
        <Descriptions.Item label={t('Source')}>
          <Typography.Text code>{detail.sourceBranch}</Typography.Text>: {detail.sourcePrefixes.join(', ')}
        </Descriptions.Item>
        <Descriptions.Item label={t('Target branch')}>
          <Typography.Text code>{detail.targetBranch}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label={t('Policy')}>
          <Tag color={detail.policy === 'replace' ? 'red' : detail.policy === 'merge' ? 'blue' : 'green'}>
            {detail.policy}
          </Tag>
          <Tag>{detail.push ? t('Push after run') : t('Local branch only')}</Tag>
        </Descriptions.Item>
        <Descriptions.Item label={t('Target before')}>
          <Typography.Text code>{detail.targetBeforeSha || t('Target branch does not exist')}</Typography.Text>
        </Descriptions.Item>
        <Descriptions.Item label={t('Candidate target SHA')}>
          <Typography.Text code>{detail.candidateAfterSha}</Typography.Text>
        </Descriptions.Item>
      </Descriptions>
      {isPending ? (
        <Space>
          <Popconfirm
            title={t('Approve and publish this subtree synchronization?')}
            onConfirm={() => submitDecision('approve')}
            okText={t('Approve')}
            cancelText={t('Cancel')}
          >
            <Button type="primary" loading={busy}>
              {t('Approve')}
            </Button>
          </Popconfirm>
          <Popconfirm
            title={t('Reject this subtree synchronization?')}
            onConfirm={() => submitDecision('reject')}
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

  if (openMode === 'drawer') {
    return (
      <Drawer open={Boolean(visible)} onClose={() => setVisible(false)} title={title} width="100%" destroyOnClose>
        {content}
      </Drawer>
    );
  }

  return (
    <Modal
      open={Boolean(visible)}
      onCancel={() => setVisible(false)}
      title={title}
      footer={null}
      width={760}
      destroyOnClose
    >
      {content}
    </Modal>
  );
}

export const subtreeApprovalTaskTypeV1: V1TaskTypeOptions = {
  key: GIT_SUBTREE_APPROVAL_TASK_TYPE,
  title: tExpr('Git subtree approvals'),
  collection: 'gitManager',
  action: 'subtreeApprovals',
  alwaysShow: true,
  useActionParams: useSubtreeApprovalActionParams,
  Actions: SubtreeApprovalActionsV1,
  Item: SubtreeApprovalItemV1,
  Detail: SubtreeApprovalDetailModalV1,
  getPopupRecord: (apiClient, { params }) => apiClient.request({ url: 'gitManager:subtreeApproval', params }),
};

export function registerSubtreeWorkflowClientV1(workflow?: WorkflowClientV1Like | null): void {
  if (!workflow) return;
  workflow.registerInstruction?.(GIT_SUBTREE_PREPARE_INSTRUCTION, GitSubtreePrepareInstructionV1);
  workflow.registerInstruction?.(GIT_SUBTREE_PUBLISH_INSTRUCTION, GitSubtreePublishInstructionV1);
  workflow.registerTaskType?.(GIT_SUBTREE_APPROVAL_TASK_TYPE, subtreeApprovalTaskTypeV1);
}
