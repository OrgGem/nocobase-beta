// SPDX-License-Identifier: Apache-2.0

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SequelizeDataSource } from '@nocobase/data-source-manager';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  JOB_STATUS,
  type ExecutionModel,
  type FlowNodeModel,
  type JobModel,
  type Processor,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import { createMockServer, type MockServer } from '@nocobase/test';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { COLLECTIONS, PLUGIN_NAME } from '../../shared/constants';
import RclonePlugin from '../plugin';
import type { RcloneTransferInstruction } from '../workflow/RcloneTransferInstruction';

let directory: string;
let app: MockServer;
let ds2: SequelizeDataSource;
let workflow: WorkflowPlugin;
const transfer = {
  connectionId: 1,
  operation: 'sync/copy',
  srcFs: 'a:',
  dstFs: 'b:',
  status: 'completed',
  triggerSource: 'workflow',
};

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rclone-handoff-'));
  app = await createMockServer({
    skipSupervisor: true,
    acl: false,
    database: { dialect: 'sqlite', storage: path.join(directory, 'main.sqlite') },
    plugins: [
      'field-sort',
      'system-settings',
      'users',
      'auth',
      'acl',
      'data-source-manager',
      'data-source-main',
      'error-handler',
      'workflow',
      'workflow-delay',
      [RclonePlugin, { name: PLUGIN_NAME, packageName: PLUGIN_NAME, enabled: true, isPreset: true }],
    ],
    beforeInstall: async (server) => {
      server.db.collection({ name: 'effects', fields: [{ type: 'string', name: 'tag' }] });
    },
  });
  (app.pm.get(PLUGIN_NAME) as RclonePlugin).reconciler.stop();
  workflow = app.pm.get('workflow') as WorkflowPlugin;
  ds2 = new SequelizeDataSource({
    name: 'ds2',
    collectionManager: { dialect: 'sqlite', storage: path.join(directory, 'ds2.sqlite') },
  });
  ds2.collectionManager.db.collection({ name: 'effects', fields: [{ type: 'string', name: 'tag' }] });
  await ds2.collectionManager.sync();
  await app.dataSourceManager.add(ds2);
}, 45_000);

afterAll(async () => {
  await app?.stop();
  await ds2?.collectionManager.db.close();
  if (directory) await fs.rm(directory, { recursive: true, force: true });
});

async function preparePath(steps: Array<{ type: string; config?: Record<string, unknown> }>) {
  const wf = (await app.db
    .getRepository('workflows')
    .create({ values: { type: 'collection', config: { collection: 'users', mode: 1 } } })) as WorkflowModel;
  const root = await wf.createNode({ type: 'rclone-transfer', config: {} });
  const nodes = [root];
  let previous = root;
  for (const step of steps) {
    const next = await wf.createNode({ ...step, upstreamId: previous.id });
    await previous.update({ downstreamId: next.id });
    nodes.push(next);
    previous = next;
  }
  const id = () => workflow.snowflake.getUniqueID().toString();
  const exec = await app.db.getRepository('executions').create({
    values: {
      id: id(),
      workflowId: wf.id,
      key: wf.key,
      dispatched: true,
      status: EXECUTION_STATUS.STARTED,
      context: {},
    },
  });
  const task = await app.db
    .getRepository(COLLECTIONS.tasks)
    .create({ values: { ...transfer, workflowId: wf.id, executionId: exec.id } });
  const job = await app.db.getRepository('jobs').create({
    values: {
      id: id(),
      executionId: exec.id,
      nodeId: root.id,
      nodeKey: root.key,
      status: JOB_STATUS.RESOLVED,
      result: { taskId: task.id, success: true, resumeToken: 'resume' },
    },
  });
  await task.update({ workflowJobId: String(job.id), resumePending: true, resumeToken: 'resume' });
  async function createPreparedProcessor() {
    const execution = (await app.db
      .getRepository('executions')
      .findOne({ filterByTk: exec.id, appends: ['workflow', 'workflow.nodes', 'jobs'] })) as ExecutionModel;
    const anchor = execution.jobs?.find((row) => String(row.id) === String(job.id));
    if (!anchor) throw new Error('Rclone job missing from fixture');
    anchor.execution = execution;
    return { processor: workflow.createProcessor(execution), anchor };
  }
  async function resume() {
    const { processor, anchor } = await createPreparedProcessor();
    await processor.resume(anchor);
  }
  return { exec, task, job, nodes, resume, createPreparedProcessor };
}

