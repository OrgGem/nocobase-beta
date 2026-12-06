/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Form, Input, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { APIClient, ToolsUIProperties } from '@nocobase/client-v2';
import type { AIManager } from '@nocobase/plugin-ai/client-v2';
import type { FlowEngine } from '@nocobase/flow-engine';
import { Instruction, useNodeContext } from '@nocobase/plugin-workflow/client-v2';
import { accessibleTabs } from '../shared/tabs';
import { NS, TAB_CONTEXT, RECORD_NODE, RESOURCE, OPERATIONS, DECISIONS, list, object } from '../shared/constants';
import type { Dict } from '../shared/constants';

export function RecordActionFields() {
  const node = object(useNodeContext());
  return (
    <Form.Item noStyle shouldUpdate>
      {({ getFieldValue }) => (
        <pre style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {JSON.stringify(object(node.config ?? getFieldValue('config')), null, 2)}
        </pre>
      )}
    </Form.Item>
  );
}
export class RecordActionInstruction extends Instruction {
  title = '{{t("User-scoped record action", {ns:"' + NS + '"})}}';
  type = RECORD_NODE;
  group = 'collection';
  isAvailable() {
    return false;
  }
  FieldsetLoader = async () => ({ default: RecordActionFields });
}

export type API = Pick<APIClient, 'request'>;
function useT() {
  return useTranslation(NS).t;
}
async function request(api: API, action: string, data: Dict = {}): Promise<Dict> {
  const result = await api.request({ url: RESOURCE + ':' + action, method: 'post', data });
  return object(object(result.data).data ?? result.data);
}
function message(error: unknown, fallback: string) {
  return String(list(object(object(object(error).response).data).errors)[0]?.message ?? fallback);
}
type ContextOptions = Parameters<AIManager['registerWorkContext']>[1];
type PickerProps = Parameters<NonNullable<NonNullable<ContextOptions['menu']>['onClick']>>[0];
type Route = {
  title?: string;
  schemaUid?: string;
  type?: string;
  children?: Route[];
  enableTabs?: boolean;
  hidden?: boolean;
};
export function tabOptions(routes: Route[]) {
  return accessibleTabs(routes)
    .filter((t) => t.visible)
    .map((t) => ({ value: t.tab, pageUid: t.page, label: t.label }));
}
function TabPicker({
  options,
  contextItems,
  onRemove,
  onAdd,
  close,
}: { options: ReturnType<typeof tabOptions>; close: () => void } & Omit<PickerProps, 'ctx'>) {
  const t = useT();
  const [value, select] = useState<string>();
  function attach() {
    const tab = options.find((o) => o.value === value);
    if (!tab) return;
    for (const item of contextItems ?? []) if ([TAB_CONTEXT, 'flow-model'].includes(item.type)) onRemove(item.uid);
    onAdd({ uid: value, title: tab.label, content: { pageUid: tab.pageUid, tabUid: value } });
    close();
  }
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Select
        style={{ width: '100%' }}
        showSearch
        optionFilterProp="label"
        aria-label={t('Choose a tab')}
        value={value}
        options={options}
        onChange={select}
      />
      <Button type="primary" disabled={!value} onClick={attach}>
        {t('Attach tab')}
      </Button>
    </Space>
  );
}
export const tabContext: ContextOptions = {
  name: TAB_CONTEXT,
  menu: {
    Component: function Label() {
      const t = useT();
      return <span>{t('Choose a tab')}</span>;
    },
    onClick: ({ ctx, ...props }) => {
      const options = tabOptions(ctx.routeRepository.listAccessible());
      ctx.viewer.dialog({
        title: ctx.t('Choose a tab', { ns: NS }),
        content: (view) => <TabPicker {...props} options={options} close={() => view.close()} />,
      });
    },
  },
  tag: { Component: ({ item }) => <span>{item.title}</span> },
};
export async function refreshModel(engine: FlowEngine, uid: string) {
  const model = engine.getModel(uid, true);
  if (!model) return;
  const parent = model.parent;
  if (!parent) {
    model.refresh();
    return;
  }
  const key = model.subKey;
  const children = parent.subModels[key];
  const index = Array.isArray(children) ? children.findIndex((c) => c.uid === uid) : -1;
  const fresh = await model.flowEngine.loadModel({ uid, refresh: true });
  if (!fresh) throw new Error('Refresh surface failed');
  const slot = parent.subModels[key];
  if (index >= 0) {
    if (!Array.isArray(slot) || !slot.some((c) => c.uid === uid)) parent.addSubModel(key, fresh);
    const siblings = parent.subModels[key];
    if (Array.isArray(siblings)) {
      const at = siblings.findIndex((c) => c.uid === uid);
      if (at >= 0 && at !== index) siblings.splice(index, 0, ...siblings.splice(at, 1));
    }
  } else if (slot !== fresh) parent.setSubModel(key, fresh);
  parent.refresh();
}
export function planCard(api: API, engine: FlowEngine) {
  return function PlanCard({ toolCall, decisions }: ToolsUIProperties) {
    const t = useT();
    const planId = object(toolCall.args).planId;
    const [plan, setPlan] = useState<Dict>(),
      [error, setError] = useState(''),
      [busy, setBusy] = useState(false);
    const refreshed = useRef('');
    const update = useCallback(
      async (action: string) => {
        if (typeof planId !== 'string') return;
        setBusy(true);
        setError('');
        try {
          const p = await request(api, action, { planId });
          setPlan(p);
          const completed = list(p.results).filter((row) => typeof row.refreshUid === 'string');
          const stamp = planId + '/' + completed.length;
          if (completed.length && refreshed.current !== stamp) {
            await refreshModel(engine, String(completed[completed.length - 1].refreshUid));
            refreshed.current = stamp;
          }
        } catch (e) {
          setError(message(e, t('Builder action failed')));
        } finally {
          setBusy(false);
        }
      },
      [planId, t],
    );
    useEffect(() => {
      if (toolCall.invokeStatus !== 'interrupted') update('view');
    }, [update, toolCall.invokeStatus]);
    if (toolCall.invokeStatus === 'interrupted')
      return (
        <Space>
          <Button onClick={decisions.approve}>{t('Continue')}</Button>
          <Button onClick={() => decisions.reject()}>{t('Reject')}</Button>
        </Space>
      );
    return (
      <Card size="small" title={t('Atlas change plan')}>
        <Space direction="vertical" style={{ width: '100%' }}>
          {error && <Alert type="error" message={error} />}
          {plan && (
            <>
              <Typography.Text strong>{t(String(plan.state))}</Typography.Text>
              <PlanPreview plan={plan} />
              {plan.error && <Alert type="warning" message={t(String(plan.error))} />}
              {!!list(plan.results).length && (
                <details>
                  <summary>
                    {t('Completed steps')} {list(plan.results).length}
                  </summary>
                  <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(plan.results, null, 2)}</pre>
                </details>
              )}
            </>
          )}
          <Space>
            {(plan?.state === 'pending' || plan?.state === 'partial') && (
              <>
                <Button type="primary" loading={busy} onClick={() => update('confirm')}>
                  {t('Apply changes')}
                </Button>
                <Button disabled={busy} onClick={() => update('reject')}>
                  {t('Reject')}
                </Button>
              </>
            )}
            <Button loading={busy} onClick={() => update('view')}>
              {t('Refresh result')}
            </Button>
          </Space>
        </Space>
      </Card>
    );
  };
}
function PlanPreview({ plan }: { plan: Dict }) {
  const t = useT(),
    preview = object(plan.preview),
    operations = list(preview.operations);
  if (plan.domain === 'ui') {
    return (
      <div>
        <Typography.Text>{String(preview.title ?? preview.uid)}</Typography.Text>
        <ul>
          {operations.map((op, i) => (
            <li key={i}>
              {t('operation.' + op.kind)}{' '}
              {op.kind === 'addField'
                ? String(op.field)
                : op.kind === 'compose'
                  ? list(op.blocks)
                      .map((b) => String(b.title))
                      .join(', ')
                  : op.kind === 'bindWorkflow'
                    ? String(op.workflowKey)
                    : JSON.stringify(op.settings ?? op.rows)}
            </li>
          ))}
        </ul>
        <Typography.Text type="secondary">{t('Shared page design')}</Typography.Text>
      </div>
    );
  }
  return (
    <div>
      {plan.domain === 'records' && (
        <Typography.Text>
          {String(preview.dataSource)} / {String(preview.collection)} · {t('Target records')} {String(preview.count)}
        </Typography.Text>
      )}
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 260, overflow: 'auto' }}>
        {JSON.stringify(preview, null, 2)}
      </pre>
    </div>
  );
}
export function Settings({ api }: { api: API }) {
  const t = useT();
  const [info, setInfo] = useState<Dict>({}),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const read = useCallback(async () => {
    try {
      setInfo(await request(api, 'settings'));
    } catch (e) {
      setError(message(e, t('Builder action failed')));
    }
  }, [api, t]);
  useEffect(() => {
    read();
  }, [read]);
  async function save(action: string, body: Dict) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await request(api, action, body);
      setNotice(t(result.bound === false ? 'Atlas unavailable' : 'Saved'));
      await read();
    } catch (e) {
      setError(message(e, t('Builder action failed')));
    } finally {
      setBusy(false);
    }
  }
  const [form] = Form.useForm();
  const role = Form.useWatch('role', form),
    operation = Form.useWatch('operation', form);
  useEffect(() => {
    form.setFieldValue(
      'mode',
      list(info.policies).find((p) => p.role === role && p.operation === operation)?.mode ?? 'ask',
    );
  }, [role, operation, info, form]);
  return (
    <Space direction="vertical" style={{ width: '100%', maxWidth: 760, padding: 16 }}>
      {error && <Alert type="error" message={error} />} {notice && <Alert type="success" message={notice} />}
      <Card title={t('Role policy')}>
        <Form layout="vertical" form={form} onFinish={(v) => save('savePolicy', v)}>
          <Form.Item label={t('Role')} name="role" rules={[{ required: true }]}>
            <Select
              options={list(info.roles).map((r) => ({ value: String(r.name), label: String(r.title ?? r.name) }))}
            />
          </Form.Item>
          <Form.Item label={t('Operation')} name="operation" rules={[{ required: true }]}>
            <Select options={OPERATIONS.map((value) => ({ value, label: t(value) }))} />
          </Form.Item>
          <Form.Item label={t('Decision')} name="mode" initialValue="ask">
            <Select options={DECISIONS.map((value) => ({ value, label: t(value) }))} />
          </Form.Item>
          <Button htmlType="submit" type="primary" loading={busy}>
            {t('Save policy')}
          </Button>
        </Form>
      </Card>
      <Card title={t('Delegated workflows')}>
        <Typography.Paragraph>{t('Grant instructions')}</Typography.Paragraph>
        <Form
          layout="vertical"
          onFinish={(v) => {
            try {
              const data = JSON.parse(v.grant);
              return save('saveGrant', data);
            } catch {
              setError(t('Invalid builder input'));
            }
          }}
        >
          <Form.Item name="grant" label={t('Grant JSON')} rules={[{ required: true }]}>
            <Input.TextArea
              autoSize={{ minRows: 5, maxRows: 15 }}
              placeholder={JSON.stringify(
                {
                  workflowKey: '...',
                  userId: 2,
                  role: 'operator',
                  secretRef: 'APP_BUILDER_KEY_ORDERS',
                  triggers: ['schedule'],
                  rules: [
                    { dataSource: 'main', collection: 'orders', action: 'update', fields: ['status'], where: [] },
                  ],
                  enabled: true,
                },
                null,
                2,
              )}
            />
          </Form.Item>
          <Button htmlType="submit" loading={busy}>
            {t('Save grant')}
          </Button>
        </Form>
        {list(info.grants).map((g) => (
          <details key={String(g.workflowKey)}>
            <summary>
              {String(g.workflowKey)} · {String(g.role)}
            </summary>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(g, null, 2)}</pre>
          </details>
        ))}
      </Card>
      <Button onClick={() => save('bindAtlas', {})} loading={busy}>
        {t('Connect tools to Atlas')}
      </Button>
    </Space>
  );
}
