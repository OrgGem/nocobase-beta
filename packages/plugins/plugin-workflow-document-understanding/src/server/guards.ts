// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import { isManagedDuWorkflowKey, WORKFLOW_MARKER, WORKFLOW_OP_KEY, WORKFLOW_PIPE_KEY } from './templates';

const WORKFLOW_MUTATIONS = new Set([
  'create',
  'update',
  'destroy',
  'execute',
  'trigger',
  'rerun',
  'resume',
  'revision',
  'enable',
  'disable',
  'sync',
  'firstOrCreate',
  'updateOrCreate',
]);

const NODE_MUTATIONS = new Set([
  'create',
  'update',
  'destroy',
  'destroyBranch',
  'duplicate',
  'move',
  'test',
  'trigger',
  'firstOrCreate',
  'updateOrCreate',
]);

const EXECUTION_JOB_MUTATIONS = new Set([
  'create',
  'update',
  'destroy',
  'cancel',
  'rerun',
  'resume',
  'firstOrCreate',
  'updateOrCreate',
]);

const SYSTEM_LOCKED_KEYS = new Set<string>([WORKFLOW_OP_KEY, WORKFLOW_PIPE_KEY]);
const CORE_DU_NODE_KEYS = new Set<string>([
  'du_op_prepare',
  'du_op_execute',
  'du_op_hitl',
  'du_op_finalize',
  'du_pipe_prepare',
  'du_pipe_loop',
  'du_pipe_step',
  'du_pipe_finalize',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valueOf(model: unknown, key: string): unknown {
  if (!model || typeof model !== 'object') return undefined;
  const record = model as { get?: (field: string) => unknown } & Record<string, unknown>;
  return typeof record.get === 'function' ? record.get(key) : record[key];
}

function normalizeCollectionName(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().split(':').at(-1) || null;
}

export function isManagedDuWorkflowRecord(workflow: unknown): boolean {
  const key = valueOf(workflow, 'key');
  if (isManagedDuWorkflowKey(key)) return true;
  const options: unknown = valueOf(workflow, 'options');
  const marker = isRecord(options) ? options[WORKFLOW_MARKER] : undefined;
  return isRecord(marker) && marker.managed === true;
}

function isEditableManagedDuWorkflow(workflow: unknown): boolean {
  const key = valueOf(workflow, 'key');
  if (typeof key === 'string' && SYSTEM_LOCKED_KEYS.has(key)) return false;
  const options: unknown = valueOf(workflow, 'options');
  const marker = isRecord(options) ? options[WORKFLOW_MARKER] : undefined;
  return isRecord(marker) && marker.managed === true && marker.editable === true;
}

function targetsManagedDuWorkflow(values: unknown): boolean {
  if (!isRecord(values)) return false;
  if (isManagedDuWorkflowKey(values.key)) return true;
  const options = isRecord(values.options) ? values.options : {};
  return isRecord(options[WORKFLOW_MARKER]) && options[WORKFLOW_MARKER].managed === true;
}

function isProtectedCoreNode(node: unknown): boolean {
  const key = valueOf(node, 'key');
  const type = valueOf(node, 'type');
  return (
    (typeof key === 'string' && CORE_DU_NODE_KEYS.has(key)) ||
    (typeof type === 'string' && type.startsWith('du-managed-'))
  );
}

function rejectManagedMutation(ctx: Context): never {
  return ctx.throw(
    403,
    ctx.t('Use Document Understanding settings to manage this workflow', {
      ns: 'plugin-workflow-document-understanding',
    }),
  );
}

async function getManagedWorkflowById(ctx: Context, workflowId: unknown) {
  if (typeof workflowId !== 'string' && typeof workflowId !== 'number') return null;
  const workflow = await ctx.db.getRepository('workflows').findOne({
    filterByTk: workflowId,
    fields: ['id', 'key', 'options'],
    appends: [],
  });
  return workflow && isManagedDuWorkflowRecord(workflow) ? workflow : null;
}

export async function guardManagedDuWorkflowActions(ctx: Context, next: Next) {
  const rawResource = String(ctx.action?.resourceName || '');
  const resource = normalizeCollectionName(rawResource);
  const action = String(ctx.action?.actionName || '');
  const params = (ctx.action?.params || {}) as Record<string, unknown>;
  const values: unknown = params.values;

  if (resource === 'doc_understanding_hitl_tasks') {
    rejectManagedMutation(ctx);
  }

  if (resource === 'workflows' && WORKFLOW_MUTATIONS.has(action)) {
    if (targetsManagedDuWorkflow(values)) {
      rejectManagedMutation(ctx);
    }
    if (params.filterByTk != null || params.filter != null) {
      const rows = await ctx.db.getRepository('workflows').find({
        filterByTk: params.filterByTk as string | number | undefined,
        filter: isRecord(params.filter) ? params.filter : undefined,
        fields: ['id', 'key', 'options'],
        appends: [],
      });
      for (const wf of rows) {
        if (!isManagedDuWorkflowRecord(wf)) continue;
        // Allow harmless metadata updates (`title`, `description`) on editable per-type/custom workflows,
        // while keeping trigger config, key, sync, revision, and system fallback queues protected.
        const safeMetadataOnlyUpdate =
          action === 'update' &&
          isEditableManagedDuWorkflow(wf) &&
          isRecord(values) &&
          !('config' in values) &&
          !('key' in values) &&
          !('type' in values) &&
          !('sync' in values) &&
          !('options' in values);
        if (!safeMetadataOnlyUpdate) {
          rejectManagedMutation(ctx);
        }
      }
    }
  }

  if ((resource === 'flow_nodes' || resource?.startsWith('workflows.nodes')) && NODE_MUTATIONS.has(action)) {
    if (resource?.startsWith('workflows.nodes')) {
      const wf = await getManagedWorkflowById(ctx, ctx.action.sourceId);
      if (wf && !isEditableManagedDuWorkflow(wf)) {
        rejectManagedMutation(ctx);
      }
      if (wf && isRecord(values) && isProtectedCoreNode(values)) {
        rejectManagedMutation(ctx);
      }
    }
    if (isRecord(values)) {
      const wf = await getManagedWorkflowById(ctx, values.workflowId);
      if (wf && !isEditableManagedDuWorkflow(wf)) {
        rejectManagedMutation(ctx);
      }
      if (wf && isProtectedCoreNode(values)) {
        rejectManagedMutation(ctx);
      }
    }
    if (params.filterByTk != null || params.filter != null) {
      const nodes = await ctx.db.getRepository('flow_nodes').find({
        filterByTk: params.filterByTk as string | number | undefined,
        filter: isRecord(params.filter) ? params.filter : undefined,
        fields: ['id', 'key', 'type', 'workflowId'],
        appends: [],
      });
      for (const node of nodes) {
        const wf = await getManagedWorkflowById(ctx, valueOf(node, 'workflowId'));
        if (!wf) continue;
        if (!isEditableManagedDuWorkflow(wf)) {
          rejectManagedMutation(ctx);
        }
        // On editable type/custom workflows, allow updating downstreamId/upstreamId when inserting custom nodes,
        // but forbid deleting or changing the type/config of the core DU lifecycle nodes.
        if (isProtectedCoreNode(node)) {
          const isSafeLinkPointerUpdate =
            action === 'update' &&
            isRecord(values) &&
            !('type' in values) &&
            !('key' in values) &&
            !('config' in values) &&
            !('branchIndex' in values);
          if (!isSafeLinkPointerUpdate) {
            rejectManagedMutation(ctx);
          }
        }
      }
    }
  }

  if (resource === 'executions' && EXECUTION_JOB_MUTATIONS.has(action)) {
    if (isRecord(values) && (await getManagedWorkflowById(ctx, values.workflowId))) {
      rejectManagedMutation(ctx);
    }
    if (params.filterByTk != null || params.filter != null) {
      const executions = await ctx.db.getRepository('executions').find({
        filterByTk: params.filterByTk as string | number | undefined,
        filter: isRecord(params.filter) ? params.filter : undefined,
        fields: ['id', 'workflowId'],
        appends: [],
      });
      for (const execution of executions) {
        if (await getManagedWorkflowById(ctx, valueOf(execution, 'workflowId'))) {
          rejectManagedMutation(ctx);
        }
      }
    }
  }

  if (resource === 'jobs' && EXECUTION_JOB_MUTATIONS.has(action)) {
    if (params.filterByTk != null || params.filter != null) {
      const jobs = await ctx.db.getRepository('jobs').find({
        filterByTk: params.filterByTk as string | number | undefined,
        filter: isRecord(params.filter) ? params.filter : undefined,
        fields: ['id', 'executionId'],
        appends: [],
      });
      for (const job of jobs) {
        const execId = valueOf(job, 'executionId');
        if (typeof execId === 'string' || typeof execId === 'number') {
          const execution = await ctx.db.getRepository('executions').findOne({
            filterByTk: execId,
            fields: ['id', 'workflowId'],
            appends: [],
          });
          if (execution && (await getManagedWorkflowById(ctx, valueOf(execution, 'workflowId')))) {
            rejectManagedMutation(ctx);
          }
        }
      }
    }
  }

  await next();
}
