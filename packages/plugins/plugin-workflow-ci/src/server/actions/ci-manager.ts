/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type { Model } from '@nocobase/database';
import type Application from '@nocobase/server';
import { JOB_STATUS } from '@nocobase/plugin-workflow';
import {
  AGENT_LOOP_PATTERNS_COLLECTION,
  CI_GATE_RUNS_COLLECTION,
  CI_MANAGER_ACL_SNIPPET,
  CI_PIPELINES_COLLECTION,
  GIT_REPOSITORIES_COLLECTION,
  PORTAINER_INSTANCES_COLLECTION,
  PORTAINER_PIPELINES_COLLECTION,
  SECRET_MASK,
  TEST_TENANTS_COLLECTION,
} from '../../shared/constants';
import type { CiGateRunRecord, CiPipelineRecord } from '../../shared/types';
import type { CiGateWorkflowService } from '../services/CiGateWorkflowService';
import {
  matchesBranchPattern,
  parseGitWebhookPayload,
  verifyConstantTimeSecret,
  verifyGitHubHmacSignature,
} from '../services/GitFeedbackService';

export function isCiAdminContext(app: Application, ctx: Context): boolean {
  const roles = Array.isArray(ctx.state?.currentRoles) ? (ctx.state.currentRoles as string[]) : [];
  if (roles.includes('root') || roles.includes('admin')) {
    return true;
  }
  const acl = app.acl as unknown as {
    can?: (opts: { role: string; resource: string; action: string }) => unknown;
  };
  if (typeof acl?.can === 'function') {
    for (const role of roles) {
      if (acl.can({ role, resource: CI_PIPELINES_COLLECTION, action: 'update' })) {
        return true;
      }
    }
  }
  return false;
}

function hasCollectionSafe(app: Application, name: string): boolean {
  try {
    return Boolean(app.db.getCollection(name));
  } catch {
    return false;
  }
}

export function maskPipelineSecrets(pipeline: CiPipelineRecord): CiPipelineRecord {
  return {
    ...pipeline,
    webhookSecret: pipeline.webhookSecret ? SECRET_MASK : null,
  };
}

