/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { Context } from '@nocobase/actions';

export const tasksActions = {
  async list(ctx: Context, next: () => Promise<void>) {
    const repo = ctx.db.getRepository('asyncTasks');
    const { page = 1, pageSize = 20, statusFilter } = ctx.action.params;

    const filter: any = {};
    if (statusFilter !== undefined && statusFilter !== '') {
      filter.status = statusFilter === 'null' ? null : Number(statusFilter);
    }

    const [rows, count] = await repo.findAndCount({
      filter,
      appends: ['createdBy'],
      offset: (page - 1) * pageSize,
      limit: pageSize,
      sort: ['-createdAt'],
    });

    ctx.body = {
      data: rows,
      meta: { count, page: Number(page), pageSize: Number(pageSize) },
    };
    await next();
  },

  async cancel(ctx: Context, next: () => Promise<void>) {
    const { filterByTk } = ctx.action.params;
    if (!filterByTk) {
      ctx.throw(400, 'Task ID is required');
    }

    const repo = ctx.db.getRepository('asyncTasks');
    const task = await repo.findOne({ filterByTk });
    if (!task) {
      ctx.throw(404, 'Task not found');
    }

    // Status: RUNNING = 0, PENDING = null
    const status = task.get('status');
    if (status !== 0 && status !== null) {
      ctx.throw(400, 'Task is not running or pending');
    }

    const user = ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.id || 'unknown';
    ctx.app.logger.info(`[cluster-manager] Canceling task ${filterByTk} by user ${user}`);

    // cancelTask stops the job locally, or broadcasts on the manager's own cancel channel when another node runs it,
    // and marks the record canceled either way.
    const taskManager = ctx.app.container?.get('AsyncTaskManager') as
      | { cancelTask(taskId: unknown): Promise<void> }
      | undefined;
    if (taskManager) {
      await taskManager.cancelTask(task.get('id'));
      ctx.body = { success: true };
      await next();
      return;
    }

    await repo.update({
      filterByTk,
      values: {
        status: -2, // CANCELED
        doneAt: new Date(),
      },
    });

    ctx.body = { success: true };
    await next();
  },

  async retry(ctx: Context, next: () => Promise<void>) {
    const { filterByTk } = ctx.action.params;
    if (!filterByTk) {
      ctx.throw(400, 'Task ID is required');
    }

    const repo = ctx.db.getRepository('asyncTasks');
    const task = await repo.findOne({ filterByTk });
    if (!task) {
      ctx.throw(404, 'Task not found');
    }

    const status = task.get('status');
    // Only retry failed (-1) or canceled (-2) tasks
    if (status !== -1 && status !== -2) {
      ctx.throw(400, 'Only failed or canceled tasks can be retried');
    }

    // The task manager consumes `${plugin.name}.task`; plugin.name is the short name, not the package name.
    const taskManager = ctx.app.pm.get('@nocobase/plugin-async-task-manager');
    if (!taskManager) {
      ctx.throw(503, 'Async task manager plugin is not enabled');
    }

    const user = ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.id || 'unknown';
    ctx.app.logger.info(`[cluster-manager] Retrying task ${filterByTk} by user ${user}`);

    const previous = {
      status,
      result: task.get('result'),
      progressCurrent: task.get('progressCurrent'),
      startedAt: task.get('startedAt'),
      doneAt: task.get('doneAt'),
    };
    await repo.update({
      filterByTk,
      values: {
        status: null, // PENDING
        result: null,
        progressCurrent: 0,
        startedAt: null,
        doneAt: null,
      },
    });

    try {
      await ctx.app.eventQueue.publish(`${taskManager.name}.task`, { id: filterByTk });
    } catch (error) {
      // Restore the previous record (including its error result) so the task is not stuck in Pending with nothing queued.
      await repo.update({ filterByTk, values: previous });
      ctx.app.logger.error(`[cluster-manager] Failed to re-queue task ${filterByTk}`, { error });
      ctx.throw(503, 'Failed to re-queue the task');
    }

    ctx.body = { success: true };
    await next();
  },

  async purge(ctx: Context, next: () => Promise<void>) {
    const { days = 0 } = ctx.action.params.values || ctx.action.params;
    const user = ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.id || 'unknown';
    ctx.app.logger.info(`[cluster-manager] Purging tasks (days=${days}) by user ${user}`);
    const repo = ctx.db.getRepository('asyncTasks');

    const filter: any = {
      $and: [{ status: { $ne: 0 } }, { status: { $ne: null } }],
    };

    if (days && Number(days) > 0) {
      const date = new Date();
      date.setDate(date.getDate() - Number(days));
      filter.createdAt = {
        $lt: date.toISOString(),
      };
    }

    const count = await repo.destroy({ filter });
    ctx.body = { success: true, deletedCount: count };
    await next();
  },
};
