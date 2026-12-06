// SPDX-License-Identifier: Apache-2.0

import type { Application } from '@nocobase/server';
import type { WorkflowModel } from '@nocobase/plugin-workflow';
import { isRecord, type ID, type PostMode } from './contracts';
import { buildTemplate, type TemplateBindings, type TemplateName } from './templates';
import { assertSafeWorkflow } from './safe-graph';
import { assertEligibleApprover } from './approvals';

export type SetupInput = { flowId: ID; template?: TemplateName; approverIds?: ID[]; createRevision?: boolean };
type ModelRef = { llmService: string; model: string };
type AIPlugin = {
  aiEmployeesManager: { resolveModel(employee: unknown, model?: ModelRef | null): Promise<ModelRef> };
  aiManager: { llmProviders: { get(name: string): unknown } };
};

export type SetupStatus = {
  flowId: ID;
  workflowId: ID | null;
  draftWorkflowId?: ID;
  workflowKey: string | null;
  enabled: boolean;
  blockers: string[];
  template: TemplateName;
  approverIds: ID[];
};

const TIMEOUT_MS = 24 * 60 * 60 * 1000;
const MAX_UNUSED_REVISIONS = 1;

function validPositiveId(value: unknown): value is ID {
  return (
    (typeof value === 'string' && /^\d+$/.test(value.trim())) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  );
}

function flowTemplate(flow: Record<string, unknown>): TemplateName | undefined {
  return flow.template === 'full' ? 'full' : flow.template === 'quick' ? 'quick' : undefined;
}

function flowApprovers(flow: Record<string, unknown>): ID[] | undefined {
  if (!Array.isArray(flow.approverIds)) return undefined;
  const ids = flow.approverIds.filter(validPositiveId).map((item) => (typeof item === 'string' ? item.trim() : item));
  return ids.length > 0 ? ids : undefined;
}

export async function syncFlowWorkflowColumns(app: Application, flowId: ID, template: TemplateName, approverIds: ID[]) {
  const collection = app.db.getCollection('gitReviewFlows');
  if (!collection || (!collection.hasField('template') && !collection.hasField('approverIds'))) return;
  try {
    const columns = await app.db.sequelize.getQueryInterface().describeTable(collection.getTableNameWithSchema());
    const values: Record<string, unknown> = {};
    if (Object.prototype.hasOwnProperty.call(columns, 'template')) values.template = template;
    if (Object.prototype.hasOwnProperty.call(columns, 'approverIds')) values.approverIds = approverIds;
    if (Object.keys(values).length > 0) {
      await collection.model.update(values, { where: { id: flowId }, hooks: false });
    }
  } catch (_error) {
    // Old or mid-migration schemas can omit optional metadata columns safely.
  }
}

export async function backfillFlowWorkflowColumns(
  app: Application,
  flow: { id: ID; template?: unknown; approverIds?: unknown; workflowId?: unknown; workflowKey?: unknown },
) {
  if (!flow.workflowId && !flow.workflowKey) return;
  if (flow.template != null && flow.approverIds != null) return;
  const { saved } = await savedWorkflowInfo(app, flow);
  const template: TemplateName =
    flow.template === 'full' || (flow.template == null && saved.template === 'full') ? 'full' : 'quick';
  const approverIds = Array.isArray(flow.approverIds)
    ? flow.approverIds.filter(validPositiveId)
    : Array.isArray(saved.approverIds)
      ? saved.approverIds.filter(validPositiveId)
      : [];
  await syncFlowWorkflowColumns(app, flow.id, template, approverIds);
}

