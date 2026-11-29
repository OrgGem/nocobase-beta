// SPDX-License-Identifier: Apache-2.0

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { BranchesOutlined, CloudUploadOutlined, ReloadOutlined } from '@ant-design/icons';
import { useApp } from '@nocobase/client-v2';
import {
  defaultFieldNames,
  Instruction,
  useWorkflowTaskRecord,
  type TaskTypeOptions,
  type UseVariableOptions,
  type VariableOption,
  type WorkflowTaskActionsProps,
  type WorkflowTaskDetailModalProps,
} from '@nocobase/plugin-workflow/client-v2';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Typography,
  message,
  theme,
} from 'antd';
import { NAMESPACE, tExpr, useT } from './locale';

export const GIT_SUBTREE_PREPARE_INSTRUCTION = 'git-subtree-prepare';
export const GIT_SUBTREE_PUBLISH_INSTRUCTION = 'git-subtree-publish';
export const GIT_SUBTREE_APPROVAL_TASK_TYPE = 'git-subtree-approval';

export const subtreeRunClientCollection = {
  name: 'gitSubtreeRuns',
  title: `{{t("Git Subtree Runs", { ns: "${NAMESPACE}" })}}`,
  hidden: true,
  filterTargetKey: 'id',
  titleField: 'id',
  fields: [
    {
      name: 'id',
      type: 'integer',
      primaryKey: true,
      interface: 'id',
      uiSchema: { type: 'number', title: '{{t("ID")}}', 'x-component': 'InputNumber' },
    },
    ...[
      ['configId', 'Config ID', 'integer'],
      ['policy', 'Policy', 'string'],
      ['executionMode', 'Execution mode', 'string'],
      ['workflowKey', 'Workflow key', 'string'],
      ['status', 'Status', 'string'],
    ].map(([name, title, type]) => ({
      name,
      type,
      interface: type === 'string' ? 'input' : 'integer',
      uiSchema: {
        type: type === 'string' ? 'string' : 'number',
        title: `{{t("${title}", { ns: "${NAMESPACE}" })}}`,
        'x-component': type === 'string' ? 'Input' : 'InputNumber',
      },
    })),
  ],
};

export const subtreeApprovalClientCollection = {
  name: 'gitManager',
  title: `{{t("Git subtree approvals", { ns: "${NAMESPACE}" })}}`,
  hidden: true,
  filterTargetKey: 'id',
  titleField: 'title',
  fields: [
    {
      name: 'id',
      type: 'integer',
      primaryKey: true,
      interface: 'id',
      uiSchema: { type: 'number', title: '{{t("ID")}}', 'x-component': 'InputNumber' },
    },
    {
      name: 'title',
      type: 'string',
      interface: 'input',
      uiSchema: { type: 'string', title: `{{t("Subtree approval", { ns: "${NAMESPACE}" })}}`, 'x-component': 'Input' },
    },
    {
      name: 'executionId',
      type: 'bigInt',
      interface: 'integer',
      uiSchema: { type: 'number', title: '{{t("Execution ID")}}', 'x-component': 'InputNumber' },
    },
    {
      name: 'runId',
      type: 'integer',
      interface: 'integer',
      uiSchema: { type: 'number', title: '{{t("Run ID")}}', 'x-component': 'InputNumber' },
    },
  ],
};

function makeVarNode(
  fieldNames: NonNullable<UseVariableOptions['fieldNames']>,
  value: string,
  label: string,
): VariableOption {
  return {
    [fieldNames.value ?? defaultFieldNames.value]: value,
    [fieldNames.label ?? defaultFieldNames.label]: label,
  };
}

