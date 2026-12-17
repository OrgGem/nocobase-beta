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
import {
  GIT_REPOSITORIES_COLLECTION,
  MANAGED_WORKFLOW_KEY,
  NAMESPACE,
  PORTAINER_PIPELINE_RUNS_COLLECTION,
  PORTAINER_PIPELINES_COLLECTION,
  SECRET_MASK,
  TEST_CASE_RESULTS_COLLECTION,
  TEST_CASES_COLLECTION,
  TEST_DATASETS_COLLECTION,
  TEST_MANAGER_ACL_SNIPPET,
  TEST_RUNS_COLLECTION,
  TEST_SUITES_COLLECTION,
  TEST_TENANTS_COLLECTION,
} from '../../shared/constants';
import { isPlainRecord } from '../../shared/diff';
import type {
  AITriageSummary,
  ExternalIngestRunPayload,
  PipelineMonitorPayload,
  ReportOverviewPayload,
  TestCaseResultRecord,
  TestDatasetRecord,
  TestRunRecord,
  TestRunTriggerSource,
  TestSuiteRecord,
  TestTenantRecord,
} from '../../shared/types';
import { TENANT_EXTERNAL_COLLECTION_NAMES } from '../services/TenantMetadataStoreService';
import {
  BaselineApprovalError,
  CallbackConflictError,
  type TestWorkflowService,
} from '../services/TestWorkflowService';

export function isAdminOrManagerContext(app: Application, ctx: Context): boolean {
  const roles = Array.isArray(ctx.state?.currentRoles) ? (ctx.state.currentRoles as string[]) : [];
  if (roles.includes('root') || roles.includes('admin')) {
    return true;
  }
  return roles.some((role) =>
    Boolean(
      app.acl?.can({
        role,
        resource: 'testTenants',
        action: 'update',
      }),
    ),
  );
}

export function canUserAccessTenant(app: Application, ctx: Context, tenant: TestTenantRecord): boolean {
  if (!ctx.state?.currentUser?.id) {
    return false;
  }
  if (isAdminOrManagerContext(app, ctx)) {
    return true;
  }
  const allowed = Array.isArray(tenant.allowedRoles)
    ? tenant.allowedRoles.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    : [];
  if (allowed.length === 0) {
    return true;
  }
  const userRoles = Array.isArray(ctx.state?.currentRoles) ? (ctx.state.currentRoles as string[]) : [];
  return userRoles.some((role) => allowed.includes(role));
}

export function maskTenantSecrets(tenant: TestTenantRecord): TestTenantRecord {
  return {
    ...tenant,
    callbackToken: tenant.callbackToken ? SECRET_MASK : null,
  };
}

async function resolveAuthorizedTenant(
  app: Application,
  ctx: Context,
  filter: { tenantId?: number; tenantKey?: string },
): Promise<TestTenantRecord | null> {
  const repo = app.db.getRepository(TEST_TENANTS_COLLECTION);
  let model: Model | null = null;
  if (filter.tenantId) {
    model = (await repo.findOne({ filterByTk: filter.tenantId })) as Model | null;
  } else if (filter.tenantKey && filter.tenantKey.trim()) {
    model = (await repo.findOne({ filter: { key: filter.tenantKey.trim() } })) as Model | null;
  } else {
    const all = (await repo.find({ sort: ['id'] })) as Model[];
    for (const candidate of all) {
      const json = candidate.toJSON() as TestTenantRecord;
      if (canUserAccessTenant(app, ctx, json)) {
        return json;
      }
    }
    return null;
  }
  if (!model) return null;
  const tenant = model.toJSON() as TestTenantRecord;
  if (!canUserAccessTenant(app, ctx, tenant)) {
    ctx.throw(403, 'Forbidden access to test tenant');
  }
  return tenant;
}

function hasCollectionSafe(app: Application, name: string): boolean {
  try {
    return Boolean(app.db.getCollection(name));
  } catch {
    return false;
  }
}

async function authorizeBaselineApprovalForRun(
  app: Application,
  ctx: Context,
  wfService: TestWorkflowService,
  runId: number | null | undefined,
): Promise<void> {
  const userId = Number(ctx.state?.currentUser?.id || 0);
  if (!userId) {
    ctx.throw(401, 'Authentication required');
  }

  let configuredApprovers: number[] = [];
  if (runId && Number.isFinite(runId) && runId > 0 && hasCollectionSafe(app, 'ciPipelines')) {
    const run = await wfService.getRunById(runId);
    let pipelineId = run?.frozenManifest?.pipelineId ? Number(run.frozenManifest.pipelineId) : 0;
    if (!pipelineId && hasCollectionSafe(app, 'ciGateRuns')) {
      const gateRow = (await app.db
        .getRepository('ciGateRuns')
        .findOne({ filter: { testRunId: runId }, sort: ['-id'] })) as Model | null;
      if (gateRow) {
        pipelineId = Number(gateRow.get('pipelineId') || 0);
      }
    }
    if (pipelineId > 0) {
      const pipeModel = (await app.db.getRepository('ciPipelines').findOne({ filterByTk: pipelineId })) as Model | null;
      const rawApprovers = pipeModel?.get('gateApproverIds');
      if (Array.isArray(rawApprovers)) {
        configuredApprovers = rawApprovers.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0);
      }
    }
  }

  if (configuredApprovers.length > 0) {
    if (!configuredApprovers.includes(userId)) {
      ctx.throw(
        403,
        `Forbidden: User #${userId} is not listed in CI pipeline gateApproverIds ([${configuredApprovers.join(', ')}])`,
      );
    }
    return;
  }

  if (!isAdminOrManagerContext(app, ctx)) {
    ctx.throw(403, 'Only authorized QA managers/administrators can approve dataset baselines');
  }
}