it('resumes on the public Processor contract without monkey-patching methods or creating a secondary ledger table', async () => {
  const db = ds2.collectionManager.db;
  const fixture = await preparePath([
    { type: 'create', config: { collection: 'ds2:effects', params: { values: { tag: 'public-contract' } } } },
    { type: 'query', config: { collection: 'ds2:effects', multiple: true } },
  ]);
  const { processor, anchor } = await fixture.createPreparedProcessor();
  const origRun = processor.run;
  const origExit = processor.exit;
  const origSaveJob = processor.saveJob;
  const origGetScopeTransaction = processor.getScopeTransaction;

  const instruction = workflow.instructions.get('rclone-transfer') as RcloneTransferInstruction;
  const createInstr = workflow.instructions.get('create');
  if (!createInstr || typeof createInstr.run !== 'function') {
    throw new Error('Expected built-in create instruction');
  }
  const origCreateRun = createInstr.run;
  const observedRefs: Array<boolean> = [];
  const spy = vi.spyOn(createInstr, 'run').mockImplementationOnce(async (...args) => {
    const activeProc = args[2];
    observedRefs.push(
      activeProc.run === origRun,
      activeProc.exit === origExit,
      activeProc.saveJob === origSaveJob,
      activeProc.getScopeTransaction === origGetScopeTransaction,
    );
    return origCreateRun.apply(createInstr, args);
  });

  try {
    await processor.resume(anchor);
    expect(observedRefs).toEqual([true, true, true, true]);
    expect(instruction).toBeDefined();
    expect((await fixture.exec.reload()).get('status')).toBe(EXECUTION_STATUS.RESOLVED);
    expect((await fixture.task.reload()).get('resumePending')).toBe(false);
    expect(await db.getRepository('effects').count({ filter: { tag: 'public-contract' } })).toBe(1);
    const [rows] = await db.sequelize.query("SELECT name FROM sqlite_master WHERE name = '_rclone_wf_tx_ledger'");
    expect(rows).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

it('rejects synchronous or transaction-scoped execution cleanly without leaving a pending job', async () => {
  const instruction = workflow.instructions.get('rclone-transfer') as RcloneTransferInstruction;
  const saveJob = vi.fn();
  const node = { id: 1, key: 'sync_rc', config: { failOnError: true } } as unknown as FlowNodeModel;
  const syncProcessor = {
    execution: { id: 100, workflowId: 10 },
    isInstructionSync: () => true,
    getParsedValue: (v: unknown) => v,
    saveJob,
  } as unknown as Processor;

  const failedRes = await instruction.run(node, null as unknown as JobModel, syncProcessor);
  expect(failedRes).toMatchObject({
    status: JOB_STATUS.FAILED,
    result: { success: false, error: expect.stringMatching(/synchronous workflow|transaction scope/i) },
  });
  expect(saveJob).not.toHaveBeenCalled();

  const ignoredNode = { id: 2, key: 'sync_rc_ignore', config: { failOnError: false } } as unknown as FlowNodeModel;
  const resolvedRes = await instruction.run(ignoredNode, null as unknown as JobModel, syncProcessor);
  expect(resolvedRes).toMatchObject({
    status: JOB_STATUS.RESOLVED,
    result: { success: false },
  });
});

it('continues when this worker has resolved its own pre-saved Rclone job', async () => {
  const fixture = await preparePath([
    { type: 'rclone-transfer', config: { failOnError: false } },
    { type: 'create', config: { collection: 'effects', params: { values: { tag: 'local-resolution' } } } },
  ]);
  const instruction = workflow.instructions.get('rclone-transfer') as RcloneTransferInstruction;
  const hook = vi.spyOn(instruction, 'run').mockImplementationOnce(async (node, prev, processor) => {
    const pending = processor.saveJob({
      nodeId: node.id,
      nodeKey: node.key,
      upstreamId: prev.id,
      status: JOB_STATUS.PENDING,
    });
    await pending.save();
    pending.set({ status: JOB_STATUS.RESOLVED, result: { success: false } });
    return pending;
  });
  try {
    await fixture.resume();
    expect((await fixture.exec.reload()).get('status')).toBe(EXECUTION_STATUS.RESOLVED);
    expect(await app.db.getRepository('effects').count({ filter: { tag: 'local-resolution' } })).toBe(1);
  } finally {
    hook.mockRestore();
  }
});

it.each(['parked', 'finished', 'saved Create'])(
  'skips already-persisted downstream steps on duplicate resume after %s',
  async (state) => {
    const steps = [
      { type: 'create', config: { collection: 'effects', params: { values: { tag: state } } } },
      ...(state !== 'finished'
        ? [{ type: 'delay', config: { duration: 120, unit: 1000, endStatus: JOB_STATUS.RESOLVED } }]
        : []),
    ];
    const fixture = await preparePath(steps);
    if (state === 'saved Create') {
      await app.db.sequelize.transaction(async (transaction) => {
        await app.db.getRepository('effects').create({ values: { tag: state }, transaction });
        await app.db.getRepository('jobs').create({
          transaction,
          values: {
            executionId: fixture.exec.id,
            id: workflow.snowflake.getUniqueID().toString(),
            upstreamId: fixture.job.id,
            nodeId: fixture.nodes[1].id,
            nodeKey: fixture.nodes[1].key,
            status: JOB_STATUS.RESOLVED,
          },
        });
      });
      await fixture.resume();
    } else {
      await fixture.resume();
      await fixture.resume();
    }

    expect(await app.db.getRepository('effects').count({ filter: { tag: state } })).toBe(1);
    const jobs = (await app.db.getRepository('jobs').find({ filter: { executionId: fixture.exec.id } })) as JobModel[];
    for (const node of fixture.nodes) {
      expect(jobs.filter((j) => String(j.nodeId) === String(node.id))).toHaveLength(1);
    }
    expect((await fixture.exec.reload()).get('status')).toBe(
      state === 'finished' ? EXECUTION_STATUS.RESOLVED : EXECUTION_STATUS.STARTED,
    );
  },
);
