// SPDX-License-Identifier: Apache-2.0
import type { Context } from '@nocobase/actions';
import type { Plugin } from '@nocobase/server';
import { HierarchicalAgentRuntime } from '../services/HierarchicalAgentRuntime';
import { CodeModeConsentError } from '../services/CodeModeService';
import { CODE_LIMITS } from '../services/CodeModeReaders';
import { valuesFromCtx } from '../utils/ctx-utils';
import { asRecord, read } from '../utils/record-utils';
import { startCodeModeHeartbeat } from '../services/CodeModeHeartbeat';

export function registerAgentCodeModeResource(plugin: Plugin) {
  const runtime = new HierarchicalAgentRuntime(plugin);
  plugin.app.resourceManager.use(
    async (ctx, next) => {
      if (
        ctx.action?.resourceName === 'aiConversations' &&
        ['sendMessages', 'resendMessages', 'resumeToolCall'].includes(ctx.action.actionName)
      ) {
        const items = await runtime.codePreview(ctx as Context);
        if (items.some((item) => !item.enabled)) {
          ctx.status = 409;
          ctx.body = {
            code: 'CODE_MODE_CONSENT_REQUIRED',
            errors: [
              {
                message: ctx.t('Code Mode consent is required for this conversation.', {
                  ns: 'plugin-agent-orchestrator',
                }),
              },
            ],
          };
          return;
        }
        if (items.length && valuesFromCtx(ctx).stream !== false) {
          ctx.set('X-Accel-Buffering', 'no');
          const stop = startCodeModeHeartbeat(ctx.res);
          try {
            await next();
          } finally {
            stop();
          }
          return;
        }
      }
      await next();
    },
    { tag: 'orchestrator-code-consent', after: 'orchestrator-hierarchy-enrollment' },
  );
  const perform =
    (action: (ctx: Context) => Promise<unknown>) => async (ctx: Context, next: () => Promise<unknown>) => {
      try {
        ctx.body = await action(ctx);
      } catch (error) {
        ctx.status = error instanceof CodeModeConsentError ? 409 : 400;
        ctx.body = {
          code: error instanceof CodeModeConsentError ? error.code : 'CODE_MODE_REQUEST_REJECTED',
          errors: [
            {
              message: ctx.t(error instanceof Error ? error.message : 'Code Mode request failed.', {
                ns: 'plugin-agent-orchestrator',
              }),
            },
          ],
        };
      }
      await next();
    };
  plugin.app.resource({
    name: 'agentCodeMode',
    actions: {
      preview: perform(async (ctx) => ({ items: await runtime.codePreview(ctx), limits: CODE_LIMITS })),
      grant: perform(async (ctx) => {
        const { selections } = valuesFromCtx(ctx);
        if (!Array.isArray(selections)) throw new Error('Invalid Code Mode scope.');
        const requested = selections.map((value) => {
          const item = asRecord(value);
          if (
            !Array.isArray(item.path) ||
            item.path.some((name) => typeof name !== 'string') ||
            typeof item.digest !== 'string'
          ) {
            throw new Error('Invalid Code Mode scope.');
          }
          return { path: item.path as string[], digest: item.digest };
        });
        await runtime.codeMode.grant(ctx, requested);
        return { items: await runtime.codePreview(ctx) };
      }),
      revoke: perform(async (ctx) => {
        await runtime.codeMode.revoke(ctx);
        return { enabled: false };
      }),
      trace: perform(async (ctx) => {
        const owner = await runtime.codeMode.owned(ctx);
        const executions = await ctx.db
          .getRepository('agentCodeModeExecutions')
          .find({ filter: owner, sort: ['-startedAt'], limit: 100 });
        const result: unknown[] = [];
        for (const execution of executions) {
          const stale =
            read(execution, 'status') === 'running' &&
            new Date(String(read(execution, 'deadlineAt'))).getTime() + 10000 < Date.now();
          const calls = await ctx.db
            .getRepository('agentCodeModeCalls')
            .find({ filter: { executionId: read(execution, 'id') }, sort: ['startedAt'], limit: 21 });
          result.push({
            ...execution.toJSON(),
            ...(stale ? { status: 'uncertain' } : {}),
            calls: calls.map((call) => ({
              ...call.toJSON(),
              ...(stale && ['checking', 'running'].includes(String(read(call, 'status')))
                ? { status: 'uncertain' }
                : {}),
            })),
          });
        }
        return { items: result, limit: 100 };
      }),
    },
  });
}
