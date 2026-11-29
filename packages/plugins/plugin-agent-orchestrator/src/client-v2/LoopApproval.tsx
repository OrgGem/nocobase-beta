// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Descriptions, Form, Input, Select, Space, Spin, Tag, Typography, message } from 'antd';
import { useTranslation } from 'react-i18next';
import { useApp } from '@nocobase/client-v2';
import {
  defaultFieldNames,
  Instruction,
  useWorkflowTaskRecord,
  type TaskTypeOptions,
  type UseVariableOptions,
  type VariableOption,
} from '@nocobase/plugin-workflow/client-v2';

const NS = 'plugin-agent-orchestrator';
const expr = (key: string) => `{{t("${key}", { ns: "${NS}" })}}`;

export const loopGateTaskCollection = {
  name: 'agentLoopGateTasks',
  title: expr('Agent loop approval'),
  hidden: true,
  filterTargetKey: 'id',
  titleField: 'title',
  fields: [
    {
      name: 'id',
      type: 'bigInt',
      primaryKey: true,
      interface: 'id',
      uiSchema: { type: 'number', title: '{{t("ID")}}' },
    },
    { name: 'title', type: 'string', interface: 'input', uiSchema: { type: 'string', title: '{{t("Title")}}' } },
    { name: 'status', type: 'integer', interface: 'integer', uiSchema: { type: 'number', title: '{{t("Status")}}' } },
  ],
};

export type LoopGateDetail = {
  id: string | number;
  gateId: number;
  kind: 'action_approval' | 'human_review';
  title: string;
  pending: boolean;
  status: number;
  runId: number;
  goal: string;
  runStatus: string;
  autonomyLevel: string;
  leaderUsername: string;
  verifierUsername: string;
  verifierVerdict: string | null;
  verifierEvidence?: Record<string, unknown>;
  escalationReason: string | null;
  finalAnswer?: string | null;
  canAcceptResult: boolean;
  approvalId: number | null;
  toolName: string | null;
  actionType: string | null;
  proposedInput?: unknown;
  editedInput?: unknown;
  reason: string | null;
  decisionNote: string | null;
  approvalStatus: string | null;
  requestedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
};

export type LoopGateApiClient = {
  request(options: {
    url: string;
    method?: string;
    params?: Record<string, unknown>;
    data?: Record<string, unknown>;
  }): Promise<{ data?: { data?: unknown } }>;
};

type PatternSummary = {
  id: number;
  key: string;
  title: string;
  enabled?: boolean;
};

function formatDate(value?: string | null) {
  return value ? new Date(value).toLocaleString() : '-';
}

function formatJson(value: unknown) {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value ?? '');
  }
}