export async function cleanupUnusedRevisions(
  app: Application,
  workflowKey: string,
  activeWorkflowId?: ID | null,
  maxUnusedRevisions = MAX_UNUSED_REVISIONS,
) {
  if (!workflowKey || !app.db.getCollection('workflows')) return;
  await app.db.sequelize.transaction(async (transaction) => {
    const WorkflowModelRef = app.db.getCollection('workflows').model;
    const revisions = (await app.db.getRepository('workflows').find({
      filter: { key: workflowKey },
      sort: ['-id'],
      transaction,
    })) as WorkflowModel[];
    if (maxUnusedRevisions > 0 && revisions.length <= 1 + maxUnusedRevisions) return;
    const latestId = revisions[0]?.id;
    let unusedKept = 0;
    for (const rev of revisions) {
      if (rev.enabled || rev.current || (activeWorkflowId != null && String(rev.id) === String(activeWorkflowId))) {
        continue;
      }
      const marker = optionsFor(rev).gitReview;
      if (maxUnusedRevisions > 0 && rev.id === latestId && isRecord(marker) && marker.draft === true) continue;
      if (!isRecord(marker)) continue;
      const executedCount = Number((rev as unknown as { executed?: unknown }).executed ?? 0);
      if (executedCount > 0) continue;
      const executions = app.db.getCollection('executions')
        ? await app.db.getRepository('executions').count({ filter: { workflowId: rev.id }, transaction })
        : 0;
      if (executions > 0) continue;
      const requests = app.db.getCollection('gitReviewRequests')
        ? await app.db.getRepository('gitReviewRequests').count({ filter: { workflowId: rev.id }, transaction })
        : 0;
      if (requests > 0) continue;
      if (unusedKept < maxUnusedRevisions) {
        unusedKept += 1;
        continue;
      }
      if (app.db.getCollection('flow_nodes')) {
        await app.db
          .getCollection('flow_nodes')
          .model.destroy({ where: { workflowId: rev.id }, transaction, hooks: false });
      }
      if (app.db.getCollection('workflowVersionStats')) {
        await app.db
          .getCollection('workflowVersionStats')
          .model.destroy({ where: { id: rev.id }, transaction, hooks: false });
      }
      if (app.db.getCollection('workflowTasks')) {
        await app.db
          .getCollection('workflowTasks')
          .model.destroy({ where: { workflowId: rev.id }, transaction, hooks: false });
      }
      await WorkflowModelRef.destroy({ where: { id: rev.id, enabled: false }, transaction, hooks: false });
    }
    if (maxUnusedRevisions === 0 && app.db.getCollection('workflowStats')) {
      const remaining = await app.db.getRepository('workflows').count({ filter: { key: workflowKey }, transaction });
      if (remaining === 0) {
        await app.db
          .getCollection('workflowStats')
          .model.destroy({ where: { key: workflowKey }, transaction, hooks: false });
      }
    }
  });
}

export function supportsRuntime(app: Application): boolean {
  const workflow = app.pm.get('workflow') as unknown as
    | {
        registerInstruction?: unknown;
        resume?: unknown;
        start?: unknown;
        execute?: unknown;
        timeoutManager?: unknown;
        instructions?: { get(key: string): unknown };
        triggers?: { get(key: string): unknown };
      }
    | undefined;
  const ai = app.pm.get('ai') as unknown as AIPlugin | undefined;
  const git = (app.pm.get('plugin-git-manager') || app.pm.get('git-manager')) as unknown as
    | { reviewService?: { claim?: unknown; prepareContext?: unknown; publish?: unknown } }
    | undefined;
  return Boolean(
    workflow &&
      typeof workflow.registerInstruction === 'function' &&
      typeof workflow.resume === 'function' &&
      typeof workflow.start === 'function' &&
      typeof workflow.execute === 'function' &&
      workflow.timeoutManager &&
      workflow.instructions?.get('git-review-llm') &&
      workflow.instructions?.get('manual') &&
      workflow.instructions?.get('git-review-context') &&
      workflow.instructions?.get('git-review-result') &&
      workflow.instructions?.get('git-review-publish') &&
      workflow.triggers?.get('collection') &&
      typeof ai?.aiEmployeesManager?.resolveModel === 'function' &&
      typeof git?.reviewService?.claim === 'function' &&
      typeof git.reviewService.prepareContext === 'function' &&
      typeof git.reviewService.publish === 'function' &&
      app.db.getCollection('workflowManualTasks') &&
      app.db.getCollection('gitReviewRequests'),
  );
}

