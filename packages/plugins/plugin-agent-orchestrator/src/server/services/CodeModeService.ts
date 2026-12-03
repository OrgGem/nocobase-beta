// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { Context } from '@nocobase/actions';
import type { Plugin } from '@nocobase/server';
import { read } from '../utils/record-utils';
import {
  CODE_LIMITS,
  CODE_TOOL,
  type CodeSelection,
  fingerprint,
  readerAuthority,
  readerContext,
  readerResult,
} from './CodeModeReaders';
import { CodeModeError, codeError, type CodeErrorCode } from './CodeModeErrors';
import { ExecutionSpanService } from './ExecutionSpanService';

// Structural contract: even type-only sibling imports are bundled by the NocoBase dependency scanner.
// Execution still uses the installed ai-sandbox plugin through the plugin manager.
type CodeCall = { id: string; name: string; args: unknown };
type Sandbox = {
  runCode(
    request: { code: string; toolNames: string[]; timeoutMs: number },
    invoke: (call: CodeCall) => Promise<unknown>,
    signal?: AbortSignal,
  ): Promise<{ result: unknown; logs: string[]; timings?: Record<string, number> }>;
};
type Resolver = (ctx: Context, path: string[]) => Promise<CodeSelection>;
export type CodeBudget = {
  executions: number;
  calls: number;
  running: boolean;
  readState?: 'required' | 'retry' | 'verified';
};
export class CodeModeConsentError extends CodeModeError {
  constructor() {
    super('CODE_MODE_CONSENT_REQUIRED');
  }
}

export class CodeModeService {
  constructor(
    private readonly plugin: Plugin,
    private readonly resolve: Resolver,
  ) {}

