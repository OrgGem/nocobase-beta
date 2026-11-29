// SPDX-License-Identifier: Apache-2.0

import type { Context } from '@nocobase/actions';
import type { Database, Model } from '@nocobase/database';
import type { TaskStatsRow } from '@nocobase/plugin-workflow';
import { asObject } from './ctx-utils';
import { read } from './record-utils';

function positiveInt(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function collectWorkflowManualTaskStats(
  db: Database,
  config: {
    workflowKey: string;
    taskType: string;
    userIds?: number[];
    workflowKeys?: string[];
  },
): Promise<TaskStatsRow[]> {
  if (config.workflowKeys?.length && !config.workflowKeys.includes(config.workflowKey)) return [];
  const flows = await db.getRepository('workflows').find({
    filter: { key: config.workflowKey },
    fields: ['id'],
  });
  const workflowIds = flows
    .map((flow: Model) => positiveInt(read(flow, 'id')))
    .filter((id: number | null): id is number => id !== null);
  if (!workflowIds.length) return [];

  const tasks = await db.getRepository('workflowManualTasks').find({
    filter: {
      workflowId: workflowIds,
      ...(config.userIds?.length ? { userId: config.userIds } : {}),
    },
    fields: ['id', 'userId', 'status', 'executionId'],
  });
  if (!tasks.length) return [];

  const pendingExecutionIds = Array.from(
    new Set(
      tasks
        .filter((task: Model) => Number(read(task, 'status')) === 0)
        .map((task: Model) => positiveInt(read(task, 'executionId')))
        .filter((id: number | null): id is number => id !== null),
    ),
  );
  const activeExecutions = pendingExecutionIds.length
    ? await db.getRepository('executions').find({
        filter: { id: pendingExecutionIds, status: 0 },
        fields: ['id'],
      })
    : [];
  const activeExecutionIds = new Set(
    activeExecutions
      .map((row: Model) => positiveInt(read(row, 'id')))
      .filter((id: number | null): id is number => id !== null),
  );

  const result = new Map<number, TaskStatsRow>();
  for (const task of tasks) {
    const userId = positiveInt(read(task, 'userId'));
    if (!userId) continue;
    const row = result.get(userId) || {
      userId,
      workflowKey: config.workflowKey,
      type: config.taskType,
      pending: 0,
      all: 0,
    };
    row.all += 1;
    const executionId = positiveInt(read(task, 'executionId'));
    if (Number(read(task, 'status')) === 0 && executionId !== null && activeExecutionIds.has(executionId)) {
      row.pending += 1;
    }
    result.set(userId, row);
  }
  return [...result.values()];
}

export async function rewriteTaskCenterListMineResponse(
  ctx: Context,
  db: Database,
  config: {
    workflowKey: string;
    taskType: string;
    titleKey: string;
    ns: string;
    collectStats: (options?: { userIds?: number[]; workflowKeys?: string[] }) => Promise<TaskStatsRow[]>;
  },
) {
  const resource = ctx.action?.resourceName;
  const action = ctx.action?.actionName;
  if (action !== 'listMine' || !['userWorkflowTasks', 'userWorkflowTaskStats'].includes(resource ?? '')) return;
  const body = asObject(ctx.body);
  if (!Array.isArray(body.rows)) return;
  const userId = positiveInt(ctx.state?.currentUser?.id);
  if (!userId) return;

  const counters = await config.collectStats({ userIds: [userId] });
  const total = counters[0] || { pending: 0, all: 0 };

  if (resource === 'userWorkflowTaskStats') {
    if (ctx.action.params.type === config.taskType) {
      body.rows = total.all
        ? [
            {
              workflowKey: config.workflowKey,
              title: ctx.t(config.titleKey, { ns: config.ns }),
              stats: { pending: total.pending, all: total.all },
            },
          ]
        : [];
    } else if (ctx.action.params.type === 'manual') {
      body.rows = body.rows.filter((row: unknown) => asObject(row).workflowKey !== config.workflowKey);
    }
  } else {
    const overlaps = await db.getRepository('userWorkflowTaskStats').find({
      filter: { userId, workflowKey: config.workflowKey, type: 'manual' },
    });
    const overlap = overlaps.reduce(
      (sum: { pending: number; all: number }, row: Model) => ({
        pending: sum.pending + Number(read(row, 'pending') || 0),
        all: sum.all + Number(read(row, 'all') || 0),
      }),
      { pending: 0, all: 0 },
    );
    body.rows = body.rows
      .filter((row: unknown) => asObject(row).type !== config.taskType)
      .map((row: unknown) => {
        const item = asObject(
          row && typeof asObject(row).toJSON === 'function' ? (row as { toJSON(): unknown }).toJSON() : row,
        );
        if (item.type !== 'manual') return row;
        const values = asObject(item.stats);
        return {
          ...item,
          stats: {
            pending: Math.max(0, Number(values.pending || 0) - overlap.pending),
            all: Math.max(0, Number(values.all || 0) - overlap.all),
          },
        };
      });
    body.rows = [
      ...(body.rows as unknown[]),
      { type: config.taskType, stats: { pending: total.pending, all: total.all } },
    ];
  }
  ctx.body = body;
}
