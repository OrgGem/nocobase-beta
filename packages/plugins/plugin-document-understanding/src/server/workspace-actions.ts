// SPDX-License-Identifier: Apache-2.0
import type { Context, Next } from '@nocobase/actions';
import type { Application } from '@nocobase/server';
import { DocumentUnderstandingService } from './services/DocumentUnderstandingService';
import { FlowDefinitionService, plain } from './services/FlowDefinitionService';
import { isObject, WorkspaceRequest, RequestDocument } from '../shared/workspace';
import type { PipelineDef, JobState } from './types';
import type { DuPrincipal } from './services/DuAccessService';

const SUMMARY_FIELDS = [
  'id',
  'pipelineId',
  'operationId',
  'businessId',
  'action',
  'variant',
  'status',
  'source',
  'startedAt',
  'completedAt',
  'currentStep',
  'correlationId',
  'flowRevisionId',
  'runMode',
];

export function workspaceFilter(
  principal: DuPrincipal,
  accessFilter: Record<string, unknown>,
  values: Record<string, unknown>,
) {
  const filters: Record<string, unknown>[] = [accessFilter];
  if (typeof values.status === 'string' && values.status) filters.push({ status: values.status });
  if (typeof values.source === 'string' && values.source) filters.push({ source: values.source });
  if (typeof values.runMode === 'string' && values.runMode) {
    filters.push(
      values.runMode === 'production' ? { $or: [{ runMode: 'production' }, { runMode: null }] } : { runMode: 'test' },
    );
  }
  if (Number(values.pipelineId) > 0) filters.push({ pipelineId: Number(values.pipelineId) });
  if (typeof values.search === 'string' && values.search.trim()) {
    const search = values.search.trim().slice(0, 128);
    filters.push({
      $or: [
        { correlationId: { $includes: search } },
        { operationId: { $includes: search } },
        ...(Number.isSafeInteger(Number(search)) ? [{ id: Number(search) }] : []),
      ],
    });
  }
  if (typeof values.from === 'string' && Number.isFinite(Date.parse(values.from)))
    filters.push({ startedAt: { $gte: values.from } });
  if (typeof values.to === 'string' && Number.isFinite(Date.parse(values.to)))
    filters.push({ startedAt: { $lte: values.to } });
  return { $and: [{ tenantId: principal.tenantId }, ...filters] };
}

