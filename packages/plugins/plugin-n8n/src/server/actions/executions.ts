/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import type { Context, Next } from '@nocobase/actions';
import {
  buildN8nOpenExecutionPreviewCommand,
  buildN8nOpenWorkflowCommand,
  normalizeN8nPreviewDemoUrl,
} from '../../shared/embed-preview';
import type { PluginN8nServer } from '../plugin';

function handleError(ctx: Context, error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  ctx.status = 400;
  ctx.body = { errors: [{ message }] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createExecutionActions(plugin: PluginN8nServer) {
  return {
    list: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filter, cursor, limit } = ctx.action.params as {
          instanceId?: number | string;
          cursor?: string;
          limit?: number;
          filter?: { status?: string; workflowId?: string; limit?: number; cursor?: string };
        };
        const client = await plugin.getApiClient(instanceId);
        const params: { status?: string; workflowId?: string; limit?: number; cursor?: string } = {};
        if (filter?.status) params.status = filter.status;
        if (filter?.workflowId) params.workflowId = filter.workflowId;
        if (filter?.limit || limit) params.limit = Number(filter?.limit || limit);
        if (filter?.cursor || cursor) params.cursor = String(filter?.cursor || cursor);
        const result = await client.listExecutions(params);
        ctx.body = result;
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    history: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          page?: number;
          pageSize?: number;
          filter?: {
            status?: string;
            workflowId?: string;
            mode?: string;
            search?: string;
            minDurationMs?: number;
            dateFrom?: string;
            dateTo?: string;
          };
        };
        const resolvedId = params.instanceId ? Number(params.instanceId) : await plugin.getDefaultInstanceId();
        if (!resolvedId) {
          ctx.body = { data: [], meta: { count: 0, page: 1, pageSize: 20 } };
          await next();
          return;
        }

        const page = Math.max(1, Number(params.page || 1));
        const pageSize = Math.min(100, Math.max(1, Number(params.pageSize || 20)));
        const f = params.filter || {};
        const dbFilter: Record<string, unknown> = { instanceId: resolvedId };
        if (f.status) dbFilter.status = f.status;
        if (f.workflowId) dbFilter.workflowId = String(f.workflowId);
        if (f.mode) dbFilter.mode = f.mode;
        if (typeof f.minDurationMs === 'number' && f.minDurationMs > 0) {
          dbFilter.durationMs = { $gte: f.minDurationMs };
        }
        if (f.dateFrom || f.dateTo) {
          const startedRange: Record<string, Date> = {};
          if (f.dateFrom) startedRange.$gte = new Date(f.dateFrom);
          if (f.dateTo) startedRange.$lte = new Date(f.dateTo);
          dbFilter.startedAt = startedRange;
        }
        if (f.search && f.search.trim()) {
          const q = f.search.trim();
          dbFilter.$or = [{ executionId: { $like: `%${q}%` } }, { workflowName: { $like: `%${q}%` } }];
        }

        const repo = plugin.db.getRepository('n8nExecutionHistory');
        const [rows, count] = await repo.findAndCount({
          filter: dbFilter,
          sort: ['-startedAt', '-id'],
          offset: (page - 1) * pageSize,
          limit: pageSize,
        });

        ctx.body = {
          data: rows.map((row: { toJSON: () => Record<string, unknown> }) => {
            const json = row.toJSON();
            return {
              ...json,
              id: String(json.executionId || json.id),
              recordId: json.id,
            };
          }),
          meta: { count, page, pageSize },
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    bulkAction: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          values?: { action?: 'retry' | 'destroy'; ids?: string[] };
        };
        const action = params.values?.action;
        const ids = Array.isArray(params.values?.ids)
          ? params.values.ids
              .map((id) => String(id).trim())
              .filter(Boolean)
              .slice(0, 50)
          : [];
        if (action !== 'retry' && action !== 'destroy') {
          throw new Error('Action must be "retry" or "destroy".');
        }
        if (ids.length === 0) {
          throw new Error('At least one execution ID is required.');
        }

        const instance = await plugin.resolveInstanceModel(params.instanceId);
        const resolvedId = Number(instance.get('id'));
        const client = await plugin.getApiClient(resolvedId);
        const succeeded: string[] = [];
        const failed: Array<{ id: string; error: string }> = [];

        for (const id of ids) {
          try {
            if (action === 'retry') {
              await client.retryExecution(id);
            } else {
              await client.deleteExecution(id);
              await plugin.db
                .getRepository('n8nExecutionHistory')
                .destroy({ filter: { instanceId: resolvedId, executionId: id } });
            }
            succeeded.push(id);
          } catch (err) {
            failed.push({ id, error: err instanceof Error ? err.message : String(err) });
          }
        }

        ctx.body = { succeeded, failed };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    get: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk, includeData } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
          includeData?: boolean | string;
        };
        if (!filterByTk) {
          throw new Error('Execution ID (filterByTk) is required.');
        }
        const client = await plugin.getApiClient(instanceId);
        const shouldIncludeData = includeData !== false && includeData !== 'false';
        ctx.body = await client.getExecution(String(filterByTk), shouldIncludeData);
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    embedContext: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, executionId, workflowId } = ctx.action.params as {
          instanceId?: number | string;
          executionId?: string;
          workflowId?: string;
        };
        if (!executionId && !workflowId) {
          throw new Error('Either executionId or workflowId is required.');
        }

        const instance = await plugin.resolveInstanceModel(instanceId);
        const resolvedInstanceId = Number(instance.get('id'));
        const instanceName = String(instance.get('name') || '');
        const baseUrl = String(instance.get('baseUrl') || '').replace(/\/+$/, '');
        const previewUrl = String(instance.get('previewUrl') || '').trim();
        const normalizedPreview = normalizeN8nPreviewDemoUrl(previewUrl);
        const client = await plugin.getApiClient(resolvedInstanceId);

        if (executionId) {
          const execution = (await client.getExecution(String(executionId), true)) as unknown;
          const execRec = isRecord(execution) ? execution : {};
          const resolvedWfId = String(workflowId || execRec.workflowId || '');
          let fallbackWorkflow: unknown;
          if (!isRecord(execRec.workflowData) && resolvedWfId) {
            fallbackWorkflow = await client.getWorkflow(resolvedWfId);
          }
          const embedCommand = buildN8nOpenExecutionPreviewCommand(execution, fallbackWorkflow);
          const wfData = isRecord(execRec.workflowData)
            ? execRec.workflowData
            : isRecord(fallbackWorkflow)
              ? fallbackWorkflow
              : null;
          const workflowName = String(wfData?.name || resolvedWfId || 'Workflow');
          const externalUrl =
            baseUrl && resolvedWfId
              ? `${baseUrl}/workflow/${encodeURIComponent(resolvedWfId)}/executions/${encodeURIComponent(
                  String(executionId),
                )}`
              : null;

          ctx.body = {
            instanceId: resolvedInstanceId,
            instanceName,
            baseUrl: baseUrl || null,
            previewUrl: previewUrl || null,
            demoUrl: normalizedPreview?.demoUrl ?? null,
            previewOrigin: normalizedPreview?.origin ?? null,
            externalUrl,
            mode: 'execution',
            executionId: String(executionId),
            workflowId: resolvedWfId || null,
            workflowName,
            status: typeof execRec.status === 'string' ? execRec.status : 'unknown',
            startedAt: typeof execRec.startedAt === 'string' ? execRec.startedAt : null,
            stoppedAt: typeof execRec.stoppedAt === 'string' ? execRec.stoppedAt : null,
            embedCommand,
          };
        } else {
          const cleanWfId = String(workflowId);
          const workflow = (await client.getWorkflow(cleanWfId)) as unknown;
          const wfRec = isRecord(workflow) ? workflow : {};
          const embedCommand = buildN8nOpenWorkflowCommand(workflow);
          const externalUrl = baseUrl ? `${baseUrl}/workflow/${encodeURIComponent(cleanWfId)}` : null;

          ctx.body = {
            instanceId: resolvedInstanceId,
            instanceName,
            baseUrl: baseUrl || null,
            previewUrl: previewUrl || null,
            demoUrl: normalizedPreview?.demoUrl ?? null,
            previewOrigin: normalizedPreview?.origin ?? null,
            externalUrl,
            mode: 'workflow',
            executionId: null,
            workflowId: cleanWfId,
            workflowName: String(wfRec.name || cleanWfId),
            status: wfRec.active ? 'active' : 'inactive',
            startedAt: null,
            stoppedAt: null,
            embedCommand,
          };
        }
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    retry: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.retryExecution(String(filterByTk || ''));
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    stop: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.stopExecution(String(filterByTk || ''));
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    destroy: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const instance = await plugin.resolveInstanceModel(params.instanceId);
        const resolvedId = Number(instance.get('id'));
        const client = await plugin.getApiClient(resolvedId);
        const execId = String(params.filterByTk || '');
        await client.deleteExecution(execId);
        await plugin.db
          .getRepository('n8nExecutionHistory')
          .destroy({ filter: { instanceId: resolvedId, executionId: execId } });
        ctx.body = { success: true };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },
  };
}