export function LoopApprovalContent({
  id,
  api,
  onSubmitted,
}: {
  id: string | number;
  api: LoopGateApiClient;
  onSubmitted?: () => unknown;
}) {
  const { t } = useTranslation(NS);
  const [detail, setDetail] = useState<LoopGateDetail>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [editedInputText, setEditedInputText] = useState('');

  useEffect(() => {
    let disposed = false;
    const load = async () => {
      setLoading(true);
      setDetail(undefined);
      try {
        const response = await api.request({ url: 'agentLoopGateTasks:get', params: { filterByTk: id } });
        const loaded = response.data?.data as LoopGateDetail | undefined;
        if (!disposed && loaded) {
          setDetail(loaded);
          setNote(loaded.decisionNote || '');
          setEditedInputText(formatJson(loaded.editedInput ?? loaded.proposedInput ?? {}));
        }
      } catch {
        if (!disposed) message.error(t('Agent loop review task is unavailable'));
      } finally {
        if (!disposed) setLoading(false);
      }
    };
    load();
    return () => {
      disposed = true;
    };
  }, [id, api, t]);

  const submit = async (decision: 'approve' | 'reject' | 'accept' | 'retry') => {
    if (!detail) return;
    let editedInput: unknown;
    if (detail.kind === 'action_approval' && decision === 'approve' && editedInputText.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(editedInputText);
      } catch (error) {
        message.error(t('Edited input JSON is invalid: {{message}}', { message: (error as Error).message }));
        return;
      }
      if (typeof parsed !== 'object' || parsed === null) {
        message.error(t('Edited input must be a JSON object or array.'));
        return;
      }
      if (JSON.stringify(parsed) !== JSON.stringify(detail.proposedInput ?? {})) {
        editedInput = parsed;
      }
    }

    setBusy(decision);
    try {
      await api.request({
        url: 'workflowManualTasks:submit',
        method: 'post',
        params: { filterByTk: id },
        data: {
          result: {
            _: decision,
            gate: {
              ...(note.trim() ? { note: note.trim() } : {}),
              ...(editedInput !== undefined ? { editedInput } : {}),
            },
          },
        },
      });
      setDetail({ ...detail, pending: false });
      await onSubmitted?.();
      message.success(t('Decision submitted'));
    } catch (error) {
      const response = error as { response?: { data?: { errors?: Array<{ message?: string }> } } };
      const text =
        response?.response?.data?.errors?.[0]?.message ||
        (error instanceof Error ? error.message : '') ||
        t('Could not submit the decision');
      message.error(text);
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <Spin />;
  if (!detail) return <Alert type="error" message={t('Agent loop review task is unavailable')} />;

  if (detail.kind === 'action_approval') {
    return (
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label={t('Run')}>#{String(detail.runId)}</Descriptions.Item>
          {detail.goal ? <Descriptions.Item label={t('Goal')}>{detail.goal}</Descriptions.Item> : null}
          <Descriptions.Item label={t('Tool')}>
            <Typography.Text code>{detail.toolName || '-'}</Typography.Text>
          </Descriptions.Item>
          <Descriptions.Item label={t('Type')}>
            {detail.actionType === 'escalation' ? (
              <Tag color="orange">{t('Escalation')}</Tag>
            ) : (
              <Tag>{t('Tool call')}</Tag>
            )}
          </Descriptions.Item>
          <Descriptions.Item label={t('Requested')}>{formatDate(detail.requestedAt)}</Descriptions.Item>
          <Descriptions.Item label={t('Expires')}>
            {detail.expired ? (
              <Typography.Text type="danger">{formatDate(detail.expiresAt)}</Typography.Text>
            ) : (
              formatDate(detail.expiresAt)
            )}
          </Descriptions.Item>
        </Descriptions>

        {detail.reason && <Alert type="info" message={detail.reason} />}
        {detail.expired && (
          <Alert
            type="warning"
            message={t('The approval window has expired. Retry the run to request approval again.')}
          />
        )}

        <div>
          <Typography.Text strong>{t('Proposed input')}</Typography.Text>
          <Input.TextArea
            aria-label={t('Proposed input')}
            rows={5}
            readOnly
            spellCheck={false}
            value={formatJson(detail.proposedInput ?? {})}
            style={{ marginTop: 8 }}
          />
        </div>

        {detail.pending && !detail.expired ? (
          <>
            <div>
              <Typography.Text strong>{t('Edited input (optional)')}</Typography.Text>
              <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
                {t('Approving sends this input to the tool instead of the proposed one.')}
              </Typography.Text>
              <Input.TextArea
                aria-label={t('Edited input (optional)')}
                rows={5}
                spellCheck={false}
                value={editedInputText}
                onChange={(event) => setEditedInputText(event.target.value)}
              />
            </div>
            <div>
              <Typography.Text strong>{t('Decision note')}</Typography.Text>
              <Input.TextArea
                aria-label={t('Decision note')}
                rows={2}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                style={{ marginTop: 8 }}
              />
            </div>
            <Space>
              <Button
                type="primary"
                loading={busy === 'approve'}
                disabled={busy !== null}
                onClick={() => submit('approve')}
              >
                {t('Approve')}
              </Button>
              <Button danger loading={busy === 'reject'} disabled={busy !== null} onClick={() => submit('reject')}>
                {t('Reject')}
              </Button>
            </Space>
          </>
        ) : (
          <Alert type="info" message={t('Decision submitted')} />
        )}
      </Space>
    );
  }

  const verdictSummary = typeof detail.verifierEvidence?.summary === 'string' ? detail.verifierEvidence.summary : null;

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Descriptions column={1} size="small" bordered>
        <Descriptions.Item label={t('Run')}>#{String(detail.runId)}</Descriptions.Item>
        <Descriptions.Item label={t('Autonomy level')}>
          <Tag color="blue">{detail.autonomyLevel}</Tag>
        </Descriptions.Item>
        {detail.leaderUsername ? (
          <Descriptions.Item label={t('Leader')}>{detail.leaderUsername}</Descriptions.Item>
        ) : null}
        {detail.verifierUsername ? (
          <Descriptions.Item label={t('Verifier')}>{detail.verifierUsername}</Descriptions.Item>
        ) : null}
        {detail.verifierVerdict ? (
          <Descriptions.Item label={t('Verifier verdict')}>
            <Tag color={detail.verifierVerdict === 'pass' ? 'green' : 'orange'}>{detail.verifierVerdict}</Tag>
          </Descriptions.Item>
        ) : null}
      </Descriptions>

      {detail.goal ? (
        <div>
          <Typography.Text strong>{t('Goal')}</Typography.Text>
          <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginTop: 6, marginBottom: 0 }}>
            {detail.goal}
          </Typography.Paragraph>
        </div>
      ) : null}

      {detail.escalationReason ? (
        <Alert type="warning" showIcon message={t('Escalation')} description={detail.escalationReason} />
      ) : null}
      {verdictSummary ? <Alert type="info" message={verdictSummary} /> : null}

      {detail.finalAnswer && (
        <div>
          <Typography.Text strong>{t('Reported output')}</Typography.Text>
          <pre
            aria-label={t('Reported output')}
            style={{
              maxHeight: '40vh',
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              marginTop: 8,
            }}
          >
            {detail.finalAnswer}
          </pre>
        </div>
      )}

      {detail.pending ? (
        <>
          {!detail.canAcceptResult && (
            <Alert
              type="info"
              message={t('Accept result requires a passing verifier verdict. You can retry or reject this run.')}
            />
          )}
          <div>
            <Typography.Text strong>{t('Decision note')}</Typography.Text>
            <Input.TextArea
              aria-label={t('Decision note')}
              rows={2}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              style={{ marginTop: 8 }}
            />
          </div>
          <Space>
            <Button
              type="primary"
              loading={busy === 'accept'}
              disabled={!detail.canAcceptResult || busy !== null}
              onClick={() => submit('accept')}
            >
              {t('Accept result')}
            </Button>
            <Button loading={busy === 'retry'} disabled={busy !== null} onClick={() => submit('retry')}>
              {t('Retry run')}
            </Button>
            <Button danger loading={busy === 'reject'} disabled={busy !== null} onClick={() => submit('reject')}>
              {t('Reject')}
            </Button>
          </Space>
        </>
      ) : (
        <Alert type="info" message={t('Decision submitted')} />
      )}
    </Space>
  );
}