async function bindingsFor(app: Application, flow: Record<string, unknown>, input: SetupInput) {
  const blockers: string[] = [];
  if (!supportsRuntime(app)) {
    const postMode: PostMode = flow.postMode === 'auto' || flow.postMode === 'disabled' ? flow.postMode : 'manual';
    return {
      blockers: ['unsupported_dependencies'],
      bindings: {
        template: input.template === 'full' ? 'full' : 'quick',
        username: '',
        persona: '',
        llmService: '',
        model: '',
        userId: null,
        approverIds: input.approverIds ?? [],
        postMode,
      } as TemplateBindings,
    };
  }
  const username = typeof flow.aiEmployeeUsername === 'string' ? flow.aiEmployeeUsername.trim() : '';
  const employee = username ? await app.db.getRepository('aiEmployees').findOne({ filter: { username } }) : null;
  if (!employee || employee.enabled === false) blockers.push('employee_missing');
  const persona =
    typeof employee?.about === 'string'
      ? employee.about
      : typeof employee?.defaultPrompt === 'string'
        ? employee.defaultPrompt
        : '';
  if (/\{\{[^{}]+\}\}/.test(persona)) blockers.push('employee_prompt_dynamic');
  const repositoryId = flow.repositoryId;
  const repository =
    (typeof repositoryId === 'string' && repositoryId) || typeof repositoryId === 'number'
      ? await app.db.getRepository('gitRepositories').findOne({ filterByTk: repositoryId })
      : (await app.db.getRepository('gitRepositories').find({ limit: 1 }))[0];
  if (!repository) blockers.push('repository_missing');
  const suppliedService = typeof flow.llmService === 'string' ? flow.llmService.trim() : '';
  const suppliedModel = typeof flow.model === 'string' ? flow.model.trim() : '';
  let resolved: ModelRef | null = null;
  if ((suppliedService && !suppliedModel) || (!suppliedService && suppliedModel)) blockers.push('model_incomplete');
  if (employee && !blockers.includes('model_incomplete')) {
    try {
      const ai = app.pm.get('ai') as unknown as AIPlugin;
      resolved =
        suppliedService && suppliedModel
          ? { llmService: suppliedService, model: suppliedModel }
          : await ai.aiEmployeesManager.resolveModel(employee, null);
      const service = await app.db.getRepository('llmServices').findOne({ filter: { name: resolved.llmService } });
      if (
        !resolved.model ||
        !service ||
        service.enabled === false ||
        !ai.aiManager.llmProviders.get(service.provider)
      ) {
        resolved = null;
      }
    } catch (_error) {
      resolved = null;
    }
  }
  if (!resolved) blockers.push('model_missing');
  const creator = (flow.createdById ?? flow.updatedById) as ID | undefined;
  const proposed = input.approverIds ?? (creator != null ? [creator] : []);
  const approverIds: ID[] = [];
  for (const id of proposed) {
    if ((typeof id !== 'string' && typeof id !== 'number') || approverIds.some((item) => String(item) === String(id))) {
      continue;
    }
    const user = await app.db.getRepository('users').findOne({ filterByTk: id });
    const roles = await app.db.getRepository('rolesUsers').find({ filter: { userId: id }, limit: 1 });
    if (user && roles.length) approverIds.push(user.id as ID);
  }
  const postMode: PostMode = flow.postMode === 'auto' || flow.postMode === 'disabled' ? flow.postMode : 'manual';
  if (postMode === 'manual' && (!approverIds.length || approverIds.length !== proposed.length)) {
    blockers.push('approver_missing');
  }
  if (
    postMode === 'manual' &&
    approverIds.length &&
    (typeof flow.repositoryId === 'string' || typeof flow.repositoryId === 'number')
  ) {
    try {
      await assertEligibleApprover(app, approverIds, flow.repositoryId);
    } catch (_error) {
      blockers.push('approver_unavailable');
    }
  }
  const userId = creator ?? approverIds[0] ?? null;
  if (userId == null || !(await app.db.getRepository('users').findOne({ filterByTk: userId }))) {
    blockers.push('execution_user_missing');
  }
  const bindings: TemplateBindings = {
    template: input.template === 'full' ? 'full' : 'quick',
    username,
    persona,
    llmService: resolved?.llmService ?? '',
    model: resolved?.model ?? '',
    userId,
    approverIds,
    postMode,
  };
  return { blockers, bindings };
}

function optionsFor(workflow: WorkflowModel | null): Record<string, unknown> {
  const options: unknown = workflow?.options;
  return isRecord(options) ? options : {};
}

