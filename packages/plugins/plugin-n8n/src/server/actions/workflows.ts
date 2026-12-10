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
  buildN8nTestRunnerWorkflowTemplate,
  NOCOBASE_N8N_TEST_RUNNER_WEBHOOK_PATH,
  NOCOBASE_N8N_TEST_RUNNER_WORKFLOW_NAME,
  sanitizeN8nWorkflowWritePayload,
} from '../../shared/embed-preview';
import type { PluginN8nServer } from '../plugin';

function handleError(ctx: Context, error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  ctx.status = 400;
  ctx.body = { errors: [{ message }] };
}

interface WorkflowListItem {
  id?: string;
  name?: string;
  active?: boolean;
}

export function createWorkflowActions(plugin: PluginN8nServer) {
  return {
    list: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filter } = ctx.action.params as {
          instanceId?: number | string;
          filter?: { search?: string };
        };
        const client = await plugin.getApiClient(instanceId);
        let data = (await client.listAllWorkflows()) as WorkflowListItem[];
        if (filter?.search) {
          const q = filter.search.toLowerCase();
          data = data.filter((w) => w.name?.toLowerCase().includes(q));
        }
        ctx.body = { data };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    get: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.getWorkflow(String(filterByTk || ''));
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    activate: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.activateWorkflow(String(filterByTk || ''));
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    deactivate: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const client = await plugin.getApiClient(instanceId);
        ctx.body = await client.deactivateWorkflow(String(filterByTk || ''));
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    create: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, values } = ctx.action.params as {
          instanceId?: number | string;
          values?: Record<string, unknown>;
        };
        const client = await plugin.getApiClient(instanceId);
        const sanitized = sanitizeN8nWorkflowWritePayload(values ?? {});
        ctx.body = await client.createWorkflow(sanitized);
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    update: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk, values } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
          values?: Record<string, unknown>;
        };
        const client = await plugin.getApiClient(instanceId);
        const sanitized = sanitizeN8nWorkflowWritePayload(values ?? {});
        ctx.body = await client.updateWorkflow(String(filterByTk || ''), sanitized);
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    destroy: async (ctx: Context, next: Next) => {
      try {
        const { instanceId, filterByTk } = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
        };
        const client = await plugin.getApiClient(instanceId);
        await client.deleteWorkflow(String(filterByTk || ''));
        ctx.body = { success: true };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    importJson: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          values?: {
            workflow?: unknown;
            targetWorkflowId?: string;
            activate?: boolean;
            name?: string;
          };
        };
        const values = params.values || {};
        const instance = await plugin.resolveInstanceModel(params.instanceId);
        const resolvedId = Number(instance.get('id'));
        const client = await plugin.getApiClient(resolvedId);

        const sanitized = sanitizeN8nWorkflowWritePayload(values.workflow, values.name);
        let saved: WorkflowListItem;
        if (values.targetWorkflowId && String(values.targetWorkflowId).trim()) {
          saved = (await client.updateWorkflow(String(values.targetWorkflowId).trim(), sanitized)) as WorkflowListItem;
        } else {
          saved = (await client.createWorkflow(sanitized)) as WorkflowListItem;
        }

        if (values.activate === true && saved?.id) {
          saved = (await client.activateWorkflow(saved.id)) as WorkflowListItem;
        }

        await plugin.collector.syncWorkflowCatalog(resolvedId, client);
        ctx.body = saved;
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    clone: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
          values?: { name?: string };
        };
        if (!params.filterByTk) {
          throw new Error('Workflow ID (filterByTk) is required to clone.');
        }
        const instance = await plugin.resolveInstanceModel(params.instanceId);
        const resolvedId = Number(instance.get('id'));
        const client = await plugin.getApiClient(resolvedId);
        const existing = await client.getWorkflow(String(params.filterByTk));
        const baseName = typeof existing.name === 'string' && existing.name.trim() ? existing.name.trim() : 'Workflow';
        const cloneName = params.values?.name?.trim() || `${baseName} (Copy)`;
        const sanitized = sanitizeN8nWorkflowWritePayload(existing, cloneName);
        const created = await client.createWorkflow(sanitized);
        await plugin.collector.syncWorkflowCatalog(resolvedId, client);
        ctx.body = created;
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    updateTags: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          filterByTk?: string;
          values?: { tagIds?: string[] };
        };
        if (!params.filterByTk) {
          throw new Error('Workflow ID (filterByTk) is required.');
        }
        const tagIds = Array.isArray(params.values?.tagIds) ? params.values.tagIds.map(String) : [];
        const client = await plugin.getApiClient(params.instanceId);
        ctx.body = await client.updateWorkflowTags(String(params.filterByTk), tagIds);
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    triggerWebhook: async (ctx: Context, next: Next) => {
      try {
        const params = ctx.action.params as {
          instanceId?: number | string;
          values?: {
            path?: string;
            method?: string;
            headers?: Record<string, string>;
            payload?: unknown;
            testMode?: boolean;
          };
        };
        const webhookPath = String(params.values?.path || '').trim();
        if (!webhookPath) {
          throw new Error('Webhook path is required.');
        }
        const client = await plugin.getApiClient(params.instanceId);
        ctx.body = await client.invokeWebhook({
          path: webhookPath,
          method: params.values?.method || 'POST',
          headers: params.values?.headers,
          payload: params.values?.payload,
          testMode: Boolean(params.values?.testMode),
        });
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },

    provisionTestRunner: async (ctx: Context, next: Next) => {
      try {
        const { instanceId } = ctx.action.params as { instanceId?: number | string };
        const instance = await plugin.resolveInstanceModel(instanceId);
        const resolvedId = Number(instance.get('id'));
        const baseUrl = String(instance.get('baseUrl') || '').replace(/\/+$/, '');
        const internalUrl = String(instance.get('internalUrl') || '').replace(/\/+$/, '');
        const client = await plugin.getApiClient(resolvedId);

        const template = buildN8nTestRunnerWorkflowTemplate();
        const existingList = (await client.listAllWorkflows()) as WorkflowListItem[];
        const existing = existingList.find((w) => w.name === NOCOBASE_N8N_TEST_RUNNER_WORKFLOW_NAME);

        let saved: WorkflowListItem;
        if (existing?.id) {
          saved = (await client.updateWorkflow(existing.id, template)) as WorkflowListItem;
        } else {
          saved = (await client.createWorkflow(template)) as WorkflowListItem;
        }

        if (!saved?.id) {
          throw new Error('Failed to create or update n8n Test Runner workflow.');
        }

        const activated = (await client.activateWorkflow(saved.id)) as WorkflowListItem;
        await plugin.collector.syncWorkflowCatalog(resolvedId, client);
        const effectiveInternalBase = internalUrl || baseUrl;

        ctx.body = {
          workflowId: String(activated.id || saved.id),
          name: String(activated.name || NOCOBASE_N8N_TEST_RUNNER_WORKFLOW_NAME),
          active: Boolean(activated.active ?? true),
          webhookPath: NOCOBASE_N8N_TEST_RUNNER_WEBHOOK_PATH,
          webhookUrl: effectiveInternalBase
            ? `${effectiveInternalBase}/webhook/${NOCOBASE_N8N_TEST_RUNNER_WEBHOOK_PATH}`
            : null,
          externalWebhookUrl: baseUrl ? `${baseUrl}/webhook/${NOCOBASE_N8N_TEST_RUNNER_WEBHOOK_PATH}` : null,
        };
      } catch (error) {
        handleError(ctx, error);
      }
      await next();
    },
  };
}
