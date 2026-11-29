// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Button, Modal, Space, Tag } from 'antd';
import { useActionContext, useAPIClient, useCollectionRecordData, useListBlockContext } from '@nocobase/client';
import { Instruction, usePopupRecordContext, useTasksCountsContext } from '@nocobase/plugin-workflow/client';
import type { UseVariableOptions } from '@nocobase/plugin-workflow/client-v2';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  buildLoopEnqueueVariables,
  LoopApprovalContent,
  LoopEnqueueFields,
  ManagedNodeNotice,
  type LoopGateApiClient,
} from '../client-v2/LoopApproval';

const NS = 'plugin-agent-orchestrator';

function Item() {
  const record = useCollectionRecordData() as { id?: string | number; title?: string; kind?: string };
  const { setRecord } = usePopupRecordContext();
  const navigate = useNavigate();
  const { t } = useTranslation(NS);
  const isHumanReview = record.kind === 'human_review';
  return (
    <Space size={8}>
      <Button
        type="link"
        onClick={() => {
          setRecord(record);
          navigate(`./${encodeURIComponent(String(record.id))}`);
        }}
      >
        {record.title}
      </Button>
      <Tag color={isHumanReview ? 'purple' : 'gold'}>{isHumanReview ? t('Human review') : t('Action approval')}</Tag>
    </Space>
  );
}

function Detail() {
  const api = useAPIClient() as unknown as LoopGateApiClient;
  const record = useCollectionRecordData() as { id: string | number };
  const { visible, setVisible } = useActionContext();
  const list = useListBlockContext() as { service?: { refresh?: () => unknown } };
  const { reload } = useTasksCountsContext();
  const { t } = useTranslation(NS);
  return (
    <Modal
      open={Boolean(visible)}
      footer={null}
      width={720}
      title={t('Agent loop approval')}
      onCancel={() => setVisible(false)}
      destroyOnClose
    >
      <LoopApprovalContent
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

function LoopEnqueueFieldsetV1() {
  const api = useAPIClient() as unknown as LoopGateApiClient;
  return <LoopEnqueueFields api={api} />;
}

export const loopApprovalTask = {
  key: 'agent-loop-approval',
  title: '{{t("Agent loop approval", { ns: "plugin-agent-orchestrator" })}}',
  collection: 'agentLoopGateTasks',
  action: 'list',
  alwaysShow: true,
  useActionParams: (status: string) => ({ status }),
  Item,
  Detail,
  getPopupRecord: (api: ReturnType<typeof useAPIClient>, { params }: { params: Record<string, unknown> }) =>
    api.request({ url: 'agentLoopGateTasks:get', params }),
};

export class LoopGatePrepareNode extends Instruction {
  type = 'agent-loop-gate-prepare';
  title = '{{t("Prepare agent loop review", { ns: "plugin-agent-orchestrator" })}}';
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedNodeNotice });
  isAvailable() {
    return false;
  }
}

export class LoopGateApplyNode extends Instruction {
  type = 'agent-loop-gate-apply';
  title = '{{t("Apply agent loop decision", { ns: "plugin-agent-orchestrator" })}}';
  group = 'extended';
  FieldsetLoader = async () => ({ default: ManagedNodeNotice });
  isAvailable() {
    return false;
  }
}

export class LoopEnqueueNode extends Instruction {
  type = 'agent-loop-enqueue';
  title = '{{t("Enqueue agent loop run", { ns: "plugin-agent-orchestrator" })}}';
  description =
    '{{t("Trigger an Agent Loop pattern from a Schedule, Collection, or Action workflow.", { ns: "plugin-agent-orchestrator" })}}';
  group = 'extended';
  FieldsetLoader = async () => ({ default: LoopEnqueueFieldsetV1 });

  useVariables(node: { key: string; title: string }, options?: UseVariableOptions) {
    return buildLoopEnqueueVariables(node, options);
  }
}
