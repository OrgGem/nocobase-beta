/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Model } from '@nocobase/database';
import type { Application } from '@nocobase/server';
import { AIEmployee } from '@nocobase/plugin-ai/server';
import { listSystemTools } from '@nocobase/ai';
import { estimateCost } from './TokenTracker';
import { getAIToolsManager } from '../utils/ai-manager';
import { decideTool } from './HarnessCompiler';
import type { CompiledHarness } from './HarnessCompiler';
import { read } from '../utils/record-utils';

// plugin-ai keeps every tool whose name is in `listSystemTools()` regardless of the constructor
// tool filter (ai-employee.ts getAIEmployeeTools). The harness `filter` cannot remove them, so a
// denied system tool would still reach the model. The adapter neutralizes them at their source
// instead: web search via the `webSearch` constructor flag, knowledge-base retrieval via the
// in-memory `enableKnowledgeBase` employee flag. This maps each system tool to the switch that
// stops plugin-ai from ever adding it.
const SYSTEM_TOOL_WEB_SEARCH = 'subAgentWebSearch';
const SYSTEM_TOOL_KNOWLEDGE_BASE = 'knowledge-base-retrieve';

export type LoopRole = 'leader' | 'maker' | 'verifier';

export type ToolCallDecision = {
  type: 'approve' | 'edit' | 'reject';
  message?: string;
  editedAction?: { name: string; args: unknown };
};

export type InterruptedToolCall = {
  toolCallId: string;
  toolName: string;
  args: unknown;
  interruptId: string;
};

export type TokenUsageReport = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cost: number;
};

export type InvocationOutcome = {
  sessionId: string;
  messageId: string;
  interrupted: InterruptedToolCall[];
  content: string;
  tokenUsage: TokenUsageReport | null;
};

type ConversationsManager = {
  create(input: {
    userId?: number;
    aiEmployee: { username: string };
    title?: string;
    options?: Record<string, unknown>;
    category?: string;
  }): Promise<Model>;
  getUserDecisions(messageId: string): Promise<{ interruptId?: string; decisions: unknown[] } | undefined>;
};

type EmployeesManager = {
  getEmployee(username: string): Promise<Model | null>;
  resolveModel(employee: Model, model?: unknown): Promise<{ llmService: string; model: string }>;
};

type PluginAi = {
  aiConversationsManager: ConversationsManager;
  aiEmployeesManager: EmployeesManager;
};

function extractTokenUsageFromResult(result: Record<string, unknown>): TokenUsageReport | null {
  // Try direct usage_metadata from the last AI message (LangChain standard)
  const messages = result.messages;
  if (Array.isArray(messages)) {
    let totalInput = 0;
    let totalOutput = 0;
    let totalAll = 0;
    for (const msg of messages) {
      const um = (msg as Record<string, unknown>)?.usage_metadata as Record<string, unknown> | undefined;
      if (um) {
        totalInput += Number(um.input_tokens || 0);
        totalOutput += Number(um.output_tokens || 0);
        totalAll += Number(um.total_tokens || 0);
      }
    }
    if (totalAll > 0) {
      return {
        inputTokens: totalInput,
        outputTokens: totalOutput,
        totalTokens: totalAll,
        cost: estimateCost(totalInput, totalOutput),
      };
    }
  }

  // Try usage field (some providers return this)
  const usage = result.usage as Record<string, unknown> | undefined;
  if (usage) {
    const inputTokens = Number(usage.prompt_tokens || usage.input_tokens || 0);
    const outputTokens = Number(usage.completion_tokens || usage.output_tokens || 0);
    const totalTokens = Number(usage.total_tokens || inputTokens + outputTokens);
    if (totalTokens > 0) {
      return {
        inputTokens,
        outputTokens,
        totalTokens,
        cost: estimateCost(inputTokens, outputTokens),
      };
    }
  }

  return null;
}

