// SPDX-License-Identifier: Apache-2.0

import { Plugin } from '@nocobase/server';
import type { Context } from '@nocobase/actions';
import path from 'path';
import { createExternalRagSearchTool } from './tools/external-rag-search';
import { registerTracingResource } from './resources/tracing';
import { registerAgentMonitorResource } from './resources/agent-monitor';
import { registerAgentLoopResource } from './resources/agent-loop';
import { registerAgentLoopApprovalResource } from './resources/agent-loop-approval';
import { registerAgentHarnessProfileResource } from './resources/agent-harness-profile';
import { registerAgentLoopArtifactResource } from './resources/agent-loop-artifact';
import { registerAgentLoopEventsStreamResource } from './resources/agent-loop-events-stream';
import { registerAgentKnowledgeInsightsResource } from './resources/agent-knowledge-insights';
import { registerAgentGovernanceResource } from './resources/agent-governance';
import { registerAgentUsageResource } from './resources/agent-usage';
import { registerHierarchicalRoutingResource } from './resources/hierarchical-routing';
import { registerAgentCodeModeResource } from './resources/agent-code-mode';
import { registerAgentAutoApprovalResource } from './resources/agent-auto-approval';
import { guardAutoApprovalDecision } from './services/SessionAutoApproval';
import SkillHubSubFeature from './skill-hub/plugin';
import { NativeSubAgentObserver } from './services/NativeSubAgentObserver';
import { NativeAgentMonitorSyncService } from './services/NativeAgentMonitorSyncService';
import { RegistrySkillSnapshotService } from './skill-hub/services/RegistrySkillSnapshotService';
import { RegistrySkillInstallationService } from './skill-hub/services/RegistrySkillInstallationService';
import { LoopPatternService } from './services/LoopPatternService';
import { LoopSchedulerService } from './services/LoopSchedulerService';
import { LoopTriggerService } from './services/LoopTriggerService';
import { LoopWorkerService } from './services/LoopWorkerService';
import { LoopWorkflowService } from './services/LoopWorkflowService';
import { registerLoopGateTasks } from './resources/loop-gate-tasks';
import { asObject, isAdminUser, currentUserId } from './utils/ctx-utils';
import { employeeHarnessResolver, worktreeCapability } from './utils/loop-pattern-context';
import { getAIToolsManager } from './utils/ai-manager';
import { AgentRuntimeLifecycle } from './services/AgentRuntimeLifecycle';
import { validateInputSchemaDefinition } from './services/InputSchemaValidator';
import { assertSkillToolNameAvailable, buildSkillToolName, getSkillToolName } from './utils/skill-tool-name';
import { ensureAgentOrchestratorIndexes } from './utils/ensure-indexes';
import { resetRunEventBus } from './services/RunEventBus';
import { resolveTracingRetentionDays } from './services/TracingRetentionPolicy';
import { createGovernanceAdmission } from './services/GovernanceAdmission';
import { installManagedPromptProtection, ManagedPromptError } from './services/ManagedPromptProtection';
import { installNativeUsageAttribution } from './services/NativeUsageAttribution';
import { createHierarchicalAgentTools } from './services/HierarchicalAgentRuntime';
import { validateRoutingBindingAction } from './services/RoutingBindingValidation';
import { initializeRoutingGraphLock, RoutingBindingRepository } from './services/RoutingBindingRepository';
import { guardHierarchyEnrollment, guardManagedChildActions } from './services/HierarchyEnrollmentGuard';
import { HierarchyRequestCancellation } from './services/HierarchyRequestCancellation';
import { installParallelInterruptActionsPatch } from './services/ParallelInterruptActionsPatch';
import { normalizeHierarchyInvocationIndex } from './utils/normalize-hierarchy-invocation-index';

function normalizeOptionalString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function readModelValue(record: unknown, key: string) {
  const model = record as { get?: (name: string) => unknown; [key: string]: unknown };
  return typeof model?.get === 'function' ? model.get(key) : model?.[key];
}

const PRIVATE_SKILL_FIELDS = ['codeTemplate', 'instructions', 'storageUrl', 'packages', 'fileId'] as const;

