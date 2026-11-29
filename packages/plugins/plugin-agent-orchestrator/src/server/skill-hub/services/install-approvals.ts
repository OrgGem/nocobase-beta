// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import type { Model } from '@nocobase/database';
import type { Plugin } from '@nocobase/server';
import { APPROVAL_NODE, INSTALL_KEY, NS, object } from './SkillInstallService';
import type { SkillWorkflowService } from './SkillWorkflowService';
import { read } from '../../utils/record-utils';
import { collectWorkflowManualTaskStats, rewriteTaskCenterListMineResponse } from '../../utils/workflow-task-stats';
import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';

export const INSTALL_TASK_TYPE = 'skill-hub-install-approval';

function positiveInt(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

type InstallApprovalDetail = {
  id: string | number;
  requestId: string | number;
  title: unknown;
  pending: boolean;
  status: number;
  installedSkillId: unknown;
  manifest: unknown;
  fingerprint: string;
  packageDigest: string;
  requestedById: unknown;
  originExecutionId: unknown;
};

async function loadDetails(ctx: Context, tasks: Model[]): Promise<InstallApprovalDetail[]> {
  if (!tasks.length) return [];
  const userId = positiveInt(ctx.state.currentUser?.id);
  if (!userId) return [];
  const admin = await ctx.db
    .getRepository('rolesUsers')
    .findOne({ filter: { userId, roleName: { $in: ['root', 'admin'] } } });
  if (!admin) return [];

  const nodeIds = Array.from(
    new Set(tasks.map((task) => positiveInt(read(task, 'nodeId'))).filter((id): id is number => id !== null)),
  );
  if (!nodeIds.length) return [];

  const nodes = await ctx.db.getRepository('flow_nodes').find({
    filter: { id: nodeIds },
    fields: ['id', 'key', 'type'],
  });
  const approvalNodeIds = new Set(
    nodes
      .filter((node: Model) => read(node, 'key') === APPROVAL_NODE && read(node, 'type') === 'manual')
      .map((node: Model) => positiveInt(read(node, 'id')))
      .filter((id: number | null): id is number => id !== null),
  );
  if (!approvalNodeIds.size) return [];

  const matchedTasks = tasks.filter((task) => {
    const nodeId = positiveInt(read(task, 'nodeId'));
    const executionId = positiveInt(read(task, 'executionId'));
    const jobId = read(task, 'jobId');
    return Boolean(
      nodeId && approvalNodeIds.has(nodeId) && executionId && (typeof jobId === 'string' || typeof jobId === 'number'),
    );
  });
  if (!matchedTasks.length) return [];

  const executionIds = Array.from(
    new Set(
      matchedTasks.map((task) => positiveInt(read(task, 'executionId'))).filter((id): id is number => id !== null),
    ),
  );
  const jobIds = Array.from(new Set(matchedTasks.map((task) => String(read(task, 'jobId')))));

  const [requests, executions, jobs] = await Promise.all([
    ctx.db.getRepository('skillInstallRequests').find({ filter: { workflowExecutionId: executionIds } }),
    ctx.db.getRepository('executions').find({ filter: { id: executionIds }, fields: ['id', 'status'] }),
    ctx.db.getRepository('jobs').find({ filter: { id: jobIds }, fields: ['id', 'status'] }),
  ]);

  const requestsByExecutionId = new Map<number, Model>();
  for (const req of requests) {
    const execId = positiveInt(read(req, 'workflowExecutionId'));
    if (execId) requestsByExecutionId.set(execId, req);
  }
  const executionStatusById = new Map<number, number>(
    executions.map((row: Model) => [Number(read(row, 'id')), Number(read(row, 'status'))]),
  );
  const jobStatusById = new Map<string, number>(
    jobs.map((row: Model) => [String(read(row, 'id')), Number(read(row, 'status'))]),
  );

  const items: InstallApprovalDetail[] = [];
  for (const task of matchedTasks) {
    const executionId = positiveInt(read(task, 'executionId'));
    if (!executionId) continue;
    const request = requestsByExecutionId.get(executionId);
    if (!request) continue;
    const reqWorkflowId = positiveInt(read(request, 'workflowId'));
    const taskWorkflowId = positiveInt(read(task, 'workflowId'));
    if (reqWorkflowId && taskWorkflowId && reqWorkflowId !== taskWorkflowId) continue;

    const manifest = read(request, 'manifest');
    const skillObj = object(object(manifest).skill);
    const status = Number(read(task, 'status') ?? 0);
    items.push({
      id: read(task, 'id') as string | number,
      requestId: read(request, 'id') as string | number,
      title: skillObj.title || skillObj.name,
      pending:
        status === 0 &&
        jobStatusById.get(String(read(task, 'jobId'))) === 0 &&
        executionStatusById.get(executionId) === 0,
      status,
      installedSkillId: read(request, 'installedSkillId'),
      manifest,
      fingerprint: String(read(request, 'fingerprint') || ''),
      packageDigest: String(read(request, 'packageDigest') || ''),
      requestedById: read(request, 'requestedById'),
      originExecutionId: read(request, 'originExecutionId'),
    });
  }
  return items;
}

async function detail(ctx: Context, id: string | number): Promise<InstallApprovalDetail | null> {
  const userId = positiveInt(ctx.state.currentUser?.id);
  if (!userId) return null;
  const task = await ctx.db.getRepository('workflowManualTasks').findOne({ filter: { id, userId } });
  if (!task) return null;
  const [item] = await loadDetails(ctx, [task]);
  return item ?? null;
}

export function registerInstallApprovals(plugin: Plugin, service: SkillWorkflowService) {
  const stats = (options: { userIds?: number[]; workflowKeys?: string[] } = {}) =>
    collectWorkflowManualTaskStats(plugin.db, {
      workflowKey: INSTALL_KEY,
      taskType: INSTALL_TASK_TYPE,
      ...options,
    });
  service.workflow.registerTaskStatsProvider(INSTALL_TASK_TYPE, { collectTaskStats: stats });
  plugin.app.resourceManager.define({
    name: 'skillInstallApprovals',
    actions: {
      async list(ctx: Context, next: Next) {
        const mode = ctx.action.params.status;
        const flows = await ctx.db.getRepository('workflows').find({ filter: { key: INSTALL_KEY }, fields: ['id'] });
        const workflowIds = flows
          .map((flow: Model) => positiveInt(read(flow, 'id')))
          .filter((id: number | null): id is number => id !== null);
        const tasks = workflowIds.length
          ? await ctx.db.getRepository('workflowManualTasks').find({
              filter: {
                workflowId: workflowIds,
                userId: ctx.state.currentUser.id,
                ...(mode === 'all' || mode === 'completed' ? {} : { status: 0 }),
              },
              sort: ['-id'],
              limit: 200,
            })
          : [];
        const loaded = await loadDetails(ctx, tasks);
        const rows = [];
        for (const item of loaded) {
          if (mode === 'completed' ? item.pending : mode !== 'all' && !item.pending) continue;
          const { manifest: _manifest, ...summary } = item;
          rows.push(summary);
        }
        ctx.body = { rows, count: rows.length };
        await next();
      },
      async get(ctx: Context, next: Next) {
        const id = ctx.action.params.filterByTk;
        if (typeof id !== 'string' && typeof id !== 'number') ctx.throw(400);
        const item = await detail(ctx, id);
        if (!item) ctx.throw(404);
        const files = await service.installations.reviewPackage(item.requestId);
        ctx.body = {
          ...item,
          files: files.map((file) => ({
            name: file.name,
            size: Buffer.byteLength(file.base64, 'base64'),
            sha256: createHash('sha256').update(Buffer.from(file.base64, 'base64')).digest('hex'),
          })),
        };
        await next();
      },
      async download(ctx: Context, next: Next) {
        const id = ctx.action.params.filterByTk;
        if (typeof id !== 'string' && typeof id !== 'number') ctx.throw(400);
        const item = await detail(ctx, id);
        if (!item) ctx.throw(404);
        const zip = new AdmZip();
        for (const file of await service.installations.reviewPackage(item.requestId))
          zip.addFile(file.name, Buffer.from(file.base64, 'base64'));
        ctx.type = 'application/zip';
        ctx.attachment('skill-installation-package.zip');
        ctx.body = zip.toBuffer();
        await next();
      },
    },
  });
  plugin.app.acl.allow('skillInstallApprovals', ['list', 'get', 'download'], 'loggedIn');
  plugin.app.resourceManager.use(async (rawCtx, next) => {
    const ctx = rawCtx as Context;
    const resource = ctx.action?.resourceName;
    const action = ctx.action?.actionName;
    if (resource === 'skillInstallRequests')
      ctx.throw(403, ctx.t('Use the skill installation approval workflow', { ns: NS }));
    if (resource === 'workflowManualTasks' && action === 'submit') {
      const task = await ctx.db
        .getRepository('workflowManualTasks')
        .findOne({ filterByTk: ctx.action.params.filterByTk });
      const node = task && (await ctx.db.getRepository('flow_nodes').findOne({ filterByTk: task.nodeId }));
      if (node?.key === APPROVAL_NODE) {
        const approved = await detail(ctx, task.id);
        const result = object(object(ctx.action.params.values).result);
        if (
          !approved?.pending ||
          !['approve', 'reject'].includes(String(result._)) ||
          object(result.install).fingerprint !== approved.fingerprint
        )
          ctx.throw(403, ctx.t('Exact skill installation approval is required', { ns: NS }));
      }
    }
    await next();
    await rewriteTaskCenterListMineResponse(ctx, plugin.db, {
      workflowKey: INSTALL_KEY,
      taskType: INSTALL_TASK_TYPE,
      titleKey: 'Skill installation approval',
      ns: NS,
      collectStats: stats,
    });
  });
}