function textContent(messages: unknown): string {
  if (!Array.isArray(messages)) return '';
  const last = messages[messages.length - 1] as { content?: unknown } | undefined;
  if (typeof last?.content === 'string') return last.content;
  if (Array.isArray(last?.content)) {
    return last.content
      .map((part) =>
        typeof part === 'object' && part && 'text' in part ? String((part as { text: unknown }).text) : '',
      )
      .join('');
  }
  return '';
}

function invalidInterrupt(app: Application) {
  const message = 'Invalid AI tool interruption payload.';
  return new Error(app.i18n?.t?.(message, { ns: 'plugin-agent-orchestrator' }) || message);
}

function interruptedFrom(result: Record<string, unknown>, app: Application): InterruptedToolCall[] {
  const invalidPayload = () => invalidInterrupt(app);
  const interrupts = result.__interrupt__;
  if (interrupts == null) return [];
  if (!Array.isArray(interrupts) || interrupts.length > 1) throw invalidPayload();
  const calls: InterruptedToolCall[] = [];
  for (const interrupt of interrupts) {
    if (!interrupt || typeof interrupt !== 'object') throw invalidPayload();
    const value = (interrupt as { value?: unknown }).value ?? interrupt;
    if (!value || typeof value !== 'object') throw invalidPayload();
    const record = value as Record<string, unknown>;
    const interruptId = String((interrupt as { id?: unknown }).id || record.interruptId || '');
    if (Array.isArray(record.actionRequests)) {
      if (!record.actionRequests.length || !interruptId) throw invalidPayload();
      for (const action of record.actionRequests) {
        if (!action || typeof action !== 'object') throw invalidPayload();
        const request = action as Record<string, unknown>;
        let details: Record<string, unknown>;
        try {
          details = JSON.parse(String(request.description));
        } catch {
          throw invalidPayload();
        }
        if (
          !details ||
          typeof details !== 'object' ||
          typeof details.toolCallId !== 'string' ||
          !details.toolCallId ||
          typeof details.toolCallName !== 'string' ||
          !details.toolCallName ||
          !('args' in request)
        ) {
          throw invalidPayload();
        }
        calls.push({ toolCallId: details.toolCallId, toolName: details.toolCallName, args: request.args, interruptId });
      }
      continue;
    }
    const toolCallId = String(record.toolCallId || record.tool_call_id || '');
    const toolName = String(record.name || record.toolName || '');
    if (!toolCallId || !toolName || !interruptId) throw invalidPayload();
    calls.push({
      toolCallId,
      toolName,
      args: record.args ?? record.input ?? {},
      interruptId,
    });
  }
  return calls;
}

// plugin-ai reads the compiled harness through two different channels, and they disagree on shape:
//
//   1. `skillSettings.tools` on the AIEmployee constructor is a `string[]` name filter once
//      `toolsVersion` is set (ai-employee.ts `getAIEmployeeTools`).
//   2. `employee.skillSettings.tools` on the persisted record is a `{ name, autoCall }[]` that both
//      widens the candidate tool set and decides whether a call interrupts (`isAutoCall`).
//
// Passing objects to (1) silently filtered out every tool, because `string[].includes(object)` is
// always false. Both channels are populated here, from the same decision, so a tool is exposed only
// when the harness allows it and interrupts whenever the harness says `ask`.
export type HarnessToolPlan = {
  filter: string[];
  employeeTools: Array<{ name: string; autoCall: boolean }>;
  withheld: Array<{ name: string; reason: string }>;
  // System tools the harness does not grant. They ignore `filter`, so the caller has to disable
  // the feature that injects them rather than relying on the filter to drop them.
  blockedSystemTools: string[];
};

type ToolEntry = { scope?: string; defaultPermission?: string } | undefined;

// `isAutoCall` only consults the employee override for CUSTOM-scope tools; every other scope is
// governed by the tool's own `defaultPermission`. So an `ask` decision is only enforceable when one
// of those two is true. When it is not, the tool is withheld rather than exposed un-gated.
function askIsEnforceable(entry: ToolEntry) {
  return entry?.scope === 'CUSTOM' || entry?.defaultPermission !== 'ALLOW';
}

