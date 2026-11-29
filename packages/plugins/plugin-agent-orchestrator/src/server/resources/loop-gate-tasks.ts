// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import type { Model } from '@nocobase/database';
import type { Plugin } from '@nocobase/server';
import {
  LOOP_GATE_MANUAL_KEY,
  LOOP_GATE_WORKFLOW_KEY,
  LOOP_TASK_TYPE,
  NS,
  type GateKind,
  type LoopWorkflowService,
} from '../services/LoopWorkflowService';
import { isPassingVerification } from '../services/VerificationSchema';
import { asObject } from '../utils/ctx-utils';
import { read } from '../utils/record-utils';
import { collectWorkflowManualTaskStats, rewriteTaskCenterListMineResponse } from '../utils/workflow-task-stats';

function toPlainRecord(value: Model | Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!value) return {};
  return typeof (value as Model).toJSON === 'function'
    ? ((value as Model).toJSON() as Record<string, unknown>)
    : (value as Record<string, unknown>);
}

function positiveInt(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export type LoopGateTaskDetail = {
  id: number;
  gateId: number;
  kind: GateKind;
  title: string;
  pending: boolean;
  status: number;
  runId: number;
  goal: string;
  runStatus: string;
  autonomyLevel: string;
  leaderUsername: string;
  verifierUsername: string;
  verifierVerdict: string | null;
  verifierEvidence: Record<string, unknown>;
  escalationReason: string | null;
  finalAnswer: string | null;
  canAcceptResult: boolean;
  approvalId: number | null;
  toolName: string | null;
  actionType: string | null;
  proposedInput: unknown;
  editedInput: unknown;
  reason: string | null;
  decisionNote: string | null;
  approvalStatus: string | null;
  requestedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
};

async function loadGateTaskDetails(ctx: Context, taskModels: Model[]): Promise<LoopGateTaskDetail[]> {
  if (!taskModels.length) return [];
  const tasks = taskModels.map((model) => toPlainRecord(model));
  const nodeIds = Array.from(
    new Set(tasks.map((task) => positiveInt(task.nodeId)).filter((id): id is number => id !== null)),
  );
  if (!nodeIds.length) return [];

  const nodes = await ctx.db.getRepository('flow_nodes').find({
    filter: { id: nodeIds },
    fields: ['id', 'key', 'type'],
  });
  const manualNodeIds = new Set(
    nodes
      .filter((node: Model) => read(node, 'key') === LOOP_GATE_MANUAL_KEY && read(node, 'type') === 'manual')
      .map((node: Model) => positiveInt(read(node, 'id')))
      .filter((id: number | null): id is number => id !== null),
  );
  if (!manualNodeIds.size) return [];

  const matchedTasks = tasks.filter((task) => {
    const nodeId = positiveInt(task.nodeId);
    const executionId = positiveInt(task.executionId);
    const jobId = typeof task.jobId === 'string' || typeof task.jobId === 'number' ? task.jobId : null;
    return Boolean(nodeId && manualNodeIds.has(nodeId) && executionId && jobId !== null);
  });
  if (!matchedTasks.length) return [];

  const executionIds = Array.from(
    new Set(matchedTasks.map((task) => positiveInt(task.executionId)).filter((id): id is number => id !== null)),
  );
  const jobIds = Array.from(new Set(matchedTasks.map((task) => String(task.jobId))));

  const gateModels = await ctx.db.getRepository('agentLoopHumanGates').find({
    filter: { workflowExecutionId: executionIds },
  });
  const gatesByExecutionId = new Map<number, Record<string, unknown>>();
  for (const model of gateModels) {
    const gate = toPlainRecord(model);
    const execId = positiveInt(gate.workflowExecutionId);
    if (execId) gatesByExecutionId.set(execId, gate);
  }
  if (!gatesByExecutionId.size) return [];

  const runIds = Array.from(
    new Set(
      [...gatesByExecutionId.values()].map((gate) => positiveInt(gate.runId)).filter((id): id is number => id !== null),
    ),
  );
  const approvalIds = Array.from(
    new Set(
      [...gatesByExecutionId.values()]
        .filter((gate) => gate.kind === 'action_approval')
        .map((gate) => positiveInt(gate.approvalId))
        .filter((id): id is number => id !== null),
    ),
  );

  const [executions, jobs, runModels, approvalModels] = await Promise.all([
    ctx.db.getRepository('executions').find({ filter: { id: executionIds }, fields: ['id', 'status'] }),
    ctx.db.getRepository('jobs').find({ filter: { id: jobIds }, fields: ['id', 'status'] }),
    runIds.length ? ctx.db.getRepository('agentLoopRuns').find({ filter: { id: runIds } }) : [],
    approvalIds.length ? ctx.db.getRepository('agentLoopActionApprovals').find({ filter: { id: approvalIds } }) : [],
  ]);

  const executionStatusById = new Map<number, number>(
    executions.map((row: Model) => [Number(read(row, 'id')), Number(read(row, 'status'))]),
  );
  const jobStatusById = new Map<string, number>(
    jobs.map((row: Model) => [String(read(row, 'id')), Number(read(row, 'status'))]),
  );
  const runsById = new Map<number, Record<string, unknown>>(
    runModels.map((row: Model) => {
      const plain = toPlainRecord(row);
      return [Number(plain.id), plain];
    }),
  );
  const approvalsById = new Map<number, Record<string, unknown>>(
    approvalModels.map((row: Model) => {
      const plain = toPlainRecord(row);
      return [Number(plain.id), plain];
    }),
  );

  const items: LoopGateTaskDetail[] = [];
  for (const task of matchedTasks) {
    const executionId = positiveInt(task.executionId);
    const numericTaskId = positiveInt(task.id);
    if (!executionId || !numericTaskId) continue;
    const gate = gatesByExecutionId.get(executionId);
    if (!gate) continue;
    const gateWorkflowId = positiveInt(gate.workflowId);
    const taskWorkflowId = positiveInt(task.workflowId);
    if (gateWorkflowId && taskWorkflowId && gateWorkflowId !== taskWorkflowId) continue;

    const runId = positiveInt(gate.runId);
    const gateId = positiveInt(gate.id);
    if (!runId || !gateId) continue;
    const run = runsById.get(runId);
    if (!run) continue;

    const kind = String(gate.kind) as GateKind;
    const approvalId = positiveInt(gate.approvalId);
    const approval = kind === 'action_approval' && approvalId ? approvalsById.get(approvalId) ?? null : null;

    const expiresAtIso = approval?.expiresAt ? new Date(String(approval.expiresAt)).toISOString() : null;
    const expired = Boolean(expiresAtIso && new Date(expiresAtIso).getTime() <= Date.now());
    const domainPending =
      kind === 'action_approval'
        ? Boolean(
            approval && approval.status === 'pending' && (run.status === 'waiting_approval' || run.status === 'paused'),
          )
        : run.status === 'waiting_human';
    const pending =
      Number(task.status) === 0 &&
      jobStatusById.get(String(task.jobId)) === 0 &&
      executionStatusById.get(executionId) === 0 &&
      domainPending;

    items.push({
      id: numericTaskId,
      gateId,
      kind,
      title: String(task.title || gate.title || `#${runId}`),
      pending,
      status: Number(task.status ?? 0),
      runId,
      goal: String(run.goal || ''),
      runStatus: String(run.status || ''),
      autonomyLevel: String(run.autonomyLevel || 'L1'),
      leaderUsername: String(run.leaderUsername || ''),
      verifierUsername: String(run.verifierUsername || ''),
      verifierVerdict: typeof run.verifierVerdict === 'string' ? run.verifierVerdict : null,
      verifierEvidence: asObject(run.verifierEvidence),
      escalationReason: typeof run.escalationReason === 'string' ? run.escalationReason : null,
      finalAnswer: typeof run.finalAnswer === 'string' ? run.finalAnswer : null,
      canAcceptResult: isPassingVerification(run.verifierEvidence),
      approvalId,
      toolName: approval && typeof approval.toolName === 'string' ? approval.toolName : null,
      actionType: approval && typeof approval.actionType === 'string' ? approval.actionType : null,
      proposedInput: approval ? approval.proposedInput ?? {} : null,
      editedInput: approval ? approval.editedInput ?? null : null,
      reason: approval && typeof approval.reason === 'string' ? approval.reason : null,
      decisionNote: approval && typeof approval.decisionNote === 'string' ? approval.decisionNote : null,
      approvalStatus: approval && typeof approval.status === 'string' ? approval.status : null,
      requestedAt: approval?.requestedAt ? new Date(String(approval.requestedAt)).toISOString() : null,
      expiresAt: expiresAtIso,
      expired,
    });
  }
  return items;
}

async function loadGateTaskDetail(ctx: Context, taskId: string | number): Promise<LoopGateTaskDetail | null> {
  const userId = positiveInt(ctx.state?.currentUser?.id);
  if (!userId) return null;
  const taskModel = await ctx.db.getRepository('workflowManualTasks').findOne({
    filter: { id: taskId, userId },
  });
  if (!taskModel) return null;
  const [detail] = await loadGateTaskDetails(ctx, [taskModel]);
  return detail ?? null;
}

export function registerLoopGateTasks(plugin: Plugin, service: LoopWorkflowService) {
  const collectStats = (options: { userIds?: number[]; workflowKeys?: string[] } = {}) =>
    collectWorkflowManualTaskStats(plugin.db, {
      workflowKey: LOOP_GATE_WORKFLOW_KEY,
      taskType: LOOP_TASK_TYPE,
      ...options,
    });

  service.workflow.registerTaskStatsProvider(LOOP_TASK_TYPE, { collectTaskStats: collectStats });

  plugin.app.resourceManager.define({
    name: 'agentLoopGateTasks',
    actions: {
      async list(ctx: Context, next: Next) {
        const userId = positiveInt(ctx.state?.currentUser?.id);
        if (!userId) ctx.throw(401, ctx.t('Authentication is required.', { ns: NS }));
        const mode = String(ctx.action.params.status || 'pending');
        const flows = await ctx.db
          .getRepository('workflows')
          .find({ filter: { key: LOOP_GATE_WORKFLOW_KEY }, fields: ['id'] });
        const workflowIds = flows
          .map((flow: Model) => positiveInt(read(flow, 'id')))
          .filter((id: number | null): id is number => id !== null);
        const tasks = workflowIds.length
          ? await ctx.db.getRepository('workflowManualTasks').find({
              filter: {
                workflowId: workflowIds,
                userId,
                ...(mode === 'all' || mode === 'completed' ? {} : { status: 0 }),
              },
              sort: ['-id'],
              limit: 200,
            })
          : [];

        const loadedItems = await loadGateTaskDetails(ctx, tasks);
        const rows: Array<
          Omit<LoopGateTaskDetail, 'finalAnswer' | 'proposedInput' | 'editedInput' | 'verifierEvidence'>
        > = [];
        for (const item of loadedItems) {
          if (mode === 'completed' ? item.pending : mode !== 'all' && !item.pending) continue;
          const {
            finalAnswer: _finalAnswer,
            proposedInput: _proposedInput,
            editedInput: _editedInput,
            verifierEvidence: _verifierEvidence,
            ...summary
          } = item;
          rows.push(summary);
        }
        ctx.body = { rows, count: rows.length };
        await next();
      },

      async get(ctx: Context, next: Next) {
        const id = ctx.action.params.filterByTk;
        if (typeof id !== 'string' && typeof id !== 'number') ctx.throw(400);
        const item = await loadGateTaskDetail(ctx, id);
        if (!item) ctx.throw(404);
        ctx.body = item;
        await next();
      },
    },
  });

  plugin.app.acl.allow('agentLoopGateTasks', ['list', 'get'], 'loggedIn');

  plugin.app.resourceManager.use(async (rawCtx, next) => {
    const ctx = rawCtx as Context;
    const resource = ctx.action?.resourceName;
    const action = ctx.action?.actionName;
    if (resource === 'agentLoopHumanGates') {
      ctx.throw(403, ctx.t('Use the agent loop approval workflow', { ns: NS }));
    }
    if (resource === 'workflowManualTasks' && action === 'submit') {
      const task = await ctx.db
        .getRepository('workflowManualTasks')
        .findOne({ filterByTk: ctx.action.params.filterByTk });
      const node = task && (await ctx.db.getRepository('flow_nodes').findOne({ filterByTk: task.nodeId }));
      if (node?.key === LOOP_GATE_MANUAL_KEY && node.type === 'manual') {
        const item = await loadGateTaskDetail(ctx, task.id);
        if (!item?.pending) {
          return ctx.throw(409, ctx.t('This agent loop review task is no longer pending.', { ns: NS }));
        }
        const submittedResult = asObject(asObject(ctx.action.params.values).result);
        const decisionKey = String(submittedResult._ || '');
        const gatePayload = asObject(submittedResult.gate);

        if (item.kind === 'action_approval') {
          if (!['approve', 'reject'].includes(decisionKey)) {
            ctx.throw(400, ctx.t('Action approval requires an approve or reject decision.', { ns: NS }));
          }
          if (item.expired) {
            ctx.throw(
              409,
              ctx.t('The approval window has expired. Retry the run to request approval again.', { ns: NS }),
            );
          }
          if (
            gatePayload.editedInput !== undefined &&
            (typeof gatePayload.editedInput !== 'object' || gatePayload.editedInput === null)
          ) {
            ctx.throw(400, ctx.t('Edited input must be a JSON object or array.', { ns: NS }));
          }
        } else {
          if (!['accept', 'retry', 'reject'].includes(decisionKey)) {
            ctx.throw(400, ctx.t('Human review requires an accept, retry, or reject decision.', { ns: NS }));
          }
          if (decisionKey === 'accept' && !item.canAcceptResult) {
            ctx.throw(409, ctx.t('A run cannot succeed without a structured passing verifier verdict.', { ns: NS }));
          }
        }
      }
    }

    await next();

    await rewriteTaskCenterListMineResponse(ctx, plugin.db, {
      workflowKey: LOOP_GATE_WORKFLOW_KEY,
      taskType: LOOP_TASK_TYPE,
      titleKey: 'Agent loop approval',
      ns: NS,
      collectStats,
    });
  });
}
