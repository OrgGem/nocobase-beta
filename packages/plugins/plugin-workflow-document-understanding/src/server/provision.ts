// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import type { Transaction } from '@nocobase/database';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  buildOperationTemplate,
  buildPipelineTemplate,
  WORKFLOW_MARKER,
  WORKFLOW_OP_KEY,
  WORKFLOW_PIPE_KEY,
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

export function expectedOperationConfig(workflowId: ID) {
  return {
    collection: 'doc_understanding_operations',
    mode: 1,
    condition: {
      workflowKey: { $eq: WORKFLOW_OP_KEY },
      workflowRevisionId: { $eq: String(workflowId) },
    },
  };
}

export function expectedPipelineConfig(workflowId: ID) {
  return {
    collection: 'doc_understanding_jobs',
    mode: 1,
    condition: {
      workflowKey: { $eq: WORKFLOW_PIPE_KEY },
      workflowRevisionId: { $eq: String(workflowId) },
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
    workflow.key !== WORKFLOW_OP_KEY ||
    workflow.type !== 'collection' ||
    !deepEqual(workflow.config, expectedOperationConfig(workflow.id))
  ) {
    return false;
  }
  const options: unknown = workflow.options;
  const marker = isRecord(options) ? options[WORKFLOW_MARKER] : null;
  if (!isRecord(marker) || marker.managed !== true || marker.kind !== 'operation' || marker.templateVersion !== 1) {
    return false;
  }

  const expected = buildOperationTemplate();
  const nodes = (await app.db.getRepository('flow_nodes').find({
    filter: { workflowId },
    sort: ['id'],
    transaction,
  })) as unknown as WorkflowNodeRecord[];
  if (nodes.length !== expected.length) return false;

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

  return Boolean(
    prepare &&
      execute &&
      hitl &&
      finalize &&
      String(execute.upstreamId) === String(prepare.id) &&
      String(prepare.downstreamId) === String(execute.id) &&
      String(hitl.upstreamId) === String(execute.id) &&
      String(execute.downstreamId) === String(hitl.id) &&
      String(finalize.upstreamId) === String(hitl.id) &&
      String(hitl.downstreamId) === String(finalize.id),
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
    workflow.key !== WORKFLOW_PIPE_KEY ||
    workflow.type !== 'collection' ||
    !deepEqual(workflow.config, expectedPipelineConfig(workflow.id))
  ) {
    return false;
  }
  const options: unknown = workflow.options;
  const marker = isRecord(options) ? options[WORKFLOW_MARKER] : null;
  if (!isRecord(marker) || marker.managed !== true || marker.kind !== 'pipeline' || marker.templateVersion !== 1) {
    return false;
  }

  const expected = buildPipelineTemplate();
  const nodes = (await app.db.getRepository('flow_nodes').find({
    filter: { workflowId },
    sort: ['id'],
    transaction,
  })) as unknown as WorkflowNodeRecord[];
  if (nodes.length !== expected.length) return false;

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

  return Boolean(
    prepare &&
      loop &&
      step &&
      finalize &&
      String(loop.upstreamId) === String(prepare.id) &&
      String(prepare.downstreamId) === String(loop.id) &&
      String(step.upstreamId) === String(loop.id) &&
      String(finalize.upstreamId) === String(loop.id) &&
      String(loop.downstreamId) === String(finalize.id),
  );
}

async function ensureSingleManagedRevision(params: {
  app: Application;
  workflowKey: string;
  kind: 'operation' | 'pipeline';
  title: string;
  collection: string;
  buildNodes: () => TemplateNode[];
  buildConfig: (id: ID) => Record<string, unknown>;
  assertSafe: (app: Application, id: ID, transaction?: Transaction) => Promise<boolean>;
  loopNodeKey?: string;
  finalizeNodeKey: string;
}): Promise<ID> {
  const {
    app,
    workflowKey,
    kind,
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
        config: { collection, mode: 1, condition: {} },
        options: {
          timeout: 60 * 60 * 1000,
          [WORKFLOW_MARKER]: { managed: true, kind, templateVersion: 1 },
        },
      },
      transaction,
    });

    await workflow.update({ config: buildConfig(workflow.id) }, { transaction });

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

export async function setupWorkflows(
  app: Application,
  _workflowPlugin: WorkflowPlugin,
): Promise<ProvisionedWorkflowsResult> {
  const lock = await app.lockManager.tryAcquire('workflow-document-understanding:provision', 60_000);
  return lock.runExclusive(async () => {
    const operationWorkflowId = await ensureSingleManagedRevision({
      app,
      workflowKey: WORKFLOW_OP_KEY,
      kind: 'operation',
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
      title: 'Document Understanding — Managed Pipeline Queue',
      collection: 'doc_understanding_jobs',
      buildNodes: buildPipelineTemplate,
      buildConfig: expectedPipelineConfig,
      assertSafe: assertSafePipelineWorkflow,
      loopNodeKey: 'du_pipe_loop',
      finalizeNodeKey: 'du_pipe_finalize',
    });

    return {
      operationWorkflowId,
      pipelineWorkflowId,
    };
  }, 120_000);
}
