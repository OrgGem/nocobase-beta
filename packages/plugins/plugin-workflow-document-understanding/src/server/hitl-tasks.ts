// SPDX-License-Identifier: Apache-2.0

import type { Context } from '@nocobase/actions';
import type { Transaction } from '@nocobase/database';
import { EXECUTION_STATUS, JOB_STATUS, type TaskStatsRow } from '@nocobase/plugin-workflow';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import type { Application } from '@nocobase/server';
import { DU_HITL_TASK_TYPE } from '../common/hitl-task-collection';
import type { DocumentUnderstandingDomainService, WaitState } from './domain-types';
import type { ID } from './provision';
import { WORKFLOW_OP_KEY } from './templates';

export { DU_HITL_TASK_TYPE };
export const HITL_TASKS_COLLECTION = 'doc_understanding_hitl_tasks';

interface HitlTaskRow {
  id: ID;
  userId: number;
  jobId?: ID | null;
  nodeId?: ID | null;
  executionId?: ID | null;
  workflowId?: ID | null;
  workflowKey?: string | null;
  operationId: string;
  tenantId: string;
  businessId: string;
  action: string;
  waitId: string;
  title: string;
  prompt?: string | null;
  inputSchema?: Record<string, unknown> | null;
  previewData?: unknown;
  status: number;
  result?: Record<string, unknown> | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

interface OperationMetaRow {
  operationId: string;
  tenantId: string;
  businessId: string;
  action: string;
  variant?: string | null;
  state: string;
  stateVersion: number;
  waitState?: WaitState | null;
  executionId?: string | null;
  workflowKey?: string | null;
}

interface RolePolicyRow {
  roleName?: string;
  enabled?: boolean;
  tenantId?: string;
  allowedBusinesses?: unknown;
  allowedActions?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPlain<T>(row: unknown): T {
  if (row && typeof row === 'object' && typeof (row as { toJSON?: () => T }).toJSON === 'function') {
    return (row as { toJSON: () => T }).toJSON();
  }
  return row as T;
}

function policyAllowsOperation(policy: RolePolicyRow, businessId: string, action: string): boolean {
  const businesses = Array.isArray(policy.allowedBusinesses) ? policy.allowedBusinesses.map(String) : [];
  const actions = Array.isArray(policy.allowedActions) ? policy.allowedActions.map(String) : [];
  return (
    (businesses.includes('*') || businesses.includes(businessId)) &&
    (actions.includes('*') || actions.includes(action) || actions.includes(`${businessId}:${action}`))
  );
}

export async function findEligibleHitlRoles(
  app: Application,
  op: Pick<OperationMetaRow, 'tenantId' | 'businessId' | 'action'>,
  transaction?: Transaction,
): Promise<string[]> {
  if (!app.db.getCollection('doc_understanding_role_policies')) return [];
  const rows = await app.db.getRepository('doc_understanding_role_policies').find({
    filter: { tenantId: op.tenantId, enabled: true },
    transaction,
  });
  const roles: string[] = [];
  for (const row of rows) {
    const plain = toPlain<RolePolicyRow>(row);
    const roleName = typeof plain.roleName === 'string' ? plain.roleName.trim() : '';
    if (!roleName || !policyAllowsOperation(plain, op.businessId, op.action)) continue;
    const canResume = Boolean(
      app.acl.can({
        role: roleName,
        resource: 'docUnderstandingRuntime',
        action: 'resume',
      }),
    );
    if (canResume) roles.push(roleName);
  }
  return Array.from(new Set(roles));
}

export async function findEligibleHitlAssigneeIds(
  app: Application,
  op: Pick<OperationMetaRow, 'tenantId' | 'businessId' | 'action'>,
  transaction?: Transaction,
): Promise<number[]> {
  const eligibleRoles = await findEligibleHitlRoles(app, op, transaction);
  if (!eligibleRoles.length || !app.db.getCollection('rolesUsers') || !app.db.getCollection('users')) {
    return [];
  }
  const roleUserRows = await app.db.getRepository('rolesUsers').find({
    filter: { roleName: { $in: eligibleRoles } },
    fields: ['userId'],
    transaction,
  });
  const candidateIds = Array.from(
    new Set(
      roleUserRows
        .map((row) => Number(toPlain<{ userId?: unknown }>(row).userId))
        .filter((id) => Number.isSafeInteger(id) && id > 0),
    ),
  );
  if (!candidateIds.length) return [];

  const users = await app.db.getRepository('users').find({
    filter: { id: { $in: candidateIds } },
    fields: ['id'],
    transaction,
  });
  return users
    .map((u) => Number(toPlain<{ id?: unknown }>(u).id))
    .filter((id) => Number.isSafeInteger(id) && id > 0)
    .sort((a, b) => a - b);
}

export async function collectHitlTaskStats(
  app: Application,
  options: { userIds?: number[]; workflowKeys?: string[]; transaction?: Transaction } = {},
): Promise<TaskStatsRow[]> {
  if (!app.db.getCollection(HITL_TASKS_COLLECTION) || !app.db.getCollection('executions')) {
    return [];
  }
  const filter: Record<string, unknown> = {};
  if (options.userIds?.length) {
    filter.userId = { $in: options.userIds };
  }
  if (options.workflowKeys?.length) {
    filter.workflowKey = { $in: options.workflowKeys };
  }
  const tasks = await app.db.getRepository(HITL_TASKS_COLLECTION).find({
    filter,
    fields: ['id', 'userId', 'workflowKey', 'executionId', 'status'],
    transaction: options.transaction,
  });
  if (!tasks.length) return [];

  const plainTasks = tasks.map((row) => toPlain<HitlTaskRow>(row));
  const executionIds = Array.from(new Set(plainTasks.map((t) => t.executionId).filter((id): id is ID => id != null)));
  const executions = executionIds.length
    ? await app.db.getRepository('executions').find({
        filter: { id: { $in: executionIds } },
        fields: ['id', 'status'],
        transaction: options.transaction,
      })
    : [];
  const execStatusById = new Map<string, number>(
    executions.map((ex) => {
      const plain = toPlain<{ id: ID; status: number }>(ex);
      return [String(plain.id), Number(plain.status)];
    }),
  );

  const statsMap = new Map<string, TaskStatsRow>();
  for (const task of plainTasks) {
    const userId = Number(task.userId);
    const workflowKey = task.workflowKey || WORKFLOW_OP_KEY;
    if (!Number.isSafeInteger(userId) || userId <= 0 || !workflowKey) continue;
    const key = `${userId}\0${workflowKey}`;
    const current = statsMap.get(key) ?? {
      userId,
      workflowKey,
      type: DU_HITL_TASK_TYPE,
      pending: 0,
      all: 0,
    };
    current.all += 1;
    if (
      task.status === JOB_STATUS.PENDING &&
      execStatusById.get(String(task.executionId)) === EXECUTION_STATUS.STARTED
    ) {
      current.pending += 1;
    }
    statsMap.set(key, current);
  }
  return Array.from(statsMap.values());
}

export async function refreshHitlTaskStatsForUsers(
  workflow: WorkflowPlugin,
  userIds: number[],
  workflowKey = WORKFLOW_OP_KEY,
  transaction?: Transaction,
): Promise<void> {
  const uniqueIds = Array.from(new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0)));
  if (!uniqueIds.length || typeof workflow.updateTaskStatsByWorkflow !== 'function') return;