export function LoopEnqueueFields({ api }: { api?: LoopGateApiClient }) {
  const { t } = useTranslation(NS);
  const [patterns, setPatterns] = useState<PatternSummary[]>([]);

  useEffect(() => {
    if (!api) return;
    let disposed = false;
    const loadPatterns = async () => {
      try {
        const response = await api.request({
          url: 'agentLoopPatterns:list',
          params: { pageSize: 200, sort: ['title'] },
        });
        const rows = response.data?.data;
        if (!disposed && Array.isArray(rows)) {
          setPatterns(
            rows.filter(
              (item): item is PatternSummary =>
                Boolean(item) && typeof item === 'object' && typeof (item as PatternSummary).key === 'string',
            ),
          );
        }
      } catch {
        // Fallback to manual patternKey entry if pattern list is unavailable.
      }
    };
    loadPatterns();
    return () => {
      disposed = true;
    };
  }, [api]);

  return (
    <>
      <Form.Item
        name={['config', 'patternKey']}
        label={t('Loop pattern key')}
        rules={[{ required: true, message: t('Select or enter a loop pattern key') }]}
      >
        {patterns.length > 0 ? (
          <Select
            showSearch
            allowClear
            optionFilterProp="label"
            placeholder={t('Select a loop pattern')}
            options={patterns.map((pattern) => ({
              value: pattern.key,
              label: `${pattern.title} (${pattern.key})`,
            }))}
          />
        ) : (
          <Input placeholder={t('Enter loop pattern key')} />
        )}
      </Form.Item>
      <Form.Item
        name={['config', 'goal']}
        label={t('Goal override (optional)')}
        extra={t('Leave blank to render the pattern goal template.')}
      >
        <Input.TextArea rows={3} />
      </Form.Item>
      <Form.Item
        name={['config', 'triggerKey']}
        label={t('Idempotency key (optional)')}
        extra={t('Deduplicates runs per pattern. Defaults to workflow execution and node ID.')}
      >
        <Input />
      </Form.Item>
    </>
  );
}

