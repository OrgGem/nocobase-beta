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
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Space,
  Spin,
  Switch,
  Tag,
  Typography,
  message,
  theme,
} from 'antd';
import { DU_HITL_TASK_TYPE } from '../common/hitl-task-collection';
import { tExpr, useT } from './locale';

type ApprovalDecision = 'approve' | 'reject' | null;

interface SchemaPropertySpec {
  type?: string;
  default?: unknown;
  title?: string;
  description?: string;
}

interface HitlTaskDetail {
  id: string | number;
  title?: string;
  pending?: boolean;
  decision?: ApprovalDecision;
  status?: number;
  operationId: string;
  executionId?: string | number | null;
  tenantId?: string;
  businessId?: string;
  action?: string;
  waitId?: string;
  stateVersion?: number | null;
  prompt?: string | null;
  inputSchema?: {
    properties?: Record<string, SchemaPropertySpec>;
    required?: string[];
  } | null;
  previewData?: unknown;
  result?: Record<string, unknown> | null;
}

const HitlModalCloseContext = createContext<(() => void) | null>(null);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type NocoBaseRuntimeWindow = Window & {
  __nocobase_modern_client_prefix__?: string;
  __nocobase_public_path__?: string;
};

function normalizePublicPath(value = '/'): string {
  const normalized = `/${String(value || '/').trim() || '/'}`.replace(/\/{2,}/g, '/');
  return normalized.endsWith('/') ? normalized : `${normalized}/`;
}

function resolveExecutionHref(
  id: string | number,
  app?: { getPublicPath?: () => string; router?: { getBasename?: () => string | undefined } } | null,
): string {
  const encodedId = encodeURIComponent(String(id));
  const win = typeof window !== 'undefined' ? (window as NocoBaseRuntimeWindow) : undefined;
  const rawPrefix = win?.__nocobase_modern_client_prefix__?.trim();
  const prefix = rawPrefix ? rawPrefix.replace(/^\/+|\/+$/g, '') : '';
  const pathname = win?.location?.pathname ?? '';
  let modern = false;
  if (!win) {
    modern = Boolean(prefix);
  } else if (typeof win.__nocobase_public_path__ === 'string') {
    const configured = win.__nocobase_public_path__.trim();
    if (prefix && configured && normalizePublicPath(configured).endsWith(`/${prefix}/`)) {
      const trimmedBase = normalizePublicPath(configured).replace(/\/+$/g, '') || '/';
      modern = trimmedBase === '/' || pathname === trimmedBase || pathname.startsWith(`${trimmedBase}/`);
    }
  } else if (prefix) {
    const trimmedBase = `/${prefix}`;
    modern = pathname === trimmedBase || pathname.startsWith(`${trimmedBase}/`);
  } else {
    const basename = app?.router?.getBasename?.();
    modern =
      basename === '/v' || Boolean(basename?.startsWith('/v/')) || pathname === '/v' || pathname.startsWith('/v/');
  }

  if (modern) {
    const effectivePrefix = prefix || 'v';
    const base = normalizePublicPath(
      app?.router?.getBasename?.() || app?.getPublicPath?.() || win?.__nocobase_public_path__ || `/${effectivePrefix}/`,
    ).replace(/\/+$/, '');
    return `${base}/admin/workflow/executions/${encodedId}`;
  }

  const configuredPublicPath = win?.__nocobase_public_path__;
  const normalized = normalizePublicPath(configuredPublicPath || app?.getPublicPath?.() || '/');
  const stripSegment = prefix || 'v';
  const escaped = stripSegment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const base = normalizePublicPath(normalized.replace(new RegExp(`/${escaped}/?$`), '/')).replace(/\/+$/, '');
  return `${base}/admin/settings/workflow/executions/${encodedId}`;
}

function renderStatusTag(
  item: { pending?: boolean; decision?: ApprovalDecision; status?: number } | undefined,
  t: (key: string) => string,
) {
  if (!item) return null;
  if (item.pending === false || (typeof item.status === 'number' && item.status !== 0)) {
    if (item.status === -3 || item.status === -4) {
      return <Tag color="default">{t('Cancelled')}</Tag>;
    }
    const rejected = item.decision === 'reject' || item.status === -5;
    return <Tag color={rejected ? 'error' : 'success'}>{t(rejected ? 'Rejected' : 'Approved')}</Tag>;
  }
  if (item.pending === true || item.status === 0) {
    return <Tag color="processing">{t('Pending')}</Tag>;
  }
  return null;
}