  async owned(ctx: Context) {
    const ownerId = Number(ctx.auth?.user?.id);
    const sessionId = ctx.action?.params?.values?.sessionId;
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw new Error('Authentication is required.');
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 100)
      throw new Error('A conversation is required.');
    const conversation = await ctx.db
      .getRepository('aiConversations')
      .findOne({ filter: { sessionId, userId: ownerId } });
    if (!conversation || read(conversation, 'from') === 'sub-agent')
      throw new Error('The current conversation is unavailable.');
    return { ownerId, rootSessionId: sessionId };
  }

  async status(ctx: Context, selection: CodeSelection) {
    const owner = await this.owned(ctx);
    const grant = await ctx.db.getRepository('agentCodeModeGrants').findOne({
      filter: { ...owner, pathKey: fingerprint(selection.path), digest: selection.digest, enabled: true },
    });
    return grant;
  }

  async require(ctx: Context, path: string[], digest?: string, generation?: string) {
    const selection = await this.resolve(ctx, path);
    const grant = await this.status(ctx, selection);
    if (!grant || (digest && selection.digest !== digest) || (generation && read(grant, 'generation') !== generation)) {
      throw new CodeModeConsentError();
    }
    return { selection, grant };
  }

  async grant(ctx: Context, requested: Array<{ path: string[]; digest: string }>) {
    const owner = await this.owned(ctx);
    if (!Array.isArray(requested) || !requested.length || requested.length > 50)
      throw new Error('Invalid Code Mode scope.');
    const selections: CodeSelection[] = [];
    for (const item of requested) {
      const selection = await this.resolve(ctx, item.path);
      if (selection.digest !== item.digest || !selection.readers.length)
        throw new Error('Code Mode scope changed; preview again.');
      selections.push(selection);
    }
    await ctx.db.sequelize.transaction(async (transaction) => {
      for (const selection of selections) {
        await ctx.db.getModel('agentCodeModeGrants').upsert(
          {
            ...owner,
            pathKey: fingerprint(selection.path),
            path: selection.path,
            digest: selection.digest,
            snapshot: selection.snapshot,
            enabled: true,
            generation: randomUUID(),
            grantedAt: new Date(),
            revokedAt: null,
          },
          { transaction },
        );
      }
    });
  }

  async revoke(ctx: Context) {
    const owner = await this.owned(ctx);
    await ctx.db
      .getRepository('agentCodeModeGrants')
      .update({ filter: owner, values: { enabled: false, generation: randomUUID(), revokedAt: new Date() } });
  }

  async execute(
    ctx: Context,
    rootCtx: Context,
    options: {
      path: string[];
      sessionId: string;
      toolCallId: string;
      code: string;
      budget: CodeBudget;
      signal: AbortSignal;
      parentSpanId?: string;
      authorize: () => Promise<void>;
      onDeliveryCheck?: (check: () => Promise<void>) => void;
    },
  ) {
    if (options.budget.readState === 'retry') options.budget.readState = 'required';
    const { selection, grant } = await this.require(rootCtx, options.path);
    const owner = await this.owned(rootCtx);
    const generation = String(read(grant, 'generation'));
    const sandbox = this.plugin.app.pm.get('plugin-ai-sandbox') as unknown as Sandbox | undefined;
    if (!sandbox?.runCode) throw new Error('Code Mode runner is unavailable.');
    if (
      options.budget.running ||
      ++options.budget.executions > CODE_LIMITS.executions ||
      typeof options.code !== 'string' ||
      !options.code.trim() ||
      Buffer.byteLength(options.code) > CODE_LIMITS.codeBytes
    ) {
      throw new CodeModeError('CODE_MODE_LIMIT_EXCEEDED');
    }
    options.budget.running = true;
    const executionId = randomUUID();
    const executions = ctx.db.getRepository('agentCodeModeExecutions');
    const calls = ctx.db.getRepository('agentCodeModeCalls');
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal.addEventListener('abort', abort, { once: true });
    if (options.signal.aborted) abort();
    const timer = setTimeout(abort, CODE_LIMITS.timeoutMs);
    const trace = new ExecutionSpanService(this.plugin);
    const started = Date.now();
    let spanId: string | undefined;
    let bytes = 0;
    let admitted = 0;
    let active = 0;
    let auditing = false;
    let fatalError: CodeModeError | undefined;
    let firstCallMs: number | undefined;
    let runnerRoundTripMs: number | undefined;
    let runnerTimings: Record<string, number> | undefined;
    const evidence: Array<{ executionId: string; callId: string; toolName: string; resultDigest: string }> = [];
    const failures: Array<{ callId: string; toolName: string; code: CodeErrorCode }> = [];
    const onlyInvalidArguments = () =>
      !evidence.length && failures.length > 0 && failures.every((call) => call.code === 'CODE_MODE_INVALID_ARGUMENTS');
    const callSummary = () => ({
      total: evidence.length + failures.length,
      succeeded: evidence.length,
      failed: failures.length,
      failures: [...failures],
    });
    const timings = () => ({ firstCallMs, runnerRoundTripMs, ...runnerTimings });
    const pending = new Set<Promise<unknown>>();
    const authorities: Array<{ name: string; args: unknown; stamp: string }> = [];
    const checkDelivery = async () => {
      options.signal.throwIfAborted();
      await options.authorize();
      await this.require(rootCtx, options.path, selection.digest, generation);
      for (const item of authorities) {
        const fresh = await readerContext(ctx);
        if (item.stamp !== (await readerAuthority(fresh, item.name, item.args)))
          throw new CodeModeError('CODE_MODE_PERMISSION_CHANGED');
      }
      options.signal.throwIfAborted();
    };
    const persist = async <T>(write: () => Promise<T>) => {
      try {
        return await write();
      } catch {
        fatalError = new CodeModeError('CODE_MODE_AUDIT_FAILED');
        abort();
        throw fatalError;
      }
    };
    const check = async () => {
      controller.signal.throwIfAborted();
      await options.authorize();
      await this.require(rootCtx, options.path, selection.digest, generation);
      controller.signal.throwIfAborted();
    };
    // Cross-process revocation: no reliance on an app-local cancellation map or a cached grant.
    const poll = setInterval(() => {
      if (auditing || controller.signal.aborted) return;
      auditing = true;
      this.status(rootCtx, selection)
        .then((current) => {
          if (!current || read(current, 'generation') !== generation) abort();
        })
        .catch(abort)
        .finally(() => {
          auditing = false;
        })
        .catch(abort);
    }, 250);
    try {
      await executions.create({
        values: {
          id: executionId,
          ...owner,
          sessionId: options.sessionId,
          toolCallId: options.toolCallId,
          path: options.path,
          digest: selection.digest,
          generation,
          codeDigest: fingerprint(options.code),
          status: 'running',
          startedAt: new Date(),
          deadlineAt: new Date(started + CODE_LIMITS.timeoutMs),
        },
      });
      const span = await trace.create({
        rootRunId: `hierarchy:${owner.rootSessionId}`,
        parentSpanId: options.parentSpanId,
        type: 'tool',
        source: 'code-mode',
        status: 'running',
        toolName: CODE_TOOL,
        toolCallId: options.toolCallId,
        subSessionId: options.sessionId,
        userId: owner.ownerId,
        metadata: { executionId, digest: selection.digest, generation },
      });
      spanId = span?.id ? String(span.id) : undefined;
      await check();
      const seen = new Set<string>();
      const invoke = async (call: CodeCall) => {
        if (seen.has(call.id)) throw new CodeModeError('CODE_MODE_TOOL_DENIED');
        seen.add(call.id);
        firstCallMs ??= Date.now() - started;
        const callId = randomUUID();
        const began = Date.now();
        let callSpanId: string | undefined;
        let running = false;
        await persist(() =>
          calls.create({
            values: {
              id: callId,
              executionId,
              guestCallId: call.id,
              toolName: call.name,
              status: 'checking',
              argsDigest: fingerprint(call.args),
              startedAt: new Date(),
              approvalSource: 'code-mode-grant',
              generation,
            },
          }),
        );
        try {
          const callSpan = await trace.create({
            rootRunId: `hierarchy:${owner.rootSessionId}`,
            parentSpanId: spanId,
            type: 'tool',
            source: 'code-mode',
            status: 'running',
            toolName: call.name,
            subSessionId: options.sessionId,
            userId: owner.ownerId,
            metadata: { executionId, callId, generation },
          });
          callSpanId = callSpan?.id ? String(callSpan.id) : undefined;
          if (
            ++admitted > CODE_LIMITS.calls ||
            ++options.budget.calls > CODE_LIMITS.workerCalls ||
            active >= CODE_LIMITS.parallel
          ) {
            throw new CodeModeError('CODE_MODE_LIMIT_EXCEEDED');
          }
          active++;
          running = true;
          await check();
          const reader = selection.readers.find((item) => item.name === call.name);
          if (!reader) throw new CodeModeError('CODE_MODE_TOOL_DENIED');
          if (!reader.validate(call.args)) throw new CodeModeError('CODE_MODE_INVALID_ARGUMENTS');
          const child = await readerContext(ctx);
          const args = structuredClone(call.args);
          const authority = await readerAuthority(child, call.name, args);
          await persist(() =>
            calls.update({
              filterByTk: callId,
              values: { status: 'running', authority, permission: reader.permission },
            }),
          );
          await check();
          const nativeResult = await reader.entry.invoke(child, args, { toolCallId: callId, writer: () => undefined });
          await check();
          const fresh = await readerContext(ctx);
          if (authority !== (await readerAuthority(fresh, call.name, call.args)))
            throw new CodeModeError('CODE_MODE_PERMISSION_CHANGED');
          if (Buffer.byteLength(JSON.stringify(nativeResult ?? null)) > CODE_LIMITS.callBytes)
            throw new CodeModeError('CODE_MODE_LIMIT_EXCEEDED');
          const result = readerResult(call.name, nativeResult);
          const encoded = JSON.stringify(result ?? null);
          const resultBytes = Buffer.byteLength(encoded);
          bytes += resultBytes;
          if (resultBytes > CODE_LIMITS.callBytes || bytes > CODE_LIMITS.totalBytes)
            throw new CodeModeError('CODE_MODE_LIMIT_EXCEEDED');
          const resultDigest = fingerprint(result);
          await persist(() =>
            calls.update({
              filterByTk: callId,
              values: {
                status: 'success',
                resultDigest,
                resultBytes,
                endedAt: new Date(),
                durationMs: Date.now() - began,
              },
            }),
          );
          await check();
          authorities.push({ name: call.name, args: structuredClone(call.args), stamp: authority });
          evidence.push({ executionId, callId, toolName: call.name, resultDigest });
          await trace.finish(callSpanId, 'success', began, {
            metadata: {
              executionId,
              callId,
              generation,
              permission: reader.permission,
              approvalSource: 'code-mode-grant',
              resultBytes,
              resultDigest,
            },
          });
          return result;
        } catch (error) {
          const failure = codeError(
            error,
            controller.signal.aborted ? 'CODE_MODE_CANCELED' : 'CODE_MODE_READER_FAILED',
          );
          await persist(() =>
            calls.update({
              filterByTk: callId,
              values: {
                status: controller.signal.aborted ? 'canceled' : 'error',
                errorCode: failure.code,
                endedAt: new Date(),
                durationMs: Date.now() - began,
              },
            }),
          );
          failures.push({ callId, toolName: call.name, code: failure.code });
          await trace.finish(callSpanId, 'error', began, {
            metadata: { executionId, callId, generation, errorCode: failure.code },
          });
          throw failure;
        } finally {
          if (running) active--;
        }
      };
      const trackedInvoke = (call: CodeCall) => {
        const task = invoke(call);
        pending.add(task);
        task.finally(() => pending.delete(task)).catch(() => undefined);
        return task;
      };
      const runnerStarted = Date.now();
      const output = await sandbox.runCode(
        { code: options.code, toolNames: selection.readers.map((item) => item.name), timeoutMs: CODE_LIMITS.timeoutMs },
        trackedInvoke,
        controller.signal,
      );
      runnerRoundTripMs = Date.now() - runnerStarted;
      runnerTimings = output.timings;
      if (pending.size) throw new CodeModeError('CODE_MODE_UNAWAITED_CALLS');
      await check();
      await checkDelivery();
      if (options.budget.readState === 'required' && !evidence.length) {
        if (!failures.length) throw new CodeModeError('CODE_MODE_READ_EVIDENCE_REQUIRED');
        if (onlyInvalidArguments()) throw new CodeModeError('CODE_MODE_INVALID_ARGUMENTS');
      }
      if (Buffer.byteLength(JSON.stringify(output.result ?? null)) > CODE_LIMITS.resultBytes)
        throw new CodeModeError('CODE_MODE_LIMIT_EXCEEDED');
      const result = { executionId, result: output.result, evidence, callSummary: callSummary() };
      // Store only digests/metrics in audit. Raw intermediate rows and console logs never enter LLM history or trace.
      await executions.update({
        filterByTk: executionId,
        values: {
          status: 'success',
          resultDigest: fingerprint(output.result),
          calls: admitted,
          resultBytes: bytes,
          logDigest: fingerprint(output.logs),
          endedAt: new Date(),
          durationMs: Date.now() - started,
        },
      });
      await check();
      options.onDeliveryCheck?.(checkDelivery);
      await trace.finish(spanId, 'success', started, {
        metadata: {
          executionId,
          digest: selection.digest,
          generation,
          calls: admitted,
          resultBytes: bytes,
          callSummary: callSummary(),
          timings: timings(),
        },
      });
      if (options.budget.readState && evidence.length) options.budget.readState = 'verified';
      return result;
    } catch (error) {
      const failure = codeError(
        fatalError ?? error,
        controller.signal.aborted ? 'CODE_MODE_CANCELED' : 'CODE_MODE_EXECUTION_FAILED',
      );
      if (
        !controller.signal.aborted &&
        options.budget.readState === 'required' &&
        options.budget.executions < CODE_LIMITS.executions &&
        ((!admitted &&
          [
            'CODE_MODE_READ_EVIDENCE_REQUIRED',
            'CODE_MODE_INVALID_CODE',
            'CODE_MODE_MISSING_RETURN',
            'CODE_MODE_RUNTIME_ERROR',
          ].includes(failure.code)) ||
          (failure.code === 'CODE_MODE_INVALID_ARGUMENTS' && onlyInvalidArguments()))
      ) {
        options.budget.readState = 'retry';
      }
      abort();
      await executions.update({
        filterByTk: executionId,
        values: {
          status: 'error',
          errorCode: failure.code,
          calls: admitted,
          resultBytes: bytes,
          endedAt: new Date(),
          durationMs: Date.now() - started,
        },
      });
      await trace.finish(spanId, 'error', started, {
        metadata: { executionId, errorCode: failure.code, callSummary: callSummary(), timings: timings() },
      });
      throw failure;
    } finally {
      abort();
      clearTimeout(timer);
      clearInterval(poll);
      options.signal.removeEventListener('abort', abort);
      options.budget.running = false;
    }
  }
}
