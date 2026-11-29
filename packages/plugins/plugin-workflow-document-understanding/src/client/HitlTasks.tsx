// SPDX-License-Identifier: Apache-2.0

import React, { useCallback, useEffect, useState } from 'react';
import { ReloadOutlined } from '@ant-design/icons';
import {
  useAPIClient,
  useActionContext,
  useApp,
  useCollectionRecordData,
  useListBlockContext,
  type APIClient,
} from '@nocobase/client';
import { usePopupRecordContext, useTasksCountsContext } from '@nocobase/plugin-workflow/client';
import {
  Alert,
  Button,
  Card,
  Drawer,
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
} from 'antd';
import { useNavigate } from 'react-router-dom';
import { DU_HITL_TASK_TYPE } from '../common/hitl-task-collection';
import { name, tExpr } from '../locale/namespace';

type ApprovalDecision = 'approve' | 'reject' | null;

interface SchemaPropertySpec {
  type?: string;
  default?: unknown;
  title?: string;
}

interface HitlTaskRecord {
  id?: string | number;
  title?: string;
  pending?: boolean;
  decision?: ApprovalDecision;
  status?: number;
  operationId?: string;
  businessId?: string;
  action?: string;
  prompt?: string | null;
}

interface HitlTaskDetail extends HitlTaskRecord {
  id: string | number;
  operationId: string;
  tenantId?: string;
  waitId?: string;
  stateVersion?: number | null;
  inputSchema?: {
    properties?: Record<string, SchemaPropertySpec>;
    required?: string[];
  } | null;
  previewData?: unknown;
  result?: Record<string, unknown> | null;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function useT() {
  const app = useApp();
  return useCallback((key: string) => app.i18n.t(key, { ns: [name, 'client'] }) as string, [app.i18n]);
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

function useHitlActionParams(status: string, workflowKey?: string): Record<string, unknown> {
  return {
    ...(status === 'completed' || status === 'all' ? { status } : {}),
    ...(workflowKey ? { workflowKey } : {}),
  };
}

function HitlTaskActions({ onlyIcon }: { onlyIcon?: boolean }) {
  const t = useT();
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

function HitlTaskItem() {
  const record = useCollectionRecordData() as HitlTaskRecord | undefined;
  const navigate = useNavigate();
  const { setRecord } = usePopupRecordContext();
  const t = useT();

  const openTask = useCallback(() => {
    if (record?.id == null) return;
    setRecord(record);
    navigate(`./${encodeURIComponent(String(record.id))}`);
  }, [navigate, record, setRecord]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openTask();
      }
    },
    [openTask],
  );

  const title = String(record?.title ?? t('Document Understanding approval'));
  return (
    <Card
      size="small"
      hoverable
      role="button"
      tabIndex={0}
      aria-label={title}
      title={title}
      extra={renderStatusTag(record, t)}
      onClick={openTask}
      onKeyDown={handleKeyDown}
    >
      <Space size={6} wrap>
        {record?.businessId && <Tag color="geekblue">{record.businessId}</Tag>}
        {record?.action && <Typography.Text type="secondary">{record.action}</Typography.Text>}
        {record?.prompt && (
          <Typography.Text ellipsis style={{ maxWidth: 420 }}>
            {record.prompt}
          </Typography.Text>
        )}
      </Space>
    </Card>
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

function HitlTaskDetailModal() {
  const apiClient = useAPIClient();
  const t = useT();
  const record = useCollectionRecordData() as HitlTaskRecord | undefined;
  const { visible, setVisible, openMode } = useActionContext();
  const listContext = useListBlockContext() as { service?: { refresh?: () => void } } | undefined;
  const { reload: reloadCounts } = useTasksCountsContext();
  const [form] = Form.useForm<Record<string, unknown>>();
  const [detail, setDetail] = useState<HitlTaskDetail | null>(null);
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
          url: 'workflowDocumentUnderstanding:task',
          params: { filterByTk: record.id },
        });
        if (!cancelled) setDetail((response.data?.data as HitlTaskDetail | undefined) ?? null);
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
  }, [apiClient, record?.id, t]);

  const handleSubmit = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const values = await form.validateFields();
      await apiClient.request({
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
      setVisible(false);
      listContext?.service?.refresh?.();
      reloadCounts();
      message.success(t('Decision submitted'));
    } catch {
      message.error(t('Could not submit the decision'));
    } finally {
      setBusy(false);
    }
  };

  const title = String(detail?.title ?? record?.title ?? t('Document Understanding approval'));
  const isPending = detail?.pending !== false;

  const content = loading ? (
    <Spin spinning>
      <div style={{ minHeight: 120 }} />
    </Spin>
  ) : !detail ? (
    <Alert type="info" message={t('Approval task is unavailable')} />
  ) : (
    (() => {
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
              <Button type="primary" loading={busy} onClick={handleSubmit}>
                {t('Submit Decision')}
              </Button>
            </Form>
          ) : (
            detail.result && (
              <pre style={{ background: '#f5f5f5', padding: 10, borderRadius: 6, fontSize: 12 }}>
                {JSON.stringify(detail.result, null, 2)}
              </pre>
            )
          )}
        </Space>
      );
    })()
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

export const duHitlTaskType: V1TaskTypeOptions = {
  key: DU_HITL_TASK_TYPE,
  title: tExpr('Document Understanding approvals'),
  collection: 'workflowDocumentUnderstanding',
  action: 'tasks',
  alwaysShow: false,
  useActionParams: useHitlActionParams,
  Actions: HitlTaskActions,
  Item: HitlTaskItem,
  Detail: HitlTaskDetailModal,
  getPopupRecord: (apiClient, { params }) => apiClient.request({ url: 'workflowDocumentUnderstanding:task', params }),
};
