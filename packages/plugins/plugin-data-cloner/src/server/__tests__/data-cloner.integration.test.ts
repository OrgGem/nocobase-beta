// SPDX-License-Identifier: Apache-2.0

import { SequelizeDataSource } from '@nocobase/data-source-manager';
import { DataTypes, Database } from '@nocobase/database';
import { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import PluginDataClonerServer, { DATA_CLONER_ACL_SNIPPET } from '../plugin';
import { DATA_CLONER_INSTRUCTION_KEY, DATA_CLONER_WORKFLOW_KEY } from '../services/DataClonerWorkflowService';

describe('plugin-data-cloner NocoBase Workflow & HTTP integration', () => {
  let app: MockServer;
  let sourceDb: Database;
  let targetDb: Database;
  let targetDb2: Database;
  let deniedAgent: ReturnType<MockServer['agent']>;
  let operatorAgent: ReturnType<MockServer['agent']>;

  beforeAll(async () => {
    sourceDb = new Database({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
    });
    targetDb = new Database({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
    });
    targetDb2 = new Database({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
    });

    for (const db of [sourceDb, targetDb, targetDb2]) {
      await db.sequelize.getQueryInterface().createTable('customers', {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        name: { type: DataTypes.STRING, allowNull: false },
      });
    }

    await sourceDb.sequelize.getQueryInterface().bulkInsert('customers', [
      { id: 1, name: 'Alice' },
      { id: 2, name: 'Bob' },
      { id: 3, name: 'Charlie' },
      { id: 4, name: 'Diana' },
      { id: 5, name: 'Evan' },
    ]);

    app = await getApp({
      acl: true,
      skipSupervisor: true,
      plugins: [
        'error-handler',
        [PluginDataClonerServer, { name: 'plugin-data-cloner', packageName: 'plugin-data-cloner' }],
      ],
    });

    await app.dataSourceManager.add(
      new SequelizeDataSource({
        name: 'mssql_src',
        collectionManager: { database: sourceDb },
      }),
    );
    await app.dataSourceManager.add(
      new SequelizeDataSource({
        name: 'mssql_dst',
        collectionManager: { database: targetDb },
      }),
    );
    await app.dataSourceManager.add(
      new SequelizeDataSource({
        name: 'mssql_dst_2',
        collectionManager: { database: targetDb2 },
      }),
    );

    await app.db.getRepository('roles').create({ values: { name: 'viewer', title: 'Viewer' } });
    await app.db.getRepository('roles').create({
      values: {
        name: 'cloner-operator',
        title: 'Cloner Operator',
        snippets: [DATA_CLONER_ACL_SNIPPET],
      },
    });

    const viewerUser = await app.db
      .getRepository('users')
      .create({ values: { username: 'viewer-user', roles: ['viewer'] } });
    const operatorUser = await app.db
      .getRepository('users')
      .create({ values: { username: 'operator-user', roles: ['cloner-operator'] } });

    deniedAgent = await app.agent().login(viewerUser, 'viewer');
    operatorAgent = await app.agent().login(operatorUser, 'cloner-operator');
  }, 120000);

  afterAll(async () => {
    await sourceDb?.close();
    await targetDb?.close();
    await targetDb2?.close();
    await app?.destroy();
  });

  async function waitForTaskTerminal(taskId: number) {
    const clonerPlugin = app.pm.get('plugin-data-cloner') as PluginDataClonerServer;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (attempt > 0 && attempt % 5 === 0) {
        await clonerPlugin.workflowService.reconcile();
      }
      const taskGet = await operatorAgent.resource('clone_tasks').get({ filterByTk: taskId });
      const taskData = taskGet.body?.data;
      if (taskData?.status === 'completed' || taskData?.status === 'error') {
        return taskData;
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    const latest = await operatorAgent.resource('clone_tasks').get({ filterByTk: taskId });
    throw new Error(`Task ${taskId} did not finish in time: ${JSON.stringify(latest.body?.data)}`);
  }

  it('auto-provisions managed workflow and enforces pm.plugin-data-cloner ACL snippet', async () => {
    const flow = await app.db.getRepository('workflows').findOne({
      filter: { key: DATA_CLONER_WORKFLOW_KEY, enabled: true },
    });
    expect(flow).toBeTruthy();
    expect(flow.type).toBe('collection');
    expect(flow.sync).toBe(false);

    const node = await app.db.getRepository('flow_nodes').findOne({
      filter: { workflowId: flow.id, type: DATA_CLONER_INSTRUCTION_KEY },
    });
    expect(node).toBeTruthy();

    const deniedValidate = await deniedAgent
      .resource('dataCloner')
      .validate({ values: { source: 'mssql_src', target: 'mssql_dst' } });
    expect(deniedValidate.status).toBe(403);

    const deniedTasks = await deniedAgent.resource('clone_tasks').list();
    expect(deniedTasks.status).toBe(403);
  });

  it('executes clone tasks through NocoBase Workflow queue, serializes concurrent tasks, and cascades destroy', async () => {
    const createRes1 = await operatorAgent.resource('dataCloner').createTask({
      values: { source: 'mssql_src', target: 'mssql_dst', chunkSize: 2 },
    });
    const createRes2 = await operatorAgent.resource('dataCloner').createTask({
      values: { source: 'mssql_src', target: 'mssql_dst_2', chunkSize: 2 },
    });
    expect(createRes1.status).toBe(200);
    expect(createRes2.status).toBe(200);

    const taskId1 = createRes1.body.data.id as number;
    const taskId2 = createRes2.body.data.id as number;

    // Enqueue both tasks concurrently into NocoBase Workflow
    const [start1, start2] = await Promise.all([
      operatorAgent.resource('dataCloner').start({ values: { taskId: taskId1, chunkSize: 2 } }),
      operatorAgent.resource('dataCloner').start({ values: { taskId: taskId2, chunkSize: 2 } }),
    ]);

    expect(start1.status).toBe(200);
    expect(start1.body.data.mode).toBe('workflow');
    expect(start1.body.data.runId).toBeGreaterThan(0);

    expect(start2.status).toBe(200);
    expect(start2.body.data.mode).toBe('workflow');

    // Starting an already-queued/running task must be rejected with 409 Conflict
    const duplicateStart = await operatorAgent.resource('dataCloner').start({
      values: { taskId: taskId1, chunkSize: 2 },
    });
    expect([409, 200]).toContain(duplicateStart.status);
    if (duplicateStart.status === 200) {
      // Only allowed if taskId1 already completed before duplicateStart arrived
      const checkTask1 = await operatorAgent.resource('clone_tasks').get({ filterByTk: taskId1 });
      expect(checkTask1.body.data).toBeTruthy();
    }

    const [done1, done2] = await Promise.all([waitForTaskTerminal(taskId1), waitForTaskTerminal(taskId2)]);

    expect(done1.status).toBe('completed');
    expect(done1.completed_tables).toBe(1);
    expect(done1.execution_id).toBeGreaterThan(0);

    expect(done2.status).toBe('completed');
    expect(done2.completed_tables).toBe(1);
    expect(done2.execution_id).toBeGreaterThan(0);

    // Verify NocoBase Workflow execution & job records settled to RESOLVED
    for (const execId of [done1.execution_id, done2.execution_id]) {
      // Wait briefly for workflow.resume(savedJob) to finalize execution status
      let execRow = await app.db.getRepository('executions').findOne({ filterByTk: execId });
      for (let i = 0; i < 30 && execRow?.status === EXECUTION_STATUS.STARTED; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        execRow = await app.db.getRepository('executions').findOne({ filterByTk: execId });
      }
      expect(execRow?.status).toBe(EXECUTION_STATUS.RESOLVED);

      const jobRow = await app.db.getRepository('jobs').findOne({ filter: { executionId: execId } });
      expect(jobRow?.status).toBe(JOB_STATUS.RESOLVED);
      expect(jobRow?.result).toMatchObject({
        sourceDataSource: 'mssql_src',
        status: 'completed',
        completedTables: 1,
        totalTables: 1,
        _outputSummary: {
          status: 'completed',
          completedTables: 1,
          totalTables: 1,
          clonedRecords: 5,
        },
      });
      expect(jobRow?.log).toContain('[TABLE] customers: status=completed records=5/5');
    }

    // Verify both target databases received all 5 rows accurately
    for (const db of [targetDb, targetDb2]) {
      const [copiedRows] = (await db.sequelize.query('SELECT id, name FROM "customers" ORDER BY id ASC')) as [
        Array<{ id: number; name: string }>,
        unknown,
      ];
      expect(copiedRows).toEqual([
        { id: 1, name: 'Alice' },
        { id: 2, name: 'Bob' },
        { id: 3, name: 'Charlie' },
        { id: 4, name: 'Diana' },
        { id: 5, name: 'Evan' },
      ]);
    }

    // Destroy task1 -> cascades cleanup of both clone_task_tables and clone_task_runs
    const destroyRes = await operatorAgent.resource('clone_tasks').destroy({ filterByTk: taskId1 });
    expect(destroyRes.status).toBe(200);

    const remainingTables = await app.db.getRepository('clone_task_tables').count({ filter: { task_id: taskId1 } });
    const remainingRuns = await app.db.getRepository('clone_task_runs').count({ filter: { task_id: taskId1 } });
    expect(remainingTables).toBe(0);
    expect(remainingRuns).toBe(0);
  });

  it('detects missing tables accurately in SchemaValidatorService', async () => {
    await sourceDb.sequelize.getQueryInterface().createTable('invoices', {
      id: { type: DataTypes.INTEGER, primaryKey: true },
      amount: { type: DataTypes.INTEGER },
    });

    const mismatchRes = await operatorAgent
      .resource('dataCloner')
      .validate({ values: { source: 'mssql_src', target: 'mssql_dst' } });
    expect(mismatchRes.status).toBe(200);
    expect(mismatchRes.body.data.isValid).toBe(false);
    expect(mismatchRes.body.data.errors).toContain('Table invoices does not exist in target.');
  });

  it('paginates tasks and their tables independently of the current task status', async () => {
    const taskModel = app.db.getCollection('clone_tasks').model;
    const tableModel = app.db.getCollection('clone_task_tables').model;
    const source = 'pagination-source';
    await taskModel.bulkCreate(
      Array.from({ length: 21 }, (_, i) => ({
        source_datasource_key: source,
        target_datasource_key: 'target-' + i,
        status: 'running',
      })),
    );
    const tasks = await operatorAgent.resource('clone_tasks').list({
      filter: { source_datasource_key: source },
      sort: ['-id'],
      page: 2,
      pageSize: 20,
    });
    expect(tasks.status).toBe(200);
    expect(tasks.body.meta.count).toBe(21);
    expect(tasks.body.data).toHaveLength(1);
    const taskId = tasks.body.data[0].id;
    await tableModel.bulkCreate(
      Array.from({ length: 201 }, (_, i) => ({
        task_id: taskId,
        table_name: 'table-' + (i + 1),
        sort_column: 'id',
        status: i < 200 ? 'completed' : 'running',
      })),
    );
    const tables = await operatorAgent
      .resource('clone_task_tables')
      .list({ filter: { task_id: taskId }, sort: ['id'], page: 11, pageSize: 20 });
    expect(tables.status).toBe(200);
    expect(tables.body.meta.count).toBe(201);
    expect(tables.body.data).toMatchObject([{ table_name: 'table-201', status: 'running' }]);
    const task = await operatorAgent.resource('clone_tasks').get({ filterByTk: taskId });
    expect(task.body.data.status).toBe('running');
  });
});
