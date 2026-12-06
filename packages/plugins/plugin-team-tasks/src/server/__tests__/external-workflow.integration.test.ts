/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { PluginDataSourcePostgresServer } from '../../../../plugin-data-source-postgres/src/server/plugin';
import { GATES, MANUAL_FORM, SOURCE, STAGES } from '../../shared/lifecycle';
import type { Stage } from '../../shared/lifecycle';
import TeamTasksPlugin from '../plugin';
import { eventKey } from '../workflows';

describe.skipIf(process.env.TEAM_TASKS_TEST_POSTGRES !== '1')(
  'team tasks with real PostgreSQL and native Manual',
  () => {
    let app: MockServer;
    let pg: Client;
    let container: string;
    let manager: ReturnType<MockServer['agent']>;
    let owner: typeof manager;
    let reviewer: typeof manager;
    let second: typeof manager;
    let ownerId: number;
    let a: number;
    let b: number;
    const values = (data: object) => ({ values: data });

    beforeAll(async () => {
      const password = randomUUID();
      container = execFileSync(
        'docker',
        [
          'run',
          '--rm',
          '-d',
          '-p',
          '127.0.0.1::5432',
          '--tmpfs',
          '/var/lib/postgresql/data',
          '-e',
          'POSTGRES_PASSWORD=' + password,
          'postgres:16',
        ],
        { encoding: 'utf8' },
      ).trim();
      const port = Number(
        execFileSync('docker', ['port', container, '5432/tcp'], { encoding: 'utf8' }).trim().split(':').pop(),
      );
      const connection = { host: '127.0.0.1', port, database: 'postgres', password };
      await vi.waitFor(
        async () => {
          const candidate = new Client({ ...connection, user: 'postgres' });
          try {
            await candidate.connect();
            pg = candidate;
          } catch (error) {
            await candidate.end();
            throw error;
          }
        },
        { timeout: 30000, interval: 300 },
      );
      const root = await mkdtemp(join(tmpdir(), 'team-tasks-test-'));
      app = await getApp({
        acl: true,
        database: { storage: join(root, 'main.sqlite') },
        skipSupervisor: true,
        plugins: [
          'error-handler',
          'data-source-main',
          'workflow-manual',
          [PluginDataSourcePostgresServer, { name: 'plugin-data-source-postgres' }],
          [TeamTasksPlugin, { name: 'plugin-team-tasks' }],
        ],
      });
      manager = await app.agent().login(await app.db.getRepository('users').findOne());
      const created = await manager.resource('dataSources').create(
        values({
          key: SOURCE,
          displayName: SOURCE,
          type: 'postgres-external',
          enabled: true,
          options: {
            ...connection,
            username: 'postgres',
            schema: 'team_tasks',
            addAllCollections: false,
            selectedCollections: [],
          },
        }),
      );
      expect(created.status, created.text).toBe(200);
      await vi.waitFor(() => expect(app.dataSourceManager.get(SOURCE)).toBeTruthy(), { timeout: 10000 });
      const users = await app.db.getRepository('users').createMany({
        records: ['owner', 'reviewer', 'second'].map((name) => ({
          username: name,
          nickname: name,
          roles: ['member'],
        })),
      });
      [ownerId, a, b] = users.map((u) => u.id);
      owner = await app.agent().login(users[0]);
      reviewer = await app.agent().login(users[1]);
      second = await app.agent().login(users[2]);
    }, 120000);
    afterAll(async () => {
      try {
        await app?.destroy();
        await pg?.end();
      } finally {
        if (container && /^[a-f0-9]{64}$/.test(container)) execFileSync('docker', ['rm', '-f', container]);
      }
    }, 30000);

    it('initializes twice, denies settings to members and exposes read-only task views', async () => {
      const denied = await owner.resource('teamTasks').initialize();
      expect(denied.status).toBe(403);
      for (let i = 0; i < 2; i++) {
        const resp = await manager.resource('teamTasks').initialize();
        expect(resp.status, resp.text).toBe(200);
        expect(resp.body.data.workflows).toHaveLength(6);
        expect(resp.body.data.ready).toBe(true);
      }
      const source = app.dataSourceManager.get(SOURCE);
      expect(source.collectionManager.getCollection('tasks').filterTargetKey).toBe('id');
      expect(source.collectionManager.getCollection('tasks').getField('stage').options.interface).toBe('select');
      expect(app.db.getCollection('tasks')).toBeUndefined();
      await expect(pg.query("UPDATE team_tasks.tasks SET stage='done'")).rejects.toThrow(/view/i);
      const config = await manager.resource('teamTasks').saveProject(
        values({
          code: 'OPS',
          intakeRole: 'member',
          routes: STAGES.map((stage) => ({
            stage,
            ownerId,
            reviewerIds: [a, b],
            hours: 8,
            rejectTo: GATES[stage].rejectTo,
          })),
        }),
      );
      expect(config.status, config.text).toBe(200);
    }, 60000);

    it('runs intake through release, including rejection, resubmission, quorum, unauthorized votes and concurrent submissions', async () => {
      const request = { project: 'OPS', title: 'Orders release', requestKey: randomUUID() };
      const create = await owner.resource('teamTasks').createTask(values(request));
      expect(create.status, create.text).toBe(200);
      const taskId = create.body.data.id;
      const tableRow = await manager
        .get((app.dataSourceManager.get(SOURCE).resourceManager.options.prefix || '').replace(/\/$/, '') + '/tasks:get')
        .set('X-Data-Source', SOURCE)
        .query({ filterByTk: taskId });
      expect(tableRow.status, tableRow.text).toBe(200);
      expect(tableRow.body.data).toMatchObject({ title: 'Orders release', stage: 'intake', revision: 1 });
      expect((await owner.resource('teamTasks').createTask(values(request))).body.data.id).toBe(taskId);
      const state = async () => (await pg.query('SELECT * FROM team_tasks.tasks WHERE id=$1', [taskId])).rows[0];
      const routes: Array<[Stage, boolean]> = [
        ['intake', true],
        ['analysis', true],
        ['development', true],
        ['test', false],
        ['development', true],
        ['test', true],
        ['uat', true],
        ['golive', true],
      ];
      for (const [stage, approve] of routes) {
        const task = await state();
        expect(task.stage).toBe(stage);
        const submission = values({ taskId, revision: task.revision, evidence: 'Evidence for ' + stage });
        expect((await reviewer.resource('teamTasks').submit(submission)).status).toBe(403);
        const [one, two] = await Promise.all([
          owner.resource('teamTasks').submit(submission),
          owner.resource('teamTasks').submit(submission),
        ]);
        expect(one.status, one.text).toBe(200);
        expect(two.body.data.id).toBe(one.body.data.id);
        const executionFilter = { eventKey: eventKey(one.body.data.id) };
        const manualTasks = async () => {
          const execution = await app.db.getRepository('executions').findOne({ filter: executionFilter });
          return execution
            ? app.db
                .getRepository('workflowManualTasks')
                .find({ filter: { executionId: execution.id }, sort: ['userId'] })
            : [];
        };
        await vi.waitFor(async () => expect(await manualTasks()).toHaveLength(2), { timeout: 12000 });
        expect(await app.db.getRepository('executions').count({ filter: executionFilter })).toBe(1);
        const [first, other] = await manualTasks();
        const vote = (id: number, yes: boolean, reason: string) => ({
          filterByTk: id,
          values: {
            result: {
              [MANUAL_FORM]: { reason },
              _: yes ? 'approve' : 'reject',
            },
          },
        });
        expect((await owner.resource('teamTasks').reviewDetail({ filterByTk: first.id })).status).toBe(404);
        expect((await reviewer.resource('teamTasks').reviewDetail({ filterByTk: first.id })).body.data.evidence).toBe(
          'Evidence for ' + stage,
        );
        expect((await owner.resource('workflowManualTasks').submit(vote(first.id, true, ''))).status).toBe(403);
        if (!approve)
          expect((await reviewer.resource('workflowManualTasks').submit(vote(first.id, false, ' '))).status).toBe(400);
        const decision = await reviewer
          .resource('workflowManualTasks')
          .submit(vote(first.id, approve, approve ? '' : 'Fix failing tests'));
        expect(decision.status, decision.text).toBe(202);
        if (stage === 'analysis' || stage === 'golive') {
          expect((await state()).status).toBe('in_review');
          expect((await second.resource('workflowManualTasks').submit(vote(other.id, true, 'OK'))).status).toBe(202);
        }
        await vi.waitFor(async () => expect((await state()).revision).toBe(task.revision + 1), { timeout: 12000 });
        expect((await owner.resource('teamTasks').submit(submission)).status).toBe(409);
      }
      const task = await state();
      expect(task.stage).toBe('release');
      const receipt = await owner
        .resource('teamTasks')
        .release(values({ taskId, revision: task.revision, evidence: 'Deploy 983, smoke OK' }));
      expect(receipt.status, receipt.text).toBe(200);
      expect((await state()).stage).toBe('done');
      const history = await pg.query(
        'SELECT status, decisions FROM team_tasks."taskReviews" WHERE "taskId"=$1 ORDER BY revision',
        [taskId],
      );
      expect(history.rows).toHaveLength(8);
      expect(history.rows[3]).toMatchObject({ status: 'rejected', decisions: [{ reason: 'Fix failing tests' }] });
    }, 120000);

    it('recovers a lost dispatch and reopens canceled work for the current owner', async () => {
      const create = await owner
        .resource('teamTasks')
        .createTask(values({ project: 'OPS', title: 'Recovery', requestKey: randomUUID() }));
      const taskId = create.body.data.id;
      const engine = app.pm.get<import('@nocobase/plugin-workflow').default>('workflow');
      const dispatch = vi.spyOn(engine, 'trigger').mockImplementationOnce(() => {
        throw new Error('Dispatcher temporarily unavailable');
      });
      const submit = await owner
        .resource('teamTasks')
        .submit(values({ taskId, revision: 1, evidence: 'Intake evidence' }));
      dispatch.mockRestore();
      expect(submit.status, submit.text).toBe(200);
      const id = submit.body.data.id;
      await pg.query('UPDATE team_tasks_store.reviews SET "nextCheckAt"=now() WHERE id=$1', [id]);
      const recovered = await manager.resource('teamTasks').recover();
      expect(recovered.status, recovered.text).toBe(200);
      const getExecution = () => app.db.getRepository('executions').findOne({ filter: { eventKey: eventKey(id) } });
      await vi.waitFor(async () => expect((await getExecution())?.status).toBe(0), { timeout: 12000 });
      await vi.waitFor(
        async () =>
          expect(
            await app.db.getRepository('workflowManualTasks').count({
              filter: { executionId: (await getExecution()).id },
            }),
          ).toBe(2),
        { timeout: 12000 },
      );
      const cancel = await manager.resource('executions').cancel({ filterByTk: (await getExecution()).id });
      expect(cancel.status, cancel.text).toBeLessThan(300);
      await vi.waitFor(
        async () => {
          const result = await pg.query('SELECT stage,revision,status FROM team_tasks.tasks WHERE id=$1', [taskId]);
          expect(result.rows[0]).toMatchObject({ stage: 'intake', revision: 2, status: 'in_progress' });
        },
        { timeout: 12000 },
      );
      expect((await pg.query('SELECT status FROM team_tasks."taskReviews" WHERE id=$1', [id])).rows[0].status).toBe(
        'interrupted',
      );
    }, 30000);

    it('delivers a committed Manual decision when its resume message is lost', async () => {
      const task = await owner.resource('teamTasks').createTask(
        values({
          project: 'OPS',
          title: 'Resume after restart',
          requestKey: randomUUID(),
        }),
      );
      const taskId = task.body.data.id;
      const review = await owner
        .resource('teamTasks')
        .submit(values({ taskId, revision: 1, evidence: 'Intake evidence' }));
      const reviewId = review.body.data.id;
      const findManual = async () => {
        const execution = await app.db
          .getRepository('executions')
          .findOne({ filter: { eventKey: eventKey(reviewId) } });
        if (execution)
          return app.db
            .getRepository('workflowManualTasks')
            .findOne({ filter: { executionId: execution.id, userId: a } });
      };
      await vi.waitFor(async () => expect(await findManual()).toBeTruthy(), { timeout: 12000 });
      const manual = await findManual();
      const engine = app.pm.get<import('@nocobase/plugin-workflow').default>('workflow');
      const resume = vi.spyOn(engine, 'resume').mockResolvedValueOnce(undefined);
      try {
        const vote = await reviewer.resource('workflowManualTasks').submit({
          filterByTk: manual.id,
          values: { result: { [MANUAL_FORM]: { reason: 'Approved at intake' }, _: 'approve' } },
        });
        expect(vote.status, vote.text).toBe(202);
        expect(resume).toHaveBeenCalledOnce();
      } finally {
        resume.mockRestore();
      }
      const jobs = app.db.getCollection('jobs').model;
      await app.db.sequelize
        .getQueryInterface()
        .bulkUpdate(
          jobs.getTableName(),
          { [jobs.rawAttributes.updatedAt.field]: new Date(Date.now() - 60_000).toISOString().replace('Z', '+00:00') },
          { id: manual.jobId },
        );
      await pg.query('UPDATE team_tasks_store.reviews SET "nextCheckAt"=now() WHERE id=$1', [reviewId]);
      expect((await manager.resource('teamTasks').recover()).status).toBe(200);
      await vi.waitFor(
        async () => {
          const result = await pg.query('SELECT stage,revision FROM team_tasks.tasks WHERE id=$1', [taskId]);
          expect(result.rows[0]).toMatchObject({ stage: 'analysis', revision: 2 });
        },
        { timeout: 12000 },
      );
    }, 30000);
  },
);
