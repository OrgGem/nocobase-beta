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
import { accessibleCollections, allowedFields, inspectCollection, requireFields } from './records';

const FILTERABLE_NEW_TYPES = new Set(['table', 'list', 'gridCard', 'kanban', 'calendar']);
const FILTERABLE_EXISTING_USES = new Set([
  'TableBlockModel',
  'ListBlockModel',
  'GridCardBlockModel',
  'KanbanBlockModel',
  'CalendarBlockModel',
]);
const SYSTEM_FIELD_NAMES = new Set([
  'id',
  'uid',
  'createdAt',
  'updatedAt',
  'deletedAt',
  'createdBy',
  'updatedBy',
  'deletedBy',
  'createdById',
  'updatedById',
  'deletedById',
]);
const NON_DISPLAY_FIELD_TYPES = new Set(['hasMany', 'belongsToMany', 'json', 'jsonb', 'array', 'virtual']);
const MIN_BUSINESS_FIELD_BLOCKS = new Set(['table', 'list', 'gridCard', 'details']);

const FIELD_CONTAINERS = new Set([
  'TableBlockModel',
  'CreateFormModel',
  'EditFormModel',
  'FormBlockModel',
  'DetailsBlockModel',
  'FilterFormBlockModel',
  'ListBlockModel',
  'GridCardBlockModel',
  'KanbanBlockModel',
]);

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
  if (!tab) fault('Selected tab unavailable', 403);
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
const fieldOf = (node: Dict) =>
  object(object(object(node.stepParams).fieldSettings).init).fieldPath ?? object(node.props).fieldPath;