// Tool discovery must run with the same context plugin-ai uses. `DefaultToolsManager.getTools`
// only consults dynamic providers when a filter is supplied, and the MCP provider registers a
// user's context-scoped tools solely when `filter.ctx` is present. Discovering without it reports
// every MCP tool as unregistered even though `AIEmployee.getToolsMap()` would find it at call time.
export async function planHarnessTools(
  app: Application,
  harness: CompiledHarness,
  discovery?: { ctx?: unknown; sessionId?: string },
): Promise<HarnessToolPlan> {
  const toolsManager = getAIToolsManager(app);
  // Escalatable tools join the plan as ask-gated candidates: the model can invoke them, but every
  // call interrupts and parks the run until a human approves that single call.
  const candidates = Array.from(new Set([...harness.tools.allow, ...harness.tools.ask, ...harness.tools.escalate]));
  const plan: HarnessToolPlan = { filter: [], employeeTools: [], withheld: [], blockedSystemTools: [] };
  const filter = discovery ? { ctx: discovery.ctx, sessionId: discovery.sessionId } : undefined;

  for (const name of candidates.sort()) {
    const decision = decideTool(harness, name);
    if (decision === 'deny') {
      plan.withheld.push({ name, reason: 'denied by harness' });
      continue;
    }
    const entry = (await toolsManager.getTools(name, filter)) as ToolEntry;
    if (!entry) {
      plan.withheld.push({ name, reason: 'not registered with plugin-ai' });
      continue;
    }
    if (decision === 'ask' && !askIsEnforceable(entry)) {
      plan.withheld.push({ name, reason: 'approval cannot be enforced for this tool' });
      continue;
    }
    plan.filter.push(name);
    plan.employeeTools.push({ name, autoCall: decision === 'allow' });
  }

  const granted = new Set(plan.filter);
  plan.blockedSystemTools = listSystemTools()
    .filter((name) => !granted.has(name))
    .sort();
  return plan;
}

export class PluginAiRuntimeAdapter {
  constructor(private readonly app: Application) {}

  private plugin(): PluginAi {
    const plugin = this.app.pm.get('ai') as unknown as PluginAi | undefined;
    if (!plugin?.aiEmployeesManager || !plugin?.aiConversationsManager) {
      throw new Error('The official @nocobase/plugin-ai plugin is required to execute Loop Control Plane runs.');
    }
    return plugin;
  }

  async createConversation(input: { username: string; userId?: number; runId: number; title: string }) {
    const conversation = await this.plugin().aiConversationsManager.create({
      userId: input.userId,
      aiEmployee: { username: input.username },
      title: input.title,
      category: 'task',
      options: { controlPlaneRunId: input.runId },
    });
    const sessionId = String(read(conversation, 'sessionId') || '');
    if (!sessionId) throw new Error('The AI conversation was created without a session identifier.');
    return sessionId;
  }

  async invoke(input: {
    username: string;
    sessionId: string;
    userId?: number;
    systemMessage: string;
    harness: CompiledHarness;
    prompt: string;
    signal: AbortSignal;
  }): Promise<InvocationOutcome> {
    const { aiEmployee } = await this.buildEmployee(input);

    const result = (await aiEmployee.invoke({
      userMessages: [{ role: 'user', content: { type: 'text', content: input.prompt } }],
      signal: input.signal,
    })) as Record<string, unknown>;

    const interrupted = interruptedFrom(result, this.app);
    await this.repairInterruptedCalls(input, result, interrupted);
    return {
      sessionId: input.sessionId,
      messageId: String(result.messageId || ''),
      interrupted,
      content: textContent(result.messages),
      tokenUsage: extractTokenUsageFromResult(result),
    };
  }

