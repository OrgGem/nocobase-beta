// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Form, Input, message, Select, Spin, Switch } from 'antd';
import { useFlowContext } from '@nocobase/flow-engine';
import { useT } from '../locale';
import { errorMessage, unwrapData } from '../types';

export interface DuPolicyApi {
  request: (options: {
    url: string;
    method?: string;
    params?: Record<string, unknown>;
    data?: unknown;
  }) => Promise<unknown>;
}
interface PolicyForm {
  enabled: boolean;
  tenantId: string;
  description: string;
  runtimeActions: string[];
  allowedBusinesses: string[];
  allowedActions: string[];
  allowedPipelineIds: string[];
  requestDefaults: string;
  lockedFields: string[];
}
const runtimeActions = ['upload', 'submit', 'read', 'download', 'cancel', 'resume', 'usage', 'executePipeline'];

export function RolePolicyEditor({
  roleName,
  api,
  onSaved,
}: {
  roleName?: string;
  api: DuPolicyApi;
  onSaved?: () => void;
}) {
  const t = useT();
  const [form] = Form.useForm<PolicyForm>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [pipelineOptions, setPipelineOptions] = useState<Array<{ value: string; label: string }>>([]);
  useEffect(() => {
    if (!roleName) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setLoadError(undefined);
      try {
        const response = await api.request({ url: 'docUnderstanding:getRolePolicy', params: { roleName } });
        const policy = unwrapData<Record<string, unknown> | null>(response, null);
        const pipelinesRes = await api.request({ url: 'docUnderstanding:listPipelines' }).catch(() => null);
        if (cancelled) return;
        if (pipelinesRes) {
          const pipes = unwrapData<Array<{ id?: number; name?: string; draftName?: string }>>(pipelinesRes, []);
          if (Array.isArray(pipes)) {
            setPipelineOptions(
              pipes
                .filter((p) => typeof p.id === 'number')
                .map((p) => ({ value: String(p.id), label: `#${p.id} — ${p.draftName || p.name || p.id}` })),
            );
          }
        }
        form.setFieldsValue({
          enabled: policy?.enabled === true,
          tenantId: String(policy?.tenantId || ''),
          description: String(policy?.description || ''),
          runtimeActions: (policy?.runtimeActions as string[]) || [],
          allowedBusinesses: (policy?.allowedBusinesses as string[]) || [],
          allowedActions: (policy?.allowedActions as string[]) || [],
          allowedPipelineIds: ((policy?.allowedPipelineIds as number[]) || []).map(String),
          requestDefaults: JSON.stringify(policy?.requestDefaults || {}, null, 2),
          lockedFields: (policy?.lockedFields as string[]) || [],
        });
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [roleName, api, form]);
  const save = async (values: PolicyForm) => {
    setSaving(true);
    try {
      const requestDefaults: unknown = JSON.parse(values.requestDefaults);
      if (!requestDefaults || typeof requestDefaults !== 'object' || Array.isArray(requestDefaults))
        throw new Error(t('Invalid DU role policy.'));
      await api.request({
        url: 'docUnderstanding:saveRolePolicy',
        method: 'POST',
        data: {
          ...values,
          roleName,
          requestDefaults,
          allowedPipelineIds: values.allowedPipelineIds.map(Number),
        },
      });
      message.success(t('Configuration saved successfully'));
      onSaved?.();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  if (!roleName) return <Alert type="info" message={t('Select a role to configure DU permissions.')} />;
  if (loadError) return <Alert type="error" message={loadError} />;
  return (
    <Spin spinning={loading}>
      <Alert type="info" showIcon message={t('DU role policy guidance')} style={{ marginBottom: 16 }} />
      <Form form={form} layout="vertical" onFinish={save} disabled={loading || saving}>
        <Form.Item name="enabled" label={t('Enable Document Understanding')} valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item name="tenantId" label={t('Tenant ID')} rules={[{ required: true }]}>
          <Input maxLength={100} />
        </Form.Item>
        <Form.Item name="description" label={t('Role description / purpose')}>
          <Input maxLength={500} placeholder={t('Optional note explaining what this role is used for in DU')} />
        </Form.Item>
        <Form.Item name="runtimeActions" label={t('DU runtime permissions')}>
          <Checkbox.Group options={runtimeActions.map((value) => ({ value, label: t(`DU permission ${value}`) }))} />
        </Form.Item>
        <Form.Item name="allowedBusinesses" label={t('Allowed businesses')}>
          <Select
            mode="tags"
            options={['document-core', 'lc-checker', 'example-review', '*'].map((value) => ({ value }))}
          />
        </Form.Item>
        <Form.Item name="allowedActions" label={t('Allowed business actions')} help={t('Business action syntax')}>
          <Select mode="tags" />
        </Form.Item>
        <Form.Item name="allowedPipelineIds" label={t('Allowed pipeline IDs')}>
          <Select mode="tags" optionFilterProp="label" options={pipelineOptions} />
        </Form.Item>
        <Form.Item name="requestDefaults" label={t('Request defaults (JSON)')}>
          <Input.TextArea rows={6} />
        </Form.Item>
        <Form.Item name="lockedFields" label={t('Locked fields')}>
          <Select mode="tags" />
        </Form.Item>
        <Button htmlType="submit" type="primary" loading={saving}>
          {t('Save')}
        </Button>
      </Form>
    </Spin>
  );
}
export default function RolePermissionsTab({ activeRole }: { activeRole?: { name?: string } | null }) {
  const ctx = useFlowContext();
  return <RolePolicyEditor roleName={activeRole?.name} api={ctx.api} />;
}
