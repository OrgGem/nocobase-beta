// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';
import type { Application } from '@nocobase/server';
import type { Transaction } from '@nocobase/database';
import { isLockAcquireError } from '@nocobase/plugin-workflow';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  buildOperationTemplate,
  buildPipelineTemplate,
  DU_WORKFLOW_TYPE_SPECS,
  getDefaultWorkflowKeyForType,
  isManagedDuWorkflowKey,
  WORKFLOW_MARKER,
  WORKFLOW_OP_KEY,
  WORKFLOW_PIPE_KEY,
  type DuWorkflowType,
  type TemplateNode,
} from './templates';

export type ID = string | number;

interface WorkflowNodeRecord {
  id: ID;
  key: string;
  type: string;
  config: Record<string, unknown>;
  branchIndex?: number | null;
  upstreamId?: ID | null;
  downstreamId?: ID | null;
}

export interface ProvisionedWorkflowsResult {
  operationWorkflowId: ID;
  pipelineWorkflowId: ID;
  typeWorkflowIds?: Partial<Record<DuWorkflowType, ID>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => deepEqual(value, right[index]))
    );
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return false;
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key, index) => key === rightKeys[index] && deepEqual(left[key], right[key]))
    );
  }
  return false;
}

function isDownstreamReachable(nodeById: Map<string, WorkflowNodeRecord>, fromId: ID, targetId: ID): boolean {
  let cursor = nodeById.get(String(fromId))?.downstreamId ?? null;
  const visited = new Set<string>();
  while (cursor != null && !visited.has(String(cursor))) {
    if (String(cursor) === String(targetId)) return true;
    visited.add(String(cursor));
    cursor = nodeById.get(String(cursor))?.downstreamId ?? null;
  }
  return false;
}

async function runProvisionLock<T>(app: Application, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const lock = await app.lockManager.tryAcquire('workflow-document-understanding:provision', 60_000);
      return await lock.runExclusive(fn, 120_000);
    } catch (err) {
      if (isLockAcquireError(err) && attempt < 39) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to acquire workflow provisioning lock');
}

export function expectedOperationConfig(workflowId: ID, workflowKey = WORKFLOW_OP_KEY) {
  return {
    collection: 'doc_understanding_operations',
    mode: 0,
    condition: {
      workflowKey: { $eq: workflowKey },
      workflowRevisionId: { $eq: String(workflowId) },
      state: { $eq: 'ACCEPTED' },
    },
  };
}

export function expectedPipelineConfig(workflowId: ID, workflowKey = WORKFLOW_PIPE_KEY) {
  return {
    collection: 'doc_understanding_jobs',
    mode: 0,
    condition: {
      workflowKey: { $eq: workflowKey },
      workflowRevisionId: { $eq: String(workflowId) },
      status: { $eq: 'pending' },
    },
  };
}

export async function assertSafeOperationWorkflow(
  app: Application,
  workflowId: ID,
  transaction?: Transaction,
): Promise<boolean> {
  const workflow = await app.db.getRepository('workflows').findOne({ filterByTk: workflowId, transaction });
  if (
    !workflow ||
    !isManagedDuWorkflowKey(workflow.key) ||
    workflow.type !== 'collection' ||
    !deepEqual(workflow.config, expectedOperationConfig(workflow.id, workflow.key))
  ) {
    return false;
  }
  const options: unknown = workflow.options;
  const marker = isRecord(options) ? options[WORKFLOW_MARKER] : null;
  if (!isRecord(marker) || marker.managed !== true || marker.kind !== 'operation' || marker.templateVersion !== 1) {
    return false;
  }

  const editable = marker.editable === true;
  const expected = buildOperationTemplate();
  const nodes = (await app.db.getRepository('flow_nodes').find({
    filter: { workflowId },
    sort: ['id'],
    transaction,
  })) as unknown as WorkflowNodeRecord[];

  if (!editable && nodes.length !== expected.length) return false;
  if (nodes.length < expected.length) return false;

  const nodeByKey = new Map(nodes.map((n) => [n.key, n]));
  for (const def of expected) {
    const node = nodeByKey.get(def.key);
    if (
      !node ||
      node.type !== def.type ||
      !deepEqual(node.config, def.config) ||
      node.branchIndex !== (def.branchIndex ?? null)
    ) {
      return false;
    }
  }

  const prepare = nodeByKey.get('du_op_prepare');
  const execute = nodeByKey.get('du_op_execute');
  const hitl = nodeByKey.get('du_op_hitl');
  const finalize = nodeByKey.get('du_op_finalize');
  if (!prepare || !execute || !hitl || !finalize) return false;

  if (!editable) {
    return Boolean(
      String(execute.upstreamId) === String(prepare.id) &&
        String(prepare.downstreamId) === String(execute.id) &&
        String(hitl.upstreamId) === String(execute.id) &&
        String(execute.downstreamId) === String(hitl.id) &&
        String(finalize.upstreamId) === String(hitl.id) &&
        String(hitl.downstreamId) === String(finalize.id),
    );
  }

  const nodeById = new Map(nodes.map((n) => [String(n.id), n]));
  return (
    isDownstreamReachable(nodeById, prepare.id, execute.id) &&
    isDownstreamReachable(nodeById, execute.id, hitl.id) &&
    isDownstreamReachable(nodeById, hitl.id, finalize.id)
  );
}

