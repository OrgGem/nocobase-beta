/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model, Transaction } from '@nocobase/database';
/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { resolve } from 'path';
import { createReadStream, createWriteStream, unlinkSync } from 'fs';
import * as os from 'os';
import { WorkflowSandboxRunner } from './services/WorkflowSandboxRunner';
import { SkillWorkflowService } from './services/SkillWorkflowService';
import { registerInstallApprovals } from './services/install-approvals';
import { FileManager, type OutputFileInfo } from '../services/FileManager';
import { SkillManager } from '../services/SkillManager';
import { createSkillExecuteTool } from '../tools/skill-execute';
import { McpController } from './mcp/McpController';
import { SkillRepositoryService } from '../services/SkillRepositoryService';
import { gitListSkills, gitSyncSkills } from './actions/git-import';
import { createGitImportRequestMethodPolicy } from './middlewares/git-import-request-method-policy';
import { parseJsonText, stringifyJsonText, parseJsonLike } from './utils/json-fields';
import { getOrchestratorTraceContext } from '../services/ExecutionSpanService';
import { harnessTimeoutMs, resolveTraceHarness } from '../services/harness-runtime-policy';
import { runWithDistributedLock } from '../utils/ha-lock';
import { tryGetAIToolsManager } from '../utils/ai-manager';
import type { ToolsRuntime } from '@nocobase/ai';
import { SkillAccessService } from '../services/SkillAccessService';
import { validateSkillInput } from '../services/InputSchemaValidator';
import { currentUserId } from '../utils/ctx-utils';
import { getSkillToolName, normalizeSkillToolScope, readRecordValue } from '../utils/skill-tool-name';

type LegacySkillResult = {
  status: string;
  stdout: string;
  stderr: string;
  files: OutputFileInfo[];
  durationMs: number;
  workflowExecutionId?: string | number;
};

type ToolRuntimeInput = string | ToolsRuntime | undefined;
type ExecuteSkillOptions = {
  privileged?: boolean;
};
function normalizeToolRuntime(runtime: ToolRuntimeInput): ToolsRuntime | undefined {
  if (!runtime) return undefined;
  if (typeof runtime === 'string') {
    return { toolCallId: runtime, writer: () => {} };
  }
  return runtime;
}

function assignToolRuntime(ctx: any, runtime: ToolRuntimeInput) {
  const normalizedRuntime = normalizeToolRuntime(runtime);
  if (!ctx || !normalizedRuntime) return () => {};
  const previousRuntime = ctx.runtime;
  ctx.runtime = normalizedRuntime;
  return () => {
    if (previousRuntime === undefined) {
      delete ctx.runtime;
    } else {
      ctx.runtime = previousRuntime;
    }
  };
}

/**
 * Simple in-memory rate limiter per user.
 * shortcut: per-process sliding window (scales by HA replica count), move to shared cache/DB if strict global quota is required.
 */
class RateLimiter {
  private userExecutions = new Map<string, number[]>();

  constructor(
    private readonly maxExecutions: number = 10,
    private readonly windowMs: number = 60 * 1000, // 1 minute
  ) {}

  /**
   * Check if the user is allowed to execute.
   * @returns true if allowed, false if rate limited.
   */
  check(userId: string): boolean {
    const now = Date.now();
    const executions = this.userExecutions.get(userId) || [];

    // Remove expired entries
    const valid = executions.filter((t) => now - t < this.windowMs);
    this.userExecutions.set(userId, valid);

    if (valid.length >= this.maxExecutions) {
      return false;
    }

    valid.push(now);
    return true;
  }

  /** Get remaining executions for a user */
  remaining(userId: string): number {
    const now = Date.now();
    const executions = (this.userExecutions.get(userId) || []).filter((t) => now - t < this.windowMs);
    return Math.max(0, this.maxExecutions - executions.length);
  }

  /** Periodically clean up expired entries (call from interval) */
  cleanup() {
    const now = Date.now();
    for (const [userId, executions] of this.userExecutions) {
      const valid = executions.filter((t) => now - t < this.windowMs);
      if (valid.length === 0) {
        this.userExecutions.delete(userId);
      } else {
        this.userExecutions.set(userId, valid);
      }
    }
  }
}

export class SkillHubSubFeature {
  sandboxRunner!: WorkflowSandboxRunner;
  workflowService!: SkillWorkflowService;
  fileManager!: FileManager;
  skillManager!: SkillManager;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private backgroundStopping = false;
  private readonly backgroundRuns = new Set<Promise<void>>();