export function defineWorkspaceActions(service: DocumentUnderstandingService, app: Application) {
  const db = app.db;
  const definitions = new FlowDefinitionService(db);
  const principalFor = async (ctx: Context) => {
    const principal = await service.access.fromContext(ctx);
    await service.ensureInitialized();
    return principal;
  };
  const valuesOf = (ctx: Context) => (isObject(ctx.action.params.values) ? ctx.action.params.values : {});
  const detail = async (id: number, principal: DuPrincipal): Promise<WorkspaceRequest> => {
    await service.access.assertJob(principal, id, 'read');
    const job = await service.getJobStatus(id);
    let input = job.input;
    let submittedInput: Record<string, unknown> | undefined;
    let inputRecorded = false;
    let artifactIds: string[] = [];
    let stateVersion: number | undefined;
    let rawState: string | undefined;
    let wait = job.waitState || undefined;
    let output = job.finalResult;
    let pipelineInput = false;
    if (job.correlationId) {
      const row = await db.getRepository('doc_understanding_checkpoints').findOne({
        filter: { scopeType: 'pipeline_input', scopeId: job.correlationId, stepKey: 'input' },
      });
      const payload = row?.get('payload');
      if (isObject(payload)) {
        pipelineInput = true;
        inputRecorded = isObject(payload.input);
        input = isObject(payload.input) ? payload.input : input;
        submittedInput = isObject(payload.submittedInput) ? payload.submittedInput : undefined;
        artifactIds = Array.isArray(payload.artifactIds)
          ? payload.artifactIds.filter((v): v is string => typeof v === 'string')
          : [];
      }
    }
    if (job.operationId) {
      await service.access.assertOperation(principal, job.operationId);
      const op = await service.orchestrator.getOperationRecordOrThrow(principal.tenantId, job.operationId);
      const submission = await service.orchestrator.getPrivateSubmission(job.operationId);
      if (!pipelineInput) {
        input = submission.input;
        submittedInput = submission._submittedInput;
        inputRecorded = true;
        artifactIds = (submission.artifacts || []).map((file) => file.artifactId);
        rawState = op.state;
        output = op.outputPayload ?? output;
      }
      stateVersion = op.stateVersion;
      wait = op.state === 'WAITING_INPUT' ? op.waitState || undefined : undefined;
    }
    const documents: RequestDocument[] = [];
    for (const artifactId of artifactIds) {
      try {
        await service.access.assertArtifact(principal, artifactId);
        const file = await service.orchestrator.artifactStorage.getArtifactOrThrow(principal.tenantId, artifactId);
        documents.push({ artifactId, fileName: file.fileName, mimeType: file.mimeType, sizeBytes: file.sizeBytes });
      } catch {
        /* Missing or restricted artifacts do not hide the remaining result. */
      }
    }
    return {
      ...job,
      requestRef: String(job.id),
      requestKind: pipelineInput || !job.operationId ? 'pipeline' : 'operation',
      input,
      inputRecorded,
      submittedInput,
      documents,
      rawState,
      stateVersion,
      wait,
      finalResult: output,
      allowedActions: principal.runtimeActions,
    };
  };

  return {
    async getWorkspaceCapabilities(ctx: Context, next: Next) {
      const manage = Boolean(
        app.acl.can({ role: ctx.state.currentRole, resource: 'docUnderstanding', action: 'updateConfig' }),
      );
      ctx.body = { manage };
      await next();
    },
    async listWorkspaceFlows(ctx: Context, next: Next) {
      const principal = await principalFor(ctx);
      const rows = await db.getRepository('doc_understanding_pipelines').find({
        filter: { id: { $in: principal.allowedPipelineIds } },
      });
      const result: PipelineDef[] = [];
      for (const row of rows) {
        const pipeline = plain<PipelineDef>(row);
        const definition = pipeline.activeRevisionId
          ? (await definitions.revision(pipeline.activeRevisionId)).definition
          : pipeline;
        result.push({
          id: pipeline.id,
          name: definition.name,
          description: definition.description,
          inputSchema: definition.inputSchema,
          enabled: pipeline.enabled,
          activeRevisionId: pipeline.activeRevisionId,
          steps: [],
        });
      }
      ctx.body = result;
      await next();
    },
    async getWorkspaceRuntimeContext(ctx: Context, next: Next) {
      const principal = await principalFor(ctx);
      ctx.body = {
        runtimeActions: principal.runtimeActions,
        requestDefaults: principal.requestDefaults,
        lockedFields: principal.lockedFields,
        allowedPipelineIds: principal.allowedPipelineIds,
      };
      await next();
    },
    async listRequests(ctx: Context, next: Next) {
      const principal = await principalFor(ctx);
      service.access.require(principal, 'read');
      const params = ctx.action.params;
      const page = Math.max(1, Math.min(100000, Math.floor(Number(params.page) || 1)));
      const pageSize = Math.max(1, Math.min(100, Math.floor(Number(params.pageSize) || 25)));
      const filter = workspaceFilter(
        principal,
        service.access.jobFilter(principal),
        isObject(params.filter) ? params.filter : {},
      );
      const repo = db.getRepository('doc_understanding_jobs');
      const [rows, count] = await Promise.all([
        repo.find({
          filter,
          fields: SUMMARY_FIELDS,
          sort: ['-startedAt', '-id'],
          limit: pageSize,
          offset: (page - 1) * pageSize,
        }),
        repo.count({ filter }),
      ]);
      const ids = [...new Set(rows.map((row) => row.get('pipelineId')).filter(Boolean))];
      const names = ids.length
        ? await db
            .getRepository('doc_understanding_pipelines')
            .find({ filter: { id: { $in: ids } }, fields: ['id', 'name'] })
        : [];
      const titles = new Map(names.map((row) => [Number(row.get('id')), String(row.get('name'))]));
      ctx.body = {
        items: rows.map((row) => {
          const job = plain<JobState>(row);
          return { ...job, requestRef: String(job.id), flowName: titles.get(Number(job.pipelineId)) };
        }),
        count,
        page,
        pageSize,
      };
      await next();
    },
    async getRequest(ctx: Context, next: Next) {
      ctx.body = await detail(Number(ctx.action.params.filterByTk), await principalFor(ctx));
      await next();
    },
    async downloadRequestArtifact(ctx: Context, next: Next) {
      const principal = await principalFor(ctx);
      service.access.require(principal, 'download');
      const id = String(ctx.action.params.artifactId || '');
      await service.access.assertArtifact(principal, id);
      const record = await service.orchestrator.artifactStorage.getArtifactOrThrow(principal.tenantId, id);
      ctx.set('Cache-Control', 'private, no-store');
      ctx.set('X-Content-Type-Options', 'nosniff');
      ctx.attachment(record.fileName);
      ctx.type = record.mimeType;
      ctx.body = service.orchestrator.artifactStorage.readArtifactBuffer(record);
      await next();
    },
    async getFlowDraft(ctx: Context, next: Next) {
      ctx.body = await definitions.getDraft(Number(ctx.action.params.filterByTk));
      await next();
    },
    async saveFlowDraft(ctx: Context, next: Next) {
      const values = valuesOf(ctx);
      if (!isObject(values.definition) || !Array.isArray(values.definition.steps))
        ctx.throw(422, ctx.t('Invalid flow draft', { ns: 'plugin-document-understanding' }));
      ctx.body = await definitions.saveDraft(
        Number(ctx.action.params.filterByTk),
        Number(values.version),
        values.definition as unknown as PipelineDef,
      );
      await next();
    },
    async activateFlowRevision(ctx: Context, next: Next) {
      const principal = await principalFor(ctx);
      const values = valuesOf(ctx);
      await service.access.assertJob(principal, Number(values.testJobId), 'read');
      ctx.body = await definitions.activate(
        Number(ctx.action.params.filterByTk),
        Number(values.version),
        values.activeRevisionId ? Number(values.activeRevisionId) : null,
        Number(values.testJobId),
      );
      await next();
    },
    async listFlowRevisions(ctx: Context, next: Next) {
      ctx.body = await db.getRepository('doc_understanding_flow_revisions').find({
        filter: { pipelineId: Number(ctx.action.params.filterByTk) },
        fields: ['id', 'pipelineId', 'contentHash', 'createdAt'],
        sort: ['-id'],
        limit: 100,
      });
      await next();
    },
    async getFlowRevision(ctx: Context, next: Next) {
      ctx.body = await definitions.revision(Number(ctx.action.params.filterByTk));
      await next();
    },
  };
}
