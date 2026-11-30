// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import { Plugin } from '@nocobase/server';
import WorkflowPlugin, { type ExecutionModel } from '@nocobase/plugin-workflow';
import { isRecord, reviewService, scopeAllowsRepository, type ID } from './contracts';
import { ReviewContextInstruction, ReviewPublishInstruction, ReviewResultInstruction } from './instructions';
import {
  activeWorkflowNeedsSync,
  backfillFlowWorkflowColumns,
  cleanupUnusedRevisions,
  getStatus,
  normalizeLegacyApprovalNodes,
  provision,
  restoreActiveBinding,
  supportsRuntime,
  type SetupInput,
} from './provision';
import { reconcileRequests } from './reconcile';
import {
  assertEligibleApprover,
  assignedReview,
  collectApprovalTaskStats,
  GIT_REVIEW_APPROVAL_TASK_TYPE,
  listApprovals,
  rewriteApprovalTaskStatsResponse,
} from './approvals';
import { guardReviewWorkflows } from './guards';
import { assertLLMJobsSettled, assertNoInFlightAI, assertSafeWorkflow, verifyManualDecision } from './safe-graph';
import type { PostMode } from './contracts';
import type { Transaction } from '@nocobase/database';
import { graphDatabaseGuards } from './graph-db-guard';
import { GitReviewLLMInstruction } from './llm-instruction';
import { guardReviewReads } from './read-guard';
import { executeReviewTest } from './manual-test';

import { allowedWorkflowGitReviewMethods } from '../common/review-request-collection';

const NAMESPACE = 'plugin-workflow-git-review';

