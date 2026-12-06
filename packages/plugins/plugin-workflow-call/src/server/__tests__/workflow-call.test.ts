/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import WorkflowPlugin, {
  EXECUTION_STATUS,
  JOB_STATUS,
  Trigger,
  type EventOptions,
  type FlowNodeModel,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { SequelizeDataSource } from '@nocobase/data-source-manager';
import type { MockServer } from '@nocobase/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CALL_WORKFLOW, NAMESPACE } from '../../common';
import WorkflowCallPlugin from '..';

describe('Call workflow', () => {
  let app: MockServer;
  let workflow: WorkflowPlugin;
  let root: ReturnType<MockServer['agent']>;

  beforeAll(async () => {
    app = await getApp({
      acl: true,
      skipSupervisor: true,
      database: process.env.DB_DIALECT === 'sqlite' ? { storage: ':memory:' } : {},
      plugins: [[WorkflowCallPlugin, { name: NAMESPACE, packageName: NAMESPACE }]],
    });
    workflow = app.pm.get(WorkflowPlugin);
    workflow.registerTrigger(
      'uncallable-test',
      class extends Trigger {
        sync = true;
      },
    );
    root = await app.agent().login(await app.db.getRepository('users').findOne({ filterByTk: 1 }), 'root');
  }, 90000);
  afterAll(async () => {
    await app?.destroy();
  });

  function flow(values: Record<string, unknown> = {}) {
    return app.db.getModel<WorkflowModel>('workflows').create({ type: 'syncTrigger', enabled: true, ...values });
  }

  async function node(target: WorkflowModel, type: string, config: Record<string, unknown>, upstream?: FlowNodeModel) {
    const created = await target.createNode({ type, config, upstreamId: upstream?.id });
    if (upstream) await upstream.update({ downstreamId: created.id });
    return created;
  }

  function call(parent: WorkflowModel, child: WorkflowModel, inputs: Record<string, unknown> = {}) {
    return node(parent, CALL_WORKFLOW, { workflowKey: child.key, inputs });
  }

  function resultOf(step: FlowNodeModel) {
    return '{{' + '$jobsMapByNodeKey.' + step.key + '}}';
  }

  async function run(target: WorkflowModel, inputs = {}, options: EventOptions = {}) {
    const processor = await workflow.execute(target, inputs, options);
    if (!processor) throw new Error('Expected an inline execution');
    return processor.execution;
  }

  it.each([true, false])('writes the shipping fee after a collection call from a sync=%s parent', async (sync) => {
    const posts = app.db.getRepository('posts');
    const post = await posts.create({ values: { read: 30000, score: 0 }, hooks: false });
    const config = { mode: 1, collection: 'posts' };
    const child = await flow({ type: 'collection', sync: true, config });
    await node(child, 'output', { value: '{{$context.data.read}}' });
    const parent = await flow({ type: 'collection', sync, config });
    const invoke = await call(parent, child, { data: '{{$context.data.id}}' });
    await node(
      parent,
      'update',
      { collection: 'posts', params: { filter: { id: '{{$context.data.id}}' }, values: { score: resultOf(invoke) } } },
      invoke,
    );

    await workflow.execute(parent, { data: post.id });
    await vi.waitFor(
      async () => {
        expect((await post.reload()).get('score')).toBe(30000);
      },
      { timeout: 12000 },
    );
    const [execution] = await parent.getExecutions();
    const [job] = await execution.getJobs({ where: { nodeId: invoke.id } });
    expect(job.result).toBe(30000);
    const [sub] = await child.getExecutions({ where: { parentExecutionId: execution.id } });
    expect(String(job.meta.childExecutionId)).toBe(String(sub.id));
    expect(String(job.meta.childWorkflowId)).toBe(String(child.id));
    expect(sub.stack?.map(String)).toContain(String(execution.id));
  });

  it('returns the last Output with the original JSON type for each individual call', async () => {
    const child = await flow();
    const first = await node(child, 'output', { value: 'first' });
    await node(child, 'output', { value: '{{$context.payload}}' }, first);
    const parent = await flow();
    const invoke = await call(parent, child, { payload: '{{$context.payload}}' });
    await node(parent, 'output', { value: resultOf(invoke) }, invoke);
    for (const payload of [0, false, '', null, [0, false], { total: 42 }]) {
      const execution = await run(parent, { payload });
      expect(execution.status).toBe(EXECUTION_STATUS.RESOLVED);
      expect(execution.output).toEqual(payload);
    }
  });

  it('keeps overlapping calls isolated when the second child finishes first', async () => {
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    workflow.registerInstruction('interleave-test', {
      async run(_node, _input, processor) {
        if (processor.execution.context.payload === 'first') {
          started();
          await gate;
        }
        return { status: JOB_STATUS.RESOLVED };
      },
    });
    const child = await flow();
    await node(child, 'output', { value: '{{$context.payload}}' }, await node(child, 'interleave-test', {}));
    const parent = await flow();
    const invoke = await call(parent, child, { payload: '{{$context.payload}}' });
    await node(parent, 'output', { value: resultOf(invoke) }, invoke);
    const first = run(parent, { payload: 'first' });
    try {
      await entered;
      expect((await run(parent, { payload: 'second' })).output).toBe('second');
    } finally {
      release();
    }
    expect((await first).output).toBe('first');
    if (app.db.options.dialect === 'postgres') {
      const simultaneous = await Promise.all([run(parent, { payload: 10 }), run(parent, { payload: 20 })]);
      expect(simultaneous.map((execution) => execution.output)).toEqual([10, 20]);
    }
  });

  it('lets a child read uncommitted business data and rolls back its writes with the caller', async () => {
    // SQLite needs a separate file for business writes while the engine persists execution history.
    const source = app.db.options.dialect === 'sqlite' ? 'another' : 'main';
    const db = (app.dataSourceManager.dataSources.get(source) as SequelizeDataSource).collectionManager.db;
    const child = await flow({ type: 'collection', sync: true, config: { collection: source + ':posts', mode: 1 } });
    const update = await node(child, 'update', {
      collection: source + ':posts',
      params: {
        filter: { id: '{{$context.data.id}}' },
        values: { published: true },
      },
    });
    await node(child, 'output', { value: '{{$context.data.read}}' }, update);
    const parent = await flow();
    const invoke = await call(parent, child, { data: '{{$context.id}}' });
    await node(parent, 'output', { value: resultOf(invoke) }, invoke);
    const posts = db.getRepository('posts');
    const transaction = await db.sequelize.transaction();
    try {
      const post = await posts.create({ values: { title: 'rollback fixture', read: 17 }, hooks: false, transaction });
      const execution = await run(parent, { id: post.id }, { transaction });
      expect(execution.output).toBe(17);
      expect((await post.reload({ transaction })).get('published')).toBe(true);
    } finally {
      await transaction.rollback();
    }
    expect(await posts.count({ filter: { title: 'rollback fixture' } })).toBe(0);
  });

  it('returns null when the executed path never writes Output', async () => {
    const child = await flow();
    const condition = await node(child, 'condition', { engine: 'math.js', expression: '0 == 1', rejectOnFalse: false });
    await child.createNode({ type: 'output', upstreamId: condition.id, branchIndex: 1, config: { value: 'skipped' } });
    const parent = await flow();
    await call(parent, child);
    const execution = await run(parent);
    const [job] = await execution.getJobs();
    expect(job.status).toBe(JOB_STATUS.RESOLVED);
    expect(job.result).toBeNull();
  });

  it('follows the current version and rejects missing, disabled, async or uncallable targets', async () => {
    const child = await flow();
    await node(child, 'output', { value: 1 });
    const parent = await flow();
    const invoke = await call(parent, child);
    await node(parent, 'output', { value: resultOf(invoke) }, invoke);
    expect((await run(parent)).output).toBe(1);
    const revision = await flow({ key: child.key });
    await node(revision, 'output', { value: 2 });
    expect((await run(parent)).output).toBe(2);
    await revision.update({ enabled: false });
    expect((await run(parent)).status).toBe(EXECUTION_STATUS.FAILED);
    const asynchronous = await flow({ type: 'asyncTrigger', sync: false, key: child.key });
    expect((await run(parent)).status).toBe(EXECUTION_STATUS.FAILED);
    expect(await asynchronous.countExecutions()).toBe(0);
    const unsupported = await flow({ type: 'uncallable-test', key: child.key });
    expect((await run(parent)).status).toBe(EXECUTION_STATUS.FAILED);
    expect(await unsupported.countExecutions()).toBe(0);
    await unsupported.destroy();
    expect((await run(parent)).status).toBe(EXECUTION_STATUS.FAILED);
  });

  it('rejects invalid inputs and distinguishes a trigger declining to start from null output', async () => {
    const parent = await flow();
    const child = await flow({
      type: 'collection',
      sync: true,
      config: { collection: 'posts', mode: 1, condition: { id: -1 } },
    });
    await call(parent, child, { data: '{{$context.id}}' });
    const invalid = await run(parent);
    expect(invalid.status).toBe(EXECUTION_STATUS.FAILED);
    expect((await invalid.getJobs())[0].result.message).toContain('data');
    expect((await run(parent, { id: 1234 })).status).toBe(EXECUTION_STATUS.FAILED);
    expect(await child.countExecutions()).toBe(0);
  });

  it('does not pass an earlier Output to the parent if the child subsequently fails', async () => {
    const child = await flow();
    const output = await node(child, 'output', { value: 'partial' });
    await node(child, 'end', { endStatus: JOB_STATUS.FAILED }, output);
    const parent = await flow();
    await node(parent, 'output', { value: 'should not run' }, await call(parent, child));
    const execution = await run(parent);
    expect(execution.status).toBe(EXECUTION_STATUS.FAILED);
    expect(execution.output).toBeNull();
    const jobs = await execution.getJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].meta.childExecutionId).toBeTruthy();
  });

  it('aborts a pending child and its pending jobs', async () => {
    const child = await flow();
    await node(child, 'pending', {});
    const parent = await flow();
    await call(parent, child);
    const execution = await run(parent);
    expect(execution.status).toBe(EXECUTION_STATUS.FAILED);
    const [sub] = await child.getExecutions();
    expect(sub.status).toBe(EXECUTION_STATUS.ABORTED);
    expect((await sub.getJobs())[0].status).toBe(JOB_STATUS.ABORTED);
  });

  it('cancels the exact queued child if the dispatcher cannot return its processor', async () => {
    workflow.registerTrigger(
      'failed-acquire-test',
      class extends Trigger {
        sync = true;
        async execute(target: WorkflowModel, context: object, options: EventOptions) {
          await target.createExecution({
            context,
            key: target.key,
            parentExecutionId: options.parentExecutionId,
            eventKey: options.eventKey,
            stack: options.stack,
            status: EXECUTION_STATUS.QUEUEING,
          });
          return null;
        }
      },
    );
    const child = await flow({ type: 'failed-acquire-test' });
    const parent = await flow();
    await call(parent, child);
    const other = await child.createExecution({ key: child.key, status: EXECUTION_STATUS.QUEUEING });
    const execution = await run(parent);
    const [job] = await execution.getJobs();
    expect(job.status).toBe(JOB_STATUS.FAILED);
    const [aborted] = await child.getExecutions({ where: { parentExecutionId: execution.id } });
    expect(aborted.status).toBe(EXECUTION_STATUS.ABORTED);
    expect(String(job.meta.childExecutionId)).toBe(String(aborted.id));
    expect((await other.reload()).status).toBe(EXECUTION_STATUS.QUEUEING);
    await other.destroy();
  });

  it('passes output through nested calls and respects the native recursion limit', async () => {
    const a = await flow();
    const b = await flow();
    const c = await flow();
    await node(c, 'output', { value: 'nested' });
    const bc = await call(b, c);
    await node(b, 'output', { value: resultOf(bc) }, bc);
    const ab = await call(a, b);
    await node(a, 'output', { value: resultOf(ab) }, ab);
    expect((await run(a)).output).toBe('nested');

    const cyclicA = await flow();
    const cyclicB = await flow();
    await call(cyclicA, cyclicB);
    await call(cyclicB, cyclicA);
    expect((await run(cyclicA)).status).toBe(EXECUTION_STATUS.FAILED);
    expect(await cyclicA.countExecutions()).toBe(1);
    expect(await cyclicB.countExecutions()).toBe(1);
  });

  it('creates and updates call nodes through the designer actions and rejects malformed input mappings', async () => {
    const parent = await flow({ enabled: false });
    const child = await flow();
    const config = { workflowKey: child.key, inputs: {} };
    const created = await root
      .resource('workflows.nodes', parent.id)
      .create({ values: { type: CALL_WORKFLOW, config } });
    expect(created.status).toBe(200);
    const filterByTk = created.body.data.id;
    const saved = await root
      .resource('flow_nodes')
      .update({ filterByTk, values: { config: { ...config, inputs: { data: '{{$context.id}}' } } } });
    expect(saved.status).toBe(200);
    for (const invalid of [
      { inputs: {} },
      { ...config, inputs: [] },
      { ...config, inputs: { constructor: 'unused' } },
    ]) {
      const result = await root.resource('flow_nodes').update({ filterByTk, values: { config: invalid } });
      expect(result.status).toBe(400);
    }
    const stored = await app.db.getRepository('flow_nodes').findOne({ filterByTk });
    expect(stored?.config).toEqual({ ...config, inputs: { data: '{{$context.id}}' } });
  });

  it('filters authorized list results before pagination, including trigger sync overrides', async () => {
    const title = 'Call picker example';
    const asyncTarget = await flow({ type: 'asyncTrigger', sync: false, title });
    const child = await flow({ type: 'syncTrigger', sync: false, title });
    const dynamic = await flow({ type: 'asyncTrigger', sync: true, title });
    await flow({ type: 'uncallable-test', sync: true, title });
    await flow({ enabled: false, title });
    const params = { workflowCallTargets: 1, filter: { title }, sort: ['id'], pageSize: 1 };
    const first = await root.resource('workflows').list(params);
    expect(first.status).toBe(200);
    expect(first.body.data.map((item: { key: string }) => item.key)).toEqual([child.key]);
    expect(first.body.meta.count).toBe(2);
    const next = await root.resource('workflows').list({ ...params, page: 2 });
    expect(next.body.data[0].key).toBe(dynamic.key);
    const normal = await root.resource('workflows').list({ filter: { id: asyncTarget.id } });
    expect(normal.body.data).toHaveLength(1);
    const denied = await app.agent().resource('workflows').list(params);
    expect([401, 403]).toContain(denied.status);
    const member = await app.db
      .getRepository('users')
      .create({ values: { nickname: 'Workflow reader', roles: ['member'] } });
    app.acl.getRole('member').grantAction('workflows:list', { filter: { id: dynamic.id } });
    const reader = await app.agent().login(member, 'member');
    const scoped = await reader.resource('workflows').list(params);
    expect(scoped.status).toBe(200);
    expect(scoped.body.meta.count).toBe(1);
    expect(scoped.body.data[0].key).toBe(dynamic.key);
  });
});
