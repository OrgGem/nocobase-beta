/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import type Application from '@nocobase/server';
import {
  DEFAULT_BUILD_TIMEOUT_MS,
  DEFAULT_IMAGE_KEEP_COUNT,
  DEFAULT_IMAGE_MAX_AGE_DAYS,
  DEFAULT_PROTECTED_IMAGE_TAGS,
  DEFAULT_TIMEOUT_MS,
  normalizeDeployCooldownBufferSec,
  PLUGIN_NAMESPACE,
  PORTAINER_GIT_PIPELINE_RUNS_COLLECTION,
  PORTAINER_GIT_PIPELINES_COLLECTION,
} from '../../shared/constants';
import type {
  BuildWaitMode,
  ID,
  PortainerContainerSummary,
  PortainerGitPipelineStageSummary,
  PortainerPipelineRunLogsResponse,
  PortainerStageLiveLogs,
} from '../../shared/types';
import { redactLogText, resolvePortainerInstance } from '../instructions/helpers';
import {
  canUserAccessGitRepository,
  fetchRemoteBranchHead,
  listAccessibleGitRepositories,
  listRemoteBranches,
  normalizeBranchName,
} from '../services/GitBranchWatcher';
import {
  clampPollIntervalSec,
  type GitPipelineService,
  serializePipelineRow,
  serializePipelineRunRow,
} from '../services/GitPipelineService';
import { assertPositiveInt, clampTimeoutMs, PortainerApiError } from '../services/PortainerClient';
import { clampImageKeepCount, clampImageMaxAgeDays } from '../services/PortainerImageService';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRequestValues(ctx: Context): Record<string, unknown> {
  const params = isPlainRecord(ctx.action?.params) ? ctx.action.params : {};
  const outerValues = isPlainRecord(params.values) ? params.values : {};
  const innerValues = isPlainRecord(outerValues.values) ? outerValues.values : {};
  return { ...params, ...outerValues, ...innerValues };
}

function optionalPositiveInt(raw: unknown, label: string): number | null {
  if (raw === null || typeof raw === 'undefined' || String(raw).trim() === '') {
    return null;
  }
  return assertPositiveInt(raw as ID, label);
}

function sendPipelineError(ctx: Context, error: unknown): never {
  if (error instanceof PortainerApiError) {
    const status =
      error.status ??
      (error.code === 'INVALID_URL' || error.code === 'INVALID_PARAM' || error.code === 'MISSING_API_KEY'
        ? 400
        : error.code === 'NOT_FOUND' || error.code === 'INSTANCE_NOT_FOUND' || error.code === 'BRANCH_NOT_FOUND'
          ? 404
          : error.code === 'RUN_IN_PROGRESS'
            ? 409
            : 502);
    ctx.throw(status, error.message);
  }
  throw error;
}

async function buildRepoLookupMap(app: Application): Promise<Map<string, { name: string; repoUrl: string }>> {
  const map = new Map<string, { name: string; repoUrl: string }>();
  if (!app.db.getCollection('gitRepositories')) {
    return map;
  }
  const rows = await app.db.getRepository('gitRepositories').find({
    fields: ['id', 'name', 'repoUrl'],
  });
  for (const row of rows) {
    map.set(String(row.get('id')), {
      name: String(row.get('name') ?? ''),
      repoUrl: String(row.get('repoUrl') ?? ''),
    });
  }
  return map;
}