function validId(value: unknown): value is ID {
  return (
    (typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  );
}

function setupInput(values: unknown, createRevision: boolean): SetupInput | null {
  if (!isRecord(values) || !validId(values.flowId)) return null;
  if (values.template != null && values.template !== 'quick' && values.template !== 'full') return null;
  if (values.approverIds != null && (!Array.isArray(values.approverIds) || !values.approverIds.every(validId)))
    return null;
  return {
    flowId: values.flowId,
    template: values.template === 'full' ? 'full' : values.template === 'quick' ? 'quick' : undefined,
    approverIds: values.approverIds as ID[] | undefined,
    createRevision,
  };
}

export default class PluginWorkflowGitReviewServer extends Plugin {
  private timer: NodeJS.Timeout | null = null;
  private reconciling = false;
  private graphGuards = graphDatabaseGuards(this.app);

  async assertSafeWorkflow(workflowId: ID, postMode: PostMode, transaction?: Transaction, repositoryId?: ID) {
    const target = await this.db.getRepository('workflows').findOne({ filterByTk: workflowId, transaction });
    if (!target) throw new Error('Review workflow was not found');
    const listeners = await this.db
      .getRepository('workflows')
      .find({ filter: { enabled: true, type: 'collection' }, transaction });
    for (const listener of listeners) {
      const collection = listener.config?.collection;
      if (collection !== 'gitReviewRequests' && collection !== 'main:gitReviewRequests') continue;
      const condition: unknown = listener.config?.condition;
      if (
        !isRecord(condition) ||
        Object.keys(condition).length !== 1 ||
        !isRecord(condition.workflowKey) ||
        Object.keys(condition.workflowKey).length !== 1 ||
        condition.workflowKey.$eq !== listener.key
      ) {
        throw new Error('An unsafe workflow listener can receive review requests');
      }
      if (listener.key !== target.key) continue;
      const marker: unknown = listener.options?.gitReview;
      if (!isRecord(marker) || !['manual', 'auto', 'disabled'].includes(String(marker.postMode))) {
        throw new Error('Review listener has no immutable policy');
      }
      const mode = marker.postMode as PostMode;
      await assertSafeWorkflow(this.app, listener.id, mode, true, transaction);
    }
    const nodes = await assertSafeWorkflow(this.app, workflowId, postMode, true, transaction);
    if (postMode === 'manual') {
      const approverIds: unknown = target.options?.gitReview?.approverIds;
      if ((typeof repositoryId !== 'string' && typeof repositoryId !== 'number') || !Array.isArray(approverIds)) {
        throw new Error('No configured approver can access this repository');
      }
      await assertEligibleApprover(this.app, approverIds as ID[], repositoryId, transaction);
    }
    return nodes;
  }

  async assertAISettled(requestId: ID, executionId: ID) {
    await assertLLMJobsSettled(this.app, requestId, executionId);
  }

  async assertNoInFlightAI(requestId: ID, executionId: ID) {
    await assertNoInFlightAI(this.app, requestId, executionId);
  }

  async assertManualRejection(workflowId: ID, executionId: ID, fingerprint: string) {
    await verifyManualDecision(this.app, workflowId, executionId, fingerprint, 'reject');
  }

  async assertManualApproval(workflowId: ID, executionId: ID, fingerprint: string) {
    await verifyManualDecision(this.app, workflowId, executionId, fingerprint, 'approve');
  }

  private async provisionExisting(restoreBindings = false) {
    if (!this.db.getCollection('gitReviewFlows') || !this.db.getCollection('workflows')) return;
    const gitManager = (this.app.pm.get('plugin-git-manager') || this.app.pm.get('git-manager')) as unknown as
      | { ensureReviewSchema?: () => Promise<void> }
      | undefined;
    if (gitManager?.ensureReviewSchema) await gitManager.ensureReviewSchema();
    await normalizeLegacyApprovalNodes(this.app);
    const flows = await this.db.getRepository('gitReviewFlows').find({ sort: ['id'] });
    for (const flow of flows) {
      try {
        if (!flow.workflowId) {
          await provision(this.app, { flowId: flow.id });
        } else {
          if (restoreBindings) await restoreActiveBinding(this.app, flow.id);
          await backfillFlowWorkflowColumns(this.app, flow);
          if (typeof flow.workflowKey === 'string' && flow.workflowKey) {
            await cleanupUnusedRevisions(this.app, flow.workflowKey, flow.workflowId);
          }
        }
      } catch (error) {
        this.log.warn('Unable to provision Git review workflow', { flowId: flow.id, error });
      }
    }
  }

  private async reconcile() {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const workflow = this.app.pm.get('workflow') as WorkflowPlugin | undefined;
      if (workflow && this.db.getCollection('gitReviewRequests')) await reconcileRequests(this.app, workflow);
    } finally {
      this.reconciling = false;
    }
  }

  private executionUpdated = async (
    execution: ExecutionModel,
    options: { transaction?: { afterCommit(fn: () => void): void } },
  ) => {
    if (typeof execution.status !== 'number' || execution.status === 0) return;
    const handle = async () => {
      const request = await this.db
        .getRepository('gitReviewRequests')
        .findOne({ filter: { executionId: execution.id } });
      if (request) await reviewService(this.app).onExecutionStatus(execution.id, execution.status);
    };
    if (options.transaction) {
      options.transaction.afterCommit(() => {
        handle().catch((error) => this.log.error('Git review execution status update failed', { error }));
      });
    } else {
      await handle();
    }
  };

  private flowDestroyed = async (
    flow: { workflowKey?: string },
    options: { transaction?: { afterCommit(fn: () => void): void } },
  ) => {
    const workflowKey = flow.workflowKey;
    if (!workflowKey) return;
    const disable = async () => {
      const flows = await this.db.getRepository('gitReviewFlows').count({ filter: { workflowKey } });
      if (flows) return;
      const revisions = await this.db.getRepository('workflows').find({ filter: { key: workflowKey, enabled: true } });
      for (const revision of revisions) await revision.update({ enabled: false });
      await cleanupUnusedRevisions(this.app, workflowKey, null, 0);
    };
    if (options.transaction) {
      options.transaction.afterCommit(() => {
        disable().catch((error) => this.log.error('Could not disable orphaned review workflows', { error }));
      });
    } else {
      await disable();
    }
  };

  private async setupAction(ctx: Context, next: Next, createRevision: boolean) {
    const input = setupInput(ctx.action.params.values, createRevision);
    if (!input) ctx.throw(400, ctx.t('Invalid setup parameters', { ns: NAMESPACE }));
    const flow = await this.db.getRepository('gitReviewFlows').findOne({ filterByTk: input.flowId });
    if (!flow || !this.canAccessFlow(ctx, flow.repositoryId, createRevision ? 'repair' : 'setup')) {
      ctx.throw(403, ctx.t('Permission denied', { ns: NAMESPACE }));
    }
    try {
      ctx.body = await provision(this.app, input, (repositoryId) => {
        if (!this.canAccessFlow(ctx, repositoryId, createRevision ? 'repair' : 'setup')) {
          ctx.throw(403, ctx.t('Permission denied', { ns: NAMESPACE }));
        }
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'status' in error && error.status === 403) throw error;
      this.log.warn('Git review setup failed', { error });
      ctx.throw(400, ctx.t('Could not set up the review workflow', { ns: NAMESPACE }));
    }
    await next();
  }

  private canAccessFlow(ctx: Context, repositoryId: unknown, action: 'status' | 'setup' | 'repair') {
    if (!ctx.state?.currentUser?.id || !Array.isArray(ctx.state.currentRoles)) return false;
    const gitAction = action === 'status' ? 'fileContent' : 'triggerReview';
    for (const role of ctx.state.currentRoles) {
      if (typeof role !== 'string') continue;
      const aclRole = this.app.acl.getRole(role);
      const permission = this.app.acl.can({ role, resource: 'workflowGitReview', action });
      const gitPermission = this.app.acl.can({ role, resource: 'gitManager', action: gitAction });
      if (!permission && (aclRole?.getResource('workflowGitReview') || !gitPermission)) continue;
      if (permission && !scopeAllowsRepository(permission.params?.filter, repositoryId)) continue;
      if (gitPermission || aclRole?.getResource('gitManager')) {
        if (gitPermission && scopeAllowsRepository(gitPermission.params?.filter, repositoryId)) return true;
        continue;
      }

      // A standalone Workflow Git Review grant remains usable. If the role has
      // configured repository permissions, those permissions still limit it.
      const repositoryPermission = this.app.acl.can({ role, resource: 'gitRepositories', action: 'list' });
      if (repositoryPermission || aclRole?.getResource('gitRepositories')) {
        if (repositoryPermission && scopeAllowsRepository(repositoryPermission.params?.filter, repositoryId))
          return true;
        continue;
      }
      return true;
    }
    return false;
  }

  private canUseGitPermission(ctx: Context, action: 'status' | 'setup' | 'repair') {
    if (!ctx.state?.currentUser?.id || !Array.isArray(ctx.state.currentRoles)) return false;
    const gitAction = action === 'status' ? 'fileContent' : 'triggerReview';
    return ctx.state.currentRoles.some((role) => {
      if (typeof role !== 'string') return false;
      const workflowResource = this.app.acl.getRole(role)?.getResource('workflowGitReview');
      const workflowPermission = this.app.acl.can({ role, resource: 'workflowGitReview', action });
      if (workflowResource && !workflowPermission) return false;
      return Boolean(this.app.acl.can({ role, resource: 'gitManager', action: gitAction }));
    });
  }

  async load() {
    const workflow = this.app.pm.get('workflow') as WorkflowPlugin | undefined;
    if (workflow?.registerInstruction) {
      workflow.registerInstruction('git-review-llm', new GitReviewLLMInstruction(workflow));
      workflow.registerInstruction('git-review-context', new ReviewContextInstruction(workflow));
      workflow.registerInstruction('git-review-result', new ReviewResultInstruction(workflow));
      workflow.registerInstruction('git-review-publish', new ReviewPublishInstruction(workflow));
    }
    if (workflow?.registerTaskStatsProvider) {
      workflow.registerTaskStatsProvider(GIT_REVIEW_APPROVAL_TASK_TYPE, {
        collectTaskStats: (options) => collectApprovalTaskStats(this.app, options),
      });
    }
    this.app.resourceManager.define({
      name: 'workflowGitReview',
      actions: {
        status: async (ctx, next) => {
          const flows = await this.db.getRepository('gitReviewFlows').find({ sort: ['id'] });
          const visibleFlows = flows.filter((flow) =>
            this.canAccessFlow(ctx as unknown as Context, flow.repositoryId, 'status'),
          );
          const repoIds = Array.from(
            new Set(
              visibleFlows
                .map((flow) => flow.repositoryId)
                .filter((id): id is ID => typeof id === 'string' || typeof id === 'number'),
            ),
          );
          const repositories =
            repoIds.length && this.db.getCollection('gitRepositories')
              ? await this.db.getRepository('gitRepositories').find({
                  filter: { id: { $in: repoIds } },
                  fields: ['id', 'name'],
                })
              : [];
          const repoNames = new Map(repositories.map((repo) => [String(repo.id), String(repo.name || repo.id)]));
          const results = [];
          for (const flow of visibleFlows) {
            const status = await getStatus(this.app, flow.id);
            const postMode: PostMode =
              flow.postMode === 'auto' || flow.postMode === 'disabled' ? flow.postMode : 'manual';
            const triggerMode =
              flow.triggerMode === 'onMergeRequestCreated' || flow.triggerMode === 'both' ? flow.triggerMode : 'manual';
            results.push({
              name: flow.name,
              repositoryId: flow.repositoryId ?? null,
              repositoryName: flow.repositoryId != null ? repoNames.get(String(flow.repositoryId)) ?? null : null,
              flowEnabled: flow.enabled !== false,
              triggerMode,
              postMode,
              aiEmployeeUsername: typeof flow.aiEmployeeUsername === 'string' ? flow.aiEmployeeUsername : null,
              llmService: typeof flow.llmService === 'string' ? flow.llmService : null,
              model: typeof flow.model === 'string' ? flow.model : null,
              ...status,
              canWrite: this.canAccessFlow(
                ctx as unknown as Context,
                flow.repositoryId,
                status.workflowId ? 'repair' : 'setup',
              ),
            });
          }
          ctx.body = { flows: results };
          await next();
        },
        setup: async (ctx, next) => this.setupAction(ctx as unknown as Context, next, false),
        repair: async (ctx, next) => this.setupAction(ctx as unknown as Context, next, true),
        approvals: async (ctx, next) => {
          const status = String(ctx.action?.params?.status ?? '');
          const workflowKey =
            typeof ctx.action?.params?.workflowKey === 'string' ? ctx.action.params.workflowKey : undefined;
          const allRows = await listApprovals(ctx as unknown as Context, { status, workflowKey });
          const page = Math.max(1, Number(ctx.action?.params?.page) || 1);
          const pageSize = Math.min(200, Math.max(1, Number(ctx.action?.params?.pageSize) || 20));
          const start = (page - 1) * pageSize;
          ctx.body = {
            rows: allRows.slice(start, start + pageSize),
            count: allRows.length,
            page,
            pageSize,
            totalPage: Math.ceil(allRows.length / pageSize),
          };
          await next();
        },
        approval: async (ctx, next) => {
          const id = ctx.action?.params.filterByTk;
          if (!validId(id)) ctx.throw(400, ctx.t('Invalid task', { ns: NAMESPACE }));
          const review = await assignedReview(ctx as unknown as Context, id, { includeCompleted: true });
          if (!review) ctx.throw(404, ctx.t('Review task is unavailable', { ns: NAMESPACE }));
          ctx.body = review;
          await next();
        },
      },
    });
    this.app.resourceManager.use((ctx, next) => rewriteApprovalTaskStatsResponse(ctx as unknown as Context, next));
    this.app.resourceManager.use((ctx, next) => guardReviewReads(ctx as unknown as Context, next));
    this.app.resourceManager.use((ctx, next) => guardReviewWorkflows(ctx as unknown as Context, next));
    this.app.resourceManager.use(async (ctx, next) => {
      if (ctx.action?.resourceName !== 'gitReviewFlows') {
        return next();
      }
      const actionName = ctx.action?.actionName;
      if (actionName === 'create') {
        await next();
        if (!supportsRuntime(this.app)) return;
        const target = Array.isArray(ctx.body) ? ctx.body[0] : ctx.body;
        const createdId =
          target && typeof target === 'object' && 'id' in target ? (target as { id?: unknown }).id : null;
        if (!validId(createdId)) return;
        const created = await this.db.getRepository('gitReviewFlows').findOne({ filterByTk: createdId });
        if (!created || created.enabled === false || created.workflowId || created.workflowKey) return;
        if (!this.canAccessFlow(ctx as unknown as Context, created.repositoryId, 'setup')) return;
        try {
          const status = await provision(this.app, { flowId: created.id as ID }, (repositoryId) => {
            if (!this.canAccessFlow(ctx as unknown as Context, repositoryId, 'setup')) {
              ctx.throw(403, ctx.t('Permission denied', { ns: NAMESPACE }));
            }
          });
          if (target && typeof target === 'object' && 'reload' in target && typeof target.reload === 'function') {
            await target.reload();
          }
          if (
            status.blockers.length > 0 &&
            target &&
            typeof target === 'object' &&
            'setDataValue' in target &&
            typeof target.setDataValue === 'function'
          ) {
            target.setDataValue('workflowBlockers', status.blockers);
          }
        } catch (error) {
          this.log.warn('Unable to auto-provision Git review workflow after flow create', {
            flowId: created.id,
            error,
          });
        }
        return;
      }
      if (actionName !== 'update') {
        return next();
      }
      const rawFilterByTk = ctx.action.params?.filterByTk;
      const before = validId(rawFilterByTk)
        ? await this.db.getRepository('gitReviewFlows').findOne({ filterByTk: rawFilterByTk })
        : null;
      const beforeJson = before ? (before.toJSON() as Record<string, unknown>) : null;
      await next();
      if (!beforeJson || !validId(rawFilterByTk) || !supportsRuntime(this.app)) return;
      const after = await this.db.getRepository('gitReviewFlows').findOne({ filterByTk: rawFilterByTk });
      if (!after) return;
      const hasBoundWorkflow = Boolean(after.workflowId || after.workflowKey);
      const accessAction = after.workflowId ? 'repair' : 'setup';
      if (!this.canAccessFlow(ctx as unknown as Context, after.repositoryId, accessAction)) {
        return;
      }
      const afterJson = after.toJSON() as Record<string, unknown>;
      if (afterJson.enabled === false) return;
      const normalizeApprovers = (raw: unknown) =>
        Array.isArray(raw) ? raw.filter(validId).map((item) => String(item).trim()) : [];
      const bindingFieldsChanged =
        String(beforeJson.aiEmployeeUsername ?? '').trim() !== String(afterJson.aiEmployeeUsername ?? '').trim() ||
        String(beforeJson.llmService ?? '').trim() !== String(afterJson.llmService ?? '').trim() ||
        String(beforeJson.model ?? '').trim() !== String(afterJson.model ?? '').trim() ||
        String(beforeJson.postMode ?? 'manual') !== String(afterJson.postMode ?? 'manual') ||
        String(beforeJson.template ?? '') !== String(afterJson.template ?? '') ||
        JSON.stringify(normalizeApprovers(beforeJson.approverIds)) !==
          JSON.stringify(normalizeApprovers(afterJson.approverIds));
      const reEnabled = beforeJson.enabled === false && afterJson.enabled !== false;
      const shouldSync = !hasBoundWorkflow
        ? true
        : (bindingFieldsChanged || reEnabled) && (await activeWorkflowNeedsSync(this.app, after.id as ID));
      if (!shouldSync) return;
      try {
        const status = await provision(
          this.app,
          { flowId: after.id as ID, createRevision: hasBoundWorkflow },
          (repositoryId) => {
            if (!this.canAccessFlow(ctx as unknown as Context, repositoryId, accessAction)) {
              ctx.throw(403, ctx.t('Permission denied', { ns: NAMESPACE }));
            }
          },
        );
        const target = Array.isArray(ctx.body) ? ctx.body[0] : ctx.body;
        if (target && typeof target === 'object' && 'reload' in target && typeof target.reload === 'function') {
          await target.reload();
        }
        if (
          status.blockers.length > 0 &&
          target &&
          typeof target === 'object' &&
          'setDataValue' in target &&
          typeof target.setDataValue === 'function'
        ) {
          target.setDataValue('workflowBlockers', status.blockers);
        }
      } catch (error) {
        this.log.warn('Unable to sync Git review workflow after flow update', { flowId: after.id, error });
      }
    });
    this.app.resourceManager.registerPreActionHandler('workflows:execute', (ctx, next) =>
      executeReviewTest(ctx as unknown as Context, next, (repoId) =>
        this.canAccessFlow(ctx as unknown as Context, repoId, 'repair'),
      ),
    );
    this.app.resourceManager.use(async (ctx, next) => {
      if (ctx.action?.resourceName === 'workflowGitReview') {
        const allowed = allowedWorkflowGitReviewMethods(ctx.action.actionName);
        if (!allowed.includes(ctx.method.toUpperCase())) {
          ctx.set('Allow', allowed.join(', '));
          ctx.throw(405, ctx.t('Method not allowed', { ns: NAMESPACE }));
        }
      }
      await next();
    });
    this.app.acl.registerSnippet({
      name: `pm.${this.name}.manage`,
      actions: ['workflowGitReview:status', 'workflowGitReview:setup', 'workflowGitReview:repair'],
    });
    for (const action of ['status', 'setup', 'repair'] as const) {
      this.app.acl.allow('workflowGitReview', action, (ctx: Context) => this.canUseGitPermission(ctx, action));
    }
    this.app.acl.allow('workflowGitReview', ['approvals', 'approval'], 'loggedIn');
    this.db.on('executions.afterUpdate', this.executionUpdated);
    this.db.on('gitReviewFlows.afterDestroy', this.flowDestroyed);
    this.db.on('workflows.beforeCreate', this.graphGuards.beforeWorkflowCreate);
    this.db.on('workflows.beforeUpdate', this.graphGuards.beforeWorkflowUpdate);
    this.db.on('flow_nodes.beforeCreate', this.graphGuards.beforeNodeMutation);
    this.db.on('flow_nodes.beforeUpdate', this.graphGuards.beforeNodeMutation);
    this.db.on('flow_nodes.beforeDestroy', this.graphGuards.beforeNodeMutation);
    this.app.on('afterStart', async () => {
      await this.provisionExisting().catch((error) => this.log.error('Git review provisioning failed', { error }));
      await this.reconcile().catch((error) => this.log.error('Git review reconciliation failed', { error }));
      if (!this.timer) {
        this.timer = setInterval(() => {
          this.reconcile().catch((error) => this.log.error('Git review reconciliation failed', { error }));
        }, 30_000);
      }
    });
    this.app.on('beforeStop', () => this.stop());
    this.app.on('beforeDestroy', () => this.stop());
  }

  private stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.db.off('executions.afterUpdate', this.executionUpdated);
    this.db.off('gitReviewFlows.afterDestroy', this.flowDestroyed);
    this.db.off('workflows.beforeCreate', this.graphGuards.beforeWorkflowCreate);
    this.db.off('workflows.beforeUpdate', this.graphGuards.beforeWorkflowUpdate);
    this.db.off('flow_nodes.beforeCreate', this.graphGuards.beforeNodeMutation);
    this.db.off('flow_nodes.beforeUpdate', this.graphGuards.beforeNodeMutation);
    this.db.off('flow_nodes.beforeDestroy', this.graphGuards.beforeNodeMutation);
  }

  async install() {
    await this.provisionExisting();
  }

  async upgrade() {
    await this.provisionExisting(true);
  }

  async afterEnable() {
    await this.provisionExisting();
  }
}