  private runBackground(operation: () => Promise<unknown>): Promise<void> {
    if (this.backgroundStopping) return Promise.resolve();
    const running = Promise.resolve()
      .then(async () => {
        if (!this.backgroundStopping) await operation();
      })
      .catch((error: unknown) => {
        this.app.logger.error('[skill-hub] Background task failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => this.backgroundRuns.delete(running));
    this.backgroundRuns.add(running);
    return running;
  }

  async stopBackground() {
    this.backgroundStopping = true;
    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
    this.cleanupInterval = null;
    await this.workflowService?.stop();
    await Promise.all(this.backgroundRuns);
  }
  private mcpController!: McpController;
  private skillRepoService!: SkillRepositoryService;
  readonly skillAccessService: SkillAccessService;
  private rateLimiter = new RateLimiter(
    parseInt(process.env.SKILL_HUB_RATE_LIMIT_MAX || '10', 10),
    parseInt(process.env.SKILL_HUB_RATE_LIMIT_WINDOW_MS || '60000', 10),
  );
  private skillTemplates = new Map<string, any>();
  private readonly afterStart = async () => {
    this.backgroundStopping = false;
    await this.registerAITools();
    this.startCleanupInterval();
    await this.workflowService.start();
    await this.skillManager.seedDefaults().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      (this as any).app.logger.error(`[skill-hub] Failed to seed default skills: ${message}`);
    });
  };

  constructor(private plugin: any) {
    this.skillAccessService = new SkillAccessService(plugin);
  }

  get app() {
    return this.plugin.app;
  }
  get db() {
    return this.plugin.db;
  }
  get name() {
    return this.plugin.name;
  }

  getSkillRepositoryService(): SkillRepositoryService {
    return this.skillRepoService;
  }

  async load() {
    // 1. Collections and migrations are now handled by parent orchestrator plugin

    // 2. Init services
    const storagePath = resolve(process.cwd(), 'storage', 'plugin-skill-hub'); // Keep old storage path for backwards compatibility
    this.fileManager = new FileManager(storagePath);
    this.sandboxRunner = new WorkflowSandboxRunner(this.app, this.fileManager);
    this.skillManager = new SkillManager((this as any).db);
    this.skillRepoService = new SkillRepositoryService(storagePath);
    this.mcpController = new McpController(this);
    this.workflowService = new SkillWorkflowService(
      this.plugin,
      this.fileManager,
      this.skillRepoService,
      this.sandboxRunner,
    );
    this.workflowService.load();
    registerInstallApprovals(this.plugin, this.workflowService);

    // 3. Register REST actions
    (this as any).app.resourceManager.use(createGitImportRequestMethodPolicy());
    (this as any).app.resourceManager.define({
      name: 'skillHub',
      actions: {
        download: this.handleDownload.bind(this),
        test: this.handleTest.bind(this),
        initEnv: this.handleInitEnv.bind(this),
        clearStorage: this.handleClearStorage.bind(this),
        mcpListTools: this.mcpController.listTools.bind(this.mcpController),
        mcpCallTool: this.mcpController.callTool.bind(this.mcpController),
        listTemplates: this.handleListTemplates.bind(this),
        gitListSkills,
        gitSyncSkills,
      },
    });

    // 4.5. Register DB hooks for automatic storage physical cleanup
    (this as any).db.on('skillExecutions.afterDestroy', async (model: Model) => {
      const execId = model.get('id');
      try {
        const dir = this.fileManager.getExecDir(String(execId));
        if (require('fs').existsSync(dir)) {
          require('fs').rmSync(dir, { recursive: true, force: true });
        }
      } catch (err) {
        (this as any).app.logger.error(`[skill-hub] Failed to cleanup physical storage for execId ${execId}`, {
          error: err,
        });
      }
    });

    (this as any).db.on('skillDefinitions.afterSave', async (model: Model, options: { transaction?: Transaction }) => {
      // If a zip file was uploaded, extract it and update the skill record
      if (model.changed('fileId') && model.get('fileId')) {
        try {
          const attachment = await (this as any).db.getRepository('attachments').findOne({
            filter: { id: model.get('fileId') },
            transaction: options.transaction,
          });

          if (attachment) {
            const fileManager = (this as any).app.pm.get('@nocobase/plugin-file-manager') as any;
            if (!fileManager) {
              (this as any).app.logger.warn('[skill-hub] plugin-file-manager not found, cannot extract skill package');
              return;
            }

            const rawStorageId = attachment.get('storageId') || attachment.storageId;
            let matchedKey = null;
            if (rawStorageId) {
              const strId = String(rawStorageId);
              for (const key of fileManager.storagesCache.keys()) {
                if (String(key) === strId) {
                  matchedKey = key;
                  break;
                }
              }
            }

            const attachmentObj = typeof attachment.toJSON === 'function' ? attachment.toJSON() : { ...attachment };
            if (matchedKey !== null) {
              attachmentObj.storageId = matchedKey;
            }

            const streamData = await fileManager.getFileStream(attachmentObj);
            if (!streamData || !streamData.stream) {
              (this as any).app.logger.warn(
                `[skill-hub] Could not get file stream for attachment ${attachment.get('id')}`,
              );
              return;
            }

            const tempZipPath = resolve(os.tmpdir(), `skill_${Date.now()}_${model.get('id')}.zip`);

            await new Promise((resolve, reject) => {
              const writeStream = createWriteStream(tempZipPath);
              streamData.stream.pipe(writeStream);
              writeStream.on('finish', resolve);
              writeStream.on('error', reject);
              streamData.stream.on('error', reject);
            });

            if (require('fs').existsSync(tempZipPath)) {
              const skillName = model.get('name');
              const { metadata, instructions } = await this.skillRepoService.extractSkillPackage(
                skillName,
                tempZipPath,
              );
              const code = this.skillRepoService.getSkillCode(skillName);

              const updateValues: any = {
                storageType: attachment.get('storageId') ? `storage-${attachment.get('storageId')}` : 'local',
              };
              if (code) updateValues.codeTemplate = code;
              if (metadata.description) updateValues.description = metadata.description;
              if (metadata.title) updateValues.title = metadata.title;
              if (metadata.language) updateValues.language = metadata.language;
              if (metadata.inputSchema)
                updateValues.inputSchema = stringifyJsonText(parseJsonLike(metadata.inputSchema, null));
              if (metadata.interactionSchema)
                updateValues.interactionSchema = stringifyJsonText(parseJsonLike(metadata.interactionSchema, null));
              if (metadata.packages)
                updateValues.packages = stringifyJsonText(parseJsonLike(metadata.packages, []), []);
              if (metadata.timeoutSeconds) updateValues.timeoutSeconds = metadata.timeoutSeconds;
              if (instructions) updateValues.instructions = instructions;

              await (this as any).db.getRepository('skillDefinitions').update({
                filter: { id: model.get('id') },
                values: updateValues,
                transaction: options.transaction,
              });

              unlinkSync(tempZipPath);
              (this as any).app.logger.info(`[skill-hub] Successfully extracted zip and updated skill: ${skillName}`);
            }
          }
        } catch (err) {
          (this as any).app.logger.error(`[skill-hub] Failed to unpack skill zip`, { error: err });
        }
      }
    });

    // 6. Register AI tools + subscriptions (deferred — after all plugins loaded)
    (this as any).app.on('afterStart', this.afterStart);
  }

  private async resolveRuntimePolicy(
    traceContext: ReturnType<typeof getOrchestratorTraceContext>,
    skill: any,
    aiEmployeeUsername?: string,
  ): Promise<{ timeoutSeconds?: number; spillMaxInlineBytes?: number } | null> {
    try {
      const harness = await resolveTraceHarness((this as any).db, {
        agentLoopRunId: traceContext?.agentLoopRunId,
        employeeUsername: traceContext?.employeeUsername || aiEmployeeUsername,
      });
      if (!harness) return null;

      const policy: { timeoutSeconds?: number; spillMaxInlineBytes?: number } = {};
      const timeoutMs = harnessTimeoutMs(harness, getSkillToolName(skill));
      if (timeoutMs) {
        const skillTimeoutSeconds = Number(skill.timeoutSeconds || skill.get?.('timeoutSeconds') || 60);
        policy.timeoutSeconds = Math.min(skillTimeoutSeconds, Math.ceil(timeoutMs / 1000));
      }
      if (harness.context.spill.maxInlineBytes) {
        policy.spillMaxInlineBytes = harness.context.spill.maxInlineBytes;
      }
      return Object.keys(policy).length ? policy : null;
    } catch (error) {
      (this as any).app.logger?.warn?.('[skill-hub] Failed to resolve harness runtime policy.', { error });
      return null;
    }
  }

  /**
   * Execute skill — called by both AI tool and REST test endpoint.
   * The managed workflow owns execution; this adapter preserves the existing tool result.
   * Pushes progress to SSE via runtime.writer (if within AI tool context).
   * Includes rate limiting and graceful abort propagation.
   */
  async executeSkill(
    skill: any,
    inputArgs: Record<string, unknown>,
    ctx?: any,
    options: ExecuteSkillOptions = {},
  ): Promise<any> {
    validateSkillInput(readRecordValue(skill, 'inputSchema'), inputArgs);
    const aiEmployeeUsername = await this.skillAccessService.assertCanExecute(ctx, skill, options);
    // ── Rate limiting ──
    const userId = currentUserId(ctx);
    if (userId) {
      if (!this.rateLimiter.check(String(userId))) {
        const remaining = this.rateLimiter.remaining(String(userId));
        throw new Error(
          `Rate limit exceeded. You can execute up to ${this.rateLimiter['maxExecutions']} ` +
            `skills per minute. Remaining: ${remaining}. Please wait and try again.`,
        );
      }
    }

    const traceContext = getOrchestratorTraceContext(ctx);
    const runtimePolicy = await this.resolveRuntimePolicy(traceContext, skill, aiEmployeeUsername);
    const workflowValues = await this.workflowService.executionValues();
    const execution = await (this as any).db.getRepository('skillExecutions').create({
      values: {
        ...workflowValues,
        skillSnapshot: typeof skill.toJSON === 'function' ? skill.toJSON() : { ...skill },
        skillId: skill.id,
        status: 'pending',
        inputArgs: stringifyJsonText(inputArgs, {}),
        sessionId: traceContext?.sessionId || ctx?.state?.sessionId || ctx?.action?.params?.values?.sessionId,
        aiEmployeeUsername,
        skillToolName: getSkillToolName(skill),
        orchestratorRootRunId: traceContext?.rootRunId,
        orchestratorSpanId: traceContext?.spanId,
        orchestratorParentSpanId: traceContext?.parentSpanId,
        orchestratorToolCallId: traceContext?.toolCallId,
        agentLoopRunId: traceContext?.agentLoopRunId,
        agentLoopStepId: traceContext?.agentLoopStepId,
        triggeredById: ctx?.state?.currentUser?.id,
        runtimePolicy,
      },
    });

    const execId = String(execution.id);
    const linkedSpanId = await this.linkSkillExecutionToSpan(traceContext, execId);
    if (linkedSpanId && String(linkedSpanId) !== String(traceContext?.spanId || '')) {
      await (this as any).db.getRepository('skillExecutions').update({
        filterByTk: execId,
        values: { orchestratorSpanId: linkedSpanId },
      });
    }

    (this as any).app.logger.info(
      `[skill-hub] Queued execution ${execId}: skill=${skill.get ? skill.get('name') : skill.name}, ` +
        `user=${userId || 'system'}`,
    );

    const result = await this.waitForWorkflowResult(
      execId,
      ctx,
      Math.min(
        Number(runtimePolicy?.timeoutSeconds || skill.timeoutSeconds || skill.get?.('timeoutSeconds') || 60),
        600,
      ),
    );

    // Build download URLs for output files (use base64 filename to prevent Markdown link breaks if LLM decodes spaces)
    const filesWithUrls = (result.files || []).map((f: any) => {
      const b64name = Buffer.from(f.name).toString('base64url');
      return {
        ...f,
        downloadUrl: `/api/skillHub:download?execId=${execId}&f=${b64name}`,
      };
    });

    return {
      ...result,
      files: filesWithUrls,
      execId,
      agentLoopRunId: traceContext?.agentLoopRunId,
      agentLoopStepId: traceContext?.agentLoopStepId,
    };
  }

  private async waitForWorkflowResult(execId: string, ctx: any, timeoutSeconds: number): Promise<LegacySkillResult> {
    const signal: AbortSignal | undefined = ctx?.req?.signal || ctx?.signal;
    const progressChannel = `skill-hub.progress.${execId}`;
    const progress = (value: unknown) =>
      ctx?.runtime?.writer?.({ action: 'skillProgress', body: { execId, ...(value as object) } });
    let timer: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let checkRunning = false;
    let stop: () => void = () => {};
    await this.app.pubSubManager.subscribe(progressChannel, progress);
    try {
      return await new Promise<LegacySkillResult>((resolve, reject) => {
        const cancel = (status: 'canceled' | 'timeout') => {
          this.workflowService
            .cancel(execId, status)
            .catch((error: unknown) => this.app.logger.warn('Skill cancellation will be reconciled', { error }));
          reject(
            new Error(
              ctx?.t?.(status === 'timeout' ? 'Skill workflow timed out' : 'Canceled by user', {
                ns: 'plugin-agent-orchestrator',
              }) || status,
            ),
          );
        };
        stop = () => cancel('canceled');
        signal?.addEventListener('abort', stop, { once: true });
        if (signal?.aborted) {
          stop();
          return;
        }
        const check = async () => {
          if (checkRunning) return;
          checkRunning = true;
          try {
            const row = await this.db.getRepository('skillExecutions').findOne({ filterByTk: execId });
            if (!row) throw new Error('Skill execution is unavailable');
            if (['succeeded', 'failed', 'timeout', 'canceled'].includes(row.status))
              resolve({
                status: row.status,
                stdout: row.stdout || '',
                stderr: row.stderr || '',
                files: parseJsonText(row.outputFiles, []),
                durationMs: row.durationMs || 0,
                workflowExecutionId: row.workflowExecutionId,
              });
          } catch (error) {
            reject(error);
          } finally {
            checkRunning = false;
          }
        };
        timer = setInterval(check, 500);
        deadline = setTimeout(() => cancel('timeout'), (timeoutSeconds + 90) * 1000);
        check();
      });
    } finally {
      clearInterval(timer);
      clearTimeout(deadline);
      signal?.removeEventListener('abort', stop);
      await this.app.pubSubManager.unsubscribe(progressChannel, progress);
    }
  }

  private async linkSkillExecutionToSpan(traceContext: any, executionId: string) {
    if (!traceContext?.rootRunId) return undefined;
    try {
      const repo = (this as any).db.getRepository('agentExecutionSpans');
      if (!repo) return undefined;

      let span = null;
      if (traceContext.toolCallId) {
        span = await repo.findOne({
          filter: {
            rootRunId: traceContext.rootRunId,
            toolCallId: traceContext.toolCallId,
          },
          sort: ['-id'],
        });
      }
      // spanId is normally the Sub-Agent root span. Only use it when there is
      // no tool-call identity; otherwise a beforeToolCall race could turn the
      // whole Sub-Agent run into a skill span.
      if (!traceContext.toolCallId && traceContext.spanId) {
        span = await repo.findOne({ filterByTk: traceContext.spanId });
      }
      if (!span) return undefined;

      const spanId = readRecordValue(span, 'id');
      await repo.update({
        filterByTk: spanId,
        values: {
          type: 'skill',
          skillExecutionId: executionId,
        },
      });
      return spanId;
    } catch (error) {
      (this as any).app.logger.warn('[skill-hub] Failed to link skill execution to agent span', error);
      return undefined;
    }
  }

  private async handleDownload(ctx: any, next: any) {
    const { execId, filename, f } = ctx.action.params;
    let targetFile = filename;
    if (f) {
      targetFile = Buffer.from(f, 'base64url').toString('utf8');
    }

    if (!execId || !targetFile) {
      ctx.throw(400, 'Missing execId or filename');
    }

    const currentUser = ctx?.state?.currentUser;
    if (!currentUser) {
      ctx.throw(401, 'Unauthorized');
    }

    const execution = await (this as any).db.getRepository('skillExecutions').findOne({
      filter: { id: execId },
    });

    if (!execution) {
      ctx.throw(404, 'Execution not found');
    }

    const isOwner = execution.triggeredById === currentUser.id;
    const isAdmin = currentUser.roles?.some((r: any) => r.name === 'root' || r === 'root' || r.name === 'admin');

    if (!isOwner && !isAdmin) {
      ctx.throw(403, 'Permission denied: you cannot view files from this execution');
    }

    const filePath = this.fileManager.getOutputFilePath(execId, targetFile);
    if (!filePath) {
      return ctx.throw(404, 'File not found');
    }

    ctx.attachment(targetFile);
    ctx.body = createReadStream(filePath);
    await next();
  }

  private async handleTest(ctx: any, next: any) {
    const { skillId, input } = ctx.action.params.values || {};
    if (!skillId) {
      ctx.throw(400, 'Missing skillId');
    }

    const skill = await (this as any).db.getRepository('skillDefinitions').findOne({
      filter: { id: skillId },
    });
    if (!skill) {
      ctx.throw(404, 'Skill not found');
    }

    const result = await this.executeSkill(skill, input || {}, ctx, { privileged: true });
    ctx.body = result;
    await next();
  }

  /**
   * Handle Init Environment request from admin UI.
   * Dispatches init task to all workers via EventQueue.
   */
  private async handleInitEnv(ctx: any, next: any) {
    ctx.throw(
      409,
      ctx.t('Skill Hub now uses AI Sandbox. Configure the runner and its runtime image.', {
        ns: 'plugin-agent-orchestrator',
      }),
    );
    await next();
  }

  private getSkillRecordId(skill: any) {
    return String(skill.get ? skill.get('id') : skill.id);
  }

  private resolveLoopInteractionSchema(loopConfig: any) {
    if (!loopConfig) return null;

    const schema = parseJsonText<Record<string, unknown> | null>(
      loopConfig.get ? loopConfig.get('schema') : loopConfig.schema,
      null,
    );
    const prompt = loopConfig.get ? loopConfig.get('prompt') : loopConfig.prompt;

    if (schema && typeof schema === 'object') {
      return prompt && !schema.prompt ? { ...schema, prompt } : schema;
    }

    if (prompt) {
      return {
        type: 'confirm',
        prompt,
      };
    }

    return null;
  }

  private async getLoopConfigsBySkillId(skillIds: Array<string | number>) {
    const ids = Array.from(new Set(skillIds.map((id) => String(id)).filter(Boolean)));
    const configsBySkillId = new Map<string, any>();
    if (!ids.length) return configsBySkillId;

    try {
      const configs = await (this as any).db.getRepository('skillLoopConfigs').find({
        filter: {
          enabled: true,
          skillId: {
            $in: ids,
          },
        },
        sort: ['-updatedAt'],
      });

      for (const config of configs || []) {
        const skillId = String(config.get ? config.get('skillId') : config.skillId);
        if (!configsBySkillId.has(skillId)) {
          configsBySkillId.set(skillId, config);
        }
      }
    } catch (err) {
      (this as any).app.logger.warn('[skill-hub] Failed to load loop configs', err);
    }

    return configsBySkillId;
  }

  async assertSkillReviewApproved(
    skill: unknown,
    runtime: ToolRuntimeInput,
    toolName: string,
    ctx?: { t?: (key: string, options: { ns: string }) => string },
  ) {
    const loopConfig = await this.db.getRepository('skillLoopConfigs').findOne({
      filter: { enabled: true, skillId: this.getSkillRecordId(skill) },
      sort: ['-updatedAt'],
    });
    const interactionSchema =
      this.resolveLoopInteractionSchema(loopConfig) || parseJsonText(readRecordValue(skill, 'interactionSchema'), null);
    if (!interactionSchema) return;

    const toolCallId = normalizeToolRuntime(runtime)?.toolCallId;
    const call = toolCallId
      ? await this.db.getRepository('aiToolMessages').findOne({ filter: { toolCallId, toolName } })
      : null;
    const decision = readRecordValue(readRecordValue(call, 'userDecision'), 'type');
    if (
      readRecordValue(call, 'auto') !== false ||
      readRecordValue(call, 'invokeStatus') !== 'pending' ||
      (decision !== 'approve' && decision !== 'edit')
    ) {
      const message =
        'Human review is required for this skill. Disable Auto call and approve the tool call before execution.';
      throw new Error(ctx?.t?.(message, { ns: 'plugin-agent-orchestrator' }) || message);
    }
  }

  private registerAITools() {
    try {
      // Register on the SAME tools manager the harness resolves from
      // (app.aiManager.toolsManager). Using pluginAI.ai.toolsManager here while
      // the harness reads app.aiManager.toolsManager would register skill tools
      // on one object and look them up on another if the wiring ever diverges.
      const toolsManager = tryGetAIToolsManager((this as any).app);
      if (!toolsManager) {
        (this as any).app.logger.warn('[skill-hub] plugin-ai not available, skip AI tool registration.');
        return;
      }

      // 1. General tool (list + execute)
      toolsManager.registerTools(createSkillExecuteTool(this));

      // 2. Dynamic tools — each enabled skill becomes a separate AI tool.
      toolsManager.registerDynamicTools(async (register: { registerTools: (options: any) => void }) => {
        try {
          const skills = await (this as any).db.getRepository('skillDefinitions').find({
            filter: { enabled: true },
          });

          if (!skills || skills.length === 0) return;

          const loopConfigsBySkillId = await this.getLoopConfigsBySkillId(
            skills.map((skill: any) => this.getSkillRecordId(skill)),
          );

          const tools = await Promise.all(
            skills.map(async (skill: any) => {
              const autoCall = !!skill.get('autoCall');
              const loopConfig = loopConfigsBySkillId.get(this.getSkillRecordId(skill));
              const loopInteractionSchema = this.resolveLoopInteractionSchema(loopConfig);
              const skillInteractionSchema = parseJsonText(skill.get('interactionSchema'), null);
              const interactionSchema = loopInteractionSchema || skillInteractionSchema;
              const requiresHumanReview = !!interactionSchema;
              const fullDescription = await this.getSkillDescriptionForAI(skill);
              const baseDescription = `${fullDescription || skill.get('description')}\nLanguage: ${skill.get(
                'language',
              )}`;
              const description = requiresHumanReview
                ? `${baseDescription}\n\nIMPORTANT: This skill is bound to a Skill Hub human-in-the-loop review template. Pass best-effort args; the user can approve, edit, or reject them before execution.`
                : baseDescription;
              return {
                scope: normalizeSkillToolScope(skill.get('toolScope')),
                execution: 'backend' as const,
                defaultPermission: (requiresHumanReview ? 'ASK' : autoCall ? 'ALLOW' : 'ASK') as 'ALLOW' | 'ASK',
                introduction: {
                  title: `Skill Hub: ${skill.get('title')}`,
                  about: skill.get('description') || `Thực thi kỹ năng ${skill.get('title')}`,
                },
                definition: {
                  name: getSkillToolName(skill),
                  description,
                  schema: parseJsonText(skill.get('inputSchema'), { type: 'object', properties: {} }),
                },
                invoke: async (toolCtx: any, args: any, runtime?: ToolRuntimeInput) => {
                  const restoreRuntime = assignToolRuntime(toolCtx, runtime);
                  try {
                    // Re-fetch skill to get latest version (hot-reload support)
                    const latestSkill = await (this as any).db.getRepository('skillDefinitions').findOne({
                      filter: { id: skill.get('id'), enabled: true },
                    });
                    if (!latestSkill) {
                      return { status: 'error', content: `Skill "${skill.get('name')}" is no longer available` };
                    }
                    await this.assertSkillReviewApproved(latestSkill, runtime, getSkillToolName(skill), toolCtx);
                    const result = await this.executeSkill(latestSkill, args, toolCtx);
                    return {
                      status: result.status === 'succeeded' ? 'success' : 'error',
                      result: result, // Attach raw result
                    };
                  } finally {
                    restoreRuntime();
                  }
                },
              };
            }),
          );

          register.registerTools(tools);
        } catch (err) {
          (this as any).app.logger.warn('[skill-hub] Failed to provide dynamic tools', err);
        }
      });

      (this as any).app.logger.info('[skill-hub] AI tools registered (dynamic provider + general tool).');
    } catch (error) {
      (this as any).app.logger.warn('[skill-hub] Failed to register AI tools:', error);
    }
  }

  private startCleanupInterval() {
    if (this.cleanupInterval) return;
    // Check old execution files every hour, rate limiter every 5 minutes
    const CLEANUP_INTERVAL = 60 * 60 * 1000; // 1 hour

    this.cleanupInterval = runWithDistributedLock(
      (this as any).app,
      'skill-hub:cleanup',
      () =>
        this.runBackground(async () => {
          // 1. Storage Retention Cleanup
          try {
            const config = await (this as any).db.getRepository('skillWorkerConfigs').findOne();
            const hours = config ? config.get('retentionHours') : 24;

            if (hours && hours > 0) {
              const MAX_AGE_MS = hours * 60 * 60 * 1000;
              const cutoff = new Date(Date.now() - MAX_AGE_MS);
              const repo = (this as any).db.getRepository('skillExecutions');

              const outdated = await repo.find({
                filter: { createdAt: { $lt: cutoff }, status: { $in: ['succeeded', 'failed', 'timeout', 'canceled'] } },
              });

              if (outdated.length > 0) {
                for (const record of outdated) {
                  await record.destroy(); // Fires afterDestroy hook which removes physical folder
                }
                (this as any).app.logger.info(
                  `[skill-hub] Auto-cleaned up ${outdated.length} expired execution records`,
                );
              }
            }
            const removedSnapshots = await this.workflowService?.installations.cleanupOrphanSnapshots();
            if (removedSnapshots) {
              (this as any).app.logger.info(
                `[skill-hub] Auto-cleaned up ${removedSnapshots} orphan skill installation snapshot(s)`,
              );
            }
          } catch (err) {
            (this as any).app.logger.warn('[skill-hub] Auto Cleanup error:', err);
          }

          // 2. Cleanup rate limiter stale entries
          this.rateLimiter.cleanup();
        }),
      CLEANUP_INTERVAL,
    );
  }

  async beforeStop() {
    await this.stopBackground();
    (this as any).app.off?.('afterStart', this.afterStart);
    (this as any).app.removeListener?.('afterStart', this.afterStart);
  }

  // --- Handlers ---
  private async handleClearStorage(ctx: any, next: () => Promise<any>) {
    const { type } = ctx.request.body || ctx.action.params.values;
    const repo = (this as any).db.getRepository('skillExecutions');
    let count = 0;

    if (type === 'all') {
      const results = await repo.find({
        filter: { status: { $in: ['succeeded', 'failed', 'timeout', 'canceled'] } },
        fields: ['id'],
      });
      for (const rec of results) {
        await rec.destroy();
      }
      count = results.length;
    } else if (type === 'expired') {
      const config = await (this as any).db.getRepository('skillWorkerConfigs').findOne();
      const hours = config ? config.get('retentionHours') : 24;
      if (hours > 0) {
        const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000);
        const results = await repo.find({
          filter: { createdAt: { $lt: cutoff }, status: { $in: ['succeeded', 'failed', 'timeout', 'canceled'] } },
          fields: ['id'],
        });
        for (const rec of results) {
          await rec.destroy();
        }
        count = results.length;
      }
    }
    await this.workflowService?.installations.cleanupOrphanSnapshots(0).catch(() => 0);

    ctx.body = { count };
    await next();
  }