  // Resume mirrors the official workflow employee node: flip the persisted tool call to
  // `waiting` with a decision, then re-invoke so plugin-ai resumes its own checkpoint.
  // Decisions are per tool call: plugin-ai stores one `userDecision` per interrupted row and
  // `getUserDecisions` only unblocks once every interrupted call of the message has one.
  async resume(input: {
    username: string;
    sessionId: string;
    messageId: string;
    userId?: number;
    systemMessage: string;
    harness: CompiledHarness;
    decisions: Array<{ toolCallId: string; decision: ToolCallDecision }>;
    signal: AbortSignal;
  }): Promise<InvocationOutcome> {
    const plugin = this.plugin();

    for (const entry of input.decisions) {
      await this.app.db.getModel('aiToolMessages').update(
        { userDecision: entry.decision, invokeStatus: 'waiting' },
        {
          where: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            toolCallId: entry.toolCallId,
            invokeStatus: 'interrupted',
          },
        },
      );
    }
    const userDecisions = await plugin.aiConversationsManager.getUserDecisions(input.messageId);
    if (!userDecisions) throw new Error('The interrupted tool calls are not all ready to resume.');

    const { aiEmployee } = await this.buildEmployee(input);

    const result = (await aiEmployee.invoke({
      userDecisions: userDecisions as { interruptId?: string; decisions: never[] },
      signal: input.signal,
    })) as Record<string, unknown>;