export function createCiManagerResourceActions(app: Application, getService: () => CiGateWorkflowService) {
  return {
    async listMeta(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      // Lists users, repositories and deploy targets for the pipeline settings form.
      if (!isCiAdminContext(app, ctx)) {
        ctx.throw(403, 'CI Quality Gate admin permission is required');
      }

      const tenants = hasCollectionSafe(app, TEST_TENANTS_COLLECTION)
        ? ((await app.db.getRepository(TEST_TENANTS_COLLECTION).find({ limit: 100, sort: ['id'] })) as Model[]).map(
            (m) => ({
              id: Number(m.get('id')),
              key: String(m.get('key') || ''),
              name: String(m.get('name') || m.get('key') || `#${String(m.get('id'))}`),
            }),
          )
        : [];

      const gitRepos = hasCollectionSafe(app, GIT_REPOSITORIES_COLLECTION)
        ? ((await app.db.getRepository(GIT_REPOSITORIES_COLLECTION).find({ limit: 100, sort: ['id'] })) as Model[]).map(
            (m) => ({
              id: Number(m.get('id')),
              name: String(m.get('name') || m.get('repoUrl') || `#${String(m.get('id'))}`),
            }),
          )
        : [];

      const portainerInstances = hasCollectionSafe(app, PORTAINER_INSTANCES_COLLECTION)
        ? (
            (await app.db.getRepository(PORTAINER_INSTANCES_COLLECTION).find({ limit: 50, sort: ['id'] })) as Model[]
          ).map((m) => ({
            id: Number(m.get('id')),
            name: String(m.get('name') || `#${String(m.get('id'))}`),
          }))
        : [];

      const portainerPipelines = hasCollectionSafe(app, PORTAINER_PIPELINES_COLLECTION)
        ? (
            (await app.db.getRepository(PORTAINER_PIPELINES_COLLECTION).find({ limit: 100, sort: ['id'] })) as Model[]
          ).map((m) => ({
            id: Number(m.get('id')),
            name: String(m.get('name') || `#${String(m.get('id'))}`),
            deployEnabled: Boolean(m.get('deployEnabled')),
          }))
        : [];

      const agentLoopPatterns = hasCollectionSafe(app, AGENT_LOOP_PATTERNS_COLLECTION)
        ? (
            (await app.db.getRepository(AGENT_LOOP_PATTERNS_COLLECTION).find({ limit: 100, sort: ['id'] })) as Model[]
          ).map((m) => ({
            id: Number(m.get('id')),
            key: String(m.get('key') || ''),
            name: String(m.get('name') || m.get('title') || m.get('key') || `#${String(m.get('id'))}`),
          }))
        : [];

      const users = hasCollectionSafe(app, 'users')
        ? ((await app.db.getRepository('users').find({ limit: 200, sort: ['id'] })) as Model[]).map((m) => ({
            id: Number(m.get('id')),
            username: String(m.get('username') || ''),
            nickname: String(m.get('nickname') || m.get('username') || `#${String(m.get('id'))}`),
          }))
        : [];

      ctx.body = {
        clusterRunnerAvailable: getService().containerService.clusterRunnerAvailable,
        tenants,
        gitRepos,
        portainerInstances,
        portainerPipelines,
        agentLoopPatterns,
        users,
      };
      await next();
    },

    async listGateRuns(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      const params = ctx.action.params || {};
      const filter: Record<string, unknown> = {};
      for (const name of ['pipelineId', 'gateRunId', 'testRunId', 'tenantId']) {
        if (params[name] == null) continue;
        const id = Number(params[name]);
        if (!Number.isSafeInteger(id) || id <= 0) ctx.throw(400, `Invalid ${name}`);
        filter[name === 'gateRunId' ? 'id' : name] = id;
      }
      const userId = Number(ctx.state.currentUser.id);
      const isAdmin = isCiAdminContext(app, ctx);
      const pipelines = await app.db.getRepository(CI_PIPELINES_COLLECTION).find({
        filter: filter.pipelineId ? { id: Number(filter.pipelineId) } : {},
        fields: [
          'id',
          'gateApproverIds',
          'deployStackId',
          'deployEndpointId',
          'deployInstanceId',
          'portainerInstanceId',
        ],
      });
      const byId = new Map<number, Model>();
      for (const pipeline of pipelines) byId.set(Number(pipeline.get('id')), pipeline);
      const eligible = new Set<number>();
      for (const [id, pipeline] of byId) {
        const ids = pipeline.get('gateApproverIds');
        const approvers = Array.isArray(ids) ? ids.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
        if (approvers.length ? approvers.includes(userId) : isAdmin) eligible.add(id);
      }
      // Gate rows carry deploy targets, logs and errors: a non-admin only sees pipelines they approve.
      const visibleFilter = isAdmin ? filter : { ...filter, pipelineId: { $in: [...eligible] } };
      // Apply the same assignment rule as approveDiffAndPromote before count and pagination.
      const pendingFilter = {
        ...filter,
        state: 'waiting_approval',
        approvalState: 'pending',
        pipelineId: { $in: [...eligible] },
      };
      const mine = String(params.mine) === 'true';
      const paged = params.page != null || params.pageSize != null;
      const page = Number(params.page ?? 1);
      const limit = Math.min(100, Math.max(1, Number(params.pageSize ?? params.limit ?? 25)));
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(page * limit)) {
        ctx.throw(400, 'Invalid page or page size');
      }
      const repo = app.db.getRepository(CI_GATE_RUNS_COLLECTION);
      const options = {
        filter: mine ? pendingFilter : visibleFilter,
        sort: ['-id'],
        offset: (page - 1) * limit,
        limit,
      };
      // An empty $in is not a safe "match nothing", so skip the query.
      const [rows, total] =
        (mine || !isAdmin) && !eligible.size
          ? [[], 0]
          : paged
            ? await repo.findAndCount(options)
            : [await repo.find(options), 0];
      const runs = (rows as Model[]).map((r) => r.toJSON() as CiGateRunRecord);
      for (const run of runs) {
        run.canApprove =
          run.state === 'waiting_approval' && run.approvalState === 'pending' && eligible.has(Number(run.pipelineId));
        run.canRerun =
          isAdmin &&
          run.eventType === 'pre_deploy_gate' &&
          run.state === 'failed' &&
          run.deployOutcome === 'blocked' &&
          run.verdictReasonCode === 'FLAKY_RECOVERED' &&
          !!run.buildRunId &&
          !run.promotionStartedAt;
        if (filter.id && run.canApprove) {
          run.reviewCurrent = await getService().isReviewCurrent(run);
          const pipeline = byId.get(Number(run.pipelineId));
          if (pipeline && run.eventType === 'pre_deploy_gate') {
            run.reviewTarget = {
              stackId: Number(pipeline.get('deployStackId')) || null,
              endpointId: Number(pipeline.get('deployEndpointId')) || null,
              instanceId: Number(pipeline.get('deployInstanceId') ?? pipeline.get('portainerInstanceId')) || null,
            };
          }
        }
      }
      const pending = runs.filter((r) => r.canApprove && r.pendingJobId).map((r) => r.pendingJobId);
      if (pending.length && hasCollectionSafe(app, 'workflowManualTasks')) {
        const tasks = await app.db.getRepository('workflowManualTasks').find({
          filter: { jobId: { $in: pending }, userId, status: JOB_STATUS.PENDING },
        });
        const taskIds = new Map<number, number>();
        for (const task of tasks) taskIds.set(Number(task.get('jobId')), Number(task.get('id')));
        for (const run of runs) run.manualTaskId = taskIds.get(Number(run.pendingJobId)) ?? null;
      }
      // Consumers without explicit pagination still receive the original array.
      ctx.body = paged
        ? {
            items: runs,
            total,
            pendingCount: mine ? total : eligible.size ? await repo.count({ filter: pendingFilter }) : 0,
          }
        : runs;
      await next();
    },

    async triggerGate(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      const values = (ctx.action.params?.values || ctx.action.params || {}) as {
        pipelineId?: number;
        pipelineKey?: string;
        branch?: string;
        targetBranch?: string;
        commitSha?: string;
        baseSha?: string;
        commitMessage?: string;
        mrIid?: number;
      };

      const pipeRepo = app.db.getRepository(CI_PIPELINES_COLLECTION);
      const pModel = values.pipelineId
        ? ((await pipeRepo.findOne({ filterByTk: Number(values.pipelineId) })) as Model | null)
        : values.pipelineKey
          ? ((await pipeRepo.findOne({ filter: { key: String(values.pipelineKey).trim() } })) as Model | null)
          : null;

      if (!pModel) {
        ctx.throw(404, 'CI Pipeline not found');
      }
      const pipeline = pModel.toJSON() as CiPipelineRecord;

      if (!isCiAdminContext(app, ctx)) ctx.throw(403, 'CI management permission required');
      if (!pipeline.enabled) ctx.throw(409, 'CI pipeline is disabled');
      const branch = values.branch?.trim() || pipeline.protectedBranches?.[0] || 'main';
      let sha = values.commitSha?.trim();
      if (!sha && pipeline.gitRepositoryId) {
        const head = await getService().gitFeedbackService.verifyBranchHeadSha({
          gitRepositoryId: pipeline.gitRepositoryId,
          branch,
          expectedSha: '',
        });
        sha = head.actualHeadSha;
        if (!sha) ctx.throw(409, 'Cannot resolve the selected Git branch head');
      }
      const created = await getService().enqueueGateRun({
        pipelineId: pipeline.id,
        eventType: 'manual',
        branch,
        targetBranch: values.targetBranch ?? null,
        commitSha: sha || `manual-${Date.now()}`,
        baseSha: values.baseSha ?? null,
        commitMessage: values.commitMessage ?? null,
        mrIid: values.mrIid ? Number(values.mrIid) : null,
      });

      ctx.body = created;
      await next();
    },

    async rerunReleaseBuild(ctx: Context, next: Next) {
      if (!isCiAdminContext(app, ctx)) ctx.throw(403, 'CI management permission required');
      const gateRunId = Number(ctx.action.params?.values?.gateRunId);
      if (!Number.isSafeInteger(gateRunId) || gateRunId <= 0) ctx.throw(400, 'Valid gateRunId required');
      ctx.body = await getService().rerunReleaseBuild(gateRunId);
      await next();
    },

    async approveDiffAndPromote(ctx: Context, next: Next) {
      const currentUserId = Number(ctx.state?.currentUser?.id || 0);
      if (!currentUserId) {
        ctx.throw(401, 'Authentication required');
      }
      const values = (ctx.action.params?.values || ctx.action.params || {}) as { gateRunId?: number };
      const gateRunId = Number(values.gateRunId);
      if (!Number.isFinite(gateRunId) || gateRunId <= 0) {
        ctx.throw(400, 'Valid gateRunId is required');
      }
      const approver = String(ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.username || currentUserId);
      try {
        ctx.body = await getService().approveDiffAndPromote(gateRunId, {
          userId: currentUserId,
          username: approver,
          isCiAdmin: isCiAdminContext(app, ctx),
        });
      } catch (error) {
        const status = (error as { status?: number })?.status;
        if (status && status >= 400 && status < 600) {
          ctx.throw(status, error instanceof Error ? error.message : String(error));
        }
        throw error;
      }
      await next();
    },

    async clearPromotionHalt(ctx: Context, next: Next) {
      if (!isCiAdminContext(app, ctx)) {
        ctx.throw(403, `Requires ${CI_MANAGER_ACL_SNIPPET} permission to clear promotion halt`);
      }
      const values = (ctx.action.params?.values || ctx.action.params || {}) as { pipelineId?: number };
      const pipelineId = Number(values.pipelineId);
      if (!Number.isFinite(pipelineId) || pipelineId <= 0) {
        ctx.throw(400, 'Valid pipelineId is required');
      }
      const actorName = String(
        ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.username || ctx.state?.currentUser?.id || 'admin',
      );
      ctx.body = maskPipelineSecrets(await getService().clearPromotionHalt(pipelineId, actorName));
      await next();
    },

    async triggerHotReloadSmoke(ctx: Context, next: Next) {
      if (!isCiAdminContext(app, ctx)) {
        ctx.throw(403, `Requires ${CI_MANAGER_ACL_SNIPPET} permission`);
      }
      const values = (ctx.action.params?.values || ctx.action.params || {}) as {
        pluginName?: string;
        commitSha?: string;
        operationId?: string;
      };
      ctx.body = await getService().triggerClusterHotReloadSmoke(values);
      await next();
    },

    async pollNow(ctx: Context, next: Next) {
      if (!isCiAdminContext(app, ctx)) {
        ctx.throw(403, `Requires ${CI_MANAGER_ACL_SNIPPET} permission`);
      }
      const triggered = await getService().pollDueMergeRequests();
      ctx.body = { triggered };
      await next();
    },

    async webhook(ctx: Context, next: Next) {
      const params = (ctx.action.params || {}) as {
        pipelineId?: number | string;
        pipelineKey?: string;
      };
      const rawPayload = ctx.request?.body ?? ctx.action.params?.values ?? {};

      const pipeRepo = app.db.getRepository(CI_PIPELINES_COLLECTION);
      const pModel = params.pipelineId
        ? ((await pipeRepo.findOne({ filter: { id: Number(params.pipelineId), enabled: true } })) as Model | null)
        : params.pipelineKey
          ? ((await pipeRepo.findOne({
              filter: { key: String(params.pipelineKey).trim(), enabled: true },
            })) as Model | null)
          : null;

      if (!pModel) {
        ctx.throw(404, 'Active CI Pipeline not found for webhook');
      }
      const pipeline = pModel.toJSON() as CiPipelineRecord;

      const service = getService();
      const expectedSecret = await service.gitFeedbackService.decryptSecret(pipeline.webhookSecret);
      if (!expectedSecret) {
        ctx.throw(401, 'Webhook secret is not configured on this CI pipeline');
      }

      const getHeader = (name: string): string | undefined =>
        typeof ctx.get === 'function' ? ctx.get(name) || undefined : undefined;

      const ghSignature = getHeader('x-hub-signature-256');
      const glToken = getHeader('x-gitlab-token') || getHeader('x-ci-webhook-token');

      let signatureValid = false;
      if (ghSignature) {
        const rawBodyText =
          typeof (ctx.request as { rawBody?: unknown } | undefined)?.rawBody === 'string'
            ? String((ctx.request as { rawBody?: string }).rawBody)
            : JSON.stringify(rawPayload);
        signatureValid = verifyGitHubHmacSignature(expectedSecret, rawBodyText, ghSignature);
      } else if (glToken) {
        signatureValid = verifyConstantTimeSecret(expectedSecret, glToken);
      }

      if (!signatureValid) {
        ctx.throw(401, 'Invalid webhook signature or secret token');
      }

      const parsed = parseGitWebhookPayload(
        {
          'x-github-event': getHeader('x-github-event'),
          'x-gitlab-event': getHeader('x-gitlab-event'),
        },
        rawPayload,
      );

      if (parsed.eventType === 'ignored') {
        ctx.body = { accepted: false, ignored: true, reason: parsed.reason || 'Event ignored' };
        await next();
        return;
      }

      if (parsed.eventType === 'push' && !pipeline.triggerOnPush) {
        ctx.body = { accepted: false, ignored: true, reason: 'triggerOnPush is disabled' };
        await next();
        return;
      }

      if (parsed.eventType === 'merge_request' && !pipeline.triggerOnMergeRequest) {
        ctx.body = { accepted: false, ignored: true, reason: 'triggerOnMergeRequest is disabled' };
        await next();
        return;
      }

      if (!matchesBranchPattern(parsed.branch, pipeline.branchPattern)) {
        ctx.body = {
          accepted: false,
          ignored: true,
          reason: `Branch "${parsed.branch}" does not match pattern "${pipeline.branchPattern || '*'}"`,
        };
        await next();
        return;
      }

      const gateRun = await service.enqueueGateRun({
        pipelineId: pipeline.id,
        eventType: parsed.eventType,
        branch: parsed.branch,
        targetBranch: parsed.targetBranch ?? null,
        commitSha: parsed.commitSha,
        baseSha: parsed.baseSha ?? null,
        commitMessage: parsed.commitMessage ?? null,
        mrIid: parsed.mrIid ?? null,
      });

      ctx.body = {
        accepted: true,
        gateRunId: gateRun.id,
        eventType: parsed.eventType,
        branch: parsed.branch,
        commitSha: parsed.commitSha,
        mrIid: parsed.mrIid ?? null,
      };
      await next();
    },
  };
}
