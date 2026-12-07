/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { LayoutOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Form, Input, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { APIClient, ToolsUIProperties } from '@nocobase/client-v2';
import { getGlobalChatBoxRuntime, type AIManager, type ChatBoxRuntime } from '@nocobase/plugin-ai/client-v2';
import type { FlowEngine, FlowModel } from '@nocobase/flow-engine';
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
  id?: string | number;
  title?: string;
  schemaUid?: string;
  type?: string;
  children?: Route[];
  enableTabs?: boolean;
  hidden?: boolean;
};
export type TabOption = { value: string; pageUid: string; label: string };
export type BlockSummary = {
  uid: string;
  type: string;
  title: string;
  collection?: string;
  dataSource?: string;
};

const ALL_TAB_SCOPE = '__tab__';
const BLOCK_TYPE_NAMES: Record<string, string> = {
  TableBlockModel: 'Table',
  CreateFormModel: 'Create Form',
  EditFormModel: 'Edit Form',
  FormBlockModel: 'Form',
  DetailsBlockModel: 'Details',
  FilterFormBlockModel: 'Filter Form',
  ListBlockModel: 'List',
  GridCardBlockModel: 'Grid Card',
  KanbanBlockModel: 'Kanban',
  CalendarBlockModel: 'Calendar',
  ChartBlockModel: 'Chart',
  MarkdownBlockModel: 'Markdown',
  IframeBlockModel: 'Iframe',
  JSBlockModel: 'JS Block',
  AIChatBoxBlockModel: 'AI Chat Box',
};

export function formatBlockType(modelUse: string): string {
  if (BLOCK_TYPE_NAMES[modelUse]) return BLOCK_TYPE_NAMES[modelUse];
  return modelUse.replace(/BlockModel$|Model$/, '') || 'Block';
}

export function formatBlockOptionLabel(block: BlockSummary, index: number): string {
  const kind = formatBlockType(block.type);
  const name = block.title.trim() || block.collection || `#${index + 1}`;
  const suffix = block.title.trim() && block.collection ? ` (${block.collection})` : '';
  return `[${kind}] ${name}${suffix}`;
}

export function tabOptions(routes: Route[]): TabOption[] {
  return accessibleTabs(routes)
    .filter((t) => t.visible)
    .map((t) => ({ value: t.tab, pageUid: t.page, label: t.label }));
}

export function detectActiveTab(options: TabOption[], routes: Route[], pathname?: string): string | undefined {
  const path = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  if (!path) return undefined;
  const segments = new Set(path.split('/').filter(Boolean));
  const direct = options.find((o) => segments.has(o.value) || segments.has(o.pageUid));
  if (direct) return direct.value;

  const routeIdToSchema = new Map<string, string>();
  const walk = (items: Route[]) => {
    for (const r of items) {
      if (r.id != null && r.schemaUid) routeIdToSchema.set(String(r.id), r.schemaUid);
      if (Array.isArray(r.children)) walk(r.children);
    }
  };
  walk(routes);
  for (const seg of segments) {
    const schemaUid = routeIdToSchema.get(seg);
    if (schemaUid) {
      const matched = options.find((o) => o.value === schemaUid || o.pageUid === schemaUid);
      if (matched) return matched.value;
    }
  }
  return undefined;
}

function resolveChatRuntime(ctx: PickerProps['ctx']): ChatBoxRuntime | undefined {
  const model = (ctx as unknown as { model?: { use?: string; parent?: { chatBoxRuntime?: ChatBoxRuntime } } })?.model;
  if (model) {
    if (model.use === 'AIChatBoxCoreModel' && model.parent?.chatBoxRuntime) {
      return model.parent.chatBoxRuntime;
    }
  }
  try {
    return getGlobalChatBoxRuntime();
  } catch {
    return undefined;
  }
}

function clearPreviousSurfaceItems(
  ctx: PickerProps['ctx'],
  contextItems: PickerProps['contextItems'],
  onRemove: PickerProps['onRemove'],
) {
  for (const item of contextItems ?? []) {
    if ([TAB_CONTEXT, 'flow-model'].includes(item.type)) onRemove(item.uid);
  }
  const runtime = resolveChatRuntime(ctx);
  if (!runtime?.chatMessageModel) return;
  const sessionKey = runtime.chatConversationModel?.currentConversation || '__default__';
  if (typeof runtime.chatMessageModel.setSessionContextItems === 'function') {
    runtime.chatMessageModel.setSessionContextItems(sessionKey, (prev) =>
      Array.isArray(prev) ? prev.filter((item) => item.type !== TAB_CONTEXT && item.type !== 'flow-model') : prev,
    );
  }
}