function redactSkillRecord(record: unknown): unknown {
  if (!record || typeof record !== 'object') return record;
  const source =
    (record as { toJSON?: () => Record<string, unknown> }).toJSON?.() || (record as Record<string, unknown>);
  const result = { ...source };
  for (const field of PRIVATE_SKILL_FIELDS) {
    delete result[field];
  }
  return result;
}

function redactSkillResponse(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(redactSkillRecord);
  if (!body || typeof body !== 'object') return body;

  const value = body as Record<string, unknown>;
  if (Array.isArray(value.rows)) return { ...value, rows: value.rows.map(redactSkillRecord) };
  if (Object.prototype.hasOwnProperty.call(value, 'data')) {
    return {
      ...value,
      data: Array.isArray(value.data) ? value.data.map(redactSkillRecord) : redactSkillRecord(value.data),
    };
  }
  return redactSkillRecord(value);
}

function buildAgentMemoryContextKey(values: { scope: string; userId?: unknown; aiEmployeeUsername?: string }) {
  const userPart = values.scope === 'public' ? 'public' : String(values.userId || '');
  const agentPart = values.aiEmployeeUsername || '*';
  return `${values.scope}:${userPart}:${agentPart}`;
}

async function validateAgentMemoryContextValues(ctx: any) {
  const actionName = ctx.action?.actionName;
  const values = ctx.action?.params?.values || {};
  let nextValues = values;
  let currentId = ctx.action?.params?.filterByTk;

  if (actionName === 'update' && ctx.action?.params?.filterByTk) {
    const existing = await ctx.db.getRepository('agentMemoryContexts').findOne({
      filter: { id: ctx.action.params.filterByTk },
    });
    currentId = readModelValue(existing, 'id') || currentId;
    nextValues = {
      ...(existing?.toJSON?.() || existing || {}),
      ...values,
    };
  }

  const scope = normalizeOptionalString(nextValues.scope);
  const userId = nextValues.userId;
  const aiEmployeeUsername = normalizeOptionalString(nextValues.aiEmployeeUsername);

  if (!['public', 'user', 'agent_user'].includes(scope)) {
    ctx.throw(400, 'scope must be one of: public, user, agent_user.');
    return;
  }

  if (scope === 'public' && userId != null && userId !== '') {
    ctx.throw(400, 'scope="public" requires userId to be empty.');
    return;
  }

  if ((scope === 'user' || scope === 'agent_user') && (userId == null || userId === '')) {
    ctx.throw(400, `scope="${scope}" requires userId.`);
    return;
  }

  if (scope === 'agent_user' && !aiEmployeeUsername) {
    ctx.throw(400, 'scope="agent_user" requires aiEmployeeUsername.');
    return;
  }

  const normalizedValues = {
    ...values,
    scope,
    userId: scope === 'public' ? null : userId,
    aiEmployeeUsername,
    contextKey: buildAgentMemoryContextKey({
      scope,
      userId: scope === 'public' ? null : userId,
      aiEmployeeUsername,
    }),
  };

  const repo = ctx.db.getRepository('agentMemoryContexts');
  const duplicate =
    (await repo.findOne({
      filter: { contextKey: normalizedValues.contextKey },
    })) ||
    (await repo.findOne({
      filter: {
        scope,
        userId: normalizedValues.userId,
        aiEmployeeUsername,
      },
    }));
  const duplicateId = readModelValue(duplicate, 'id');
  if (duplicateId && String(duplicateId) !== String(currentId || '')) {
    ctx.throw(400, 'An agent memory context already exists for this scope, user, and AI employee.');
    return;
  }

  ctx.action.params.values = normalizedValues;
}

export class PluginAgentOrchestratorServer extends Plugin {
  private readonly hierarchyCancellation = new HierarchyRequestCancellation(this);
  skillHub!: SkillHubSubFeature;
  registrySkillSnapshotService!: RegistrySkillSnapshotService;
  registrySkillInstallationService!: RegistrySkillInstallationService;
  nativeObserver!: NativeSubAgentObserver;
  agentRuntimeLifecycle!: AgentRuntimeLifecycle;
  private nativeMonitorSyncService!: NativeAgentMonitorSyncService;
  private removeNativeMonitorHook?: () => void;
  private removeManagedPromptProtection?: () => void;
  private removeNativeUsageAttribution?: () => void;
  private removeParallelInterruptActionsPatch?: () => void;
  private logRetentionJob?: ReturnType<typeof this.app.cronJobManager.addJob>;
  private skillMetricsJob?: ReturnType<typeof this.app.cronJobManager.addJob>;
  private governanceEnabled = true;
  loopScheduler!: LoopSchedulerService;
  loopWorker!: LoopWorkerService;
  loopWorkflow?: LoopWorkflowService;
  private readonly installNativeObserver = () => {
    this.nativeObserver?.install();
  };

