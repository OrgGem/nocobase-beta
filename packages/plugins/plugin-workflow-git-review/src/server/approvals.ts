// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import type { Context, Next } from '@nocobase/actions';
import type { Database, Transaction } from '@nocobase/database';
import { EXECUTION_STATUS, type TaskStatsRow } from '@nocobase/plugin-workflow';
import type { Application } from '@nocobase/server';
import { hasRepositoryAccess } from 'plugin-git-manager/server';
import { isRecord, type ID } from './contracts';
import { targetsReviewCollection } from './review-schema';
import { assertSafeWorkflow } from './safe-graph';

export const GIT_REVIEW_APPROVAL_TASK_TYPE = 'git-review-approval';
const MANUAL_TASK_TYPE = 'manual';

export type ApprovalDecision = 'approve' | 'reject' | null;

export type ApprovalDetailRecord = {
  id: ID;
  title: unknown;
  status: number;
  pending: boolean;
  decision: ApprovalDecision;
  postStatus: unknown;
  executionId: ID;
  reviewId: ID;
  markdown: string;
  fingerprint: string;
};

export async function assertEligibleApprover(
  app: Application,
  approverIds: ID[],
  repositoryId: ID,
  transaction?: Transaction,
): Promise<void> {
  for (const id of approverIds) {
    const user = await app.db.getRepository('users').findOne({ filterByTk: id, fields: ['id'], transaction });
    if (!user) continue;
    const roles = await app.db.getRepository('rolesUsers').find({
      filter: { userId: user.id },
      fields: ['roleName'],
      transaction,
    });
    for (const role of roles) {
      if (typeof role.roleName !== 'string' || !role.roleName) continue;
      if (
        await hasRepositoryAccess({
          acl: app.acl,
          roles: [role.roleName],
          repositoryId,
          action: 'mergeRequestDetail',
        })
      )
        return;
    }
  }
  throw new Error('No configured approver can access this repository');
}

function userRoles(ctx: Context): string[] {
  const roles: unknown = ctx.state?.currentRoles;
  return Array.isArray(roles) && roles.every((role) => typeof role === 'string') ? roles : [];
}

function isManagedWorkflowRecord(workflow: { options?: unknown; config?: unknown } | null | undefined): boolean {
  if (!workflow) return false;
  const options = workflow.options;
  return (isRecord(options) && isRecord(options.gitReview)) || targetsReviewCollection(workflow.config);
}

export async function listManagedWorkflowRows(
  db: Database,
  options?: { workflowKeys?: string[]; transaction?: Transaction },
): Promise<Array<{ id: ID; key: string }>> {
  if (!db.getCollection('workflows')) return [];
  const workflows = await db.getRepository('workflows').find({
    ...(options?.workflowKeys?.length ? { filter: { key: options.workflowKeys } } : {}),
    fields: ['id', 'key', 'config', 'options'],
    transaction: options?.transaction,
  });
  return workflows
    .filter((item) => typeof item.key === 'string' && item.key && isManagedWorkflowRecord(item))
    .map((item) => ({ id: item.id as ID, key: String(item.key) }));
}

function inferDecision(taskResult: unknown, postStatus: unknown): ApprovalDecision {
  if (isRecord(taskResult) && (taskResult._ === 'approve' || taskResult._ === 'reject')) {
    return taskResult._;
  }
  if (postStatus === 'rejected') return 'reject';
  if (
    typeof postStatus === 'string' &&
    ['posted', 'approved', 'posting', 'post_unknown', 'post_failed', 'retrying'].includes(postStatus)
  ) {
    return 'approve';
  }
  return null;
}