interface RunSelection {
  tenantId?: number;
  tenantKey?: string;
  suiteId?: number;
  onlyCaseIds?: number[];
  smokeOnly?: boolean | 'true' | 'false';
  scopeDigest?: string;
}

async function resolveRunSelection(app: Application, ctx: Context, values: RunSelection) {
  const tenant = await resolveAuthorizedTenant(app, ctx, {
    tenantId: values.tenantId ? Number(values.tenantId) : undefined,
    tenantKey: values.tenantKey,
  });
  if (!tenant) ctx.throw(404, ctx.t('Test tenant not found', { ns: NAMESPACE }));
  const suiteId = values.suiteId != null ? Number(values.suiteId) : null;
  if (suiteId != null && (!Number.isSafeInteger(suiteId) || suiteId <= 0)) {
    ctx.throw(400, ctx.t('Invalid suite selection', { ns: NAMESPACE }));
  }
  const onlyCaseIds = Array.isArray(values.onlyCaseIds) ? values.onlyCaseIds.map(Number) : null;
  if (
    values.onlyCaseIds != null &&
    (!onlyCaseIds?.length || onlyCaseIds.some((id) => !Number.isSafeInteger(id) || id <= 0))
  ) {
    ctx.throw(400, ctx.t('Invalid case selection', { ns: NAMESPACE }));
  }
  if (values.smokeOnly != null && ![true, false, 'true', 'false'].includes(values.smokeOnly)) {
    ctx.throw(400, ctx.t('Invalid suite selection', { ns: NAMESPACE }));
  }
  const smokeOnly = values.smokeOnly === true || values.smokeOnly === 'true';
  return { tenant, options: { suiteId, onlyCaseIds, smokeOnly } };
}