  const computed = await collectHitlTaskStats(workflow.app, {
    userIds: uniqueIds,
    workflowKeys: [workflowKey],
    transaction,
  });
  const byUser = new Map<number, TaskStatsRow>(computed.map((row) => [row.userId, row]));

  for (const userId of uniqueIds) {
    const row = byUser.get(userId) ?? {
      userId,
      workflowKey,
      type: DU_HITL_TASK_TYPE,
      pending: 0,
      all: 0,
    };
    await workflow.updateTaskStatsByWorkflow(
      {
        userId,
        workflowKey,
        type: DU_HITL_TASK_TYPE,
        stats: { pending: row.pending, all: row.all },
      },
      { transaction },
    );
  }
}

export async function ensureHitlTasksForOperation(
  workflow: WorkflowPlugin,
  params: {
    operationId: string;
    jobId: ID;
    nodeId?: ID | null;
    executionId: ID;
    workflowId: ID;
    waitState: WaitState;
    transaction?: Transaction;
  },
): Promise<number[]> {
  if (!workflow.db.getCollection(HITL_TASKS_COLLECTION)) return [];
  const opRow = await workflow.db.getRepository('doc_understanding_operations').findOne({
    filter: { operationId: params.operationId },
    transaction: params.transaction,
  });
  if (!opRow) return [];
  const op = toPlain<OperationMetaRow>(opRow);
  const assigneeIds = await findEligibleHitlAssigneeIds(workflow.app, op, params.transaction);
  if (!assigneeIds.length) return [];

  const repo = workflow.db.getRepository(HITL_TASKS_COLLECTION);
  const workflowKey = op.workflowKey || WORKFLOW_OP_KEY;
  const title = `${op.businessId}/${op.action}${op.variant ? ` (${op.variant})` : ''} — ${op.operationId.slice(0, 8)}`;

  for (const userId of assigneeIds) {
    const existing = await repo.findOne({
      filter: {
        userId,
        operationId: op.operationId,
        jobId: params.jobId,
        waitId: params.waitState.waitId,
        status: JOB_STATUS.PENDING,
      },
      transaction: params.transaction,
    });
    if (existing) continue;
    await repo.create({
      values: {
        userId,
        jobId: params.jobId,
        nodeId: params.nodeId ?? null,
        executionId: params.executionId,
        workflowId: params.workflowId,
        workflowKey,
        operationId: op.operationId,
        tenantId: op.tenantId,
        businessId: op.businessId,
        action: op.action,
        waitId: params.waitState.waitId,
        title,
        prompt: params.waitState.prompt ?? null,
        inputSchema: params.waitState.inputSchema ?? null,
        previewData: params.waitState.previewData ?? null,
        status: JOB_STATUS.PENDING,
      },
      transaction: params.transaction,
    });
  }

  await refreshHitlTaskStatsForUsers(workflow, assigneeIds, workflowKey, params.transaction);
  return assigneeIds;
}