  async afterAdd() {
    this.skillHub = new SkillHubSubFeature(this);
    this.registrySkillSnapshotService = new RegistrySkillSnapshotService(this.db);
    this.registrySkillInstallationService = new RegistrySkillInstallationService(this.db, () =>
      this.skillHub.getSkillRepositoryService(),
    );
    this.nativeObserver = new NativeSubAgentObserver(this);
    this.agentRuntimeLifecycle = new AgentRuntimeLifecycle((hookType, name, error) => {
      this.app.logger.warn(`[AgentOrchestrator] ${hookType} hook "${name}" failed; continuing agent execution.`, {
        error,
      });
    });
    this.nativeMonitorSyncService = new NativeAgentMonitorSyncService(this);
    this.installNativeMonitorHook();
    (this.app as typeof this.app & { agentRuntimeLifecycle: AgentRuntimeLifecycle }).agentRuntimeLifecycle =
      this.agentRuntimeLifecycle;
  }

  async beforeLoad() {
    this.db.registerRepositories({ RoutingBindingRepository });
    // Import collection definitions
    await this.db.import({ directory: path.resolve(__dirname, 'collections') });

    this.db.addMigrations({
      namespace: this.name,
      directory: path.resolve(__dirname, 'migrations'),
      context: { plugin: this },
    });
  }