export function createTestManagerResourceActions(app: Application, getWorkflowService: () => TestWorkflowService) {
  return {
    async listPostgresSources(ctx: Context, next: Next) {
      if (!isAdminOrManagerContext(app, ctx)) {
        ctx.throw(403, `Requires ${TEST_MANAGER_ACL_SNIPPET} permission`);
      }
      const sources = await getWorkflowService().tenantSchemaService.listSavedPostgresSources();
      ctx.body = sources;
      await next();
    },

    async listIntegrationsMeta(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      const gitRepos = hasCollectionSafe(app, GIT_REPOSITORIES_COLLECTION)
        ? ((await app.db.getRepository(GIT_REPOSITORIES_COLLECTION).find({ limit: 100 })) as Model[]).map((m) => ({
            id: Number(m.get('id')),
            name: String(m.get('name') || m.get('repoUrl') || `#${String(m.get('id'))}`),
            defaultBranch: String(m.get('defaultBranch') || 'main'),
          }))
        : [];

      const portainerPipelines = hasCollectionSafe(app, PORTAINER_PIPELINES_COLLECTION)
        ? ((await app.db.getRepository(PORTAINER_PIPELINES_COLLECTION).find({ limit: 100 })) as Model[]).map((m) => ({
            id: Number(m.get('id')),
            name: String(m.get('name') || `#${String(m.get('id'))}`),
            branch: String(m.get('branch') || ''),
          }))
        : [];

      const runnerWorkflows = hasCollectionSafe(app, 'workflows')
        ? (
            (await app.db.getRepository('workflows').find({
              filter: {
                current: true,
                key: { $ne: MANAGED_WORKFLOW_KEY },
              },
              sort: ['-id'],
              limit: 150,
            })) as Model[]
          ).map((m) => ({
            id: Number(m.get('id')),
            key: String(m.get('key') || ''),
            title: String(m.get('title') || m.get('key') || `#${String(m.get('id'))}`),
            enabled: Boolean(m.get('enabled')),
          }))
        : [];

      ctx.body = { gitRepos, portainerPipelines, runnerWorkflows };
      await next();
    },

    async initRunnerWorkflow(ctx: Context, next: Next) {
      if (!isAdminOrManagerContext(app, ctx)) {
        ctx.throw(403, 'Only administrators or QA managers can initialize runner workflows');
      }
      const values = (ctx.action.params?.values || ctx.action.params || {}) as {
        tenantId?: number;
        suiteId?: number | null;
      };
      const tenantId = Number(values.tenantId);
      if (!Number.isFinite(tenantId) || tenantId <= 0) {
        ctx.throw(400, 'Valid tenantId is required');
      }
      const suiteId = values.suiteId ? Number(values.suiteId) : null;
      const result = await getWorkflowService().initRunnerWorkflow({ tenantId, suiteId });
      ctx.body = result;
      await next();
    },

    async issueRunnerManifest(ctx: Context, next: Next) {
      if (!isAdminOrManagerContext(app, ctx)) ctx.throw(403, 'Test management permission required');
      const { runId, groupId } = ctx.action.params?.values ?? {};
      if (!Number.isSafeInteger(Number(runId)) || !groupId || typeof groupId !== 'string') {
        ctx.throw(400, 'A run ID and an external runner group are required');
      }
      const workflow = getWorkflowService();
      const run = await workflow.getRunById(Number(runId));
      if (!run) ctx.throw(404, 'Test run not found');
      const group = run.frozenManifest?.runnerGroups.find((item) => item.groupId === groupId);
      if (
        run.stage !== 'waiting_callback' ||
        !run.frozenManifest?.requireScopedToken ||
        group?.mode !== 'webhook_ingest' ||
        run.ingestReceipts?.some((receipt) => receipt.groupId === groupId && receipt.groupFinished)
      ) {
        ctx.throw(409, 'This group is not waiting for an external report');
      }
      const tenantModel = await app.db.getRepository(TEST_TENANTS_COLLECTION).findOne({ filterByTk: run.tenantId });
      if (!tenantModel) ctx.throw(404, 'Tenant not found');
      const manifest = await workflow.getRunManifest(run.id, ctx.origin, groupId);
      const scopedCallbackToken = await workflow.mintScopedCallbackToken({
        tenant: tenantModel.toJSON() as TestTenantRecord,
        runId: run.id,
        groupId,
        attempt: manifest.attempt,
      });
      ctx.set('Cache-Control', 'no-store');
      ctx.body = { ...manifest, scopedCallbackToken };
      await next();
    },

    async getRunManifest(ctx: Context, next: Next) {
      const params = (ctx.action.params || {}) as {
        runId?: number | string;
        groupId?: string;
        callbackToken?: string;
      };
      const runId = Number(params.runId);
      if (!Number.isFinite(runId) || runId <= 0) {
        ctx.throw(400, 'Valid runId is required');
      }

      const wfService = getWorkflowService();
      const run = await wfService.getRunById(runId);
      if (!run) {
        ctx.throw(404, 'Test run not found');
      }
      const tenantModel = (await app.db
        .getRepository(TEST_TENANTS_COLLECTION)
        .findOne({ filterByTk: run.tenantId })) as Model | null;
      if (!tenantModel) {
        ctx.throw(404, 'Tenant not found');
      }
      const tenant = tenantModel.toJSON() as TestTenantRecord;

      const headerToken = typeof ctx.get === 'function' ? ctx.get('x-test-callback-token') : undefined;
      const providedToken = String(headerToken || params.callbackToken || '').trim();
      const tokenCheck = await wfService.verifyCallbackTokenForRun({
        providedToken,
        tenant,
        run,
        expectedGroupId: params.groupId,
        expectedAttempt: Number(run.retryAttempt ?? 0) + 1,
      });
      const userAuthorized = canUserAccessTenant(app, ctx, tenant);
      if (!tokenCheck.valid && (run.frozenManifest?.requireScopedToken || !userAuthorized)) {
        ctx.throw(401, tokenCheck.reason || 'Invalid callback token or unauthorized user');
      }

      const origin = typeof ctx.origin === 'string' && ctx.origin ? ctx.origin : undefined;
      const effectiveGroupId =
        params.groupId ||
        (tokenCheck.claimsGroupId && tokenCheck.claimsGroupId !== '*' ? tokenCheck.claimsGroupId : undefined);
      const manifest = await wfService.getRunManifest(runId, origin, effectiveGroupId);
      ctx.body = manifest;
      await next();
    },

    async listAccessibleTenants(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      const rows = (await app.db.getRepository(TEST_TENANTS_COLLECTION).find({
        sort: ['id'],
      })) as Model[];
      const visible = rows
        .map((r) => r.toJSON() as TestTenantRecord)
        .filter((t) => canUserAccessTenant(app, ctx, t))
        .map(maskTenantSecrets);
      ctx.body = visible;
      await next();
    },

    async initTenantSchema(ctx: Context, next: Next) {
      if (!isAdminOrManagerContext(app, ctx)) {
        ctx.throw(403, 'Only administrators can initialize tenant PostgreSQL schemas');
      }
      const values = (ctx.action.params?.values || ctx.action.params || {}) as { tenantId?: number };
      const tenantId = Number(values.tenantId);
      if (!Number.isFinite(tenantId) || tenantId <= 0) {
        ctx.throw(400, 'Valid tenantId is required');
      }
      const username = String(
        ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.username || ctx.state?.currentUser?.id || 'admin',
      );
      const result = await getWorkflowService().enqueueAndAwaitBriefly({
        tenantId,
        runKind: 'schema_init',
        triggeredByUser: username,
      });
      ctx.body = result;
      await next();
    },

    async auditTenantStore(ctx: Context, next: Next) {
      if (!isAdminOrManagerContext(app, ctx)) {
        ctx.throw(403, 'Only administrators or QA managers can audit tenant metadata stores');
      }
      const params = (ctx.action.params?.values || ctx.action.params || {}) as { tenantId?: number | string };
      const tenantId = Number(params.tenantId);
      if (!Number.isFinite(tenantId) || tenantId <= 0) {
        ctx.throw(400, 'Valid tenantId is required');
      }
      ctx.body = await getWorkflowService().metadataStore.auditTenantStoreIntegrity(tenantId);
      await next();
    },

    async resetAndSeedTenant(ctx: Context, next: Next) {
      const values = (ctx.action.params?.values || ctx.action.params || {}) as {
        tenantId?: number;
        tenantKey?: string;
      };
      const tenant = await resolveAuthorizedTenant(app, ctx, {
        tenantId: values.tenantId ? Number(values.tenantId) : undefined,
        tenantKey: values.tenantKey,
      });
      if (!tenant) {
        ctx.throw(404, 'Test tenant not found');
      }
      const username = String(
        ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.username || ctx.state?.currentUser?.id || 'user',
      );
      const seeded = await getWorkflowService().enqueueAndAwaitBriefly({
        tenantId: tenant.id,
        runKind: 'schema_seed',
        triggeredByUser: username,
      });
      ctx.body = seeded;
      await next();
    },

    async previewRun(ctx: Context, next: Next) {
      const values = (ctx.action.params?.values || ctx.action.params || {}) as RunSelection;
      const { tenant, options } = await resolveRunSelection(app, ctx, values);
      const { caseIds, ...preview } = await getWorkflowService().previewRunScope(tenant, options);
      ctx.body = preview;
      await next();
    },

    async triggerRun(ctx: Context, next: Next) {
      const values = (ctx.action.params?.values || ctx.action.params || {}) as RunSelection & {
        gitBranch?: string;
        gitTargetBranch?: string;
        gitBaseSha?: string;
        gitCommitSha?: string;
        gitCommitMessage?: string;
        mrIid?: number;
        triggerSource?: TestRunTriggerSource;
      };
      const { tenant, options } = await resolveRunSelection(app, ctx, values);
      let { suiteId, onlyCaseIds } = options;
      if (options.smokeOnly || values.scopeDigest != null) {
        const scope = await getWorkflowService().previewRunScope(tenant, options);
        if (values.scopeDigest != null && values.scopeDigest !== scope.scopeDigest) {
          ctx.throw(409, ctx.t('Test scope changed. Review the selection again before running.', { ns: NAMESPACE }));
        }
        if (!scope.caseIds.length) {
          ctx.throw(
            400,
            options.smokeOnly
              ? ctx.t('No enabled smoke cases', { ns: NAMESPACE })
              : ctx.t('No enabled cases for this selection', { ns: NAMESPACE }),
          );
        }
        // Preserve the exact case selection for the asynchronous runner, including cross-suite smoke runs.
        onlyCaseIds = scope.caseIds;
        if (options.smokeOnly && scope.suites.length === 1) suiteId = scope.suites[0].id;
      }

      const username = String(
        ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.username || ctx.state?.currentUser?.id || 'user',
      );
      const allowedSources = new Set<TestRunTriggerSource>([
        'manual',
        'git_mr',
        'git_webhook',
        'ci_gate',
        'cluster_hot_reload',
      ]);
      const source: TestRunTriggerSource =
        values.triggerSource && allowedSources.has(values.triggerSource) ? values.triggerSource : 'manual';

      const run = await getWorkflowService().enqueueRun({
        tenantId: tenant.id,
        suiteId,
        onlyCaseIds,
        triggerSource: source,
        triggeredByUser: username,
        gitBranch: values.gitBranch ?? tenant.gitBranch ?? null,
        gitTargetBranch: values.gitTargetBranch ?? null,
        gitBaseSha: values.gitBaseSha ?? null,
        gitCommitSha: values.gitCommitSha ?? null,
        gitCommitMessage: values.gitCommitMessage ?? null,
        mrIid: values.mrIid ? Number(values.mrIid) : null,
      });
      ctx.body = run;
      await next();
    },

    async cancelRun(ctx: Context, next: Next) {
      const values = (ctx.action.params?.values || ctx.action.params || {}) as { runId?: number; reason?: string };
      const runId = Number(values.runId);
      if (!Number.isFinite(runId) || runId <= 0) {
        ctx.throw(400, 'Valid runId is required');
      }
      const existing = await getWorkflowService().getRunById(runId);
      if (!existing) {
        ctx.throw(404, 'Test run not found');
      }
      await resolveAuthorizedTenant(app, ctx, { tenantId: existing.tenantId });
      const canceled = await getWorkflowService().cancelRun(
        runId,
        values.reason ? String(values.reason) : 'Canceled manually',
      );
      ctx.body = canceled;
      await next();
    },

    async rerunFailed(ctx: Context, next: Next) {
      const values = (ctx.action.params?.values || ctx.action.params || {}) as { runId?: number };
      const runId = Number(values.runId);
      if (!Number.isFinite(runId) || runId <= 0) {
        ctx.throw(400, 'Valid runId is required');
      }
      const prevRun = await getWorkflowService().getRunById(runId);
      if (!prevRun) {
        ctx.throw(404, 'Previous test run not found');
      }
      const tenant = await resolveAuthorizedTenant(app, ctx, { tenantId: prevRun.tenantId });
      if (!tenant) {
        ctx.throw(404, 'Tenant not found');
      }

      const failedResults = await getWorkflowService().listCaseResultsForRun(prevRun.id, {
        status: { $in: ['failed', 'diff_mismatch'] },
      });

      const failedCaseIds = [...new Set(failedResults.map((r) => r.caseId).filter((id) => id > 0))];
      if (failedCaseIds.length === 0) {
        ctx.throw(400, 'No failed or mismatched cases in the selected run');
      }

      const username = String(ctx.state?.currentUser?.username || ctx.state?.currentUser?.id || 'user');
      const nextRun = await getWorkflowService().enqueueRun({
        tenantId: tenant.id,
        suiteId: prevRun.suiteId ?? null,
        onlyCaseIds: failedCaseIds,
        triggerSource: 'rerun_failed',
        triggeredByUser: username,
        gitBranch: prevRun.gitBranch ?? null,
        gitCommitSha: prevRun.gitCommitSha ?? null,
      });
      ctx.body = nextRun;
      await next();
    },

    async ingestResults(ctx: Context, next: Next) {
      const rawBody = (ctx.action.params?.values ||
        ctx.request?.body ||
        ctx.action.params ||
        {}) as Partial<ExternalIngestRunPayload>;
      const runId = Number(rawBody.runId || ctx.action.params?.runId);
      const hasPayload =
        Array.isArray(rawBody.cases) ||
        rawBody.report !== undefined ||
        (typeof rawBody.xml === 'string' && rawBody.xml.trim().length > 0);
      if (!Number.isFinite(runId) || runId <= 0 || !hasPayload) {
        ctx.throw(
          400,
          'Valid runId and one of cases[], report (CTRF/Playwright JSON), or xml (JUnit XML) are required',
        );
      }

      const wfService = getWorkflowService();
      const run = await wfService.getRunById(runId);
      if (!run) {
        ctx.throw(404, 'Test run not found');
      }
      const tenantModel = (await app.db
        .getRepository(TEST_TENANTS_COLLECTION)
        .findOne({ filterByTk: run.tenantId })) as Model | null;
      if (!tenantModel) {
        ctx.throw(404, 'Tenant not found');
      }
      const tenant = tenantModel.toJSON() as TestTenantRecord;

      const headerToken = typeof ctx.get === 'function' ? ctx.get('x-test-callback-token') : undefined;
      const providedToken = String(
        headerToken || rawBody.callbackToken || ctx.action.params?.callbackToken || '',
      ).trim();

      const tokenCheck = await wfService.verifyCallbackTokenForRun({
        providedToken,
        tenant,
        run,
        expectedGroupId: rawBody.groupId ?? null,
        expectedAttempt: rawBody.attempt ?? null,
      });
      const userAuthorized = canUserAccessTenant(app, ctx, tenant);
      if (!tokenCheck.valid && (run.frozenManifest?.requireScopedToken || !userAuthorized)) {
        ctx.throw(401, tokenCheck.reason || 'Invalid callback token or unauthorized user');
      }

      const effectiveGroupId =
        rawBody.groupId ||
        (tokenCheck.claimsGroupId && tokenCheck.claimsGroupId !== '*' ? tokenCheck.claimsGroupId : undefined);
      const effectiveAttempt = rawBody.attempt ?? tokenCheck.claimsAttempt;

      try {
        const updated = await wfService.ingestExternalResults({
          runId,
          groupId: effectiveGroupId,
          attempt: effectiveAttempt,
          n8nInstanceId: rawBody.n8nInstanceId,
          n8nExecutionId: rawBody.n8nExecutionId,
          n8nWorkflowId: rawBody.n8nWorkflowId,
          n8nWorkflowName: rawBody.n8nWorkflowName,
          reportId: rawBody.reportId,
          sequence: rawBody.sequence,
          groupFinished: rawBody.groupFinished,
          format: rawBody.format,
          report: rawBody.report,
          xml: rawBody.xml,
          suiteKey: rawBody.suiteKey,
          suiteKind: rawBody.suiteKind,
          autoDiscover: rawBody.autoDiscover,
          cases: rawBody.cases,
          finished: rawBody.finished,
          runnerError: rawBody.runnerError,
        });
        ctx.body = updated;
      } catch (error) {
        if (error instanceof CallbackConflictError) {
          ctx.throw(409, error.message);
        }
        ctx.throw(400, error instanceof Error ? error.message : String(error));
      }
      await next();
    },

    async approveRunBaselines(ctx: Context, next: Next) {
      const values = (ctx.action.params?.values || ctx.action.params || {}) as {
        runId?: number;
        expectedCommitSha?: string;
      };
      const runId = Number(values.runId);
      if (!Number.isFinite(runId) || runId <= 0) {
        ctx.throw(400, 'Valid runId is required');
      }
      const wfService = getWorkflowService();
      await authorizeBaselineApprovalForRun(app, ctx, wfService, runId);
      const approver = String(
        ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.username || ctx.state?.currentUser?.id || 'admin',
      );
      const userId = ctx.state?.currentUser?.id != null ? Number(ctx.state.currentUser.id) : null;
      try {
        ctx.body = await wfService.approveAllRunBaselines(runId, approver, {
          approvedByUserId: userId,
          expectedCommitSha: values.expectedCommitSha ?? null,
        });
      } catch (error) {
        if (error instanceof BaselineApprovalError) {
          ctx.throw(409, error.message);
        }
        throw error;
      }
      await next();
    },

    async saveTriageSummary(ctx: Context, next: Next) {
      if (!isAdminOrManagerContext(app, ctx)) {
        ctx.throw(403, 'Only administrators or QA managers can save triage summaries');
      }
      const values = (ctx.action.params?.values || ctx.action.params || {}) as {
        runId?: number;
        triage?: AITriageSummary;
      };
      const runId = Number(values.runId);
      if (!Number.isFinite(runId) || runId <= 0 || !isPlainRecord(values.triage)) {
        ctx.throw(400, 'Valid runId and triage summary object are required');
      }
      ctx.body = await getWorkflowService().saveAiTriageSummary(runId, values.triage as AITriageSummary);
      await next();
    },

    async acceptBaseline(ctx: Context, next: Next) {
      const values = (ctx.action.params?.values || ctx.action.params || {}) as {
        resultId?: number;
        runId?: number;
        tenantId?: number;
        tenantKey?: string;
      };
      const resultId = Number(values.resultId);
      if (!Number.isFinite(resultId) || resultId <= 0) {
        ctx.throw(400, 'Valid resultId is required');
      }

      const wfService = getWorkflowService();
      let tenant: TestTenantRecord | null = null;
      let resolvedRunId: number | null = values.runId ? Number(values.runId) : null;

      if (values.tenantId || values.tenantKey) {
        tenant = await resolveAuthorizedTenant(app, ctx, {
          tenantId: values.tenantId ? Number(values.tenantId) : undefined,
          tenantKey: values.tenantKey,
        });
      } else if (values.runId) {
        const parentRun = await wfService.getRunById(Number(values.runId));
        if (parentRun) {
          tenant = await resolveAuthorizedTenant(app, ctx, { tenantId: parentRun.tenantId });
        }
      } else {
        const owner = await wfService.metadataStore.findTenantOwningRecord(TEST_CASE_RESULTS_COLLECTION, resultId);
        if (owner) {
          tenant = await resolveAuthorizedTenant(app, ctx, { tenantId: owner.tenant.id });
          const resRunId = Number(owner.model.get('runId') || 0);
          if (resRunId > 0) resolvedRunId = resRunId;
        }
      }

      if (!tenant) {
        ctx.throw(404, 'Case result not found');
      }

      if (!resolvedRunId) {
        const resRepo = await wfService.metadataStore.getRepo(tenant, TEST_CASE_RESULTS_COLLECTION);
        const resModel = (await resRepo.findOne({ filterByTk: resultId })) as Model | null;
        if (resModel) {
          resolvedRunId = Number(resModel.get('runId') || 0) || null;
        }
      }
      await authorizeBaselineApprovalForRun(app, ctx, wfService, resolvedRunId);

      const approver = String(
        ctx.state?.currentUser?.nickname || ctx.state?.currentUser?.username || ctx.state?.currentUser?.id || 'admin',
      );
      const userId = ctx.state?.currentUser?.id != null ? Number(ctx.state.currentUser.id) : null;
      try {
        ctx.body = await wfService.acceptSingleCaseBaseline({
          tenant,
          resultId,
          approvedBy: approver,
          approvedByUserId: userId,
        });
      } catch (error) {
        if (error instanceof BaselineApprovalError) {
          ctx.throw(409, error.message);
        }
        throw error;
      }
      await next();
    },

    async getPipelineMonitor(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      const params = (ctx.action.params || {}) as {
        tenantId?: number | string;
        tenantKey?: string;
        branchFilter?: string;
      };
      const tenant = await resolveAuthorizedTenant(app, ctx, {
        tenantId: params.tenantId ? Number(params.tenantId) : undefined,
        tenantKey: params.tenantKey,
      });

      if (!tenant) {
        const emptyPayload: PipelineMonitorPayload = {
          tenant: null,
          latestPortainerRun: null,
          latestTestRun: null,
          recentRuns: [],
        };
        ctx.body = emptyPayload;
        await next();
        return;
      }

      let latestPortainerRun: PipelineMonitorPayload['latestPortainerRun'] = null;
      if (tenant.portainerPipelineId && hasCollectionSafe(app, PORTAINER_PIPELINE_RUNS_COLLECTION)) {
        const pFilter: Record<string, unknown> = { pipelineId: tenant.portainerPipelineId };
        if (params.branchFilter?.trim()) {
          pFilter.branch = params.branchFilter.trim();
        }
        const pRunModel = (await app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).findOne({
          filter: pFilter,
          sort: ['-id'],
        })) as Model | null;
        if (pRunModel) {
          const deployRes = pRunModel.get('deployResult') as { healthy?: boolean } | null;
          latestPortainerRun = {
            id: Number(pRunModel.get('id')),
            pipelineId: Number(pRunModel.get('pipelineId')),
            branch: String(pRunModel.get('branch') || ''),
            commitSha: String(pRunModel.get('commitSha') || ''),
            commitMessage: pRunModel.get('commitMessage') ? String(pRunModel.get('commitMessage')) : null,
            state: String(pRunModel.get('state') || ''),
            currentStage: String(pRunModel.get('currentStage') || ''),
            durationMs: pRunModel.get('durationMs') != null ? Number(pRunModel.get('durationMs')) : null,
            finishedAt: pRunModel.get('finishedAt') ? String(pRunModel.get('finishedAt')) : null,
            healthy: Boolean(deployRes?.healthy),
          };
        }
      }

      const runFilter: Record<string, unknown> = {
        tenantId: tenant.id,
        runKind: { $in: ['test_suite', null] },
      };
      if (params.branchFilter?.trim()) {
        runFilter.gitBranch = params.branchFilter.trim();
      }
      const runsRepo = await getWorkflowService().metadataStore.getRepo(tenant, TEST_RUNS_COLLECTION);
      const recentRunModels = (await runsRepo.find({
        filter: runFilter,
        sort: ['-id'],
        limit: 12,
      })) as Model[];
      const recentRuns = recentRunModels.map((m) => m.toJSON() as TestRunRecord);

      const payload: PipelineMonitorPayload = {
        tenant: maskTenantSecrets(tenant),
        latestPortainerRun,
        latestTestRun: recentRuns[0] ?? null,
        recentRuns,
      };
      ctx.body = payload;
      await next();
    },

    async getReportOverview(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      const params = (ctx.action.params || {}) as {
        tenantId?: number | string;
        tenantKey?: string;
        branchFilter?: string;
      };
      const tenant = await resolveAuthorizedTenant(app, ctx, {
        tenantId: params.tenantId ? Number(params.tenantId) : undefined,
        tenantKey: params.tenantKey,
      });

      if (!tenant) {
        const emptyOverview: ReportOverviewPayload = {
          tenant: null,
          kpis: {
            latestPassRate: null,
            passRateDelta: null,
            totalCasesExecuted: 0,
            diffMismatchCount: 0,
            flakyCount: 0,
            p95DurationMs: 0,
            lastRunAt: null,
          },
          commitTrend: [],
          suiteBreakdown: [],
        };
        ctx.body = emptyOverview;
        await next();
        return;
      }

      const runFilter: Record<string, unknown> = {
        tenantId: tenant.id,
        runKind: { $in: ['test_suite', null] },
        stage: 'completed',
      };
      if (params.branchFilter?.trim()) {
        runFilter.gitBranch = params.branchFilter.trim();
      }

      const metadataStore = getWorkflowService().metadataStore;
      const runsRepo = await metadataStore.getRepo(tenant, TEST_RUNS_COLLECTION);
      const completedModels = (await runsRepo.find({
        filter: runFilter,
        sort: ['-id'],
        limit: 20,
      })) as Model[];
      const completedRuns = completedModels.map((m) => m.toJSON() as TestRunRecord);

      const latest = completedRuns[0];
      const previous = completedRuns[1];
      const latestPassRate = latest?.summaryMetrics?.passRate ?? null;
      const prevPassRate = previous?.summaryMetrics?.passRate;
      const passRateDelta =
        latestPassRate != null && prevPassRate != null ? Math.round((latestPassRate - prevPassRate) * 10) / 10 : null;
      const durations = completedRuns
        .map((r) => Number(r.durationMs ?? r.summaryMetrics?.durationMs ?? 0))
        .filter((d) => d > 0)
        .sort((a, b) => a - b);
      const p95Idx = durations.length > 0 ? Math.min(durations.length - 1, Math.floor(durations.length * 0.95)) : 0;

      const commitTrend = [...completedRuns].reverse().map((r) => ({
        runId: r.id,
        shortSha: r.gitCommitSha ? r.gitCommitSha.slice(0, 7) : `#${r.id}`,
        branch: r.gitBranch || 'default',
        verdict: r.verdict,
        passed: r.summaryMetrics?.passed ?? 0,
        diffMismatch: r.summaryMetrics?.diffMismatch ?? 0,
        failed: r.summaryMetrics?.failed ?? 0,
        flaky: r.summaryMetrics?.flaky ?? 0,
        skipped: r.summaryMetrics?.skipped ?? 0,
        durationMs: Number(r.durationMs ?? r.summaryMetrics?.durationMs ?? 0),
        createdAt: r.createdAt || '',
      }));

      const suitesRepo = await metadataStore.getRepo(tenant, TEST_SUITES_COLLECTION);
      const suites = (
        (await suitesRepo.find({
          filter: { tenantId: tenant.id },
          sort: ['id'],
        })) as Model[]
      ).map((m) => m.toJSON() as TestSuiteRecord);

      const resultsRepo = await metadataStore.getRepo(tenant, TEST_CASE_RESULTS_COLLECTION);
      const latestResults = latest
        ? (
            (await resultsRepo.find({
              filter: { runId: latest.id },
            })) as Model[]
          ).map((m) => m.toJSON() as TestCaseResultRecord)
        : [];

      const suiteBreakdown = suites.map((suite) => {
        const sResults = latestResults.filter((res) => res.suiteId === suite.id);
        const passedCases = sResults.filter((r) => r.status === 'passed').length;
        const flakyCases = sResults.filter((r) => r.status === 'flaky').length;
        const skippedCases = sResults.filter((r) => r.status === 'skipped').length;
        const failedCases = sResults.filter((r) => r.status === 'failed').length;
        const diffMismatchCases = sResults.filter((r) => r.status === 'diff_mismatch').length;
        let lastStatus: ReportOverviewPayload['suiteBreakdown'][number]['lastStatus'] = 'never';
        if (sResults.length > 0) {
          if (failedCases > 0) lastStatus = 'failed';
          else if (diffMismatchCases > 0) lastStatus = 'diff_mismatch';
          else if (flakyCases > 0) lastStatus = 'flaky';
          else if (skippedCases === sResults.length) lastStatus = 'skipped';
          else lastStatus = 'passed';
        }
        return {
          suiteId: suite.id,
          suiteKey: suite.key,
          suiteName: suite.name,
          kind: suite.kind,
          runnerMode: suite.runnerMode,
          lastStatus,
          totalCases: sResults.length,
          passedCases,
          flakyCases,
          skippedCases,
          failedCases,
          diffMismatchCases,
        };
      });

      const overview: ReportOverviewPayload = {
        tenant: maskTenantSecrets(tenant),
        kpis: {
          latestPassRate,
          passRateDelta,
          totalCasesExecuted: Math.max(
            0,
            (latest?.summaryMetrics?.total ?? 0) - (latest?.summaryMetrics?.skipped ?? 0),
          ),
          diffMismatchCount: latest?.summaryMetrics?.diffMismatch ?? 0,
          flakyCount: latest?.summaryMetrics?.flaky ?? 0,
          p95DurationMs: durations[p95Idx] ?? 0,
          lastRunAt: latest?.finishedAt || latest?.createdAt || null,
        },
        commitTrend,
        suiteBreakdown,
      };

      ctx.body = overview;
      await next();
    },

    async listRunCaseResults(ctx: Context, next: Next) {
      if (!ctx.state?.currentUser?.id) {
        ctx.throw(401, 'Authentication required');
      }
      const params = (ctx.action.params || {}) as {
        runId?: number | string;
        tenantKey?: string;
        onlyProblems?: boolean | string;
      };
      const wfService = getWorkflowService();
      let targetRunId = params.runId ? Number(params.runId) : 0;
      if (!targetRunId && params.tenantKey) {
        const tenant = await resolveAuthorizedTenant(app, ctx, { tenantKey: params.tenantKey });
        if (tenant) {
          const runsRepo = await wfService.metadataStore.getRepo(tenant, TEST_RUNS_COLLECTION);
          const latestRun = (await runsRepo.findOne({
            filter: {
              tenantId: tenant.id,
              runKind: { $in: ['test_suite', null] },
            },
            sort: ['-id'],
          })) as Model | null;
          if (latestRun) {
            targetRunId = Number(latestRun.get('id'));
          }
        }
      }
      if (!targetRunId) {
        ctx.body = { run: null, results: [] };
        await next();
        return;
      }

      const run = await wfService.getRunById(targetRunId);
      if (!run) {
        ctx.body = { run: null, results: [] };
        await next();
        return;
      }
      const tenant = await resolveAuthorizedTenant(app, ctx, { tenantId: run.tenantId });
      if (!tenant) {
        ctx.body = { run: null, results: [] };
        await next();
        return;
      }

      const onlyProblems = params.onlyProblems === true || params.onlyProblems === 'true';
      const extraFilter: Record<string, unknown> = onlyProblems
        ? { status: { $in: ['failed', 'diff_mismatch', 'flaky'] } }
        : {};
      const results = await wfService.listCaseResultsForRun(run.id, extraFilter);

      ctx.body = {
        run,
        results,
      };
      await next();
    },
  };
}

