// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Table,
  Button,
  Space,
  Modal,
  Form,
  Input,
  Select,
  Switch,
  Tag,
  Popconfirm,
  message,
  Empty,
  Tooltip,
  Alert,
} from 'antd';
import { PlusOutlined, EditOutlined, DeleteOutlined, BranchesOutlined } from '@ant-design/icons';
import { createAclSnippetAllow, useACLContext, useACLRoleContext, useApp } from '@nocobase/client-v2';
import { GitManagerProvider, useGitManager } from '../context/GitManagerContext';
import { AIEmployeeSelect } from './AIEmployeeSelect';
import { LLMServiceSelect } from './LLMServiceSelect';
import { LLMModelSelect } from './LLMModelSelect';
import { REVIEW_PROMPT_TEMPLATES } from '../promptTemplates';
import { useT } from '../locale';
import { workflowHref } from '../workflowRoutes';

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Manual',
  onMergeRequestCreated: 'On MR Created',
  both: 'Both',
};

const POST_LABELS: Record<string, string> = {
  auto: 'Auto',
  manual: 'Manual',
  disabled: 'Disabled',
};

interface ReviewFlowRecord {
  id: number;
  name: string;
  repositoryId?: number | null;
  enabled?: boolean;
  triggerMode?: string;
  reviewOnNewCommits?: boolean;
  postMode?: string;
  template?: 'quick' | 'full' | string | null;
  approverIds?: Array<number | string> | null;
  aiEmployeeUsername?: string | null;
  llmService?: string | null;
  model?: string | null;
  branchFilter?: string | null;
  instructions?: string | null;
  workflowId?: number | string | null;
  workflowKey?: string | null;
}

interface ReviewFlowFormValues {
  name: string;
  repositoryId?: number | string | null;
  aiEmployeeUsername: string;
  llmService?: string | null;
  model?: string | null;
  template: 'quick' | 'full';
  triggerMode: string;
  reviewOnNewCommits?: boolean;
  postMode: string;
  approverIds?: number[];
  branchFilter?: string | null;
  instructions?: string | null;
  enabled?: boolean;
}

interface UserOptionRecord {
  id: number;
  nickname?: string | null;
  username?: string | null;
  email?: string | null;
}

interface WorkflowFlowStatusItem {
  flowId: number | string;
  template?: 'quick' | 'full';
  approverIds?: Array<number | string>;
  workflowId?: number | string | null;
  workflowKey?: string | null;
}

function getApiErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const responseError = err as {
      response?: { data?: { errors?: Array<{ message?: string }> } };
      message?: string;
    };
    const apiMessage = responseError.response?.data?.errors?.[0]?.message;
    if (typeof apiMessage === 'string' && apiMessage) return apiMessage;
    if (typeof responseError.message === 'string' && responseError.message) return responseError.message;
  }
  return fallback;
}