export async function assertSafePipelineWorkflow(
  app: Application,
  workflowId: ID,
  transaction?: Transaction,
): Promise<boolean> {
  const workflow = await app.db.getRepository('workflows').findOne({ filterByTk: workflowId, transaction });
  if (
    !workflow ||
    !isManagedDuWorkflowKey(workflow.key) ||
    workflow.type !== 'collection' ||
    !deepEqual(workflow.config, expectedPipelineConfig(workflow.id, workflow.key))
  ) {
    return false;
  }
  const options: unknown = workflow.options;
  const marker = isRecord(options) ? options[WORKFLOW_MARKER] : null;
  if (!isRecord(marker) || marker.managed !== true || marker.kind !== 'pipeline' || marker.templateVersion !== 1) {
    return false;
  }

  const editable = marker.editable === true;
  const expected = buildPipelineTemplate();
  const nodes = (await app.db.getRepository('flow_nodes').find({
    filter: { workflowId },
    sort: ['id'],
    transaction,
  })) as unknown as WorkflowNodeRecord[];

  if (!editable && nodes.length !== expected.length) return false;
  if (nodes.length < expected.length) return false;

  const nodeByKey = new Map(nodes.map((n) => [n.key, n]));
  for (const def of expected) {
    const node = nodeByKey.get(def.key);
    if (
      !node ||
      node.type !== def.type ||
      !deepEqual(node.config, def.config) ||
      node.branchIndex !== (def.branchIndex ?? null)
    ) {
      return false;
    }
  }

  const prepare = nodeByKey.get('du_pipe_prepare');
  const loop = nodeByKey.get('du_pipe_loop');
  const step = nodeByKey.get('du_pipe_step');
  const finalize = nodeByKey.get('du_pipe_finalize');
  if (!prepare || !loop || !step || !finalize) return false;

  if (!editable) {
    return Boolean(
      String(loop.upstreamId) === String(prepare.id) &&
        String(prepare.downstreamId) === String(loop.id) &&
        String(step.upstreamId) === String(loop.id) &&
        String(finalize.upstreamId) === String(loop.id) &&
        String(loop.downstreamId) === String(finalize.id),
    );
  }

  const nodeById = new Map(nodes.map((n) => [String(n.id), n]));
  return (
    isDownstreamReachable(nodeById, prepare.id, loop.id) &&
    String(step.upstreamId) === String(loop.id) &&
    isDownstreamReachable(nodeById, loop.id, finalize.id)
  );
}