export function createTenantExternalResourceMiddleware(
  app: Application,
  getWorkflowService: () => TestWorkflowService,
) {
  return async (ctx: Context, next: Next) => {
    const resourceName = ctx.action?.resourceName;
    const actionName = ctx.action?.actionName;
    if (
      !resourceName ||
      !actionName ||
      ctx.action?.sourceId ||
      !TENANT_EXTERNAL_COLLECTION_NAMES.has(resourceName) ||
      !['list', 'get', 'create', 'update', 'destroy'].includes(actionName)
    ) {
      await next();
      return;
    }

    const wfService = getWorkflowService();
    if (!wfService) {
      await next();
      return;
    }
    const metadataStore = wfService.metadataStore;
    const params = (ctx.action.params || {}) as Record<string, unknown>;

    let tenant: TestTenantRecord | null = null;
    const explicitTenantId = metadataStore.extractTenantIdFromParams(params);
    if (explicitTenantId) {
      const tm = (await app.db
        .getRepository(TEST_TENANTS_COLLECTION)
        .findOne({ filterByTk: explicitTenantId })) as Model | null;
      if (tm) {
        tenant = tm.toJSON() as TestTenantRecord;
      }
    } else if (params.filterByTk != null) {
      const recordId = Number(params.filterByTk);
      if (Number.isFinite(recordId) && recordId > 0) {
        const owner = await metadataStore.findTenantOwningRecord(resourceName, recordId);
        if (owner) {
          tenant = owner.tenant;
        }
      }
    }

    if (!tenant || !metadataStore.usesExternalStore(tenant)) {
      await next();
      return;
    }

    if (ctx.state?.currentUser?.id && !canUserAccessTenant(app, ctx, tenant)) {
      ctx.throw(403, 'Forbidden access to test tenant');
    }

    const extDb = await metadataStore.getTenantDb(tenant);
    if (extDb === app.db) {
      await next();
      return;
    }

    const prevDb = ctx.db;
    ctx.db = extDb;
    try {
      await next();
    } finally {
      ctx.db = prevDb;
    }

    if (resourceName === TEST_RUNS_COLLECTION && actionName === 'destroy') {
      const { filterByTk, filter } = params as { filterByTk?: number | string; filter?: Record<string, unknown> };
      if (filterByTk != null || filter) {
        await app.db
          .getRepository(TEST_RUNS_COLLECTION)
          .destroy({
            ...(filterByTk != null ? { filterByTk } : {}),
            ...(filter ? { filter } : {}),
          })
          .catch(() => undefined);
      }
    }
  };
}
