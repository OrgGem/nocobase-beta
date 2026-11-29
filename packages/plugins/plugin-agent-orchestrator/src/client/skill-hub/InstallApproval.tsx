// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Button, Modal } from 'antd';
import { useAPIClient, useCollectionRecordData, useActionContext, useListBlockContext } from '@nocobase/client';
import { usePopupRecordContext, useTasksCountsContext, Instruction } from '@nocobase/plugin-workflow/client';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { InstallApprovalContent, ManagedSkillNodeNotice } from '../../client-v2/skill-hub/InstallApproval';

function Item() {
  const record = useCollectionRecordData() as { id?: string | number; title?: string };
  const { setRecord } = usePopupRecordContext();
  const navigate = useNavigate();
  return (
    <Button
      type="link"
      onClick={() => {
        setRecord(record);
        navigate(`./${encodeURIComponent(String(record.id))}`);
      }}
    >
      {record.title}
    </Button>
  );
}
function Detail() {
  const api = useAPIClient();
  const record = useCollectionRecordData() as { id: string | number };
  const { visible, setVisible } = useActionContext();
  const list = useListBlockContext() as { service?: { refresh?: () => unknown } };
  const { reload } = useTasksCountsContext();
  const { t } = useTranslation('plugin-agent-orchestrator');
  return (
    <Modal
      open={Boolean(visible)}
      footer={null}
      width={850}
      title={t('Skill installation approval')}
      onCancel={() => setVisible(false)}
      destroyOnClose
    >
      <InstallApprovalContent
        id={record.id}
        api={api}
        onSubmitted={() => {
          setVisible(false);
          list?.service?.refresh?.();
          reload();
        }}
      />
    </Modal>
  );
}
export const installApprovalTask = {
  key: 'skill-hub-install-approval',
  title: '{{t("Skill installation approval", { ns: "plugin-agent-orchestrator" })}}',
  collection: 'skillInstallApprovals',
  action: 'list',
  alwaysShow: true,
  useActionParams: (status: string) => ({ status }),
  Item,
  Detail,
  getPopupRecord: (api: ReturnType<typeof useAPIClient>, { params }: { params: Record<string, unknown> }) =>
    api.request({ url: 'skillInstallApprovals:get', params }),
};

export class SkillSandboxNode extends Instruction {
  type = 'skill-hub-sandbox';
  title = '{{t("Run skill in sandbox", { ns: "plugin-agent-orchestrator" })}}';
  group = 'extended';
  async = true;
  FieldsetLoader = async () => ({ default: ManagedSkillNodeNotice });
  isAvailable() {
    return false;
  }
}
export class SkillPrepareNode extends Instruction {
  type = 'skill-hub-install-prepare';
  title = '{{t("Validate generated skill", { ns: "plugin-agent-orchestrator" })}}';
  group = 'extended';
  async = true;
  FieldsetLoader = async () => ({ default: ManagedSkillNodeNotice });
  isAvailable() {
    return false;
  }
}
export class SkillPublishNode extends Instruction {
  type = 'skill-hub-install-publish';
  title = '{{t("Install approved skill", { ns: "plugin-agent-orchestrator" })}}';
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedSkillNodeNotice });
  isAvailable() {
    return false;
  }
}