  async load() {
    normalizeHierarchyInvocationIndex(this.db);
    await this.skillHub.load();

    // --- ACL ---
    this.app.acl.registerSnippet({
      name: `pm.${this.name}`,
      actions: [
        'orchestratorConfig:*',
        'orchestratorTracing:*',
        'agentMonitor:*',
        'agentUsage:*',
        'agentGovernance:*',
        'agentHierarchy:*',
        'agentKnowledgeInsights:*',
        'agentMemoryContexts:*',
        'agentLoopPatterns:*',
        'agentLoopRuns:*',
        'agentLoopSteps:*',
        'agentLoopEvents:*',
        'agentHarnessProfiles:*',
        'agentExecutionSpans:*',
        'skillDefinitions:*',
        'skillExecutions:*',
        'skillLoopConfigs:*',
        'skillHub:*',
        'skillWorkerConfigs:*',
      ],
    });

    // Allow any logged-in user to read available skills and loop configs.
    // This mirrors the plugin-ai pattern (acl.allow with 'loggedIn')
    // so that non-admin users with AI roles can use skills without
    // requiring manual snippet assignment per role.
    // Create/update/destroy remain restricted to admin roles via the snippet above.
    this.app.acl.allow('skillDefinitions', 'list', 'loggedIn');
    this.app.acl.allow('skillDefinitions', 'get', 'loggedIn');
    this.app.acl.allow('skillLoopConfigs', 'list', 'loggedIn');
    this.app.acl.allow('skillLoopConfigs', 'get', 'loggedIn');
    this.app.acl.allow('skillExecutions', 'list', 'loggedIn');
    this.app.acl.allow('skillExecutions', 'get', 'loggedIn');
    this.app.acl.allow('skillHub', 'download', 'loggedIn');
    this.app.acl.allow('skillHub', 'listTemplates', 'loggedIn');
    this.app.acl.allow('agentMonitor', ['list', 'get'], 'loggedIn');
    // ACL runs before the resource handler, so every owner-facing loop action must be listed
    // here; ownership itself is enforced inside each handler by LoopRunRepository.
    this.app.acl.allow(
      'agentLoops',
      [
        'list',
        'get',
        'runNow',
        'pause',
        'resume',
        'cancel',
        'retry',
        'escalate',
        'acceptResult',
        'rejectResult',
        'status',
      ],
      'loggedIn',
    );
    this.app.acl.allow('agentLoopApprovals', ['list', 'get', 'decide'], 'loggedIn');
    this.app.acl.allow('agentLoopArtifactsView', ['list', 'get'], 'loggedIn');
    this.app.acl.allow('agentLoopEventsStream', ['stream'], 'loggedIn');
    this.app.acl.allow('agentCodeMode', ['preview', 'grant', 'revoke', 'trace'], 'loggedIn');
    this.app.acl.allow('agentAutoApproval', ['get', 'set', 'eligible'], 'loggedIn');

    this.installGovernanceHooks();
    this.installParallelInterruptActionsFix();
    this.app.resourceManager.use(
      async (ctx, next) => {
        if (
          [
            'agentHierarchyInvocations',
            'agentSessionAutoApprovals',
            'agentCodeModeGrants',
            'agentCodeModeExecutions',
            'agentCodeModeCalls',
            'agentAutoApprovalCheckpoints',
            'agentRoutingGraphLocks',
          ].includes(ctx.action?.resourceName ?? '')
        ) {
          return ctx.throw(403, ctx.t('Hierarchy invocation records are not directly accessible.'));
        }
        return next();
      },
      { tag: 'orchestrator-hierarchy-record-protection', after: 'acl' },
    );
    this.app.resourceManager.use(
      async (ctx, next) => {
        const { resourceName, actionName } = ctx.action || {};
        if (
          this.governanceEnabled &&
          typeof resourceName === 'string' &&
          [
            'agentGovernancePolicies',
            'agentGovernancePolicyVersions',
            'agentGovernancePromptBindings',
            'agentGovernanceAuditEvents',
          ].includes(resourceName) &&
          actionName
        ) {
          return ctx.throw(403, ctx.t('Governance records are only available through governance actions.'));
        }
        try {
          await next();
        } catch (error) {
          if (error instanceof ManagedPromptError) return ctx.throw(403, ctx.t(error.message));
          throw error;
        }
      },
      { tag: 'orchestrator-governance-record-protection', after: 'acl' },
    );
    const governanceAdmission = createGovernanceAdmission(this, () => this.governanceEnabled);
    this.app.resourceManager.use(async (ctx, next) => governanceAdmission(ctx as Context, next), {
      tag: 'orchestrator-governance-admission',
      after: 'acl',
    });

    this.app.resourceManager.use(async (ctx, next) => validateRoutingBindingAction(ctx as Context, next), {
      tag: 'orchestrator-routing-binding-validation',
      after: 'acl',
    });
    this.app.resourceManager.use(async (ctx, next) => guardHierarchyEnrollment(ctx as Context, next), {
      tag: 'orchestrator-hierarchy-enrollment',
      after: 'acl',
    });
    this.app.resourceManager.use(async (ctx, next) => guardManagedChildActions(ctx as Context, next), {
      tag: 'orchestrator-hierarchy-child-protection',
      after: 'orchestrator-hierarchy-enrollment',
    });
    this.app.resourceManager.use(async (ctx, next) => guardAutoApprovalDecision(ctx as Context, next), {
      tag: 'orchestrator-auto-approval-decision',
      after: 'orchestrator-hierarchy-child-protection',
    });
    this.app.resourceManager.use(async (ctx, next) => this.hierarchyCancellation.middleware(ctx as Context, next), {
      tag: 'orchestrator-hierarchy-cancellation',
      after: 'orchestrator-hierarchy-child-protection',
    });

    // Data scoping for skillExecutions: a logged-in non-admin user may only
    // read their own executions. Rows hold inputArgs / stdout / output files,
    // so an unscoped list/get would leak one user's data to another. Admins
    // (root/admin roles) keep full visibility. This mirrors the owner/admin
    // check enforced by skillHub:download.
    this.app.resourceManager.use(
      async (ctx, next) => {
        const { resourceName, actionName } = ctx.action || {};
        if (resourceName === 'skillExecutions' && (actionName === 'list' || actionName === 'get')) {
          if (!isAdminUser(ctx)) {
            const userId = currentUserId(ctx);
            const ownerFilter = userId ? { triggeredById: userId } : { triggeredById: null };
            ctx.action?.mergeParams({ filter: ownerFilter });
          }
        }
        await next();
      },
      { tag: 'orchestrator-skill-executions-scope', after: 'acl' },
    );

    this.app.resourceManager.use(
      async (ctx, next) => {
        const { resourceName, actionName } = ctx.action || {};
        if (resourceName !== 'skillDefinitions') {
          await next();
          return;
        }

        const values = ctx.action?.params?.values || {};
        if (actionName === 'create' || actionName === 'update') {
          try {
            if (Object.prototype.hasOwnProperty.call(values, 'inputSchema')) {
              validateInputSchemaDefinition(values.inputSchema);
            }

            if (actionName === 'create') {
              const toolName = buildSkillToolName(values.name);
              await assertSkillToolNameAvailable(ctx.db, toolName);
              values.toolName = toolName;
            } else {
              const existing = await ctx.db.getRepository('skillDefinitions').findOne({
                filterByTk: ctx.action?.params?.filterByTk,
              });
              if (existing) {
                const stableToolName = getSkillToolName(existing);
                if (values.toolName && values.toolName !== stableToolName) {
                  ctx.throw(400, 'toolName is immutable after a skill is created.');
                  return;
                }
                values.toolName = stableToolName;
              }
            }
          } catch (error) {
            ctx.throw(400, error instanceof Error ? error.message : String(error));
            return;
          }
        }

        if (actionName === 'destroy') {
          const existing = await ctx.db.getRepository('skillDefinitions').findOne({
            filterByTk: ctx.action?.params?.filterByTk,
          });
          if (existing) {
            const toolName = getSkillToolName(existing);
            const agentUsernames = await this.skillHub.skillAccessService.findAgentUsernamesUsingTool(toolName);
            if (agentUsernames.length > 0) {
              ctx.throw(
                409,
                `Skill tool "${toolName}" is still bound to AI employees: ${agentUsernames.join(
                  ', ',
                )}. Disable or unbind it before deletion.`,
              );
              return;
            }
          }
        }

        await next();

        // When a skill is disabled via update, cascade-remove its tool from all AI employee
        // bindings. This prevents stale bindings from allowing execution of disabled skills.
        if (actionName === 'update' && values.enabled === false) {
          const tk = ctx.action?.params?.filterByTk;
          if (tk) {
            const skillRecord = await ctx.db.getRepository('skillDefinitions').findOne({ filterByTk: tk });
            if (skillRecord) {
              const toolName = getSkillToolName(skillRecord);
              if (toolName) {
                await this.skillHub.skillAccessService.cascadeDisableSkill(toolName);
              }
            }
          }
        }

        if ((actionName === 'list' || actionName === 'get') && !isAdminUser(ctx)) {
          ctx.body = redactSkillResponse(ctx.body);
        }
      },
      { tag: 'orchestrator-skill-definition-policy', after: 'acl' },
    );

    this.app.resourceManager.use(
      async (ctx, next) => {
        const { resourceName, actionName } = ctx.action || {};
        if (resourceName === 'agentMemoryContexts' && (actionName === 'create' || actionName === 'update')) {
          await validateAgentMemoryContextValues(ctx);
        }
        await next();
      },
      { tag: 'orchestrator-agent-memory-context-policy', after: 'acl' },
    );

    // --- Register External Tool Only ---
    // Native @nocobase/plugin-ai owns reasoning, planning/replanning and sub-agent dispatch.
    // The orchestrator no longer injects planning prompts or registers self-state AI tools; it
    // drives work through the Loop Control Plane (trigger → durable run → worker → verifier).
    const toolsManager = getAIToolsManager(this.app);
    toolsManager.registerTools(createExternalRagSearchTool(this));
    toolsManager.registerTools(createHierarchicalAgentTools(this));

    // --- Loop Control Plane runtime ---
    const patterns = new LoopPatternService(this.db, employeeHarnessResolver(this), async () =>
      worktreeCapability(this),
    );
    const triggers = new LoopTriggerService(this.db, patterns, this.app.log);
    this.loopScheduler = new LoopSchedulerService(this, patterns, triggers);
    this.loopWorker = new LoopWorkerService(this.app, this.db);
    if (this.app.pm?.get?.('workflow')) {
      this.loopWorkflow = new LoopWorkflowService(this);
      this.loopWorkflow.load();
      registerLoopGateTasks(this, this.loopWorkflow);
    }
    this.loopScheduler.install();
    this.app.on?.('afterStart', this.startLoopWorker);
    (this.stopLoopRuntime as { _reinitializable?: boolean })._reinitializable = true;
    this.app.prependListener('beforeStop', this.stopLoopRuntime);
    this.app.on?.('beforeReload', this.stopLoopRuntime);
    this.app.on('beforeDestroy', this.disposeRuntime);

    registerAgentLoopResource(this);
    registerAgentLoopApprovalResource(this);
    registerAgentLoopArtifactResource(this);
    registerAgentLoopEventsStreamResource(this);
    registerAgentHarnessProfileResource(this);
    registerAgentGovernanceResource(this);
    registerHierarchicalRoutingResource(this);
    registerAgentAutoApprovalResource(this);
    registerAgentCodeModeResource(this);
    registerAgentUsageResource(this);

    // --- Native plugin-ai Monitor Resource ---
    registerAgentMonitorResource(this);
    registerAgentKnowledgeInsightsResource(this);
    this.installNativeObserver();
    this.app.on?.('afterStart', this.installNativeObserver);

    // --- Register Tracing Resource (Phase 5) ---
    // Custom read-only resource for the Swarm Tracing admin page.
    registerTracingResource(this);

    // --- Log Retention ---
    // Daily prune of orchestratorLogs / agentExecutionSpans to keep tables bounded.
    // Override window via env: ORCHESTRATOR_LOG_RETENTION_DAYS (default 30).
    this.logRetentionJob = this.app.cronJobManager.addJob({
      cronTime: '0 30 2 * * *',
      onTick: async () => {
        let lock: Awaited<ReturnType<typeof this.app.lockManager.tryAcquire>>;
        try {
          lock = await this.app.lockManager.tryAcquire(`agent-orchestrator:log-retention:${this.app.name}`);
        } catch (error) {
          if (error instanceof Error && error.constructor.name === 'LockAcquireError') return;
          this.app.log.error('[AgentOrchestrator] Log retention lock acquisition failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        try {
          await lock.runExclusive(async () => {
            const days = await resolveTracingRetentionDays(this);
            const cutoff = new Date(Date.now() - days * 86400000);
            const repo = this.db.getRepository('orchestratorLogs');
            const spansRepo = this.db.getRepository('agentExecutionSpans');
            const deletedLogs = repo
              ? await repo.destroy({
                  filter: { createdAt: { $lt: cutoff.toISOString() } },
                })
              : 0;
            const deletedSpans = spansRepo
              ? await spansRepo.destroy({
                  // Model-call rows are the accounting ledger; trace retention must not remove
                  // usage needed for future totals and historical price snapshots.
                  filter: {
                    $and: [
                      { $or: [{ type: { $ne: 'model_call' } }, { type: null }] },
                      {
                        $or: [
                          { source: 'native-plugin-ai', nativeActivityAt: { $lt: cutoff.toISOString() } },
                          {
                            source: 'native-plugin-ai',
                            nativeActivityAt: null,
                            startedAt: { $lt: cutoff.toISOString() },
                          },
                          {
                            source: 'native-plugin-ai',
                            nativeActivityAt: null,
                            startedAt: null,
                            createdAt: { $lt: cutoff.toISOString() },
                          },
                          { source: { $ne: 'native-plugin-ai' }, createdAt: { $lt: cutoff.toISOString() } },
                          { source: null, createdAt: { $lt: cutoff.toISOString() } },
                        ],
                      },
                    ],
                  },
                })
              : 0;
            this.app.log.info(
              `[AgentOrchestrator] Pruned ${deletedLogs} orchestratorLogs and ${deletedSpans} agentExecutionSpans rows older than ${days} day(s).`,
            );
          }, 120_000);
        } catch (e) {
          this.app.log.error('[AgentOrchestrator] Log retention job failed', {
            error: e instanceof Error ? e.message : String(e),
          });
        }
      },
    });

    // --- Skill Metrics Aggregation ---
    // Daily roll-up of skillExecutions into per-skill/per-employee metrics for
    // operational dashboards. Override schedule via env: SKILL_METRICS_CRON (default 03:00).
    this.skillMetricsJob = this.app.cronJobManager.addJob({
      cronTime: process.env.SKILL_METRICS_CRON || '0 0 3 * * *',
      onTick: async () => {
        let lock: Awaited<ReturnType<typeof this.app.lockManager.tryAcquire>>;
        try {
          lock = await this.app.lockManager.tryAcquire(`agent-orchestrator:skill-metrics:${this.app.name}`);
        } catch (error) {
          if (error instanceof Error && error.constructor.name === 'LockAcquireError') return;
          this.app.log.error('[AgentOrchestrator] Skill metrics lock acquisition failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        try {
          await lock.runExclusive(async () => {
            await this.aggregateSkillMetrics();
          }, 120_000);
        } catch (e) {
          this.app.log.error('[AgentOrchestrator] Skill metrics aggregation job failed', {
            error: e instanceof Error ? e.message : String(e),
          });
        }
      },
    });

    // Native sub-agent conversations are owned by @nocobase/plugin-ai. This
    // plugin only observes their execution spans and policy context.
  }

  private async aggregateSkillMetrics() {
    const yesterday = new Date(Date.now() - 86400000);
    yesterday.setUTCHours(0, 0, 0, 0);
    const today = new Date(yesterday.getTime() + 86400000);

    const repo = this.db.getRepository('skillExecutions');
    if (!repo) return;

    const rows = await repo.find({
      filter: {
        createdAt: {
          $gte: yesterday.toISOString(),
          $lt: today.toISOString(),
        },
      },
      fields: ['skillId', 'aiEmployeeUsername', 'status', 'durationMs'],
    });

    type MetricKey = string;
    interface MetricBucket {
      executions: number;
      successes: number;
      failures: number;
      timeouts: number;
      durations: number[];
    }

    const buckets = new Map<MetricKey, MetricBucket>();

    for (const row of rows) {
      const skillId = String(row.get?.('skillId') || '');
      const username = String(row.get?.('aiEmployeeUsername') || '');
      const status = String(row.get?.('status') || '');
      const durationMs = Number(row.get?.('durationMs') || 0);
      if (!skillId) continue;

      const key = `${skillId}:${username}`;
      if (!buckets.has(key)) {
        buckets.set(key, { executions: 0, successes: 0, failures: 0, timeouts: 0, durations: [] });
      }
      const bucket = buckets.get(key) ?? { executions: 0, successes: 0, failures: 0, timeouts: 0, durations: [] };
      bucket.executions += 1;
      if (status === 'succeeded') bucket.successes += 1;
      else if (status === 'timeout') bucket.timeouts += 1;
      else if (status === 'failed') bucket.failures += 1;
      if (durationMs > 0) bucket.durations.push(durationMs);
    }

    const metricsRepo = this.db.getRepository('skillMetrics');
    if (!metricsRepo) return;

    let upserted = 0;
    for (const [key, bucket] of buckets) {
      const firstColon = key.indexOf(':');
      const skillId = key.substring(0, firstColon);
      const employeeUsername = key.substring(firstColon + 1);
      const sortedDurations = [...bucket.durations].sort((a, b) => a - b);
      const p95Index = Math.max(0, Math.ceil(sortedDurations.length * 0.95) - 1);
      const totalDuration = sortedDurations.reduce((sum, d) => sum + d, 0);

      await metricsRepo.updateOrCreate({
        filterKeys: ['skillId', 'employeeUsername', 'period'],
        values: {
          skillId: skillId,
          employeeUsername,
          period: yesterday.toISOString(),
          executions: bucket.executions,
          successes: bucket.successes,
          failures: bucket.failures,
          timeouts: bucket.timeouts,
          avgDurationMs: bucket.durations.length ? Math.round(totalDuration / bucket.durations.length) : 0,
          p95DurationMs: sortedDurations.length > 1 ? sortedDurations[p95Index] : sortedDurations[0] || 0,
          totalDurationMs: totalDuration,
        },
      });
      upserted += 1;
    }

    this.app.log.info(
      `[AgentOrchestrator] Skill metrics aggregated for ${yesterday
        .toISOString()
        .slice(0, 10)}: ${upserted} metric row(s).`,
    );
  }

  async install() {
    await this.skillHub.install();
    await initializeRoutingGraphLock(this.db);
    await ensureAgentOrchestratorIndexes(this.db);
  }

  async upgrade() {
    await initializeRoutingGraphLock(this.db);
    await ensureAgentOrchestratorIndexes(this.db);
  }

  async afterEnable() {
    this.governanceEnabled = true;
    this.installGovernanceHooks();
    this.installParallelInterruptActionsFix();
    this.installNativeMonitorHook();
  }
  async afterDisable() {
    await this.stopLoopRuntime();
    this.removeCronJobs();
    await this.skillHub?.beforeStop();
    await this.loopScheduler?.dispose();
    this.governanceEnabled = false;
    this.hierarchyCancellation.abortAll();
    this.removeManagedPromptProtection?.();
    this.removeManagedPromptProtection = undefined;
    this.removeNativeUsageAttribution?.();
    this.removeNativeUsageAttribution = undefined;
    this.removeParallelInterruptActionsPatch?.();
    this.removeParallelInterruptActionsPatch = undefined;
    this.nativeObserver?.uninstall();
    this.removeNativeMonitorHook?.();
    this.removeNativeMonitorHook = undefined;
  }
  async remove() {}

  async beforeStop() {
    this.governanceEnabled = false;
    this.hierarchyCancellation.abortAll();
    this.removeManagedPromptProtection?.();
    this.removeManagedPromptProtection = undefined;
    this.removeNativeUsageAttribution?.();
    this.removeNativeUsageAttribution = undefined;
    this.removeParallelInterruptActionsPatch?.();
    this.removeParallelInterruptActionsPatch = undefined;
    this.app.off?.('afterStart', this.installNativeObserver);
    this.app.removeListener?.('afterStart', this.installNativeObserver);
    this.app.off?.('afterStart', this.startLoopWorker);
    this.app.removeListener?.('afterStart', this.startLoopWorker);
    this.removeCronJobs();
    await this.loopWorker?.stop();
    await this.loopWorkflow?.stop();
    await this.loopScheduler?.dispose();
    this.nativeObserver?.uninstall();
    this.removeNativeMonitorHook?.();
    this.removeNativeMonitorHook = undefined;
    await this.skillHub.beforeStop();
    resetRunEventBus();
  }

  private removeCronJobs() {
    if (this.logRetentionJob) {
      this.app.cronJobManager.removeJob(this.logRetentionJob);
      this.logRetentionJob = undefined;
    }
    if (this.skillMetricsJob) {
      this.app.cronJobManager.removeJob(this.skillMetricsJob);
      this.skillMetricsJob = undefined;
    }
  }

  private readonly stopLoopRuntime = async () => {
    this.removeCronJobs();
    this.loopScheduler?.stop();
    await Promise.all([this.loopWorker?.stop(), this.loopWorkflow?.stop(), this.skillHub?.stopBackground()]);
  };

  private readonly disposeRuntime = async () => {
    this.app.off('beforeStop', this.stopLoopRuntime);
    this.app.off('beforeDestroy', this.disposeRuntime);
    await this.beforeStop();
  };

  async handleSyncMessage(message: unknown) {
    this.hierarchyCancellation.handleSyncMessage(message);
    await this.loopScheduler?.handleSyncMessage(message);
    await this.loopWorker?.handleSyncMessage(message);
  }

  private readonly startLoopWorker = async () => {
    this.loopWorker?.start();
    await this.loopWorkflow?.start();
  };

  private installGovernanceHooks() {
    if (!this.removeManagedPromptProtection)
      this.removeManagedPromptProtection = installManagedPromptProtection(this.db);
    if (!this.removeNativeUsageAttribution) this.removeNativeUsageAttribution = installNativeUsageAttribution(this);
  }

  private installParallelInterruptActionsFix() {
    if (!this.removeParallelInterruptActionsPatch) {
      this.removeParallelInterruptActionsPatch = installParallelInterruptActionsPatch();
    }
  }

  private installNativeMonitorHook() {
    if (this.removeNativeMonitorHook || !this.agentRuntimeLifecycle || !this.nativeMonitorSyncService) return;
    this.removeNativeMonitorHook = this.agentRuntimeLifecycle.registerAfterRunHook('native-monitor', (context) => {
      if (context.source !== 'api' || !context.sessionId) return;
      // The custom API lifecycle is best effort, not a global core hook. A detached bounded
      // page avoids delaying the response; durable usage events support later reconciliation.
      this.nativeMonitorSyncService.syncSession(context.sessionId).catch((error: unknown) => {
        try {
          this.app.logger.warn('[AgentOrchestrator] Failed to sync API agent telemetry.', { error });
        } catch {
          // Telemetry logging cannot affect native agent execution.
        }
      });
    });
  }
}

export default PluginAgentOrchestratorServer;
