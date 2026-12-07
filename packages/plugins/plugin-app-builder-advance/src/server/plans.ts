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
import type { Model } from '@nocobase/database';
import { randomUUID } from 'node:crypto';
import { list, object, TAB_CONTEXT, TOOLS } from '../shared/constants';
import type { Dict, Decision } from '../shared/constants';
import { defaultDecision, fault, hash, policy, uiInput, rowInput, workflowInput } from './contracts';
import type { PlanSpec } from './contracts';
import { principal, native, toolTurns } from './native';
import type { Principal } from './native';
import { applyRecord, planRecords, requireFields } from './records';
import { applyUi, inspect, planUi, resourceOf, selectionFor, surface } from './surfaces';
import { applyWorkflow, planWorkflow } from './workflows';
import { Op } from '@nocobase/database';

type Chat = { session: string; turn: string; item?: Dict };
export function surfaceAttachments(context: unknown) {
  return list(context).filter(
    (item) =>
      (item.type === TAB_CONTEXT || item.type === 'flow-model') && typeof item.uid === 'string' && item.uid.length > 0,
  );
}

export async function resolveSurfaceItems(
  app: Application,
  context: unknown,
  strict = false,
): Promise<Dict | undefined> {
  const seen = new Set<string>();
  const unique: Dict[] = [];
  for (const item of surfaceAttachments(context)) {
    const key = String(item.type) + ':' + String(item.uid);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  if (!unique.length) return undefined;
  if (unique.length === 1) return unique[0];
  if (unique.length === 2) {
    const flowItem = unique.find((i) => i.type === 'flow-model');
    const tabItem = unique.find((i) => i.type === TAB_CONTEXT);
    if (flowItem && tabItem) {
      if (flowItem.uid === tabItem.uid) return flowItem;
      if (app.db.hasCollection('flowModelTreePath')) {
        const flowPaths = await app.db
          .getRepository('flowModelTreePath')
          .find({ filter: { descendant: flowItem.uid }, fields: ['ancestor'] });
        const flowAncestors = new Set([String(flowItem.uid), ...flowPaths.map((p) => String(p.get('ancestor')))]);
        if (flowAncestors.has(String(tabItem.uid))) return flowItem;
        const tabPaths = await app.db
          .getRepository('flowModelTreePath')
          .find({ filter: { descendant: tabItem.uid }, fields: ['ancestor'] });
        const tabAncestors = new Set([String(tabItem.uid), ...tabPaths.map((p) => String(p.get('ancestor')))]);
        if (tabAncestors.has(String(flowItem.uid))) return tabItem;
      }
      return unique[unique.length - 1];
    }
  }
  if (strict) fault('Attach a single block or tab');
  return undefined;
}

async function uiAttachment(app: Application, chat: Chat): Promise<Dict | undefined> {
  if (chat.item) return chat.item;
  // Remember the most recently attached block (Pick block) or tab/block selection across follow-up turns.
  let before = chat.turn;
  const limit = 32;
  for (;;) {
    const messages = await app.db.getRepository('aiMessages').find({
      filter: { sessionId: chat.session, role: 'user', messageId: { $lt: before } },
      sort: ['-messageId'],
      fields: ['messageId', 'workContext'],
      limit,
    });
    for (const message of messages) {
      const items = surfaceAttachments(message.get('workContext'));
      if (items.length) return resolveSurfaceItems(app, items, false);
    }
    if (messages.length < limit) return;
    before = String(messages[messages.length - 1].get('messageId'));
  }
}

async function employeeHasBuilderTools(app: Application, username: unknown): Promise<boolean> {
  if (username === 'atlas') return true;
  if (typeof username !== 'string' || !username || !app.db.hasCollection('aiEmployees')) return false;
  const record = await app.db.getRepository('aiEmployees').findOne({ filter: { username } });
  if (!record) return false;
  const configured = list(object(record.get('skillSettings')).tools);
  const names = new Set<string>(TOOLS);
  return configured.some((tool) => typeof tool.name === 'string' && names.has(tool.name));
}

async function chatContext(
  app: Application,
  user: Principal,
  session: unknown,
  boundTurn?: string,
  beforeMessage?: unknown,
): Promise<Chat> {
  if (typeof session !== 'string' || !session || session.length > 180) fault('Atlas conversation required');
  const conv = await app.db.getRepository('aiConversations').findOne({
    filter: { sessionId: session, userId: user.actor.id },
  });
  if (!conv) fault('Conversation unavailable', 403);
  const hasEmployeeColumn = Boolean(app.db.getModel('aiConversations')?.rawAttributes?.aiEmployeeUsername);
  if (hasEmployeeColumn) {
    const employeeName = conv.get('aiEmployeeUsername');
    if (!employeeName || !(await employeeHasBuilderTools(app, employeeName))) fault('Atlas conversation required', 403);
  }
  const turn = await app.db.getRepository('aiMessages').findOne({
    filter: {
      sessionId: session,
      role: 'user',
      ...(boundTurn ? { messageId: boundTurn } : beforeMessage ? { messageId: { $lte: beforeMessage } } : {}),
    },
    sort: ['-messageId'],
    fields: ['messageId', 'workContext'],
  });
  if (!turn) fault('Atlas conversation required');
  const attached = await resolveSurfaceItems(app, turn.get('workContext'), true);
  return { session, turn: String(turn.get('messageId')), item: attached };
}
function planView(plan: Model) {
  const spec = plan.get('spec') as PlanSpec;
  return {
    planId: plan.get('id'),
    state: plan.get('state'),
    target: spec.selection?.uid,
    preview: spec.preview,
    domain: spec.domain,
    results: plan.get('results'),
    artifact: plan.get('artifact'),
    error: plan.get('lastError'),
    expiresAt: plan.get('expiresAt'),
  };
}
export class BuilderPlans {
  constructor(readonly app: Application) {}
  get repo() {
    return this.app.db.getRepository('appBuilderPlans');
  }
  async decision(user: Principal, spec: PlanSpec) {
    const records = await this.app.db
      .getRepository('appBuilderPolicies')
      .find({ filter: { role: { $in: user.actor.roles }, operation: { $in: spec.ops } } });
    const rules = user.actor.roles.flatMap((role) =>
      spec.ops.map((operation) => ({
        operation,
        mode:
          (records.find((r) => r.get('role') === role && r.get('operation') === operation)?.get('mode') as Decision) ??
          defaultDecision(operation),
      })),
    );
    return policy(spec.ops, rules);
  }
  async tool(ctx: Context, index: number, args: Dict) {
    const user = principal(ctx);
    const values = object(ctx.action.params.values);
    if (values.aiEmployee && !(await employeeHasBuilderTools(this.app, values.aiEmployee)))
      fault('Atlas conversation required', 403);
    const chat = await chatContext(this.app, user, values.sessionId, toolTurns.get(ctx), values.messageId);
    if (Array.isArray(values.messages)) {
      const selected = await resolveSurfaceItems(
        this.app,
        list(values.messages).find((m) => m.role === 'user')?.workContext,
        true,
      );
      if (selected?.uid !== chat.item?.uid || selected?.type !== chat.item?.type) fault('Selection changed', 409);
    }
    if (index >= 4) return this.act(ctx, String(args.planId), index === 4 ? 'submit' : 'result', chat);
    const item = index <= 1 ? await uiAttachment(this.app, chat) : chat.item;
    const selection = item ? await selectionFor(this.app, user, item) : undefined;
    if (!index) {
      if (!selection) fault('Attach a single block or tab');
      return inspect(this.app, ctx, user, selection, {
        ...(typeof args.dataSource === 'string' ? { dataSource: args.dataSource } : {}),
        ...(typeof args.collection === 'string' ? { collection: args.collection } : {}),
        ...(typeof args.includeCollections === 'boolean' ? { includeCollections: args.includeCollections } : {}),
      });
    }
    let spec: PlanSpec;
    if (index === 1) {
      if (!selection) fault('Attach a single block or tab');
      spec = await planUi(this.app, ctx, user, selection, uiInput.parse(args));
    } else if (index === 2) {
      const data = rowInput.parse(args);
      let filter: Dict | undefined;
      if (selection?.kind === 'table') {
        const info = resourceOf(await surface(this.app, user, selection));
        if (info.collection !== data.collection || info.dataSource !== data.dataSource)
          fault('Selected collection mismatch');
        filter = selection.filter;
      }
      spec = await planRecords(this.app, ctx, user, data, selection, filter);
    } else spec = await planWorkflow(this.app, ctx, user, workflowInput.parse(args));
    if ((await this.decision(user, spec)) === 'block') fault('Blocked by role policy', 403);
    const roleHash = hash(user.actor);
    const id = hash([this.app.name, user.actor.id, chat.session, chat.turn, roleHash, spec]).slice(0, 48);
    const [plan] = await this.repo.model.findOrCreate({
      where: { id },
      defaults: {
        id,
        appName: this.app.name,
        owner: user.actor.id,
        roleHash,
        session: chat.session,
        turn: chat.turn,
        state: 'planned',
        spec,
        results: [],
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    return planView(plan);
  }
  async act(ctx: Context, id: string, action: 'view' | 'confirm' | 'reject' | 'submit' | 'result', fromTool?: Chat) {
    const user = principal(ctx);
    const plan = await this.repo.findOne({ filterByTk: id });
    if (
      !plan ||
      plan.get('appName') !== this.app.name ||
      plan.get('owner') !== user.actor.id ||
      plan.get('roleHash') !== hash(user.actor)
    )
      fault('Plan unavailable', 403);
    const chat = fromTool ?? (await chatContext(this.app, user, plan.get('session')));
    if (chat.session !== plan.get('session')) fault('Plan unavailable', 403);
    const spec = plan.get('spec') as PlanSpec;
    if (
      plan.get('state') === 'running' &&
      new Date(plan.get('updatedAt') as string).getTime() < Date.now() - 5 * 60_000
    ) {
      await this.repo.model.update(
        { state: 'partial', lease: null, runToken: null, lastError: 'Interrupted action. Verify before retrying' },
        { where: { id, state: 'running', runToken: plan.get('runToken'), updatedAt: plan.get('updatedAt') } },
      );
      await plan.reload();
    }
    const state = String(plan.get('state'));
    const readOnly = action === 'view' || action === 'result';
    const terminal = ['done', 'rejected'].includes(state);
    if (action === 'submit' && chat.turn !== plan.get('turn')) fault('Conversation turn changed', 409);
    if (!readOnly && action !== 'submit' && chat.turn !== plan.get('turn')) {
      const newerPlans = await this.repo.count({
        filter: { session: chat.session, id: { $ne: id }, createdAt: { $gt: plan.get('createdAt') } },
      });
      if (newerPlans > 0) fault('Conversation turn changed', 409);
    }
    if (spec.selection && !(readOnly && terminal)) {
      const item = !readOnly
        ? spec.domain === 'ui'
          ? await uiAttachment(this.app, chat)
          : chat.turn === plan.get('turn')
            ? chat.item
            : (await uiAttachment(this.app, chat)) ?? {
                uid: spec.selection.uid,
                type: spec.selection.kind === 'tab' ? TAB_CONTEXT : 'flow-model',
              }
        : { uid: spec.selection.uid, type: spec.selection.kind === 'tab' ? TAB_CONTEXT : 'flow-model' };
      if (!item || item.uid !== spec.selection.uid) fault('Selection changed', 409);
      const live = await selectionFor(this.app, user, item);
      if (live.pageUid !== spec.selection.pageUid || live.tabUid !== spec.selection.tabUid)
        fault('Selection changed', 409);
    }
    const mode = await this.decision(user, spec);
    if (mode === 'block') fault('Blocked by role policy', 403);
    // An old preview may contain business values. Only expose values for rows still readable by this role.
    let visible = planView(plan);
    if (spec.domain === 'records') {
      const input = rowInput.parse(spec.input);
      await requireFields(this.app, ctx, input.dataSource, input.collection, 'list', Object.keys(input.values));
      const pk = String(spec.preview.keyField);
      const snapshot = list(spec.preview.rows);
      const sample = snapshot.slice(0, 10);
      const readable = sample.length
        ? list(
            await native(this.app, user, {
              resource: input.collection,
              source: input.dataSource,
              action: 'list',
              query: {
                filter: { [pk]: { $in: sample.map((r) => r.key) } },
                fields: [pk, ...Object.keys(input.values)],
                pageSize: 10,
              },
              fields: [pk, ...Object.keys(input.values)],
            }),
          )
        : [];
      const keys = new Set(readable.map((r) => String(r[pk])));
      visible = {
        ...visible,
        preview: {
          dataSource: input.dataSource,
          collection: input.collection,
          count: spec.preview.count,
          fields: Object.keys(input.values),
          values: input.values,
          sample: sample.filter((r) => keys.has(String(r.key))),
        },
      };
    }
    if (action === 'view' || action === 'result' || ['done', 'rejected', 'running'].includes(state)) return visible;
    if (new Date(plan.get('expiresAt') as string).getTime() < Date.now()) fault('Plan expired', 409);
    if (action === 'reject') {
      await this.repo.model.update({ state: 'rejected' }, { where: { id, state: ['planned', 'pending', 'partial'] } });
      return { ...visible, state: (await plan.reload()).get('state') };
    }
    if (action === 'submit' && mode === 'ask') {
      await this.repo.model.update({ state: 'pending' }, { where: { id, state: ['planned', 'partial'] } });
      return { ...visible, state: (await plan.reload()).get('state') };
    }
    if (action === 'confirm' && !['pending', 'partial'].includes(state)) fault('Submit the plan before approving', 409);
    const runToken = randomUUID();
    const lease = hash([this.app.name, spec.lock]);
    // A worker renews while a native action is in flight. A lost worker leaves its last verified step as a checkpoint.
    await this.repo.model.update(
      { state: 'partial', lease: null, runToken: null, lastError: 'Interrupted action. Verify before retrying' },
      { where: { lease, state: 'running', updatedAt: { [Op.lt]: new Date(Date.now() - 5 * 60_000) } } },
    );
    let changed: number;
    try {
      [changed] = await this.repo.model.update(
        { state: 'running', lease, runToken, lastError: null },
        { where: { id, state: ['planned', 'partial', 'pending'] } },
      );
    } catch (e) {
      if (e instanceof Error && e.name === 'SequelizeUniqueConstraintError') fault('Another plan is applying', 409);
      throw e;
    }
    if (!changed) return { ...visible, state: (await plan.reload()).get('state') };
    const results = list(plan.get('results'));
    const total =
      spec.domain === 'records'
        ? Number(spec.preview.count)
        : spec.domain === 'ui'
          ? uiInput.parse(spec.input).operations.length
          : 1;
    let renewing = false;
    const heartbeat = setInterval(async () => {
      if (renewing) return;
      renewing = true;
      try {
        await this.repo.model.update({ updatedAt: new Date() }, { where: { id, runToken }, silent: false });
      } catch {
        this.app.logger.warn('Builder plan heartbeat delayed', { planId: id });
      } finally {
        renewing = false;
      }
    }, 30_000);
    heartbeat.unref();
    try {
      for (let i = results.length; i < total; i++) {
        if (!(await this.repo.model.count({ where: { id, state: 'running', runToken } })))
          fault('Another plan is applying', 409);
        const now = await this.decision(user, spec);
        if (now === 'block') fault('Blocked by role policy', 403);
        if (now === 'ask' && action !== 'confirm') fault('Approval required', 409);
        const result =
          spec.domain === 'records'
            ? await applyRecord(this.app, ctx, user, spec, i)
            : spec.domain === 'workflow'
              ? await applyWorkflow(this.app, ctx, user, spec, id, async (artifact) => {
                  await this.repo.model.update({ artifact }, { where: { id, runToken } });
                })
              : await applyUi(this.app, ctx, user, spec, i, String(results[i - 1]?.after ?? spec.before));
        results.push(result);
        await this.repo.model.update({ results: [...results] }, { where: { id, state: 'running', runToken } });
      }
      await this.repo.model.update({ state: 'done', lease: null, runToken: null }, { where: { id, runToken } });
    } catch (e) {
      const message = e instanceof Error && 'status' in e ? e.message : 'Action could not be verified';
      await this.repo.model.update(
        { state: 'partial', lease: null, runToken: null, lastError: message },
        { where: { id, runToken } },
      );
    } finally {
      clearInterval(heartbeat);
    }
    await plan.reload();
    this.app.logger.info('Atlas builder plan', {
      planId: id,
      actor: user.actor.id,
      role: user.actor.role,
      domain: spec.domain,
      state: plan.get('state'),
      completed: results.length,
    });
    return {
      ...visible,
      state: plan.get('state'),
      results: plan.get('results'),
      artifact: plan.get('artifact'),
      error: plan.get('lastError'),
    };
  }
}