export async function settleHitlTasksForOperation(
  workflow: WorkflowPlugin,
  params: {
    operationId: string;
    jobId?: ID | null;
    executionId?: ID | null;
    status: number;
    result?: Record<string, unknown> | null;
    transaction?: Transaction;
  },
): Promise<void> {
  if (!workflow.db.getCollection(HITL_TASKS_COLLECTION)) return;
  const filter: Record<string, unknown> = {
    operationId: params.operationId,
    status: JOB_STATUS.PENDING,
  };
  if (params.jobId != null) filter.jobId = params.jobId;
  if (params.executionId != null) filter.executionId = params.executionId;

  const repo = workflow.db.getRepository(HITL_TASKS_COLLECTION);
  const pendingRows = await repo.find({ filter, transaction: params.transaction });
  if (!pendingRows.length) return;

  const plains = pendingRows.map((row) => toPlain<HitlTaskRow>(row));
  const ids = plains.map((row) => row.id);
  await repo.update({
    filter: { id: { $in: ids }, status: JOB_STATUS.PENDING },
    values: {
      status: params.status,
      ...(params.result !== undefined ? { result: params.result } : {}),
    },
    transaction: params.transaction,
  });

  const byWorkflowKey = new Map<string, number[]>();
  for (const row of plains) {
    const wfKey = row.workflowKey || WORKFLOW_OP_KEY;
    const list = byWorkflowKey.get(wfKey) ?? [];
    list.push(Number(row.userId));
    byWorkflowKey.set(wfKey, list);
  }
  for (const [wfKey, userIds] of byWorkflowKey.entries()) {
    await refreshHitlTaskStatsForUsers(workflow, userIds, wfKey, params.transaction);
  }
}

export async function abortHitlTasksByExecution(
  workflow: WorkflowPlugin,
  executionId: ID,
  transaction?: Transaction,
): Promise<void> {
  if (!workflow.db.getCollection(HITL_TASKS_COLLECTION)) return;
  const repo = workflow.db.getRepository(HITL_TASKS_COLLECTION);
  const pendingRows = await repo.find({
    filter: { executionId, status: JOB_STATUS.PENDING },
    transaction,
  });
  if (!pendingRows.length) return;

  const plains = pendingRows.map((row) => toPlain<HitlTaskRow>(row));
  await repo.update({
    filter: { id: { $in: plains.map((r) => r.id) }, status: JOB_STATUS.PENDING },
    values: { status: JOB_STATUS.ABORTED },
    transaction,
  });

  const byWorkflowKey = new Map<string, number[]>();
  for (const row of plains) {
    const wfKey = row.workflowKey || WORKFLOW_OP_KEY;
    const list = byWorkflowKey.get(wfKey) ?? [];
    list.push(Number(row.userId));
    byWorkflowKey.set(wfKey, list);
  }
  for (const [wfKey, userIds] of byWorkflowKey.entries()) {
    await refreshHitlTaskStatsForUsers(workflow, userIds, wfKey, transaction);
  }
}

