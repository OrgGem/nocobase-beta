/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Application } from '@nocobase/server';
import WorkflowPlugin, { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import type { ExecutionModel, JobModel, WorkflowModel } from '@nocobase/plugin-workflow';
import { MANUAL_FORM, requiresAll, SOURCE, STAGES, tExpr, workflowKey } from '../shared/lifecycle';
import type { Id, Stage } from '../shared/lifecycle';
import { TaskStore, votesFrom } from './store';
import type { Review } from './store';
import { TaskError } from './validation';

const eventPrefix = 'team-task-review:';
export const eventKey = (id: string) => eventPrefix + id;
export function reviewIdOf(execution: ExecutionModel) {
  const key = execution.get('eventKey');
  return typeof key === 'string' && key.startsWith(eventPrefix) ? key.slice(eventPrefix.length) : undefined;
}

export async function provisionWorkflows(app: Application, translate: (text: string) => string) {
  const workflow = app.pm.get(WorkflowPlugin);
  if (!workflow?.instructions.get('manual')) throw new TaskError('Enable Workflow and Manual node', 409);
  const repository = app.db.getRepository('workflows');
  for (const stage of STAGES) {
    const key = workflowKey(stage);
    if (await repository.findOne({ filter: { key } })) continue;
    await app.db.sequelize.transaction(async (transaction) => {
      const title = translate('Team task lifecycle') + ' · ' + translate(stage);
      const flow = (await repository.create({
        values: {
          type: 'collection',
          key,
          title,
          enabled: false,
          sync: false,
          config: { collection: SOURCE + ':taskReviews', mode: 1, condition: { stage: { $eq: stage } } },
        },
        transaction,
      })) as WorkflowModel;
      await flow.createNode(
        {
          type: 'manual',
          key: 'team_task_gate',
          title,
          config: {
            mode: requiresAll(stage) ? 1 : 0,
            assignees: ['{{$context.data.reviewerIds}}'],
            title: '{{$context.data.taskLabel}}',
            forms: {
              [MANUAL_FORM]: {
                type: 'custom',
                actions: [
                  { key: 'approve', status: JOB_STATUS.RESOLVED },
                  { key: 'reject', status: JOB_STATUS.REJECTED },
                ],
              },
            },
            schema: {
              decision: {
                type: 'void',
                title: tExpr('Stage review'),
                'x-component': 'Tabs.TabPane',
                properties: { detail: { type: 'void', 'x-component': 'TeamTaskManualDecision' } },
              },
            },
          },
        },
        { transaction },
      );
      await flow.update({ enabled: true }, { transaction });
    });
  }
}

export async function enabledWorkflow(app: Application, stage: Stage) {
  const row = await app.db
    .getRepository('workflows')
    .findOne({ filter: { key: workflowKey(stage), enabled: true, current: true } });
  if (!row) throw new TaskError('Enable the workflow for this stage', 409);
  return row.id as Id;
}

export async function nativeUserIds(app: Application, ids: string[]) {
  const unique = [...new Set(ids)];
  const users = await app.db.getRepository('users').find({ filter: { id: { $in: unique } }, fields: ['id'] });
  if (!unique.length || users.length !== unique.length) throw new TaskError('A configured user no longer exists', 409);
  // Manual compares the authenticated user's primary key by strict equality. Keep the host database's ID type here.
  return users.map((user) => user.id as Id);
}

export async function synchronizeReview(app: Application, store: TaskStore, review: Review) {
  if (review.status !== 'pending') return;
  const key = eventKey(review.id);
  const execution = (await app.db
    .getRepository('executions')
    .findOne({ filter: { eventKey: key } })) as ExecutionModel | null;
  if (!execution) {
    if (review.executionId != null) {
      await store.settle(review, 'interrupted', [], review.executionId);
      return;
    }
    const workflow = (await app.db
      .getRepository('workflows')
      .findOne({ filterByTk: review.workflowId })) as WorkflowModel;
    if (!workflow?.enabled || workflow.key !== workflowKey(review.stage)) {
      await store.settle(review, 'interrupted', [], null);
      return;
    }
    let ids: Id[];
    try {
      ids = await nativeUserIds(app, review.reviewerIds);
    } catch (error) {
      if (!(error instanceof TaskError)) throw error;
      await store.settle(review, 'interrupted', [], null);
      return;
    }
    // Inserts are made in the private external schema. Dispatch the committed event explicitly, including on replay.
    await app.pm.get(WorkflowPlugin).trigger(
      workflow,
      {
        data: {
          id: review.id,
          taskId: review.taskId,
          stage: review.stage,
          reviewerIds: ids,
          taskLabel: workflow.title + ' #' + review.taskId + ' · ' + review.revision,
        },
      },
      { eventKey: key },
    );
    return;
  }
  if (String(execution.workflowId) !== String(review.workflowId) || execution.key !== workflowKey(review.stage)) {
    throw new TaskError('Workflow execution does not match this review', 409);
  }
  if (execution.status == null || execution.status === EXECUTION_STATUS.STARTED) {
    if (review.executionId == null)
      await store.sql.query(
        'UPDATE team_tasks_store.reviews SET "executionId"=$execution WHERE id=$id AND "executionId" IS NULL AND status=\'pending\'',
        { bind: { execution: execution.id, id: review.id } },
      );
    if (execution.status == null && !execution.dispatched) await app.pm.get(WorkflowPlugin).start(execution);
    if (execution.status === EXECUTION_STATUS.STARTED) {
      // Manual persists the vote and then enqueues resume. Recover a lost enqueue after the normal dispatch window.
      const job = (await app.db.getRepository('jobs').findOne({
        filter: { executionId: execution.id },
        sort: ['-id'],
      })) as JobModel | null;
      if (
        job?.nodeKey === 'team_task_gate' &&
        (job.status === JOB_STATUS.RESOLVED || job.status === JOB_STATUS.REJECTED) &&
        new Date(job.get('updatedAt') as Date).getTime() < Date.now() - 30_000
      ) {
        await app.pm.get(WorkflowPlugin).resume(job);
      }
    }
    return;
  }
  const tasks = await app.db.getRepository('workflowManualTasks').find({
    filter: { executionId: execution.id, 'node.key': 'team_task_gate' },
    fields: ['userId', 'result', 'status', 'updatedAt'],
  });
  const votes = votesFrom(
    tasks.map((task) => ({
      userId: task.userId as Id,
      status: task.status as number,
      result: task.result,
      updatedAt: task.updatedAt as Date,
    })),
    review,
  );
  const yes = new Set(votes.filter((vote) => vote.decision === 'approve').map((vote) => vote.userId));
  const no = votes.some((vote) => vote.decision === 'reject' && vote.reason.trim());
  const passed = !no && (requiresAll(review.stage) ? review.reviewerIds.every((id) => yes.has(id)) : yes.size > 0);
  const outcome =
    execution.status === EXECUTION_STATUS.RESOLVED && passed
      ? 'approved'
      : execution.status === EXECUTION_STATUS.REJECTED && no
        ? 'rejected'
        : 'interrupted';
  await store.settle(review, outcome, votes, execution.id);
}
