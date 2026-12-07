/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Workflow from '@nocobase/plugin-workflow';
import { SequelizeDataSource } from '@nocobase/data-source-manager';
import type { Context } from '@nocobase/actions';
import type { MockServer } from '@nocobase/test';
import { randomUUID } from 'node:crypto';
import AppBuilder from '../plugin';
import { NS, RESOURCE, TAB_CONTEXT, TOOLS, SKILLS, list } from '../../shared/constants';
import type { Dict } from '../../shared/constants';
import { createFlowSurfacesMockServer } from '../../../../@nocobase/plugin-flow-engine/src/server/__tests__/flow-surfaces.mock-server';
import { FLOW_SURFACES_MINIMAL_TEST_PLUGINS } from '../../../../@nocobase/plugin-flow-engine/src/server/__tests__/flow-surfaces.test-plugins';
import { createPage } from '../../../../@nocobase/plugin-flow-engine/src/server/__tests__/flow-surfaces.contract.helpers';

describe('Atlas builder through authenticated NocoBase actions', () => {
  let app: MockServer, agent: ReturnType<MockServer['agent']>, other: ReturnType<MockServer['agent']>;
  let session: string, tab: string, table: string, rootId: string, memberId: string;
  let turn = 0;
  const collection = 'atlasOrders';
  async function attach(kind?: string, uid?: string) {
    await app.db.getRepository('aiMessages').create({
      values: { messageId: ++turn, sessionId: session, role: 'user', workContext: kind ? [{ uid, type: kind }] : [] },
    });
  }
  async function attachItems(items: Dict[]) {
    await app.db.getRepository('aiMessages').create({
      values: { messageId: ++turn, sessionId: session, role: 'user', workContext: items },
    });
  }
  async function call(index: number, args: Dict = {}, params: Dict = {}): Promise<Dict> {
    const res = await agent
      .resource('builderTest')
      .run({ values: { sessionId: session, aiEmployee: 'atlas', index, args, ...params } });
    expect(res.status).toBe(200);
    const reply = res.body.data ?? res.body;
    expect(reply.status, reply.content).toBe('success');
    return JSON.parse(reply.content);
  }
  async function approve(plan: Dict) {
    const submitted = await call(4, { planId: plan.planId });
    if (submitted.state === 'done') return submitted;
    expect(submitted.state).toBe('pending');
    const res = await agent.resource(RESOURCE).confirm({ values: { planId: plan.planId } });
    const result = res.body.data ?? res.body;
    expect(result.state, JSON.stringify(result)).toBe('done');
    return result;
  }
  beforeAll(async () => {
    const aliases = [...FLOW_SURFACES_MINIMAL_TEST_PLUGINS, 'workflow', 'workflow-action-trigger', 'api-keys'];
    app = await createFlowSurfacesMockServer({
      plugins: [...aliases, [AppBuilder, { name: NS, packageName: NS }]],
      enabledPluginAliases: aliases,
    });
    app.db.collection({
      name: 'aiEmployees',
      autoGenId: false,
      fields: [
        { name: 'username', type: 'string', primaryKey: true },
        { name: 'skillSettings', type: 'json' },
      ],
    });
    app.db.collection({
      name: 'aiConversations',
      autoGenId: false,
      fields: [
        { name: 'sessionId', type: 'string', primaryKey: true },
        { name: 'userId', type: 'string' },
        { name: 'aiEmployeeUsername', type: 'string' },
      ],
    });
    app.db.collection({
      name: 'aiMessages',
      autoGenId: false,
      fields: [
        { name: 'messageId', type: 'integer', primaryKey: true },
        { name: 'sessionId', type: 'string' },
        { name: 'role', type: 'string' },
        { name: 'workContext', type: 'json' },
      ],
    });
    app.db.collection({
      name: collection,
      loadedFromCollectionManager: true,
      fields: [
        { name: 'status', type: 'string', interface: 'input', uiSchema: { type: 'string', 'x-component': 'Input' } },
        { name: 'label', type: 'string', interface: 'input', uiSchema: { type: 'string', 'x-component': 'Input' } },
      ],
    });
    await app.db.sync();
    app.resourceManager.define({
      name: 'builderTest',
      actions: {
        run: async (ctx: Context, next: () => Promise<void>) => {
          const { index, args } = ctx.action.params.values;
          const tool = await app.aiManager.toolsManager.getTools(TOOLS[index]);
          ctx.body = await tool.invoke(ctx, args, { toolCallId: 'fixture', writer: () => undefined });
          await next();
        },
      },
    });
    app.acl.allow('builderTest', 'run', 'loggedIn');
    const [root] = await app.db.getRepository('roles.users', 'root').find();
    rootId = String(root.id);
    agent = await app.agent().login(root, 'root');
    const member = await app.db
      .getRepository('users')
      .create({ values: { nickname: 'Builder reader', roles: ['member'] } });
    memberId = String(member.id);
    other = await app.agent().login(member, 'member');
    session = randomUUID();
    await app.db
      .getRepository('aiConversations')
      .create({ values: { sessionId: session, userId: rootId, aiEmployeeUsername: 'atlas' } });
    const page = await createPage(agent, { title: 'Orders', tabTitle: 'Orders' });
    tab = page.tabSchemaUid;
    const visible = await agent.resource('desktopRoutes').listAccessible({ tree: true });
    expect(JSON.stringify(visible.body.data)).toContain(tab);
    await attach(TAB_CONTEXT, tab);
  }, 120000);
  afterAll(async () => {
    if (app) await app.destroy();
  }, 60000);
  it('adds the six tools and three skills to Atlas and preserves existing employee choices', async () => {
    const repo = app.db.getRepository('aiEmployees');
    await repo.create({
      values: {
        username: 'atlas',
        skillSettings: {
          skills: ['custom-knowledge'],
          tools: [
            { name: 'formFiller', autoCall: false },
            { name: TOOLS[0], autoCall: false },
          ],
        },
      },
    });
    for (let i = 0; i < 2; i++)
      expect((await agent.resource(RESOURCE).bindAtlas({ values: {} })).body.data.bound).toBe(true);
    const result = (await repo.findOne({ filterByTk: 'atlas' })).get('skillSettings');
    expect(result.skills).toEqual(['custom-knowledge', ...SKILLS]);
    expect(result.tools).toHaveLength(7);
    expect(result.tools.find((t) => t.name === TOOLS[0]).autoCall).toBe(false);
    const absent = await agent.resource('builderTest').run({
      values: {
        sessionId: session,
        index: 3,
        args: {
          workflow: {
            mode: 'draft',
            title: 'External request',
            trigger: { type: 'webhook' },
            nodes: [{ key: 'end', title: 'End', type: 'end' }],
          },
        },
      },
    });
    expect(absent.body.data.status).toBe('error');
    const nonAtlas = randomUUID();
    await app.db
      .getRepository('aiConversations')
      .create({ values: { sessionId: nonAtlas, userId: rootId, aiEmployeeUsername: 'viz' } });
    await app.db
      .getRepository('aiMessages')
      .create({ values: { messageId: ++turn, sessionId: nonAtlas, role: 'user', workContext: [] } });
    const resumedOtherEmployee = await agent.resource('builderTest').run({
      values: {
        sessionId: nonAtlas,
        index: 2,
        args: { collection, key: 1, values: { status: 'closed' } },
      },
    });
    expect(resumedOtherEmployee.body.data.status).toBe('error');
  });
  it('creates a table within the selected tab and verifies the new existing-field column', async () => {
    const composed = await call(1, {
      operations: [
        {
          kind: 'compose',
          blocks: [
            { key: 'orders', type: 'table', dataSource: 'main', collection, title: 'Orders', fields: ['label'] },
          ],
        },
      ],
    });
    const confirmed = await approve(composed);
    expect(confirmed.results[0].added.length).toBeGreaterThan(0);
    const tabResponse = await agent.get('/flowSurfaces:get').query({ tabSchemaUid: tab });
    expect(tabResponse.status).toBe(200);
    const tree = tabResponse.body.data.tree;
    table = tree.subModels.grid.subModels.items[0].uid;
    await attach('flow-model', table);
    const inspection = await call(0);
    expect(inspection.models[0].fields).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'status' })]));
    await agent.resource(RESOURCE).savePolicy({ values: { role: 'root', operation: 'ui.field', mode: 'ask' } });
    const plan = await call(1, { operations: [{ kind: 'addField', field: 'status' }] });
    expect((await other.resource(RESOURCE).confirm({ values: { planId: plan.planId } })).status).toBe(403);
    await approve(plan);
    await agent.resource(RESOURCE).confirm({ values: { planId: plan.planId } });
    await agent.resource(RESOURCE).savePolicy({ values: { role: 'root', operation: 'ui.field', mode: 'auto' } });
    const readback = await agent.get('/flowSurfaces:get').query({ uid: table });
    expect(readback.status).toBe(200);
    const state = readback.body.data;
    expect(
      state.tree.subModels.columns.filter((c) => c.stepParams?.fieldSettings?.init?.fieldPath === 'status'),
    ).toHaveLength(1);
    const listedBlocks = await agent.resource(RESOURCE).blocks({ values: { tabUid: tab } });
    expect(listedBlocks.status).toBe(200);
    expect(listedBlocks.body.data.blocks).toEqual(
      expect.arrayContaining([expect.objectContaining({ uid: table, type: 'TableBlockModel', collection })]),
    );
  }, 60000);
  it('adds a field to the table named in the attached tab and preserves its sibling', async () => {
    const page = await createPage(agent, { title: 'Theo dõi đơn hàng' });
    await attach(TAB_CONTEXT, page.tabSchemaUid);
    const pending = 'Đơn hàng chờ duyệt';
    const approved = 'Đơn hàng đã duyệt';
    const blocks = [pending, approved].map((title, i) => ({
      key: 'orders' + i,
      type: 'table',
      collection,
      title,
      fields: ['label'],
    }));
    await approve(await call(1, { operations: [{ kind: 'compose', blocks }] }));

    const getTables = async () => list((await call(0)).models).filter((model) => model.type === 'TableBlockModel');
    const before = await getTables();
    expect(before.map((model) => model.title)).toEqual([pending, approved]);
    const [target] = before.filter((model) => model.title === approved);
    expect(target.fields).toContainEqual(expect.objectContaining({ name: 'status' }));
    const fieldPlan = await call(1, { operations: [{ kind: 'addField', target: target.uid, field: 'status' }] });
    await approve(fieldPlan);

    const after = await getTables();
    expect(after.map(({ uid, title, columns }) => ({ uid, title, columns }))).toEqual([
      { uid: before[0].uid, title: pending, columns: ['label'] },
      { uid: target.uid, title: approved, columns: ['label', 'status'] },
    ]);

    await app.db.getRepository('desktopRoutes').destroy({ filter: { schemaUid: page.tabSchemaUid } });
    const historicalView = await agent.resource(RESOURCE).view({ values: { planId: fieldPlan.planId } });
    expect(historicalView.status).toBe(200);
    expect(historicalView.body.data.state).toBe('done');
  }, 60000);
  it('uses the remembered tab and its layout order to resolve the second of two identically titled tables', async () => {
    const page = await createPage(agent, { title: 'Duplicate tables' });
    await attach(TAB_CONTEXT, page.tabSchemaUid);
    const title = 'Đơn hàng đã duyệt';
    const blocks = ['left', 'right'].map((key) => ({ key, type: 'table', collection, title, fields: ['label'] }));
    await approve(await call(1, { operations: [{ kind: 'compose', blocks }] }));
    const original = (await call(0)).tableOrder as string[];
    expect(original).toHaveLength(2);
    const reversed = [...original].reverse();
    await approve(await call(1, { operations: [{ kind: 'layout', rows: reversed.map((uid) => [uid]) }] }));
    await agent.resource(RESOURCE).savePolicy({ values: { role: 'root', operation: 'ui.field', mode: 'ask' } });
    const olderPlan = await call(1, { operations: [{ kind: 'addField', target: reversed[0], field: 'status' }] });
    await call(4, { planId: olderPlan.planId });
    await attach();
    const reply = { messages: [{ role: 'user', workContext: [] }] };
    const inspected = await call(0, {}, reply);
    expect(inspected.selected).toBe(page.tabSchemaUid);
    expect(inspected.tableOrder).toEqual(reversed);
    expect(list(inspected.models).filter((m) => m.title === title)).toHaveLength(2);
    const newerPlan = await call(1, { target: reversed[1], field: 'status' }, reply);
    expect((await agent.resource(RESOURCE).confirm({ values: { planId: olderPlan.planId } })).status).toBe(409);
    await approve(newerPlan);
    await agent.resource(RESOURCE).savePolicy({ values: { role: 'root', operation: 'ui.field', mode: 'auto' } });
    const models = list((await call(0, {}, reply)).models);
    expect(models.find((m) => m.uid === reversed[0]).columns).toEqual(['label']);
    expect(models.find((m) => m.uid === reversed[1]).columns).toEqual(['label', 'status']);

    await attach(TAB_CONTEXT, tab);
    await attach();
    expect((await call(0, {}, reply)).selected).toBe(tab);
    // Pick block works alongside an attached tab and persists across follow-up turns
    await attachItems([
      { uid: tab, type: TAB_CONTEXT },
      { uid: table, type: 'flow-model' },
    ]);
    expect((await call(0)).selected).toBe(table);
    await attach();
    expect((await call(0, {}, reply)).selected).toBe(table);
    // Batch removeField, addField (fields[]), moveField, and target-less configure on a picked block
    await approve(await call(1, { operations: [{ kind: 'removeField', field: 'status' }] }, reply));
    expect((await call(0, {}, reply)).models[0].columns).toEqual(['label']);
    await approve(
      await call(
        1,
        {
          fields: ['status'],
          operations: [
            { kind: 'moveField', sourceField: 'status', targetField: 'label', position: 'before' },
            { kind: 'configure', settings: { title: 'Live updated orders', displayTitle: true } },
          ],
        },
        reply,
      ),
    );
    const updatedBlock = (await call(0, {}, reply)).models[0];
    expect(updatedBlock.columns).toEqual(['status', 'label']);
    expect(updatedBlock.title).toBe('Live updated orders');
    const otherSession = randomUUID();
    await app.db.getRepository('aiConversations').create({ values: { sessionId: otherSession, userId: rootId } });
    await app.db
      .getRepository('aiMessages')
      .create({ values: { sessionId: otherSession, role: 'user', messageId: ++turn } });
    const isolated = await agent
      .resource('builderTest')
      .run({ values: { sessionId: otherSession, index: 0, args: {}, ...reply } });
    expect(isolated.body.data.status).toBe('error');
  }, 60000);
  it('freezes record targets, checks previous values and enforces a later policy denial', async () => {
    await attach();
    const rows = app.db.getRepository(collection);
    const a = await rows.create({ values: { label: 'A', status: 'open' } });
    const b = await rows.create({ values: { label: 'B', status: 'open' } });
    const plan = await call(2, {
      dataSource: 'main',
      collection,
      where: [{ field: 'status', operator: '$eq', value: 'open' }],
      values: { status: 'closed' },
    });
    const late = await rows.create({ values: { label: 'C', status: 'open' } });
    await rows.update({ filterByTk: b.id, values: { status: 'manual' } });
    expect((await call(4, { planId: plan.planId })).state).toBe('pending');
    const res = await agent.resource(RESOURCE).confirm({ values: { planId: plan.planId } });
    expect(res.body.data).toMatchObject({ state: 'partial', results: [{ key: a.id, state: 'updated' }] });
    expect((await rows.findOne({ filterByTk: late.id })).get('status')).toBe('open');
    const rule = await agent
      .resource(RESOURCE)
      .savePolicy({ values: { role: 'root', operation: 'records.many', mode: 'block' } });
    expect(rule.status).toBe(200);
    expect((await agent.resource(RESOURCE).confirm({ values: { planId: plan.planId } })).status).toBe(403);
    expect(
      (
        await other
          .resource(RESOURCE)
          .savePolicy({ values: { role: 'member', operation: 'records.many', mode: 'auto' } })
      ).status,
    ).toBe(403);
    expect((await agent.resource('appBuilderPlans').list()).status).toBe(403);
  }, 60000);
  it('appends a connected filter and table, updates settings and orders the existing tab blocks', async () => {
    await attach(TAB_CONTEXT, tab);
    const blocks = [
      { key: 'filter', type: 'filterForm', title: 'Search', collection, fields: ['status'], filterTarget: 'second' },
      { key: 'second', type: 'table', collection, title: 'Second table', fields: ['status'] },
    ];
    await approve(await call(1, { operations: [{ kind: 'compose', blocks }] }));
    const tabTree = async () => (await agent.get('/flowSurfaces:get').query({ tabSchemaUid: tab })).body.data.tree;
    const grid = (await tabTree()).subModels.grid;
    const filter = grid.subModels.items.find((n) => n.use === 'FilterFormBlockModel');
    const second = grid.subModels.items.find((n) => n.use === 'TableBlockModel' && n.uid !== table);
    expect(JSON.stringify(filter)).toContain(second.uid);
    await approve(
      await call(1, {
        operations: [
          { kind: 'configure', target: second.uid, settings: { pageSize: 50, title: 'Revised title' } },
          { kind: 'layout', rows: [[filter.uid], [second.uid, table]] },
        ],
      }),
    );
    const props = (await tabTree()).subModels.grid.props;
    expect(props.rows[props.rowOrder[1]]).toEqual([[second.uid], [table]]);
    const firstPage = await createPage(agent, { title: 'Other page' });
    const out = await agent.resource('builderTest').run({
      values: {
        sessionId: session,
        index: 1,
        args: { operations: [{ kind: 'configure', target: firstPage.tabSchemaUid, settings: { title: 'Other' } }] },
      },
    });
    expect(out.body.data.status).toBe('error');
  }, 60000);
  it('saves and enables a native After Action workflow and executes the guarded node as the actual user', async () => {
    await attach();
    const row = await app.db.getRepository(collection).create({ values: { label: 'trigger', status: 'open' } });
    const def = {
      mode: 'draft',
      title: 'Close orders',
      trigger: { type: 'action', collection },
      nodes: [
        {
          key: 'close',
          type: 'record',
          title: 'Close',
          record: { collection, action: 'update', eventKeyField: 'id', values: { status: 'closed' } },
        },
      ],
    };
    const plan = await call(3, { workflow: def });
    const result = await approve(plan);
    const { workflowId, workflowKey } = result.results[0];
    const wf = await app.db.getRepository('workflows').findOne({ filterByTk: workflowId });
    expect(wf.get('enabled')).toBe(false);
    await attach(TAB_CONTEXT, tab);
    await approve(
      await call(1, {
        operations: [
          {
            kind: 'compose',
            blocks: [{ key: 'form', type: 'createForm', title: 'New order', collection, fields: ['label'] }],
          },
        ],
      }),
    );
    const formTree = (await agent.get('/flowSurfaces:get').query({ tabSchemaUid: tab })).body.data.tree;
    const form = formTree.subModels.grid.subModels.items.find((n) => n.use === 'CreateFormModel');
    const submit = form.subModels.actions.find((n) => n.use === 'FormSubmitActionModel');
    await approve(await call(1, { operations: [{ kind: 'bindWorkflow', target: submit.uid, workflowKey }] }));
    await attach();
    await approve(await call(3, { workflow: { mode: 'enable', workflowId } }));
    const trigger = await agent
      .post('/' + collection + ':update')
      .query({ filterByTk: row.id, triggerWorkflows: workflowKey })
      .send({ label: 'go' });
    const jobs = await app.db.getRepository('jobs').find({ fields: ['status', 'result'] });
    expect(trigger.status, JSON.stringify([trigger.body, jobs])).toBe(200);
    expect((await app.db.getRepository(collection).findOne({ filterByTk: row.id })).get('status')).toBe('closed');
    expect(await app.db.getRepository('appBuilderExecutions').count({ filter: { workflowKey } })).toBe(1);
    const revised = await approve(await call(3, { workflow: { ...def, sourceId: workflowId, title: 'Revised' } }));
    expect(revised.results[0].workflowKey).toBe(workflowKey);
    expect(revised.results[0].workflowId).not.toBe(workflowId);
  }, 60000);
  it('evaluates row scope and field permissions for a user with a limited role', async () => {
    const own = randomUUID(),
      repo = app.db.getRepository(collection);
    await app.db
      .getRepository('aiConversations')
      .create({ values: { sessionId: own, userId: memberId, aiEmployeeUsername: 'atlas' } });
    await app.db
      .getRepository('aiMessages')
      .create({ values: { messageId: ++turn, sessionId: own, role: 'user', workContext: [] } });
    const role = app.acl.getRole('member');
    role.grantAction(collection + ':view', { fields: ['id', 'status'], filter: { label: 'mine' } });
    role.grantAction(collection + ':update', { fields: ['status'], filter: { label: 'mine' } });
    const mine = await repo.create({ values: { status: 'open', label: 'mine' } });
    const otherRow = await repo.create({ values: { status: 'open', label: 'theirs' } });
    const invoke = async (args: Dict) =>
      (await other.resource('builderTest').run({ values: { sessionId: own, index: 2, args } })).body.data;
    expect((await invoke({ collection, key: mine.id, values: { label: 'private' } })).status).toBe('error');
    const planned = await invoke({ collection, key: otherRow.id, values: { status: 'closed' } });
    expect(JSON.parse(planned.content).preview.count).toBe(0);
    const permitted = await invoke({ collection, key: mine.id, values: { status: 'closed' } });
    const id = JSON.parse(permitted.content).planId;
    await other.resource('builderTest').run({ values: { sessionId: own, index: 4, args: { planId: id } } });
    const applied = await other.resource(RESOURCE).confirm({ values: { planId: id } });
    expect(applied.body.data.state).toBe('done');
    expect((await repo.findOne({ filterByTk: mine.id })).get('status')).toBe('closed');
    expect((await repo.findOne({ filterByTk: otherRow.id })).get('status')).toBe('open');
    await attach();
    const draft = await approve(
      await call(3, {
        workflow: {
          mode: 'draft',
          title: 'Worker checks current role',
          trigger: { type: 'action', collection },
          nodes: [
            {
              type: 'record',
              key: 'restricted',
              title: 'Update scoped row',
              record: { collection, action: 'update', key: otherRow.id, values: { status: 'forbidden' } },
            },
          ],
        },
      }),
    );
    const { workflowId, workflowKey } = draft.results[0];
    await approve(await call(3, { workflow: { mode: 'enable', workflowId } }));
    const attempted = await other
      .post('/' + collection + ':update')
      .query({ filterByTk: mine.id, triggerWorkflows: workflowKey })
      .send({ status: 'triggered' });
    expect(attempted.status).toBeGreaterThanOrEqual(400);
    const receipt = await app.db.getRepository('appBuilderExecutions').findOne({ filter: { workflowKey } });
    expect(receipt.get('actor')).toMatchObject({ id: memberId, role: 'member' });
    expect((await repo.findOne({ filterByTk: otherRow.id })).get('status')).toBe('open');
  }, 60000);
  it('runs a schedule with a role-bound API key and blocks replay after revocation', async () => {
    await attach();
    const row = await app.db.getRepository(collection).create({ values: { label: 'delegate', status: 'open' } });
    const draft = await approve(
      await call(3, {
        workflow: {
          mode: 'draft',
          title: 'Delegated update',
          trigger: { type: 'schedule', startsOn: '2099-01-01T00:00:00Z' },
          nodes: [
            {
              key: 'update',
              type: 'record',
              title: 'Update',
              record: { action: 'update', collection, key: row.id, values: { status: 'delegated' } },
            },
          ],
        },
      }),
    );
    const { workflowKey, workflowId } = draft.results[0];
    const role = 'atlas-worker';
    await app.db.getRepository('roles').create({ values: { name: role } });
    await app.db.getRepository('rolesUsers').create({ values: { roleName: role, userId: rootId } });
    const permissions = app.acl.getRole(role);
    permissions.grantAction(collection + ':view', { fields: ['id', 'label', 'status'], filter: { label: 'delegate' } });
    permissions.grantAction(collection + ':update', { fields: ['status'], filter: { label: 'delegate' } });
    const key = await agent
      .resource('apiKeys')
      .create({ values: { name: 'builder-test-delegated', role: { name: role }, expiresIn: '1d' } });
    expect(key.status).toBe(200);
    app.environment.setVariable('APP_BUILDER_KEY_TEST', key.body.data.token, { isSecret: true });
    const grant = {
      workflowKey,
      userId: rootId,
      role,
      secretRef: 'APP_BUILDER_KEY_TEST',
      enabled: true,
      triggers: ['schedule'],
      rules: [
        {
          collection,
          action: 'update',
          fields: ['status'],
          where: [{ field: 'label', operator: '$eq', value: 'delegate' }],
        },
      ],
    };
    expect((await agent.resource(RESOURCE).saveGrant({ values: grant })).status).toBe(200);
    await approve(await call(3, { workflow: { mode: 'enable', workflowId } }));
    const plugin = app.pm.get<Workflow>('workflow');
    const wf = plugin.enabledCache.get(Number(workflowId));
    expect(wf).toBeTruthy();
    plugin.trigger(wf, { date: new Date() });
    await vi.waitFor(
      async () =>
        expect((await app.db.getRepository(collection).findOne({ filterByTk: row.id })).get('status')).toBe(
          'delegated',
        ),
      { timeout: 10000 },
    );
    const credential = await app.db
      .getRepository('apiKeys')
      .findOne({ filter: { name: 'builder-test-delegated' }, fields: ['id'] });
    await agent.resource('apiKeys').destroy({ filterByTk: credential.id });
    const next = await agent
      .resource('builderTest')
      .run({ values: { sessionId: session, index: 3, args: { workflow: { mode: 'enable', workflowId } } } });
    expect(next.body.data.status).toBe('error');
    const forged = await app
      .agent()
      .get('/' + collection + ':list')
      .set('X-Authenticator', 'app-builder-execution')
      .set('X-Role', 'root');
    expect([401, 403]).toContain(forged.status);
  }, 60000);
  it('updates a collection on a named secondary data source without changing its main namesake', async () => {
    await attach();
    app.dataSourceManager.factory.register('builderSqlite', SequelizeDataSource);
    await app.db.getRepository('dataSources').create({
      values: {
        key: 'warehouse',
        name: 'Warehouse',
        type: 'builderSqlite',
        options: { resourceManager: { prefix: '' }, collectionManager: { dialect: 'sqlite', storage: ':memory:' } },
      },
    });
    await vi.waitFor(() => expect(app.dataSourceManager.get('warehouse')).toBeTruthy(), { timeout: 8000 });
    const ds = app.dataSourceManager.get('warehouse') as SequelizeDataSource;
    ds.collectionManager.db.collection({
      name: collection,
      introspected: true,
      fields: [{ name: 'status', type: 'string', interface: 'input' }],
    });
    await ds.collectionManager.db.sync();
    const local = await app.db.getRepository(collection).create({ values: { status: 'local' } });
    const remote = ds.collectionManager.db.getRepository(collection);
    await remote.create({ values: { id: local.id, status: 'remote' } });
    const plan = await call(2, { dataSource: 'warehouse', collection, key: local.id, values: { status: 'done' } });
    await approve(plan);
    expect((await remote.findOne({ filterByTk: local.id })).get('status')).toBe('done');
    expect((await app.db.getRepository(collection).findOne({ filterByTk: local.id })).get('status')).toBe('local');
  }, 60000);

  it('discovers collections/fields on an empty selected page/tab and composes multiple blocks with multi-column layout', async () => {
    const richCollection = 'builder_rich_invoices';
    app.db.collection({
      name: richCollection,
      title: 'Rich Invoices',
      loadedFromCollectionManager: true,
      fields: [
        {
          name: 'invoiceNo',
          type: 'string',
          interface: 'input',
          uiSchema: { title: 'Invoice No', type: 'string', 'x-component': 'Input' },
        },
        {
          name: 'vendorName',
          type: 'string',
          interface: 'input',
          uiSchema: { title: 'Vendor', type: 'string', 'x-component': 'Input' },
        },
        {
          name: 'amount',
          type: 'integer',
          interface: 'integer',
          uiSchema: { title: 'Amount', type: 'number', 'x-component': 'InputNumber' },
        },
        {
          name: 'stage',
          type: 'string',
          interface: 'select',
          uiSchema: {
            title: 'Stage',
            type: 'string',
            'x-component': 'Select',
            enum: [
              { value: 'draft', label: 'Draft' },
              { value: 'paid', label: 'Paid' },
            ],
          },
        },
      ],
    });
    await app.db.sync();

    const emptyPage = await createPage(agent, { title: 'Empty Invoices Workspace' });
    await attach(TAB_CONTEXT, emptyPage.tabSchemaUid);

    const emptyInspection = await call(0);
    expect(emptyInspection.kind).toBe('tab');
    expect(emptyInspection.availableBlockTypes).toEqual(
      expect.arrayContaining(['table', 'filterForm', 'createForm', 'details']),
    );
    expect(emptyInspection.availableCollections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dataSource: 'main', collection: richCollection, title: 'Rich Invoices' }),
      ]),
    );

    const schemaInspection = await call(0, { dataSource: 'main', collection: richCollection });
    expect(schemaInspection.inspectedCollection).toMatchObject({
      dataSource: 'main',
      collection: richCollection,
      title: 'Rich Invoices',
    });
    expect(schemaInspection.inspectedCollection.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'stage', interface: 'select' }),
        expect.objectContaining({ name: 'invoiceNo' }),
      ]),
    );

    const composePlan = await call(1, {
      operations: [
        {
          kind: 'compose',
          blocks: [
            { key: 'filter_bar', type: 'filterForm', collection: richCollection, title: 'Quick Filter' },
            {
              key: 'invoices_tbl',
              type: 'table',
              collection: richCollection,
              title: 'Invoices List',
              fields: ['invoiceNo'],
            },
            { key: 'new_invoice_frm', type: 'createForm', collection: richCollection, title: 'Create Invoice' },
          ],
          rows: [['filter_bar'], ['invoices_tbl', 'new_invoice_frm']],
        },
      ],
    });
    const applied = await approve(composePlan);
    expect(applied.state).toBe('done');
    expect(applied.results[0].tabUid).toBe(emptyPage.tabSchemaUid);

    const blocksRes = await agent.resource(RESOURCE).blocks({ values: { tabUid: emptyPage.tabSchemaUid } });
    expect(blocksRes.status).toBe(200);
    expect(blocksRes.body.data.blocks.map((b: { type: string }) => b.type)).toEqual([
      'FilterFormBlockModel',
      'TableBlockModel',
      'CreateFormModel',
    ]);

    const afterInspection = await call(0);
    const createdTable = list(afterInspection.models).find((m) => m.type === 'TableBlockModel');
    expect(createdTable?.columns.length).toBeGreaterThanOrEqual(3);
    expect(createdTable?.columns[0]).toBe('invoiceNo');
  }, 60000);
});