    const interrupted = interruptedFrom(result, this.app);
    await this.repairInterruptedCalls(input, result, interrupted);
    return {
      sessionId: input.sessionId,
      messageId: String(result.messageId || input.messageId),
      interrupted,
      content: textContent(result.messages),
      tokenUsage: extractTokenUsageFromResult(result),
    };
  }

  private async repairInterruptedCalls(
    input: { sessionId: string; username: string },
    result: Record<string, unknown>,
    calls: InterruptedToolCall[],
  ) {
    if (new Set(calls.map((call) => call.toolName)).size === calls.length) return;

    const invalidPayload = () => invalidInterrupt(this.app);
    const interrupt = (result.__interrupt__ as Array<{ value?: Record<string, unknown> }>)[0];
    const requests = interrupt.value?.actionRequests;
    const reviews = interrupt.value?.reviewConfigs;
    const messageId = String(result.messageId || '');
    if (!Array.isArray(requests) || requests.length !== calls.length || !messageId) throw invalidPayload();
    if (new Set(calls.map((call) => call.toolCallId)).size !== calls.length) throw invalidPayload();

    await this.app.db.sequelize.transaction(async (transaction) => {
      const messages = this.app.db.getModel('aiMessages');
      const toolMessages = this.app.db.getModel('aiToolMessages');
      const message = await messages.findOne({
        where: { sessionId: input.sessionId, messageId, role: input.username },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const messageCalls = read(message, 'toolCalls');
      if (!message || !Array.isArray(messageCalls)) throw invalidPayload();

      for (const [order, call] of calls.entries()) {
        const request = requests[order] as Record<string, unknown>;
        const description = request.description;
        const details = JSON.parse(String(description)) as Record<string, unknown>;
        if (
          request.name !== call.toolName ||
          details.sessionId !== input.sessionId ||
          details.username !== input.username ||
          details.from !== 'main-agent' ||
          !messageCalls.some((item) => read(item, 'id') === call.toolCallId && read(item, 'name') === call.toolName)
        ) {
          throw invalidPayload();
        }
        const where = {
          sessionId: input.sessionId,
          messageId,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
        };
        const toolMessage = await toolMessages.findOne({ where, transaction, lock: transaction.LOCK.UPDATE });
        const status = read(toolMessage, 'invokeStatus');
        if (!toolMessage || (status !== 'init' && status !== 'interrupted') || read(toolMessage, 'userDecision')) {
          throw invalidPayload();
        }
        const review = Array.isArray(reviews)
          ? reviews.find((item) => read(item, 'actionName') === call.toolName)
          : null;
        const [updated] = await toolMessages.update(
          {
            invokeStatus: 'interrupted',
            interruptActionOrder: order,
            interruptAction: {
              order,
              description,
              allowedDecisions: read(review, 'allowedDecisions'),
              toolCall: { id: call.toolCallId, name: call.toolName },
              currentConversation: { sessionId: input.sessionId, from: details.from, username: input.username },
            },
          },
          { where: { ...where, invokeStatus: status }, transaction },
        );
        if (updated !== 1) throw invalidPayload();
      }

      const metadata = read(message, 'metadata');
      const existingMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
      if (read(existingMetadata, 'interruptId') !== calls[0].interruptId) {
        const [updated] = await messages.update(
          { metadata: { ...existingMetadata, interruptId: calls[0].interruptId } },
          { where: { sessionId: input.sessionId, messageId }, transaction },
        );
        if (updated !== 1) throw invalidPayload();
      }
    });
  }

  // The employee model is re-read per invocation and mutated only in memory. `isAutoCall` reads
  // `employee.skillSettings` off the Sequelize dataValues, so `set()` without `save()` gates this
  // run's tool calls without touching the shared employee configuration.
  private async buildEmployee(input: {
    username: string;
    sessionId: string;
    userId?: number;
    systemMessage: string;
    harness: CompiledHarness;
  }) {
    const plugin = this.plugin();
    const employee = await plugin.aiEmployeesManager.getEmployee(input.username);
    if (!employee) throw new Error(`AI employee "${input.username}" was not found.`);
    const model = await plugin.aiEmployeesManager.resolveModel(employee);
    const currentRoles = await this.rolesFor(input.userId);

    const ctx = {
      app: this.app,
      db: this.app.db,
      log: this.app.log,
      logger: this.app.log,
      state: {
        currentRoles,
        // Populate currentUser so currentUserId(ctx) resolves correctly.
        currentUser: input.userId ? { id: input.userId } : undefined,
      },
      auth: { user: { id: input.userId } },
      action: { params: { values: { sessionId: input.sessionId, model } } },
    };

    // Discovery runs with the same ctx the invocation will use, so context-scoped MCP tools
    // resolve here exactly as they will when plugin-ai builds its tool map.
    const plan = await planHarnessTools(this.app, input.harness, { ctx, sessionId: input.sessionId });

    if (plan.withheld.length) {
      this.app.logger.info(
        `[AgentOrchestrator] Harness withheld ${plan.withheld.length} tool(s) from ${input.username}.`,
        { withheld: plan.withheld },
      );
    }

    const persisted = (employee.get('skillSettings') || {}) as Record<string, unknown>;
    employee.set('skillSettings', { ...persisted, tools: plan.employeeTools });

    // plugin-ai adds `knowledge-base-retrieve` whenever the employee has knowledge base enabled,
    // and keeps it through the tool filter because it is a system tool. Clearing the in-memory flag
    // is the only way a harness that does not grant it actually keeps it out of the model's hands.
    const blockedSystemTools = new Set(plan.blockedSystemTools);
    if (blockedSystemTools.has(SYSTEM_TOOL_KNOWLEDGE_BASE)) {
      employee.set('enableKnowledgeBase', false);
    }

    const aiEmployee = new AIEmployee({
      ctx: ctx as never,
      employee,
      sessionId: input.sessionId,
      systemMessage: input.systemMessage,
      skillSettings: { skillsVersion: 2, toolsVersion: 2, skills: [], tools: plan.filter },
      // Same reasoning for web search: the flag is what injects the system tool, so it is only
      // ever enabled when the harness explicitly granted it.
      webSearch: !blockedSystemTools.has(SYSTEM_TOOL_WEB_SEARCH),
      model,
    });
    return { aiEmployee, plan };
  }

  private async rolesFor(userId?: number) {
    if (!userId) return [];
    const rows = await this.app.db.getRepository('rolesUsers').find({ filter: { userId } });
    return rows.map((row: unknown) => String(read(row, 'roleName') || '')).filter(Boolean);
  }
}
