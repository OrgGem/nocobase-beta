/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { array, list, object, TAB_CONTEXT } from '../shared/constants';
import type { Dict } from '../shared/constants';
import { accessibleTabs } from '../shared/tabs';
import { fault, hash, uid, uiInput } from './contracts';
import type { Selection, PlanSpec, UiInput } from './contracts';
import { native } from './native';
import type { Principal } from './native';
import { allowedFields, requireFields } from './records';

export function flatten(tree: Dict): Dict[] {
  return [
    tree,
    ...Object.values(object(tree.subModels)).flatMap((value) =>
      (Array.isArray(value) ? list(value) : [object(value)]).flatMap(flatten),
    ),
  ];
}
export async function selectionFor(app: Application, user: Principal, item: Dict): Promise<Selection> {
  const id = uid.parse(item.uid);
  const paths = await app.db
    .getRepository('flowModelTreePath')
    .find({ filter: { descendant: id }, fields: ['ancestor'] });
  const ancestors = new Set([id, ...paths.map((p) => String(p.get('ancestor')))]);
  const accessible = await native(app, user, {
    resource: 'desktopRoutes',
    action: 'listAccessible',
    query: { tree: true, sort: 'sort' },
  });
  const tabs = accessibleTabs(accessible);
  if (!tabs.some((t) => ancestors.has(t.tab)) && app.db.hasCollection('uiLayouts')) {
    const layouts = list(await native(app, user, { resource: 'uiLayouts', action: 'listAccessible' }));
    for (const layout of layouts) {
      const routes = await native(app, user, {
        resource: 'desktopRoutes',
        action: 'listAccessible',
        query: { tree: true, sort: 'sort', layout: layout.uid },
      });
      tabs.push(...accessibleTabs(routes));
      if (tabs.some((t) => ancestors.has(t.tab))) break;
    }
  }
  const tab = tabs.find((t) => ancestors.has(t.tab));
  if (!tab || (item.type === TAB_CONTEXT && id !== tab.tab)) fault('Selected tab unavailable', 403);
  if (
    app.db.hasCollection('flowModelTemplates') &&
    (await app.db.getRepository('flowModelTemplates').count({ filter: { targetUid: { $in: [...ancestors] } } }))
  )
    fault('Shared template unavailable', 403);
  let content = item.content;
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
    } catch {
      content = {};
    }
  }
  const filter = object(object(content).dataScope).filter;
  const selection: Selection = {
    uid: id,
    kind: id === tab.tab ? 'tab' : 'block',
    tabUid: tab.tab,
    pageUid: tab.page,
    ...(filter && typeof filter === 'object' ? { filter: object(filter) } : {}),
  };
  const tree = await surface(app, user, selection);
  if (tree.use === 'TableBlockModel') selection.kind = 'table';
  return selection;
}
export async function surface(app: Application, user: Principal, target: Selection) {
  const data = object(
    await native(app, user, {
      resource: 'flowSurfaces',
      action: 'get',
      query: target.kind === 'tab' ? { tabSchemaUid: target.uid } : { uid: target.uid },
    }),
  );
  const tree = object(data.tree);
  if (tree.uid !== target.uid) fault('Selected surface unavailable', 404);
  return tree;
}
function resourceOf(tree: Dict) {
  const init = object(object(object(tree.stepParams).resourceSettings).init);
  return { collection: String(init.collectionName ?? ''), dataSource: String(init.dataSourceKey ?? 'main') };
}
export { resourceOf };
const fieldOf = (column: Dict) => object(object(object(column.stepParams).fieldSettings).init).fieldPath;
function savedSettings(model: Dict) {
  const steps = object(model.stepParams),
    props = object(model.props);
  const title = object(object(steps.cardSettings).titleDescription).title ?? props.title ?? model.title;
  const groups = Object.values(steps).map(object);
  return {
    title,
    pageSize: groups.map((g) => object(g.pageSize).pageSize).find((v) => v !== undefined) ?? props.pageSize,
    showRowNumbers: object(object(steps.tableSettings).showRowNumbers).showIndex,
  };
}
const columns = (tree: Dict) => list(object(tree.subModels).columns).map(fieldOf).filter(Boolean);
async function catalogFields(app: Application, user: Principal, model: Dict) {
  const catalog = object(
    await native(app, user, {
      resource: 'flowSurfaces',
      action: 'catalog',
      post: true,
      body: { target: { uid: model.uid }, sections: ['fields'] },
    }),
  );
  return new Set(list(catalog.fields).map((field) => String(field.key)));
}
const getTarget = (tree: Dict, id: string) =>
  flatten(tree).find((n) => n.uid === id) ?? fault('Target outside selected surface', 403);
