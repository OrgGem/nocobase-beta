/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect, useState } from 'react';
import {
  ActionInitializerItem,
  Plugin,
  useAPIClient,
  useCollection,
  useCollectionRecordData,
  useDataBlockRequest,
} from '@nocobase/client';
import { Alert, Button, Descriptions, Form, Input, Modal, Space, Typography } from 'antd';
import { ADMIN, GATES, MANUAL_FORM, SOURCE, tExpr } from '../shared/lifecycle';
import type { Stage } from '../shared/lifecycle';
import { Settings } from '../shared/ui/Settings';
import { TaskForm } from '../shared/ui/TaskForm';
import type { TaskRecord } from '../shared/ui/TaskForm';
import { errorText, request, useTaskText } from '../shared/ui/api';

type Detail = {
  taskId: string;
  title: string;
  description: string;
  project: string;
  stage: Stage;
  revision: number;
  evidence: string;
  canDecide: boolean;
  reviewerIds: string[];
  submittedBy: string;
  dueAt: string;
  status: string;
};
function TeamTaskManualDecision() {
  const api = useAPIClient();
  const { id } = useCollectionRecordData();
  const t = useTaskText();
  const [detail, setDetail] = useState<Detail>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    setDetail(undefined);
    setReason('');
    setError('');
    request<Detail>(api, 'reviewDetail', undefined, { filterByTk: id })
      .then((data) => {
        if (current) setDetail(data);
      })
      .catch((e) => {
        if (current) setError(errorText(e, t('Could not load data')));
      });
    return () => {
      current = false;
    };
  }, [api, id, t]);
  async function vote(decision: 'approve' | 'reject') {
    if (decision === 'reject' && !reason.trim()) {
      setError(t('Enter a reason for rejection'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.request({
        url: 'workflowManualTasks:submit',
        method: 'post',
        params: { filterByTk: id },
        data: { result: { [MANUAL_FORM]: { reason: reason.trim() }, _: decision } },
      });
      setDetail((item) => item && { ...item, canDecide: false });
    } catch (e) {
      setError(errorText(e, t('Could not submit decision')));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {error && <Alert type="error" showIcon message={error} />}
      {detail && (
        <>
          <Typography.Title level={4}>
            {detail.project} #{detail.taskId} · {detail.title}
          </Typography.Title>
          <Descriptions
            column={1}
            items={[
              { key: 'stage', label: t('Stage'), children: t(detail.stage) + ' · ' + detail.revision },
              { key: 'description', label: t('Description'), children: detail.description },
              { key: 'dueAt', label: t('Review deadline'), children: new Date(detail.dueAt).toLocaleString() },
              {
                key: 'evidence',
                label: t(GATES[detail.stage].evidence),
                children: <span style={{ whiteSpace: 'pre-wrap' }}>{detail.evidence}</span>,
              },
            ]}
          />
          {detail.canDecide ? (
            <>
              <Form.Item label={t('Decision reason')} htmlFor="team-task-reason">
                <Input.TextArea
                  id="team-task-reason"
                  rows={3}
                  value={reason}
                  maxLength={4000}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Form.Item>
              <Space>
                <Button type="primary" loading={busy} onClick={() => vote('approve')}>
                  {t('Approve')}
                </Button>
                <Button danger loading={busy} onClick={() => vote('reject')}>
                  {t('Reject')}
                </Button>
              </Space>
            </>
          ) : (
            <Alert type="info" message={t('This decision has been recorded')} />
          )}
        </>
      )}
    </Space>
  );
}
function TeamTaskCommand({ row = false }: { row?: boolean }) {
  const api = useAPIClient();
  const record = useCollectionRecordData<TaskRecord>();
  const service = useDataBlockRequest();
  const t = useTaskText();
  const [open, setOpen] = useState(false);
  const title = t(row ? 'Submit stage' : 'Create task');
  return (
    <>
      <Button type={row ? 'link' : 'default'} onClick={() => setOpen(true)} disabled={row && !record?.id}>
        {title}
      </Button>
      <Modal title={title} open={open} footer={null} destroyOnClose onCancel={() => setOpen(false)}>
        <TaskForm
          api={api}
          recordId={row ? record?.id : undefined}
          onDone={() => {
            setOpen(false);
            service?.refresh();
          }}
        />
      </Modal>
    </>
  );
}
function useTaskCollection() {
  const collection = useCollection();
  return collection?.dataSource === SOURCE && collection.name === 'tasks';
}
function LegacySettings() {
  return <Settings api={useAPIClient()} />;
}
export default class TeamTasksClient extends Plugin {
  async load() {
    this.app.addComponents({ TeamTaskManualDecision, TeamTaskCommand });
    for (const row of [false, true]) {
      const label = tExpr(row ? 'Submit stage' : 'Create task');
      this.app.schemaInitializerManager.addItem(
        row ? 'table:configureItemActions' : 'table:configureActions',
        row ? 'actions.teamTaskSubmit' : 'enableActions.teamTaskCreate',
        {
          title: label,
          Component: ActionInitializerItem,
          useVisible: useTaskCollection,
          schema: {
            type: 'void',
            title: label,
            'x-component': 'TeamTaskCommand',
            'x-component-props': { row },
            'x-toolbar': 'ActionSchemaToolbar',
          },
        },
      );
    }
    this.app.pluginSettingsManager.add('team-tasks', {
      title: this.t('Team task lifecycle'),
      icon: 'CheckSquareOutlined',
      aclSnippet: ADMIN,
      Component: LegacySettings,
    });
  }
}
