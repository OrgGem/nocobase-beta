/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Application } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import type { Model, Transaction } from '@nocobase/database';
import Workflow, { Instruction, JOB_STATUS } from '@nocobase/plugin-workflow';
import type { FlowNodeModel, Processor, JobModel } from '@nocobase/plugin-workflow';
import { joinCollectionName } from '@nocobase/data-source-manager';
import cronParser from 'cron-parser';
import { list, object, RECORD_NODE } from '../shared/constants';
import type { Dict } from '../shared/constants';
import { fault, hash, filterFor, grantInput, recordNode, workflowInput } from './contracts';
import type { Grant, NodeSpec, RecordNode, Actor, WorkflowInput, PlanSpec } from './contracts';
import { native, originatingAction, fieldsAllowed } from './native';
import type { Principal } from './native';
import { collectionInfo, requireFields, workflowRecord } from './records';

type Draft = Extract<WorkflowInput, { mode: 'draft' }>;
const engine = (app: Application) => app.pm.get('workflow') as Workflow;
const workflowRepo = (app: Application) => app.db.getRepository('appBuilderWorkflows');
const managed = (app: Application, id: unknown) => workflowRepo(app).findOne({ filterByTk: String(id) });
const rowId = (v: unknown) => String(object(v).id ?? fault('Workflow unavailable', 404));
export function validateNodes(nodes: NodeSpec[]) {
  const seen = new Map<string, NodeSpec>(),
    slots = new Set<string>();
  for (const n of nodes) {
    if (
      seen.has(n.key) ||
      (n.after && !seen.has(n.after)) ||
      (n.branch != null && seen.get(n.after)?.type !== 'condition') ||
      seen.get(n.after)?.type === 'end'
    )
      fault('Invalid workflow graph');
    const slot = (n.after ?? '') + '/' + (n.branch ?? 'main');
    if (slots.has(slot)) fault('Invalid workflow graph');
    slots.add(slot);
    if (n.type === 'condition') {
      let ancestor = seen.get(n.after);
      while (ancestor && ancestor.key !== n.sourceNode) ancestor = seen.get(ancestor.after);
      if (ancestor?.type !== 'record' || ancestor.record.action !== 'get' || !ancestor.record.fields.includes(n.field))
        fault('Invalid condition source');
    }
    seen.set(n.key, n);
  }
}
function nodeBody(n: NodeSpec): Dict {
  if (n.type === 'record') return { key: n.key, type: RECORD_NODE, title: n.title, config: n.record };
  if (n.type === 'end') return { key: n.key, type: 'end', title: n.title, config: { endStatus: JOB_STATUS.RESOLVED } };
  return {
    key: n.key,
    type: 'condition',
    title: n.title,
    config: {
      rejectOnFalse: false,
      calculation: {
        calculator: 'equal',
        operands: ['{{$jobsMapByNodeKey.' + n.sourceNode + '.' + n.field + '}}', n.equals],
      },
    },
  };
}
function triggerConfig(t: Draft['trigger']) {
  if (t.type === 'action') return { collection: joinCollectionName(t.dataSource, t.collection) };
  if (t.type === 'webhook') return { request: { body: t.variables.map((key) => ({ key, _var: key })) } };
  return {
    mode: 0,
    startsOn: t.startsOn,
    ...(t.repeat ? { repeat: t.repeat } : {}),
    ...(t.limit ? { limit: t.limit } : {}),
  };
}
function declaration(value: unknown): Draft {
  const parsed = workflowInput.parse(value);
  if (parsed.mode !== 'draft') fault('Workflow declaration unavailable');
  validateNodes(parsed.nodes);
  return parsed;
}
function requireTrigger(app: Application, type: Draft['trigger']['type']) {
  const trigger = engine(app)?.triggers.get(type);
  const official = type === 'webhook' ? app.pm.get('workflow-webhook') : undefined;
  if (
    !trigger ||
    (type === 'webhook' &&
      (!official?.enabled || official.options?.packageName !== '@nocobase/plugin-workflow-webhook'))
  )
    fault('Native workflow trigger unavailable');
  return trigger;
}
export function graphMatches(def: Draft, wf: Dict, nodes: Dict[]) {
  if (
    wf.type !== def.trigger.type ||
    hash(wf.config) !== hash(triggerConfig(def.trigger)) ||
    (def.trigger.type === 'action' && !wf.sync) ||
    nodes.length !== def.nodes.length
  )
    return false;
  return def.nodes.every((n) => {
    const found = nodes.find((item) => item.key === n.key);
    if (!found || found.type !== nodeBody(n).type || hash(found.config ?? {}) !== hash(nodeBody(n).config))
      return false;
    const upstream = nodes.find((item) => String(item.id) === String(found.upstreamId));
    const downstream = nodes.find((item) => String(item.id) === String(found.downstreamId));
    if ((found.upstreamId != null && !upstream) || (found.downstreamId != null && !downstream)) return false;
    const intended = def.nodes.find((child) => child.after === n.key && child.branch == null);
    return (
      (upstream?.key ?? null) === (n.after ?? null) &&
      (found.branchIndex ?? null) === (n.branch ?? null) &&
      (downstream?.key ?? null) === (intended?.key ?? null)
    );
  });
}
async function loadGraph(app: Application, id: unknown, wfOverride?: Dict) {
  const model = await app.db.getRepository('workflows').findOne({ filterByTk: String(id) });
  const declarationRow = await managed(app, id);
  if (!model || !declarationRow) fault('Managed workflow required', 403);
  const def = declaration(declarationRow.get('definition'));
  requireTrigger(app, def.trigger.type);
  const nodes = (await app.db.getRepository('flow_nodes').find({ filter: { workflowId: id } })).map((n) => n.toJSON());
  const wf = wfOverride ?? model.toJSON();
  if (String(declarationRow.get('workflowKey')) !== String(wf.key) || !graphMatches(def, wf, nodes))
    fault('Workflow graph changed', 409);
  return { def, wf, digest: hash([def, wf.key, String(wf.id)]) };
}
export function grantRuleFor(grant: Grant, n: RecordNode) {
  const fields = n.action === 'get' ? n.fields : Object.keys(n.values);
  return (
    grant.rules.find(
      (rule) =>
        rule.dataSource === n.dataSource &&
        rule.collection === n.collection &&
        rule.action === n.action &&
        fields.every((field) => rule.fields.includes(field)),
    ) ?? fault('Delegated grant insufficient', 403)
  );
}
async function delegation(app: Application, key: string, def: Draft) {
  const row = await app.db.getRepository('appBuilderGrants').findOne({ filterByTk: key });
  if (!row) fault('Delegated grant required', 403);
  const grant = grantInput.parse(row.get('spec'));
  if (!grant.enabled || def.trigger.type === 'action' || !grant.triggers.includes(def.trigger.type))
    fault('Delegated grant insufficient', 403);
  for (const n of def.nodes) if (n.type === 'record') grantRuleFor(grant, n.record);
  const token = app.environment.getVariables()[grant.secretRef] ?? process.env[grant.secretRef];
  if (typeof token !== 'string' || !token) fault('Delegated credential unavailable', 403);
  const user: Principal = {
    actor: { id: String(grant.userId), role: grant.role, roles: [grant.role] },
    headers: { authorization: 'Bearer ' + token },
    source: 'delegated',
  };
  await native(app, user, { resource: 'roles', action: 'check' });
  for (const n of def.nodes) {
    if (n.type !== 'record') continue;
    const r = n.record;
    const rule = grantRuleFor(grant, r);
    const info = collectionInfo(app, r.dataSource, r.collection);
    const required = r.action === 'get' ? r.fields : Object.keys(r.values);
    const view = info.ds.acl.can({ roles: [grant.role], resource: r.collection, action: 'list' });
    const permission = info.ds.acl.can({
      roles: [grant.role],
      resource: r.collection,
      action: r.action === 'get' ? 'list' : 'update',
    });
    if (!view || !permission) fault('Delegated grant insufficient', 403);
    fieldsAllowed(view.params ?? {}, [info.key, ...required, ...rule.where.map((c) => c.field)], 'list');
    fieldsAllowed(permission.params ?? {}, required, r.action);
  }
  return { grant, user };
}
async function authorizeDraft(app: Application, ctx: Context, def: Draft) {
  const trigger = requireTrigger(app, def.trigger.type);
  if (def.trigger.type === 'schedule' && typeof def.trigger.repeat === 'string') {
    try {
      cronParser.parseExpression(def.trigger.repeat, { currentDate: def.trigger.startsOn }).next();
    } catch {
      fault('Invalid workflow trigger');
    }
  }
  if (trigger.validateConfig?.(triggerConfig(def.trigger))) fault('Invalid workflow trigger');
  if (def.trigger.type === 'action') collectionInfo(app, def.trigger.dataSource, def.trigger.collection);
  validateNodes(def.nodes);
  for (const n of def.nodes) {
    if (n.type !== 'record') continue;
    const r = n.record;
    const fields = r.action === 'get' ? r.fields : Object.keys(r.values);
    await requireFields(app, ctx, r.dataSource, r.collection, 'list', fields);
    if (r.action === 'update') await requireFields(app, ctx, r.dataSource, r.collection, 'update', fields);
    if (r.eventKeyField) {
      if (
        def.trigger.type === 'schedule' ||
        (def.trigger.type === 'webhook' && !def.trigger.variables.includes(r.eventKeyField))
      )
        fault('Event key unavailable');
      if (def.trigger.type === 'action')
        await requireFields(app, ctx, def.trigger.dataSource, def.trigger.collection, 'list', [r.eventKeyField]);
    }
  }
}
const readWorkflow = async (app: Application, user: Principal, id: unknown) =>
  object(
    await native(app, user, {
      resource: 'workflows',
      action: 'get',
      query: { filterByTk: id, appends: ['nodes', 'versionStats'] },
    }),
  );