export async function assignedReview(
  ctx: Context,
  taskId: ID,
  options?: { includeCompleted?: boolean },
): Promise<ApprovalDetailRecord | null> {
  const userId: ID | undefined = ctx.state?.currentUser?.id;
  if (userId == null) return null;
  const task = await ctx.db.getRepository('workflowManualTasks').findOne({ filterByTk: taskId });
  if (!task || String(task.userId) !== String(userId)) return null;

  const includeCompleted = options?.includeCompleted === true;
  if (!includeCompleted && task.status !== 0) return null;

  const request = await ctx.db
    .getRepository('gitReviewRequests')
    .findOne({ filter: { executionId: task.executionId } });
  if (
    !request ||
    !request.aiSettled ||
    !request.resultFingerprint ||
    String(request.workflowId) !== String(task.workflowId)
  )
    return null;

  const review = await ctx.db.getRepository('gitCodeReviews').findOne({ filterByTk: request.reviewId });
  const execution = await ctx.db.getRepository('executions').findOne({ filterByTk: task.executionId });
  if (!review || !execution || typeof review.reviewMarkdown !== 'string') return null;

  const hash = createHash('sha256').update(review.reviewMarkdown, 'utf8').digest('hex');
  if (hash !== request.resultFingerprint) return null;

  const roles = userRoles(ctx);
  const action = review.targetType === 'mr' ? 'mergeRequestDetail' : 'fileContent';
  if (!(await hasRepositoryAccess({ acl: ctx.app.acl, roles, repositoryId: request.repositoryId, action })))
    return null;

  if (task.status === 0 && execution.status === 0) {
    try {
      const nodes = await assertSafeWorkflow(ctx.app, task.workflowId, 'manual');
      const manual = nodes.find((node) => node.type === 'manual');
      const workflow = await ctx.db.getRepository('workflows').findOne({ filterByTk: task.workflowId });
      const assignees: unknown = workflow?.options?.gitReview?.approverIds;
      if (
        !manual ||
        String(manual.id) !== String(task.nodeId) ||
        !Array.isArray(assignees) ||
        !assignees.some((id) => String(id) === String(userId))
      )
        return null;
      const job = await ctx.db.getRepository('jobs').findOne({ filterByTk: task.jobId });
      if (!job || job.status !== 0 || String(job.executionId) !== String(task.executionId)) return null;
    } catch (_error) {
      return null;
    }

    return {
      id: task.id as ID,
      title: task.title,
      status: 0,
      pending: true,
      decision: null,
      postStatus: review.postStatus,
      executionId: task.executionId as ID,
      reviewId: request.reviewId as ID,
      markdown: review.reviewMarkdown,
      fingerprint: hash,
    };
  }

  if (!includeCompleted) return null;
  const workflow = await ctx.db
    .getRepository('workflows')
    .findOne({ filterByTk: task.workflowId, fields: ['id', 'config', 'options'] });
  if (!isManagedWorkflowRecord(workflow)) return null;

  const resolvedStatus = typeof task.status === 'number' && task.status !== 0 ? task.status : Number(execution.status);
  return {
    id: task.id as ID,
    title: task.title,
    status: Number.isFinite(resolvedStatus) ? resolvedStatus : -4,
    pending: false,
    decision: inferDecision(task.result, review.postStatus),
    postStatus: review.postStatus,
    executionId: task.executionId as ID,
    reviewId: request.reviewId as ID,
    markdown: review.reviewMarkdown,
    fingerprint: hash,
  };
}