const ManagedSubtreeNodeFieldset: React.FC = () => {
  const t = useT();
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

export class GitSubtreePrepareInstructionV2 extends Instruction {
  type = GIT_SUBTREE_PREPARE_INSTRUCTION;
  title = tExpr('Prepare Git subtree split');
  description = tExpr('Fetch source/target refs, compute split or merge commit, and pin temporary ref.');
  group = 'extended';
  icon = (<BranchesOutlined />);
  FieldsetLoader = async () => ({ default: ManagedSubtreeNodeFieldset });

  useVariables(
    { key, title }: { key: string; title: string },
    { fieldNames = defaultFieldNames }: UseVariableOptions = {},
  ): VariableOption {
    const childrenKey = fieldNames.children ?? defaultFieldNames.children;
    return {
      ...makeVarNode(fieldNames, key, title),
      [childrenKey]: [
        makeVarNode(fieldNames, 'runId', tExpr('Run ID')),
        makeVarNode(fieldNames, 'repositoryName', tExpr('Repository')),
        makeVarNode(fieldNames, 'sourceBranch', tExpr('Source branch')),
        makeVarNode(fieldNames, 'targetBranch', tExpr('Target branch')),
        makeVarNode(fieldNames, 'policy', tExpr('Policy')),
        makeVarNode(fieldNames, 'relationship', tExpr('Relationship')),
        makeVarNode(fieldNames, 'sourceSha', tExpr('Source SHA')),
        makeVarNode(fieldNames, 'splitSha', tExpr('Split SHA')),
        makeVarNode(fieldNames, 'targetBeforeSha', tExpr('Target before')),
        makeVarNode(fieldNames, 'candidateAfterSha', tExpr('Candidate target SHA')),
        makeVarNode(fieldNames, 'approvalRequired', tExpr('Approval required')),
        makeVarNode(fieldNames, 'approverIds', tExpr('Approvers')),
        makeVarNode(fieldNames, 'taskTitle', tExpr('Task title')),
      ],
    };
  }
}

export class GitSubtreePublishInstructionV2 extends Instruction {
  type = GIT_SUBTREE_PUBLISH_INSTRUCTION;
  title = tExpr('Publish Git subtree target');
  description = tExpr('Verify remote target CAS and push or update the target branch.');
  group = 'extended';
  icon = (<CloudUploadOutlined />);
  FieldsetLoader = async () => ({ default: ManagedSubtreeNodeFieldset });
}

type ApprovalDecision = 'approve' | 'reject' | null;

export interface SubtreeApprovalDetail {
  id: string | number;
  runId: string | number;
  configId: string | number;
  configName: string;
  repositoryId: string | number;
  repositoryName: string;
  sourceBranch: string;
  sourcePrefixes: string[];
  targetBranch: string;
  policy: 'fastForward' | 'replace' | 'merge';
  push: boolean;
  relationship: string;
  sourceSha: string;
  splitSha: string;
  targetBeforeSha: string | null;
  candidateAfterSha: string;
  runStatus: string;
  title: string;
  pending?: boolean;
  decision?: ApprovalDecision;
  status?: number;
}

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
    return <Tag color="processing">{t('Pending approval')}</Tag>;
  }
  return null;
}

function SubtreeApprovalActions({ onlyIcon, reload }: WorkflowTaskActionsProps) {
  const t = useT();
  const [loading, setLoading] = useState(false);
  const handleRefresh = useCallback(async () => {
    if (!reload) return;
    setLoading(true);
    try {
      await reload();
    } catch {
      message.error(t('Subtree approval task is unavailable'));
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

function SubtreeApprovalItem() {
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
      title={String(record.title ?? t('Subtree approval'))}
      extra={renderStatusTag(statusMeta, t)}
    />
  );
}

function SubtreeApprovalDetailModal(props: WorkflowTaskDetailModalProps) {
  const { children, record, mobile, onClose, title } = props;
  const { token } = theme.useToken();

  return (
    <ApprovalModalCloseContext.Provider value={onClose}>
      <Modal
        open={Boolean(record)}
        title={title}
        footer={null}
        width={760}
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

function SubtreeApprovalDetailView() {
  const app = useApp();
  const t = useT();
  const onCloseModal = useContext(ApprovalModalCloseContext);
  const { record, refresh } = useWorkflowTaskRecord();
  const [detail, setDetail] = useState<SubtreeApprovalDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadDetail = async () => {
      setDetail(null);
      setLoading(true);
      try {
        const response = await app.apiClient.request({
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
  }, [app.apiClient, record.id, t]);

  const submitDecision = async (decision: 'approve' | 'reject') => {
    if (!detail) return;
    setBusy(true);
    try {
      await app.apiClient.request({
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
      await refresh?.();
      onCloseModal?.();
      message.success(t(decision === 'approve' ? 'Subtree sync approved' : 'Subtree sync rejected'));
    } catch {
      message.error(t('Could not submit the decision'));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Spin spinning>
        <div style={{ minHeight: 120 }} />
      </Spin>
    );
  }
  if (!detail) {
    return <Alert type="info" message={t('Subtree approval task is unavailable')} />;
  }

  const isPending = detail.pending !== false;
  return (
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
}

export const subtreeApprovalTaskType: TaskTypeOptions = {
  key: GIT_SUBTREE_APPROVAL_TASK_TYPE,
  title: tExpr('Git subtree approvals'),
  collection: 'gitManager',
  action: 'subtreeApprovals',
  alwaysShow: true,
  useActionParams: (status, workflowKey) => ({
    ...(status === 'completed' || status === 'all' ? { status } : {}),
    ...(workflowKey ? { workflowKey } : {}),
  }),
  Actions: SubtreeApprovalActions,
  DetailModal: SubtreeApprovalDetailModal,
  Item: SubtreeApprovalItem,
  Detail: SubtreeApprovalDetailView,
  getPopupRecord: async (api, { params }) => api.resource('gitManager').subtreeApproval?.(params),
};

export interface WorkflowClientRegistryLike {
  registerInstruction?: (name: string, instruction: unknown) => void;
  registerTaskType?: (name: string, options: TaskTypeOptions) => void;
}

export function registerSubtreeWorkflowClient(workflow?: WorkflowClientRegistryLike | null): void {
  if (!workflow) return;
  workflow.registerInstruction?.(GIT_SUBTREE_PREPARE_INSTRUCTION, GitSubtreePrepareInstructionV2);
  workflow.registerInstruction?.(GIT_SUBTREE_PUBLISH_INSTRUCTION, GitSubtreePublishInstructionV2);
  workflow.registerTaskType?.(GIT_SUBTREE_APPROVAL_TASK_TYPE, subtreeApprovalTaskType);
}
