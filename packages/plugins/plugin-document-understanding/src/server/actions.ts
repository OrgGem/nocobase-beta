// SPDX-License-Identifier: Apache-2.0

import type { Context, Next } from '@nocobase/actions';
import type { Database, Model } from '@nocobase/database';
import { koaMulter } from '@nocobase/utils';
import { DocumentUnderstandingService } from './services/DocumentUnderstandingService';
import { FileInput } from './services/ExternalApiClient';
import { FlowDefinitionService, plain } from './services/FlowDefinitionService';
import type { PipelineDef } from './types';
import { DU_BUSINESS_CATALOG } from './contracts/du-contracts';

interface LoggerLike {
  warn: (...args: unknown[]) => void;
}

interface DocumentUnderstandingPluginLike {
  service: DocumentUnderstandingService;
  app: {
    db: Database;
    logger: LoggerLike;
  };
}

// Parse uploads after resource ACL. Memory storage never accepts or opens a client-supplied local path.
const uploadDocuments = koaMulter({
  storage: koaMulter.memoryStorage(),
  limits: { files: 5, fileSize: 20 * 1024 * 1024, fields: 6, fieldSize: 1024 * 1024, parts: 12 },
}).any();

const uploadOperationDocuments = koaMulter({
  storage: koaMulter.memoryStorage(),
  limits: { files: 20, fileSize: 64 * 1024 * 1024, fields: 10, fieldSize: 2 * 1024 * 1024 },
}).any();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const defineActions = (plugin: DocumentUnderstandingPluginLike) => {
  const service = plugin.service;

  return {
    async getConfig(ctx: Context, next: Next) {
      ctx.body = await service.getConfigForClient();
      await next();
    },

    async updateConfig(ctx: Context, next: Next) {
      const { values } = ctx.action.params;
      await service.updateConfig(values);
      ctx.body = await service.getConfigForClient();
      await next();
    },

    async getHealth(ctx: Context, next: Next) {
      ctx.body = await service.getGatewayHealth();
      await next();
    },

    async getWorkflowQueueStatus(ctx: Context, next: Next) {
      await service.ensureInitialized();
      ctx.body = await service.getWorkflowQueueStatus();
      await next();
    },

    async setupWorkflowQueue(ctx: Context, next: Next) {
      await service.ensureInitialized();
      ctx.body = await service.setupWorkflowQueue();
      await next();
    },

    async listLlmServices(ctx: Context, next: Next) {
      await service.ensureInitialized();
      ctx.body = await service.orchestrator.builtinEngine.listAvailableLlmServices();
      await next();
    },

    async listCatalog(ctx: Context, next: Next) {
      ctx.body = DU_BUSINESS_CATALOG;
      await next();
    },

    async syncCatalog(ctx: Context, next: Next) {
      ctx.body = await service.syncCatalog();
      await next();
    },

    async listRoles(ctx: Context, next: Next) {
      ctx.body = await service.access.listRoles();
      await next();
    },
    async listRolePolicies(ctx: Context, next: Next) {
      ctx.body = await service.access.listMappedPolicies();
      await next();
    },
    async toggleRolePolicy(ctx: Context, next: Next) {
      const values = isRecord(ctx.action.params.values) ? ctx.action.params.values : {};
      ctx.body = await service.access.togglePolicy(String(values.roleName || ''), Boolean(values.enabled));
      await next();
    },
    async deleteRolePolicy(ctx: Context, next: Next) {
      const values = isRecord(ctx.action.params.values) ? ctx.action.params.values : {};
      ctx.body = await service.access.deletePolicy(String(values.roleName || ctx.action.params.roleName || ''));
      await next();
    },
    async getRolePolicy(ctx: Context, next: Next) {
      ctx.body = await service.access.getPolicy(String(ctx.action.params.roleName || ''));
      await next();
    },
    async saveRolePolicy(ctx: Context, next: Next) {
      ctx.body = await service.access.savePolicy(ctx.action.params.values);
      await next();
    },
    async listLegacyProfiles(ctx: Context, next: Next) {
      ctx.body = await service.access.legacyProfiles();
      await next();
    },
    async importLegacyProfile(ctx: Context, next: Next) {
      const values = ctx.action.params.values || {};
      ctx.body = await service.access.importLegacyProfile(
        Number(values.id),
        String(values.roleName || ''),
        values.dryRun !== false,
      );
      await next();
    },

    async getMyRoles(ctx: Context, next: Next) {
      const userId = Number(ctx.state.currentUser?.id);
      if (!userId) service.access.fail(401, 'DU authentication is required.');
      const roles = await plugin.app.db.getRepository('users.roles', userId).find({ fields: ['name', 'title'] });
      const boundRole = ctx.state.authTokenRole;
      const names = roles.map((role) => String(role.get('name'))).filter((name) => !boundRole || name === boundRole);
      const policies = await plugin.app.db.getRepository('doc_understanding_role_policies').find({
        filter: { roleName: { $in: names }, enabled: true },
        fields: ['roleName', 'tenantId'],
      });
      ctx.body = policies.map((row) => ({ roleName: row.get('roleName'), tenantId: row.get('tenantId') }));
      await next();
    },

    async listOperations(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'read');
      await service.ensureInitialized();
      const { filter } = ctx.action.params;
      const filterObj = isRecord(filter) ? filter : {};
      service.access.assertTenant(principal, filterObj.tenantId);
      const res = await service.orchestrator.listOperations({
        tenantId: principal.tenantId,
        accessFilter: service.access.operationFilter(principal),
        state: typeof filterObj.state === 'string' ? filterObj.state : undefined,
        businessId: typeof filterObj.businessId === 'string' ? filterObj.businessId : undefined,
        action: typeof filterObj.action === 'string' ? filterObj.action : undefined,
        limit: 50,
      });
      ctx.body = res.items;
      await next();
    },

    async getOperation(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'read');
      await service.ensureInitialized();
      const { filterByTk } = ctx.action.params;
      await service.access.assertOperation(principal, String(filterByTk));
      const op = await service.orchestrator.getOperationRecordOrThrow(principal.tenantId, String(filterByTk));
      ctx.body = {
        ...service.orchestrator.toOperationView(op),
        tenantId: op.tenantId,
        roleName: op.roleName ?? null,
        authType: op.authType ?? null,
        credentialFingerprint: op.credentialFingerprint ?? null,
        outputPayload: op.outputPayload ?? null,
        resultEnvelope: op.resultEnvelope ?? null,
      };
      await next();
    },

    async submitOperation(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'submit');
      await service.ensureInitialized();
      let payload: unknown = ctx.action.params.values;
      const uploadedArtifactIds: string[] = [];

      if (ctx.request.is('multipart/form-data')) {
        service.access.require(principal, 'upload');
        await uploadOperationDocuments(ctx, async () => undefined);
        payload = ctx.request.body;
        if (isRecord(payload)) {
          service.access.assertTenant(principal, payload.tenantId);
          service.access.assertBusiness(
            principal,
            String(payload.businessId || 'document-core'),
            String(payload.action || 'ingest'),
          );
        }
        const files: unknown = (ctx.request as typeof ctx.request & { files?: unknown }).files;
        if (Array.isArray(files)) {
          for (const file of files) {
            if (isRecord(file) && Buffer.isBuffer(file.buffer)) {
              const art = await service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
                tenantId: principal.tenantId,
                fileName: String(file.originalname || 'document.bin'),
                mimeType: String(file.mimetype || 'application/octet-stream'),
                buffer: file.buffer,
                userId: ctx.state?.currentUser?.id,
              });
              uploadedArtifactIds.push(art.artifactId);
            }
          }
        }
      }

      if (!isRecord(payload)) {
        ctx.throw(400, ctx.t('Invalid operation payload.', { ns: 'plugin-document-understanding' }));
      }
      service.access.assertTenant(principal, payload.tenantId);
      const businessId = String(payload.businessId || 'document-core');
      const action = String(payload.action || 'ingest');
      let inputObj: unknown = payload.input ?? {};
      if (typeof inputObj === 'string') {
        try {
          inputObj = JSON.parse(inputObj);
        } catch {
          ctx.throw(400, ctx.t('Invalid JSON input.', { ns: 'plugin-document-understanding' }));
        }
      }
      let docSel: unknown = payload.documentSelection;
      if (typeof docSel === 'string' && docSel.trim()) {
        try {
          docSel = JSON.parse(docSel);
        } catch {
          ctx.throw(400, ctx.t('Invalid JSON input.', { ns: 'plugin-document-understanding' }));
        }
      }

      const explicitArtifacts = Array.isArray(payload.artifacts)
        ? (payload.artifacts as Array<{ artifactId: string }>)
        : [];
      const mergedArtifacts = [
        ...explicitArtifacts,
        ...uploadedArtifactIds.map((artifactId) => ({ artifactId, role: 'input' as const })),
      ];

      ctx.body = await service.orchestrator.submitOperation({
        principal,
        businessId,
        action,
        submission: {
          input: isRecord(inputObj) ? inputObj : {},
          artifacts: mergedArtifacts,
          documentSelection: isRecord(docSel) ? (docSel as never) : undefined,
        },
        source: 'admin_ui',
        ingressPath: 'docUnderstanding:submitOperation',
      });
      await next();
    },

    async cancelOperation(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'cancel');
      await service.ensureInitialized();
      const { filterByTk } = ctx.action.params;
      await service.access.assertOperation(principal, String(filterByTk), 'cancel');
      ctx.body = await service.orchestrator.cancelOperation(principal.tenantId, String(filterByTk));
      await next();
    },

    async resumeOperation(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'resume');
      await service.ensureInitialized();
      const { filterByTk, values } = ctx.action.params;
      const body = isRecord(values) ? values : {};
      const input = isRecord(body.input) ? body.input : body;
      const currentUser = ctx.state?.currentUser as
        | { email?: string; username?: string; nickname?: string }
        | undefined;
      const resumedBy = currentUser?.email || currentUser?.username || currentUser?.nickname;
      await service.access.assertOperation(principal, String(filterByTk), 'resume');
      ctx.body = await service.orchestrator.resumeOperation({
        tenantId: principal.tenantId,
        principal,
        operationId: String(filterByTk),
        waitId: typeof body.waitId === 'string' ? body.waitId : undefined,
        expectedStateVersion: body.expectedStateVersion !== undefined ? Number(body.expectedStateVersion) : undefined,
        input: service.access.applyDefaults(principal, input),
        resumedBy,
      });
      await next();
    },

    async getUsageSummary(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'usage');
      await service.ensureInitialized();
      const now = new Date();
      const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const from = typeof ctx.action.params.from === 'string' ? ctx.action.params.from : defaultFrom;
      const to =
        typeof ctx.action.params.to === 'string'
          ? ctx.action.params.to
          : new Date(now.getTime() + 60_000).toISOString();
      ctx.body = await service.orchestrator.getUsageSummary({
        accessFilter: service.access.operationFilter(principal),
        tenantId: principal.tenantId,
        from,
        to,
      });
      await next();
    },

    async listEndpoints(ctx: Context, next: Next) {
      ctx.body = await service.listEndpoints();
      await next();
    },

    async createEndpoint(ctx: Context, next: Next) {
      const { values } = ctx.action.params;
      ctx.body = await service.createEndpoint(values);
      await next();
    },

    async updateEndpoint(ctx: Context, next: Next) {
      const { filterByTk, values } = ctx.action.params;
      await service.updateEndpoint(Number(filterByTk), values);
      ctx.body = { message: 'ok' };
      await next();
    },

    async deleteEndpoint(ctx: Context, next: Next) {
      const { filterByTk } = ctx.action.params;
      await service.deleteEndpoint(Number(filterByTk));
      ctx.body = { message: 'ok' };
      await next();
    },

    async listPipelines(ctx: Context, next: Next) {
      const pipelines = await service.listPipelines();
      const drafts = await plugin.app.db.getRepository('doc_understanding_flow_drafts').find({
        filter: { pipelineId: { $in: pipelines.map((pipeline) => pipeline.id) } },
        fields: ['pipelineId', 'version', 'definition'],
      });
      const byPipeline = new Map<number, Model>(drafts.map((draft) => [Number(draft.get('pipelineId')), draft]));
      ctx.body = pipelines.map((pipeline) => {
        const draft = byPipeline.get(pipeline.id);
        const definition = draft?.get('definition');
        return {
          ...plain<PipelineDef>(pipeline),
          draftName: isRecord(definition) && typeof definition.name === 'string' ? definition.name : undefined,
          draftVersion: draft ? Number(draft.get('version')) : undefined,
        };
      });
      await next();
    },

    async createPipeline(ctx: Context, next: Next) {
      const { values } = ctx.action.params;
      ctx.body = await service.createPipeline(values);
      await next();
    },

    async updatePipeline(ctx: Context, next: Next) {
      const { filterByTk, values } = ctx.action.params;
      await service.updatePipeline(Number(filterByTk), values);
      ctx.body = { message: 'ok' };
      await next();
    },

    async deletePipeline(ctx: Context, next: Next) {
      const { filterByTk } = ctx.action.params;
      await service.deletePipeline(Number(filterByTk));
      ctx.body = { message: 'ok' };
      await next();
    },

    async provisionPipelineWorkflow(ctx: Context, next: Next) {
      const rawBody = isRecord(ctx.action.params.values)
        ? ctx.action.params.values
        : isRecord(ctx.request.body)
          ? ctx.request.body
          : {};
      const values = isRecord(rawBody.values) ? rawBody.values : rawBody;
      try {
        ctx.body = await service.provisionPipelineWorkflow({
          pipelineId: values.pipelineId !== undefined ? Number(values.pipelineId) : undefined,
          workflowType: typeof values.workflowType === 'string' ? values.workflowType : undefined,
          workflowKey: typeof values.workflowKey === 'string' ? values.workflowKey : undefined,
          title: typeof values.title === 'string' ? values.title : undefined,
        });
      } catch (err: unknown) {
        const status =
          isRecord(err) && typeof err.statusCode === 'number'
            ? err.statusCode
            : isRecord(err) && typeof err.status === 'number'
              ? err.status
              : 400;
        const msg = err instanceof Error ? err.message : String(err);
        ctx.throw(status, msg);
      }
      await next();
    },

    async executePipeline(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'executePipeline');
      let values: unknown = ctx.action.params.values;
      const multipartFiles: FileInput[] = [];
      if (ctx.request.is('multipart/form-data')) {
        service.access.require(principal, 'upload');
        try {
          await uploadDocuments(ctx, async () => undefined);
        } catch (error: unknown) {
          const limited = isRecord(error) && typeof error.code === 'string' && error.code.startsWith('LIMIT_');
          ctx.throw(limited ? 413 : 400, ctx.t('Invalid document upload.', { ns: 'plugin-document-understanding' }));
        }
        values = ctx.request.body;
        const files: unknown = (ctx.request as typeof ctx.request & { files?: unknown }).files;
        if (Array.isArray(files)) {
          for (const file of files) {
            if (!isRecord(file) || !Buffer.isBuffer(file.buffer)) {
              ctx.throw(400, ctx.t('Invalid document upload.', { ns: 'plugin-document-understanding' }));
            }
            multipartFiles.push({
              fieldName: String(file.fieldname),
              buffer: file.buffer,
              filename: String(file.originalname),
              mimeType: String(file.mimetype),
            });
          }
        }
      }
      if (!isRecord(values) || Object.prototype.hasOwnProperty.call(values, 'files')) {
        ctx.throw(400, ctx.t('Invalid pipeline input.', { ns: 'plugin-document-understanding' }));
      }
      const pipelineId = Number(values.pipelineId);
      let input: unknown = values.input ?? {};
      if (ctx.request.is('multipart/form-data') && typeof input === 'string') {
        try {
          input = JSON.parse(input);
        } catch {
          ctx.throw(400, ctx.t('Invalid pipeline input.', { ns: 'plugin-document-understanding' }));
        }
      }
      if (!Number.isSafeInteger(pipelineId) || pipelineId <= 0 || !isRecord(input)) {
        ctx.throw(400, ctx.t('Invalid pipeline input.', { ns: 'plugin-document-understanding' }));
      }
      const definitions = new FlowDefinitionService(plugin.app.db);
      let testRevisionId: number | undefined;
      if (ctx.action.actionName === 'testFlowDraft') {
        testRevisionId = (await definitions.freezeDraft(pipelineId, Number(values.draftVersion))).id;
      }
      ctx.body = await service.executePipeline(pipelineId, input, multipartFiles, principal.userId, {
        principal,
        source: 'admin_ui',
        testRevisionId,
        expectedRevisionId: values.expectedRevisionId === undefined ? undefined : Number(values.expectedRevisionId),
        idempotencyKey: String(values.submissionKey || '').slice(0, 128) || undefined,
        submittedInput: input,
      });
      await next();
    },

    async getJobStatus(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'read');
      const { filterByTk } = ctx.action.params;
      await service.access.assertJob(principal, Number(filterByTk), 'read');
      ctx.body = await service.getJobStatus(Number(filterByTk));
      await next();
    },

    async listJobs(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'read');
      const { filter } = ctx.action.params;
      ctx.body = await service.listJobs({ $and: [filter || {}, service.access.jobFilter(principal)] });
      await next();
    },

    async cancelJob(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'cancel');
      const { filterByTk } = ctx.action.params;
      await service.access.assertJob(principal, Number(filterByTk), 'cancel');
      ctx.body = await service.cancelJob(Number(filterByTk));
      await next();
    },

    async resumeJob(ctx: Context, next: Next) {
      const principal = await service.access.fromContext(ctx);
      service.access.require(principal, 'resume');
      const { filterByTk, values } = ctx.action.params;
      const body = isRecord(values) ? values : {};
      const currentUser = ctx.state?.currentUser as { email?: string; username?: string } | undefined;
      await service.access.assertJob(principal, Number(filterByTk), 'resume');
      ctx.body = await service.resumeJob(
        Number(filterByTk),
        service.access.applyDefaults(principal, body),
        currentUser?.email || currentUser?.username,
        principal,
      );
      await next();
    },

    async webhookCallback(ctx: Context, next: Next) {
      const legacySig = ctx.get('x-webhook-signature') || undefined;
      const duSig = ctx.get('x-du-signature') || undefined;
      const duTimestamp = ctx.get('x-du-timestamp') || undefined;
      const duDeliveryId = ctx.get('x-du-delivery-id') || undefined;
      const rawPayload = ctx.action.params.values || ctx.request.body;
      try {
        await service.handleWebhook(isRecord(rawPayload) ? rawPayload : {}, legacySig, {
          signature: duSig,
          timestamp: duTimestamp,
          deliveryId: duDeliveryId,
        });
        ctx.body = { received: true };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        plugin.app.logger.warn(`Webhook callback error: ${msg}`);
        ctx.status = msg.includes('signature') ? 401 : 400;
        ctx.body = { error: msg };
      }
      await next();
    },
  };
};