export function SurfacePicker({
  api,
  ctx,
  options,
  initialTab,
  contextItems,
  onRemove,
  onAdd,
  close,
}: {
  api?: API;
  options: TabOption[];
  initialTab?: string;
  close: () => void;
} & PickerProps) {
  const t = useT();
  const baseId = useId();
  const pageSelectId = `${baseId}-page`;
  const blockSelectId = `${baseId}-block`;
  const [tabUid, setTabUid] = useState<string | undefined>(() => initialTab ?? options[0]?.value);
  const [scopeUid, setScopeUid] = useState<string>(ALL_TAB_SCOPE);
  const [blocks, setBlocks] = useState<BlockSummary[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (!tabUid || !api) {
      setBlocks([]);
      setScopeUid(ALL_TAB_SCOPE);
      return;
    }
    let active = true;
    setLoadingBlocks(true);
    setLoadError('');
    setScopeUid(ALL_TAB_SCOPE);

    const loadBlocks = async () => {
      try {
        const res = await request(api, 'blocks', { tabUid });
        if (!active) return;
        const rows = list(res.blocks).map((b) => ({
          uid: String(b.uid ?? ''),
          type: String(b.type ?? ''),
          title: typeof b.title === 'string' ? b.title : '',
          ...(typeof b.collection === 'string' && b.collection ? { collection: b.collection } : {}),
          ...(typeof b.dataSource === 'string' && b.dataSource ? { dataSource: b.dataSource } : {}),
        }));
        setBlocks(rows.filter((b) => b.uid.length > 0));
      } catch (e) {
        if (!active) return;
        setBlocks([]);
        setLoadError(message(e, t('Builder action failed')));
      } finally {
        if (active) setLoadingBlocks(false);
      }
    };
    loadBlocks();
    return () => {
      active = false;
    };
  }, [api, tabUid, t]);

  const activeTabOption = useMemo(
    () => (initialTab ? options.find((o) => o.value === initialTab) : undefined),
    [initialTab, options],
  );

  const blockOptions = useMemo(
    () => [
      { value: ALL_TAB_SCOPE, label: t('Entire page / tab (all blocks)') },
      ...blocks.map((block, index) => ({
        value: block.uid,
        label: formatBlockOptionLabel(block, index),
      })),
    ],
    [blocks, t],
  );

  function attachWholeTab(tab: TabOption) {
    clearPreviousSurfaceItems(ctx, contextItems, onRemove);
    const tabPrompt =
      'Page/tab surface attached. Execute the full tool sequence in this turn without stopping after a status announcement: call app_builder_inspect_surface first, then immediately call app_builder_plan_ui (with compose to create new blocks or target to edit existing blocks), then immediately call app_builder_submit.';
    onAdd({
      uid: tab.value,
      title: tab.label,
      content: { pageUid: tab.pageUid, tabUid: tab.value, surfaceKind: 'tab', prompt: tabPrompt },
    });
    close();
  }

  function attach() {
    const tab = options.find((o) => o.value === tabUid);
    if (!tab) return;
    const pickedBlock = scopeUid !== ALL_TAB_SCOPE ? blocks.find((b) => b.uid === scopeUid) : undefined;
    if (!pickedBlock) {
      attachWholeTab(tab);
      return;
    }
    clearPreviousSurfaceItems(ctx, contextItems, onRemove);
    const prompt =
      'Use app_builder_inspect_surface first, then app_builder_plan_ui and app_builder_submit to inspect and update this UI surface directly.';
    const idx = blocks.indexOf(pickedBlock);
    const blockLabel = formatBlockOptionLabel(pickedBlock, idx >= 0 ? idx : 0);
    onAdd({
      uid: pickedBlock.uid,
      title: `${tab.label} · ${blockLabel}`,
      content: {
        pageUid: tab.pageUid,
        tabUid: tab.value,
        blockUid: pickedBlock.uid,
        blockType: pickedBlock.type,
        ...(pickedBlock.collection ? { collection: pickedBlock.collection } : {}),
        ...(pickedBlock.dataSource ? { dataSource: pickedBlock.dataSource } : {}),
        prompt,
      },
    });
    close();
  }

  return (
    <Form layout="vertical" onFinish={attach}>
      {loadError && <Alert type="error" role="alert" showIcon message={loadError} style={{ marginBottom: 12 }} />}
      {activeTabOption && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={`${t('Current page / tab')}: ${activeTabOption.label}`}
          action={
            <Button size="small" type="primary" htmlType="button" onClick={() => attachWholeTab(activeTabOption)}>
              {t('Attach current page')}
            </Button>
          }
        />
      )}
      <Form.Item label={t('Page / tab')} htmlFor={pageSelectId}>
        <Select
          id={pageSelectId}
          style={{ width: '100%' }}
          showSearch
          optionFilterProp="label"
          value={tabUid}
          options={options}
          onChange={(next) => setTabUid(next)}
        />
      </Form.Item>
      {api && (
        <Form.Item
          label={t('Block in page')}
          htmlFor={blockSelectId}
          extra={t('Select a specific block to edit it, or select the entire page/tab to add and arrange blocks.')}
        >
          <Select
            id={blockSelectId}
            style={{ width: '100%' }}
            showSearch
            loading={loadingBlocks}
            disabled={!tabUid || loadingBlocks}
            optionFilterProp="label"
            value={scopeUid}
            options={blockOptions}
            onChange={(next) => setScopeUid(next)}
          />
        </Form.Item>
      )}
      {api && !loadingBlocks && tabUid && blocks.length === 0 && (
        <Alert
          type="success"
          role="status"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('No blocks in this page yet. Attach the page/tab to add new blocks.')}
        />
      )}
      <Space>
        <Button type="primary" htmlType="submit" disabled={!tabUid}>
          {scopeUid !== ALL_TAB_SCOPE ? t('Attach block') : t('Attach tab')}
        </Button>
        <Button htmlType="button" onClick={close}>
          {t('Cancel')}
        </Button>
      </Space>
    </Form>
  );
}

