/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Input,
  Radio,
  Segmented,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { CheckOutlined, CloseOutlined, EyeOutlined, ReloadOutlined } from '@ant-design/icons';
import { useApiClient as useAPIClient, useRequest } from '../hooks/useApiRequest';
import { useT } from '../skill-hub/locale';

const { Text, Paragraph } = Typography;

type ApprovalRow = {
  id: number;
  runId: number;
  toolCallId: string;
  toolName: string;
  actionType?: string | null;
  proposedInput?: Record<string, unknown> | null;
  editedInput?: Record<string, unknown> | null;
  reason?: string | null;
  decisionNote?: string | null;
  status: string;
  assignedToId?: number | null;
  requestedAt?: string | null;
  decidedAt?: string | null;
  expiresAt?: string | null;
  createdAt?: string | null;
};

type HumanReviewRunRow = {
  id: number;
  goal?: string | null;
  status: string;
  autonomyLevel?: string | null;
  leaderUsername?: string | null;
  verifierUsername?: string | null;
  verifierVerdict?: string | null;
  verifierEvidence?: Record<string, unknown> | null;
  approvedById?: number | null;
  escalationReason?: string | null;
  rejectionReason?: string | null;
  finalAnswer?: string | null;
  createdAt?: string | null;
};

const formatDate = (value?: string | null) => (value ? new Date(value).toLocaleString() : '-');

const isExpired = (row: ApprovalRow) =>
  row.status === 'pending' && Boolean(row.expiresAt) && new Date(String(row.expiresAt)).getTime() <= Date.now();

function hasPassingVerification(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.verdict !== 'pass' || !Array.isArray(rec.checks) || rec.checks.length === 0) return false;
  return rec.checks.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const check = item as Record<string, unknown>;
    return check.status === 'pass' && Array.isArray(check.evidenceArtifactIds) && check.evidenceArtifactIds.length > 0;
  });
}

function errorMessage(error: unknown, fallback: string) {
  const response = error as { response?: { data?: { errors?: { message?: string }[] } } };
  return response?.response?.data?.errors?.[0]?.message || (error as Error)?.message || fallback;
}

function statusTag(t: (key: string) => string, status: string, run?: HumanReviewRunRow) {
  if (status === 'pending' || status === 'waiting_human') return <Tag color="gold">{t('Pending')}</Tag>;
  if (status === 'approved' || (status === 'succeeded' && run?.approvedById != null)) {
    return <Tag color="green">{t('Approved')}</Tag>;
  }
  if (status === 'rejected' || (status === 'failed' && Boolean(run?.rejectionReason))) {
    return <Tag color="red">{t('Rejected')}</Tag>;
  }
  if (status === 'expired') return <Tag>{t('Expired')}</Tag>;
  return <Tag>{status}</Tag>;
}

