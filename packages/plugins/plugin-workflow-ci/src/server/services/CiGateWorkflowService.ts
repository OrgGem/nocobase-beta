/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { createHash } from 'node:crypto';
import type { Model } from '@nocobase/database';
import type WorkflowPlugin from '@nocobase/plugin-workflow';
import {
  EXECUTION_STATUS,
  getExecutionLockKey,
  JOB_STATUS,
  type JobModel,
  type WorkflowModel,
} from '@nocobase/plugin-workflow';
import type Application from '@nocobase/server';
import {
  CI_GATE_RUNS_COLLECTION,
  CI_INSTRUCTIONS,
  CI_MANAGED_WORKFLOW_KEY,
  CI_MR_POLL_INTERVAL_MS,
  CI_PIPELINES_COLLECTION,
  CI_RECONCILE_INTERVAL_MS,
  CI_WORKFLOW_TEMPLATE_MARKER,
  CI_WORKFLOW_TEMPLATE_VERSION,
  DEFAULT_CI_TIMEOUT_MS,
  PORTAINER_PIPELINE_RUNS_COLLECTION,
  PORTAINER_PIPELINES_COLLECTION,
} from './constants-internal';
import type {
  CiApprovalRecord,
  CiApprovalState,
  CiDeployOutcome,
  CiEventType,
  CiGateRunRecord,
  CiPipelineRecord,
  CiTriageSummary,
  GitCommitStatusState,
  ID,
} from '../../shared/types';
import { AiTriageService } from './AiTriageService';
import {
  type BuildProvenanceInput,
  EphemeralContainerService,
  withoutStackSnapshots,
} from './EphemeralContainerService';
import { GitFeedbackService, matchesBranchPattern } from './GitFeedbackService';

interface LockHandleLike {
  runExclusive<T>(fn: () => Promise<T>, ttl: number): Promise<T>;
}

interface LockManagerLike {
  tryAcquire(key: string, timeout?: number): Promise<LockHandleLike | null>;
}

interface RunnerLaunchRequestLike {
  run: {
    id: number;
    tenantId: number;
    ephemeralSchemaName?: string | null;
    frozenManifest?: { externalLauncherContext?: Record<string, unknown> | null } | null;
  };
  tenant: {
    id: number;
    key: string;
    postgresSchema: string;
    targetBaseUrl?: string | null;
  };
  manifest: {
    runId: number;
    tenantKey: string;
    postgresSchema: string;
    targetBaseUrl?: string | null;
    manifestUrl: string;
    callbackUrl: string;
  };
  groupId: string;
  attempt: number;
  scopedCallbackToken: string;
  launcherContext?: Record<string, unknown> | null;
  signal?: AbortSignal;
}

interface RunnerBackendLauncherLike {
  launch(req: RunnerLaunchRequestLike): Promise<{
    launched: boolean;
    resourceId?: string | null;
    logs: string[];
    cleanupContext?: Record<string, unknown> | null;
  }>;
  collectEvidence?(params: {
    run: { id: number; frozenManifest?: { externalLauncherContext?: Record<string, unknown> | null } | null };
    resourceId: string;
    cleanupContext?: Record<string, unknown> | null;
  }): Promise<{ logs?: string[]; exitCode?: number; settled?: boolean; errorMessage?: string }>;
  cleanup?(params: {
    run: { id: number; frozenManifest?: { externalLauncherContext?: Record<string, unknown> | null } | null };
    resourceId: string;
    cleanupContext?: Record<string, unknown> | null;
  }): Promise<boolean>;
}

interface TestManagerWorkflowServiceLike {
  baselineDigest(dataset: Record<string, unknown>): string;
  registerRunnerLauncher?(backend: string, launcher: RunnerBackendLauncherLike): void;
  cancelRun?(runId: number, reason: string): Promise<unknown>;
  enqueueRun(params: Record<string, unknown>): Promise<Record<string, unknown>>;
  getRunManifest(
    runId: number,
    callbackBaseUrl?: string,
  ): Promise<{
    runId: number;
    tenantKey: string;
    postgresSchema: string;
    targetBaseUrl?: string | null;
    callbackUrl: string;
    manifestUrl: string;
  }>;
  decryptTenantCallbackToken(raw: unknown): Promise<string>;
  ingestExternalResults(
    payload: Record<string, unknown>,
    opts?: { waitDownstream?: boolean; skipAuthCheck?: boolean },
  ): Promise<Record<string, unknown>>;
  saveAiTriageSummary(runId: number, summary: CiTriageSummary): Promise<Record<string, unknown>>;
  approveAllRunBaselines(
    runId: number,
    approvedBy: string,
    options: { gateRunId: number; approvedByUserId: number; expectedCommitSha: string },
  ): Promise<{ updatedDatasets: number; run: Record<string, unknown> }>;
  getRunById?(runId: number): Promise<Record<string, unknown> | null>;
  listCaseResultsForRun?(runId: number, extraFilter?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  updateRunFields?(runId: number, values: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  metadataStore?: {
    getRepo?: (
      tenant: Record<string, unknown>,
      collectionName: string,
    ) => Promise<{
      find: (opts?: Record<string, unknown>) => Promise<Model[]>;
    }>;
  };
}

export interface ApproverActor {
  userId: number;
  username: string;
  isCiAdmin: boolean;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function canonicalJson(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(',')}]`;
  const rec = val as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(',')}}`;
}

function releaseConfigHash(pipeline: CiPipelineRecord): string {
  const {
    tenantId,
    gitRepositoryId,
    portainerPipelineId,
    protectedBranches,
    deployGateMode,
    gateApproverIds,
    qaInstanceId,
    qaEndpointId,
    qaStackId,
    qaAppServices,
    deployInstanceId,
    deployEndpointId,
    deployStackId,
    portainerInstanceId,
    portainerEndpointId,
    runnerBackend,
    dbBackwardCompatible,
  } = pipeline;
  return createHash('sha256')
    .update(
      canonicalJson({
        tenantId,
        gitRepositoryId,
        portainerPipelineId,
        protectedBranches,
        deployGateMode,
        gateApproverIds,
        qaInstanceId,
        qaEndpointId,
        qaStackId,
        qaAppServices,
        deployInstanceId,
        deployEndpointId,
        deployStackId,
        portainerInstanceId,
        portainerEndpointId,
        runnerBackend,
        runnerImage: pipeline.runnerImage,
        runnerCommand: pipeline.runnerCommand,
        runnerNetwork: pipeline.runnerNetwork,
        runnerEnv: pipeline.runnerEnv,
        runnerTimeoutMs: pipeline.runnerTimeoutMs,
        dbBackwardCompatible,
      }),
    )
    .digest('hex');
}

function gateReviewUrl(gate: CiGateRunRecord): string {
  const base = (process.env.APP_PUBLIC_URL || 'http://localhost:13000').replace(/\/+$/, '');
  const query = new URLSearchParams({ gateRunId: String(gate.id), pipelineId: String(gate.pipelineId) });
  if (gate.testRunId) query.set('testRunId', String(gate.testRunId));
  return `${base}/v/admin/settings/test-manager/ci-runs?${query}`;
}

export function isPureBaselineDiffMismatch(testRun: Record<string, unknown> | null): boolean {
  if (!testRun) return false;
  const verdict = String(testRun.verdict || '');
  if (verdict !== 'diff_mismatch') return false;
  const reasonCode = testRun.verdictReasonCode ? String(testRun.verdictReasonCode) : '';
  if (reasonCode && reasonCode !== 'DIFF_MISMATCH_ONLY' && reasonCode !== 'BASELINE_DIFF_MISMATCH') {
    return false;
  }
  const metrics = isPlainRecord(testRun.summaryMetrics) ? testRun.summaryMetrics : {};
  const total = Number(metrics.total ?? 0);
  const executed = Number(metrics.executed ?? total - Number(metrics.skipped ?? 0));
  const failed = Number(metrics.failed ?? 0);
  const flaky = Number(metrics.flaky ?? 0);
  const diffMismatch = Number(metrics.diffMismatch ?? 0);
  return total > 0 && executed > 0 && failed === 0 && flaky === 0 && diffMismatch > 0;
}

export class CiGateWorkflowService {
  private static readonly STARTUP_CATCHUP_DELAY_MS = 5_000;
  private reconcileTimer: NodeJS.Timeout | null = null;
  private mrPollTimer: NodeJS.Timeout | null = null;
  private startupCatchUpTimer: NodeJS.Timeout | null = null;
  private reconciling: Promise<void> | null = null;
  private pollingMrs: Promise<void> | null = null;
  private stopping = false;
  private launchersRegistered = false;
  private activeTasks = new Set<Promise<unknown>>();
  private localLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly app: Application,
    private readonly workflow: WorkflowPlugin | undefined,
    public readonly gitFeedbackService: GitFeedbackService,
    public readonly containerService: EphemeralContainerService,
    public readonly aiTriageService: AiTriageService,
  ) {}

  trackBackgroundTask(promise: Promise<unknown>): void {
    const tracked = promise
      .catch(() => undefined)
      .finally(() => {
        this.activeTasks.delete(tracked);
      });
    this.activeTasks.add(tracked);
  }

  private hasCollection(name: string): boolean {
    try {
      return Boolean(this.app.db.getCollection(name));
    } catch {
      return false;
    }
  }

  private getTestManagerService(): TestManagerWorkflowServiceLike {
    const tmPlugin = (this.app.pm.get('plugin-test-manager') || this.app.pm.get('test-manager')) as
      | { workflowService?: TestManagerWorkflowServiceLike }
      | undefined;
    if (!tmPlugin?.workflowService) {
      throw new Error('plugin-test-manager is required and must be enabled before running CI Gate workflows');
    }
    this.ensureLaunchersRegistered(tmPlugin.workflowService);
    return tmPlugin.workflowService;
  }

  private ensureLaunchersRegistered(tmService?: TestManagerWorkflowServiceLike): void {
    if (this.launchersRegistered) return;
    const svc =
      tmService ??
      (
        (this.app.pm.get('plugin-test-manager') || this.app.pm.get('test-manager')) as
          | { workflowService?: TestManagerWorkflowServiceLike }
          | undefined
      )?.workflowService;
    if (!svc || typeof svc.registerRunnerLauncher !== 'function') return;

    const createAdapter = (backend: 'portainer_ephemeral' | 'cluster_ephemeral'): RunnerBackendLauncherLike => ({
      launch: async (req) => {
        const ctx = isPlainRecord(req.launcherContext)
          ? req.launcherContext
          : isPlainRecord(req.run?.frozenManifest?.externalLauncherContext)
            ? (req.run.frozenManifest?.externalLauncherContext as Record<string, unknown>)
            : {};
        const pipelineId = Number(ctx.pipelineId || 0);
        const gateRunId = Number(ctx.gateRunId || 0);
        const pipeModel = (await this.app.db
          .getRepository(CI_PIPELINES_COLLECTION)
          .findOne({ filterByTk: pipelineId })) as Model | null;
        const gateModel = (await this.app.db
          .getRepository(CI_GATE_RUNS_COLLECTION)
          .findOne({ filterByTk: gateRunId })) as Model | null;
        if (!pipeModel || !gateModel) {
          throw new Error(`CI Pipeline #${pipelineId} or Gate Run #${gateRunId} not found for ${backend} launch`);
        }
        const pipeline = pipeModel.toJSON() as CiPipelineRecord;
        const gateRun = gateModel.toJSON() as CiGateRunRecord;
        const testRunId = Number(req.run?.id || req.manifest?.runId || 0);

        const launchRes = await this.containerService.launchOneShotContainer({
          pipeline,
          gateRun: { ...gateRun, testRunId },
          testRunId,
          groupId: req.groupId,
          attempt: req.attempt,
          tenantKey: req.manifest.tenantKey || req.tenant.key,
          postgresSchema: req.manifest.postgresSchema || req.run.ephemeralSchemaName || req.tenant.postgresSchema,
          targetBaseUrl: req.manifest.targetBaseUrl ?? req.tenant.targetBaseUrl ?? null,
          manifestUrl: req.manifest.manifestUrl,
          callbackUrl: req.manifest.callbackUrl,
          callbackToken: req.scopedCallbackToken,
          signal: req.signal,
        });

        let nextLogs = gateRun.logs || '';
        for (const l of launchRes.logs) {
          nextLogs = this.appendGateLog(nextLogs, 'CONTAINER', l);
        }
        await gateModel.update({
          ephemeralContainerId: launchRes.containerId ?? gateRun.ephemeralContainerId ?? null,
          logs: nextLogs,
        });

        return {
          launched: launchRes.launched,
          resourceId: launchRes.containerId ?? null,
          logs: launchRes.logs,
          cleanupContext: {
            pipelineId,
            gateRunId,
          },
        };
      },
      collectEvidence: async (params) => {
        const ctx = isPlainRecord(params.cleanupContext)
          ? params.cleanupContext
          : isPlainRecord(params.run?.frozenManifest?.externalLauncherContext)
            ? (params.run.frozenManifest?.externalLauncherContext as Record<string, unknown>)
            : {};
        const pipelineId = Number(ctx.pipelineId || 0);
        if (!pipelineId || !params.resourceId) return {};
        const pipeModel = (await this.app.db
          .getRepository(CI_PIPELINES_COLLECTION)
          .findOne({ filterByTk: pipelineId })) as Model | null;
        if (!pipeModel) return {};
        const logText = await this.containerService.readContainerLogs(
          pipeModel.toJSON() as CiPipelineRecord,
          params.resourceId,
          200,
        );
        return logText ? { logs: logText.split('\n').filter(Boolean) } : {};
      },
      cleanup: async (params) => {
        const ctx = isPlainRecord(params.cleanupContext)
          ? params.cleanupContext
          : isPlainRecord(params.run?.frozenManifest?.externalLauncherContext)
            ? (params.run.frozenManifest?.externalLauncherContext as Record<string, unknown>)
            : {};
        const pipelineId = Number(ctx.pipelineId || 0);
        const gateRunId = Number(ctx.gateRunId || 0);
        if (!pipelineId || !params.resourceId) return true;
        const pipeModel = (await this.app.db
          .getRepository(CI_PIPELINES_COLLECTION)
          .findOne({ filterByTk: pipelineId })) as Model | null;
        if (!pipeModel) return false;
        const removed = await this.containerService.cleanupContainer(
          pipeModel.toJSON() as CiPipelineRecord,
          params.resourceId,
        );
        if (removed && gateRunId > 0) {
          await this.app.db
            .getRepository(CI_GATE_RUNS_COLLECTION)
            .update({
              filter: { id: gateRunId, ephemeralContainerId: params.resourceId },
              values: { ephemeralContainerId: null },
            })
            .catch(() => undefined);
        }
        return removed;
      },
    });

    svc.registerRunnerLauncher('portainer_ephemeral', createAdapter('portainer_ephemeral'));
    svc.registerRunnerLauncher('cluster_ephemeral', createAdapter('cluster_ephemeral'));
    this.launchersRegistered = true;
  }