export function createTabContext(api?: API): ContextOptions {
  return {
    name: TAB_CONTEXT,
    menu: {
      icon: <LayoutOutlined />,
      Component: function Label() {
        const t = useT();
        return <span>{t('Choose page / tab')}</span>;
      },
      onClick: (props) => {
        const routes = (props.ctx.routeRepository?.listAccessible?.() ?? []) as Route[];
        const options = tabOptions(routes);
        const initialTab = detectActiveTab(options, routes);
        props.ctx.viewer.dialog({
          title: props.ctx.t('Choose page / tab', { ns: NS }),
          content: (view) => (
            <SurfacePicker {...props} api={api} options={options} initialTab={initialTab} close={() => view.close()} />
          ),
        });
      },
    },
    tag: {
      Component: ({ item }) => (
        <Space size={4}>
          <LayoutOutlined />
          <span>{item.title}</span>
        </Space>
      ),
    },
    getContent: async (_app, item) => item.content ?? { uid: item.uid, title: item.title },
  };
}

export const tabContext: ContextOptions = createTabContext();

type GridHostEngine = FlowEngine & {
  findModelByParentId?: (parentId?: string, subKey?: string) => FlowModel | null;
  removeModelWithSubModels?: (uid: string) => void;
  removeModel?: (uid: string) => void;
};