export const ApprovalsTab: React.FC = () => {
  const api = useAPIClient();
  const t = useT();
  const [category, setCategory] = React.useState<'action' | 'human'>('action');
  const [scope, setScope] = React.useState<'pending' | 'all'>('pending');
  const [page, setPage] = React.useState(1);
  const [reviewing, setReviewing] = React.useState<ApprovalRow | null>(null);
  const [reviewingRun, setReviewingRun] = React.useState<HumanReviewRunRow | null>(null);
  const [note, setNote] = React.useState('');
  const [editedInputText, setEditedInputText] = React.useState('');
  const [deciding, setDeciding] = React.useState<'approve' | 'reject' | 'accept' | 'retry' | null>(null);

  const approvalParams = React.useMemo(
    () => ({
      sort: ['-createdAt'],
      page,
      pageSize: 20,
      filter:
        scope === 'pending'
          ? {
              status: 'pending',
              $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date().toISOString() } }],
            }
          : {},
    }),
    [scope, page],
  );

  const humanReviewParams = React.useMemo(
    () => ({
      sort: ['-createdAt'],
      page,
      pageSize: 20,
      filter:
        scope === 'pending'
          ? { status: 'waiting_human', runtimeVersion: 'control-plane-v2' }
          : {
              runtimeVersion: 'control-plane-v2',
              $or: [
                { status: 'waiting_human' },
                { approvedById: { $notEmpty: true } },
                { rejectionReason: { $notEmpty: true } },
                { escalationReason: { $notEmpty: true } },
              ],
            },
    }),
    [scope, page],
  );

  const {
    data: approvalData,
    loading: approvalLoading,
    refresh: refreshApprovals,
  } = useRequest<{ data?: ApprovalRow[]; meta?: { count?: number } }>(
    {
      url: 'agentLoopApprovals:list',
      params: approvalParams,
    },
    { refreshDeps: [approvalParams] },
  );

  const {
    data: humanData,
    loading: humanLoading,
    refresh: refreshHumanReviews,
  } = useRequest<{ data?: HumanReviewRunRow[]; meta?: { count?: number } }>(
    {
      url: 'agentLoops:list',
      params: humanReviewParams,
    },
    { refreshDeps: [humanReviewParams] },
  );

  const rows = React.useMemo(() => {
    const raw = approvalData?.data;
    return Array.isArray(raw) ? raw : [];
  }, [approvalData]);
  const total = approvalData?.meta?.count || 0;

  const humanRows = React.useMemo(() => {
    const raw = humanData?.data;
    return Array.isArray(raw) ? raw : [];
  }, [humanData]);
  const humanTotal = humanData?.meta?.count || 0;

  const openReview = (row: ApprovalRow) => {
    setReviewing(row);
    setNote('');
    setEditedInputText(JSON.stringify(row.proposedInput || {}, null, 2));
  };

  const closeReview = () => {
    setReviewing(null);
    setDeciding(null);
  };

  const openRunReview = (row: HumanReviewRunRow) => {
    setReviewingRun(row);
    setNote('');
  };

  const closeRunReview = () => {
    setReviewingRun(null);
    setDeciding(null);
  };

  const decide = async (decision: 'approve' | 'reject') => {
    if (!reviewing) return;
    let editedInput: unknown;
    if (decision === 'approve' && editedInputText.trim()) {
      try {
        editedInput = JSON.parse(editedInputText);
      } catch (error) {
        message.error(t('Edited input JSON is invalid: {{message}}', { message: (error as Error).message }));
        return;
      }
    }
    setDeciding(decision);
    try {
      await api.request({
        url: 'agentLoopApprovals:decide',
        method: 'post',
        params: { filterByTk: reviewing.id },
        data: {
          decision,
          note: note.trim(),
          ...(editedInput !== undefined ? { editedInput } : {}),
        },
      });
      message.success(t('Approval recorded'));
      closeReview();
      refreshApprovals();
    } catch (error) {
      message.error(t('Decision failed: {{message}}', { message: errorMessage(error, t('unknown error')) }));
      setDeciding(null);
    }
  };

  const decideHumanRun = async (decision: 'accept' | 'retry' | 'reject') => {
    if (!reviewingRun) return;
    setDeciding(decision);
    try {
      const action = decision === 'accept' ? 'acceptResult' : decision === 'retry' ? 'retry' : 'rejectResult';
      await api.request({
        url: `agentLoops:${action}`,
        method: 'post',
        params: { filterByTk: reviewingRun.id },
        data: {
          runId: reviewingRun.id,
          ...(note.trim() ? { reason: note.trim(), note: note.trim() } : {}),
        },
      });
      message.success(t('Decision submitted'));
      closeRunReview();
      refreshHumanReviews();
    } catch (error) {
      message.error(t('Decision failed: {{message}}', { message: errorMessage(error, t('unknown error')) }));
      setDeciding(null);
    }
  };

  const columns = [
    {
      title: t('Run'),
      dataIndex: 'runId',
      key: 'runId',
      width: 80,
      render: (runId: number) => <Text>#{String(runId)}</Text>,
    },
    {
      title: t('Tool'),
      dataIndex: 'toolName',
      key: 'toolName',
      width: 180,
      render: (toolName: string) => <Text code>{toolName}</Text>,
    },
    {
      title: t('Type'),
      dataIndex: 'actionType',
      key: 'actionType',
      width: 120,
      render: (actionType?: string | null) =>
        actionType === 'escalation' ? <Tag color="orange">{t('Escalation')}</Tag> : <Tag>{t('Tool call')}</Tag>,
    },
    {
      title: t('Reason'),
      dataIndex: 'reason',
      key: 'reason',
      ellipsis: true,
    },
    {
      title: t('Requested'),
      dataIndex: 'requestedAt',
      key: 'requestedAt',
      width: 170,
      render: (value?: string | null) => formatDate(value),
    },
    {
      title: t('Expires'),
      dataIndex: 'expiresAt',
      key: 'expiresAt',
      width: 170,
      render: (value: string | null | undefined, record: ApprovalRow) =>
        isExpired(record) ? <Text type="danger">{formatDate(value)}</Text> : formatDate(value),
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (status: string, record: ApprovalRow) =>
        isExpired(record) ? statusTag(t, 'expired') : statusTag(t, status),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 110,
      render: (_: unknown, record: ApprovalRow) =>
        record.status === 'pending' && !isExpired(record) ? (
          <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => openReview(record)}>
            {t('Review')}
          </Button>
        ) : null,
    },
  ];

  const humanColumns = [
    {
      title: t('Run'),
      dataIndex: 'id',
      key: 'id',
      width: 80,
      render: (id: number) => <Text>#{String(id)}</Text>,
    },
    {
      title: t('Autonomy level'),
      dataIndex: 'autonomyLevel',
      key: 'autonomyLevel',
      width: 130,
      render: (level?: string | null) => <Tag color="blue">{level || 'L1'}</Tag>,
    },
    {
      title: t('Verifier verdict'),
      dataIndex: 'verifierVerdict',
      key: 'verifierVerdict',
      width: 140,
      render: (verdict?: string | null) =>
        verdict ? <Tag color={verdict === 'pass' ? 'green' : 'orange'}>{verdict}</Tag> : '-',
    },
    {
      title: t('Goal'),
      dataIndex: 'goal',
      key: 'goal',
      ellipsis: true,
    },
    {
      title: t('Reason'),
      dataIndex: 'escalationReason',
      key: 'escalationReason',
      ellipsis: true,
      render: (reason?: string | null) => reason || '-',
    },
    {
      title: t('Requested'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 170,
      render: (value?: string | null) => formatDate(value),
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (status: string, record: HumanReviewRunRow) => statusTag(t, status, record),
    },
    {
      title: t('Actions'),
      key: 'actions',
      width: 110,
      render: (_: unknown, record: HumanReviewRunRow) =>
        record.status === 'waiting_human' ? (
          <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => openRunReview(record)}>
            {t('Review')}
          </Button>
        ) : null,
    },
  ];

  const reviewExpired = reviewing ? isExpired(reviewing) : false;
  const canAcceptRun = Boolean(reviewingRun && hasPassingVerification(reviewingRun.verifierEvidence));

  return (
    <div>
      <Card bordered={false}>
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            message={t('Pending approvals and human reviews are also delivered to assignees in Task Center.')}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <Space size={12} wrap>
              <Segmented
                value={category}
                options={[
                  { label: t('Action approvals'), value: 'action' },
                  { label: t('Human reviews'), value: 'human' },
                ]}
                onChange={(next) => {
                  setCategory(next as 'action' | 'human');
                  setPage(1);
                }}
              />
              <Text type="secondary">
                {category === 'action'
                  ? t('Tool calls and escalations that need a human decision before the run continues.')
                  : t('Runs waiting for human sign-off or escalation review.')}
              </Text>
            </Space>
            <Radio.Group
              value={scope}
              onChange={(event) => {
                setScope(event.target.value);
                setPage(1);
              }}
            >
              <Radio.Button value="pending">{t('Pending')}</Radio.Button>
              <Radio.Button value="all">{t('All')}</Radio.Button>
            </Radio.Group>
          </div>
          {category === 'action' ? (
            <Table
              rowKey="id"
              loading={approvalLoading}
              dataSource={rows}
              columns={columns}
              scroll={{ x: 'max-content' }}
              pagination={{
                current: page,
                pageSize: 20,
                total,
                onChange: (next) => setPage(next),
                showSizeChanger: false,
              }}
            />
          ) : (
            <Table
              rowKey="id"
              loading={humanLoading}
              dataSource={humanRows}
              columns={humanColumns}
              scroll={{ x: 'max-content' }}
              pagination={{
                current: page,
                pageSize: 20,
                total: humanTotal,
                onChange: (next) => setPage(next),
                showSizeChanger: false,
              }}
            />
          )}
        </Space>
      </Card>

      <Drawer
        title={t('Review approval')}
        width={620}
        open={Boolean(reviewing)}
        onClose={closeReview}
        footer={
          reviewing && reviewing.status === 'pending' ? (
            <Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                danger
                icon={<CloseOutlined />}
                loading={deciding === 'reject'}
                disabled={reviewExpired}
                onClick={() => decide('reject')}
              >
                {t('Reject')}
              </Button>
              <Button
                type="primary"
                icon={<CheckOutlined />}
                loading={deciding === 'approve'}
                disabled={reviewExpired}
                onClick={() => decide('approve')}
              >
                {t('Approve')}
              </Button>
            </Space>
          ) : null
        }
      >
        {reviewing && (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label={t('Run')}>#{String(reviewing.runId)}</Descriptions.Item>
              <Descriptions.Item label={t('Tool')}>
                <Text code>{reviewing.toolName}</Text>
              </Descriptions.Item>
              <Descriptions.Item label={t('Type')}>
                {reviewing.actionType === 'escalation' ? (
                  <Tag color="orange">{t('Escalation')}</Tag>
                ) : (
                  <Tag>{t('Tool call')}</Tag>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('Requested')}>{formatDate(reviewing.requestedAt)}</Descriptions.Item>
              <Descriptions.Item label={t('Expires')}>
                {reviewExpired ? (
                  <Text type="danger">{formatDate(reviewing.expiresAt)}</Text>
                ) : (
                  formatDate(reviewing.expiresAt)
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('Status')}>{statusTag(t, reviewing.status)}</Descriptions.Item>
            </Descriptions>

            {reviewing.reason && <Paragraph style={{ marginBottom: 0 }}>{reviewing.reason}</Paragraph>}
            {reviewExpired && (
              <Text type="danger">
                {t('The approval window has expired. Retry the run to request approval again.')}
              </Text>
            )}

            <div>
              <Text strong>{t('Proposed input')}</Text>
              <Input.TextArea
                aria-label={t('Proposed input')}
                rows={6}
                readOnly
                value={JSON.stringify(reviewing.proposedInput || {}, null, 2)}
                spellCheck={false}
                style={{ marginTop: 8 }}
              />
            </div>

            {reviewing.status === 'pending' && (
              <>
                <div>
                  <Text strong>{t('Edited input (optional)')}</Text>
                  <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
                    {t('Approving sends this input to the tool instead of the proposed one.')}
                  </Text>
                  <Input.TextArea
                    aria-label={t('Edited input (optional)')}
                    rows={6}
                    spellCheck={false}
                    value={editedInputText}
                    onChange={(event) => setEditedInputText(event.target.value)}
                  />
                </div>
                <div>
                  <Text strong>{t('Decision note')}</Text>
                  <Input.TextArea
                    aria-label={t('Decision note')}
                    rows={2}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    style={{ marginTop: 8 }}
                  />
                </div>
              </>
            )}

            {reviewing.status !== 'pending' && reviewing.decisionNote && (
              <div>
                <Text strong>{t('Decision note')}</Text>
                <Paragraph style={{ marginBottom: 0, marginTop: 8 }}>{reviewing.decisionNote}</Paragraph>
              </div>
            )}
          </Space>
        )}
      </Drawer>

      <Drawer
        title={t('Human review')}
        width={620}
        open={Boolean(reviewingRun)}
        onClose={closeRunReview}
        footer={
          reviewingRun && reviewingRun.status === 'waiting_human' ? (
            <Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                danger
                icon={<CloseOutlined />}
                loading={deciding === 'reject'}
                disabled={deciding !== null}
                onClick={() => decideHumanRun('reject')}
              >
                {t('Reject')}
              </Button>
              <Button
                icon={<ReloadOutlined />}
                loading={deciding === 'retry'}
                disabled={deciding !== null}
                onClick={() => decideHumanRun('retry')}
              >
                {t('Retry run')}
              </Button>
              <Button
                type="primary"
                icon={<CheckOutlined />}
                loading={deciding === 'accept'}
                disabled={!canAcceptRun || deciding !== null}
                onClick={() => decideHumanRun('accept')}
              >
                {t('Accept result')}
              </Button>
            </Space>
          ) : null
        }
      >
        {reviewingRun && (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label={t('Run')}>#{String(reviewingRun.id)}</Descriptions.Item>
              <Descriptions.Item label={t('Autonomy level')}>
                <Tag color="blue">{reviewingRun.autonomyLevel || 'L1'}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('Verifier verdict')}>
                {reviewingRun.verifierVerdict ? (
                  <Tag color={reviewingRun.verifierVerdict === 'pass' ? 'green' : 'orange'}>
                    {reviewingRun.verifierVerdict}
                  </Tag>
                ) : (
                  '-'
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('Status')}>
                {statusTag(t, reviewingRun.status, reviewingRun)}
              </Descriptions.Item>
            </Descriptions>

            {reviewingRun.goal && (
              <div>
                <Text strong>{t('Goal')}</Text>
                <Paragraph style={{ whiteSpace: 'pre-wrap', marginTop: 6, marginBottom: 0 }}>
                  {reviewingRun.goal}
                </Paragraph>
              </div>
            )}

            {reviewingRun.escalationReason && <Alert type="warning" message={reviewingRun.escalationReason} />}
            {!canAcceptRun && reviewingRun.status === 'waiting_human' && (
              <Alert
                type="info"
                message={t('Accept result requires a passing verifier verdict. You can retry or reject this run.')}
              />
            )}

            {reviewingRun.finalAnswer && (
              <div>
                <Text strong>{t('Reported output')}</Text>
                <Input.TextArea
                  aria-label={t('Reported output')}
                  rows={8}
                  readOnly
                  value={reviewingRun.finalAnswer}
                  spellCheck={false}
                  style={{ marginTop: 8 }}
                />
              </div>
            )}

            {reviewingRun.status === 'waiting_human' && (
              <div>
                <Text strong>{t('Decision note')}</Text>
                <Input.TextArea
                  aria-label={t('Decision note')}
                  rows={2}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  style={{ marginTop: 8 }}
                />
              </div>
            )}
          </Space>
        )}
      </Drawer>
    </div>
  );
};