async function savedWorkflowInfo(
  app: Application,
  flow: { workflowId?: unknown; workflowKey?: unknown },
): Promise<{
  active: WorkflowModel | null;
  draft: WorkflowModel | null;
  workflow: WorkflowModel | null;
  saved: Record<string, unknown>;
}> {
  const bound =
    typeof flow.workflowId === 'string' || typeof flow.workflowId === 'number'
      ? ((await app.db.getRepository('workflows').findOne({ filterByTk: flow.workflowId })) as WorkflowModel | null)
      : null;
  const revisions =
    typeof flow.workflowKey === 'string' && flow.workflowKey
      ? ((await app.db
          .getRepository('workflows')
          .find({ filter: { key: flow.workflowKey }, sort: ['-id'] })) as WorkflowModel[])
      : [];
  const active = revisions.find((item) => item.current && item.enabled) ?? null;
  const latest = revisions[0] ?? null;
  const workflow = active ?? latest ?? bound;
  const draft = latest?.options?.gitReview?.draft === true ? latest : null;
  const marker = optionsFor(draft ?? workflow).gitReview;
  return { active, draft, workflow, saved: isRecord(marker) ? marker : {} };
}

export async function activeWorkflowNeedsSync(app: Application, flowId: ID): Promise<boolean> {
  const flow = await app.db.getRepository('gitReviewFlows').findOne({ filterByTk: flowId });
  if (!flow || (!flow.workflowId && !flow.workflowKey)) return false;
  const { active, saved } = await savedWorkflowInfo(app, flow);
  if (!active) return true;
  const flowJson = flow.toJSON() as Record<string, unknown>;
  const savedTemplate: TemplateName | undefined =
    saved.template === 'full' ? 'full' : saved.template === 'quick' ? 'quick' : undefined;
  const savedApprovers =
    Array.isArray(saved.approverIds) && saved.approverIds.length > 0 ? (saved.approverIds as ID[]) : undefined;
  const input: SetupInput = {
    flowId,
    template: flowTemplate(flowJson) ?? savedTemplate ?? 'quick',
    approverIds: flowApprovers(flowJson) ?? savedApprovers,
  };
  const { bindings } = await bindingsFor(app, flowJson, input);
  const activeMarker = optionsFor(active).gitReview;
  const markerRecord = isRecord(activeMarker) ? activeMarker : {};
  if (markerRecord.postMode !== bindings.postMode) return true;
  if ((markerRecord.template === 'full' ? 'full' : 'quick') !== bindings.template) return true;
  const activeApprovers = Array.isArray(markerRecord.approverIds) ? markerRecord.approverIds.map(String) : [];
  if (JSON.stringify(activeApprovers) !== JSON.stringify(bindings.approverIds.map(String))) return true;
  if (typeof markerRecord.aiEmployeeUsername === 'string' && markerRecord.aiEmployeeUsername !== bindings.username) {
    return true;
  }
  const correctnessNode = await app.db
    .getRepository('flow_nodes')
    .findOne({ filter: { workflowId: active.id, key: 'gr_correctness' } });
  const config = isRecord(correctnessNode?.config) ? correctnessNode.config : {};
  if (String(config.llmService ?? '') !== bindings.llmService || String(config.model ?? '') !== bindings.model) {
    return true;
  }
  if (markerRecord.aiEmployeeUsername === undefined && Array.isArray(config.messages) && isRecord(config.messages[0])) {
    const expectedTemplate = buildTemplate(bindings).find((node) => node.key === 'gr_correctness');
    const expectedMessages = Array.isArray(expectedTemplate?.config.messages) ? expectedTemplate.config.messages : [];
    const expectedSystem =
      isRecord(expectedMessages[0]) && typeof expectedMessages[0].message === 'string'
        ? expectedMessages[0].message
        : '';
    const suffixIndex = expectedSystem.indexOf('\n\nReview ', bindings.persona.length);
    const suffix = suffixIndex >= 0 ? expectedSystem.slice(suffixIndex) : '';
    const actualSystem = typeof config.messages[0].message === 'string' ? config.messages[0].message : '';
    if (suffix && actualSystem.endsWith(suffix) && actualSystem !== expectedSystem) {
      return true;
    }
  }
  return false;
}