function LoopEnqueueFieldsetV2() {
  const app = useApp();
  return <LoopEnqueueFields api={app.apiClient} />;
}

export function buildLoopEnqueueVariables(
  { key, title }: { key: string; title: string },
  { fieldNames = defaultFieldNames }: UseVariableOptions = {},
): VariableOption {
  const valueKey = fieldNames.value ?? defaultFieldNames.value;
  const labelKey = fieldNames.label ?? defaultFieldNames.label;
  const childrenKey = fieldNames.children ?? defaultFieldNames.children;
  const nodeVar = (val: string, label: string): VariableOption => ({
    [valueKey]: val,
    [labelKey]: label,
  });
  return {
    ...nodeVar(key, title),
    [childrenKey]: [
      nodeVar('runId', expr('Run ID')),
      nodeVar('created', expr('Created new run')),
      nodeVar('status', expr('Run status')),
      nodeVar('patternId', expr('Pattern ID')),
      nodeVar('patternKey', expr('Pattern key')),
    ],
  };
}

function Item() {
  const { record } = useWorkflowTaskRecord();
  const kind = record.kind === 'human_review' ? 'human_review' : 'action_approval';
  const { t } = useTranslation(NS);
  return (
    <Card
      size="small"
      title={String(record.title ?? '')}
      extra={
        <Tag color={kind === 'human_review' ? 'purple' : 'gold'}>
          {kind === 'human_review' ? t('Human review') : t('Action approval')}
        </Tag>
      }
    />
  );
}

function DetailView() {
  const { record, refresh } = useWorkflowTaskRecord();
  const app = useApp();
  return <LoopApprovalContent id={String(record.id)} api={app.apiClient} onSubmitted={refresh} />;
}

export function ManagedNodeNotice() {
  const { t } = useTranslation(NS);
  return <Typography.Text type="secondary">{t('Managed automatically by Agent Orchestrator.')}</Typography.Text>;
}

export const loopApprovalTask: TaskTypeOptions = {
  key: 'agent-loop-approval',
  title: expr('Agent loop approval'),
  collection: 'agentLoopGateTasks',
  action: 'list',
  alwaysShow: true,
  useActionParams: (status) => ({ status }),
  Item,
  Detail: DetailView,
  getPopupRecord: (api, { params }) => {
    const get = api.resource('agentLoopGateTasks').get;
    if (!get) throw new Error('agentLoopGateTasks.get is unavailable');
    return get({ ...params });
  },
};

export class LoopGatePrepareNode extends Instruction {
  type = 'agent-loop-gate-prepare';
  title = expr('Prepare agent loop review');
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedNodeNotice });
  isAvailable() {
    return false;
  }
  useVariables({ key, title }: { key: string; title: string }): VariableOption {
    return {
      value: key,
      label: title,
      children: [
        { value: 'assigneeIds', label: expr('Approvals') },
        { value: 'title', label: '{{t("Title")}}' },
        { value: 'runId', label: expr('Run ID') },
      ],
    };
  }
}

export class LoopGateApplyNode extends Instruction {
  type = 'agent-loop-gate-apply';
  title = expr('Apply agent loop decision');
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedNodeNotice });
  isAvailable() {
    return false;
  }
}

export class LoopEnqueueNode extends Instruction {
  type = 'agent-loop-enqueue';
  title = expr('Enqueue agent loop run');
  description = expr('Trigger an Agent Loop pattern from a Schedule, Collection, or Action workflow.');
  group = 'extended';
  FieldsetLoader = async () => ({ default: LoopEnqueueFieldsetV2 });

  useVariables(node: { key: string; title: string }, options?: UseVariableOptions) {
    return buildLoopEnqueueVariables(node, options);
  }
}