function bindings(target: Dict) {
  const group =
    target.use === 'FormSubmitActionModel'
      ? 'formTriggerWorkflowsActionSettings'
      : target.use === 'UpdateRecordActionModel'
        ? 'recordTriggerWorkflowsActionSettings'
        : fault('Workflow action unavailable');
  return list(object(object(object(target.stepParams)[group]).setTriggerWorkflows).group);
}
function gridItemsInOrder(rows: unknown): unknown[] {
  return list(rows).flatMap((row) =>
    list(row.cells).flatMap((cell) => (cell.rows ? gridItemsInOrder(cell.rows) : array(cell.items))),
  );
}

function tabTableOrder(tree: Dict, inspected: Dict[]) {
  const grid = object(object(tree.subModels).grid);
  const items = list(object(grid.subModels).items).map((model) => model.uid);
  const props = object(grid.props);
  const saved = object(object(object(grid.stepParams).gridSettings).grid);
  const layout = object(props.layout ?? saved.layout);
  const rows = object(props.rows ?? saved.rows);
  const rowIds = new Set([...array(props.rowOrder ?? saved.rowOrder), ...Object.keys(rows)]);
  const placed =
    layout.version === 2 ? gridItemsInOrder(layout.rows) : [...rowIds].flatMap((id) => array(rows[String(id)]).flat());
  const tables = new Set(inspected.filter((model) => model.type === 'TableBlockModel').map((model) => model.uid));
  return [...new Set([...placed, ...items])].filter((uid) => items.includes(uid) && tables.has(uid));
}