// Legacy templates saved manual node assignees as a bare string, causing v1 AssigneesSelect to index character 0 ("{").
export async function normalizeLegacyApprovalNodes(app: Application) {
  const NodeModel = app.db.getCollection('flow_nodes')?.model;
  const WorkflowModel = app.db.getCollection('workflows')?.model;
  if (!NodeModel || !WorkflowModel) return;
  const legacyRef = '{{$jobsMapByNodeKey.gr_context.approverIds}}';
  const nodes = await NodeModel.findAll({ where: { key: 'gr_approval', type: 'manual' } });
  for (const node of nodes) {
    const config: unknown = node.get('config');
    if (!isRecord(config) || config.assignees !== legacyRef) continue;
    const workflow = await WorkflowModel.findByPk(node.get('workflowId') as ID);
    const options: unknown = workflow?.get('options');
    if (!isRecord(options) || !isRecord(options.gitReview)) continue;
    await NodeModel.update(
      { config: { ...config, assignees: [legacyRef] } },
      { where: { id: node.get('id') }, hooks: false },
    );
  }
}

// Older releases bound a blocked draft even when a frozen revision of the same flow was still current.
export async function restoreActiveBinding(app: Application, flowId: ID) {
  await app.db.sequelize.transaction(async (transaction) => {
    const flow = await app.db
      .getRepository('gitReviewFlows')
      .findOne({ filterByTk: flowId, transaction, lock: transaction.LOCK.UPDATE });
    if (!flow?.workflowId || !flow.workflowKey) return;
    const workflows = app.db.getRepository('workflows');
    const bound = await workflows.findOne({ filterByTk: flow.workflowId, transaction });
    if (bound?.key !== flow.workflowKey || bound.enabled || bound.options?.gitReview?.draft !== true) return;
    const current = await workflows.findOne({
      filter: { key: flow.workflowKey, enabled: true, current: true },
      transaction,
    });
    const marker = current?.options?.gitReview;
    if (current && marker?.frozen === true && marker.draft === false && String(marker.flowId) === String(flow.id)) {
      await assertSafeWorkflow(app, current.id, flow.postMode, true, transaction);
      await flow.update({ workflowId: current.id }, { transaction });
    }
  });
}

export async function getStatus(app: Application, flowId: ID): Promise<SetupStatus> {
  const flow = await app.db.getRepository('gitReviewFlows').findOne({ filterByTk: flowId });
  if (!flow) throw new Error('Review flow not found');
  const { draft, workflow, saved } = await savedWorkflowInfo(app, flow);
  const flowJson = flow.toJSON() as Record<string, unknown>;
  const savedTemplate: TemplateName | undefined =
    saved.template === 'full' ? 'full' : saved.template === 'quick' ? 'quick' : undefined;
  const savedApprovers =
    Array.isArray(saved.approverIds) && saved.approverIds.length > 0 ? (saved.approverIds as ID[]) : undefined;
  const input: SetupInput = {
    flowId,
    template: flowTemplate(flowJson) ?? savedTemplate ?? 'quick',
    approverIds: flowApprovers(flowJson) ?? savedApprovers,
  };
  const { blockers, bindings } = await bindingsFor(app, flowJson, input);
  if (!workflow) blockers.push('workflow_missing');
  if (workflow?.enabled && !blockers.includes('unsupported_dependencies')) {
    try {
      await assertSafeWorkflow(app, workflow.id, bindings.postMode);
    } catch (_error) {
      blockers.push('unsafe_graph');
    }
  }
  return {
    flowId,
    workflowId: workflow?.id ?? null,
    ...(draft && draft.id !== workflow?.id ? { draftWorkflowId: draft.id } : {}),
    workflowKey: workflow?.key ?? null,
    enabled: Boolean(workflow?.enabled),
    blockers,
    template: bindings.template,
    approverIds: bindings.approverIds,
  };
}

