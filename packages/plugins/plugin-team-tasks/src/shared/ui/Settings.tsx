/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, InputNumber, Select, Space, Table, Tabs, Tag, Typography } from 'antd';
import { GATES, SOURCE, SCHEMA, STAGES, requiresAll, workflowKey } from '../lifecycle';
import type { Project, Stage, UserOption } from '../lifecycle';
import { errorText, request, useTaskText } from './api';
import type { TaskApi } from './api';

type Status = {
  ready: boolean;
  issue: string;
  projects: Project[];
  workflows: { id: string; key: string; enabled: boolean }[];
  monitor: { project: string; stage: Stage; pending: number; overdue: number; oldest: string }[];
};
const emptyProject = () => ({
  code: '',
  intakeRole: '',
  routes: STAGES.map((stage) => ({
    stage,
    ownerId: undefined,
    reviewerIds: [],
    rejectTo: GATES[stage].rejectTo,
    hours: GATES[stage].hours,
  })),
});

function Routing({ api, projects, afterSave }: { api: TaskApi; projects: Project[]; afterSave: () => Promise<void> }) {
  const t = useTaskText();
  const [form] = Form.useForm();
  const [selected, setSelected] = useState('');
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<UserOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ failed: boolean; message: string }>();
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      request<UserOption[]>(api, 'people', undefined, { search: query })
        .then((items) => {
          if (active) setPeople(items);
        })
        .catch((error) => {
          if (active) setFeedback({ failed: true, message: errorText(error, t('Could not load data')) });
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, query, t]);
  function selectProject(code: string) {
    setSelected(code);
    setFeedback(undefined);
    const project = projects.find((p) => p.code === code);
    form.resetFields();
    form.setFieldsValue(
      project
        ? { ...project, routes: STAGES.map((stage) => project.routes.find((row) => row.stage === stage)) }
        : emptyProject(),
    );
  }
  async function save(values: Project) {
    setBusy(true);
    try {
      const project = {
        ...values,
        code: selected || values.code,
        routes: values.routes.map((row, index) => ({ ...row, stage: STAGES[index] })),
      };
      const saved = await request<{ code: string }>(api, 'saveProject', project);
      await afterSave();
      setSelected(saved.code);
      form.setFieldValue('code', saved.code);
      setFeedback({ failed: false, message: t('Routing saved') });
    } catch (error) {
      setFeedback({ failed: true, message: errorText(error, t('Could not save routing')) });
    } finally {
      setBusy(false);
    }
  }
  const mandatory = [{ required: true, message: t('Required') }];
  const userPicker = {
    showSearch: true,
    filterOption: false as const,
    onSearch: setQuery,
    options: people,
    style: { minWidth: 155 },
    placeholder: t('Search users'),
  };
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Select
        aria-label={t('Project')}
        value={selected}
        onChange={selectProject}
        style={{ minWidth: 230 }}
        options={[{ value: '', label: t('New project') }, ...projects.map((p) => ({ value: p.code, label: p.code }))]}
      />
      {feedback && <Alert showIcon type={feedback.failed ? 'error' : 'success'} message={feedback.message} />}
      <Form form={form} layout="vertical" initialValues={emptyProject()} onFinish={save}>
        <Space align="start" wrap>
          <Form.Item name="code" label={t('Project code')} rules={mandatory}>
            <Input disabled={Boolean(selected)} maxLength={32} />
          </Form.Item>
          <Form.Item name="intakeRole" label={t('Intake role name')} rules={mandatory}>
            <Input maxLength={128} />
          </Form.Item>
        </Space>
        {STAGES.map((stage, i) => (
          <Card key={stage} size="small" title={t(stage)} style={{ marginBottom: 12 }}>
            <Typography.Paragraph>{t(GATES[stage].evidence)}</Typography.Paragraph>
            <Space align="start" wrap>
              <Form.Item
                label={t('Stage owner')}
                name={['routes', i, 'ownerId']}
                rules={mandatory}
                extra={t(GATES[stage].owner)}
              >
                <Select {...userPicker} />
              </Form.Item>
              <Form.Item
                label={t('Reviewers')}
                name={['routes', i, 'reviewerIds']}
                rules={mandatory}
                extra={t(GATES[stage].reviewer) + ' · ' + t(requiresAll(stage) ? 'All must approve' : 'First decision')}
              >
                <Select {...userPicker} mode="multiple" />
              </Form.Item>
              <Form.Item label={t('Return to')} name={['routes', i, 'rejectTo']} rules={mandatory}>
                <Select options={STAGES.slice(0, i + 1).map((s) => ({ value: s, label: t(s) }))} />
              </Form.Item>
              <Form.Item label={t('Review SLA (hours)')} name={['routes', i, 'hours']} rules={mandatory}>
                <InputNumber min={1} max={8760} precision={0} />
              </Form.Item>
            </Space>
          </Card>
        ))}
        <Button type="primary" loading={busy} htmlType="submit">
          {t('Save routing')}
        </Button>
      </Form>
    </Space>
  );
}