async function ensureSingleManagedRevision(params: {
  app: Application;
  workflowKey: string;
  kind: 'operation' | 'pipeline';
  workflowType?: DuWorkflowType;
  editable?: boolean;
  title: string;
  collection: string;
  buildNodes: () => TemplateNode[];
  buildConfig: (id: ID, key: string) => Record<string, unknown>;
  assertSafe: (app: Application, id: ID, transaction?: Transaction) => Promise<boolean>;
  loopNodeKey?: string;
  finalizeNodeKey: string;
}): Promise<ID> {
  const {
    app,
    workflowKey,
    kind,
    workflowType,
    editable = false,
    title,
    collection,
    buildNodes,
    buildConfig,
    assertSafe,
    loopNodeKey,
    finalizeNodeKey,
  } = params;
  const repo = app.db.getRepository('workflows');
  const existing = await repo.find({ filter: { key: workflowKey }, sort: ['-id'] });

  for (const revision of existing) {
    if (revision.enabled && (await assertSafe(app, revision.id))) {
      return revision.id;
    }
  }

  return app.db.sequelize.transaction(async (transaction) => {
    const active = await repo.find({
      filter: { key: workflowKey, enabled: true },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    for (const oldRev of active) {
      await oldRev.update({ enabled: false }, { transaction });
    }

    const workflow = await repo.create({
      values: {
        key: workflowKey,
        current: null,
        enabled: false,
        title,
        type: 'collection',
        sync: false,
        config: { collection, mode: 0, condition: {} },
        options: {
          timeout: 60 * 60 * 1000,
          [WORKFLOW_MARKER]: {
            managed: true,
            kind,
            templateVersion: 1,
            editable,
            ...(workflowType ? { workflowType } : {}),
          },
        },
      },
      transaction,
    });

    await workflow.update({ config: buildConfig(workflow.id, workflowKey) }, { transaction });

    const definitions = buildNodes();
    const created = new Map<string, Awaited<ReturnType<typeof workflow.createNode>>>();
    let previous: Awaited<ReturnType<typeof workflow.createNode>> | null = null;

    for (const def of definitions) {
      const upstreamId =
        loopNodeKey && def.key === finalizeNodeKey
          ? created.get(loopNodeKey)?.id ?? null
          : loopNodeKey && def.branchIndex === 0
            ? created.get(loopNodeKey)?.id ?? null
            : previous?.id ?? null;

      const node = await workflow.createNode({ ...def, upstreamId }, { transaction });
      created.set(def.key, node);
      if (def.branchIndex === 0) continue;
      if (previous) {
        await previous.update({ downstreamId: node.id }, { transaction });
      }
      previous = node;
    }

    if (!(await assertSafe(app, workflow.id, transaction))) {
      throw new Error(`Managed workflow graph failed safety validation (${workflowKey})`);
    }

    await workflow.update({ enabled: true }, { transaction });
    return workflow.id;
  });
}

function normalizeCustomWorkflowKey(
  workflowType: DuWorkflowType,
  kind: 'operation' | 'pipeline',
  rawKey?: string,
  title?: string,
): string {
  if (rawKey && rawKey.trim()) {
    const cleaned = rawKey
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const prefixed = cleaned.startsWith('workflow-du-') ? cleaned : `workflow-du-${workflowType}-${cleaned}`;
    if (prefixed === WORKFLOW_OP_KEY && kind !== 'operation') {
      throw new Error('Cannot bind pipeline workflow to system operation workflow key');
    }
    if (prefixed === WORKFLOW_PIPE_KEY && kind !== 'pipeline') {
      throw new Error('Cannot bind operation workflow to system pipeline workflow key');
    }
    return prefixed.slice(0, 100);
  }
  const slug = (title || workflowType)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const suffix = randomUUID().replace(/-/g, '').slice(0, 6);
  const prefix = kind === 'pipeline' ? 'workflow-du-pipe' : `workflow-du-${workflowType}`;
  return `${prefix}-${slug || 'custom'}-${suffix}`.slice(0, 100);
}

export async function listWorkflowKeysForType(app: Application, workflowType: DuWorkflowType): Promise<string[]> {
  const rows = await app.db.getRepository('workflows').find({
    filter: { enabled: true },
    fields: ['key', 'options'],
    appends: [],
  });
  const defaultKey = getDefaultWorkflowKeyForType(workflowType);
  const keys = new Set<string>();
  for (const row of rows) {
    const key = typeof row.key === 'string' ? row.key : '';
    if (!key) continue;
    const options: unknown = row.options;
    const marker = isRecord(options) ? options[WORKFLOW_MARKER] : null;
    if (key === defaultKey || (isRecord(marker) && marker.managed === true && marker.workflowType === workflowType)) {
      keys.add(key);
    }
  }
  return Array.from(keys);
}

export async function provisionDedicatedWorkflow(
  app: Application,
  params: {
    workflowType: DuWorkflowType;
    kind: 'operation' | 'pipeline';
    workflowKey?: string;
    title: string;
    maxWorkflows: number;
  },
): Promise<{ workflowId: ID; workflowKey: string; workflowType: DuWorkflowType }> {
  const targetKey = normalizeCustomWorkflowKey(params.workflowType, params.kind, params.workflowKey, params.title);

  return runProvisionLock(app, async () => {
    const existingKeys = await listWorkflowKeysForType(app, params.workflowType);
    if (!existingKeys.includes(targetKey) && existingKeys.length >= params.maxWorkflows) {
      const limitErr = new Error(
        `Maximum workflows (${params.maxWorkflows}) reached for type "${params.workflowType}". Adjust maxWorkflows in Service Config or reuse an existing workflow.`,
      ) as Error & { statusCode?: number };
      limitErr.statusCode = 409;
      throw limitErr;
    }

    const isPipeline = params.kind === 'pipeline';
    const workflowId = await ensureSingleManagedRevision({
      app,
      workflowKey: targetKey,
      kind: params.kind,
      workflowType: params.workflowType,
      editable: targetKey !== WORKFLOW_OP_KEY && targetKey !== WORKFLOW_PIPE_KEY,
      title: params.title,
      collection: isPipeline ? 'doc_understanding_jobs' : 'doc_understanding_operations',
      buildNodes: isPipeline ? buildPipelineTemplate : buildOperationTemplate,
      buildConfig: isPipeline ? expectedPipelineConfig : expectedOperationConfig,
      assertSafe: isPipeline ? assertSafePipelineWorkflow : assertSafeOperationWorkflow,
      ...(isPipeline ? { loopNodeKey: 'du_pipe_loop' } : {}),
      finalizeNodeKey: isPipeline ? 'du_pipe_finalize' : 'du_op_finalize',
    });

    return {
      workflowId,
      workflowKey: targetKey,
      workflowType: params.workflowType,
    };
  });
}

export async function setupWorkflows(
  app: Application,
  _workflowPlugin: WorkflowPlugin,
): Promise<ProvisionedWorkflowsResult> {
  return runProvisionLock(app, async () => {
    const operationWorkflowId = await ensureSingleManagedRevision({
      app,
      workflowKey: WORKFLOW_OP_KEY,
      kind: 'operation',
      editable: false,
      title: 'Document Understanding — Managed Operation Queue',
      collection: 'doc_understanding_operations',
      buildNodes: buildOperationTemplate,
      buildConfig: expectedOperationConfig,
      assertSafe: assertSafeOperationWorkflow,
      finalizeNodeKey: 'du_op_finalize',
    });

    const pipelineWorkflowId = await ensureSingleManagedRevision({
      app,
      workflowKey: WORKFLOW_PIPE_KEY,
      kind: 'pipeline',
      workflowType: 'custom-pipeline',
      editable: false,
      title: 'Document Understanding — Managed Pipeline Queue',
      collection: 'doc_understanding_jobs',
      buildNodes: buildPipelineTemplate,
      buildConfig: expectedPipelineConfig,
      assertSafe: assertSafePipelineWorkflow,
      loopNodeKey: 'du_pipe_loop',
      finalizeNodeKey: 'du_pipe_finalize',
    });

    const typeWorkflowIds: Partial<Record<DuWorkflowType, ID>> = {
      'custom-pipeline': pipelineWorkflowId,
    };

    for (const spec of DU_WORKFLOW_TYPE_SPECS) {
      if (spec.kind !== 'operation') continue;
      const wfId = await ensureSingleManagedRevision({
        app,
        workflowKey: spec.defaultWorkflowKey,
        kind: 'operation',
        workflowType: spec.workflowType,
        editable: true,
        title: spec.title,
        collection: 'doc_understanding_operations',
        buildNodes: buildOperationTemplate,
        buildConfig: expectedOperationConfig,
        assertSafe: assertSafeOperationWorkflow,
        finalizeNodeKey: 'du_op_finalize',
      });
      typeWorkflowIds[spec.workflowType] = wfId;
    }

    return {
      operationWorkflowId,
      pipelineWorkflowId,
      typeWorkflowIds,
    };
  });
}