export const ReviewFlows: React.FC = () => {
  const t = useT();
  const app = useApp();
  const api = app.apiClient;
  const { repos } = useGitManager();
  const aclContext = useACLContext();
  const { parseAction, snippets, allowAll, resources } = useACLRoleContext();
  const snippetAllowed = createAclSnippetAllow(snippets, allowAll);
  const canAct = (action: string) => {
    if (!aclContext) return true;
    const gitWrite = Boolean(parseAction('gitManager:triggerReview'));
    if (resources?.includes('gitManager') && !gitWrite) return false;
    const explicit = Boolean(parseAction(`gitReviewFlows:${action}`));
    if (resources?.includes('gitReviewFlows')) return explicit;
    return (
      explicit ||
      gitWrite ||
      snippetAllowed('pm.plugin-git-manager.write') ||
      snippetAllowed('pm.plugin-git-manager.manage')
    );
  };
  const canCreate = canAct('create');
  const canUpdate = canAct('update');
  const canDestroy = canAct('destroy');
  const [flows, setFlows] = useState<ReviewFlowRecord[]>([]);
  const [users, setUsers] = useState<UserOptionRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<ReviewFlowRecord | null>(null);
  const [open, setOpen] = useState(false);
  const [templateKey, setTemplateKey] = useState<string | undefined>();
  const [form] = Form.useForm<ReviewFlowFormValues>();

  const userOptions = useMemo(() => {
    const base = users.map((user) => ({
      value: Number(user.id),
      label: user.nickname || user.username || user.email || `#${user.id}`,
    }));
    const known = new Set(base.map((item) => item.value));
    const extraIds = Array.isArray(editing?.approverIds) ? editing.approverIds : [];
    for (const rawId of extraIds) {
      const numeric = Number(rawId);
      if (Number.isSafeInteger(numeric) && numeric > 0 && !known.has(numeric)) {
        known.add(numeric);
        base.push({ value: numeric, label: `#${numeric}` });
      }
    }
    return base;
  }, [users, editing]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [flowsRes, statusRes] = await Promise.all([
        api.request({ url: 'gitReviewFlows:list', params: { pageSize: 100 } }),
        api.request({ url: 'workflowGitReview:status' }).catch(() => null),
      ]);
      const rawFlows = Array.isArray(flowsRes?.data?.data) ? (flowsRes.data.data as ReviewFlowRecord[]) : [];
      const statusFlows = Array.isArray(statusRes?.data?.data?.flows)
        ? (statusRes.data.data.flows as WorkflowFlowStatusItem[])
        : [];
      const statusByFlowId = new Map(statusFlows.map((item) => [String(item.flowId), item]));
      setFlows(
        rawFlows.map((flow) => {
          const status = statusByFlowId.get(String(flow.id));
          if (!status) return flow;
          return {
            ...flow,
            template: flow.template ?? status.template ?? 'quick',
            approverIds: Array.isArray(flow.approverIds) ? flow.approverIds : status.approverIds ?? null,
            workflowId: flow.workflowId ?? status.workflowId ?? null,
            workflowKey: flow.workflowKey ?? status.workflowKey ?? null,
          };
        }),
      );
    } finally {
      setLoading(false);
    }
  }, [api]);

  const loadUsers = useCallback(async () => {
    try {
      const { data } = await api.request({
        url: 'users:list',
        params: { pageSize: 200, fields: ['id', 'nickname', 'username', 'email'] },
      });
      setUsers(Array.isArray(data?.data) ? (data.data as UserOptionRecord[]) : []);
    } catch {
      // Roles without users:list can still view and edit review flows; approver options degrade gracefully.
    }
  }, [api]);

  useEffect(() => {
    load();
    loadUsers();
  }, [load, loadUsers]);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      const matched = REVIEW_PROMPT_TEMPLATES.find((tpl) => tpl.text === editing.instructions)?.key;
      setTemplateKey(matched);
      const normalizedApprovers = Array.isArray(editing.approverIds)
        ? editing.approverIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
        : [];
      form.setFieldsValue({
        name: editing.name,
        repositoryId: editing.repositoryId ?? undefined,
        aiEmployeeUsername: editing.aiEmployeeUsername || undefined,
        llmService: editing.llmService || undefined,
        model: editing.model || undefined,
        template: editing.template === 'full' ? 'full' : 'quick',
        triggerMode: editing.triggerMode || 'manual',
        reviewOnNewCommits: Boolean(editing.reviewOnNewCommits),
        postMode: editing.postMode || 'manual',
        approverIds: normalizedApprovers,
        branchFilter: editing.branchFilter ?? '',
        instructions: editing.instructions ?? '',
        enabled: editing.enabled !== false,
      });
    } else {
      setTemplateKey('application');
      form.setFieldsValue({
        name: '',
        repositoryId: undefined,
        aiEmployeeUsername: undefined,
        llmService: undefined,
        model: undefined,
        template: 'quick',
        triggerMode: 'manual',
        reviewOnNewCommits: false,
        postMode: 'manual',
        approverIds: [],
        branchFilter: '',
        instructions: REVIEW_PROMPT_TEMPLATES.find((tpl) => tpl.key === 'application')?.text ?? '',
        enabled: true,
      });
    }
  }, [open, editing, form]);

  const handleSave = async () => {
    try {
      const values = await form.validateFields();
      const llmService =
        typeof values.llmService === 'string' && values.llmService.trim() ? values.llmService.trim() : null;
      const model = llmService && typeof values.model === 'string' && values.model.trim() ? values.model.trim() : null;
      const selectedApprovers = Array.isArray(values.approverIds)
        ? values.approverIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
        : [];
      const preservedApprovers =
        values.postMode !== 'manual' && Array.isArray(editing?.approverIds)
          ? editing.approverIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
          : [];
      const approverIds =
        values.postMode === 'manual'
          ? selectedApprovers.length > 0
            ? selectedApprovers
            : null
          : preservedApprovers.length > 0
            ? preservedApprovers
            : null;
      const payload = {
        ...values,
        repositoryId: values.repositoryId === undefined || values.repositoryId === '' ? null : values.repositoryId,
        llmService,
        model,
        template: values.template === 'full' ? 'full' : 'quick',
        approverIds,
        branchFilter:
          typeof values.branchFilter === 'string' && values.branchFilter.trim() ? values.branchFilter.trim() : null,
        instructions: typeof values.instructions === 'string' ? values.instructions : '',
      };
      if (editing?.id) {
        const res = await api.request({
          url: 'gitReviewFlows:update',
          method: 'post',
          params: { filterByTk: editing.id },
          data: payload,
        });
        const blockers = (res?.data?.data as { workflowBlockers?: unknown } | undefined)?.workflowBlockers;
        if (Array.isArray(blockers) && blockers.length > 0) {
          message.warning(
            t('Flow updated. Check Git Review Workflows settings to activate the draft workflow revision.'),
          );
        } else {
          message.success(t('Flow updated'));
        }
      } else {
        const res = await api.request({ url: 'gitReviewFlows:create', method: 'post', data: payload });
        const blockers = (res?.data?.data as { workflowBlockers?: unknown } | undefined)?.workflowBlockers;
        if (Array.isArray(blockers) && blockers.length > 0) {
          message.warning(t('Flow created. Check Git Review Workflows settings to complete workflow activation.'));
        } else {
          message.success(t('Flow created'));
        }
      }
      setOpen(false);
      setEditing(null);
      setTemplateKey(undefined);
      load();
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      message.error(getApiErrorMessage(err, t('Failed to save')));
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await api.request({ url: 'gitReviewFlows:destroy', method: 'post', params: { filterByTk: id } });
      message.success(t('Flow deleted'));
      load();
    } catch (err: unknown) {
      message.error(getApiErrorMessage(err, t('Failed to delete')));
    }
  };

  const openCreate = () => {
    setEditing(null);
    setOpen(true);
  };

  const openEdit = (record: ReviewFlowRecord) => {
    setEditing(record);
    setOpen(true);
  };

  const columns = [
    {
      title: t('Name'),
      dataIndex: 'name',
      render: (v: string, r: ReviewFlowRecord) => (
        <Space>
          <span style={{ fontWeight: 500 }}>{v}</span>
          {!r.enabled && <Tag color="default">{t('Disabled')}</Tag>}
        </Space>
      ),
    },
    {
      title: t('Repository'),
      dataIndex: 'repositoryId',
      render: (v: number | null | undefined) => {
        if (v == null) return <Tag color="purple">{t('Global')}</Tag>;
        const repo = repos.find((r) => r.id === v);
        return repo ? (
          <Space size={4}>
            <BranchesOutlined />
            {repo.name}
          </Space>
        ) : (
          `#${v}`
        );
      },
    },
    {
      title: t('AI Employee'),
      dataIndex: 'aiEmployeeUsername',
      render: (v: string | null | undefined, r: ReviewFlowRecord) =>
        v ? (
          <Space size={4} wrap>
            <Tag color="blue">@{v}</Tag>
            {r.model && <Tag>{r.model}</Tag>}
          </Space>
        ) : (
          <span style={{ color: '#999' }}>—</span>
        ),
    },
    {
      title: t('Trigger'),
      dataIndex: 'triggerMode',
      render: (v: string) => <Tag>{t(TRIGGER_LABELS[v] || v)}</Tag>,
    },
    {
      title: t('Post'),
      dataIndex: 'postMode',
      render: (v: string) => {
        const color = v === 'auto' ? 'green' : v === 'manual' ? 'orange' : 'default';
        return <Tag color={color}>{t(POST_LABELS[v] || v)}</Tag>;
      },
    },
    {
      title: '',
      key: 'actions',
      width: 100,
      render: (_: unknown, record: ReviewFlowRecord) => (
        <Space>
          {canUpdate && (
            <Tooltip title={t('Edit')}>
              <Button
                size="small"
                icon={<EditOutlined />}
                aria-label={`${t('Edit')} ${record.name}`}
                onClick={() => openEdit(record)}
              />
            </Tooltip>
          )}
          {canDestroy && (
            <Popconfirm title={t('Delete this flow?')} onConfirm={() => handleDelete(record.id)}>
              <Button size="small" danger icon={<DeleteOutlined />} aria-label={`${t('Delete')} ${record.name}`} />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div>
      <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between' }}>
        {canCreate && (
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            {t('Add Review Flow')}
          </Button>
        )}
        <Button onClick={load} loading={loading}>
          {t('Refresh')}
        </Button>
      </div>
      <Table
        size="small"
        rowKey="id"
        loading={loading}
        dataSource={flows}
        columns={columns}
        locale={{ emptyText: <Empty description={t('No review flows yet')} /> }}
        pagination={{ pageSize: 20 }}
      />

      <Modal
        title={editing?.id ? t('Edit Review Flow') : t('Add Review Flow')}
        open={open}
        onCancel={() => {
          setOpen(false);
          setEditing(null);
          setTemplateKey(undefined);
        }}
        onOk={handleSave}
        width={640}
        destroyOnClose
      >
        <Form
          form={form}
          layout="vertical"
          onValuesChange={(changedValues) => {
            if ('llmService' in changedValues) {
              form.setFieldValue('model', undefined);
            }
            if ('instructions' in changedValues) {
              const matched = REVIEW_PROMPT_TEMPLATES.find((tpl) => tpl.text === changedValues.instructions)?.key;
              setTemplateKey(matched);
            }
          }}
        >
          {editing?.workflowId && (
            <Alert
              type="info"
              showIcon
              message={t('Saving changes to AI employee, model, or post mode updates the bound workflow automatically')}
              action={
                <Button
                  size="small"
                  href={workflowHref(app, 'workflow', editing.workflowId)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('Open workflow')}
                </Button>
              }
              style={{ marginBottom: 16 }}
            />
          )}
          <Form.Item name="name" label={t('Name')} rules={[{ required: true }]}>
            <Input placeholder={t('e.g. Default review flow')} />
          </Form.Item>
          <Form.Item name="repositoryId" label={t('Repository')} extra={t('Leave empty to apply to all repositories')}>
            <Select
              allowClear
              placeholder={t('All repositories (global)')}
              options={repos.map((r) => ({ value: r.id, label: r.name }))}
            />
          </Form.Item>
          <Form.Item name="aiEmployeeUsername" label={t('AI Employee')} rules={[{ required: true }]}>
            <AIEmployeeSelect placeholder={t('Select an AI employee')} />
          </Form.Item>
          <Space.Compact style={{ width: '100%' }}>
            <Form.Item name="llmService" label={t('LLM Service (optional)')} style={{ flex: 1, marginRight: 8 }}>
              <LLMServiceSelect placeholder={t('Override flow LLM service')} />
            </Form.Item>
            <Form.Item
              noStyle
              shouldUpdate={(prevValues, currentValues) => prevValues.llmService !== currentValues.llmService}
            >
              {({ getFieldValue }) => {
                const llmService = getFieldValue('llmService') as string | undefined;
                return (
                  <Form.Item
                    name="model"
                    label={t('Model (optional)')}
                    style={{ flex: 1 }}
                    rules={llmService ? [{ required: true, message: t('Please select a model') }] : undefined}
                  >
                    {llmService ? (
                      <LLMModelSelect llmService={llmService} placeholder={t('Override LLM model')} />
                    ) : (
                      <Input placeholder={t('Select an LLM service first')} disabled />
                    )}
                  </Form.Item>
                );
              }}
            </Form.Item>
          </Space.Compact>
          <Form.Item
            name="template"
            label={t('Starter template')}
            rules={[{ required: true }]}
            extra={t('Quick runs correctness + synthesis; Full adds security and change impact passes.')}
          >
            <Select
              options={[
                { value: 'quick', label: t('Quick') },
                { value: 'full', label: t('Full') },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="triggerMode"
            label={t('Trigger Mode')}
            rules={[{ required: true }]}
            extra={t('Auto modes require enabling Auto Review on the repository')}
          >
            <Select
              options={[
                { value: 'manual', label: t('Manual') },
                { value: 'onMergeRequestCreated', label: t('On Merge Request Created') },
                { value: 'both', label: t('Both') },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="reviewOnNewCommits"
            label={t('Review new commits automatically')}
            valuePropName="checked"
            extra={t('Only applies to automatic merge request reviews')}
          >
            <Switch />
          </Form.Item>
          <Form.Item name="postMode" label={t('Post Mode')} rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'auto', label: t('Auto post to MR') },
                { value: 'manual', label: t('Manual approval before posting') },
                { value: 'disabled', label: t('Do not post') },
              ]}
            />
          </Form.Item>
          <Form.Item
            noStyle
            shouldUpdate={(prevValues, currentValues) => prevValues.postMode !== currentValues.postMode}
          >
            {({ getFieldValue }) =>
              (getFieldValue('postMode') ?? 'manual') === 'manual' ? (
                <Form.Item
                  name="approverIds"
                  label={t('Approvers')}
                  extra={t('Leave empty to default to the flow creator, or select specific approvers')}
                >
                  <Select
                    mode="multiple"
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    options={userOptions}
                    placeholder={t('Select approvers')}
                  />
                </Form.Item>
              ) : null
            }
          </Form.Item>
          <Form.Item name="branchFilter" label={t('Branch Filter (regex, optional)')}>
            <Input placeholder="^(feature|hotfix)/.*$" />
          </Form.Item>
          <Form.Item label={t('Prompt template')} extra={t('Selecting a template replaces the instructions text')}>
            <Select
              allowClear
              value={templateKey}
              placeholder={t('Load a default prompt by code type')}
              options={REVIEW_PROMPT_TEMPLATES.map((tpl) => ({ value: tpl.key, label: t(tpl.label) }))}
              onChange={(key) => {
                setTemplateKey(key);
                const tpl = REVIEW_PROMPT_TEMPLATES.find((item) => item.key === key);
                if (tpl) form.setFieldsValue({ instructions: tpl.text });
              }}
            />
          </Form.Item>
          <Form.Item name="instructions" label={t('Additional Instructions (optional)')}>
            <Input.TextArea rows={8} placeholder={t('Extra guidance appended to every review prompt')} />
          </Form.Item>
          <Form.Item name="enabled" label={t('Enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

function ReviewFlowsPageContent() {
  const { refreshRepos } = useGitManager();
  useEffect(() => {
    refreshRepos();
  }, [refreshRepos]);
  return <ReviewFlows />;
}

export function ReviewFlowsSettings() {
  return (
    <GitManagerProvider>
      <ReviewFlowsPageContent />
    </GitManagerProvider>
  );
}