export function createGitPipelineResourceActions(app: Application, getService: () => GitPipelineService) {
  return {
    async listGitRepositories(ctx: Context, next: Next) {
      try {
        ctx.body = await listAccessibleGitRepositories(app, ctx);
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async listGitBranches(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      const rawRepoId = input.gitRepositoryId ?? input.repositoryId;
      try {
        const repoId = assertPositiveInt(rawRepoId as ID, 'Git Repository ID');
        if (!(await canUserAccessGitRepository(ctx, repoId))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }
        ctx.body = await listRemoteBranches(app, repoId);
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async listPipelines(ctx: Context, next: Next) {
      try {
        const repoMap = await buildRepoLookupMap(app);
        const rows = await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).find({
          sort: ['-id'],
        });
        const items = [];
        for (const row of rows) {
          const gitRepoId = Number(row.get('gitRepositoryId'));
          if (await canUserAccessGitRepository(ctx, gitRepoId)) {
            items.push(serializePipelineRow(row, repoMap));
          }
        }
        ctx.body = items;
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async createPipeline(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      try {
        const name = String(input.name ?? '').trim();
        if (!name || name.length > 200) {
          ctx.throw(400, ctx.t('Pipeline name is required (max 200 characters)', { ns: PLUGIN_NAMESPACE }));
        }

        const gitRepositoryId = assertPositiveInt(input.gitRepositoryId as ID, 'Git Repository ID');
        if (!(await canUserAccessGitRepository(ctx, gitRepositoryId))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }

        const branch = normalizeBranchName(String(input.branch ?? ''));
        const buildStackId = assertPositiveInt(input.buildStackId as ID, 'Build Stack ID');
        const deployEnabled = Boolean(input.deployEnabled);
        const deployStackId = deployEnabled
          ? assertPositiveInt(input.deployStackId as ID, 'Runtime Deploy Stack ID')
          : optionalPositiveInt(input.deployStackId, 'Runtime Deploy Stack ID');

        const buildWaitMode: BuildWaitMode =
          input.buildWaitMode === 'container_exit_zero' ? 'container_exit_zero' : 'settlement';
        const imageTagEnvNameRaw =
          typeof input.imageTagEnvName === 'string' ? input.imageTagEnvName.trim() : 'IMAGE_TAG';
        if (imageTagEnvNameRaw && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(imageTagEnvNameRaw)) {
          ctx.throw(400, ctx.t('Image tag variable name must be a valid env identifier', { ns: PLUGIN_NAMESPACE }));
        }

        const head = await fetchRemoteBranchHead(app, gitRepositoryId, branch);
        const now = new Date();

        const created = await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).create({
          values: {
            name,
            enabled: input.enabled !== false,
            gitRepositoryId,
            branch,
            pollIntervalSec: clampPollIntervalSec(input.pollIntervalSec),
            lastKnownSha: head.sha,
            lastCheckedAt: now,
            lastCheckError: null,
            injectGitEnv: input.injectGitEnv !== false,
            imageTagEnvName: imageTagEnvNameRaw || null,
            imageTagTemplate: String(input.imageTagTemplate ?? '').trim() || '{{shortSha}}',
            buildInstanceId: optionalPositiveInt(input.buildInstanceId, 'Build Instance ID'),
            buildEndpointId: optionalPositiveInt(input.buildEndpointId, 'Build Endpoint ID'),
            buildStackId,
            buildStackName: String(input.buildStackName ?? '').trim() || null,
            buildGitReference: String(input.buildGitReference ?? '').trim() || null,
            buildRepullImage: input.buildRepullImage !== false,
            buildPrune: Boolean(input.buildPrune),
            buildWaitMode,
            buildEnvText: typeof input.buildEnvText === 'string' ? input.buildEnvText : null,
            buildTimeoutMs: clampTimeoutMs(
              Number(input.buildTimeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS),
              DEFAULT_BUILD_TIMEOUT_MS,
            ),
            deployEnabled,
            deployInstanceId: optionalPositiveInt(input.deployInstanceId, 'Deploy Instance ID'),
            deployEndpointId: optionalPositiveInt(input.deployEndpointId, 'Deploy Endpoint ID'),
            deployStackId,
            deployStackName: String(input.deployStackName ?? '').trim() || null,
            deployGitReference: String(input.deployGitReference ?? '').trim() || null,
            deployRepullImage: input.deployRepullImage !== false,
            deployPrune: Boolean(input.deployPrune),
            deployEnvText: typeof input.deployEnvText === 'string' ? input.deployEnvText : null,
            deployTimeoutMs: clampTimeoutMs(Number(input.deployTimeoutMs ?? DEFAULT_TIMEOUT_MS), DEFAULT_TIMEOUT_MS),
            deployWaitCooldown: input.deployWaitCooldown !== false,
            deployCooldownBufferSec: normalizeDeployCooldownBufferSec(input.deployCooldownBufferSec),
            imageRepoFilter: String(input.imageRepoFilter ?? '').trim() || null,
            imageCleanupEnabled: Boolean(input.imageCleanupEnabled),
            imageKeepCount: clampImageKeepCount(input.imageKeepCount, DEFAULT_IMAGE_KEEP_COUNT),
            imageMaxAgeDays: clampImageMaxAgeDays(input.imageMaxAgeDays, DEFAULT_IMAGE_MAX_AGE_DAYS),
            imageProtectedTags:
              typeof input.imageProtectedTags === 'string'
                ? input.imageProtectedTags.trim()
                : DEFAULT_PROTECTED_IMAGE_TAGS,
            imagePruneDangling: input.imagePruneDangling !== false,
            imagePruneBuildCache: Boolean(input.imagePruneBuildCache),
          },
        });

        const repoMap = await buildRepoLookupMap(app);
        ctx.body = serializePipelineRow(created, repoMap);
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async updatePipeline(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      const rawId = input.filterByTk ?? input.id;
      try {
        const id = assertPositiveInt(rawId as ID, 'Pipeline ID');
        const pipelinesRepo = app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION);
        const existing = await pipelinesRepo.findOne({ filterByTk: id });
        if (!existing) {
          ctx.throw(404, ctx.t('Git deploy pipeline was not found', { ns: PLUGIN_NAMESPACE }));
        }

        const currentRepoId = Number(existing.get('gitRepositoryId'));
        if (!(await canUserAccessGitRepository(ctx, currentRepoId))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }

        const nextRepoId =
          typeof input.gitRepositoryId !== 'undefined'
            ? assertPositiveInt(input.gitRepositoryId as ID, 'Git Repository ID')
            : currentRepoId;
        if (nextRepoId !== currentRepoId && !(await canUserAccessGitRepository(ctx, nextRepoId))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }

        const currentBranch = String(existing.get('branch') ?? 'main');
        const nextBranch =
          typeof input.branch !== 'undefined' ? normalizeBranchName(String(input.branch)) : currentBranch;

        const nextDeployEnabled =
          typeof input.deployEnabled !== 'undefined'
            ? Boolean(input.deployEnabled)
            : Boolean(existing.get('deployEnabled'));

        const nextDeployStackId =
          typeof input.deployStackId !== 'undefined'
            ? optionalPositiveInt(input.deployStackId, 'Runtime Deploy Stack ID')
            : existing.get('deployStackId') != null
              ? Number(existing.get('deployStackId'))
              : null;

        if (nextDeployEnabled && (!nextDeployStackId || nextDeployStackId <= 0)) {
          ctx.throw(
            400,
            ctx.t('Please select a runtime deploy stack when auto-deploy is enabled', { ns: PLUGIN_NAMESPACE }),
          );
        }

        const updates: Record<string, unknown> = {};
        if (typeof input.name !== 'undefined') {
          const name = String(input.name ?? '').trim();
          if (!name || name.length > 200) {
            ctx.throw(400, ctx.t('Pipeline name is required (max 200 characters)', { ns: PLUGIN_NAMESPACE }));
          }
          updates.name = name;
        }
        if (typeof input.enabled !== 'undefined') updates.enabled = Boolean(input.enabled);
        if (typeof input.pollIntervalSec !== 'undefined') {
          updates.pollIntervalSec = clampPollIntervalSec(input.pollIntervalSec);
        }
        if (typeof input.injectGitEnv !== 'undefined') updates.injectGitEnv = Boolean(input.injectGitEnv);
        if (typeof input.imageTagEnvName !== 'undefined') {
          const envName = String(input.imageTagEnvName ?? '').trim();
          if (envName && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)) {
            ctx.throw(400, ctx.t('Image tag variable name must be a valid env identifier', { ns: PLUGIN_NAMESPACE }));
          }
          updates.imageTagEnvName = envName || null;
        }
        if (typeof input.imageTagTemplate !== 'undefined') {
          updates.imageTagTemplate = String(input.imageTagTemplate ?? '').trim() || '{{shortSha}}';
        }
        if (typeof input.buildInstanceId !== 'undefined') {
          updates.buildInstanceId = optionalPositiveInt(input.buildInstanceId, 'Build Instance ID');
        }
        if (typeof input.buildEndpointId !== 'undefined') {
          updates.buildEndpointId = optionalPositiveInt(input.buildEndpointId, 'Build Endpoint ID');
        }
        if (typeof input.buildStackId !== 'undefined') {
          updates.buildStackId = assertPositiveInt(input.buildStackId as ID, 'Build Stack ID');
        }
        if (typeof input.buildStackName !== 'undefined') {
          updates.buildStackName = String(input.buildStackName ?? '').trim() || null;
        }
        if (typeof input.buildGitReference !== 'undefined') {
          updates.buildGitReference = String(input.buildGitReference ?? '').trim() || null;
        }
        if (typeof input.buildRepullImage !== 'undefined') updates.buildRepullImage = Boolean(input.buildRepullImage);
        if (typeof input.buildPrune !== 'undefined') updates.buildPrune = Boolean(input.buildPrune);
        if (typeof input.buildWaitMode !== 'undefined') {
          updates.buildWaitMode = input.buildWaitMode === 'container_exit_zero' ? 'container_exit_zero' : 'settlement';
        }
        if (typeof input.buildEnvText !== 'undefined') {
          updates.buildEnvText = typeof input.buildEnvText === 'string' ? input.buildEnvText : null;
        }
        if (typeof input.buildTimeoutMs !== 'undefined') {
          updates.buildTimeoutMs = clampTimeoutMs(Number(input.buildTimeoutMs), DEFAULT_BUILD_TIMEOUT_MS);
        }

        updates.deployEnabled = nextDeployEnabled;
        if (typeof input.deployInstanceId !== 'undefined') {
          updates.deployInstanceId = optionalPositiveInt(input.deployInstanceId, 'Deploy Instance ID');
        }
        if (typeof input.deployEndpointId !== 'undefined') {
          updates.deployEndpointId = optionalPositiveInt(input.deployEndpointId, 'Deploy Endpoint ID');
        }
        if (typeof input.deployStackId !== 'undefined') {
          updates.deployStackId = nextDeployStackId;
        }
        if (typeof input.deployStackName !== 'undefined') {
          updates.deployStackName = String(input.deployStackName ?? '').trim() || null;
        }
        if (typeof input.deployGitReference !== 'undefined') {
          updates.deployGitReference = String(input.deployGitReference ?? '').trim() || null;
        }
        if (typeof input.deployRepullImage !== 'undefined') {
          updates.deployRepullImage = Boolean(input.deployRepullImage);
        }
        if (typeof input.deployPrune !== 'undefined') updates.deployPrune = Boolean(input.deployPrune);
        if (typeof input.deployEnvText !== 'undefined') {
          updates.deployEnvText = typeof input.deployEnvText === 'string' ? input.deployEnvText : null;
        }
        if (typeof input.deployTimeoutMs !== 'undefined') {
          updates.deployTimeoutMs = clampTimeoutMs(Number(input.deployTimeoutMs), DEFAULT_TIMEOUT_MS);
        }
        if (typeof input.deployWaitCooldown !== 'undefined') {
          updates.deployWaitCooldown = input.deployWaitCooldown !== false;
        }
        if (typeof input.deployCooldownBufferSec !== 'undefined') {
          updates.deployCooldownBufferSec = normalizeDeployCooldownBufferSec(input.deployCooldownBufferSec);
        }
        if (typeof input.imageRepoFilter !== 'undefined') {
          updates.imageRepoFilter = String(input.imageRepoFilter ?? '').trim() || null;
        }
        if (typeof input.imageCleanupEnabled !== 'undefined') {
          updates.imageCleanupEnabled = Boolean(input.imageCleanupEnabled);
        }
        if (typeof input.imageKeepCount !== 'undefined') {
          updates.imageKeepCount = clampImageKeepCount(input.imageKeepCount, DEFAULT_IMAGE_KEEP_COUNT);
        }
        if (typeof input.imageMaxAgeDays !== 'undefined') {
          updates.imageMaxAgeDays = clampImageMaxAgeDays(input.imageMaxAgeDays, DEFAULT_IMAGE_MAX_AGE_DAYS);
        }
        if (typeof input.imageProtectedTags !== 'undefined') {
          updates.imageProtectedTags =
            typeof input.imageProtectedTags === 'string'
              ? input.imageProtectedTags.trim()
              : DEFAULT_PROTECTED_IMAGE_TAGS;
        }
        if (typeof input.imagePruneDangling !== 'undefined') {
          updates.imagePruneDangling = Boolean(input.imagePruneDangling);
        }
        if (typeof input.imagePruneBuildCache !== 'undefined') {
          updates.imagePruneBuildCache = Boolean(input.imagePruneBuildCache);
        }

        if (nextRepoId !== currentRepoId || nextBranch !== currentBranch) {
          const head = await fetchRemoteBranchHead(app, nextRepoId, nextBranch);
          updates.gitRepositoryId = nextRepoId;
          updates.branch = nextBranch;
          updates.lastKnownSha = head.sha;
          updates.lastCheckedAt = new Date();
          updates.lastCheckError = null;
        }

        await existing.update(updates);
        const repoMap = await buildRepoLookupMap(app);
        ctx.body = serializePipelineRow(existing, repoMap);
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async deletePipeline(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      const rawId = input.filterByTk ?? input.id;
      try {
        const id = assertPositiveInt(rawId as ID, 'Pipeline ID');
        const pipelinesRepo = app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION);
        const runsRepo = app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION);
        const existing = await pipelinesRepo.findOne({ filterByTk: id });
        if (!existing) {
          ctx.throw(404, ctx.t('Git deploy pipeline was not found', { ns: PLUGIN_NAMESPACE }));
        }
        if (!(await canUserAccessGitRepository(ctx, Number(existing.get('gitRepositoryId'))))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }
        const active = await runsRepo.findOne({
          filter: { pipelineId: id, state: { $in: ['queued', 'running'] } },
        });
        if (active) {
          ctx.throw(409, ctx.t('Cannot delete a pipeline while a run is in progress', { ns: PLUGIN_NAMESPACE }));
        }
        await app.db.sequelize.transaction(async (transaction) => {
          await runsRepo.destroy({ filter: { pipelineId: id }, transaction });
          await pipelinesRepo.destroy({ filterByTk: id, transaction });
        });
        ctx.body = { ok: true, id };
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async checkPipelineNow(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      const rawId = input.filterByTk ?? input.id ?? input.pipelineId;
      try {
        const id = assertPositiveInt(rawId as ID, 'Pipeline ID');
        const existing = await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).findOne({ filterByTk: id });
        if (!existing) {
          ctx.throw(404, ctx.t('Git deploy pipeline was not found', { ns: PLUGIN_NAMESPACE }));
        }
        if (!(await canUserAccessGitRepository(ctx, Number(existing.get('gitRepositoryId'))))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }
        ctx.body = await getService().checkSinglePipeline(id);
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async runPipelineNow(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      const rawId = input.filterByTk ?? input.id ?? input.pipelineId;
      try {
        const id = assertPositiveInt(rawId as ID, 'Pipeline ID');
        const existing = await app.db.getRepository(PORTAINER_GIT_PIPELINES_COLLECTION).findOne({ filterByTk: id });
        if (!existing) {
          ctx.throw(404, ctx.t('Git deploy pipeline was not found', { ns: PLUGIN_NAMESPACE }));
        }
        if (!(await canUserAccessGitRepository(ctx, Number(existing.get('gitRepositoryId'))))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }
        ctx.body = await getService().runPipelineManually(id);
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async listPipelineRuns(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      try {
        const rawPipelineId = input.pipelineId;
        const page = Math.max(1, Math.trunc(Number(input.page) || 1));
        const pageSize = Math.min(100, Math.max(1, Math.trunc(Number(input.pageSize) || 20)));

        if (rawPipelineId !== null && typeof rawPipelineId !== 'undefined' && String(rawPipelineId).trim() !== '') {
          const pipelineId = assertPositiveInt(rawPipelineId as ID, 'Pipeline ID');
          const pipeline = await app.db
            .getRepository(PORTAINER_GIT_PIPELINES_COLLECTION)
            .findOne({ filterByTk: pipelineId });
          if (!pipeline) {
            ctx.throw(404, ctx.t('Git deploy pipeline was not found', { ns: PLUGIN_NAMESPACE }));
          }
          if (!(await canUserAccessGitRepository(ctx, Number(pipeline.get('gitRepositoryId'))))) {
            ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
          }
          const [rows, count] = await app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).findAndCount({
            filter: { pipelineId },
            sort: ['-id'],
            limit: pageSize,
            offset: (page - 1) * pageSize,
          });
          ctx.body = {
            rows: rows.map(serializePipelineRunRow),
            count,
            page,
            pageSize,
          };
        } else {
          const accessibleRepos = await listAccessibleGitRepositories(app, ctx);
          const repoIds = accessibleRepos.map((r) => r.id);
          if (repoIds.length === 0) {
            ctx.body = { rows: [], count: 0, page, pageSize };
          } else {
            const [rows, count] = await app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).findAndCount({
              filter: { gitRepositoryId: { $in: repoIds } },
              sort: ['-id'],
              limit: pageSize,
              offset: (page - 1) * pageSize,
            });
            ctx.body = {
              rows: rows.map(serializePipelineRunRow),
              count,
              page,
              pageSize,
            };
          }
        }
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },

    async getPipelineRunLogs(ctx: Context, next: Next) {
      const input = getRequestValues(ctx);
      const rawRunId = input.runId ?? input.filterByTk ?? input.id;
      const tail = Math.min(2000, Math.max(20, Math.trunc(Number(input.tail) || 200)));
      const includeLiveContainers = input.includeLiveContainers !== false && input.includeLiveContainers !== 'false';
      const preferredBuildContainerId =
        typeof input.buildContainerId === 'string' && input.buildContainerId.trim()
          ? input.buildContainerId.trim()
          : null;
      const preferredDeployContainerId =
        typeof input.deployContainerId === 'string' && input.deployContainerId.trim()
          ? input.deployContainerId.trim()
          : null;

      try {
        const runId = assertPositiveInt(rawRunId as ID, 'Pipeline Run ID');
        const runRow = await app.db.getRepository(PORTAINER_GIT_PIPELINE_RUNS_COLLECTION).findOne({
          filterByTk: runId,
        });
        if (!runRow) {
          ctx.throw(404, ctx.t('Pipeline run was not found', { ns: PLUGIN_NAMESPACE }));
        }

        const gitRepoId = Number(runRow.get('gitRepositoryId'));
        if (!(await canUserAccessGitRepository(ctx, gitRepoId))) {
          ctx.throw(403, ctx.t('Permission denied for this Git repository', { ns: PLUGIN_NAMESPACE }));
        }

        const pipelineId = Number(runRow.get('pipelineId'));
        const pipelineRow = await app.db
          .getRepository(PORTAINER_GIT_PIPELINES_COLLECTION)
          .findOne({ filterByTk: pipelineId });
        const serializedRun = serializePipelineRunRow(runRow);
        let pipelineLogs = serializedRun.logs ?? '';

        if (!pipelineLogs && serializedRun.executionId != null && app.db.getCollection('jobs')) {
          const jobs = await app.db.getRepository('jobs').find({
            filter: { executionId: serializedRun.executionId },
            sort: ['id'],
          });
          const jobLogs = jobs
            .map((j) => String(j.get('log') ?? '').trim())
            .filter(Boolean)
            .join('\n');
          if (jobLogs) {
            pipelineLogs = redactLogText(jobLogs);
          }
        }

        const loadStageLive = async (
          stage: 'build' | 'deploy',
          stackId: number,
          instanceIdHint: number | null,
          endpointIdHint: number | null,
          stackNameHint: string | null,
          preferredContainerId: string | null,
          fallbackLogTail?: string,
        ): Promise<PortainerStageLiveLogs | null> => {
          if (!stackId || stackId <= 0) {
            return null;
          }
          try {
            const instance = await resolvePortainerInstance(app, instanceIdHint);
            const detail = await instance.client.getStackDetail(stackId).catch(() => null);
            const endpointId = detail?.endpointId ?? endpointIdHint ?? 0;
            const stackName = detail?.name || stackNameHint || `Stack #${stackId}`;
            if (!endpointId || endpointId <= 0) {
              return null;
            }

            const containers: PortainerContainerSummary[] = stackName
              ? await instance.client.listStackContainers(endpointId, stackName).catch(() => [])
              : [];

            const selected =
              (preferredContainerId ? containers.find((c) => c.id === preferredContainerId) : undefined) ??
              containers.find((c) => c.state === 'running') ??
              containers[0] ??
              null;

            let containerLogs = '';
            if (selected) {
              const rawLogs = await instance.client.getContainerLogs(endpointId, selected.id, tail).catch(() => '');
              containerLogs = redactLogText(rawLogs);
            }
            if (!containerLogs && fallbackLogTail) {
              containerLogs = redactLogText(fallbackLogTail);
            }

            return {
              stage,
              stackId,
              stackName,
              endpointId,
              instanceId: instance.id,
              stackStatus: detail?.status,
              deploymentMessages: detail?.deployments,
              containers,
              selectedContainerId: selected?.id ?? null,
              containerLogs,
            };
          } catch {
            return null;
          }
        };

        let buildLive: PortainerStageLiveLogs | null = null;
        let deployLive: PortainerStageLiveLogs | null = null;

        if (includeLiveContainers) {
          const buildRes = serializedRun.buildResult;
          const buildStackId = buildRes?.stackId ?? (pipelineRow ? Number(pipelineRow.get('buildStackId') ?? 0) : 0);
          const buildInstId =
            buildRes?.instanceId ??
            (pipelineRow?.get('buildInstanceId') != null ? Number(pipelineRow.get('buildInstanceId')) : null);
          const buildEpId =
            buildRes?.endpointId ??
            (pipelineRow?.get('buildEndpointId') != null ? Number(pipelineRow.get('buildEndpointId')) : null);
          const buildName =
            buildRes?.stackName ?? (pipelineRow ? (pipelineRow.get('buildStackName') as string | null) ?? null : null);

          buildLive = await loadStageLive(
            'build',
            buildStackId,
            buildInstId,
            buildEpId,
            buildName,
            preferredBuildContainerId,
            buildRes?.logTail,
          );

          const deployStageResult =
            serializedRun.deployResult && 'stackId' in serializedRun.deployResult
              ? (serializedRun.deployResult as PortainerGitPipelineStageSummary)
              : null;
          const shouldFetchDeploy =
            serializedRun.deployEnabled &&
            (Boolean(deployStageResult) ||
              serializedRun.currentStage === 'deploy' ||
              serializedRun.currentStage === 'cleanup' ||
              serializedRun.currentStage === 'done');

          if (shouldFetchDeploy) {
            const deployStackId =
              deployStageResult?.stackId ?? (pipelineRow ? Number(pipelineRow.get('deployStackId') ?? 0) : 0);
            const deployInstId =
              deployStageResult?.instanceId ??
              (pipelineRow?.get('deployInstanceId') != null
                ? Number(pipelineRow.get('deployInstanceId'))
                : buildInstId);
            const deployEpId =
              deployStageResult?.endpointId ??
              (pipelineRow?.get('deployEndpointId') != null ? Number(pipelineRow.get('deployEndpointId')) : null);
            const deployName =
              deployStageResult?.stackName ??
              (pipelineRow ? (pipelineRow.get('deployStackName') as string | null) ?? null : null);

            deployLive = await loadStageLive(
              'deploy',
              deployStackId,
              deployInstId,
              deployEpId,
              deployName,
              preferredDeployContainerId,
            );
          }
        }

        const payload: PortainerPipelineRunLogsResponse = {
          run: serializedRun,
          pipelineName: pipelineRow ? String(pipelineRow.get('name') ?? '') : `#${pipelineId}`,
          pipelineLogs,
          buildLive,
          deployLive,
          fetchedAt: new Date().toISOString(),
        };
        ctx.body = payload;
      } catch (error) {
        sendPipelineError(ctx, error);
      }
      await next();
    },
  };
}
