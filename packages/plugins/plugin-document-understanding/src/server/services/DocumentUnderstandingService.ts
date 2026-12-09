// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'crypto';
import { flowHash } from './FlowDefinitionService';
import { DuAccessService, type DuPrincipal } from './DuAccessService';
import type { Application } from '@nocobase/server';
import type { Database } from '@nocobase/database';
import { ExternalApiClient, FileInput } from './ExternalApiClient';
import { PipelineExecutor } from './PipelineExecutor';
import { ArtifactStorageService, DuHttpError } from './ArtifactStorageService';
import { BuiltinBusinessEngine } from './BuiltinBusinessEngine';
import { ExternalDuReworkClient } from './ExternalDuReworkClient';
import { OperationOrchestrator } from './OperationOrchestrator';
import { settleUserWorkflowNodesForPipelineJob } from '../workflow/DocumentUnderstandingInstruction';
import { seedDugateEndpoints } from '../dugate-seed';
import {
  createProblem,
  getDefaultWorkflowKeyForType,
  getDuWorkflowTypeSpec,
  isDuWorkflowType,
  resolveDuWorkflowType,
  resolveEffectiveWorkflowTypeLimits,
  type DuWorkflowType,
} from '../contracts/du-contracts';
import {
  ClientServiceConfig,
  EndpointDef,
  ExternalOcrProvider,
  ExternalOcrRequest,
  ExternalOcrResult,
  JobRunSource,
  JobState,
  PipelineDef,
  ServiceConfig,
  WorkflowQueueAdapter,
  WorkflowQueueStatus,
} from '../types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class DocumentUnderstandingService {
  public readonly access: DuAccessService;
  private readonly app: Application;
  private readonly db: Database;
  public apiClient!: ExternalApiClient;
  public pipelineExecutor!: PipelineExecutor;
  public orchestrator!: OperationOrchestrator;
  private workflowAdapter?: WorkflowQueueAdapter;
  private ocrProvider?: ExternalOcrProvider;
  private initialized = false;
  private initializationPromise?: Promise<void>;
  private processedWebhookDeliveries = new Set<string>();
  private readonly nodeId: string;
  private static readonly HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

  constructor(app: Application, db: Database) {
    this.app = app;
    this.access = new DuAccessService(app);
    this.db = db;
    this.nodeId = `${app?.name || 'app'}:${process.pid}:${crypto.randomUUID()}`;
  }

  registerWorkflowAdapter(adapter?: WorkflowQueueAdapter): void {
    this.workflowAdapter = adapter;
  }

  getWorkflowAdapter(): WorkflowQueueAdapter | undefined {
    return this.workflowAdapter;
  }

  registerOcrProvider(provider?: ExternalOcrProvider): void {
    this.ocrProvider = provider;
  }

  getOcrProvider(): ExternalOcrProvider | undefined {
    return this.ocrProvider;
  }

  async getWorkflowQueueStatus(): Promise<WorkflowQueueStatus> {
    if (!this.workflowAdapter) {
      return {
        available: false,
        pluginEnabled: false,
        operationWorkflow: null,
        pipelineWorkflow: null,
      };
    }
    return this.workflowAdapter.getStatus();
  }

  async setupWorkflowQueue(): Promise<WorkflowQueueStatus> {
    if (!this.workflowAdapter) {
      throw new Error('plugin-workflow-document-understanding is not loaded or enabled');
    }
    return this.workflowAdapter.setup();
  }

  async initialize(): Promise<void> {
    if (this.initializationPromise) {
      await this.initializationPromise;
      return;
    }

    this.initializationPromise = this.doInitialize().finally(() => {
      this.initializationPromise = undefined;
    });
    await this.initializationPromise;
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.initialize();
  }

  private async doInitialize(): Promise<void> {
    const config = await this.ensureConfig();

    const artifactStorage = new ArtifactStorageService(this.db, undefined, this.app.logger);
    const builtinEngine = new BuiltinBusinessEngine(
      this.app,
      artifactStorage,
      async (pipelineRef, input, userId, principal) => {
        const pipelines = await this.listPipelines();
        const target = pipelineRef.pipelineId
          ? pipelines.find((p) => p.id === pipelineRef.pipelineId)
          : pipelines.find((p) => p.name === pipelineRef.pipelineName);
        if (!target) {
          throw new Error(`Referenced pipeline ${pipelineRef.pipelineName || pipelineRef.pipelineId} not found`);
        }
        const { jobId } = await this.executePipeline(target.id, input, [], userId, { principal });
        const deadline = Date.now() + (config.pollTimeout || 120_000);
        while (Date.now() < deadline) {
          const j = await this.getJobStatus(jobId);
          if (j.status === 'completed') {
            return isRecord(j.finalResult) ? j.finalResult : { result: j.finalResult };
          }
          if (['failed', 'cancelled', 'timeout'].includes(j.status)) {
            throw new Error(j.error || `Pipeline job #${jobId} ended with ${j.status}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        throw new Error(`Schema workflow pipeline #${target.id} timed out`);
      },
      {
        getOcrProvider: () => this.ocrProvider,
        invokeOcrEndpoint: (endpointId, ocrReq) => this.invokeConfiguredOcrEndpoint(endpointId, ocrReq),
      },
    );

    this.orchestrator = new OperationOrchestrator({
      app: this.app,
      db: this.db,
      artifactStorage,
      builtinEngine,
      getConfig: () => this.getConfig(),
      getWorkflowAdapter: () => this.workflowAdapter,
      nodeId: this.nodeId,
    });

    this.apiClient = new ExternalApiClient(config);
    this.pipelineExecutor = new PipelineExecutor(
      this.db,
      this.apiClient,
      this.app.logger,
      this.nodeId,
      this.orchestrator,
      () => this.workflowAdapter,
      (jobId) => settleUserWorkflowNodesForPipelineJob(this.app, this, jobId),
    );
    this.orchestrator.setPipelineExecutor(this.pipelineExecutor);

    this.initialized = true;
  }

  private async invokeConfiguredOcrEndpoint(
    endpointId: number,
    ocrReq: ExternalOcrRequest,
  ): Promise<ExternalOcrResult> {
    const endpointRow = await this.db.getRepository('doc_understanding_endpoints').findOne({
      filterByTk: endpointId,
    });
    const endpoint = endpointRow
      ? ((typeof (endpointRow as { toJSON?: () => EndpointDef }).toJSON === 'function'
          ? (endpointRow as { toJSON: () => EndpointDef }).toJSON()
          : endpointRow) as unknown as EndpointDef)
      : undefined;
    if (!endpoint || endpoint.enabled === false) {
      throw new DuHttpError(
        createProblem(
          503,
          'TEMPORARY_UNAVAILABLE',
          `Configured external OCR endpoint #${endpointId} is missing or disabled`,
        ),
      );
    }

    const files: FileInput[] = [
      {
        fieldName: endpoint.fileFieldName || 'file',
        buffer: ocrReq.fileBuffer,
        filename: ocrReq.fileName,
        mimeType: ocrReq.mimeType,
      },
    ];

    let rawData: unknown;
    try {
      const response = await this.apiClient.call({
        endpoint,
        body: {
          operationId: ocrReq.operationId,
          tenantId: ocrReq.tenantId,
          artifactId: ocrReq.artifactId,
          digitize: Boolean(ocrReq.digitize),
          language: ocrReq.language || 'auto',
          selection: ocrReq.selection,
        },
        files,
        signal: ocrReq.signal,
      });
      rawData = response.data;
    } catch (err) {
      throw new DuHttpError(
        createProblem(
          502,
          'UPSTREAM_PROVIDER_ERROR',
          `External OCR endpoint "${endpoint.name}" failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }

    const envelope = isRecord(rawData) && isRecord(rawData.data) ? rawData.data : isRecord(rawData) ? rawData : {};
    const pages = Array.isArray(envelope.pages)
      ? envelope.pages.filter(isRecord).map((p, idx) => ({
          pageNumber: Number(p.pageNumber) || idx + 1,
          text: typeof p.text === 'string' ? p.text : typeof p.markdown === 'string' ? p.markdown : '',
        }))
      : undefined;
    const markdown =
      typeof envelope.markdown === 'string'
        ? envelope.markdown
        : typeof envelope.text === 'string'
          ? envelope.text
          : undefined;
    const text =
      typeof envelope.text === 'string'
        ? envelope.text
        : typeof envelope.markdown === 'string'
          ? envelope.markdown
          : undefined;

    return {
      pages,
      markdown,
      text,
      providerName: `endpoint:${endpoint.name}`,
    };
  }

  private async ensureConfig(): Promise<ServiceConfig> {
    const configRepo = this.db.getRepository('doc_understanding_config');
    let config = await configRepo.findOne();

    if (!config) {
      config = await configRepo.create({
        values: {
          baseUrl: 'http://localhost:8000',
          authType: 'none',
          defaultTimeout: 30000,
          defaultRetries: 2,
          pollInterval: 5000,
          pollTimeout: 300000,
          engineMode: 'builtin',
          llmDocumentDeliveryMode: 'split_pages',
          llmPagesPerBatch: 5,
          ocrEndpointId: null,
          maxFileSizeBytes: 10485760,
          maxFilesPerRequest: 20,
          publicGatewayEnabled: true,
        },
      });
    }

    return config.toJSON() as ServiceConfig;
  }

  isReady(): boolean {
    return this.initialized;
  }

  async getConfig(): Promise<ServiceConfig> {
    return this.ensureConfig();
  }

  async getConfigForClient(): Promise<ClientServiceConfig> {
    const { authKey, webhookSecret, ...config } = await this.ensureConfig();
    return {
      ...config,
      hasAuthKey: Boolean(authKey),
      hasWebhookSecret: Boolean(webhookSecret),
      ...(this.ocrProvider ? { registeredOcrProvider: this.ocrProvider.name } : {}),
    };
  }

  async updateConfig(data: Partial<ServiceConfig>): Promise<void> {
    if (data.workflowActors !== undefined) {
      const managedQueueKeys = new Set(['workflow-du-operation-managed', 'workflow-du-pipeline-managed']);
      if (
        !Array.isArray(data.workflowActors) ||
        data.workflowActors.some(
          (actor) =>
            !actor ||
            typeof actor.workflowKey !== 'string' ||
            !actor.workflowKey.trim() ||
            managedQueueKeys.has(actor.workflowKey.trim()) ||
            actor.workflowKey.trim().startsWith('workflow-du-') ||
            !Number.isSafeInteger(actor.userId) ||
            actor.userId <= 0 ||
            typeof actor.roleName !== 'string' ||
            !actor.roleName.trim(),
        ) ||
        new Set(data.workflowActors.map((actor) => actor.workflowKey)).size !== data.workflowActors.length
      ) {
        this.access.fail(403, 'Invalid DU workflow identities.');
      }
      for (const actor of data.workflowActors) await this.access.forIdentity(actor.userId, actor.roleName, 'workflow');
    }
    const configRepo = this.db.getRepository('doc_understanding_config');
    const conf = await configRepo.findOne();
    if (conf) {
      const values = { ...data };
      if (values.workflowTypeLimits !== undefined) {
        values.workflowTypeLimits = resolveEffectiveWorkflowTypeLimits(values.workflowTypeLimits);
      }
      if (values.llmDocumentDeliveryMode !== undefined) {
        values.llmDocumentDeliveryMode = values.llmDocumentDeliveryMode === 'full_file' ? 'full_file' : 'split_pages';
      }
      if (values.llmPagesPerBatch !== undefined) {
        values.llmPagesPerBatch = Math.min(50, Math.max(1, Math.trunc(Number(values.llmPagesPerBatch) || 5)));
      }
      if ('ocrEndpointId' in values) {
        const parsedEndpointId = Number(values.ocrEndpointId);
        values.ocrEndpointId =
          values.ocrEndpointId !== null && Number.isSafeInteger(parsedEndpointId) && parsedEndpointId > 0
            ? parsedEndpointId
            : null;
      }
      if (!values.authKey) delete values.authKey;
      if (!values.authKey && 'authKey' in values) delete values.authKey;
      if (!values.webhookSecret) delete values.webhookSecret;
      await configRepo.update({ filterByTk: conf.id, values });
    }
    await this.initialize();
    if (data.workflowTypeLimits !== undefined && this.workflowAdapter?.drainConcurrencyQueue) {
      await this.workflowAdapter.drainConcurrencyQueue().catch(() => undefined);
    }
  }

  async workflowPrincipal(workflowId: number | string): Promise<DuPrincipal> {
    const workflow = await this.db.getRepository('workflows').findOne({ filterByTk: workflowId });
    const config = await this.getConfig();
    const actor = workflow && config.workflowActors?.find((entry) => entry.workflowKey === workflow.get('key'));
    if (!actor) this.access.fail(403, 'Configure a DU service identity for this workflow.');
    return this.access.forIdentity(actor.userId, actor.roleName, 'workflow');
  }

  async getGatewayHealth(): Promise<Record<string, unknown>> {
    await this.ensureInitialized();
    const config = await this.getConfig();
    const llmServices = await this.orchestrator.builtinEngine.listAvailableLlmServices();
    const workflowQueue = await this.getWorkflowQueueStatus();
    let externalStatus: Record<string, unknown> | undefined;
    if (config.engineMode === 'du_rework' || config.engineMode === 'hybrid') {
      const extClient = new ExternalDuReworkClient(config);
      externalStatus = await extClient.checkHealth();
    }
    return {
      status: workflowQueue.available ? 'ok' : 'degraded',
      engineMode: config.engineMode || 'builtin',
      llmDocumentDeliveryMode: config.llmDocumentDeliveryMode || 'split_pages',
      llmPagesPerBatch: config.llmPagesPerBatch ?? 5,
      ocrExtension: {
        providerRegistered: Boolean(this.ocrProvider),
        providerName: this.ocrProvider?.name ?? null,
        ocrEndpointId: config.ocrEndpointId ?? null,
      },
      orchestrationQueue: 'nocobase-workflow',
      workflowQueue,
      publicGatewayEnabled: config.publicGatewayEnabled !== false,
      builtinAiAvailable: llmServices.length > 0 || Boolean(this.orchestrator.builtinEngine.resolveAiManager()),
      llmServiceCount: llmServices.length,
      ...(externalStatus ? { externalGateway: externalStatus } : {}),
      businesses: [
        { businessId: 'document-core', version: '2.0.0', state: 'ACTIVE' },
        { businessId: 'lc-checker', version: '1.2.0', state: 'ACTIVE' },
        { businessId: 'example-review', version: '1.0.0', state: 'ACTIVE' },
      ],
    };
  }

  async syncCatalog(): Promise<{ endpoints: number; pipelines: number }> {
    return seedDugateEndpoints(this.db, { forceResetSteps: true });
  }

  destroy(): void {
    this.initialized = false;
  }

  async listEndpoints(): Promise<EndpointDef[]> {
    await this.ensureInitialized();
    const rows = await this.db.getRepository('doc_understanding_endpoints').find({ sort: 'sortOrder' });
    return rows as unknown as EndpointDef[];
  }

  async createEndpoint(data: Partial<EndpointDef>): Promise<EndpointDef> {
    const created = await this.db
      .getRepository('doc_understanding_endpoints')
      .create({ values: this.normalizeEndpoint(data) });
    return created as unknown as EndpointDef;
  }

  async updateEndpoint(id: number, data: Partial<EndpointDef>): Promise<void> {
    await this.db.getRepository('doc_understanding_endpoints').update({
      filterByTk: id,
      values: this.normalizeEndpoint(data),
    });
  }

  private normalizeEndpoint(data: Partial<EndpointDef> = {}): Partial<EndpointDef> {
    if (!Object.prototype.hasOwnProperty.call(data, 'customHeaders')) {
      return data;
    }
    return {
      ...data,
      customHeaders: this.normalizeHeaders(data.customHeaders),
    };
  }

  private normalizeHeaders(headers?: Record<string, unknown>): Record<string, string> {
    const normalized: Record<string, string> = {};
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
      return normalized;
    }

    for (const [rawName, rawValue] of Object.entries(headers)) {
      const name = rawName.trim();
      if (!name) continue;
      if (!DocumentUnderstandingService.HEADER_NAME_RE.test(name)) {
        throw new Error(`Invalid HTTP header name: ${rawName}`);
      }
      if (rawValue === undefined || rawValue === null) continue;
      normalized[name] = String(rawValue);
    }
    return normalized;
  }

  async deleteEndpoint(id: number): Promise<void> {
    await this.db.getRepository('doc_understanding_endpoints').destroy({ filterByTk: id });
  }

  async listPipelines(): Promise<PipelineDef[]> {
    await this.ensureInitialized();
    const rows = await this.db.getRepository('doc_understanding_pipelines').find({
      appends: ['steps', 'steps.endpoint'],
    });
    return rows as unknown as PipelineDef[];
  }

  async createPipeline(data: Partial<PipelineDef>): Promise<PipelineDef> {
    this.validateStepAliases(data.steps);
    const wfType: DuWorkflowType = isDuWorkflowType(data.workflowType)
      ? data.workflowType
      : data.steps?.length === 1 && data.steps[0]?.endpoint?.actionName
        ? resolveDuWorkflowType(data.steps[0].endpoint.businessId, data.steps[0].endpoint.actionName)
        : 'custom-pipeline';
    const values: Partial<PipelineDef> = {
      ...data,
      workflowType: wfType,
      workflowKey: data.workflowKey?.trim() || getDefaultWorkflowKeyForType(wfType),
    };
    const created = await this.db.getRepository('doc_understanding_pipelines').create({ values });
    return created as unknown as PipelineDef;
  }

  async updatePipeline(id: number, data: Partial<PipelineDef>): Promise<void> {
    const existing = await this.db.getRepository('doc_understanding_pipelines').findOne({ filterByTk: id });
    if (
      data.enabled &&
      !existing?.get('activeRevisionId') &&
      (await this.db.getRepository('doc_understanding_flow_drafts').findOne({ filter: { pipelineId: id } }))
    ) {
      this.access.fail(422, 'Run a successful test of this draft before activation');
    }
    if (existing?.get('activeRevisionId') && Object.keys(data).some((key) => key !== 'enabled')) {
      this.access.fail(409, 'Edit the flow draft and activate a revision to change this flow.');
    }
    this.validateStepAliases(data.steps);
    const values: Partial<PipelineDef> = { ...data };
    if (values.workflowType !== undefined && !isDuWorkflowType(values.workflowType)) {
      values.workflowType = 'custom-pipeline';
    }
    if (values.workflowKey !== undefined) {
      values.workflowKey = values.workflowKey?.trim() || null;
    }
    await this.db.getRepository('doc_understanding_pipelines').update({ filterByTk: id, values });
  }

  async provisionPipelineWorkflow(params: {
    pipelineId?: number;
    workflowType?: string;
    workflowKey?: string;
    title?: string;
  }): Promise<{ workflowId: number | string; workflowKey: string; workflowType: DuWorkflowType }> {
    await this.ensureInitialized();
    if (!this.workflowAdapter?.provisionDedicatedWorkflow) {
      throw new Error('plugin-workflow-document-understanding is not loaded or enabled');
    }
    let resolvedType: DuWorkflowType | undefined = isDuWorkflowType(params.workflowType)
      ? params.workflowType
      : undefined;
    if (!resolvedType && params.pipelineId && Number.isSafeInteger(params.pipelineId) && params.pipelineId > 0) {
      const existingPipe = await this.db.getRepository('doc_understanding_pipelines').findOne({
        filterByTk: params.pipelineId,
      });
      const existingWfType = existingPipe
        ? ((existingPipe as unknown as { workflowType?: unknown }).workflowType as string | undefined)
        : undefined;
      if (isDuWorkflowType(existingWfType)) {
        resolvedType = existingWfType;
      }
    }
    const wfType: DuWorkflowType = resolvedType || 'custom-pipeline';
    const spec = getDuWorkflowTypeSpec(wfType);
    const title = params.title?.trim() || `${spec.title} (Custom)`;
    const provisioned = await this.workflowAdapter.provisionDedicatedWorkflow({
      workflowType: wfType,
      kind: spec.kind,
      workflowKey: params.workflowKey?.trim() || undefined,
      title,
    });
    if (params.pipelineId && Number.isSafeInteger(params.pipelineId) && params.pipelineId > 0) {
      await this.db.getRepository('doc_understanding_pipelines').update({
        filterByTk: params.pipelineId,
        values: {
          workflowType: provisioned.workflowType,
          workflowKey: provisioned.workflowKey,
        },
      });
    }
    return provisioned;
  }

  private validateStepAliases(steps?: Array<{ outputAlias?: string }>) {
    if (!steps) return;
    const aliases = steps.map((s) => s.outputAlias).filter(Boolean);
    const unique = new Set(aliases);
    if (unique.size !== aliases.length) {
      throw new Error('Pipeline steps must have unique outputAlias values');
    }
  }

  async deletePipeline(id: number): Promise<void> {
    await this.db.getRepository('doc_understanding_pipelines').destroy({ filterByTk: id });
  }

  async executePipeline(
    pipelineId: number,
    input: Record<string, unknown>,
    files: FileInput[] = [],
    userId?: number,
    options?: {
      source?: JobRunSource;
      principal?: DuPrincipal;
      testRevisionId?: number;
      expectedRevisionId?: number;
      idempotencyKey?: string;
      submissionKey?: string;
      submissionHash?: string;
      submittedInput?: Record<string, unknown>;
    },
  ): Promise<{ jobId: number }> {
    await this.ensureInitialized();
    const principal = options?.principal;
    if (!principal) this.access.fail(401, 'DU authentication is required.');
    this.access.require(principal, 'executePipeline');
    if (!principal.allowedPipelineIds.includes(pipelineId))
      this.access.fail(403, 'The DU role does not permit this pipeline.');
    const execute = async () => {
      const job = await this.pipelineExecutor.execute(
        pipelineId,
        this.access.applyDefaults(principal, input),
        files,
        principal.userId,
        options,
      );
      return { jobId: job.id };
    };
    if (!options?.idempotencyKey) return execute();
    const submissionKey = flowHash([
      principal.tenantId,
      principal.userId,
      principal.roleName,
      pipelineId,
      options.idempotencyKey,
    ]);
    const submissionHash = flowHash({
      input,
      expectedRevisionId: options.expectedRevisionId,
      testRevisionId: options.testRevisionId,
      files: files.map((file) => ({
        name: file.filename,
        type: file.mimeType,
        hash: crypto.createHash('sha256').update(file.buffer).digest('hex'),
      })),
    });
    const lock = await this.app.lockManager.tryAcquire(`du-submit:${submissionKey}`, 10000);
    return lock.runExclusive(async () => {
      const existing = await this.db.getRepository('doc_understanding_jobs').findOne({ filter: { submissionKey } });
      if (existing) {
        if (existing.get('submissionHash') !== submissionHash)
          this.access.fail(409, 'Submission key was used for different input.');
        return { jobId: Number(existing.get('id')) };
      }
      options = { ...options, submissionKey, submissionHash };
      return execute();
    }, 60000);
  }

  async getJobStatus(jobId: number, userId?: number): Promise<JobState> {
    const filter = userId ? { id: jobId, createdById: userId } : { id: jobId };
    const job = await this.db.getRepository('doc_understanding_jobs').findOne({ filter });
    if (!job) throw new Error('Job not found');
    const plain =
      typeof (job as { toJSON?: () => JobState }).toJSON === 'function'
        ? (job as { toJSON: () => JobState }).toJSON()
        : (job as unknown as JobState);
    return plain;
  }

  async listJobs(filters?: Record<string, unknown>, userId?: number): Promise<JobState[]> {
    const filter = userId ? { ...(filters || {}), createdById: userId } : filters;
    const rows = await this.db.getRepository('doc_understanding_jobs').find({
      filter,
      sort: ['-startedAt', '-id'],
    });
    return rows.map((row: unknown) =>
      typeof (row as { toJSON?: () => JobState }).toJSON === 'function'
        ? (row as { toJSON: () => JobState }).toJSON()
        : (row as JobState),
    );
  }

  async cancelJob(jobId: number): Promise<JobState> {
    await this.ensureInitialized();
    const job = await this.getJobStatus(jobId);
    if (job.operationId) {
      await this.orchestrator.cancelOperation('*', job.operationId).catch(() => undefined);
    }
    if (this.workflowAdapter) {
      await this.workflowAdapter.cancelPipelineExecution(jobId, job.executionId).catch(() => undefined);
    }
    await this.pipelineExecutor.failPipelineJob(jobId, 'Cancelled by user', true);
    return this.getJobStatus(jobId);
  }

  async resumeJob(
    jobId: number,
    input: Record<string, unknown>,
    resumedBy?: string,
    principal?: DuPrincipal,
  ): Promise<JobState> {
    await this.ensureInitialized();
    const job = await this.getJobStatus(jobId);
    if (job.status !== 'waiting_input' || !job.operationId) {
      throw new Error(`Job #${jobId} is not waiting for human input`);
    }
    await this.orchestrator.resumeOperation({
      tenantId: principal?.tenantId || job.tenantId || '',
      principal,
      operationId: job.operationId,
      input,
      resumedBy,
    });
    await this.orchestrator.waitForOperation('*', job.operationId, 15);
    return this.getJobStatus(jobId);
  }

  async handleWebhook(
    payload: Record<string, unknown>,
    signature?: string,
    duHeaders?: { signature?: string; timestamp?: string; deliveryId?: string },
  ): Promise<void> {
    await this.ensureInitialized();
    const config = await this.getConfig();

    if (duHeaders?.deliveryId && this.processedWebhookDeliveries.has(duHeaders.deliveryId)) {
      return;
    }

    if (config.webhookSecret) {
      const effectiveSig = duHeaders?.signature || signature;
      if (!effectiveSig) {
        throw new Error('Webhook signature missing');
      }
      const rawJson = JSON.stringify(payload);
      const signedInput = duHeaders?.timestamp ? `${duHeaders.timestamp}.${rawJson}` : rawJson;
      const expected = crypto.createHmac('sha256', config.webhookSecret).update(signedInput).digest('hex');
      const signatureHash = effectiveSig.startsWith('sha256=') ? effectiveSig.slice(7) : effectiveSig;
      const sigBuf = Buffer.from(signatureHash, 'hex');
      const expBuf = Buffer.from(expected, 'hex');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        throw new Error('Webhook signature verification failed');
      }
    }

    const taskId = String(payload.operationId ?? payload.task_id ?? payload.operation_id ?? '');
    if (!taskId) throw new Error('Webhook missing task_id / operationId');

    if (duHeaders?.deliveryId) {
      this.processedWebhookDeliveries.add(duHeaders.deliveryId);
    }

    if (this.workflowAdapter) {
      const handled = await this.workflowAdapter.resumeExternalWebhook({
        taskId,
        payload,
      });
      if (handled) return;
    }

    throw new Error(`Job not found for webhook task ${taskId}`);
  }
}