export async function inspect(app: Application, ctx: Context, user: Principal, sel: Selection) {
  const tree = await surface(app, user, sel);
  const models = flatten(tree);
  const result = [];
  for (const model of models) {
    const resource = resourceOf(model);
    let fields: unknown[] = [];
    if (resource.collection) {
      try {
        fields = await allowedFields(app, ctx, resource.dataSource, resource.collection, 'list');
        if (model.use === 'TableBlockModel') {
          const allowed = await catalogFields(app, user, model);
          fields = fields.filter((f) => allowed.has(String(object(f).name)) || columns(model).includes(object(f).name));
        }
      } catch {
        continue;
      }
    }
    result.push({
      uid: model.uid,
      type: model.use,
      title: savedSettings(model).title,
      ...(resource.collection
        ? { ...resource, fields, columns: columns(model).filter((c) => fields.some((f) => object(f).name === c)) }
        : {}),
    });
  }
  return {
    pageUid: sel.pageUid,
    tabUid: sel.tabUid,
    selected: sel.uid,
    models: result,
    ...(sel.kind === 'tab' ? { tableOrder: tabTableOrder(tree, result) } : {}),
  };
}
type UiOp = UiInput['operations'][number];
async function command(app: Application, ctx: Context, user: Principal, sel: Selection, tree: Dict, op: UiOp) {
  if (
    !app.acl.can({
      roles: user.actor.roles,
      resource: 'flowSurfaces',
      action: op.kind === 'bindWorkflow' ? 'configure' : op.kind === 'layout' ? 'setLayout' : op.kind,
    })
  )
    fault('Surface design denied', 403);
  const target = 'target' in op && op.target ? getTarget(tree, op.target) : tree;
  if (target !== tree && app.db.hasCollection('flowModelTemplates')) {
    const path = await app.db
      .getRepository('flowModelTreePath')
      .find({ filter: { descendant: target.uid }, fields: ['ancestor'] });
    if (
      await app.db
        .getRepository('flowModelTemplates')
        .count({ filter: { targetUid: { $in: [target.uid, ...path.map((p) => p.get('ancestor'))] } } })
    )
      fault('Shared template unavailable', 403);
  }
  if (op.kind === 'addField') {
    if (target.use !== 'TableBlockModel') fault('Choose a Table');
    const res = resourceOf(target);
    await requireFields(app, ctx, res.dataSource, res.collection, 'list', [op.field]);
    if (columns(target).includes(op.field)) return null;
    if (!(await catalogFields(app, user, target)).has(op.field)) fault('Unsupported Table field');
    return { action: 'addField', body: { target: { uid: target.uid }, fieldPath: op.field } };
  }
  if (op.kind === 'configure')
    return { action: 'configure', body: { target: { uid: target.uid }, changes: op.settings } };
  if (op.kind === 'bindWorkflow') {
    const found = object(
      await native(app, user, {
        resource: 'workflows',
        action: 'list',
        query: { filter: { key: op.workflowKey, type: 'action' }, pageSize: 1 },
      }).then((v) => list(v)[0]),
    );
    if (
      !found.id ||
      !(await app.db.getRepository('appBuilderWorkflows').count({ filter: { workflowKey: op.workflowKey } }))
    )
      fault('Workflow unavailable');
    const parent = flatten(tree)
      .filter((n) => resourceOf(n).collection && flatten(n).some((c) => c.uid === target.uid))
      .pop();
    const res = parent && resourceOf(parent);
    const wfCollection = String(object(found.config).collection ?? '');
    if (!res || wfCollection !== (res.dataSource === 'main' ? res.collection : res.dataSource + ':' + res.collection))
      fault('Selected collection mismatch');
    const existing = bindings(target);
    if (existing.some((v) => v.workflowKey === op.workflowKey)) return null;
    return {
      action: 'configure',
      body: {
        target: { uid: target.uid },
        changes: { triggerWorkflows: [...existing, { workflowKey: op.workflowKey }] },
      },
    };
  }
  if (sel.kind !== 'tab') fault('Choose a tab');
  if (op.kind === 'compose') {
    const keys = new Set(op.blocks.map((b) => b.key));
    if (keys.size !== op.blocks.length) fault('Duplicate block key');
    const blocks = [];
    for (const b of op.blocks) {
      await requireFields(app, ctx, b.dataSource, b.collection, 'list', b.fields);
      if (b.type === 'filterForm' && !b.filterTarget) fault('Filter target required');
      const newTarget = op.blocks.find((v) => v.key === b.filterTarget);
      if (b.filterTarget) {
        const r = newTarget ?? resourceOf(getTarget(tree, b.filterTarget));
        if (
          b.type !== 'filterForm' ||
          r.dataSource !== b.dataSource ||
          r.collection !== b.collection ||
          (newTarget ? newTarget.type !== 'table' : getTarget(tree, b.filterTarget).use !== 'TableBlockModel')
        )
          fault('Filter target unavailable');
      }
      blocks.push({
        key: b.key,
        type: b.type,
        resource: { collectionName: b.collection, dataSourceKey: b.dataSource },
        settings: { title: b.title },
        fields: b.fields.map((field) =>
          b.filterTarget
            ? { fieldPath: field, ...(newTarget ? { target: b.filterTarget } : { defaultTargetUid: b.filterTarget }) }
            : field,
        ),
        ...(b.type === 'filterForm'
          ? { actions: ['submit', 'reset'] }
          : b.type === 'createForm' || b.type === 'editForm'
            ? { actions: ['submit'] }
            : {}),
      });
    }
    return { action: 'compose', body: { target: { uid: sel.uid }, mode: 'append', blocks } };
  }
  const grid = object(object(tree.subModels).grid);
  const ids = list(object(grid.subModels).items)
    .map((i) => i.uid)
    .sort();
  if (!grid.uid || hash([...op.rows.flat()].sort()) !== hash(ids)) fault('Layout must include each block once');
  const rows: Dict = {},
    sizes: Dict = {};
  op.rows.forEach((row, i) => {
    const name = 'row' + (i + 1);
    rows[name] = row.map((id) => [id]);
    sizes[name] = row.map((_, j) => Math.floor(24 / row.length) + (j < 24 % row.length ? 1 : 0));
  });
  return { action: 'setLayout', body: { target: { uid: grid.uid }, rows, sizes, rowOrder: Object.keys(rows) } };
}
export async function planUi(
  app: Application,
  ctx: Context,
  user: Principal,
  sel: Selection,
  input: UiInput,
): Promise<PlanSpec> {
  const data = uiInput.parse(input);
  const tree = await surface(app, user, sel);
  for (const op of data.operations) await command(app, ctx, user, sel, tree, op);
  return {
    ops: [
      ...new Set(
        data.operations.map((op) => (op.kind === 'addField' ? ('ui.field' as const) : ('ui.design' as const))),
      ),
    ],
    domain: 'ui',
    input: data,
    selection: sel,
    before: hash(tree),
    preview: {
      pageUid: sel.pageUid,
      tabUid: sel.tabUid,
      uid: sel.uid,
      title: savedSettings(tree).title || resourceOf(tree).collection || sel.uid,
      operations: data.operations,
    },
    lock: 'ui/' + sel.tabUid,
  };
}
export async function applyUi(
  app: Application,
  ctx: Context,
  user: Principal,
  spec: PlanSpec,
  index: number,
  expected: string,
) {
  const sel = spec.selection;
  const tree = await surface(app, user, sel);
  const op = uiInput.parse(spec.input).operations[index];
  const cmd = await command(app, ctx, user, sel, tree, op);
  const refreshUid = (model: Dict) =>
    sel.kind === 'tab' ? String(object(object(model.subModels).grid).uid ?? sel.uid) : sel.uid;
  if (!cmd) return { state: 'unchanged', after: hash(tree), refreshUid: refreshUid(tree) };
  if (hash(tree) !== expected) fault('Surface changed; inspect again', 409);
  await native(app, user, { resource: 'flowSurfaces', post: true, ...cmd });
  const after = await surface(app, user, sel);
  if (op.kind === 'addField' && !columns(getTarget(after, op.target ?? sel.uid)).includes(op.field))
    fault('Surface write unverified', 409);
  if (
    op.kind === 'bindWorkflow' &&
    !bindings(getTarget(after, op.target)).some((b) => b.workflowKey === op.workflowKey)
  )
    fault('Surface write unverified', 409);
  if (op.kind === 'configure') {
    const saved = savedSettings(getTarget(after, op.target));
    if (Object.entries(op.settings).some(([key, value]) => object(saved)[key] !== value))
      fault('Surface write unverified', 409);
  }
  if (op.kind === 'layout') {
    const props = object(object(object(after.subModels).grid).props);
    if (['rows', 'sizes', 'rowOrder'].some((k) => hash(props[k]) !== hash(object(cmd.body)[k])))
      fault('Surface write unverified', 409);
  }
  const previous = new Set(flatten(tree).map((n) => n.uid));
  const added = flatten(after)
    .filter((n) => !previous.has(n.uid))
    .map((n) => n.uid);
  if (op.kind === 'compose' && added.length < op.blocks.length) fault('Surface write unverified', 409);
  return { state: 'saved', after: hash(after), refreshUid: refreshUid(after), ...(added.length ? { added } : {}) };
}