export async function planWorkflow(
  app: Application,
  ctx: Context,
  user: Principal,
  input: WorkflowInput,
): Promise<PlanSpec> {
  const data = workflowInput.parse(input);
  const id = data.mode === 'enable' ? data.workflowId : data.sourceId;
  let key = '',
    signature = '';
  if (id != null) {
    const wf = await readWorkflow(app, user, id);
    const live = await loadGraph(app, id);
    signature = hash([live.digest, wf.enabled]);
    key = String(wf.key);
    if (data.mode === 'enable') {
      await authorizeDraft(app, ctx, live.def);
      if (live.def.trigger.type !== 'action') await delegation(app, key, live.def);
    } else if (wf.type !== data.trigger.type) fault('Create a new workflow for another trigger type');
  }
  if (data.mode === 'draft') await authorizeDraft(app, ctx, data);
  const requiredAction = data.mode === 'enable' ? 'update' : id == null ? 'create' : 'revision';
  if (!app.acl.can({ roles: user.actor.roles, resource: 'workflows', action: requiredAction }))
    fault('Native action denied', 403);
  return {
    ops: [data.mode === 'enable' ? 'workflow.enable' : 'workflow.save'],
    domain: 'workflow',
    input: data,
    before: signature,
    preview: { ...data, workflowKey: key || undefined },
    lock: 'workflow/' + (key || hash(data)),
  };
}
export async function applyWorkflow(
  app: Application,
  ctx: Context,
  user: Principal,
  spec: PlanSpec,
  planId: string,
  checkpoint: (artifact: Dict) => Promise<void>,
) {
  const data = workflowInput.parse(spec.input);
  const current = await planWorkflow(app, ctx, user, data);
  if (current.before !== spec.before) {
    if (data.mode === 'enable') {
      const live = await loadGraph(app, data.workflowId);
      if (live.wf.enabled && hash([live.digest, false]) === spec.before)
        return { state: 'enabled', workflowId: data.workflowId, workflowKey: live.wf.key };
    }
    fault('Workflow graph changed', 409);
  }
  if (data.mode === 'enable') {
    const id = data.workflowId;
    await native(app, user, {
      resource: 'workflows',
      action: 'update',
      post: true,
      query: { filterByTk: id },
      body: { enabled: true },
    });
    const wf = await readWorkflow(app, user, id);
    if (!wf.enabled) fault('Workflow write unverified', 409);
    return { state: 'enabled', workflowId: id, workflowKey: wf.key };
  }
  const source = data.sourceId == null ? undefined : await readWorkflow(app, user, data.sourceId);
  const key = source ? String(source.key) : 'ab' + hash(planId).slice(0, 24);
  const marker = 'Atlas draft ' + planId;
  const filter = { key, description: marker };
  const existing = list(
    await native(app, user, { resource: 'workflows', action: 'list', query: { filter, pageSize: 1 } }),
  )[0];
  let id = existing?.id;
  if (!id) {
    const body = {
      key,
      title: data.title,
      description: marker,
      type: data.trigger.type,
      config: triggerConfig(data.trigger),
      enabled: false,
      sync: data.trigger.type === 'action',
    };
    const result = source
      ? await native(app, user, {
          resource: 'workflows',
          action: 'revision',
          post: true,
          query: { filterByTk: source.id, filter: { key } },
          body: { description: marker, title: data.title, enabled: false },
        })
      : await native(app, user, { resource: 'workflows', action: 'create', post: true, body });
    id = rowId(result);
  }
  await checkpoint({ workflowId: String(id), workflowKey: key });
  await workflowRepo(app).updateOrCreate({
    filterKeys: ['id'],
    values: { id: String(id), workflowKey: key, workflowId: String(id), definition: data },
  });
  const wf = await readWorkflow(app, user, id);
  if (wf.enabled || wf.key !== key || wf.description !== marker) fault('Workflow graph changed', 409);
  const nodeResource = 'workflows/' + encodeURIComponent(String(id)) + '/nodes';
  if (!graphMatches(data, wf, list(wf.nodes))) {
    // Native revision copies nodes. Remove leaves first inside the disabled draft, then rebuild in dependency order.
    const old = list(wf.nodes);
    while (old.length) {
      const index = old.findIndex(
        (node) => !old.some((n) => n.upstreamId != null && String(n.upstreamId) === String(node.id)),
      );
      if (index < 0) fault('Invalid workflow graph');
      await native(app, user, {
        resource: nodeResource,
        action: 'destroy',
        post: true,
        query: { filterByTk: old[index].id },
      });
      old.splice(index, 1);
    }
    if (hash(wf.config) !== hash(triggerConfig(data.trigger)))
      await native(app, user, {
        resource: 'workflows',
        action: 'update',
        post: true,
        query: { filterByTk: id },
        body: { config: triggerConfig(data.trigger) },
      });
    const ids = new Map<string, string>();
    for (const node of data.nodes) {
      const saved = await native(app, user, {
        resource: nodeResource,
        action: 'create',
        post: true,
        body: { ...nodeBody(node), upstreamId: ids.get(node.after) ?? null, branchIndex: node.branch ?? null },
      });
      ids.set(node.key, rowId(saved));
    }
  }
  await loadGraph(app, id);
  return { state: 'draft', workflowKey: key, workflowId: String(id), nodes: data.nodes.length };
}
export class BuilderRecordInstruction extends Instruction {
  validateConfig(config: Dict) {
    return recordNode.safeParse(config).success ? null : { config: 'Invalid record action' };
  }
  async run(node: FlowNodeModel, _previous: JobModel, processor: Processor) {
    const app = this.workflow.app;
    try {
      const { execution } = processor;
      const { def, wf, digest } = await loadGraph(app, node.workflowId);
      const receipt = await app.db.getRepository('appBuilderExecutions').findOne({ filterByTk: String(execution.id) });
      if (
        !receipt ||
        receipt.get('graphHash') !== digest ||
        receipt.get('workflowKey') !== wf.key ||
        execution.manually
      )
        fault('Execution actor unavailable', 403);
      const record = recordNode.parse(node.config);
      let user: Principal,
        filter: Dict = {};
      const input = object(execution.context);
      if (def.trigger.type === 'action') {
        const actor = receipt.get('actor') as Actor;
        if (!actor?.id) fault('Execution actor unavailable', 403);
        user = { actor, source: 'execution', headers: {} };
      } else {
        const delegated = await delegation(app, String(wf.key), def);
        user = delegated.user;
        filter = filterFor(grantRuleFor(delegated.grant, record).where);
      }
      let event = object(input.body);
      if (def.trigger.type === 'action' && record.eventKeyField) {
        const key = receipt.get('sourceKey');
        if (typeof key !== 'string' && typeof key !== 'number') fault('Event key unavailable');
        event = await workflowRecord(
          app,
          user,
          {
            dataSource: def.trigger.dataSource,
            collection: def.trigger.collection,
            action: 'get',
            key,
            fields: [record.eventKeyField],
          },
          {},
        );
      }
      const result = await workflowRecord(app, user, record, event, filter);
      return { status: JOB_STATUS.RESOLVED, result };
    } catch (error) {
      return {
        status: JOB_STATUS.ERROR,
        result: error instanceof Error ? error.message : 'Workflow execution rejected',
      };
    }
  }
}
export function installWorkflow(app: Application) {
  const plugin = engine(app);
  if (!plugin) return;
  plugin.registerInstruction(RECORD_NODE, BuilderRecordInstruction);
  const receipts = new WeakMap<Model, Dict>();
  app.db.on('workflows.beforeSave', async (model: Model) => {
    if (!model.get('enabled')) return;
    if (!(await workflowRepo(app).count({ filter: { workflowKey: model.get('key') } }))) return;
    const { def } = await loadGraph(app, model.get('id'), model.toJSON());
    if (def.trigger.type !== 'action') await delegation(app, String(model.get('key')), def);
  });
  // Reject edits to a running managed graph, including writes through the native node editor.
  const protect = async (node: Model) => {
    const id = node.get('workflowId');
    if (!id || !(await managed(app, id))) return;
    if (await app.db.getRepository('workflows').count({ filter: { id, enabled: true } }))
      fault('Edit a disabled revision', 409);
  };
  app.db.on('flow_nodes.beforeSave', protect);
  app.db.on('flow_nodes.beforeDestroy', protect);
  app.db.on('executions.beforeCreate', async (execution: Model) => {
    const id = execution.get('workflowId');
    if (!(await workflowRepo(app).count({ filter: { workflowKey: execution.get('key') } }))) return;
    const { def, wf, digest } = await loadGraph(app, id);
    if (!wf.enabled || execution.get('manually') || execution.get('parentExecutionId'))
      fault('Execution actor unavailable', 403);
    let actor: Actor | undefined, sourceKey: unknown;
    if (def.trigger.type === 'action') {
      const origin = originatingAction.getStore();
      const event = object(execution.get('context'));
      if (
        !origin ||
        origin.collection !== def.trigger.collection ||
        origin.dataSource !== def.trigger.dataSource ||
        origin.actor.id !== String(object(event.user).id) ||
        origin.actor.role !== event.roleName
      )
        fault('Execution actor unavailable', 403);
      actor = origin.actor;
      const info = collectionInfo(app, origin.dataSource, origin.collection);
      sourceKey = object(event.data)[info.key];
    } else await delegation(app, String(wf.key), def);
    // Native execution IDs may be assigned by the database. Persist in the same transaction after insert.
    receipts.set(execution, { actor, sourceKey, workflowKey: wf.key, graphHash: digest });
  });
  app.db.on('executions.afterCreate', async (execution: Model, options: { transaction?: Transaction }) => {
    const receipt = receipts.get(execution);
    if (receipt)
      await app.db
        .getRepository('appBuilderExecutions')
        .create({ values: { id: String(execution.get('id')), ...receipt }, transaction: options?.transaction });
    receipts.delete(execution);
  });
  app.db.on('executions.afterDestroy', async (execution: Model, options: { transaction?: Transaction }) => {
    await app.db
      .getRepository('appBuilderExecutions')
      .destroy({ filterByTk: String(execution.get('id')), transaction: options?.transaction });
  });
}