function HitlTaskActions({ onlyIcon, reload }: WorkflowTaskActionsProps) {
  const t = useT();
  const [loading, setLoading] = useState(false);

  const handleRefresh = useCallback(async () => {
    if (!reload) return;
    setLoading(true);
    try {
      await reload();
    } catch {
      message.error(t('Approval task is unavailable'));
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

function HitlTaskItem() {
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
      title={String(record.title ?? t('Document Understanding approval'))}
      extra={renderStatusTag(statusMeta, t)}
    >
      <Space size={6} wrap>
        {typeof record.businessId === 'string' && <Tag color="geekblue">{record.businessId}</Tag>}
        {typeof record.action === 'string' && <Typography.Text type="secondary">{record.action}</Typography.Text>}
        {typeof record.prompt === 'string' && record.prompt && (
          <Typography.Text ellipsis style={{ maxWidth: 420 }}>
            {record.prompt}
          </Typography.Text>
        )}
      </Space>
    </Card>
  );
}

function HitlTaskDetailModal(props: WorkflowTaskDetailModalProps) {
  const { children, record, mobile, onClose, title } = props;
  const { token } = theme.useToken();

  return (
    <HitlModalCloseContext.Provider value={onClose}>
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
    </HitlModalCloseContext.Provider>
  );
}

function buildSchemaFields(detail: HitlTaskDetail, t: (key: string) => string) {
  const rawProps = detail.inputSchema?.properties;
  const requiredSet = new Set(Array.isArray(detail.inputSchema?.required) ? detail.inputSchema.required : []);
  if (!isRecord(rawProps) || Object.keys(rawProps).length === 0) {
    return {
      initialValues: { approved: true, note: '' },
      items: [
        <Form.Item key="approved" name="approved" label={t('Approve & Proceed')} valuePropName="checked">
          <Switch checkedChildren={t('Approve')} unCheckedChildren={t('Reject')} />
        </Form.Item>,
        <Form.Item key="note" name="note" label={t('Reviewer Note')}>
          <Input.TextArea rows={3} placeholder={t('Enter verification note...')} />
        </Form.Item>,
      ],
    };
  }

  const initialValues: Record<string, unknown> = {};
  const items: React.ReactNode[] = [];

  for (const [fieldKey, specRaw] of Object.entries(rawProps)) {
    if (fieldKey === 'approver' && !requiredSet.has('approver')) continue;
    const spec = isRecord(specRaw) ? (specRaw as SchemaPropertySpec) : {};
    const label = spec.title || (fieldKey === 'approved' ? t('Approve & Proceed') : fieldKey);
    const rules = requiredSet.has(fieldKey) && spec.type !== 'boolean' ? [{ required: true }] : undefined;

    if (spec.type === 'boolean') {
      initialValues[fieldKey] = typeof spec.default === 'boolean' ? spec.default : fieldKey === 'approved';
      items.push(
        <Form.Item key={fieldKey} name={fieldKey} label={label} valuePropName="checked">
          <Switch checkedChildren={t('Approve')} unCheckedChildren={t('Reject')} />
        </Form.Item>,
      );
    } else if (spec.type === 'number' || spec.type === 'integer') {
      if (typeof spec.default === 'number') initialValues[fieldKey] = spec.default;
      items.push(
        <Form.Item key={fieldKey} name={fieldKey} label={label} rules={rules}>
          <InputNumber style={{ width: '100%' }} />
        </Form.Item>,
      );
    } else {
      initialValues[fieldKey] = typeof spec.default === 'string' ? spec.default : '';
      const multiline = ['note', 'comment', 'reason', 'remark', 'feedback'].includes(fieldKey.toLowerCase());
      items.push(
        <Form.Item key={fieldKey} name={fieldKey} label={label} rules={rules}>
          {multiline ? <Input.TextArea rows={3} /> : <Input />}
        </Form.Item>,
      );
    }
  }

  return { initialValues, items };
}

function HitlTaskDetailView() {
  const app = useApp();
  const t = useT();
  const onCloseModal = useContext(HitlModalCloseContext);
  const { record, refresh } = useWorkflowTaskRecord();
  const [form] = Form.useForm<Record<string, unknown>>();
  const [detail, setDetail] = useState<HitlTaskDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadDetail = async () => {
      setDetail(null);
      setLoading(true);
      try {
        const response = await app.apiClient.request({
          url: 'workflowDocumentUnderstanding:task',
          params: { filterByTk: record.id },
        });
        if (!cancelled) {
          setDetail((response.data?.data as HitlTaskDetail | undefined) ?? null);
        }
      } catch {
        if (!cancelled) message.error(t('Approval task is unavailable'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadDetail();
    return () => {
      cancelled = true;
    };
  }, [app.apiClient, record.id, t]);

  const handleSubmit = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const values = await form.validateFields();
      await app.apiClient.request({
        url: 'workflowDocumentUnderstanding:submitTask',
        method: 'POST',
        params: { filterByTk: detail.id },
        data: {
          waitId: detail.waitId,
          expectedStateVersion: detail.stateVersion,
          input: values,
        },
      });
      const decision: ApprovalDecision = values.approved === false ? 'reject' : 'approve';
      setDetail((prev) => (prev ? { ...prev, pending: false, decision, result: values } : prev));
      await refresh?.();
      onCloseModal?.();
      message.success(t('Decision submitted'));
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
    return <Alert type="info" message={t('Approval task is unavailable')} />;
  }

  const isPending = detail.pending !== false;
  const schemaFields = buildSchemaFields(detail, t);

  return (
    <Space direction="vertical" style={{ width: '100%' }} size={12}>
      <Space wrap>
        {renderStatusTag(detail, t)}
        {detail.businessId && <Tag color="geekblue">{`${detail.businessId}/${detail.action || ''}`}</Tag>}
        {detail.tenantId && <Tag>{`Tenant: ${detail.tenantId}`}</Tag>}
        <Typography.Text type="secondary">
          {t('Operation ID')}: <Typography.Text code>{detail.operationId}</Typography.Text>
        </Typography.Text>
        {detail.executionId != null && String(detail.executionId).trim() !== '' && (
          <a href={resolveExecutionHref(detail.executionId, app)} target="_blank" rel="noopener noreferrer">
            <Tag color="purple">{`${t('Execution ID')} #${detail.executionId}`}</Tag>
          </a>
        )}
      </Space>

      {detail.prompt && <Alert type="warning" showIcon message={detail.prompt} />}

      {detail.previewData !== undefined && detail.previewData !== null && (
        <div>
          <Typography.Text strong>{t('Preview Data')}</Typography.Text>
          <pre
            style={{
              background: '#fafafa',
              padding: 10,
              borderRadius: 6,
              maxHeight: 260,
              overflow: 'auto',
              fontSize: 12,
              marginTop: 6,
            }}
          >
            {JSON.stringify(detail.previewData, null, 2)}
          </pre>
        </div>
      )}

      {isPending ? (
        <Form form={form} layout="vertical" initialValues={schemaFields.initialValues}>
          {schemaFields.items}
          <Space>
            <Button type="primary" loading={busy} onClick={handleSubmit}>
              {t('Submit Decision')}
            </Button>
          </Space>
        </Form>
      ) : (
        detail.result && (
          <div>
            <Typography.Text strong>{t('Submitted Decision')}</Typography.Text>
            <pre style={{ background: '#f5f5f5', padding: 10, borderRadius: 6, fontSize: 12, marginTop: 6 }}>
              {JSON.stringify(detail.result, null, 2)}
            </pre>
          </div>
        )
      )}
    </Space>
  );
}

export const duHitlTaskType: TaskTypeOptions = {
  key: DU_HITL_TASK_TYPE,
  title: tExpr('Document Understanding approvals'),
  collection: 'workflowDocumentUnderstanding',
  action: 'tasks',
  alwaysShow: false,
  useActionParams: (status, workflowKey) => ({
    ...(status === 'completed' || status === 'all' ? { status } : {}),
    ...(workflowKey ? { workflowKey } : {}),
  }),
  Actions: HitlTaskActions,
  DetailModal: HitlTaskDetailModal,
  Item: HitlTaskItem,
  Detail: HitlTaskDetailView,
  getPopupRecord: async (api, { params }) => api.resource('workflowDocumentUnderstanding').task?.(params),
};