export function Settings({ api }: { api: TaskApi }) {
  const t = useTaskText();
  const [state, setState] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setState(await request<Status>(api, 'status'));
  }, [api]);
  useEffect(() => {
    load().catch((e) => setError(errorText(e, t('Could not load data'))));
  }, [load, t]);
  async function run(action: 'initialize' | 'recover' | 'status') {
    setBusy(true);
    setError('');
    try {
      setState(await request<Status>(api, action, action === 'status' ? undefined : {}));
    } catch (e) {
      setError(errorText(e, t('Could not load data')));
    } finally {
      setBusy(false);
    }
  }
  const source = (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Typography.Paragraph>
        {t('Configure the dedicated PostgreSQL connection in Data Source Manager.')}{' '}
        <Typography.Text code>{SOURCE}</Typography.Text> / <Typography.Text code>{SCHEMA}</Typography.Text>
      </Typography.Paragraph>
      {state?.issue && <Alert showIcon type="warning" message={t(state.issue)} />}
      <Space>
        <Button type="primary" loading={busy} disabled={Boolean(state?.issue)} onClick={() => run('initialize')}>
          {t('Initialize source and workflows')}
        </Button>
        <Button loading={busy} onClick={() => run('status')}>
          {t('Refresh')}
        </Button>
      </Space>
      <Table
        size="small"
        rowKey={(stage) => stage}
        pagination={false}
        dataSource={[...STAGES]}
        columns={[
          { title: t('Stage'), render: (_, stage) => t(stage) },
          {
            title: t('Workflow'),
            render: (_, stage) => {
              const flow = state?.workflows.find((f) => f.key === workflowKey(stage));
              return (
                <Space>
                  <Tag color={flow?.enabled ? 'green' : 'default'}>
                    {t(flow?.enabled ? 'Enabled' : flow ? 'Disabled' : 'Missing')}
                  </Tag>
                  {flow && '#' + flow.id}
                </Space>
              );
            },
          },
        ]}
      />
    </Space>
  );
  return (
    <div style={{ padding: 24 }}>
      {error && <Alert type="error" showIcon message={error} />}
      <Tabs
        items={[
          { key: 'source', label: t('Source and workflows'), children: source },
          {
            key: 'routing',
            label: t('Project routing'),
            disabled: !state?.ready,
            children: <Routing api={api} projects={state?.projects || []} afterSave={load} />,
          },
          {
            key: 'monitor',
            label: t('Approval monitor'),
            disabled: !state?.ready,
            children: (
              <Space direction="vertical" style={{ width: '100%' }}>
                <Button loading={busy} onClick={() => run('recover')}>
                  {t('Check pending reviews')}
                </Button>
                <Table
                  rowKey={(row) => row.project + row.stage}
                  dataSource={state?.monitor || []}
                  pagination={{ pageSize: 20 }}
                  columns={[
                    { title: t('Project'), dataIndex: 'project' },
                    { title: t('Stage'), dataIndex: 'stage', render: (v: Stage) => t(v) },
                    { title: t('Pending'), dataIndex: 'pending' },
                    { title: t('Overdue'), dataIndex: 'overdue' },
                    {
                      title: t('Oldest submission'),
                      dataIndex: 'oldest',
                      render: (v: string) => new Date(v).toLocaleString(),
                    },
                  ]}
                />
              </Space>
            ),
          },
        ]}
      />
    </div>
  );
}