function inferTaskDecision(status: number, result?: Record<string, unknown> | null): 'approve' | 'reject' | null {
  if (status === JOB_STATUS.PENDING) return null;
  if (status === JOB_STATUS.REJECTED || (isRecord(result) && result.approved === false)) return 'reject';
  if (status === JOB_STATUS.RESOLVED) return 'approve';
  return null;
}

function extractRoleSelection(ctx: Context): { lockedRoles: string[]; preferredRole?: string } {
  const boundRole = typeof ctx.state?.authTokenRole === 'string' ? ctx.state.authTokenRole.trim() : '';
  const duHeaderRole = typeof ctx.get === 'function' ? String(ctx.get('X-DU-Role') || '').trim() : '';
  const xRoleHeader = typeof ctx.get === 'function' ? String(ctx.get('X-Role') || '').trim() : '';
  const lockedRoles = Array.from(new Set([boundRole, duHeaderRole].filter(Boolean)));
  const currentRole = typeof ctx.state?.currentRole === 'string' ? ctx.state.currentRole.trim() : '';
  const preferredRole = xRoleHeader || currentRole || undefined;
  return { lockedRoles, preferredRole };
}

async function resolveUserRoleForOperation(
  app: Application,
  userId: number,
  op: Pick<OperationMetaRow, 'tenantId' | 'businessId' | 'action'>,
  selection?: { lockedRoles?: string[]; preferredRole?: string },
): Promise<string | null> {
  const eligibleRoles = await findEligibleHitlRoles(app, op);
  if (!eligibleRoles.length) return null;
  const assignedRows = await app.db.getRepository('rolesUsers').find({
    filter: { userId, roleName: { $in: eligibleRoles } },
    fields: ['roleName'],
  });
  const assigned = assignedRows.map((r) => String(toPlain<{ roleName?: unknown }>(r).roleName || '')).filter(Boolean);
  if (!assigned.length) return null;
  if (selection?.lockedRoles?.length) {
    if (!selection.lockedRoles.every((role) => assigned.includes(role))) {
      return null;
    }
    return selection.lockedRoles[selection.lockedRoles.length - 1];
  }
  if (selection?.preferredRole && assigned.includes(selection.preferredRole)) {
    return selection.preferredRole;
  }
  return assigned[0];
}

export async function getMyHitlTaskDetail(
  ctx: Context,
  taskId: ID,
  options?: { includeCompleted?: boolean },
): Promise<Record<string, unknown> | null> {
  const userId = Number(ctx.state?.currentUser?.id);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  if (!ctx.db.getCollection(HITL_TASKS_COLLECTION)) return null;

  const taskRow = await ctx.db.getRepository(HITL_TASKS_COLLECTION).findOne({
    filter: { id: taskId, userId },
  });
  if (!taskRow) return null;
  const task = toPlain<HitlTaskRow>(taskRow);

  const opRow = await ctx.db.getRepository('doc_understanding_operations').findOne({
    filter: { operationId: task.operationId },
  });
  const op = opRow ? toPlain<OperationMetaRow>(opRow) : null;
  const execRow =
    task.executionId != null
      ? await ctx.db.getRepository('executions').findOne({
          filterByTk: task.executionId,
          fields: ['id', 'status'],
        })
      : null;
  const execStatus = execRow ? Number(toPlain<{ status?: unknown }>(execRow).status) : null;

  const isPending =
    task.status === JOB_STATUS.PENDING && execStatus === EXECUTION_STATUS.STARTED && op?.state === 'WAITING_INPUT';

  if (!isPending && options?.includeCompleted !== true) {
    return null;
  }

  if (op) {
    const selection = extractRoleSelection(ctx);
    const role = await resolveUserRoleForOperation(ctx.app, userId, op, selection);
    if (!role && (isPending || selection.lockedRoles.length > 0)) {
      return null;
    }
  }

  const effectiveStatus = isPending
    ? JOB_STATUS.PENDING
    : task.status !== JOB_STATUS.PENDING
      ? task.status
      : typeof execStatus === 'number' && execStatus !== EXECUTION_STATUS.STARTED
        ? execStatus
        : JOB_STATUS.RESOLVED;

  return {
    id: task.id,
    title: task.title,
    status: effectiveStatus,
    pending: isPending,
    decision: inferTaskDecision(effectiveStatus, task.result),
    operationId: task.operationId,
    executionId: task.executionId ?? null,
    workflowKey: task.workflowKey || WORKFLOW_OP_KEY,
    tenantId: task.tenantId,
    businessId: task.businessId,
    action: task.action,
    variant: op?.variant ?? null,
    operationState: op?.state ?? null,
    stateVersion: op?.stateVersion ?? null,
    waitId: op?.waitState?.waitId || task.waitId,
    prompt: op?.waitState?.prompt ?? task.prompt ?? null,
    inputSchema: op?.waitState?.inputSchema ?? task.inputSchema ?? null,
    previewData: op?.waitState?.previewData ?? task.previewData ?? null,
    result: task.result ?? null,
    createdAt: task.createdAt ?? null,
  };
}

