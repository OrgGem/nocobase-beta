// SPDX-License-Identifier: Apache-2.0
import { createMockServer, type MockServer } from '@nocobase/test';
import PluginDocumentUnderstandingServer from '../plugin';
import { FlowDefinitionService, flowHash, validateFlow } from '../services/FlowDefinitionService';
import type { DuPrincipal } from '../services/DuAccessService';
import type { PipelineDef } from '../types';

describe('DU workspace contracts', () => {
  let app: MockServer;
  let plugin: PluginDocumentUnderstandingServer;
  let agent: ReturnType<MockServer['agent']>;
  let definitions: FlowDefinitionService;
  let pipeline: PipelineDef;
  const principal: DuPrincipal = {
    userId: 1,
    roleName: 'admin',
    tenantId: 'workspace-a',
    kind: 'nocobase_user',
    enabled: true,
    allowedBusinesses: ['*'],
    allowedActions: ['*'],
    allowedPipelineIds: [],
    requestDefaults: {},
    lockedFields: [],
    runtimeActions: ['read', 'executePipeline', 'upload', 'download', 'resume'],
  };

  beforeAll(async () => {
    app = await createMockServer({
      plugins: [
        'field-sort',
        'system-settings',
        'users',
        'auth',
        'acl',
        'data-source-manager',
        'data-source-main',
        'error-handler',
      ],
      acl: false,
    });
    plugin = new PluginDocumentUnderstandingServer(app, { name: 'plugin-document-understanding' });
    await plugin.beforeLoad();
    await plugin.load();
    await app.db.sync();
    const user = await app.db.getRepository('users').findOne();
    agent = app.agent();
    await agent.login(user);
    await plugin.service.ensureInitialized();
    definitions = new FlowDefinitionService(app.db);
    const endpoint = await plugin.service.createEndpoint({
      name: 'workspace-extract',
      enabled: true,
      method: 'POST',
      subpath: '/extract',
      fileInputMode: 'none',
      executionMode: 'sync',
      customHeaders: { Authorization: 'private-test-value' },
    });
    pipeline = await plugin.service.createPipeline({
      name: 'Workspace sample',
      enabled: false,
      steps: [
        {
          name: 'Extract',
          stepOrder: 1,
          endpointId: endpoint.id,
          outputAlias: 'extract',
          onError: 'fail',
          retryCount: 0,
        },
      ] as PipelineDef['steps'],
    });
    principal.allowedPipelineIds = [pipeline.id];
    vi.spyOn(plugin.service.access, 'fromContext').mockResolvedValue(principal);
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await plugin.beforeStop();
    await app.destroy();
  });

  it('saves incomplete drafts, detects stale writes and freezes immutable credential-free revisions', async () => {
    const original = await definitions.getDraft(pipeline.id);
    const saved = await definitions.saveDraft(pipeline.id, 0, { ...original.definition, name: 'Version one' });
    expect(saved.version).toBe(1);
    const list = await agent.resource('docUnderstanding').listPipelines();
    expect(list.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: pipeline.id, draftName: 'Version one', draftVersion: 1 })]),
    );
    await expect(definitions.saveDraft(pipeline.id, 0, original.definition)).rejects.toMatchObject({ status: 409 });
    const revision = await definitions.freezeDraft(pipeline.id, 1);
    expect(JSON.stringify(revision)).not.toContain('private-test-value');
    expect(revision.definition.name).toBe('Version one');
    await definitions.saveDraft(pipeline.id, 1, { ...saved.definition, name: 'Version two' });
    expect((await definitions.revision(revision.id)).definition.name).toBe('Version one');
    await expect(definitions.freezeDraft(pipeline.id, 1)).rejects.toMatchObject({ status: 409 });
  });

  it('only activates a successful test of the current draft and leaves its snapshot immutable', async () => {
    const draft = await definitions.getDraft(pipeline.id);
    const revision = await definitions.freezeDraft(pipeline.id, draft.version);
    const job = await app.db.getRepository('doc_understanding_jobs').create({
      values: {
        pipelineId: pipeline.id,
        tenantId: principal.tenantId,
        flowRevisionId: revision.id,
        runMode: 'test',
        status: 'running',
      },
    });
    await expect(definitions.activate(pipeline.id, draft.version, null, Number(job.id))).rejects.toMatchObject({
      status: 422,
    });
    await job.update({ status: 'completed' });
    await definitions.activate(pipeline.id, draft.version, null, Number(job.id));
    expect((await definitions.getPipeline(pipeline.id)).activeRevisionId).toBe(revision.id);
    await expect(definitions.activate(pipeline.id, draft.version, null, Number(job.id))).rejects.toMatchObject({
      status: 409,
    });
    await expect(plugin.service.updatePipeline(pipeline.id, { name: 'Live mutation' })).rejects.toMatchObject({
      status: 409,
    });
  });

  it('uses admitted pipeline configuration for later steps even after the live definition changes', async () => {
    const definition = (await definitions.getDraft(pipeline.id)).definition;
    const cp = await app.db.getRepository('doc_understanding_checkpoints').create({
      values: {
        scopeType: 'pipeline_input',
        scopeId: 'snapshot-test',
        stepKey: 'input',
        status: 'completed',
        payload: { definition },
      },
    });
    await app.db
      .getRepository('doc_understanding_pipelines')
      .update({ filterByTk: pipeline.id, values: { name: 'Changed live row' } });
    const result = await plugin.service.pipelineExecutor.getJobDefinition({
      pipelineId: pipeline.id,
      correlationId: 'snapshot-test',
    } as never);
    expect(result.name).toBe(definition.name);
    expect(result.name).not.toBe('Changed live row');
    await cp.destroy();
  });

  it('backfills standalone history without publishing failed pipeline children as production requests', async () => {
    const jobs = app.db.getRepository('doc_understanding_jobs');
    const operations = app.db.getRepository('doc_understanding_operations');
    const parent = await jobs.create({
      values: {
        pipelineId: pipeline.id,
        tenantId: principal.tenantId,
        runMode: 'test',
        status: 'failed',
        externalTaskIds: {},
      },
    });
    const childId = 'history-failed-pipeline-child';
    const standaloneId = 'history-standalone';
    for (const operationId of [childId, standaloneId]) {
      await operations.create({
        values: {
          operationId,
          tenantId: principal.tenantId,
          businessId: 'document-core',
          action: 'ingest',
          state: 'FAILED',
          submission: operationId === childId ? { _parentJobId: Number(parent.id) } : {},
        },
      });
    }
    const ledger = plugin.service.orchestrator.historyLedger;
    await ledger.backfillMissingOperations();
    await ledger.backfillMissingOperations();
    expect(await jobs.count({ filter: { operationId: childId } })).toBe(0);
    expect(await jobs.count({ filter: { operationId: standaloneId } })).toBe(1);
    expect((await jobs.findOne({ filterByTk: parent.id })).get('runMode')).toBe('test');
    await jobs.destroy({ filter: { operationId: standaloneId } });
    await jobs.destroy({ filterByTk: parent.id });
    await operations.destroy({ filter: { operationId: { $in: [childId, standaloneId] } } });
  });

  it('paginates more than 50 requests in the database and keeps tenant data and payloads out of summaries', async () => {
    const repo = app.db.getRepository('doc_understanding_jobs');
    for (let i = 0; i < 62; i++)
      await repo.create({
        values: {
          pipelineId: pipeline.id,
          tenantId: principal.tenantId,
          status: 'completed',
          source: 'pipeline',
          startedAt: new Date(),
          input: { privatePayload: 'only-in-detail' },
        },
      });
    await repo.create({ values: { pipelineId: pipeline.id, tenantId: 'workspace-b', status: 'completed' } });
    const response = await agent
      .resource('docUnderstanding')
      .listRequests({ page: 3, pageSize: 25, filter: { runMode: 'production' } });
    expect(response.status).toBe(200);
    expect(response.body.data.count).toBe(62);
    expect(response.body.data.items).toHaveLength(12);
    expect(JSON.stringify(response.body)).not.toContain('only-in-detail');
    expect(response.body.data.items.every((item: { input?: unknown }) => item.input === undefined)).toBe(true);
  });

  it('validates mapping dependencies and hashes semantically identical key order consistently', () => {
    expect(flowHash({ b: 2, a: 1 })).toBe(flowHash({ a: 1, b: 2 }));
    expect(
      validateFlow({
        name: 'Invalid',
        steps: [
          { name: 'A', endpointId: 1, stepOrder: 1, outputAlias: 'a', inputMapping: { text: '$step[later].text' } },
        ],
      } as PipelineDef),
    ).toContain('Mappings must reference an earlier step');
  });

  it('replays concurrent pipeline submissions and rejects reuse for different input', async () => {
    const execute = vi
      .spyOn(plugin.service.pipelineExecutor, 'execute')
      .mockImplementation(async (id, input, files, userId, options) => {
        const row = await app.db.getRepository('doc_understanding_jobs').create({
          values: {
            pipelineId: id,
            tenantId: principal.tenantId,
            status: 'pending',
            submissionKey: options?.submissionKey,
            submissionHash: options?.submissionHash,
          },
        });
        return row.toJSON();
      });
    try {
      const options = { principal, idempotencyKey: 'retry-after-lost-response' };
      const [first, second] = await Promise.all([
        plugin.service.executePipeline(pipeline.id, { amount: 1 }, [], principal.userId, options),
        plugin.service.executePipeline(pipeline.id, { amount: 1 }, [], principal.userId, options),
      ]);
      expect(first.jobId).toBe(second.jobId);
      expect(execute).toHaveBeenCalledTimes(1);
      await expect(
        plugin.service.executePipeline(pipeline.id, { amount: 2 }, [], principal.userId, options),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      execute.mockRestore();
    }
  });

  it('keeps parent input, output and status distinct from its last child operation', async () => {
    const job = await app.db.getRepository('doc_understanding_jobs').create({
      values: {
        pipelineId: pipeline.id,
        tenantId: principal.tenantId,
        status: 'running',
        correlationId: 'parent-detail',
        operationId: 'child-detail',
        finalResult: { total: 0 },
      },
    });
    await app.db.getRepository('doc_understanding_operations').create({
      values: {
        operationId: 'child-detail',
        tenantId: principal.tenantId,
        state: 'SUCCEEDED',
        stateVersion: 4,
        outputPayload: { child: true },
        businessId: 'document-core',
        action: 'ingest',
      },
    });
    const checkpoints = app.db.getRepository('doc_understanding_checkpoints');
    await checkpoints.create({
      values: {
        scopeType: 'pipeline_input',
        scopeId: 'parent-detail',
        stepKey: 'input',
        payload: { input: { parent: true }, submittedInput: { parent: true }, artifactIds: [] },
      },
    });
    await checkpoints.create({
      values: {
        scopeType: 'operation',
        scopeId: 'child-detail',
        stepKey: 'input',
        payload: { input: { child: true }, artifacts: [], _parentJobId: job.id },
      },
    });
    const response = await agent.resource('docUnderstanding').getRequest({ filterByTk: job.id });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      input: { parent: true },
      finalResult: { total: 0 },
      status: 'running',
      requestKind: 'pipeline',
    });
    expect(response.body.data.rawState).toBeUndefined();
  });

  it('rejects activation after the tested definition changes and permits editing unavailable actions', async () => {
    const draft = await definitions.getDraft(pipeline.id);
    const revision = await definitions.freezeDraft(pipeline.id, draft.version);
    const job = await app.db.getRepository('doc_understanding_jobs').create({
      values: {
        pipelineId: pipeline.id,
        tenantId: principal.tenantId,
        flowRevisionId: revision.id,
        runMode: 'test',
        status: 'completed',
      },
    });
    const next = await definitions.saveDraft(pipeline.id, draft.version, {
      ...draft.definition,
      name: 'Different configuration',
    });
    await expect(
      definitions.activate(pipeline.id, next.version, draft.activeRevisionId, Number(job.id)),
    ).rejects.toMatchObject({ status: 422 });
    await app.db.getRepository('doc_understanding_endpoints').update({
      filterByTk: (await definitions.getPipeline(pipeline.id)).steps[0].endpointId,
      values: { enabled: false },
    });
    expect((await definitions.getDraft(pipeline.id)).definition.name).toBe('Different configuration');
    const response = await agent.resource('docUnderstanding').listWorkspaceFlows();
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain('private-test-value');
    expect(response.body.data[0].steps).toEqual([]);
  });
});