async function provisionLocked(
  app: Application,
  input: SetupInput,
  authorize?: (repositoryId: unknown) => void,
): Promise<SetupStatus> {
  const flows = app.db.getRepository('gitReviewFlows');
  const initial = await flows.findOne({ filterByTk: input.flowId });
  if (!initial) throw new Error('Review flow not found');
  authorize?.(initial.repositoryId);
  if (!input.createRevision && (initial.workflowId || initial.workflowKey)) {
    const existing = await getStatus(app, input.flowId);
    if (existing.workflowId) return existing;
  }
  const initialJson = initial.toJSON() as Record<string, unknown>;
  const { saved } = await savedWorkflowInfo(app, initial);
  const savedTemplate: TemplateName | undefined =
    saved.template === 'full' ? 'full' : saved.template === 'quick' ? 'quick' : undefined;
  const savedApprovers =
    Array.isArray(saved.approverIds) && saved.approverIds.length > 0 ? (saved.approverIds as ID[]) : undefined;
  const effectiveInput: SetupInput = {
    ...input,
    template: input.template ?? flowTemplate(initialJson) ?? savedTemplate ?? 'quick',
    approverIds: input.approverIds ?? flowApprovers(initialJson) ?? savedApprovers,
  };
  const { blockers, bindings } = await bindingsFor(app, initialJson, effectiveInput);
  if (blockers.includes('unsupported_dependencies')) return getStatus(app, input.flowId);

  const workflow = await app.db.sequelize.transaction(async (transaction) => {
    const flow = await flows.findOne({ filterByTk: input.flowId, transaction, lock: transaction.LOCK.UPDATE });
    if (!flow) throw new Error('Review flow not found');
    authorize?.(flow.repositoryId);
    if (flow.workflowId && !input.createRevision) {
      return (await app.db
        .getRepository('workflows')
        .findOne({ filterByTk: flow.workflowId, transaction })) as WorkflowModel;
    }
    const key = typeof flow.workflowKey === 'string' && flow.workflowKey ? flow.workflowKey : `git-review-${flow.id}`;
    const workflow = (await app.db.getRepository('workflows').create({
      values: {
        key,
        current: null,
        enabled: false,
        title: `Git review: ${String(flow.name || flow.id)} (${bindings.template})`,
        type: 'collection',
        sync: false,
        config: { collection: 'gitReviewRequests', mode: 1 },
        options: {
          timeout: TIMEOUT_MS,
          gitReview: {
            flowId: flow.id,
            template: bindings.template,
            mrEvidence: bindings.template === 'quick',
            approverIds: bindings.approverIds,
            postMode: bindings.postMode,
            aiEmployeeUsername: bindings.username,
            llmService: bindings.llmService,
            model: bindings.model,
            version: 2,
            draft: true,
            frozen: false,
          },
        },
      },
      transaction,
    })) as WorkflowModel;
    await workflow.update(
      { config: { collection: 'gitReviewRequests', mode: 1, condition: { workflowKey: { $eq: workflow.key } } } },
      { transaction },
    );
    let previous: Awaited<ReturnType<WorkflowModel['createNode']>> | null = null;
    for (const definition of buildTemplate(bindings)) {
      const next = await workflow.createNode({ ...definition, upstreamId: previous?.id ?? null }, { transaction });
      if (previous) await previous.update({ downstreamId: next.id }, { transaction });
      previous = next;
    }
    if (flow.workflowKey !== workflow.key) await flow.update({ workflowKey: workflow.key }, { transaction });
    return workflow;
  });

  if (!blockers.length && !workflow.enabled) {
    const currentFlow = await flows.findOne({ filterByTk: input.flowId });
    const checked = currentFlow ? await bindingsFor(app, currentFlow.toJSON(), effectiveInput) : null;
    if (
      currentFlow?.enabled !== false &&
      currentFlow?.workflowKey === workflow.key &&
      checked &&
      !checked.blockers.length &&
      JSON.stringify(checked.bindings) === JSON.stringify(bindings)
    ) {
      await assertSafeWorkflow(app, workflow.id, bindings.postMode, false);
      await app.db.sequelize.transaction(async (transaction) => {
        const current = await flows.findOne({ filterByTk: input.flowId, transaction, lock: transaction.LOCK.UPDATE });
        if (
          !current ||
          current.workflowKey !== workflow.key ||
          String(current.workflowId) !== String(initial.workflowId) ||
          current.enabled === false
        )
          return;
        authorize?.(current.repositoryId);
        const options = optionsFor(workflow);
        const marker = isRecord(options.gitReview) ? options.gitReview : {};
        await workflow.update(
          { enabled: true, options: { ...options, gitReview: { ...marker, draft: false, frozen: true } } },
          { transaction },
        );
      });
      await cleanupUnusedRevisions(app, workflow.key, workflow.id);
    }
  }
  await syncFlowWorkflowColumns(app, input.flowId, bindings.template, bindings.approverIds);
  return getStatus(app, input.flowId);
}

export async function provision(
  app: Application,
  input: SetupInput,
  authorize?: (repositoryId: unknown) => void,
): Promise<SetupStatus> {
  const lock = await app.lockManager.tryAcquire(`git-review-provision:${input.flowId}`, 60_000);
  return lock.runExclusive(() => provisionLocked(app, input, authorize), 120_000);
}