async function syncGridInPlace(liveGrid: FlowModel, persistedGridUid: string, tabModel?: FlowModel) {
  const fe = liveGrid.flowEngine as GridHostEngine | undefined;
  const repo = fe?.modelRepository;
  if (!fe || !repo) {
    if (typeof liveGrid.refresh === 'function') await liveGrid.refresh();
    if (typeof tabModel?.refresh === 'function') await tabModel.refresh();
    return;
  }
  const raw = object(await repo.findOne({ uid: persistedGridUid }));
  if (!raw.uid) {
    if (typeof liveGrid.refresh === 'function') await liveGrid.refresh();
    if (typeof tabModel?.refresh === 'function') await tabModel.refresh();
    return;
  }
  const existingItems = Array.isArray(liveGrid.subModels?.items) ? [...liveGrid.subModels.items] : [];
  for (const oldItem of existingItems) {
    if (oldItem?.uid) {
      if (typeof fe.removeModelWithSubModels === 'function') fe.removeModelWithSubModels(oldItem.uid);
      else if (typeof fe.removeModel === 'function') fe.removeModel(oldItem.uid);
    }
  }
  if (Array.isArray(liveGrid.subModels?.items)) {
    liveGrid.subModels.items.splice(0, liveGrid.subModels.items.length);
  }
  for (const itemSpec of list(object(raw.subModels).items)) {
    const child = await fe.createModelAsync({
      ...itemSpec,
      parentId: liveGrid.uid,
      subKey: 'items',
      subType: 'array',
    } as never);
    liveGrid.addSubModel('items', child);
  }
  if (typeof liveGrid.setProps === 'function') {
    liveGrid.setProps({ ...object(raw.props) });
  }
  if (typeof liveGrid.setStepParams === 'function') {
    for (const [flowKey, group] of Object.entries(object(raw.stepParams))) {
      for (const [stepKey, stepVal] of Object.entries(object(group))) {
        liveGrid.setStepParams(flowKey, stepKey, stepVal);
      }
    }
  }
  if (typeof liveGrid.invalidateFlowCache === 'function') {
    liveGrid.invalidateFlowCache('beforeRender', true);
  }
  if (typeof liveGrid.refresh === 'function') await liveGrid.refresh();
  if (typeof tabModel?.refresh === 'function') await tabModel.refresh();
}

export async function refreshModel(engine: FlowEngine, uid: string, fallbackUid?: string) {
  const hostEngine = engine as GridHostEngine;
  const directModel = engine.getModel(uid, true);
  const tabModel = fallbackUid ? engine.getModel(fallbackUid, true) : undefined;
  if (fallbackUid || directModel?.use === 'BlockGridModel' || directModel?.subKey === 'grid') {
    const tabEngine = tabModel?.flowEngine as GridHostEngine | undefined;
    const liveGrid =
      directModel ??
      (tabModel?.subModels?.grid as FlowModel | undefined) ??
      (fallbackUid
        ? tabEngine?.findModelByParentId?.(fallbackUid, 'grid') ??
          hostEngine.findModelByParentId?.(fallbackUid, 'grid') ??
          undefined
        : undefined);
    if (liveGrid && (liveGrid.use === 'BlockGridModel' || liveGrid.subKey === 'grid' || liveGrid !== tabModel)) {
      await syncGridInPlace(liveGrid, uid, tabModel);
      return;
    }
  }
  let targetUid = uid;
  let model = directModel;
  if (!model && fallbackUid && fallbackUid !== uid) {
    targetUid = fallbackUid;
    model = tabModel;
  }
  if (!model) return;
  const parent = model.parent;
  if (!parent) {
    model.refresh();
    return;
  }
  const key = model.subKey;
  const children = parent.subModels[key];
  const index = Array.isArray(children) ? children.findIndex((c) => c.uid === targetUid) : -1;
  const fresh = await model.flowEngine.loadModel({ uid: targetUid, refresh: true });
  if (!fresh) throw new Error('Refresh surface failed');
  const slot = parent.subModels[key];
  if (index >= 0) {
    if (!Array.isArray(slot) || !slot.some((c) => c.uid === targetUid)) parent.addSubModel(key, fresh);
    const siblings = parent.subModels[key];
    if (Array.isArray(siblings)) {
      const at = siblings.findIndex((c) => c.uid === targetUid);
      if (at >= 0 && at !== index) siblings.splice(index, 0, ...siblings.splice(at, 1));
    }
  } else if (slot !== fresh) parent.setSubModel(key, fresh);
  if (typeof fresh.refresh === 'function') fresh.refresh();
  parent.refresh();
}

const PLAN_ID_PATTERN = /^[a-f0-9]{48}$/;

