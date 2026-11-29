// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Space, Spin, Typography, message } from 'antd';
import { useTranslation } from 'react-i18next';
import { useApp } from '@nocobase/client-v2';
import { useWorkflowTaskRecord, type TaskTypeOptions, Instruction } from '@nocobase/plugin-workflow/client-v2';

const NS = 'plugin-agent-orchestrator';
const expr = (key: string) => `{{t("${key}", { ns: "${NS}" })}}`;
export const installApprovalCollection = {
  name: 'skillInstallApprovals',
  title: expr('Skill installation approval'),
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
type Detail = {
  id: string | number;
  pending: boolean;
  manifest: unknown;
  fingerprint: string;
  packageDigest: string;
  installedSkillId?: string | number;
  files: { name: string; size: number; sha256: string }[];
};
type Client = {
  request(options: { url: string; params: Record<string, unknown>; responseType: 'blob' }): Promise<{ data: Blob }>;
  request(options: {
    url: string;
    method?: string;
    params?: Record<string, unknown>;
    data?: Record<string, unknown>;
  }): Promise<{ data?: { data?: Detail } }>;
};

export function InstallApprovalContent({
  id,
  api,
  onSubmitted,
}: {
  id: string | number;
  api: Client;
  onSubmitted?: () => unknown;
}) {
  const { t } = useTranslation(NS);
  const [detail, setDetail] = useState<Detail>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let disposed = false;
    const load = async () => {
      setLoading(true);
      setDetail(undefined);
      try {
        const response = await api.request({ url: 'skillInstallApprovals:get', params: { filterByTk: id } });
        if (!disposed) setDetail(response.data?.data);
      } catch {
        if (!disposed) message.error(t('Skill installation request is unavailable'));
      } finally {
        if (!disposed) setLoading(false);
      }
    };
    load();
    return () => {
      disposed = true;
    };
  }, [id, api, t]);
  const submit = async (decision: 'approve' | 'reject') => {
    if (!detail) return;
    setBusy(true);
    try {
      await api.request({
        url: 'workflowManualTasks:submit',
        method: 'post',
        params: { filterByTk: id },
        data: { result: { _: decision, install: { fingerprint: detail.fingerprint } } },
      });
      setDetail({ ...detail, pending: false });
      await onSubmitted?.();
      message.success(t('Decision submitted'));
    } catch {
      message.error(t('Could not submit the decision'));
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    try {
      const response = await api.request({
        url: 'skillInstallApprovals:download',
        params: { filterByTk: id },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'skill-installation-package.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      message.error(t('Skill installation request is unavailable'));
    }
  };
  if (loading) return <Spin />;
  if (!detail) return <Alert type="error" message={t('Skill installation request is unavailable')} />;
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Alert
        type="info"
        message={t(
          'Approval installs this exact skill package. Existing skills are updated only if they have not changed.',
        )}
      />
      <Typography.Text copyable>{detail.fingerprint}</Typography.Text>
      <Typography.Text>
        {t('Package SHA-256')}: {detail.packageDigest}
      </Typography.Text>
      <Button onClick={download}>{t('Download package for review')}</Button>
      <pre style={{ maxHeight: 180, overflow: 'auto' }}>
        {detail.files?.map((file) => `${file.name} (${file.size}) ${file.sha256}`).join('\n')}
      </pre>
      <pre
        aria-label={t('Generated skill manifest')}
        style={{ maxHeight: '55vh', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      >
        {JSON.stringify(detail.manifest, null, 2)}
      </pre>
      {detail.pending ? (
        <Space>
          <Button type="primary" loading={busy} onClick={() => submit('approve')}>
            {t('Approve skill installation')}
          </Button>
          <Button danger disabled={busy} onClick={() => submit('reject')}>
            {t('Reject')}
          </Button>
        </Space>
      ) : (
        <Alert type="info" message={t(detail.installedSkillId ? 'Skill installed' : 'Decision submitted')} />
      )}
    </Space>
  );
}

function Item() {
  const { record } = useWorkflowTaskRecord();
  return <Card size="small" title={String(record.title ?? '')} />;
}
function DetailView() {
  const { record, refresh } = useWorkflowTaskRecord();
  const app = useApp();
  return <InstallApprovalContent id={String(record.id)} api={app.apiClient} onSubmitted={refresh} />;
}
export function ManagedSkillNodeNotice() {
  const { t } = useTranslation(NS);
  return <Typography.Text type="secondary">{t('Managed automatically by Agent Orchestrator.')}</Typography.Text>;
}

export const installApprovalTask: TaskTypeOptions = {
  key: 'skill-hub-install-approval',
  title: expr('Skill installation approval'),
  collection: 'skillInstallApprovals',
  action: 'list',
  alwaysShow: true,
  useActionParams: (status) => ({ status }),
  Item,
  Detail: DetailView,
  getPopupRecord: (api, { params }) => {
    const get = api.resource('skillInstallApprovals').get;
    if (!get) throw new Error('skillInstallApprovals.get is unavailable');
    return get({ ...params });
  },
};

export class SkillSandboxNode extends Instruction {
  type = 'skill-hub-sandbox';
  async = true;
  title = expr('Run skill in sandbox');
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedSkillNodeNotice });
  isAvailable() {
    return false;
  }
}
export class SkillPrepareNode extends Instruction {
  type = 'skill-hub-install-prepare';
  async = true;
  title = expr('Validate generated skill');
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedSkillNodeNotice });
  isAvailable() {
    return false;
  }
  useVariables({ key, title }: { key: string; title: string }) {
    return {
      value: key,
      label: title,
      children: [
        { value: 'approverIds', label: expr('Approvals') },
        { value: 'fingerprint', label: expr('Package SHA-256') },
      ],
    };
  }
}
export class SkillPublishNode extends Instruction {
  type = 'skill-hub-install-publish';
  title = expr('Install approved skill');
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedSkillNodeNotice });
  isAvailable() {
    return false;
  }
}

export class SkillManualNode extends Instruction {
  type = 'manual';
  title = expr('Approve skill installation');
  group = 'manual';
  FieldsetLoader = async () => ({ default: ManagedSkillNodeNotice });
  isAvailable() {
    return false;
  }
}
