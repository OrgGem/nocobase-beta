/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useEffect, useState } from 'react';
import { v4 as uuid } from 'uuid';
import { Alert, Button, Form, Input, Select, Spin, Typography } from 'antd';
import { GATES, SOURCE, isStage } from '../lifecycle';
import type { Id } from '../lifecycle';
import { errorText, request, useTaskText } from './api';
import type { TaskApi } from './api';

export type TaskRecord = { id: Id; title: string; stage: string; status: string; revision: number };
export function TaskForm({ api, recordId, onDone }: { api: TaskApi; recordId?: Id; onDone: () => void }) {
  const t = useTaskText();
  const [projects, setProjects] = useState<{ code: string }[]>([]);
  const [record, setRecord] = useState<TaskRecord>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [requestKey] = useState(() => uuid());
  const releasing = record?.stage === 'release';
  useEffect(() => {
    let current = true;
    setRecord(undefined);
    async function load() {
      try {
        if (recordId != null) {
          const response = await api.request({
            url: 'tasks:get',
            headers: { 'X-Data-Source': SOURCE },
            params: { filterByTk: recordId, fields: ['id', 'title', 'stage', 'status', 'revision'] },
          });
          if (current) setRecord(response.data.data as TaskRecord);
        } else {
          const available = await request<{ code: string }[]>(api, 'intakeProjects');
          if (current) setProjects(available);
        }
      } catch (e) {
        if (current) setError(errorText(e, t('Could not load data')));
      }
    }
    load();
    return () => {
      current = false;
    };
  }, [api, recordId, t]);
  async function submit(values: Record<string, unknown>) {
    setBusy(true);
    setError('');
    try {
      if (record)
        await request(api, releasing ? 'release' : 'submit', {
          taskId: record.id,
          revision: record.revision,
          evidence: values.evidence,
        });
      else await request(api, 'createTask', { ...values, requestKey });
      onDone();
    } catch (e) {
      setError(errorText(e, t('Could not save task')));
    } finally {
      setBusy(false);
    }
  }
  const rules = [{ required: true, message: t('Required') }];
  if (recordId != null && !record) return error ? <Alert type="error" message={error} /> : <Spin />;
  if (record?.status === 'in_review' || record?.stage === 'done')
    return (
      <Alert type="info" message={t(record.stage === 'done' ? 'Task is closed' : 'A review is already pending')} />
    );
  return (
    <Form layout="vertical" onFinish={submit} initialValues={{ priority: 'normal' }}>
      {error && <Alert type="error" showIcon message={error} />}
      {!record ? (
        <>
          <Form.Item name="project" label={t('Project')} rules={rules}>
            <Select options={projects.map(({ code }) => ({ value: code, label: code }))} />
          </Form.Item>
          <Form.Item name="title" label={t('Task title')} rules={rules}>
            <Input maxLength={240} />
          </Form.Item>
          <Form.Item name="description" label={t('Description')}>
            <Input.TextArea rows={4} maxLength={30000} />
          </Form.Item>
          <Form.Item name="priority" label={t('Priority')}>
            <Select options={['low', 'normal', 'high', 'urgent'].map((v) => ({ value: v, label: t(v) }))} />
          </Form.Item>
        </>
      ) : (
        <>
          <Typography.Paragraph>
            #{record.id} · {record.title} · {t(record.stage)}
          </Typography.Paragraph>
          <Form.Item
            name="evidence"
            label={t(releasing ? 'Record the deployment and verification result' : 'Stage evidence')}
            rules={rules}
            extra={isStage(record.stage) ? t(GATES[record.stage].evidence) : undefined}
          >
            <Input.TextArea rows={5} maxLength={12000} />
          </Form.Item>
        </>
      )}
      <Button type="primary" htmlType="submit" loading={busy}>
        {t(!record ? 'Create task' : releasing ? 'Confirm release' : 'Submit for review')}
      </Button>
    </Form>
  );
}