export async function listMyHitlTasks(
  ctx: Context,
  options?: { status?: string; workflowKey?: string },
): Promise<Array<Record<string, unknown>>> {
  const userId = Number(ctx.state?.currentUser?.id);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !ctx.db.getCollection(HITL_TASKS_COLLECTION)) {
    return [];
  }
  const mode = options?.status === 'completed' ? 'completed' : options?.status === 'all' ? 'all' : 'pending';
  const filter: Record<string, unknown> = { userId };
  if (mode === 'pending') {
    filter.status = JOB_STATUS.PENDING;
  }
  if (options?.workflowKey?.trim()) {
    filter.workflowKey = options.workflowKey.trim();
  }

  const rows = await ctx.db.getRepository(HITL_TASKS_COLLECTION).find({
    filter,
    sort: ['-id'],
    limit: 200,
  });

  const items: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const plain = toPlain<HitlTaskRow>(row);
    const detail = await getMyHitlTaskDetail(ctx, plain.id, { includeCompleted: mode !== 'pending' });
    if (!detail) continue;
    if (mode === 'completed' && detail.pending === true) continue;
    const { previewData: _previewData, inputSchema: _inputSchema, ...summary } = detail;
    items.push(summary);
  }
  return items;
}

export async function submitMyHitlTask(
  ctx: Context,
  service: DocumentUnderstandingDomainService,
  taskId: ID,
  rawValues: unknown,
): Promise<Record<string, unknown>> {
  const userId = Number(ctx.state?.currentUser?.id);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    return ctx.throw(401, ctx.t('Permission denied', { ns: 'plugin-workflow-document-understanding' }));
  }
  const taskRow = await ctx.db.getRepository(HITL_TASKS_COLLECTION).findOne({
    filter: { id: taskId, userId },
  });
  if (!taskRow) {
    return ctx.throw(404, ctx.t('Approval task is unavailable', { ns: 'plugin-workflow-document-understanding' }));
  }
  const task = toPlain<HitlTaskRow>(taskRow);
  if (task.status !== JOB_STATUS.PENDING) {
    return ctx.throw(
      409,
      ctx.t('Approval task was already processed', { ns: 'plugin-workflow-document-understanding' }),
    );
  }

  const opRow = await ctx.db.getRepository('doc_understanding_operations').findOne({
    filter: { operationId: task.operationId },
  });
  if (!opRow) {
    return ctx.throw(404, ctx.t('Approval task is unavailable', { ns: 'plugin-workflow-document-understanding' }));
  }
  const op = toPlain<OperationMetaRow>(opRow);

  const selection = extractRoleSelection(ctx);
  const roleName = await resolveUserRoleForOperation(ctx.app, userId, op, selection);
  if (!roleName) {
    return ctx.throw(403, ctx.t('Permission denied', { ns: 'plugin-workflow-document-understanding' }));
  }

  const body = isRecord(rawValues) ? rawValues : {};
  const input = isRecord(body.input) ? body.input : body;
  const currentUser = ctx.state?.currentUser as { email?: string; username?: string; nickname?: string } | undefined;
  const resumedBy = currentUser?.email || currentUser?.username || currentUser?.nickname;

  const principal = await service.access.forIdentity(userId, roleName, 'nocobase_user');
  const response = await service.orchestrator.resumeOperation({
    tenantId: principal.tenantId,
    principal,
    operationId: op.operationId,
    waitId: typeof body.waitId === 'string' ? body.waitId : op.waitState?.waitId || task.waitId,
    expectedStateVersion: body.expectedStateVersion !== undefined ? Number(body.expectedStateVersion) : op.stateVersion,
    input: service.access.applyDefaults(principal, input),
    resumedBy,
  });

  return response as unknown as Record<string, unknown>;
}