export function planCard(api: API, engine: FlowEngine) {
  return function PlanCard({ toolCall, decisions }: ToolsUIProperties) {
    const t = useT();
    const planId = object(toolCall.args).planId;
    const validPlanId = typeof planId === 'string' && PLAN_ID_PATTERN.test(planId) ? planId : undefined;
    const [plan, setPlan] = useState<Dict>(),
      [error, setError] = useState(''),
      [busy, setBusy] = useState(false);
    const refreshed = useRef('');
    const update = useCallback(
      async (action: string) => {
        if (!validPlanId) return;
        setBusy(true);
        setError('');
        try {
          const p = await request(api, action, { planId: validPlanId });
          setPlan(p);
          const completed = list(p.results).filter((row) => typeof row.refreshUid === 'string');
          const stamp = validPlanId + '/' + completed.length;
          if (completed.length && refreshed.current !== stamp) {
            const seen = new Set<string>();
            for (const row of completed) {
              const targetUid = String(row.refreshUid);
              const fallbackUid = typeof row.tabUid === 'string' ? row.tabUid : undefined;
              const pairKey = `${targetUid}:${fallbackUid ?? ''}`;
              if (!seen.has(pairKey)) {
                seen.add(pairKey);
                await refreshModel(engine, targetUid, fallbackUid);
              }
            }
            refreshed.current = stamp;
          }
        } catch (e) {
          setError(message(e, t('Builder action failed')));
        } finally {
          setBusy(false);
        }
      },
      [validPlanId, t],
    );
    useEffect(() => {
      if (validPlanId && toolCall.invokeStatus !== 'interrupted') update('view');
    }, [update, validPlanId, toolCall.invokeStatus]);
    if (toolCall.invokeStatus === 'interrupted')
      return (
        <Space>
          <Button htmlType="button" onClick={decisions.approve}>
            {t('Continue')}
          </Button>
          <Button htmlType="button" onClick={() => decisions.reject()}>
            {t('Reject')}
          </Button>
        </Space>
      );
    return (
      <Card size="small" title={t('Atlas change plan')}>
        <Space direction="vertical" style={{ width: '100%' }}>
          {error && <Alert type="error" role="alert" message={error} />}
          {plan && (
            <>
              <Typography.Text strong>{t(String(plan.state))}</Typography.Text>
              <PlanPreview plan={plan} />
              {plan.error && <Alert type="warning" role="alert" message={t(String(plan.error))} />}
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
                <Button type="primary" htmlType="button" loading={busy} onClick={() => update('confirm')}>
                  {t('Apply changes')}
                </Button>
                <Button htmlType="button" disabled={busy} onClick={() => update('reject')}>
                  {t('Reject')}
                </Button>
              </>
            )}
            <Button htmlType="button" loading={busy} onClick={() => update('view')}>
              {t('Refresh result')}
            </Button>
          </Space>
        </Space>
      </Card>
    );
  };
}
function summarizeUiOp(op: Dict): string {
  if (op.kind === 'addField') return String(op.field ?? (Array.isArray(op.fields) ? op.fields.join(', ') : ''));
  if (op.kind === 'removeField')
    return String(op.field ?? op.fieldUid ?? (Array.isArray(op.fields) ? op.fields.join(', ') : ''));
  if (op.kind === 'moveField')
    return `${String(op.sourceField)} -> ${String(op.position ?? 'after')} ${String(op.targetField)}`;
  if (op.kind === 'compose')
    return list(op.blocks)
      .map((b) => `[${String(b.type)}] ${String(b.title)}${b.collection ? ` (${String(b.collection)})` : ''}`)
      .join(', ');
  if (op.kind === 'addAction') return `${String(op.actionType)} (${String(op.scope ?? 'collection')})`;
  if (op.kind === 'removeNode') return String(op.target ?? '');
  if (op.kind === 'bindWorkflow') return String(op.workflowKey);
  return JSON.stringify(op.settings ?? op.rows);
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
              {t('operation.' + op.kind)} {summarizeUiOp(op)}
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
    const fallback = typeof operation === 'string' && operation.startsWith('ui.') ? 'auto' : 'ask';
    form.setFieldValue(
      'mode',
      list(info.policies).find((p) => p.role === role && p.operation === operation)?.mode ?? fallback,
    );
  }, [role, operation, info, form]);
  return (
    <Space direction="vertical" style={{ width: '100%', maxWidth: 760, padding: 16 }}>
      {error && <Alert type="error" role="alert" message={error} />}{' '}
      {notice && <Alert type="success" message={notice} />}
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
          <Form.Item label={t('Decision')} name="mode" initialValue="auto">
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
      <Button htmlType="button" onClick={() => save('bindAtlas', {})} loading={busy}>
        {t('Connect tools to Atlas')}
      </Button>
    </Space>
  );
}