  private async runWithLock<T>(
    lockKey: string,
    ttlMs: number,
    work: () => Promise<T>,
    timeoutMs = 15_000,
  ): Promise<T | undefined> {
    const runLocallySerialized = async (): Promise<T> => {
      const prev = this.localLocks.get(lockKey) ?? Promise.resolve();
      const next = prev.catch(() => undefined).then(() => work());
      const settled = next
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => {
          if (this.localLocks.get(lockKey) === settled) {
            this.localLocks.delete(lockKey);
          }
        });
      this.localLocks.set(lockKey, settled);
      return next;
    };

    const lockManager = (this.app as unknown as { lockManager?: LockManagerLike }).lockManager;
    if (!lockManager?.tryAcquire) {
      return runLocallySerialized();
    }
    let handle: LockHandleLike | null = null;
    try {
      handle = await lockManager.tryAcquire(lockKey, timeoutMs);
    } catch {
      return undefined;
    }
    if (!handle) return undefined;
    return handle.runExclusive(runLocallySerialized, ttlMs);
  }

  async assertValidPipelineConfiguration(values: Partial<CiPipelineRecord>): Promise<void> {
    if (values.runnerBackend === 'cluster_ephemeral' && values.enabled !== false) {
      if (!this.containerService.clusterRunnerAvailable) {
        throw Object.assign(new Error('Cluster Manager must provide an isolated one-shot runner'), { status: 400 });
      }
      if (values.deployGateMode && values.deployGateMode !== 'none') {
        throw Object.assign(new Error('Cluster runners can only be used for testing'), { status: 400 });
      }
    }
    const gateMode = values.deployGateMode ?? 'none';
    const portainerPipelineId = values.portainerPipelineId ? Number(values.portainerPipelineId) : 0;
    if (gateMode !== 'none' && portainerPipelineId > 0 && this.hasCollection(PORTAINER_PIPELINES_COLLECTION)) {
      const linked = (await this.app.db
        .getRepository(PORTAINER_PIPELINES_COLLECTION)
        .findOne({ filterByTk: portainerPipelineId })) as Model | null;
      if (linked && Boolean(linked.get('deployEnabled'))) {
        const err = new Error(
          `Linked Portainer Git Pipeline #${portainerPipelineId} has deployEnabled=true. Quality Gate pipelines require a build-only Portainer pipeline (deployEnabled=false) so runtime promotion cannot bypass the CI gate.`,
        ) as Error & { status?: number };
        err.status = 400;
        throw err;
      }
    }
  }

  async provisionManagedWorkflow(): Promise<WorkflowModel | null> {
    if (!this.workflow) return null;

    const provisioned = await this.runWithLock(
      'workflow-ci:provision',
      60_000,
      async () => {
        const wfRepo = this.app.db.getRepository('workflows');
        const revisions = (await wfRepo.find({
          filter: { key: CI_MANAGED_WORKFLOW_KEY },
          sort: ['-id'],
        })) as WorkflowModel[];

        const activeRev = revisions.find((r) => Boolean(r.get('enabled')));
        if (activeRev) {
          const opts = activeRev.get('options');
          const marker = isPlainRecord(opts) ? opts[CI_WORKFLOW_TEMPLATE_MARKER] : null;
          if (isPlainRecord(marker) && marker.templateVersion === CI_WORKFLOW_TEMPLATE_VERSION) {
            return activeRev;
          }
        }

        const matchingInactive = revisions.find((r) => {
          const opts = r.get('options');
          const marker = isPlainRecord(opts) ? opts[CI_WORKFLOW_TEMPLATE_MARKER] : null;
          return isPlainRecord(marker) && marker.templateVersion === CI_WORKFLOW_TEMPLATE_VERSION;
        });
        if (matchingInactive) {
          await this.app.db.sequelize.transaction(async (transaction) => {
            await wfRepo.update({
              filter: { key: CI_MANAGED_WORKFLOW_KEY },
              values: { enabled: false, current: false },
              transaction,
            });
            await matchingInactive.update({ enabled: true, current: true }, { transaction });
          });
          return matchingInactive;
        }

        return this.app.db.sequelize.transaction(async (transaction) => {
          if (revisions.length > 0) {
            await wfRepo.update({
              filter: { key: CI_MANAGED_WORKFLOW_KEY },
              values: { enabled: false, current: false },
              transaction,
            });
          }

          const created = (await wfRepo.create({
            values: {
              key: CI_MANAGED_WORKFLOW_KEY,
              current: true,
              title: 'CI Testing, Triage & Quality Gate Pipeline',
              type: 'collection',
              sync: false,
              enabled: false,
              config: {
                collection: CI_GATE_RUNS_COLLECTION,
                mode: 1,
                condition: { workflowKey: { $eq: CI_MANAGED_WORKFLOW_KEY } },
              },
              // No workflow timeout: an approval may wait for days. reconcile() times out the automated stages.
              options: {
                [CI_WORKFLOW_TEMPLATE_MARKER]: {
                  managed: true,
                  templateVersion: CI_WORKFLOW_TEMPLATE_VERSION,
                },
              },
            },
            transaction,
          })) as WorkflowModel;

          const nodeDefs = [
            {
              key: 'ci_dispatch',
              type: CI_INSTRUCTIONS.dispatchRun,
              title: '1. Dispatch Test Run, QA Stack Lease & Runner',
              config: {},
            },
            {
              key: 'ci_triage',
              type: CI_INSTRUCTIONS.aiTriage,
              title: '2. AI Root-Cause Failure Triage & Agent Loop',
              config: {},
            },
            {
              key: 'ci_feedback',
              type: CI_INSTRUCTIONS.publishGitFeedback,
              title: '3. Publish Git Commit Status, Sticky PR Comment & Review Context',
              config: {},
            },
            {
              key: 'ci_wait_approval',
              type: CI_INSTRUCTIONS.waitApproval,
              title: '4. Await Authorized QA Baseline Approval (gateApproverIds)',
              config: {},
            },
            {
              key: 'ci_promote',
              type: CI_INSTRUCTIONS.promoteDeploy,
              title: '5. Enforce Pre-Deploy Quality Gate, Promote & Verify Rollout',
              config: {},
            },
          ];

          let previousNode: Awaited<ReturnType<WorkflowModel['createNode']>> | null = null;
          for (const def of nodeDefs) {
            const node = await created.createNode(
              {
                ...def,
                upstreamId: previousNode?.id ?? null,
              },
              { transaction },
            );
            if (previousNode) {
              await previousNode.update({ downstreamId: node.id }, { transaction });
            }
            previousNode = node;
          }

          await created.update({ enabled: true }, { transaction });
          return created;
        });
      },
      30_000,
    );

    if (provisioned) return provisioned;
    return (await this.app.db.getRepository('workflows').findOne({
      filter: { key: CI_MANAGED_WORKFLOW_KEY, enabled: true },
    })) as WorkflowModel | null;
  }

  private triggerReconcileTick(): void {
    if (this.stopping || this.reconciling) return;
    this.reconciling = this.reconcile()
      .catch((error) => {
        this.app.logger?.warn?.('[plugin-workflow-ci] Reconcile tick error', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        this.reconciling = null;
      });
  }

  private triggerMrPollTick(): void {
    if (this.stopping || this.pollingMrs) return;
    this.pollingMrs = this.pollDueMergeRequests()
      .then(() => undefined)
      .catch((error) => {
        this.app.logger?.warn?.('[plugin-workflow-ci] MR poll tick error', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        this.pollingMrs = null;
      });
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.ensureLaunchersRegistered();
    await this.provisionManagedWorkflow();
    if (!this.reconcileTimer && this.workflow) {
      this.reconcileTimer = setInterval(() => {
        this.triggerReconcileTick();
      }, CI_RECONCILE_INTERVAL_MS);
      this.reconcileTimer.unref?.();
    }

    if (!this.mrPollTimer) {
      this.mrPollTimer = setInterval(() => {
        this.triggerMrPollTick();
      }, CI_MR_POLL_INTERVAL_MS);
      this.mrPollTimer.unref?.();
    }

    if (!this.startupCatchUpTimer) {
      this.startupCatchUpTimer = setTimeout(() => {
        this.startupCatchUpTimer = null;
        if (this.stopping) return;
        if (this.workflow) {
          this.triggerReconcileTick();
        }
        this.triggerMrPollTick();
      }, CiGateWorkflowService.STARTUP_CATCHUP_DELAY_MS);
      this.startupCatchUpTimer.unref?.();
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.startupCatchUpTimer) {
      clearTimeout(this.startupCatchUpTimer);
      this.startupCatchUpTimer = null;
    }
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    if (this.mrPollTimer) {
      clearInterval(this.mrPollTimer);
      this.mrPollTimer = null;
    }
    if (this.reconciling) await this.reconciling.catch(() => undefined);
    if (this.pollingMrs) await this.pollingMrs.catch(() => undefined);
    if (this.activeTasks.size > 0) {
      await Promise.allSettled([...this.activeTasks]);
    }
  }

  private async invalidateOrSupersedePriorGateRun(
    staleModel: Model,
    supersededByCommitSha: string,
    reason: string,
  ): Promise<void> {
    const stale = staleModel.toJSON() as CiGateRunRecord;
    const pendingJobId = stale.pendingJobId;
    const wasWaitingApproval = stale.state === 'waiting_approval' || stale.approvalState === 'pending';
    const prevRecord = isPlainRecord(stale.approvalRecord) ? stale.approvalRecord : {};
    const nextApprovalState: CiApprovalState = wasWaitingApproval
      ? 'invalidated'
      : stale.approvalState ?? 'not_required';
    const nextDeployOutcome: CiDeployOutcome =
      stale.eventType === 'pre_deploy_gate' && stale.deployOutcome === 'pending'
        ? 'blocked'
        : stale.deployOutcome ?? 'not_applicable';

    const logs = this.appendGateLog(
      stale.logs,
      'SUPERSEDED',
      `${reason} (newer sha=${supersededByCommitSha.slice(0, 12)})`,
    );
    const startedMs = stale.startedAt ? new Date(stale.startedAt).getTime() : Date.now();

    await staleModel.update({
      state: 'canceled',
      approvalState: nextApprovalState,
      ...(wasWaitingApproval
        ? {
            approvalRecord: {
              ...prevRecord,
              invalidatedAt: new Date().toISOString(),
              invalidatedReason: reason,
              invalidatedByCommitSha: supersededByCommitSha,
            },
          }
        : {}),
      deployOutcome: nextDeployOutcome,
      pendingJobId: null,
      errorMessage: reason,
      logs,
      finishedAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedMs),
    });

    if (stale.testRunId && !wasWaitingApproval) {
      await this.getTestManagerService()?.cancelRun?.(Number(stale.testRunId), reason);
    }
    if (pendingJobId && wasWaitingApproval) await this.completeManualTasks(pendingJobId);
    if (stale.testRunId && wasWaitingApproval) {
      await this.updateTestRunFields(stale.testRunId, { ciGateStatus: 'gate_blocked' });
    }

    if (pendingJobId) {
      await this.settleJobExclusively(pendingJobId, JOB_STATUS.RESOLVED, {
        gateRunId: stale.id,
        canceled: true,
        invalidated: wasWaitingApproval,
        reason,
      });
    }
  }

  async rerunReleaseBuild(gateRunId: number): Promise<CiGateRunRecord> {
    const { gateRun, pipeline, testRun } = await this.loadGateContext(gateRunId);
    const metrics = isPlainRecord(testRun?.summaryMetrics) ? testRun.summaryMetrics : {};
    if (
      gateRun.eventType !== 'pre_deploy_gate' ||
      gateRun.state !== 'failed' ||
      gateRun.deployOutcome !== 'blocked' ||
      gateRun.promotionStartedAt ||
      !gateRun.buildRunId ||
      testRun?.stage !== 'completed' ||
      !Number(metrics.flaky) ||
      Number(metrics.failed) > 0 ||
      (Number(metrics.diffMismatch) > 0 && testRun.verdictReasonCode !== 'FLAKY_RECOVERED')
    ) {
      throw Object.assign(new Error('Only a blocked release with recovered flaky cases can be rerun'), { status: 409 });
    }
    const operationId = `full-rerun:${gateRun.id}`;
    const latest = await this.app.db.getRepository(CI_GATE_RUNS_COLLECTION).findOne({
      filter: { pipelineId: gateRun.pipelineId, eventType: 'pre_deploy_gate', branch: gateRun.branch },
      sort: ['-id'],
    });
    if (latest?.get('operationId') === operationId) return latest.toJSON() as CiGateRunRecord;
    if (Number(latest?.get('id')) !== Number(gateRun.id)) {
      throw Object.assign(new Error('A newer release has superseded this build'), { status: 409 });
    }
    await this.verifyReleaseCandidate(pipeline, gateRun);
    return this.enqueueGateRun({
      pipelineId: pipeline.id,
      eventType: 'pre_deploy_gate',
      operationId,
      branch: gateRun.branch,
      commitSha: gateRun.commitSha,
      buildRunId: gateRun.buildRunId,
      commitMessage: gateRun.commitMessage,
    });
  }

  async enqueueGateRun(params: {
    pipelineId: number;
    eventType: CiEventType;
    branch: string;
    targetBranch?: string | null;
    commitSha: string;
    baseSha?: string | null;
    commitMessage?: string | null;
    mrIid?: number | null;
    buildRunId?: number | null;
    operationId?: string | null;
  }): Promise<CiGateRunRecord> {
    if (this.stopping) {
      const err = new Error('CI Gate service is shutting down') as Error & { status?: number };
      err.status = 503;
      throw err;
    }
    const flow = await this.provisionManagedWorkflow();
    if (!flow || !flow.get('enabled')) {
      const err = new Error(`Managed CI workflow "${CI_MANAGED_WORKFLOW_KEY}" is unavailable`) as Error & {
        status?: number;
      };
      err.status = 503;
      throw err;
    }

    const pipelineModel = (await this.app.db
      .getRepository(CI_PIPELINES_COLLECTION)
      .findOne({ filterByTk: params.pipelineId })) as Model | null;
    if (!pipelineModel) {
      const err = new Error(`CI Pipeline #${params.pipelineId} not found`) as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    const pipeline = pipelineModel.toJSON() as CiPipelineRecord;
    if (!pipeline.enabled) throw new Error('Cannot enqueue a disabled CI pipeline');
    const cleanBranch = (params.branch || 'main').trim();
    const cleanSha = (params.commitSha || 'HEAD').trim();
    const cleanOpId = params.operationId ? String(params.operationId).trim() : null;

    const deliveryKey =
      params.eventType === 'manual' || (params.eventType === 'hot_reload_smoke' && !cleanOpId)
        ? null
        : createHash('sha256')
            .update(
              canonicalJson([
                pipeline.id,
                pipeline.gitRepositoryId,
                params.eventType,
                cleanOpId || params.mrIid || cleanBranch,
                cleanOpId || cleanSha,
                params.buildRunId ?? null,
              ]),
            )
            .digest('hex');
    const lockedResult = await this.runWithLock(
      `workflow-ci:enqueue:${pipeline.id}`,
      30_000,
      async () => {
        const gateRepo = this.app.db.getRepository(CI_GATE_RUNS_COLLECTION);

        // 1. Strict Deduplication by operationId (for cluster hot-reload smoke) or (pipelineId, eventType, commitSha)
        if (cleanOpId) {
          const dupOp = (await gateRepo.findOne({
            filter: {
              pipelineId: pipeline.id,
              eventType: params.eventType,
              operationId: cleanOpId,
            },
            sort: ['-id'],
          })) as Model | null;
          if (dupOp) {
            return dupOp.toJSON() as CiGateRunRecord;
          }
        } else if (params.eventType !== 'manual') {
          const dupSha = (await gateRepo.findOne({
            filter: {
              pipelineId: pipeline.id,
              eventType: params.eventType,
              commitSha: cleanSha,
              gitRepositoryId: pipeline.gitRepositoryId ?? null,
              ...(params.buildRunId ? { buildRunId: params.buildRunId } : {}),
              ...(params.mrIid ? { mrIid: params.mrIid } : { branch: cleanBranch }),
            },
            sort: ['-id'],
          })) as Model | null;
          if (dupSha) {
            return dupSha.toJSON() as CiGateRunRecord;
          }
        }

        // 2. Check active / waiting_approval runs on the same branch or MR
        if (params.eventType !== 'manual' && params.eventType !== 'hot_reload_smoke') {
          const activeOnScope = (await gateRepo.find({
            filter: {
              pipelineId: pipeline.id,
              state: { $in: ['queued', 'running_ci', 'triaging', 'publishing_feedback', 'waiting_approval'] },
              eventType: params.eventType,
              gitRepositoryId: pipeline.gitRepositoryId ?? null,
              ...(params.mrIid ? { mrIid: params.mrIid } : { branch: cleanBranch }),
            },
            sort: ['-id'],
          })) as Model[];

          if (activeOnScope.length > 0) {
            const newestActive = activeOnScope[0].toJSON() as CiGateRunRecord;

            if (
              params.eventType === 'merge_request' &&
              params.mrIid &&
              pipeline.gitRepositoryId &&
              newestActive.commitSha !== cleanSha
            ) {
              const head = await this.gitFeedbackService.mergeRequestHead(pipeline.gitRepositoryId, params.mrIid);
              if (head && head !== cleanSha) return newestActive;
            }

            // Guard against late/out-of-order webhook delivery for an older commit when remote HEAD is already newestActive.commitSha
            if (
              newestActive.commitSha !== cleanSha &&
              pipeline.gitRepositoryId &&
              (params.eventType === 'push' || params.eventType === 'pre_deploy_gate')
            ) {
              const headCheck = await this.gitFeedbackService.verifyBranchHeadSha({
                gitRepositoryId: pipeline.gitRepositoryId,
                branch: cleanBranch,
                expectedSha: cleanSha,
              });
              if (
                headCheck.configured &&
                !headCheck.verified &&
                headCheck.actualHeadSha &&
                headCheck.actualHeadSha === newestActive.commitSha
              ) {
                const ignoredStale = (await gateRepo.create({
                  values: {
                    pipelineId: pipeline.id,
                    tenantId: pipeline.tenantId,
                    buildRunId: params.buildRunId ?? null,
                    gitRepositoryId: pipeline.gitRepositoryId ?? null,
                    eventType: params.eventType,
                    branch: cleanBranch,
                    targetBranch: params.targetBranch ?? null,
                    commitSha: cleanSha,
                    baseSha: params.baseSha ?? null,
                    commitMessage: params.commitMessage ?? null,
                    mrIid: params.mrIid ?? null,
                    state: 'canceled',
                    approvalState: 'not_required',
                    deployOutcome: 'blocked',
                    errorMessage: `Ignored out-of-order stale commit ${cleanSha.slice(
                      0,
                      12,
                    )} because branch HEAD is already ${newestActive.commitSha.slice(0, 12)}`,
                    finishedAt: new Date().toISOString(),
                    durationMs: 0,
                  },
                })) as Model;
                return ignoredStale.toJSON() as CiGateRunRecord;
              }
            }

            // Newer commit arrived -> invalidate any prior waiting_approval run (and supersede queued/running_ci) BEFORE starting new run
            let invalidatedAny = false;
            for (const staleModel of activeOnScope) {
              const staleSha = String(staleModel.get('commitSha') || '');
              if (
                staleSha === cleanSha &&
                (!params.buildRunId || Number(staleModel.get('buildRunId')) === params.buildRunId)
              )
                continue;
              const staleState = String(staleModel.get('state') || '');
              if (staleState === 'waiting_approval' || staleState === 'queued' || staleState === 'running_ci') {
                await this.invalidateOrSupersedePriorGateRun(
                  staleModel,
                  cleanSha,
                  staleState === 'waiting_approval'
                    ? 'Pending approval invalidated by newer commit on branch/PR'
                    : 'Superseded by newer commit on branch/PR',
                );
                invalidatedAny = true;
              }
            }
            if (invalidatedAny) {
              await new Promise<void>((resolve) => setTimeout(resolve, 25));
            }
          }
        }

        const initialDeployOutcome: CiDeployOutcome =
          params.eventType === 'pre_deploy_gate' && pipeline.deployGateMode !== 'none' ? 'pending' : 'not_applicable';

        const created = (await gateRepo
          .create({
            values: {
              pipelineId: pipeline.id,
              tenantId: pipeline.tenantId,
              buildRunId: params.buildRunId ?? null,
              operationId: cleanOpId,
              deliveryKey,
              releaseConfigHash: releaseConfigHash(pipeline),
              gitRepositoryId: pipeline.gitRepositoryId ?? null,
              eventType: params.eventType,
              branch: cleanBranch,
              targetBranch: params.targetBranch ?? null,
              commitSha: cleanSha,
              baseSha: params.baseSha ?? null,
              commitMessage: params.commitMessage ?? null,
              mrIid: params.mrIid ?? null,
              workflowKey: String(flow.get('key')),
              workflowId: Number(flow.get('id')),
              state: 'queued',
              approvalState: 'not_required',
              deployOutcome: initialDeployOutcome,
            },
          })
          .catch(async (error) => {
            if (deliveryKey) {
              const duplicate = await gateRepo.findOne({ filter: { deliveryKey } });
              if (duplicate) return duplicate;
            }
            throw error;
          })) as Model;
        return created.toJSON() as CiGateRunRecord;
      },
      20_000,
    );

    if (!lockedResult) {
      throw new Error(`Timed out acquiring enqueue lock for CI Pipeline #${pipeline.id}`);
    }
    return lockedResult;
  }

  private async loadGateContext(gateRunId: number): Promise<{
    gateModel: Model;
    gateRun: CiGateRunRecord;
    pipelineModel: Model;
    pipeline: CiPipelineRecord;
    testRun: Record<string, unknown> | null;
  }> {
    const gateModel = (await this.app.db
      .getRepository(CI_GATE_RUNS_COLLECTION)
      .findOne({ filterByTk: gateRunId })) as Model | null;
    if (!gateModel) {
      throw new Error(`CI Gate Run #${gateRunId} not found`);
    }
    const gateRun = gateModel.toJSON() as CiGateRunRecord;
    const pipelineModel = (await this.app.db
      .getRepository(CI_PIPELINES_COLLECTION)
      .findOne({ filterByTk: gateRun.pipelineId })) as Model | null;
    if (!pipelineModel) {
      throw new Error(`CI Pipeline #${gateRun.pipelineId} not found`);
    }
    const pipeline = pipelineModel.toJSON() as CiPipelineRecord;

    let testRun: Record<string, unknown> | null;
    if (gateRun.testRunId) {
      testRun = await this.fetchTestRun(gateRun.testRunId);
    } else {
      testRun = null;
    }

    return { gateModel, gateRun, pipelineModel, pipeline, testRun };
  }

  private async resolveBuildProvenance(
    pipeline: CiPipelineRecord,
    gateRun: CiGateRunRecord,
  ): Promise<BuildProvenanceInput | null> {
    const services = pipeline.qaAppServices ?? [];
    if (
      !pipeline.gitRepositoryId ||
      !pipeline.portainerPipelineId ||
      !pipeline.qaStackId ||
      !pipeline.qaEndpointId ||
      !services.length ||
      !gateRun.commitSha?.trim() ||
      Number(gateRun.gitRepositoryId ?? pipeline.gitRepositoryId) !== Number(pipeline.gitRepositoryId) ||
      !this.hasCollection(PORTAINER_PIPELINE_RUNS_COLLECTION)
    ) {
      return null;
    }
    const runsRepo = this.app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION);
    let buildModel: Model | null = null;
    if (gateRun.buildRunId) {
      buildModel = (await runsRepo.findOne({ filterByTk: gateRun.buildRunId })) as Model | null;
    } else {
      buildModel = (await runsRepo.findOne({
        filter: {
          pipelineId: pipeline.portainerPipelineId,
          gitRepositoryId: pipeline.gitRepositoryId,
          branch: gateRun.branch,
          deployEnabled: false,
          commitSha: gateRun.commitSha,
          state: 'succeeded',
        },
        sort: ['-id'],
      })) as Model | null;
    }
    if (
      !buildModel ||
      buildModel.get('state') !== 'succeeded' ||
      buildModel.get('deployEnabled') !== false ||
      Number(buildModel.get('pipelineId')) !== Number(pipeline.portainerPipelineId) ||
      String(buildModel.get('commitSha')) !== gateRun.commitSha ||
      String(buildModel.get('branch')) !== gateRun.branch ||
      Number(buildModel.get('gitRepositoryId')) !== Number(pipeline.gitRepositoryId)
    )
      return null;

    const buildRes = isPlainRecord(buildModel.get('buildResult'))
      ? (buildModel.get('buildResult') as Record<string, unknown>)
      : {};
    const commitSha = String(buildModel.get('commitSha'));
    const resolvedImageTag = String(buildRes.resolvedImageTag ?? '').trim();
    if (
      !resolvedImageTag ||
      (buildRes.buildRunId != null && Number(buildRes.buildRunId) !== Number(buildModel.get('id'))) ||
      (buildRes.gitRepositoryId != null && Number(buildRes.gitRepositoryId) !== Number(pipeline.gitRepositoryId)) ||
      (buildRes.commitSha != null && buildRes.commitSha !== commitSha)
    )
      return null;

    const rawArtifacts = Array.isArray(buildRes.serviceArtifacts) ? buildRes.serviceArtifacts : [];
    const build: BuildProvenanceInput = {
      buildRunId: Number(buildModel.get('id')),
      dbBackwardCompatible: buildRes.dbBackwardCompatible === true,
      commitSha,
      resolvedImageTag,
      imageTagEnvName: typeof buildRes.imageTagEnvName === 'string' ? buildRes.imageTagEnvName : null,
      dockerDaemonId: typeof buildRes.dockerDaemonId === 'string' ? buildRes.dockerDaemonId : null,
      serviceArtifacts: rawArtifacts
        .filter(isPlainRecord)
        .filter((a) => typeof a.serviceName === 'string' && pipeline.qaAppServices?.includes(a.serviceName))
        .map((a) => ({
          serviceName: typeof a.serviceName === 'string' ? a.serviceName : undefined,
          imageRef: String(a.imageRef || ''),
          repository: String(a.repository || ''),
          tag: String(a.tag || resolvedImageTag),
          imageConfigId: typeof a.imageConfigId === 'string' ? a.imageConfigId : null,
          repoDigest: typeof a.repoDigest === 'string' ? a.repoDigest : null,
          architecture: typeof a.architecture === 'string' ? a.architecture : null,
          os: typeof a.os === 'string' ? a.os : null,
        }))
        .filter((a) => Boolean(a.imageRef)),
    };
    const artifacts = build.serviceArtifacts ?? [];
    if (
      artifacts.length !== services.length ||
      !services.every((service) => artifacts.filter((item) => item.serviceName === service).length === 1) ||
      artifacts.some(
        (item) =>
          !item.repository ||
          (item.repoDigest
            ? !item.repoDigest.startsWith(`${item.repository}@sha256:`) ||
              !/@sha256:[0-9a-f]{64}$/.test(item.repoDigest)
            : !build.dockerDaemonId ||
              !item.imageConfigId ||
              !/^sha256:[0-9a-f]{64}$/.test(item.imageConfigId) ||
              item.imageRef !== `${item.repository}:${item.tag}`),
      )
    ) {
      return null;
    }
    return build;
  }

  private matchesTestedBuild(
    pipeline: CiPipelineRecord,
    gate: CiGateRunRecord,
    build: BuildProvenanceInput,
    testRun: Record<string, unknown>,
  ): boolean {
    const manifest = isPlainRecord(testRun.frozenManifest) ? testRun.frozenManifest : {};
    const snapshot = isPlainRecord(testRun.environmentSnapshot) ? testRun.environmentSnapshot : {};
    const qa = isPlainRecord(snapshot.qaVerification) ? snapshot.qaVerification : {};
    const containers = Array.isArray(qa.verifiedContainers) ? qa.verifiedContainers.filter(isPlainRecord) : [];
    const expected = Array.isArray(manifest.expectedServiceImages)
      ? manifest.expectedServiceImages.filter(isPlainRecord)
      : [];
    const artifacts = build.serviceArtifacts ?? [];
    return (
      testRun.stage === 'completed' &&
      Number(manifest.pipelineId) === Number(pipeline.id) &&
      Number(manifest.tenantId) === Number(pipeline.tenantId) &&
      Number(manifest.gitRepositoryId) === Number(pipeline.gitRepositoryId) &&
      Number(manifest.buildRunId) === build.buildRunId &&
      Number(gate.buildRunId) === build.buildRunId &&
      manifest.gitCommitSha === gate.commitSha &&
      Number(qa.stackId) === Number(pipeline.qaStackId) &&
      Number(qa.endpointId) === Number(pipeline.qaEndpointId) &&
      expected.length === artifacts.length &&
      artifacts.length > 0 &&
      artifacts.every((image) => {
        const replicas = containers.filter((item) => item.serviceName === image.serviceName);
        return (
          expected.some(
            (item) =>
              item.serviceName === image.serviceName &&
              item.imageRef === image.imageRef &&
              item.repoDigest === image.repoDigest &&
              item.imageConfigId === image.imageConfigId,
          ) &&
          replicas.length > 0 &&
          replicas.every(
            (item) =>
              item.healthy === true &&
              (image.repoDigest
                ? item.repoDigest === image.repoDigest
                : item.imageConfigId === image.imageConfigId && qa.dockerDaemonId === build.dockerDaemonId),
          )
        );
      })
    );
  }

  private canPublishSuccess = async (
    pipeline: CiPipelineRecord,
    gate: CiGateRunRecord,
    testRun: Record<string, unknown> | null,
  ): Promise<boolean> => {
    if (!testRun || testRun.stage !== 'completed') return false;
    const manifest = isPlainRecord(testRun.frozenManifest) ? testRun.frozenManifest : {};
    // An external report without an application stack makes no claim about a Portainer image.
    if (
      gate.eventType !== 'pre_deploy_gate' &&
      !gate.buildRunId &&
      !pipeline.portainerPipelineId &&
      !pipeline.qaStackId &&
      !manifest.qaStackBinding &&
      !manifest.externalLauncherBackend &&
      pipeline.runnerBackend !== 'portainer_ephemeral' &&
      pipeline.runnerBackend !== 'cluster_ephemeral'
    ) {
      return true;
    }
    // Never associate a build with a completed test after the fact.
    if (!gate.buildRunId) return false;
    const build = await this.resolveBuildProvenance(pipeline, gate);
    return Boolean(build && this.matchesTestedBuild(pipeline, gate, build, testRun));
  };

  private async verifyReleaseCandidate(
    pipeline: CiPipelineRecord,
    gate: CiGateRunRecord,
    testRun?: Record<string, unknown> | null,
  ) {
    const services = pipeline.qaAppServices ?? [];
    if (pipeline.runnerBackend === 'cluster_ephemeral') {
      throw new Error('Cluster runners are test-only until production rollout verification is available');
    }
    if (
      !pipeline.enabled ||
      pipeline.promotionHalted ||
      !pipeline.gitRepositoryId ||
      !pipeline.portainerPipelineId ||
      !gate.buildRunId ||
      !pipeline.qaStackId ||
      !pipeline.qaEndpointId ||
      !pipeline.deployStackId ||
      !pipeline.deployEndpointId ||
      !services.length ||
      !pipeline.protectedBranches?.length ||
      !this.isBranchAllowedForProduction(gate.branch, pipeline) ||
      gate.releaseConfigHash !== releaseConfigHash(pipeline) ||
      (Number(pipeline.qaStackId) === Number(pipeline.deployStackId) &&
        Number(pipeline.qaInstanceId ?? pipeline.portainerInstanceId) ===
          Number(pipeline.deployInstanceId ?? pipeline.portainerInstanceId)) ||
      (pipeline.deployGateMode === 'manual_on_diff_mismatch' && !pipeline.gateApproverIds?.length)
    ) {
      throw new Error('Release configuration is incomplete, changed, or halted');
    }
    const linked = await this.app.db
      .getRepository(PORTAINER_PIPELINES_COLLECTION)
      .findOne({ filterByTk: pipeline.portainerPipelineId });
    if (
      linked?.get('deployEnabled') !== false ||
      Number(linked.get('gitRepositoryId')) !== Number(pipeline.gitRepositoryId) ||
      linked.get('branch') !== gate.branch ||
      (linked.get('lastKnownSha') && linked.get('lastKnownSha') !== gate.commitSha)
    ) {
      throw new Error('Release is not the current build-only pipeline head');
    }
    if (
      !(await this.gitFeedbackService.verifyMergedRelease({
        gitRepositoryId: pipeline.gitRepositoryId,
        branch: gate.branch,
        expectedSha: gate.commitSha,
      }))
    )
      throw new Error('Unable to verify a merged commit at the protected release branch head');
    const newer = await this.app.db.getRepository(PORTAINER_PIPELINE_RUNS_COLLECTION).findOne({
      filter: {
        pipelineId: pipeline.portainerPipelineId,
        branch: gate.branch,
        state: 'succeeded',
        deployEnabled: false,
        id: { $gt: gate.buildRunId },
      },
      fields: ['id'],
    });
    if (newer) throw new Error('A newer successful build superseded this release');
    const build = await this.resolveBuildProvenance(pipeline, gate);
    if (!build) {
      throw new Error('Missing or ambiguous application image receipt for the release build');
    }
    if (testRun !== undefined) {
      const manifest = isPlainRecord(testRun?.frozenManifest) ? testRun.frozenManifest : {};
      const snapshot = isPlainRecord(testRun?.environmentSnapshot) ? testRun.environmentSnapshot : {};
      const metrics = isPlainRecord(testRun?.summaryMetrics) ? testRun.summaryMetrics : {};
      if (
        !testRun ||
        !this.matchesTestedBuild(pipeline, gate, build, testRun) ||
        testRun.parentRunId ||
        !testRun.ephemeralSchemaName ||
        !manifest.requireScopedToken ||
        !Array.isArray(manifest.requiredCaseIds) ||
        !manifest.requiredCaseIds.length ||
        Number(metrics.failed) !== 0 ||
        Number(metrics.flaky) !== 0 ||
        snapshot.flakyRetryPending
      ) {
        throw new Error('Release evidence does not match the verified application build and QA environment');
      }
      const versions: Record<string, number> = {};
      const baseline = isPlainRecord(snapshot.baselineApproval) ? snapshot.baselineApproval : {};
      if (gate.approvalState === 'approved' && !this.hasRecordedApproval(testRun, gate.id)) {
        throw new Error('QA approval was not committed for this release');
      }
      for (const source of [
        manifest.datasetBaselineVersions,
        gate.approvalState === 'approved' ? baseline.approvedBaselineVersions : null,
      ]) {
        if (isPlainRecord(source)) for (const [key, value] of Object.entries(source)) versions[key] = Number(value);
      }
      const check = await this.verifyFrozenDatasetBaselinesUnchanged(pipeline.tenantId, versions, {
        ...(isPlainRecord(manifest.datasetBaselineDigests) ? manifest.datasetBaselineDigests : {}),
        ...(gate.approvalState === 'approved' && isPlainRecord(baseline.approvedBaselineDigests)
          ? baseline.approvedBaselineDigests
          : {}),
      });
      if (!check.ok) throw new Error(check.detail);
    }
    return build;
  }

  public fetchTestRun = async (testRunId: number): Promise<Record<string, unknown> | null> => {
    const service = this.getTestManagerService();
    return service.getRunById ? service.getRunById(testRunId) : null;
  };

  private async updateTestRunFields(testRunId: number, values: Record<string, unknown>): Promise<void> {
    const service = this.getTestManagerService();
    if (!service.updateRunFields || !(await service.updateRunFields(testRunId, values))) {
      throw new Error(`Authoritative test run #${testRunId} is unavailable`);
    }
  }

  private appendGateLog(existing: string | null | undefined, stage: string, line: string): string {
    const entry = `${new Date().toISOString()} [${stage}] ${line}`;
    return existing ? `${existing}\n${entry}`.slice(-120_000) : entry;
  }

  async runDispatchStage(
    gateRunId: number,
    meta: { workflowId?: number; executionId?: number; jobId?: number; signal?: AbortSignal },
  ): Promise<{ waitingTestRun: boolean; payload: Record<string, unknown> }> {
    const { gateModel, gateRun, pipeline } = await this.loadGateContext(gateRunId);
    if (gateRun.state === 'canceled') {
      return { waitingTestRun: false, payload: { gateRunId, canceled: true } };
    }
    if (pipeline.runnerBackend === 'cluster_ephemeral') {
      await this.assertValidPipelineConfiguration(pipeline);
    }
    const tmService = this.getTestManagerService();
    const workbenchUrl = gateReviewUrl(gateRun);

    let logs = this.appendGateLog(
      gateRun.logs,
      'DISPATCH',
      `Starting CI Gate Run #${gateRun.id} for branch="${gateRun.branch}" sha="${gateRun.commitSha.slice(0, 12)}"`,
    );

    await gateModel.update({
      workflowId: meta.workflowId ?? gateRun.workflowId ?? null,
      executionId: meta.executionId ?? gateRun.executionId ?? null,
      pendingJobId: meta.jobId ?? null,
      state: 'running_ci',
      startedAt: gateRun.startedAt || new Date().toISOString(),
      logs,
    });

    if (pipeline.publishCommitStatus) {
      const statusRes = await this.gitFeedbackService.publishCommitStatus({
        gateRunId: gateRun.id,
        pipelineId: pipeline.id,
        gitRepositoryId: gateRun.gitRepositoryId ?? pipeline.gitRepositoryId,
        commitSha: gateRun.commitSha,
        branch: gateRun.branch,
        state: 'pending',
        context: pipeline.statusContext || 'nocobase/ci-test-manager',
        description: `CI test run in progress on branch ${gateRun.branch}`,
        targetUrl: workbenchUrl,
      });
      logs = this.appendGateLog(logs, 'GIT_STATUS', statusRes.detail);
      await gateModel.update({
        commitStatusState: statusRes.published ? 'pending' : null,
        gitFeedbackSyncState: statusRes.published ? 'synced' : statusRes.queuedRetry ? 'retrying' : 'not_applicable',
        logs,
      });
    }

    const buildProv =
      gateRun.eventType === 'pre_deploy_gate'
        ? await this.verifyReleaseCandidate(pipeline, gateRun)
        : gateRun.eventType === 'push' || gateRun.eventType === 'merge_request'
          ? await this.resolveBuildProvenance(pipeline, gateRun)
          : null;
    if (buildProv && !gateRun.buildRunId) {
      await gateModel.update({ buildRunId: buildProv.buildRunId });
    }

    const qaStackBinding =
      pipeline.qaStackId && pipeline.qaEndpointId
        ? {
            instanceId: pipeline.qaInstanceId ?? pipeline.portainerInstanceId ?? null,
            endpointId: Number(pipeline.qaEndpointId),
            stackId: Number(pipeline.qaStackId),
            appServices: Array.isArray(pipeline.qaAppServices) ? pipeline.qaAppServices : null,
          }
        : null;

    const triggerSourceMap: Record<CiEventType, string> = {
      push: 'git_webhook',
      merge_request: 'git_mr',
      pre_deploy_gate: 'ci_gate',
      hot_reload_smoke: 'cluster_hot_reload',
      manual: 'ci_gate',
    };

    const usesEphemeralLauncher =
      pipeline.runnerBackend === 'portainer_ephemeral' || pipeline.runnerBackend === 'cluster_ephemeral';

    const enqueuedTestRun = await tmService.enqueueRun({
      tenantId: pipeline.tenantId,
      pipelineId: pipeline.id,
      triggerSource: triggerSourceMap[gateRun.eventType] || 'ci_gate',
      triggeredByUser: `ci:${pipeline.key}`,
      gitRepositoryId: gateRun.gitRepositoryId ?? pipeline.gitRepositoryId ?? null,
      gitBranch: gateRun.branch,
      gitTargetBranch: gateRun.targetBranch ?? null,
      gitBaseSha: gateRun.baseSha ?? null,
      gitCommitSha: gateRun.commitSha,
      gitCommitMessage: gateRun.commitMessage ?? null,
      mrIid: gateRun.mrIid ?? null,
      portainerPipelineId: pipeline.portainerPipelineId ?? null,
      portainerPipelineRunId: buildProv?.buildRunId ?? gateRun.buildRunId ?? null,
      buildRunId: buildProv?.buildRunId ?? gateRun.buildRunId ?? null,
      resolvedImageTag: buildProv?.resolvedImageTag ?? null,
      imageTagEnvName: buildProv?.imageTagEnvName ?? null,
      expectedServiceImages: buildProv?.serviceArtifacts
        ? buildProv.serviceArtifacts.map((a) => ({
            serviceName: a.serviceName,
            imageRef: a.imageRef,
            imageConfigId: a.imageConfigId ?? null,
            repoDigest: a.repoDigest ?? null,
            dockerDaemonId: buildProv.dockerDaemonId ?? null,
            architecture: a.architecture ?? null,
            os: a.os ?? null,
          }))
        : null,
      qaStackBinding,
      requireScopedToken: pipeline.deployGateMode !== 'none',
      externalLauncherBackend: usesEphemeralLauncher ? pipeline.runnerBackend : null,
      externalLauncherContext: usesEphemeralLauncher
        ? {
            pipelineId: pipeline.id,
            gateRunId: gateRun.id,
          }
        : null,
      ciGateStatus: pipeline.deployGateMode !== 'none' ? 'pending_gate' : 'none',
      cancelSuperseded: false, // CiGateWorkflowService already manages branch/PR superseding atomically
    });

    const testRunId = Number(enqueuedTestRun.id);
    logs = this.appendGateLog(
      logs,
      'TEST_RUN',
      `Enqueued Test Manager run #${testRunId}${qaStackBinding ? ` (QA stack lease #${qaStackBinding.stackId})` : ''}${
        usesEphemeralLauncher ? ` -> runner launcher "${pipeline.runnerBackend}"` : ''
      }`,
    );
    const [linked] = await this.app.db
      .getModel(CI_GATE_RUNS_COLLECTION)
      .update({ testRunId, logs }, { where: { id: gateRunId, state: 'running_ci' } });
    if (!linked) {
      await tmService.cancelRun?.(testRunId, 'CI gate was superseded during dispatch');
      return { waitingTestRun: false, payload: { gateRunId, canceled: true } };
    }

    // Check if synchronous or fast-failing test workflow already completed
    const freshTestRun = await this.fetchTestRun(testRunId);
    const freshStage = freshTestRun ? String(freshTestRun.stage || '') : '';
    const freshVerdict = freshTestRun ? String(freshTestRun.verdict || '') : '';
    const freshReason = freshTestRun?.verdictReasonCode ? String(freshTestRun.verdictReasonCode) : null;
    const freshSnap = isPlainRecord(freshTestRun?.environmentSnapshot) ? freshTestRun.environmentSnapshot : null;

    if (freshStage === 'completed' && !freshSnap?.flakyRetryPending) {
      await gateModel.update({
        pendingJobId: null,
        testVerdict: freshVerdict,
        verdictReasonCode: freshReason,
      });
      return {
        waitingTestRun: false,
        payload: {
          gateRunId: gateRun.id,
          testRunId,
          verdict: freshVerdict,
          verdictReasonCode: freshReason,
        },
      };
    }

    return {
      waitingTestRun: true,
      payload: {
        gateRunId: gateRun.id,
        testRunId,
        waiting: true,
      },
    };
  }

  async runAiTriageStage(gateRunId: number): Promise<Record<string, unknown>> {
    const { gateModel, gateRun, pipeline, testRun } = await this.loadGateContext(gateRunId);
    if (gateRun.state === 'canceled' || !pipeline.enableAiTriage || !testRun) {
      return { gateRunId, triageSkipped: true };
    }

    const verdict = String(testRun.verdict || gateRun.testVerdict || '');
    if (verdict !== 'failed' && verdict !== 'diff_mismatch' && verdict !== 'error') {
      return { gateRunId, verdict, triageSkipped: true };
    }

    await gateModel.update({ state: 'triaging' });
    const triage = await this.aiTriageService.analyzeFailedRun({
      pipeline,
      gateRun,
      testRun,
    });

    if (triage) {
      const dispatchNote = triage.agentDispatched
        ? ` [Agent Loop #${triage.agentLoopRunId}]`
        : triage.triageError
          ? ` [Agent dispatch skipped: ${triage.triageError}]`
          : '';
      const logs = this.appendGateLog(
        gateRun.logs,
        'AI_TRIAGE',
        `Classified as "${triage.classification}" (${Math.round(triage.confidence * 100)}%): ${
          triage.rootCause
        }${dispatchNote}`,
      );
      await gateModel.update({ triageResult: triage, logs });
      if (gateRun.testRunId) {
        await this.getTestManagerService()
          .saveAiTriageSummary(gateRun.testRunId, triage)
          .catch(() => undefined);
      }
    }

    return {
      gateRunId,
      triage: triage ?? null,
    };
  }

  async runPublishGitFeedbackStage(gateRunId: number): Promise<Record<string, unknown>> {
    const { gateModel, gateRun, pipeline, testRun } = await this.loadGateContext(gateRunId);
    if (gateRun.state === 'canceled') return { gateRunId, canceled: true };
    await gateModel.update({ state: 'publishing_feedback' });

    // Preserve immutable testVerdict; approvalState decides whether baseline mismatch was approved by QA
    const verdict = String(testRun?.verdict || gateRun.testVerdict || 'error');
    const reasonCode = testRun?.verdictReasonCode
      ? String(testRun.verdictReasonCode)
      : gateRun.verdictReasonCode ?? null;
    const isApprovedDiff = verdict === 'diff_mismatch' && gateRun.approvalState === 'approved';

    const workbenchUrl = gateReviewUrl(gateRun);

    let statusState: GitCommitStatusState = 'error';
    const metrics = isPlainRecord(testRun?.summaryMetrics) ? testRun.summaryMetrics : {};
    const needsCleanRun = gateRun.eventType === 'pre_deploy_gate' && Number(metrics.flaky) > 0;
    if (needsCleanRun) statusState = 'failure';
    else if (verdict === 'passed' || isApprovedDiff) statusState = 'success';
    else if (verdict === 'failed' || verdict === 'diff_mismatch') statusState = 'failure';

    let logs = gateRun.logs || '';
    const unverifiedImage = statusState === 'success' && !(await this.canPublishSuccess(pipeline, gateRun, testRun));
    if (unverifiedImage) {
      statusState = 'error';
      logs = this.appendGateLog(logs, 'QA_IMAGE_UNVERIFIED', this.gitFeedbackService.unverifiedImageMessage());
    }
    let prCommentId = gateRun.prCommentId ?? null;
    let syncState: CiGateRunRecord['gitFeedbackSyncState'] = 'not_applicable';

    if (pipeline.publishCommitStatus && verdict !== 'canceled') {
      const desc = needsCleanRun
        ? 'Flaky recovery requires a clean full rerun of the same build'
        : verdict === 'passed'
          ? `Passed ${Number(metrics.passed ?? 0)}/${Number(metrics.total ?? 0)} cases`
          : isApprovedDiff
            ? `Baseline diff approved by QA (${Number(metrics.diffMismatch ?? 0)} dataset diff(s))`
            : `CI verdict: ${verdict}${reasonCode ? ` [${reasonCode}]` : ''} (failed=${Number(
                metrics.failed ?? 0,
              )}, diffMismatch=${Number(metrics.diffMismatch ?? 0)})`;
      const stRes = await this.gitFeedbackService.publishCommitStatus({
        gateRunId: gateRun.id,
        pipelineId: pipeline.id,
        gitRepositoryId: gateRun.gitRepositoryId ?? pipeline.gitRepositoryId,
        commitSha: gateRun.commitSha,
        branch: gateRun.branch,
        state: statusState,
        context: pipeline.statusContext || 'nocobase/ci-test-manager',
        description: unverifiedImage ? this.gitFeedbackService.unverifiedImageMessage() : desc,
        targetUrl: workbenchUrl,
      });
      logs = this.appendGateLog(logs, 'GIT_STATUS', stRes.detail);
      syncState = stRes.published ? 'synced' : stRes.queuedRetry ? 'retrying' : syncState;
    }

    if (pipeline.publishPrComment && gateRun.mrIid) {
      const commentRes = await this.gitFeedbackService.upsertStickyPrComment({
        pipeline,
        gateRun: { ...gateRun, testVerdict: verdict, verdictReasonCode: reasonCode, commitStatusState: statusState },
        testRun,
        triage: gateRun.triageResult ?? null,
        workbenchUrl,
      });
      if (commentRes.commentId) {
        prCommentId = commentRes.commentId;
      }
      logs = this.appendGateLog(logs, 'PR_COMMENT', commentRes.detail);
      if (commentRes.queuedRetry) {
        syncState = 'retrying';
      } else if (commentRes.published && syncState !== 'retrying') {
        syncState = 'synced';
      }
    }

    if (pipeline.enrichGitReview) {
      const enrichedCount = await this.gitFeedbackService.enrichPendingGitReviewRequests({
        gitRepositoryId: gateRun.gitRepositoryId ?? pipeline.gitRepositoryId,
        mrIid: gateRun.mrIid,
        commitSha: gateRun.commitSha,
        testRun,
        triage: gateRun.triageResult ?? null,
      });
      if (enrichedCount > 0) {
        logs = this.appendGateLog(logs, 'GIT_REVIEW', `Enriched ${enrichedCount} pending AI Git Review request(s)`);
      }
    }

    await gateModel.update({
      testVerdict: verdict,
      verdictReasonCode: reasonCode,
      commitStatusState: verdict === 'canceled' ? gateRun.commitStatusState : statusState,
      gitFeedbackSyncState: syncState,
      prCommentId,
      logs,
    });

    return {
      gateRunId,
      verdict,
      verdictReasonCode: reasonCode,
      commitStatusState: statusState,
      prCommentId,
    };
  }

  private async computeDiffMismatchFingerprint(testRunId: number): Promise<string> {
    const tmService = this.getTestManagerService();
    const diffRows =
      typeof tmService.listCaseResultsForRun === 'function'
        ? await tmService.listCaseResultsForRun(testRunId, { status: 'diff_mismatch' })
        : [];
    const normalized = diffRows
      .map((r) => ({
        caseCode: String(r.caseCode || ''),
        datasetId: Number(r.datasetId || 0),
        diffReport: r.diffReport ?? null,
      }))
      .sort((a, b) => a.caseCode.localeCompare(b.caseCode));
    return createHash('sha256').update(canonicalJson(normalized), 'utf8').digest('hex');
  }

  private async verifyFrozenDatasetBaselinesUnchanged(
    tenantId: number,
    expectedVersions: Record<string, number> | null | undefined,
    expectedDigests: unknown,
  ): Promise<{ ok: boolean; detail?: string }> {
    if (!expectedVersions || Object.keys(expectedVersions).length === 0) {
      return { ok: true };
    }
    const datasetIds = Object.keys(expectedVersions)
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (datasetIds.length === 0) return { ok: true };

    try {
      const tenantModel = (await this.app.db
        .getRepository('testTenants')
        .findOne({ filterByTk: tenantId })) as Model | null;
      if (!tenantModel) return { ok: false, detail: `Tenant #${tenantId} not found` };
      const tmService = this.getTestManagerService();
      if (!tmService.metadataStore?.getRepo) return { ok: false, detail: 'Tenant dataset store unavailable' };
      const dsRepo = await tmService.metadataStore.getRepo(
        tenantModel.toJSON() as Record<string, unknown>,
        'testDatasets',
      );

      const dsModels = (await dsRepo.find({ filter: { tenantId, id: { $in: datasetIds } } })) as Model[];
      const byId = new Map(dsModels.map((row) => [Number(row.get('id')), row]));
      for (const dsId of datasetIds) {
        const row = byId.get(dsId);
        const expectedVer = Number(expectedVersions[String(dsId)]);
        if (!row) {
          return { ok: false, detail: `Dataset #${dsId} was deleted while run was waiting approval` };
        }
        const currentVer = Number(row.get('baselineVersion') ?? 1);
        if (currentVer !== expectedVer) {
          return {
            ok: false,
            detail: `Dataset #${dsId} baselineVersion changed (${expectedVer} -> ${currentVer}) while waiting approval`,
          };
        }
        if (
          !isPlainRecord(expectedDigests) ||
          expectedDigests[String(dsId)] !== tmService.baselineDigest(row.toJSON())
        ) {
          return { ok: false, detail: `Dataset #${dsId} does not match the frozen baseline. Start a new run.` };
        }
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        detail: `Failed verifying dataset baseline versions: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /** Read-only check for a review opened from the CI inbox. Approval rechecks under lock. */
  async isReviewCurrent(gate: CiGateRunRecord): Promise<boolean> {
    if (!gate.testRunId || !gate.approvalRecord?.originalDiffHash) return false;
    const { gateRun, pipeline, testRun } = await this.loadGateContext(gate.id);
    if (
      gateRun.state !== 'waiting_approval' ||
      gateRun.approvalState !== 'pending' ||
      gateRun.testRunId !== gate.testRunId ||
      gateRun.commitSha !== gate.commitSha ||
      Number(pipeline.tenantId) !== Number(gate.tenantId) ||
      !isPureBaselineDiffMismatch(testRun) ||
      !pipeline.enabled ||
      pipeline.deployGateMode !== 'manual_on_diff_mismatch' ||
      (gate.eventType === 'pre_deploy_gate' &&
        (pipeline.promotionHalted || gate.releaseConfigHash !== releaseConfigHash(pipeline)))
    )
      return false;
    const versions = await this.verifyFrozenDatasetBaselinesUnchanged(
      gate.tenantId,
      gate.approvalRecord.approvedBaselineVersions,
      isPlainRecord(testRun?.frozenManifest) ? testRun.frozenManifest.datasetBaselineDigests : null,
    );
    return (
      versions.ok &&
      gate.approvalRecord.originalDiffHash === (await this.computeDiffMismatchFingerprint(gate.testRunId))
    );
  }

  async runWaitApprovalStage(
    gateRunId: number,
    meta: { workflowId?: number; executionId?: number; jobId?: number },
  ): Promise<{ waitingApproval: boolean; payload: Record<string, unknown> }> {
    const { gateModel, gateRun, pipeline, testRun } = await this.loadGateContext(gateRunId);
    const verdict = String(testRun?.verdict || gateRun.testVerdict || 'error');

    if (
      gateRun.state === 'canceled' ||
      pipeline.deployGateMode !== 'manual_on_diff_mismatch' ||
      gateRun.approvalState === 'approved' ||
      !isPureBaselineDiffMismatch(testRun)
    ) {
      if (gateRun.approvalState !== 'approved' && gateRun.approvalState !== 'invalidated') {
        await gateModel.update({ approvalState: 'not_required' });
      }
      return {
        waitingApproval: false,
        payload: {
          gateRunId,
          verdict,
          approvalState: gateRun.approvalState || 'not_required',
        },
      };
    }

    const frozenManifest = isPlainRecord(testRun?.frozenManifest) ? testRun?.frozenManifest : {};
    const frozenBaselineVersions = isPlainRecord(frozenManifest?.datasetBaselineVersions)
      ? (frozenManifest.datasetBaselineVersions as Record<string, number>)
      : {};
    const originalDiffHash = gateRun.testRunId ? await this.computeDiffMismatchFingerprint(gateRun.testRunId) : null;

    const approvalRecord: CiApprovalRecord = {
      approvedBaselineVersions: frozenBaselineVersions,
      originalDiffHash,
    };

    const logs = this.appendGateLog(
      gateRun.logs,
      'MANUAL_GATE',
      `Paused in ci_wait_approval: pure baseline diff mismatch on sha=${gateRun.commitSha.slice(
        0,
        12,
      )} awaiting authorized QA approver`,
    );

    if (gateRun.testRunId) {
      await this.updateTestRunFields(gateRun.testRunId, { ciGateStatus: 'waiting_manual_approval' });
    }

    await gateModel.update({
      state: 'waiting_approval',
      approvalState: 'pending',
      approvalRecord,
      pendingJobId: meta.jobId ?? null,
      logs,
    });

    if (meta.jobId && this.hasCollection('workflowManualTasks') && pipeline.gateApproverIds?.length) {
      const job = await this.app.db.getRepository('jobs').findOne({ filterByTk: meta.jobId });
      if (!job) throw new Error('The pending approval job is unavailable');
      const tasks = this.app.db.getRepository('workflowManualTasks');
      for (const userId of new Set(pipeline.gateApproverIds.map(Number))) {
        if (await tasks.findOne({ filter: { jobId: meta.jobId, userId } })) continue;
        await tasks.create({
          values: {
            jobId: meta.jobId,
            userId,
            nodeId: job.get('nodeId'),
            workflowId: meta.workflowId ?? gateRun.workflowId,
            executionId: meta.executionId ?? gateRun.executionId,
            status: JOB_STATUS.PENDING,
            title: `${pipeline.name} · ${gateRun.commitSha.slice(0, 12)} · #${gateRun.id}`,
          },
        });
      }
    }

    return {
      waitingApproval: true,
      payload: {
        gateRunId,
        verdict,
        approvalState: 'pending',
      },
    };
  }

  private isBranchAllowedForProduction(branch: string, pipeline: CiPipelineRecord): boolean {
    if (Array.isArray(pipeline.protectedBranches) && pipeline.protectedBranches.length > 0) {
      return matchesBranchPattern(branch, pipeline.protectedBranches.join(','));
    }
    return false;
  }

  async runPromoteDeployStage(gateRunId: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const { gateModel, gateRun, pipelineModel, pipeline, testRun } = await this.loadGateContext(gateRunId);
    const verdict = String(testRun?.verdict || gateRun.testVerdict || 'error');
    const reasonCode = testRun?.verdictReasonCode
      ? String(testRun.verdictReasonCode)
      : gateRun.verdictReasonCode ?? null;
    const approvalState = gateRun.approvalState || 'not_required';
    const isApprovedDiff = verdict === 'diff_mismatch' && approvalState === 'approved';
    const startedMs = gateRun.startedAt ? new Date(gateRun.startedAt).getTime() : Date.now();
    let logs = gateRun.logs || '';

    if (gateRun.pendingJobId && gateRun.approvalState === 'approved') await gateModel.update({ pendingJobId: null });
    if (verdict === 'canceled' || gateRun.state === 'canceled') {
      await gateModel.update({
        state: 'canceled',
        finishedAt: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - startedMs),
      });
      return { gateRunId, state: 'canceled', deployOutcome: gateRun.deployOutcome || 'not_applicable' };
    }

    // Rule 2.3: PR/MR, non-pre_deploy_gate push, manual Run CI, hot-reload canary, or deployGateMode='none' NEVER promote production!
    if (pipeline.deployGateMode === 'none' || gateRun.eventType !== 'pre_deploy_gate') {
      const finalState = verdict === 'passed' || isApprovedDiff ? 'succeeded' : 'failed';
      if (gateRun.testRunId && pipeline.deployGateMode !== 'none') {
        await this.updateTestRunFields(gateRun.testRunId, {
          ciGateStatus: finalState === 'succeeded' ? 'gate_passed' : 'gate_blocked',
        });
      }
      await gateModel.update({
        state: finalState,
        testVerdict: verdict,
        verdictReasonCode: reasonCode,
        deployOutcome: 'not_applicable',
        ...(finalState === 'failed'
          ? { errorMessage: gateRun.errorMessage || `CI check failed with verdict="${verdict}"` }
          : { errorMessage: null }),
        logs,
        finishedAt: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - startedMs),
      });
      return {
        gateRunId,
        state: finalState,
        verdict,
        approvalState,
        deployOutcome: 'not_applicable',
      };
    }

    const blockPromotion = async (reason: string): Promise<Record<string, unknown>> => {
      logs = this.appendGateLog(logs, 'GATE_BLOCKED', reason);
      if (gateRun.testRunId) {
        await this.updateTestRunFields(gateRun.testRunId, { ciGateStatus: 'gate_blocked' });
      }
      await gateModel.update({
        state: 'failed',
        testVerdict: verdict,
        verdictReasonCode: reasonCode,
        deployOutcome: 'blocked',
        errorMessage: reason,
        logs,
        finishedAt: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - startedMs),
      });
      return {
        gateRunId,
        state: 'failed',
        gateBlocked: true,
        verdict,
        deployOutcome: 'blocked',
        error: reason,
      };
    };

    if (gateRun.promotionStartedAt || gateRun.deployOutcome !== 'pending') {
      return { gateRunId, state: gateRun.state, deployOutcome: gateRun.deployOutcome };
    }

    // 4. Verify strict verdict & flaky / auto-discovered-only guards
    const metrics = isPlainRecord(testRun?.summaryMetrics) ? testRun.summaryMetrics : {};
    const flakyCount = Number(metrics.flaky ?? 0);
    const failedCount = Number(metrics.failed ?? 0);

    if (flakyCount > 0 || reasonCode === 'AUTO_DISCOVERED_ONLY') {
      return blockPromotion(
        flakyCount > 0
          ? `Quality Gate blocked promotion: run recorded ${flakyCount} flaky case(s). A clean full run (failed=0, flaky=0) on the same build artifact is required.`
          : 'Quality Gate blocked promotion: run executed auto-discovered cases only without declared requiredCaseIds.',
      );
    }

    if (!(verdict === 'passed' && failedCount === 0) && !isApprovedDiff) {
      return blockPromotion(`Quality Gate blocked promotion because CI verdict is "${verdict}"`);
    }

    await gateModel.update({ state: 'promoting_deploy', deployOutcome: 'pending' });

    const targetInst = pipeline.deployInstanceId ?? pipeline.portainerInstanceId ?? 0;
    const targetEp = pipeline.deployEndpointId ?? pipeline.portainerEndpointId ?? 0;
    const targetStack = pipeline.deployStackId ?? 0;
    const prodLockKey = `workflow-ci:prod-stack:${targetInst}:${targetEp}:${targetStack}`;

    let claimedPromotion = false;
    const promotion = await this.runWithLock(
      prodLockKey,
      120_000,
      async () => {
        const fresh = await this.loadGateContext(gateRunId);
        if (fresh.gateRun.promotionStartedAt || fresh.gateRun.state !== 'promoting_deploy') return null;
        const receipt = await this.verifyReleaseCandidate(fresh.pipeline, fresh.gateRun, fresh.testRun);
        if (
          fresh.testRun?.verdict !== 'passed' &&
          !(
            isPureBaselineDiffMismatch(fresh.testRun) &&
            fresh.gateRun.approvalState === 'approved' &&
            fresh.gateRun.approvalRecord?.approvedCommitSha === gateRun.commitSha &&
            Number(fresh.gateRun.approvalRecord?.approvedBuildRunId) === Number(gateRun.buildRunId)
          )
        ) {
          throw new Error('Release decision no longer matches the test verdict');
        }
        const [claimed] = await this.app.db.getModel(CI_GATE_RUNS_COLLECTION).update(
          {
            promotionStartedAt: new Date(),
          },
          { where: { id: gateRunId, state: 'promoting_deploy', promotionStartedAt: null, deployOutcome: 'pending' } },
        );
        if (!claimed) return null;
        claimedPromotion = true;
        return this.containerService.promoteRuntimeDeployStack({
          pipeline: fresh.pipeline,
          gateRun: fresh.gateRun,
          buildProvenance: receipt,
          signal,
        });
      },
      30_000,
    ).catch((error: unknown) => ({
      promoted: false,
      deployOutcome: claimedPromotion ? ('ops_intervention_required' as const) : ('blocked' as const),
      detail: error instanceof Error ? error.message : String(error),
      updatedGoodSnapshot: null,
      haltPromotion: claimedPromotion,
      haltReason: null,
      rollbackRecord: null,
    }));

    if (promotion === null) return { gateRunId, state: 'promoting_deploy' };
    if (!promotion) {
      return blockPromotion(`Timed out acquiring production stack lock (${prodLockKey})`);
    }

    logs = this.appendGateLog(logs, 'PROMOTE_DEPLOY', promotion.detail);

    if (promotion.updatedGoodSnapshot) {
      await pipelineModel.update({
        lastKnownGoodSnapshot: promotion.updatedGoodSnapshot,
      });
    }
    if (promotion.haltPromotion) {
      await pipelineModel.update({
        promotionHalted: true,
        promotionHaltReason: promotion.haltReason || promotion.detail,
      });
    }

    const succeeded = promotion.promoted === true && promotion.deployOutcome === 'deployed';
    if (gateRun.testRunId) {
      await this.updateTestRunFields(gateRun.testRunId, {
        ciGateStatus: succeeded ? 'gate_passed' : 'gate_blocked',
      });
    }

    await gateModel.update({
      state: succeeded ? 'succeeded' : 'failed',
      testVerdict: verdict,
      verdictReasonCode: reasonCode,
      deployOutcome: promotion.deployOutcome,
      deployTargetSummary: withoutStackSnapshots(promotion) as Record<string, unknown>,
      rollbackRecord: promotion.rollbackRecord ?? null,
      errorMessage: succeeded ? null : promotion.detail,
      logs,
      finishedAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedMs),
    });

    return {
      gateRunId,
      state: succeeded ? 'succeeded' : 'failed',
      deployOutcome: promotion.deployOutcome,
      promotion: withoutStackSnapshots(promotion),
    };
  }

  private async withSqliteBusyRetry<T>(fn: () => Promise<T>, maxAttempts = 5): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        const isSqliteBusy = msg.includes('SQLITE_BUSY') || msg.includes('database is locked');
        if (!isSqliteBusy || attempt >= maxAttempts) {
          throw error;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 50 * attempt));
      }
    }
    throw lastError;
  }

  private async completeManualTasks(jobId: number, userId?: number | null) {
    if (!this.hasCollection('workflowManualTasks')) return;
    const tasks = this.app.db.getRepository('workflowManualTasks');
    if (userId) {
      await tasks.update({
        filter: { jobId, userId, status: JOB_STATUS.PENDING },
        values: { status: JOB_STATUS.RESOLVED },
      });
    }
    await tasks.update({ filter: { jobId, status: JOB_STATUS.PENDING }, values: { status: JOB_STATUS.CANCELED } });
  }

  private hasRecordedApproval(testRun: Record<string, unknown>, gateRunId: number): boolean {
    const snapshot = isPlainRecord(testRun.environmentSnapshot) ? testRun.environmentSnapshot : {};
    const decision = isPlainRecord(snapshot.baselineApproval) ? snapshot.baselineApproval : {};
    return Number(decision.gateRunId) === gateRunId && decision.state === 'approved';
  }

  async approveDiffAndPromote(gateRunId: number, actor: ApproverActor): Promise<CiGateRunRecord> {
    const lockedResult = await this.runWithLock(
      `workflow-ci:approve:${gateRunId}`,
      30_000,
      async () => {
        const { gateRun, pipeline, testRun } = await this.loadGateContext(gateRunId);

        // 1. Strict gateApproverIds check (no admin bypass when gateApproverIds is configured!)
        const configuredApprovers = Array.isArray(pipeline.gateApproverIds)
          ? pipeline.gateApproverIds.map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0)
          : [];
        if (configuredApprovers.length > 0) {
          if (!configuredApprovers.includes(Number(actor.userId))) {
            const err = new Error(
              `Forbidden: User #${actor.userId} is not listed in pipeline gateApproverIds ([${configuredApprovers.join(
                ', ',
              )}])`,
            ) as Error & { status?: number };
            err.status = 403;
            throw err;
          }
        } else if (!actor.isCiAdmin) {
          const err = new Error(
            'Forbidden: CI Quality Gate admin permission is required to approve baselines',
          ) as Error & {
            status?: number;
          };
          err.status = 403;
          throw err;
        }

        if (!gateRun.testRunId) {
          const err = new Error('CI Gate Run has no linked Test Manager run') as Error & { status?: number };
          err.status = 400;
          throw err;
        }

        if (gateRun.state !== 'waiting_approval' || gateRun.approvalState !== 'pending') {
          const err = new Error(
            `Gate Run #${gateRunId} cannot be approved in state="${gateRun.state}" approvalState="${
              gateRun.approvalState || 'not_required'
            }"`,
          ) as Error & { status?: number };
          err.status = 409;
          throw err;
        }

        if (!isPureBaselineDiffMismatch(testRun)) {
          const err = new Error(
            `Baseline approval is only permitted for pure baseline diff mismatches (current verdict="${String(
              testRun?.verdict,
            )}", reason="${String(testRun?.verdictReasonCode || '')}")`,
          ) as Error & { status?: number };
          err.status = 409;
          throw err;
        }

        // 2. Check superseding runs & branch HEAD & dataset baseline version / diff hash consistency BEFORE CAS
        const gateRepo = this.app.db.getRepository(CI_GATE_RUNS_COLLECTION);
        const newerRun = (await gateRepo.findOne({
          filter: {
            pipelineId: pipeline.id,
            id: { $gt: gateRun.id },
            ...(gateRun.mrIid ? { mrIid: gateRun.mrIid } : { branch: gateRun.branch }),
            state: { $ne: 'canceled' },
          },
        })) as Model | null;
        if (newerRun && String(newerRun.get('commitSha')) !== gateRun.commitSha) {
          const freshModel = (await gateRepo.findOne({ filterByTk: gateRunId })) as Model | null;
          if (freshModel) {
            await this.invalidateOrSupersedePriorGateRun(
              freshModel,
              String(newerRun.get('commitSha')),
              'Approval rejected because a newer commit arrived on this branch/PR',
            );
          }
          const err = new Error(
            `Gate Run #${gateRunId} was invalidated by newer commit ${String(newerRun.get('commitSha')).slice(0, 12)}`,
          ) as Error & { status?: number };
          err.status = 409;
          throw err;
        }

        const prevApprovalRec = isPlainRecord(gateRun.approvalRecord)
          ? (gateRun.approvalRecord as CiApprovalRecord)
          : {};
        const dsVersionCheck = await this.verifyFrozenDatasetBaselinesUnchanged(
          pipeline.tenantId,
          prevApprovalRec.approvedBaselineVersions,
          isPlainRecord(testRun?.frozenManifest) ? testRun.frozenManifest.datasetBaselineDigests : null,
        );
        if (!dsVersionCheck.ok) {
          const freshModel = (await gateRepo.findOne({ filterByTk: gateRunId })) as Model | null;
          if (freshModel) {
            await this.invalidateOrSupersedePriorGateRun(
              freshModel,
              gateRun.commitSha,
              dsVersionCheck.detail || 'Dataset baseline version drifted',
            );
          }
          const err = new Error(`Approval invalidated: ${dsVersionCheck.detail}`) as Error & { status?: number };
          err.status = 409;
          throw err;
        }

        if (gateRun.eventType === 'pre_deploy_gate') {
          await this.verifyReleaseCandidate(pipeline, gateRun, testRun);
        }

        if (prevApprovalRec.originalDiffHash) {
          const currentHash = await this.computeDiffMismatchFingerprint(gateRun.testRunId);
          if (currentHash !== prevApprovalRec.originalDiffHash) {
            const err = new Error(
              'Diff mismatch fingerprint changed since gate paused; refusing stale approval',
            ) as Error & {
              status?: number;
            };
            err.status = 409;
            throw err;
          }
        }

        if (gateRun.pendingJobId && !(await this.isJobResumable(gateRun.pendingJobId))) {
          const message = 'The workflow execution waiting for this approval has ended; start a new gate run';
          await this.markGateRunFailed(gateRunId, message);
          const err = new Error(`Gate Run #${gateRunId}: ${message}`) as Error & { status?: number };
          err.status = 409;
          throw err;
        }

        // 3. Atomic CAS claim on ciGateRuns so double-click / concurrent requests approve & promote AT MOST ONCE!
        const approvedAt = new Date().toISOString();
        const approvalRecord: CiApprovalRecord = {
          ...prevApprovalRec,
          approvedByUserId: actor.userId,
          approvedBy: actor.username,
          approvedAt,
          approvedCommitSha: gateRun.commitSha,
          approvedBuildRunId: gateRun.buildRunId ?? null,
        };
        const pendingWaitJobId = gateRun.pendingJobId;

        const [claimedCount] = await gateRepo.update({
          filter: {
            id: gateRunId,
            state: 'waiting_approval',
            approvalState: 'pending',
            commitSha: gateRun.commitSha,
          },
          values: {
            approvalState: 'applying',
            approvalRecord,
            logs: this.appendGateLog(
              gateRun.logs,
              'BASELINE_APPROVED',
              `QA baseline diff approved by ${actor.username} (userId=${actor.userId}) on sha=${gateRun.commitSha.slice(
                0,
                12,
              )}`,
            ),
          },
        });

        if (!claimedCount) {
          const err = new Error(`Gate Run #${gateRunId} was already approved, invalidated, or superseded`) as Error & {
            status?: number;
          };
          err.status = 409;
          throw err;
        }

        const tmService = this.getTestManagerService();
        try {
          await tmService.approveAllRunBaselines(gateRun.testRunId, actor.username, {
            gateRunId,
            approvedByUserId: actor.userId,
            expectedCommitSha: gateRun.commitSha,
          });
        } catch (error) {
          const persisted = await this.fetchTestRun(gateRun.testRunId).catch(() => null);
          if (persisted && !this.hasRecordedApproval(persisted, gateRunId)) {
            if (
              isPlainRecord(error) &&
              ['BASELINE_VERSION_STALE', 'BASELINE_DATASET_MISSING'].includes(String(error.code))
            ) {
              const claimed = await gateRepo.findOne({ filter: { id: gateRunId, approvalState: 'applying' } });
              if (claimed) {
                await this.invalidateOrSupersedePriorGateRun(claimed, gateRun.commitSha, String(error.message));
              }
            } else {
              await gateRepo.update({
                filter: { id: gateRunId, approvalState: 'applying' },
                values: { approvalState: 'pending', approvalRecord: prevApprovalRec },
              });
            }
          }
          throw error;
        }
        const [settled] = await gateRepo.update({
          filter: { id: gateRunId, approvalState: 'applying', state: 'waiting_approval' },
          values: { approvalState: 'approved', state: 'promoting_deploy' },
        });
        if (!settled) throw new Error('Approval was invalidated during baseline update');

        if (pendingWaitJobId) await this.completeManualTasks(pendingWaitJobId, actor.userId);

        // Refresh Git commit status & sticky comment to reflect QA approval (while keeping testVerdict='diff_mismatch' immutable!)
        await this.runPublishGitFeedbackStage(gateRunId);

        if (pendingWaitJobId) {
          await this.settleJobExclusively(pendingWaitJobId, JOB_STATUS.RESOLVED, {
            gateRunId,
            approvalState: 'approved',
            approvedByUserId: actor.userId,
            approvedBy: actor.username,
          });
          // Wait briefly for downstream ci_promote node and workflow execution to settle so caller receives final state
          const execRepo = this.app.db.getRepository('executions');
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            const cur = (await gateRepo.findOne({ filterByTk: gateRunId })) as Model | null;
            const st = String(cur?.get('state') || '');
            const execId = Number(cur?.get('executionId') || 0);
            const execModel = execId > 0 ? ((await execRepo.findOne({ filterByTk: execId })) as Model | null) : null;
            const execSettled = !execModel || Number(execModel.get('status')) !== EXECUTION_STATUS.STARTED;
            if ((st === 'succeeded' || st === 'failed' || st === 'canceled') && execSettled) {
              break;
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 40));
          }
        } else {
          await this.runPromoteDeployStage(gateRunId);
        }

        const refreshed = (await gateRepo.findOne({ filterByTk: gateRunId })) as Model;
        return refreshed.toJSON() as CiGateRunRecord;
      },
      15_000,
    );

    if (!lockedResult) {
      const err = new Error(`Gate Run #${gateRunId} approval is currently in progress`) as Error & { status?: number };
      err.status = 409;
      throw err;
    }
    return lockedResult;
  }

  async clearPromotionHalt(pipelineId: number, clearedBy: string): Promise<CiPipelineRecord> {
    const model = (await this.app.db
      .getRepository(CI_PIPELINES_COLLECTION)
      .findOne({ filterByTk: pipelineId })) as Model | null;
    if (!model) {
      const err = new Error(`CI Pipeline #${pipelineId} not found`) as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    await model.update({
      promotionHalted: false,
      promotionHaltReason: `Cleared by ${clearedBy} at ${new Date().toISOString()}`,
    });
    return model.toJSON() as CiPipelineRecord;
  }

  async handleTestRunCompleted(testRun: Record<string, unknown>): Promise<void> {
    if (this.stopping || (isPlainRecord(testRun.environmentSnapshot) && testRun.environmentSnapshot.flakyRetryPending))
      return;
    const testRunId = Number(testRun.id || 0);
    if (!testRunId) return;

    const gateModels = (await this.app.db.getRepository(CI_GATE_RUNS_COLLECTION).find({
      filter: {
        testRunId,
        state: { $in: ['queued', 'running_ci'] },
      },
      limit: 5,
    })) as Model[];

    for (const gateModel of gateModels) {
      const gateRun = gateModel.toJSON() as CiGateRunRecord;
      const pipelineModel = (await this.app.db
        .getRepository(CI_PIPELINES_COLLECTION)
        .findOne({ filterByTk: gateRun.pipelineId })) as Model | null;
      const pipeline = pipelineModel ? (pipelineModel.toJSON() as CiPipelineRecord) : null;

      let containerCleared = !gateRun.ephemeralContainerId;
      if (gateRun.ephemeralContainerId && pipeline) {
        containerCleared = await this.containerService
          .cleanupContainer(pipeline, gateRun.ephemeralContainerId)
          .catch(() => false);
      }

      const verdict = String(testRun.verdict || 'error');
      const reasonCode = testRun.verdictReasonCode ? String(testRun.verdictReasonCode) : null;
      const pendingJobId = gateRun.pendingJobId;
      const logs = this.appendGateLog(
        gateRun.logs,
        'TEST_SETTLED',
        `Test Manager run #${testRunId} completed with verdict="${verdict}"${reasonCode ? ` [${reasonCode}]` : ''}`,
      );

      await this.withSqliteBusyRetry(async () => {
        await gateModel.update({
          testVerdict: verdict,
          verdictReasonCode: reasonCode,
          ...(containerCleared ? { ephemeralContainerId: null } : {}),
          logs,
        });
      });

      if (pendingJobId) {
        await this.settleJobExclusively(pendingJobId, JOB_STATUS.RESOLVED, {
          gateRunId: gateRun.id,
          testRunId,
          verdict,
          verdictReasonCode: reasonCode,
        });
        await this.app.db.getRepository(CI_GATE_RUNS_COLLECTION).update({
          filter: { id: gateRun.id, pendingJobId },
          values: { pendingJobId: null },
        });
      }
    }
  }

  async handlePortainerBuildRunSaved(model: Model): Promise<void> {
    if (this.stopping) return;
    const state = String(model.get('state') || '');
    const deployEnabled = Boolean(model.get('deployEnabled'));
    // Pre-deploy gate triggers ONLY when a build-only Portainer Git pipeline succeeds (deployEnabled=false)
    if (state !== 'succeeded' || deployEnabled) return;

    const buildRunId = Number(model.get('id') || 0);
    const portainerPipelineId = Number(model.get('pipelineId') || 0);
    const commitSha = String(model.get('commitSha') || '').trim();
    const branch = String(model.get('branch') || 'main').trim();
    if (!portainerPipelineId || !commitSha) return;

    const ciPipelines = (await this.app.db.getRepository(CI_PIPELINES_COLLECTION).find({
      filter: {
        enabled: true,
        portainerPipelineId,
        deployGateMode: { $in: ['gate_deploy', 'manual_on_diff_mismatch'] },
      },
    })) as Model[];

    for (const pModel of ciPipelines) {
      const p = pModel.toJSON() as CiPipelineRecord;
      if (!matchesBranchPattern(branch, p.branchPattern)) continue;

      await this.enqueueGateRun({
        pipelineId: p.id,
        eventType: 'pre_deploy_gate',
        branch,
        commitSha,
        buildRunId: buildRunId > 0 ? buildRunId : null,
        commitMessage: model.get('commitMessage') ? String(model.get('commitMessage')) : null,
      });
    }
  }

  async triggerClusterHotReloadSmoke(params: {
    pluginName?: string;
    commitSha?: string;
    operationId?: string;
  }): Promise<CiGateRunRecord[]> {
    const pipelines = (await this.app.db.getRepository(CI_PIPELINES_COLLECTION).find({
      filter: { enabled: true, smokeOnClusterHotReload: true },
    })) as Model[];

    const opId = params.operationId ? String(params.operationId).trim() : null;
    const triggered: CiGateRunRecord[] = [];
    for (const m of pipelines) {
      const p = m.toJSON() as CiPipelineRecord;
      const run = await this.enqueueGateRun({
        pipelineId: p.id,
        eventType: 'hot_reload_smoke',
        branch: 'hot-reload-canary',
        commitSha: params.commitSha || (opId ? `hotreload-${opId}` : `hotreload-${Date.now()}`),
        operationId: opId,
        commitMessage: params.pluginName
          ? `Cluster hot-reload smoke check for ${params.pluginName}${opId ? ` (${opId})` : ''}`
          : `Cluster hot-reload smoke check${opId ? ` (${opId})` : ''}`,
      });
      triggered.push(run);
    }
    return triggered;
  }

  async pollDueMergeRequests(): Promise<number> {
    if (this.stopping || !this.workflow || this.workflow.serving?.() === false) return 0;
    let triggeredCount = 0;

    await this.runWithLock(
      'workflow-ci:mr-poll',
      60_000,
      async () => {
        const pipeRepo = this.app.db.getRepository(CI_PIPELINES_COLLECTION);
        const pipelines = (await pipeRepo.find({
          filter: { enabled: true, pollMergeRequests: true, triggerOnMergeRequest: true },
        })) as Model[];

        for (const pModel of pipelines) {
          if (this.stopping) return;
          const pipeline = pModel.toJSON() as CiPipelineRecord;
          if (!pipeline.gitRepositoryId) continue;

          const openMrs = await this.gitFeedbackService.listOpenMergeRequests(pipeline.gitRepositoryId).catch(() => []);
          const knownHeads: Record<string, string> = isPlainRecord(pipeline.lastPolledMrHeads)
            ? { ...(pipeline.lastPolledMrHeads as Record<string, string>) }
            : {};
          let changed = false;

          for (const mr of openMrs) {
            if (!matchesBranchPattern(mr.sourceBranch, pipeline.branchPattern)) continue;
            const key = String(mr.mrIid);
            if (knownHeads[key] === mr.headSha) continue;

            await this.enqueueGateRun({
              pipelineId: pipeline.id,
              eventType: 'merge_request',
              branch: mr.sourceBranch,
              targetBranch: mr.targetBranch,
              commitSha: mr.headSha,
              commitMessage: mr.title,
              mrIid: mr.mrIid,
            });
            knownHeads[key] = mr.headSha;
            changed = true;
            triggeredCount += 1;
          }

          if (changed) {
            await pModel.update({ lastPolledMrHeads: knownHeads });
          }
        }
      },
      0,
    );

    return triggeredCount;
  }

  /** An approval can only resume a workflow whose waiting job and execution are both still open. */
  private async isJobResumable(jobId: number): Promise<boolean> {
    const job = (await this.app.db.getRepository('jobs').findOne({ filterByTk: jobId })) as JobModel | null;
    if (job?.status !== JOB_STATUS.PENDING) return false;
    const execution = await job.getExecution();
    if (!execution || (await this.workflow?.abortExecutionIfExpired?.(execution))) return false;
    return execution.status === EXECUTION_STATUS.STARTED;
  }

  async settleJobExclusively(
    jobId: number | null | undefined,
    targetStatus: number,
    resultPayload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.workflow || !jobId || this.stopping) return;
    const jobRepo = this.workflow.app.db.getRepository('jobs');
    const initialJob = (await jobRepo.findOne({ filterByTk: jobId })) as JobModel | null;
    if (!initialJob || initialJob.status !== JOB_STATUS.PENDING) return;

    const execution = await initialJob.getExecution();
    if (!execution) return;

    const lockKey = getExecutionLockKey(execution.id);
    await this.runWithLock(
      lockKey,
      30_000,
      async () => {
        const job = (await jobRepo.findOne({ filterByTk: jobId })) as JobModel | null;
        if (!job || job.status !== JOB_STATUS.PENDING) return;

        const freshExec = await job.getExecution();
        if (!freshExec) return;
        if (typeof this.workflow?.abortExecutionIfExpired === 'function') {
          if (await this.workflow.abortExecutionIfExpired(freshExec)) return;
        }
        if (freshExec.status !== EXECUTION_STATUS.STARTED) return;

        const [updatedCount] = await this.withSqliteBusyRetry(async () =>
          jobRepo.update({
            filter: { id: jobId, status: JOB_STATUS.PENDING },
            values: {
              status: targetStatus,
              result: resultPayload,
            },
          }),
        );
        if (!updatedCount) return;

        const refreshedJob = (await jobRepo.findOne({ filterByTk: jobId })) as JobModel | null;
        if (refreshedJob && !this.stopping) {
          await this.withSqliteBusyRetry(async () => {
            await this.workflow?.resume(refreshedJob);
          });
        }
      },
      15_000,
    );
  }

  async markGateRunFailed(gateRunId: number, errorMessage: string): Promise<void> {
    const gateModel = (await this.app.db
      .getRepository(CI_GATE_RUNS_COLLECTION)
      .findOne({ filterByTk: gateRunId })) as Model | null;
    if (!gateModel) return;
    const gateRun = gateModel.toJSON() as CiGateRunRecord;

    if (['canceled', 'failed', 'succeeded'].includes(gateRun.state)) return;
    const pipelineModel = (await this.app.db
      .getRepository(CI_PIPELINES_COLLECTION)
      .findOne({ filterByTk: gateRun.pipelineId })) as Model | null;
    const uncertainPromotion = Boolean(gateRun.promotionStartedAt && gateRun.deployOutcome === 'pending');
    if (uncertainPromotion && pipelineModel) {
      await pipelineModel.update({
        promotionHalted: true,
        promotionHaltReason: `Verify the interrupted rollout for gate #${gateRunId} before resuming`,
      });
    }
    let cleared = !gateRun.ephemeralContainerId;
    if (gateRun.ephemeralContainerId) {
      if (pipelineModel) {
        cleared = await this.containerService
          .cleanupContainer(pipelineModel.toJSON() as CiPipelineRecord, gateRun.ephemeralContainerId)
          .catch(() => false);
      }
    }

    const startedMs = gateRun.startedAt ? new Date(gateRun.startedAt).getTime() : Date.now();
    await gateModel.update({
      state: 'failed',
      deployOutcome:
        gateRun.eventType === 'pre_deploy_gate' && gateRun.deployOutcome === 'pending'
          ? uncertainPromotion
            ? 'ops_intervention_required'
            : 'blocked'
          : gateRun.deployOutcome ?? 'not_applicable',
      errorMessage,
      pendingJobId: null,
      // A failed gate can no longer be approved, so it must not keep reading as waiting for a reviewer.
      ...(gateRun.approvalState === 'pending' ? { approvalState: 'invalidated' } : {}),
      ...(cleared ? { ephemeralContainerId: null } : {}),
      finishedAt: new Date().toISOString(),
      durationMs: Math.max(0, Date.now() - startedMs),
    });
    if (gateRun.state === 'waiting_approval' && gateRun.pendingJobId)
      await this.completeManualTasks(gateRun.pendingJobId);
    if (gateRun.testRunId && gateRun.state === 'running_ci') {
      await this.getTestManagerService().cancelRun?.(gateRun.testRunId, errorMessage);
    }
    if (pipelineModel?.get('publishCommitStatus') && gateRun.gitRepositoryId) {
      await this.gitFeedbackService.publishCommitStatus({
        gateRunId,
        pipelineId: gateRun.pipelineId,
        gitRepositoryId: gateRun.gitRepositoryId,
        commitSha: gateRun.commitSha,
        branch: gateRun.branch,
        state: 'error',
        context: String(pipelineModel.get('statusContext') || 'nocobase/ci-test-manager'),
        description: uncertainPromotion
          ? 'Deployment status unknown. Operator verification required.'
          : 'CI did not complete. Review the gate run.',
      });
    }
  }

  async reconcile(): Promise<void> {
    if (this.stopping || !this.workflow || this.workflow.serving?.() === false) return;

    await this.runWithLock(
      'workflow-ci:reconcile',
      25_000,
      async () => {
        if (typeof this.workflow?.recover === 'function') {
          await this.workflow.recover();
        }

        await this.gitFeedbackService.flushOutboxBatch(this.fetchTestRun, 15, this.canPublishSuccess).catch(() => 0);

        const flow = (await this.app.db.getRepository('workflows').findOne({
          filter: { key: CI_MANAGED_WORKFLOW_KEY, enabled: true },
        })) as WorkflowModel | null;
        if (!flow) return;

        const cutoffIso = new Date(Date.now() - 45_000).toISOString();
        const approvalRepo = this.app.db.getRepository(CI_GATE_RUNS_COLLECTION);
        const interrupted = await approvalRepo.find({
          filter: {
            approvalState: { $in: ['applying', 'approved'] },
            pendingJobId: { $ne: null },
            updatedAt: { $lt: cutoffIso },
            state: { $in: ['waiting_approval', 'promoting_deploy', 'publishing_feedback'] },
          },
          limit: 20,
        });
        for (const model of interrupted) {
          const gate = model.toJSON() as CiGateRunRecord;
          if (!gate.testRunId || !gate.pendingJobId) continue;
          const run = await this.fetchTestRun(gate.testRunId);
          if (!run) continue;
          if (!this.hasRecordedApproval(run, gate.id)) {
            await approvalRepo.update({
              filter: { id: gate.id, approvalState: 'applying' },
              values: { approvalState: 'pending' },
            });
            continue;
          }
          const [confirmed] = await approvalRepo.update({
            filter: { id: gate.id, approvalState: gate.approvalState, state: gate.state },
            values: { approvalState: 'approved', state: 'promoting_deploy' },
          });
          if (confirmed) {
            await this.completeManualTasks(gate.pendingJobId, gate.approvalRecord?.approvedByUserId);
            await this.settleJobExclusively(gate.pendingJobId, JOB_STATUS.RESOLVED, {
              gateRunId: gate.id,
              approvalState: 'approved',
            });
          }
        }
        // A canceled or expired execution can never be approved, so stop showing its gate as waiting.
        const waiting = (await approvalRepo.find({
          filter: {
            state: 'waiting_approval',
            approvalState: 'pending',
            pendingJobId: { $ne: null },
            updatedAt: { $lt: cutoffIso },
          },
          limit: 20,
        })) as Model[];
        for (const model of waiting) {
          const gateId = Number(model.get('id'));
          // Share the approval lock and recheck state so a concurrent approve cannot be failed mid-deploy.
          await this.runWithLock(
            `workflow-ci:approve:${gateId}`,
            10_000,
            async () => {
              const fresh = (await approvalRepo.findOne({ filterByTk: gateId })) as Model | null;
              const pendingJobId = Number(fresh?.get('pendingJobId') || 0);
              if (
                !fresh ||
                fresh.get('state') !== 'waiting_approval' ||
                fresh.get('approvalState') !== 'pending' ||
                !pendingJobId
              ) {
                return;
              }
              if (await this.isJobResumable(pendingJobId)) return;
              await this.markGateRunFailed(gateId, 'The workflow execution waiting for this approval has ended');
            },
            0,
          );
        }

        const unstarted = (await this.app.db.getRepository(CI_GATE_RUNS_COLLECTION).find({
          filter: {
            state: 'queued',
            executionId: null,
            createdAt: { $lt: cutoffIso },
          },
          limit: 20,
        })) as Model[];

        for (const row of unstarted) {
          const id = row.get('id') as ID;
          await this.workflow?.execute(
            flow,
            { data: row.toJSON() },
            { force: true, eventKey: `workflow-ci:reconcile:${String(id)}` },
          );
        }

        // Retry lingering ephemeral container cleanups on completed/failed/canceled runs
        const lingeringCleanups = (await this.app.db.getRepository(CI_GATE_RUNS_COLLECTION).find({
          filter: {
            state: { $in: ['succeeded', 'failed', 'canceled', 'waiting_approval'] },
            ephemeralContainerId: { $ne: null },
          },
          limit: 20,
        })) as Model[];
        for (const row of lingeringCleanups) {
          const cid = row.get('ephemeralContainerId') ? String(row.get('ephemeralContainerId')) : '';
          if (!cid) continue;
          const pModel = (await this.app.db
            .getRepository(CI_PIPELINES_COLLECTION)
            .findOne({ filterByTk: row.get('pipelineId') })) as Model | null;
          if (!pModel) continue;
          const removed = await this.containerService
            .cleanupContainer(pModel.toJSON() as CiPipelineRecord, cid)
            .catch(() => false);
          if (removed) {
            await row.update({ ephemeralContainerId: null }).catch(() => undefined);
          }
        }

        const active = (await this.app.db.getRepository(CI_GATE_RUNS_COLLECTION).find({
          filter: {
            state: { $in: ['running_ci', 'triaging', 'publishing_feedback', 'promoting_deploy'] },
          },
          sort: ['startedAt'],
        })) as Model[];

        const nowMs = Date.now();
        for (const row of active) {
          if (this.stopping) return;
          const gateRun = row.toJSON() as CiGateRunRecord;

          if (gateRun.state === 'running_ci' && gateRun.testRunId) {
            const trJson = await this.fetchTestRun(gateRun.testRunId);
            const snap = isPlainRecord(trJson?.environmentSnapshot) ? trJson?.environmentSnapshot : null;

            if (trJson && trJson.stage === 'completed' && !snap?.flakyRetryPending) {
              await this.handleTestRunCompleted(trJson);
              continue;
            }

            if (gateRun.ephemeralContainerId && trJson?.stage === 'waiting_callback') {
              const pModel = (await this.app.db
                .getRepository(CI_PIPELINES_COLLECTION)
                .findOne({ filterByTk: gateRun.pipelineId })) as Model | null;
              const pipeline = pModel ? (pModel.toJSON() as CiPipelineRecord) : null;
              if (pipeline) {
                const cStatus = await this.containerService
                  .inspectRunnerContainer(pipeline, gateRun.ephemeralContainerId)
                  .catch(() => ({ settled: false as const }));
                if (cStatus.settled && cStatus.exitCode !== 0) {
                  const tail = await this.containerService.readContainerLogs(
                    pipeline,
                    gateRun.ephemeralContainerId,
                    120,
                  );
                  const cleaned = await this.containerService
                    .cleanupContainer(pipeline, gateRun.ephemeralContainerId)
                    .catch(() => false);
                  if (cleaned) {
                    await row.update({ ephemeralContainerId: null }).catch(() => undefined);
                  }
                  const manifest = isPlainRecord(trJson.frozenManifest) ? trJson.frozenManifest : {};
                  const groupId = `launcher:${pipeline.runnerBackend}`;
                  const receipts = Array.isArray(trJson.ingestReceipts)
                    ? trJson.ingestReceipts.filter(isPlainRecord)
                    : [];
                  const sequence = 1 + receipts.filter((item) => item.groupId === groupId).length;
                  await this.getTestManagerService()
                    .ingestExternalResults(
                      {
                        runId: gateRun.testRunId,
                        ...(manifest.requireScopedToken
                          ? {
                              groupId,
                              attempt: Number(trJson.retryAttempt ?? 0) + 1,
                              reportId: `runner-exit-${gateRun.id}`,
                              sequence,
                              groupFinished: true,
                            }
                          : {}),
                        cases: [],
                        finished: true,
                        runnerError: [
                          cStatus.errorMessage || `CI container exited with code ${String(cStatus.exitCode)}`,
                          tail ? `Logs:\n${tail.slice(-1500)}` : '',
                        ]
                          .filter(Boolean)
                          .join('\n'),
                      },
                      { waitDownstream: false, skipAuthCheck: true },
                    )
                    .catch(() => undefined);
                  continue;
                }
              }
            }
          }

          // Count from the latest phase start: time spent waiting for approval must not expire the deploy.
          const phaseStartedAt =
            gateRun.promotionStartedAt ?? gateRun.approvalRecord?.approvedAt ?? gateRun.startedAt ?? gateRun.createdAt;
          const startedMs = phaseStartedAt ? new Date(phaseStartedAt).getTime() : nowMs;
          if (nowMs - startedMs > DEFAULT_CI_TIMEOUT_MS) {
            const staleJobId = gateRun.pendingJobId;
            await this.markGateRunFailed(gateRun.id, `CI Gate run exceeded timeout (${DEFAULT_CI_TIMEOUT_MS}ms)`);
            await this.settleJobExclusively(staleJobId, JOB_STATUS.FAILED, {
              gateRunId: gateRun.id,
              error: 'CI Gate timed out',
            });
          }
        }
      },
      0,
    );
  }
}
