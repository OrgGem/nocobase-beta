/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type { DatabaseDataSource, SequelizeDataSource } from '@nocobase/data-source-manager';
import type { Model, Transaction } from '@nocobase/database';
import type { ExecutionModel } from '@nocobase/plugin-workflow';
import { Plugin } from '@nocobase/server';
import { ADMIN, MANUAL_FORM, NAMESPACE, SCHEMA, SOURCE, STAGES, tExpr, workflowKey } from '../shared/lifecycle';
import { initializeSchema } from './migrations/external/001-initial';
import { TaskStore } from './store';
import { object, projectInput, TaskError } from './validation';
import { enabledWorkflow, nativeUserIds, provisionWorkflows, reviewIdOf, synchronizeReview } from './workflows';

const VIEWS = ['tasks', 'taskReviews'];
const MANAGEMENT = ['status', 'initialize', 'saveProject', 'people', 'recover'];
type Action = (ctx: Context) => Promise<unknown>;

export default class TeamTasksPlugin extends Plugin {
  private timer?: NodeJS.Timeout;
  private recovery?: Promise<void>;
  private source() {
    const manager = this.app.dataSourceManager;
    const source = manager.get(SOURCE) as SequelizeDataSource | undefined;
    const connector = manager.factory.getClass('postgres-external');
    if (!source || !connector || !(source instanceof connector))
      throw new TaskError('Configure the external PostgreSQL source teamTasks', 409);
    const db = source.collectionManager.db;
    if (
      db === this.db ||
      db.sequelize === this.db.sequelize ||
      db.options.dialect !== 'postgres' ||
      db.options.schema !== SCHEMA
    ) {
      throw new TaskError('Select the team_tasks schema on the external PostgreSQL source', 409);
    }
    return source;
  }
  private store() {
    return new TaskStore(this.source().collectionManager.db.sequelize);
  }
  private tKey = (key: string) => String(this.t(key));
  private async initialize(ctx: Context) {
    const lock = await this.app.lockManager.tryAcquire('team-tasks:initialize', 30000);
    await lock.runExclusive(async () => {
      const source = this.source();
      await initializeSchema(source.collectionManager.db.sequelize);
      const repo = this.db.getRepository('dataSourcesCollections');
      for (const name of VIEWS) {
        const filter = { dataSourceKey: SOURCE, name };
        const collection = await repo.findOne({ filter });
        if (!collection)
          await repo.create({
            values: {
              ...filter,
              title: tExpr(name === 'tasks' ? 'Tasks' : 'Review history'),
              tableName: name,
              filterTargetKey: 'id',
              titleField: name === 'tasks' ? 'title' : 'id',
              view: true,
              writableView: false,
            },
          });
        else if (collection.get('filterTargetKey') !== 'id')
          await repo.update({ filter, values: { filterTargetKey: 'id' } });
      }
      // Use the connector's normal import path so selected-table mode, local field metadata and HA notifications are preserved.
      const loadContext = Object.create(ctx) as Context;
      Object.defineProperty(loadContext, 'action', {
        value: { resourceName: 'dataSources', actionName: 'loadTables', params: { values: {} } },
      });
      await (source as DatabaseDataSource).loadTables(loadContext, VIEWS);
      const fields = this.db.getRepository('dataSourcesFields');
      for (const name of VIEWS) {
        const enums =
          name === 'tasks'
            ? {
                stage: [...STAGES, 'release', 'done'],
                priority: ['low', 'normal', 'high', 'urgent'],
                status: ['in_progress', 'in_review', 'done'],
              }
            : { stage: [...STAGES], rejectTo: [...STAGES], status: ['pending', 'approved', 'rejected', 'interrupted'] };
        const parent = await repo.findOne({ filter: { dataSourceKey: SOURCE, name } });
        for (const [fieldName, choices] of Object.entries(enums)) {
          const filter = { dataSourceKey: SOURCE, collectionName: name, name: fieldName };
          if (await fields.findOne({ filter })) continue;
          const field = source.collectionManager.getCollection(name).getField(fieldName);
          await fields.create({
            values: {
              ...filter,
              collectionKey: parent.get('key'),
              type: field.type,
              interface: 'select',
              uiSchema: {
                type: 'string',
                'x-component': 'Select',
                title: tExpr(
                  { stage: 'Stage', status: 'Status', rejectTo: 'Return to', priority: 'Priority' }[fieldName],
                ),
                enum: choices.map((value) => ({ value, label: tExpr(value) })),
              },
            },
          });
        }
      }
      await (source as DatabaseDataSource).loadTables(loadContext, VIEWS);
      await provisionWorkflows(this.app, this.tKey);
    }, 120000);
    return this.status();
  }
  private async status() {
    const flows = await this.db.getRepository('workflows').find({
      filter: { key: { $in: STAGES.map(workflowKey) }, current: true },
      fields: ['id', 'key', 'enabled'],
    });
    let ready = false;
    let issue = '';
    let store: TaskStore;
    try {
      const source = this.source();
      store = new TaskStore(source.collectionManager.db.sequelize);
      const [schema] = await store.rows<{ installed: boolean }>(
        "SELECT to_regclass('team_tasks_store.schema_version') IS NOT NULL AS installed",
      );
      ready = schema.installed && VIEWS.every((view) => Boolean(source.collectionManager.getCollection(view)));
    } catch (error) {
      if (!(error instanceof TaskError)) throw error;
      issue = error.message;
    }
    return {
      ready,
      issue,
      source: SOURCE,
      schema: SCHEMA,
      workflows: flows.map((flow) => flow.toJSON()),
      projects: ready ? await store.projects() : [],
      monitor: ready ? await store.monitor() : [],
    };
  }
  private async recover() {
    if (this.recovery) return this.recovery;
    this.recovery = this.recoverBatch().finally(() => {
      this.recovery = undefined;
    });
    return this.recovery;
  }
  private async recoverBatch() {
    if (!this.app.dataSourceManager.get(SOURCE)?.collectionManager.getCollection('taskReviews')) return;
    const store = this.store();
    for (const review of await store.dueForRecovery()) {
      try {
        await synchronizeReview(this.app, store, review);
      } catch (error) {
        this.log.error('Could not synchronize task review', { reviewId: review.id, cause: error });
      }
    }
  }
  private afterExecution = async (execution: ExecutionModel, { transaction }: { transaction?: Transaction }) => {
    const id = reviewIdOf(execution);
    if (!id || execution.status == null || execution.status === 0) return;
    const sync = async () => {
      try {
        const store = this.store();
        const [review] = await store.getReview(id);
        if (review) await synchronizeReview(this.app, store, review);
      } catch (error) {
        this.log.error('Task review awaits recovery', { reviewId: id, cause: error });
      }
    };
    if (transaction) transaction.afterCommit(sync);
    else await sync();
  };
  private linkExecution = async (execution: ExecutionModel, { transaction }: { transaction?: Transaction }) => {
    const id = reviewIdOf(execution);
    if (!id) return;
    const link = async () => {
      try {
        await this.store().sql.query(
          `UPDATE team_tasks_store.reviews SET "executionId"=$execution WHERE id=$id
          AND "workflowId"=$workflow AND "executionId" IS NULL AND status='pending'`,
          {
            bind: { id, execution: execution.id, workflow: execution.workflowId },
          },
        );
      } catch (error) {
        this.log.error('Task review awaits execution link', { reviewId: id, cause: error });
      }
    };
    if (transaction) transaction.afterCommit(link);
    else await link();
  };
  private validateDecision = async (task: Model, options: { transaction?: Transaction }) => {
    const result = object(task.get('result'));
    if (!task.changed('status') || !(MANUAL_FORM in result) || (result._ !== 'approve' && result._ !== 'reject'))
      return;
    const flow = await this.db
      .getRepository('workflows')
      .findOne({ filterByTk: task.get('workflowId'), fields: ['key'], transaction: options.transaction });
    if (!flow || !STAGES.some((stage) => workflowKey(stage) === flow.key)) return;
    const reason = object(result[MANUAL_FORM]).reason ?? '';
    if (typeof reason !== 'string' || reason.length > 4000)
      throw Object.assign(new Error(this.tKey('Limit the decision reason to 4000 characters')), { status: 400 });
    if (result._ === 'reject' && !reason.trim()) {
      throw Object.assign(new Error(this.tKey('Enter a reason for rejection')), { status: 400 });
    }
    task.set('result', { [MANUAL_FORM]: { reason: reason.trim() }, _: result._ });
  };
  private wrap(action: Action) {
    return async (ctx: Context, next: Next) => {
      try {
        ctx.body = await action(ctx);
      } catch (error) {
        if (error instanceof TaskError) return ctx.throw(error.status, ctx.t(error.message, { ns: NAMESPACE }));
        throw error;
      }
      await next();
    };
  }
  async load() {
    const actions: Record<string, Action> = {
      status: () => this.status(),
      initialize: (ctx) => this.initialize(ctx),
      recover: async () => {
        await this.recover();
        return this.status();
      },
      people: async (ctx) => {
        const query = String(ctx.action.params.search || '')
          .trim()
          .slice(0, 100);
        const users = await this.db.getRepository('users').find({
          filter: query ? { $or: [{ nickname: { $includes: query } }, { username: { $includes: query } }] } : {},
          fields: ['id', 'nickname', 'username'],
          sort: ['id'],
          limit: 40,
        });
        return users.map((u) => ({
          value: String(u.id),
          label: (u.nickname || u.username || '') + ' (#' + u.id + ')',
        }));
      },
      saveProject: async (ctx) => {
        const project = projectInput(ctx.action.params.values);
        if (!(await this.db.getRepository('roles').findOne({ filter: { name: project.intakeRole } })))
          throw new TaskError('Choose an existing NocoBase role');
        await nativeUserIds(
          this.app,
          project.routes.flatMap((r) => [r.ownerId, ...r.reviewerIds]),
        );
        await this.store().saveProject(project);
        return { code: project.code };
      },
      intakeProjects: (ctx) => this.store().intakeProjects(ctx.state.currentRoles || []),
      createTask: (ctx) =>
        this.store().createTask(
          object(ctx.action.params.values),
          ctx.state.currentUser.id,
          ctx.state.currentRoles || [],
        ),
      submit: async (ctx) => {
        const store = this.store();
        const { review, created } = await store.submit(
          object(ctx.action.params.values),
          ctx.state.currentUser.id,
          (stage) => enabledWorkflow(this.app, stage),
          (ids) => nativeUserIds(this.app, ids),
        );
        // Submission is durable even if the workflow dispatcher is briefly unavailable.
        if (created) {
          try {
            await synchronizeReview(this.app, store, review);
          } catch (error) {
            this.log.error('Submitted task review awaits dispatch', { reviewId: review.id, cause: error });
          }
        }
        return { id: review.id, taskId: review.taskId, revision: review.revision };
      },
      release: (ctx) => this.store().release(object(ctx.action.params.values), ctx.state.currentUser.id),
      reviewDetail: async (ctx) => {
        const id = ctx.action.params.filterByTk;
        if (!id || !['number', 'string'].includes(typeof id)) throw new TaskError('Review not found', 404);
        const task = await this.db
          .getRepository('workflowManualTasks')
          .findOne({ filter: { id, userId: ctx.state.currentUser.id }, appends: ['execution'] });
        const reviewId = task?.execution && reviewIdOf(task.execution);
        if (!reviewId) throw new TaskError('Review not found', 404);
        const detail = await this.store().detail(reviewId);
        if (!detail || !detail.reviewerIds.includes(String(ctx.state.currentUser.id)))
          throw new TaskError('Review not found', 404);
        return {
          ...detail,
          canDecide: task.status === 0 && task.execution.status === 0 && detail.status === 'pending',
        };
      },
    };
    this.app.resourceManager.define({
      name: 'teamTasks',
      actions: Object.fromEntries(Object.entries(actions).map(([name, fn]) => [name, this.wrap(fn)])),
    });
    this.app.acl.registerSnippet({ name: ADMIN, actions: MANAGEMENT.map((action) => 'teamTasks:' + action) });
    this.app.acl.allow('teamTasks', ['intakeProjects', 'createTask', 'submit', 'release', 'reviewDetail'], 'loggedIn');
    this.db.on('executions.afterCreate', this.linkExecution);
    this.db.on('executions.afterUpdate', this.afterExecution);
    this.db.on('workflowManualTasks.beforeUpdate', this.validateDecision);
    this.app.on('afterStart', () => {
      if (!this.timer)
        this.timer = setInterval(() => {
          this.recover().catch((error) => this.log.error('Team task recovery failed', { cause: error }));
        }, 30000);
      this.timer.unref();
    });
    this.app.on('beforeStop', async () => {
      clearInterval(this.timer);
      this.timer = undefined;
      await this.recovery;
    });
  }
}