  private async handleListTemplates(ctx: any, next: () => Promise<any>) {
    // Dynamic Pull: discover templates from all active plugins in the system
    try {
      const allPlugins = (this as any).app.pm.getPlugins();
      for (const [, pluginInstance] of allPlugins) {
        if (typeof (pluginInstance as any).getSkillTemplates === 'function') {
          const pluginSkills = (pluginInstance as any).getSkillTemplates();
          if (Array.isArray(pluginSkills)) {
            for (const s of pluginSkills) {
              if (!this.skillTemplates.has(s.name)) {
                this.skillTemplates.set(s.name, this.hydrateSkillTemplate(pluginInstance.name, s));
              }
            }
          }
        }
      }
    } catch (e) {
      (this as any).app.logger.warn(
        `[skill-hub] Failed to discover some plugin skills: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    ctx.body = { data: Array.from(this.skillTemplates.values()) };
    await next();
  }

  // ─── Extension API: other plugins register/unregister skills ───

  /**
   * Register a skill template into memory for UI importing.
   */
  registerSkillTemplate(pluginName: string, skillDef: any) {
    this.skillTemplates.set(skillDef.name, this.hydrateSkillTemplate(pluginName, skillDef));
    (this as any).app.logger.info(
      `[skill-hub] Registered skill template "${skillDef.name}" from plugin "${pluginName}"`,
    );
  }

  resolveSkillTemplate(templateName: string) {
    if (!templateName) return null;
    const cached = this.skillTemplates.get(templateName);
    if (cached) return cached;

    try {
      const allPlugins = (this as any).app.pm.getPlugins();
      for (const [, pluginInstance] of allPlugins) {
        if (typeof (pluginInstance as any).getSkillTemplates !== 'function') continue;
        const pluginSkills = (pluginInstance as any).getSkillTemplates();
        if (!Array.isArray(pluginSkills)) continue;
        const found = pluginSkills.find((s: any) => s?.name === templateName);
        if (found) {
          const hydrated = this.hydrateSkillTemplate(pluginInstance.name, found);
          this.skillTemplates.set(templateName, hydrated);
          return hydrated;
        }
      }
    } catch (e: any) {
      (this as any).app.logger.warn(
        `[skill-hub] Failed to resolve plugin skill "${templateName}": ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    return null;
  }

  async getSkillDescriptionForAI(skill: any) {
    const description = skill.get ? skill.get('description') : skill.description;
    const instructions = await this.getSkillInstructions(skill);
    const maxInlineInstructionChars = 24000;
    const inlineInstructions =
      instructions && instructions.length > maxInlineInstructionChars
        ? `${instructions.slice(
            0,
            maxInlineInstructionChars,
          )}\n\n[Instructions truncated in tool description. Call skill_hub_execute with action="describe" and this skillName to load the complete workflow.]`
        : instructions;
    return [description, inlineInstructions ? `Instructions:\n${inlineInstructions}` : ''].filter(Boolean).join('\n\n');
  }

  async getSkillInstructions(skill: any) {
    const storedInstructions = skill.get ? skill.get('instructions') : skill.instructions;
    if (storedInstructions) return storedInstructions;

    const storageType = skill.get ? skill.get('storageType') : skill.storageType;
    if (storageType !== 'plugin') return '';

    const templateName =
      (skill.get ? skill.get('pluginSource') : skill.pluginSource) || (skill.get ? skill.get('name') : skill.name);
    const template = this.resolveSkillTemplate(templateName);
    return template?.instructions || '';
  }

  private hydrateSkillTemplate(pluginName: string, skillDef: any) {
    const skillName = skillDef.name;
    const packageRoot = skillDef.skillPackage?.rootDir;
    let packageInfo: any = null;

    if (packageRoot && this.skillRepoService) {
      packageInfo = this.skillRepoService.readSkillPackage(packageRoot);
    }

    const metadata = packageInfo?.metadata || {};
    const packageInstructions = packageInfo?.instructions;

    return {
      ...skillDef,
      title: skillDef.title || metadata.title || skillName,
      description: skillDef.description || metadata.description || '',
      instructions: [skillDef.instructions, packageInstructions].filter(Boolean).join('\n\n').trim(),
      language: skillDef.language || metadata.language || 'python',
      codeTemplate: skillDef.codeTemplate || packageInfo?.code || '',
      storageType: 'plugin',
      storageUrl: skillDef.storageUrl || `plugin://${pluginName}/${skillName}`,
      // Keep pluginSource as the skill template name because existing DB records use it for lookup.
      pluginSource: skillName,
      pluginName,
    };
  }

  async install() {
    await this.skillManager.seedDefaults();
  }
}

export default SkillHubSubFeature;