function savedSettings(model: Dict) {
  const steps = object(model.stepParams),
    props = object(model.props);
  const titleDesc = object(object(steps.cardSettings).titleDescription);
  const title =
    titleDesc.title ??
    object(object(steps.filterFormSettings).displayTitle).title ??
    object(object(steps.tableColumnSettings).title).title ??
    object(object(steps.buttonSettings).general).title ??
    props.title ??
    model.title;
  const description = titleDesc.description ?? props.description;
  const label =
    object(object(steps.fieldItemSettings).label).label ??
    object(object(steps.tableColumnSettings).title).title ??
    props.label;
  const content = object(object(steps.markdownBlockSettings).editMarkdown).content ?? props.content;
  const groups = Object.values(steps).map(object);
  return {
    title,
    description,
    label,
    content,
    pageSize: groups.map((g) => object(g.pageSize).pageSize).find((v) => v !== undefined) ?? props.pageSize,
    showRowNumbers: object(object(steps.tableSettings).showRowNumbers).showIndex,
  };
}
function fieldWrapperNodes(model: Dict): Dict[] {
  const subs = object(model.subModels);
  if (model.use === 'TableBlockModel') return list(subs.columns);
  if (['ListBlockModel', 'GridCardBlockModel', 'KanbanBlockModel'].includes(String(model.use ?? ''))) {
    const itemGrid = object(object(object(subs.item).subModels).grid);
    const items = list(object(itemGrid.subModels).items);
    if (items.length) return items;
  }
  return list(object(object(subs.grid).subModels).items);
}
function fieldItems(model: Dict) {
  return fieldWrapperNodes(model)
    .map((node) => ({
      uid: String(node.uid ?? ''),
      field: String(fieldOf(node) ?? ''),
      type: String(node.use ?? ''),
      label: savedSettings(node).label ?? savedSettings(node).title,
    }))
    .filter((item) => item.uid && item.field);
}
const visibleFields = (model: Dict) => fieldItems(model).map((item) => item.field);
function unwrapActionNodes(raw: unknown): Dict[] {
  if (Array.isArray(raw)) return list(raw);
  const group = object(raw);
  if (!Object.keys(group).length) return [];
  const subs = object(group.subModels);
  if (Array.isArray(subs.items)) return list(subs.items);
  if (Array.isArray(subs.actions)) return list(subs.actions);
  return group.uid ? [group] : [];
}
function blockActions(model: Dict) {
  const subs = object(model.subModels);
  const top = unwrapActionNodes(subs.actions).map((a) => ({
    uid: String(a.uid ?? ''),
    type: String(a.use ?? ''),
    scope: 'collection' as const,
    title: savedSettings(a).title,
  }));
  const record = [
    ...unwrapActionNodes(subs.recordActions),
    ...list(subs.columns)
      .filter((col) => col.use === 'TableActionsColumnModel')
      .flatMap((col) => unwrapActionNodes(object(col.subModels).actions)),
  ].map((a) => ({
    uid: String(a.uid ?? ''),
    type: String(a.use ?? ''),
    scope: 'record' as const,
    title: savedSettings(a).title,
  }));
  return [...top, ...record].filter((a) => a.uid && a.type);
}
async function catalogBlockTypes(app: Application, user: Principal, tabUid: string): Promise<string[]> {
  try {
    const catalog = object(
      await native(app, user, {
        resource: 'flowSurfaces',
        action: 'catalog',
        post: true,
        body: { target: { uid: tabUid }, sections: ['blocks'] },
      }),
    );
    return list(catalog.blocks)
      .map((b) => String(b.type ?? b.key ?? ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}
async function catalogFields(app: Application, user: Principal, model: Dict) {
  try {
    const catalog = object(
      await native(app, user, {
        resource: 'flowSurfaces',
        action: 'catalog',
        post: true,
        body: { target: { uid: model.uid }, sections: ['fields'] },
      }),
    );
    return new Set(list(catalog.fields).map((field) => String(field.key)));
  } catch {
    return new Set<string>();
  }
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
function gridBlockOrder(tree: Dict): string[] {
  const grid = object(object(tree.subModels).grid);
  const items = list(object(grid.subModels).items)
    .map((model) => String(model.uid ?? ''))
    .filter(Boolean);
  const props = object(grid.props);
  const saved = object(object(object(grid.stepParams).gridSettings).grid);
  const layout = object(props.layout ?? saved.layout);
  const rows = object(props.rows ?? saved.rows);
  const rowIds = new Set([...array(props.rowOrder ?? saved.rowOrder), ...Object.keys(rows)]);
  const placed = (
    layout.version === 2 ? gridItemsInOrder(layout.rows) : [...rowIds].flatMap((id) => array(rows[String(id)]).flat())
  ).map(String);
  return [...new Set([...placed, ...items])].filter((id) => items.includes(id));
}
function tabTableOrder(tree: Dict, inspected: Dict[]) {
  const tables = new Set(
    inspected.filter((model) => model.type === 'TableBlockModel').map((model) => String(model.uid)),
  );
  return gridBlockOrder(tree).filter((id) => tables.has(id));
}

export async function listTabBlocks(app: Application, user: Principal, tabUid: string) {
  const sel = await selectionFor(app, user, { uid: tabUid, type: TAB_CONTEXT });
  if (sel.kind !== 'tab') fault('Selected tab unavailable', 403);
  const tree = await surface(app, user, sel);
  const items = list(object(object(object(tree.subModels).grid).subModels).items);
  const ordered = gridBlockOrder(tree)
    .map((id) => items.find((m) => String(m.uid) === id))
    .filter((m): m is Dict => Boolean(m));
  return {
    pageUid: sel.pageUid,
    tabUid: sel.tabUid,
    blocks: ordered.map((m) => {
      const res = resourceOf(m);
      const settings = savedSettings(m);
      return {
        uid: String(m.uid),
        type: String(m.use ?? ''),
        title: typeof settings.title === 'string' ? settings.title : '',
        ...(res.collection ? res : {}),
      };
    }),
  };
}

export type InspectOptions = {
  dataSource?: string;
  collection?: string;
  includeCollections?: boolean;
};

export async function inspect(
  app: Application,
  ctx: Context,
  user: Principal,
  sel: Selection,
  options: InspectOptions = {},
) {
  const tree = await surface(app, user, sel);
  const models = flatten(tree);
  const result = [];
  let hasDataBlocks = false;
  for (const model of models) {
    const resource = resourceOf(model);
    if (resource.collection) hasDataBlocks = true;
    const isFieldBlock = FIELD_CONTAINERS.has(String(model.use ?? ''));
    let fields: unknown[] = [];
    if (resource.collection) {
      try {
        fields = await allowedFields(app, ctx, resource.dataSource, resource.collection, 'list');
        if (isFieldBlock) {
          const allowed = await catalogFields(app, user, model);
          if (allowed.size) {
            const shown = visibleFields(model);
            fields = fields.filter(
              (f) => allowed.has(String(object(f).name)) || shown.includes(String(object(f).name)),
            );
          }
        }
      } catch {
        continue;
      }
    }
    const items = isFieldBlock ? fieldItems(model) : [];
    const actions = blockActions(model);
    const settings = savedSettings(model);
    result.push({
      uid: model.uid,
      type: model.use,
      title: settings.title,
      ...(settings.description ? { description: settings.description } : {}),
      ...(settings.pageSize !== undefined ? { pageSize: settings.pageSize } : {}),
      ...(settings.showRowNumbers !== undefined ? { showRowNumbers: settings.showRowNumbers } : {}),
      ...(resource.collection
        ? {
            ...resource,
            fields,
            columns: items
              .map((item) => item.field)
              .filter((c) => !fields.length || fields.some((f) => object(f).name === c.split('.')[0])),
            fieldItems: items,
          }
        : {}),
      ...(actions.length ? { actions } : {}),
    });
  }
  const shouldListCollections = sel.kind === 'tab' && (options.includeCollections === true || !hasDataBlocks);
  const availableCollections = shouldListCollections ? await accessibleCollections(app, ctx) : undefined;
  const availableBlockTypes = sel.kind === 'tab' ? await catalogBlockTypes(app, user, sel.uid) : undefined;
  const inspectedCollection = options.collection
    ? await inspectCollection(app, ctx, options.dataSource ?? 'main', options.collection)
    : undefined;
  return {
    pageUid: sel.pageUid,
    tabUid: sel.tabUid,
    selected: sel.uid,
    kind: sel.kind,
    models: result,
    ...(sel.kind === 'tab' ? { blockOrder: gridBlockOrder(tree), tableOrder: tabTableOrder(tree, result) } : {}),
    ...(availableBlockTypes?.length ? { availableBlockTypes } : {}),
    ...(availableCollections ? { availableCollections } : {}),
    ...(inspectedCollection ? { inspectedCollection } : {}),
  };
}

type UiOp = UiInput['operations'][number];
export function normalizeUiInput(input: UiInput): UiInput {
  const expanded: UiOp[] = [];
  for (const op of input.operations) {
    if (op.kind === 'addField' && op.fields) {
      for (const f of [...new Set(op.fields)])
        expanded.push({ kind: 'addField', ...(op.target ? { target: op.target } : {}), field: f });
    } else if (op.kind === 'removeField' && op.fields) {
      for (const f of [...new Set(op.fields)])
        expanded.push({ kind: 'removeField', ...(op.target ? { target: op.target } : {}), field: f });
    } else {
      expanded.push(op);
    }
  }
  return uiInput.parse({ operations: expanded });
}

function aclActionFor(op: UiOp): string {
  if (op.kind === 'bindWorkflow' || op.kind === 'configure') return 'configure';
  if (op.kind === 'layout') return 'setLayout';
  if (op.kind === 'removeField' || op.kind === 'removeNode') return 'removeNode';
  if (op.kind === 'moveField') return 'moveNode';
  if (op.kind === 'addAction') return op.scope === 'record' ? 'addRecordAction' : 'addAction';
  return op.kind;
}

async function checkNotSharedTemplate(app: Application, tree: Dict, target: Dict) {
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
}

async function command(
  app: Application,
  ctx: Context,
  user: Principal,
  sel: Selection,
  tree: Dict,
  op: UiOp,
  plannedFields?: Map<string, Set<string>>,
) {
  if (
    !app.acl.can({
      roles: user.actor.roles,
      resource: 'flowSurfaces',
      action: aclActionFor(op),
    })
  )
    fault('Surface design denied', 403);
  const target = 'target' in op && op.target ? getTarget(tree, op.target) : tree;
  await checkNotSharedTemplate(app, tree, target);
  const targetId = String(target.uid);
  const simulated = () => {
    if (!plannedFields) return undefined;
    let set = plannedFields.get(targetId);
    if (!set) {
      set = new Set(visibleFields(target));
      plannedFields.set(targetId, set);
    }
    return set;
  };

  if (op.kind === 'addField') {
    const field = op.field ?? '';
    if (!field) fault('Invalid builder input');
    if (!FIELD_CONTAINERS.has(String(target.use ?? ''))) fault('Choose a Table');
    const res = resourceOf(target);
    const baseField = field.split('.')[0];
    if (res.collection) await requireFields(app, ctx, res.dataSource, res.collection, 'list', [baseField]);
    const sim = simulated();
    if (sim ? sim.has(field) : visibleFields(target).includes(field)) return null;
    const allowed = await catalogFields(app, user, target);
    if (allowed.size && !allowed.has(field) && !allowed.has(baseField)) fault('Unsupported Table field');
    sim?.add(field);
    return { action: 'addField', body: { target: { uid: target.uid }, fieldPath: field } };
  }
  if (op.kind === 'removeField') {
    if (!FIELD_CONTAINERS.has(String(target.use ?? ''))) fault('Choose a Table');
    const items = fieldItems(target);
    const found = op.fieldUid ? items.find((i) => i.uid === op.fieldUid) : items.find((i) => i.field === op.field);
    const sim = simulated();
    if (op.field) sim?.delete(op.field);
    if (found) sim?.delete(found.field);
    if (!found) return null;
    return { action: 'removeNode', body: { target: { uid: found.uid } }, removedUid: found.uid };
  }
  if (op.kind === 'moveField') {
    if (!FIELD_CONTAINERS.has(String(target.use ?? ''))) fault('Choose a Table');
    const sim = simulated();
    if (sim) {
      if (!sim.has(op.sourceField) || !sim.has(op.targetField)) fault('Target unavailable', 404);
      if (op.sourceField === op.targetField) return null;
      return {
        action: 'moveNode',
        body: { sourceUid: op.sourceField, targetUid: op.targetField, position: op.position },
      };
    }
    const items = fieldItems(target);
    const src = items.find((i) => i.field === op.sourceField);
    const dst = items.find((i) => i.field === op.targetField);
    if (!src || !dst) fault('Target unavailable', 404);
    if (src.uid === dst.uid) return null;
    return { action: 'moveNode', body: { sourceUid: src.uid, targetUid: dst.uid, position: op.position } };
  }
  if (op.kind === 'configure') {
    if (op.settings.sorting?.length) {
      const res = resourceOf(target);
      if (res.collection) {
        const sortFields = [...new Set(op.settings.sorting.map((s) => s.field.split('.')[0]))];
        await requireFields(app, ctx, res.dataSource, res.collection, 'list', sortFields);
      }
    }
    const changes: Dict = { ...op.settings };
    if (target.use !== 'FilterFormBlockModel') delete changes.displayTitle;
    return { action: 'configure', body: { target: { uid: target.uid }, changes } };
  }
  if (op.kind === 'addAction') {
    const action = op.scope === 'record' ? 'addRecordAction' : 'addAction';
    return {
      action,
      body: {
        target: { uid: target.uid },
        type: op.actionType,
        ...(op.title ? { settings: { title: op.title } } : {}),
      },
    };
  }
  if (op.kind === 'removeNode') {
    if (op.target === tree.uid) fault('Target outside selected surface', 403);
    return { action: 'removeNode', body: { target: { uid: target.uid } }, removedUid: String(target.uid) };
  }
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
      if (b.type === 'markdown') {
        blocks.push({
          key: b.key,
          type: 'markdown',
          settings: { title: b.title, ...(b.content ? { content: b.content } : {}) },
        });
        continue;
      }
      if (b.type === 'iframe') {
        blocks.push({
          key: b.key,
          type: 'iframe',
          settings: { title: b.title, mode: 'url', url: b.url, ...(b.height ? { height: b.height } : {}) },
        });
        continue;
      }
      const collection = b.collection ?? '';
      const allowed = await allowedFields(app, ctx, b.dataSource, collection, 'list');
      if (!allowed.length) fault('Field access denied', 403);
      const eligibleBusiness = allowed
        .filter((f) => !SYSTEM_FIELD_NAMES.has(f.name) && !NON_DISPLAY_FIELD_TYPES.has(String(f.type ?? '')))
        .map((f) => f.name);

      if (b.type === 'calendar') {
        const titleField =
          b.titleField ??
          eligibleBusiness.find((name) =>
            ['string', 'text'].includes(String(allowed.find((a) => a.name === name)?.type ?? '')),
          ) ??
          eligibleBusiness[0] ??
          allowed[0].name;
        const startField =
          b.startField ??
          allowed.find(
            (a) =>
              ['date', 'datetime', 'datetimeTz', 'datetimeNoTz'].includes(String(a.type ?? '')) ||
              ['datetime', 'date', 'createdAt'].includes(String(a.interface ?? '')),
          )?.name;
        if (!startField) fault('Calendar requires a date field');
        const checkList = [titleField, startField, b.endField, b.colorField].filter((v): v is string => Boolean(v));
        await requireFields(app, ctx, b.dataSource, collection, 'list', checkList);
        blocks.push({
          key: b.key,
          type: 'calendar',
          resource: { collectionName: collection, dataSourceKey: b.dataSource },
          settings: {
            title: b.title,
            titleField,
            startField,
            ...(b.endField ? { endField: b.endField } : {}),
            ...(b.colorField ? { colorField: b.colorField } : {}),
            ...(b.defaultView ? { defaultView: b.defaultView } : {}),
          },
          ...(b.actions ? { actions: b.actions } : {}),
        });
        continue;
      }

      let fields = b.fields ? [...b.fields] : [];
      if (fields.length) {
        await requireFields(
          app,
          ctx,
          b.dataSource,
          collection,
          'list',
          fields.map((f) => f.split('.')[0]),
        );
      } else {
        const defaultCount = b.type === 'filterForm' ? 3 : 4;
        fields = eligibleBusiness.length
          ? eligibleBusiness.slice(0, defaultCount)
          : allowed.slice(0, 3).map((f) => f.name);
      }

      if (MIN_BUSINESS_FIELD_BLOCKS.has(b.type) && eligibleBusiness.length >= 3) {
        let businessCount = fields.filter((f) => !SYSTEM_FIELD_NAMES.has(f.split('.')[0])).length;
        for (const candidate of eligibleBusiness) {
          if (businessCount >= 3) break;
          if (!fields.some((f) => f.split('.')[0] === candidate)) {
            fields.push(candidate);
            businessCount += 1;
          }
        }
      }

      let groupField = b.groupField;
      if (b.type === 'kanban') {
        if (!groupField) {
          groupField = allowed.find(
            (a) =>
              (Array.isArray(a.enum) && a.enum.length > 0) ||
              ['select', 'radioGroup'].includes(String(a.interface ?? '')),
          )?.name;
        }
        if (!groupField) fault('Kanban requires a select/enum groupField');
        await requireFields(app, ctx, b.dataSource, collection, 'list', [groupField]);
      }

      let resolvedFilterTarget = b.filterTarget;
      if (b.type === 'filterForm' && !resolvedFilterTarget) {
        const siblingMatches = op.blocks.filter(
          (v) =>
            v.key !== b.key &&
            FILTERABLE_NEW_TYPES.has(v.type) &&
            v.dataSource === b.dataSource &&
            v.collection === collection,
        );
        if (siblingMatches.length === 1) {
          resolvedFilterTarget = siblingMatches[0].key;
        } else if (siblingMatches.length === 0) {
          const existingMatches = list(object(object(tree.subModels).grid).subModels?.items).filter((node) => {
            if (!FILTERABLE_EXISTING_USES.has(String(node.use ?? ''))) return false;
            const res = resourceOf(node);
            return res.dataSource === b.dataSource && res.collection === collection;
          });
          if (existingMatches.length === 1) resolvedFilterTarget = String(existingMatches[0].uid);
        }
      }
      if (b.type === 'filterForm' && !resolvedFilterTarget) fault('Filter target required');
      const newTarget = resolvedFilterTarget ? op.blocks.find((v) => v.key === resolvedFilterTarget) : undefined;
      if (resolvedFilterTarget) {
        const existingNode = newTarget ? undefined : getTarget(tree, resolvedFilterTarget);
        const r = newTarget ?? resourceOf(existingNode ?? {});
        if (
          b.type !== 'filterForm' ||
          r.dataSource !== b.dataSource ||
          r.collection !== collection ||
          (newTarget
            ? !FILTERABLE_NEW_TYPES.has(newTarget.type)
            : !FILTERABLE_EXISTING_USES.has(String(existingNode?.use ?? '')))
        )
          fault('Filter target unavailable');
      }
      blocks.push({
        key: b.key,
        type: b.type,
        resource: { collectionName: collection, dataSourceKey: b.dataSource },
        settings: {
          title: b.title,
          ...(b.type === 'kanban' && groupField ? { groupField } : {}),
        },
        fields: fields.map((field) =>
          resolvedFilterTarget
            ? {
                fieldPath: field,
                ...(newTarget ? { target: resolvedFilterTarget } : { defaultTargetUid: resolvedFilterTarget }),
              }
            : field,
        ),
        ...(b.actions
          ? { actions: b.actions }
          : b.type === 'filterForm'
            ? { actions: ['submit', 'reset'] }
            : b.type === 'createForm' || b.type === 'editForm'
              ? { actions: ['submit'] }
              : {}),
        ...(b.recordActions ? { recordActions: b.recordActions } : {}),
      });
    }
    let composeLayout: Dict | undefined;
    if (op.rows?.length) {
      const existingIds = new Set(
        list(object(object(object(tree.subModels).grid).subModels).items)
          .map((i) => String(i.uid ?? ''))
          .filter(Boolean),
      );
      const flat = op.rows.flat();
      const seen = new Set<string>();
      for (const cellKey of flat) {
        if ((!keys.has(cellKey) && !existingIds.has(cellKey)) || seen.has(cellKey)) {
          fault('Layout must include each block once');
        }
        seen.add(cellKey);
      }
      composeLayout = { rows: op.rows };
    }
    return {
      action: 'compose',
      body: {
        target: { uid: sel.uid },
        mode: 'append',
        blocks,
        ...(composeLayout ? { layout: composeLayout } : {}),
      },
    };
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
  const data = normalizeUiInput(uiInput.parse(input));
  const tree = await surface(app, user, sel);
  const plannedFields = new Map<string, Set<string>>();
  for (const op of data.operations) await command(app, ctx, user, sel, tree, op, plannedFields);
  return {
    ops: [
      ...new Set(
        data.operations.map((op) =>
          op.kind === 'addField' || op.kind === 'removeField' || op.kind === 'moveField'
            ? ('ui.field' as const)
            : ('ui.design' as const),
        ),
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
  if (!sel) fault('Selected surface unavailable', 404);
  const tree = await surface(app, user, sel);
  const op = normalizeUiInput(uiInput.parse(spec.input)).operations[index];
  const cmd = await command(app, ctx, user, sel, tree, op);
  const refreshUid = (model: Dict) =>
    sel.kind === 'tab' ? String(object(object(model.subModels).grid).uid ?? sel.uid) : sel.uid;
  if (!cmd) return { state: 'unchanged', after: hash(tree), refreshUid: refreshUid(tree) };
  if (hash(tree) !== expected) fault('Surface changed; inspect again', 409);
  const { removedUid, ...call } = cmd as { action: string; body: Dict; removedUid?: string };
  await native(app, user, { resource: 'flowSurfaces', post: true, ...call });
  let after = await surface(app, user, sel);
  if (op.kind === 'compose') {
    const prevGridIds = new Set(
      list(object(object(object(tree.subModels).grid).subModels).items).map((n) => String(n.uid)),
    );
    const newGridItems = list(object(object(object(after.subModels).grid).subModels).items).filter(
      (n) => !prevGridIds.has(String(n.uid)),
    );
    let patchedTitles = false;
    for (let idx = 0; idx < op.blocks.length; idx++) {
      const createdNode = newGridItems[idx];
      const desiredTitle = op.blocks[idx]?.title;
      if (
        createdNode?.uid &&
        desiredTitle &&
        op.blocks[idx].type !== 'markdown' &&
        op.blocks[idx].type !== 'iframe' &&
        savedSettings(createdNode).title !== desiredTitle
      ) {
        try {
          await native(app, user, {
            resource: 'flowSurfaces',
            action: 'configure',
            post: true,
            body: { target: { uid: createdNode.uid }, changes: { title: desiredTitle } },
          });
          patchedTitles = true;
        } catch {
          // Keep composed block if block type does not expose a title configureOption.
        }
      }
    }
    if (patchedTitles) after = await surface(app, user, sel);
  }
  const resolvedUid = 'target' in op && op.target ? op.target : sel.uid;
  if (op.kind === 'addField' && op.field && !visibleFields(getTarget(after, resolvedUid)).includes(op.field))
    fault('Surface write unverified', 409);
  if (
    (op.kind === 'removeField' || op.kind === 'removeNode') &&
    removedUid &&
    flatten(after).some((n) => n.uid === removedUid)
  )
    fault('Surface write unverified', 409);
  if (op.kind === 'moveField') {
    const ordered = visibleFields(getTarget(after, resolvedUid));
    const srcAt = ordered.indexOf(op.sourceField);
    const dstAt = ordered.indexOf(op.targetField);
    if (srcAt < 0 || dstAt < 0 || (op.position === 'before' ? srcAt > dstAt : srcAt < dstAt))
      fault('Surface write unverified', 409);
  }
  if (
    op.kind === 'bindWorkflow' &&
    !bindings(getTarget(after, op.target)).some((b) => b.workflowKey === op.workflowKey)
  )
    fault('Surface write unverified', 409);
  if (op.kind === 'configure') {
    const saved = savedSettings(getTarget(after, resolvedUid));
    const directKeys = ['title', 'description', 'pageSize', 'showRowNumbers', 'content'] as const;
    for (const key of directKeys) {
      if (op.settings[key] !== undefined && saved[key] !== undefined && saved[key] !== op.settings[key]) {
        fault('Surface write unverified', 409);
      }
    }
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
  if (op.kind === 'addAction' && added.length < 1) fault('Surface write unverified', 409);
  return {
    state: 'saved',
    after: hash(after),
    refreshUid: refreshUid(after),
    ...(sel.kind === 'tab' ? { tabUid: sel.tabUid } : {}),
    ...(added.length ? { added } : {}),
    ...(removedUid ? { removed: [removedUid] } : {}),
  };
}