export async function listApprovals(ctx: Context, options?: { status?: string; workflowKey?: string }) {
  const userId: ID | undefined = ctx.state?.currentUser?.id;
  if (userId == null) return [];
  const mode = options?.status === 'completed' ? 'completed' : options?.status === 'all' ? 'all' : 'pending';
  const workflowKey = typeof options?.workflowKey === 'string' && options.workflowKey.trim() ? options.workflowKey : '';

  let workflowIdFilter: ID[] | null = null;
  if (workflowKey) {
    const matchingWorkflows = await listManagedWorkflowRows(ctx.db, { workflowKeys: [workflowKey] });
    workflowIdFilter = matchingWorkflows.map((item) => item.id);
    if (!workflowIdFilter.length) return [];
  }

  const tasks = await ctx.db.getRepository('workflowManualTasks').find({
    filter: {
      userId,
      ...(mode === 'pending' ? { status: 0 } : {}),
      ...(workflowIdFilter ? { workflowId: workflowIdFilter } : {}),
    },
    sort: ['-id'],
    limit: 200,
  });

  const rows = [];
  for (const task of tasks) {
    const review = await assignedReview(ctx, task.id as ID, { includeCompleted: mode !== 'pending' });
    if (!review) continue;
    if (mode === 'completed' && review.pending) continue;
    const { markdown: _markdown, fingerprint: _fingerprint, ...item } = review;
    rows.push(item);
  }
  return rows;
}

export async function collectApprovalTaskStats(
  app: Application,
  options: { userIds?: number[]; workflowKeys?: string[]; transaction?: Transaction },
): Promise<TaskStatsRow[]> {
  if (!app.db.getCollection('workflowManualTasks') || !app.db.getCollection('executions')) return [];
  const managedWorkflows = await listManagedWorkflowRows(app.db, {
    workflowKeys: options.workflowKeys,
    transaction: options.transaction,
  });
  if (!managedWorkflows.length) return [];

  const keyByWorkflowId = new Map<string, string>(managedWorkflows.map((item) => [String(item.id), item.key]));
  const tasks = await app.db.getRepository('workflowManualTasks').find({
    filter: {
      workflowId: managedWorkflows.map((item) => item.id),
      ...(options.userIds?.length ? { userId: options.userIds } : {}),
    },
    fields: ['id', 'userId', 'workflowId', 'executionId', 'status'],
    transaction: options.transaction,
  });
  if (!tasks.length) return [];

  const executionIds = Array.from(new Set(tasks.map((task) => task.executionId as ID).filter((id) => id != null)));
  const executions = executionIds.length
    ? await app.db.getRepository('executions').find({
        filter: { id: executionIds },
        fields: ['id', 'status'],
        transaction: options.transaction,
      })
    : [];
  const executionStatusById = new Map<string, number>(
    executions.map((execution) => [String(execution.id), Number(execution.status)]),
  );

  const statsMap = new Map<string, TaskStatsRow>();
  for (const task of tasks) {
    const userId = Number(task.userId);
    const workflowKey = keyByWorkflowId.get(String(task.workflowId));
    if (!Number.isFinite(userId) || userId <= 0 || !workflowKey) continue;
    const mapKey = `${userId}\0${workflowKey}`;
    const current = statsMap.get(mapKey) ?? {
      userId,
      workflowKey,
      type: GIT_REVIEW_APPROVAL_TASK_TYPE,
      pending: 0,
      all: 0,
    };
    current.all += 1;
    if (task.status === 0 && executionStatusById.get(String(task.executionId)) === EXECUTION_STATUS.STARTED) {
      current.pending += 1;
    }
    statsMap.set(mapKey, current);
  }
  return Array.from(statsMap.values());
}

function typeFilterIncludes(filter: unknown, targetType: string): boolean {
  if (!isRecord(filter)) return true;
  if ('type' in filter) {
    const raw = filter.type;
    if (typeof raw === 'string') return raw === targetType;
    if (Array.isArray(raw)) return raw.includes(targetType);
    if (isRecord(raw) && Array.isArray(raw.$in)) return raw.$in.includes(targetType);
  }
  if (Array.isArray(filter.$and)) {
    return filter.$and.every((branch) => typeFilterIncludes(branch, targetType));
  }
  return true;
}

export async function rewriteApprovalTaskStatsResponse(ctx: Context, next: Next): Promise<void> {
  await next();
  const resource = ctx.action?.resourceName;
  const action = ctx.action?.actionName;
  if (action !== 'listMine' || (resource !== 'userWorkflowTasks' && resource !== 'userWorkflowTaskStats')) {
    return;
  }
  const userId = Number(ctx.state?.currentUser?.id);
  if (!Number.isFinite(userId) || userId <= 0 || !isRecord(ctx.body) || !Array.isArray(ctx.body.rows)) {
    return;
  }

  const managedWorkflows = await listManagedWorkflowRows(ctx.db);
  if (!managedWorkflows.length) return;
  const managedKeys = new Set(managedWorkflows.map((item) => item.key));

  if (resource === 'userWorkflowTaskStats') {
    const requestedType = ctx.action.params?.type;
    if (requestedType === MANUAL_TASK_TYPE) {
      ctx.body.rows = ctx.body.rows.filter(
        (row: unknown) => !isRecord(row) || typeof row.workflowKey !== 'string' || !managedKeys.has(row.workflowKey),
      );
      return;
    }
    if (requestedType === GIT_REVIEW_APPROVAL_TASK_TYPE) {
      const approvalRows = (await collectApprovalTaskStats(ctx.app, { userIds: [userId] })).filter(
        (row) => row.all > 0,
      );
      if (!approvalRows.length) {
        ctx.body.rows = [];
        return;
      }
      const workflows = await ctx.db.getRepository('workflows').find({
        filter: { key: approvalRows.map((row) => row.workflowKey), current: true },
        fields: ['key', 'title'],
      });
      const titleByKey = new Map<string, string>(
        workflows.map((item) => [String(item.key), String(item.title ?? item.key)]),
      );
      ctx.body.rows = approvalRows.map((row) => ({
        workflowKey: row.workflowKey,
        title: titleByKey.get(row.workflowKey) ?? row.workflowKey,
        stats: { pending: row.pending, all: row.all },
      }));
    }
    return;
  }

  const approvalRows = await collectApprovalTaskStats(ctx.app, { userIds: [userId] });
  const totals = approvalRows.reduce((acc, row) => ({ pending: acc.pending + row.pending, all: acc.all + row.all }), {
    pending: 0,
    all: 0,
  });

  let manualOverlap = { pending: 0, all: 0 };
  if (ctx.db.getCollection('userWorkflowTaskStats')) {
    const overlapRows = await ctx.db.getRepository('userWorkflowTaskStats').find({
      filter: { userId, type: MANUAL_TASK_TYPE, workflowKey: Array.from(managedKeys) },
      fields: ['pending', 'all'],
    });
    manualOverlap = overlapRows.reduce(
      (acc, row) => ({
        pending: acc.pending + (Number(row.pending) || 0),
        all: acc.all + (Number(row.all) || 0),
      }),
      { pending: 0, all: 0 },
    );
  }

  const nextRows = (ctx.body.rows as Array<Record<string, unknown>>)
    .map((row) => {
      const plain =
        typeof (row as { toJSON?: () => Record<string, unknown> }).toJSON === 'function'
          ? (row as { toJSON: () => Record<string, unknown> }).toJSON()
          : row;
      if (plain.type === GIT_REVIEW_APPROVAL_TASK_TYPE) return null;
      if (plain.type === MANUAL_TASK_TYPE && isRecord(plain.stats)) {
        return {
          ...plain,
          stats: {
            ...plain.stats,
            pending: Math.max(0, (Number(plain.stats.pending) || 0) - manualOverlap.pending),
            all: Math.max(0, (Number(plain.stats.all) || 0) - manualOverlap.all),
          },
        };
      }
      return plain;
    })
    .filter((row): row is Record<string, unknown> => row !== null);

  if (typeFilterIncludes(ctx.action.params?.filter, GIT_REVIEW_APPROVAL_TASK_TYPE)) {
    nextRows.push({
      userId,
      type: GIT_REVIEW_APPROVAL_TASK_TYPE,
      stats: totals,
    });
  }
  ctx.body.rows = nextRows;
  ctx.body.count = nextRows.length;
}
