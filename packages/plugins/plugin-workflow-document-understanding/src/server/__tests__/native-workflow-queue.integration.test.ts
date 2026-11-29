// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'crypto';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { EXECUTION_STATUS } from '@nocobase/plugin-workflow';
import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import PluginDocumentUnderstandingServer from '../../../../plugin-document-understanding/src/server/plugin';
import {
  DU_RUNTIME_ACTIONS,
  type DuPrincipal,
} from '../../../../plugin-document-understanding/src/server/services/DuAccessService';
import PluginWorkflowDocumentUnderstandingServer, {
  assertSafeOperationWorkflow,
  assertSafePipelineWorkflow,
  WORKFLOW_OP_KEY,
  WORKFLOW_PIPE_KEY,
} from '../index';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function waitForCondition<T>(
  load: () => Promise<T>,
  ready: (val: T) => boolean,
  label: string,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await load();
    if (ready(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(last)}`);
}

describe('Document Understanding managed native NocoBase Workflow Queue', () => {
  let app: MockServer;
  let adminAgent: ReturnType<MockServer['agent']>;
  let anonAgent: ReturnType<MockServer['agent']>;
  let duPlugin: PluginDocumentUnderstandingServer;
  let wfDuPlugin: PluginWorkflowDocumentUnderstandingServer;
  let apiKey: string;
  let adminUserId = 1;
  let testRoleName = '';
  const mockLlmInvoke = vi.fn();

  beforeAll(async () => {
    app = await getApp({
      acl: false,
      skipSupervisor: true,
      plugins: [
        'workflow-loop',
        'api-keys',
        'error-handler',
        [PluginDocumentUnderstandingServer, { name: 'plugin-document-understanding' }],
        [PluginWorkflowDocumentUnderstandingServer, { name: 'plugin-workflow-document-understanding' }],
      ],
    });

    (app as unknown as Record<string, unknown>).aiManager = {
      resolveModel: vi.fn().mockResolvedValue({ llmService: 'mock-openai', model: 'gpt-4o-mini' }),
      listAllEnabledModels: vi.fn().mockResolvedValue([
        {
          llmService: 'mock-openai',
          llmServiceTitle: 'Mock OpenAI',
          provider: 'openai',
          enabledModels: [{ label: 'gpt-4o-mini', value: 'gpt-4o-mini' }],
        },
      ]),
      getLLMService: vi.fn().mockResolvedValue({
        model: 'gpt-4o-mini',
        provider: {
          invoke: (...args: unknown[]) => mockLlmInvoke(...args),
        },
      }),
    };

    duPlugin = app.pm.get(PluginDocumentUnderstandingServer) as PluginDocumentUnderstandingServer;
    wfDuPlugin = app.pm.get(PluginWorkflowDocumentUnderstandingServer) as PluginWorkflowDocumentUnderstandingServer;

    const adminUser = await app.db.getRepository('users').findOne();
    adminAgent = app.agent();
    anonAgent = app.agent();
    if (adminUser) {
      adminUserId = Number(adminUser.id);
      await adminAgent.login(adminUser);
      const roleName = `du_wf_${crypto.randomUUID().replaceAll('-', '')}`;
      testRoleName = roleName;
      await app.db.getRepository('roles').create({
        values: {
          name: roleName,
          title: roleName,
          snippets: DU_RUNTIME_ACTIONS.map((action) => `pm.document-understanding.runtime.${action}`),
        },
      });
      await app.db.getRepository('rolesUsers').create({
        values: { roleName, userId: adminUser.id },
      });
      await duPlugin.service.access.savePolicy({
        roleName,
        enabled: true,
        tenantId: 'tenant-wf',
        allowedBusinesses: ['*'],
        allowedActions: ['*'],
        allowedPipelineIds: [],
        requestDefaults: {},
        lockedFields: [],
      });
      const created = await adminAgent.resource('apiKeys').create({
        values: { name: 'Native Queue Test Key', role: { name: roleName }, expiresIn: '1d' },
      });
      expect(created.status).toBe(200);
      apiKey = String(created.body.data.token);
    }
  }, 120_000);

  afterAll(async () => {
    await app?.destroy();
  });

  beforeEach(() => {
    mockLlmInvoke.mockReset();
  });

  it('auto-provisions safe managed Operation & Pipeline workflows and blocks external graph mutations', async () => {
    const status = await wfDuPlugin.getStatus();
    expect(status.available).toBe(true);
    expect(status.operationWorkflow?.key).toBe(WORKFLOW_OP_KEY);
    expect(status.pipelineWorkflow?.key).toBe(WORKFLOW_PIPE_KEY);

    const opId = status.operationWorkflow?.id;
    const pipeId = status.pipelineWorkflow?.id;
    expect(opId).toBeDefined();
    expect(pipeId).toBeDefined();
    if (!opId || !pipeId) return;

    expect(await assertSafeOperationWorkflow(app, opId)).toBe(true);
    expect(await assertSafePipelineWorkflow(app, pipeId)).toBe(true);

    // Guard blocks external update/destroy on managed workflows
    const mutateRes = await adminAgent.resource('workflows').update({
      filterByTk: opId,
      values: { title: 'Tampered Title' },
    });
    expect(mutateRes.status).toBe(403);
  });

  it('executes operations on NocoBase Workflow Queue with sanitized execution context and Execution ID linkage', async () => {
    mockLlmInvoke.mockResolvedValue({
      content: JSON.stringify({ invoiceNumber: 'INV-9001', totalAmount: 4200 }),
      usage_metadata: { input_tokens: 40, output_tokens: 15 },
    });

    const art = await duPlugin.service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
      tenantId: 'tenant-wf',
      fileName: 'invoice-secret.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('CONFIDENTIAL_INVOICE_SECRET_BODY_9001'),
      userId: adminUserId,
    });

    const submitRes = await anonAgent
      .post('/api/du/v1/businesses/document-core/actions/extract?sync=true')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        input: { type: 'invoice', secretCustomerToken: 'TOP_SECRET_PROMPT_VALUE' },
        artifacts: [{ artifactId: art.artifactId }],
      });

    expect([200, 202]).toContain(submitRes.status);
    const operationId = String(submitRes.body.operationId);

    const opView = await waitForCondition(
      () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', operationId),
      (op) => op.state === 'SUCCEEDED' && Boolean(op.executionId),
      'operation SUCCEEDED on workflow queue',
    );

    expect(opView.workflowKey).toBe(WORKFLOW_OP_KEY);
    expect(opView.executionId).toBeTruthy();

    // Verify NocoBase `executions` row resolved cleanly AND never leaked raw secrets in context.data!
    const executionRow = await app.db.getRepository('executions').findOne({
      filterByTk: opView.executionId ?? undefined,
    });
    expect(executionRow).toBeTruthy();
    expect(executionRow?.status).toBe(EXECUTION_STATUS.RESOLVED);

    const serializedContext = JSON.stringify(executionRow?.context || {});
    expect(serializedContext).not.toContain('TOP_SECRET_PROMPT_VALUE');
    expect(serializedContext).not.toContain('CONFIDENTIAL_INVOICE_SECRET_BODY_9001');

    // Verify unified `doc_understanding_jobs` mirror has `executionId` and `workflow_queue` timeline milestone
    const jobs = await duPlugin.service.listJobs({ operationId });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe('completed');
    expect(jobs[0].executionId).toBe(opView.executionId);
    expect(jobs[0].timeline?.some((ev) => ev.stage === 'workflow_queue')).toBe(true);
  });

  it('pauses on du_op_hitl for WAITING_INPUT and resumes via workflow.resume(job) to SUCCEEDED', async () => {
    mockLlmInvoke.mockResolvedValue({
      content: JSON.stringify({ summary: 'Credit Approval Memo for Acme Corp', riskLevel: 'medium', findings: [] }),
      usage_metadata: { input_tokens: 25, output_tokens: 12 },
    });

    const memoArt = await duPlugin.service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
      tenantId: 'tenant-wf',
      fileName: 'credit-memo.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Credit Approval Memo: Facility $250,000 for Borrower Acme Corp.'),
      userId: adminUserId,
    });

    const subRes = await anonAgent
      .post('/api/du/v1/businesses/example-review/actions/review')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        input: { documentTitle: 'Credit Approval Memo', amount: 250000, requireApproval: true },
        artifacts: [{ artifactId: memoArt.artifactId }],
      });
    expect(subRes.status).toBe(202);
    const operationId = String(subRes.body.operationId);

    const waitingOp = await waitForCondition(
      () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', operationId),
      (op) => op.state === 'WAITING_INPUT',
      'HITL WAITING_INPUT state',
    );
    expect(waitingOp.waitState?.waitId).toBeTruthy();
    expect(waitingOp.executionId).toBeTruthy();

    // While waiting for human review, the NocoBase workflow execution stays STARTED (0) with 1 PENDING hitl job
    const execDuringWait = await app.db.getRepository('executions').findOne({
      filterByTk: waitingOp.executionId ?? undefined,
    });
    expect(execDuringWait?.status).toBe(EXECUTION_STATUS.STARTED);

    const resumeRes = await anonAgent
      .post(`/api/du/v1/operations/${operationId}/resume`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        waitId: waitingOp.waitState?.waitId,
        expectedStateVersion: waitingOp.stateVersion,
        input: { approved: true, note: 'Approved by Risk Officer' },
      });
    expect(resumeRes.status).toBe(202);

    const finalOp = await waitForCondition(
      () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', operationId),
      (op) => op.state === 'SUCCEEDED',
      'resumed HITL operation SUCCEEDED',
    );
    expect(finalOp.outputPayload?.approved).toBe(true);

    const execAfterResume = await waitForCondition(
      () => app.db.getRepository('executions').findOne({ filterByTk: waitingOp.executionId ?? undefined }),
      (ex) => ex?.status === EXECUTION_STATUS.RESOLVED,
      'workflow execution RESOLVED after HITL resume',
    );
    expect(execAfterResume?.status).toBe(EXECUTION_STATUS.RESOLVED);
  });

  it('orchestrates multi-step pipelines through @nocobase/plugin-workflow-loop including webhook resume', async () => {
    // Create a 2-step pipeline: Step 1 (canonical builtin parse) -> Step 2 (external webhook step)
    const parseEp = await duPlugin.service.createEndpoint({
      name: 'wf-loop-step1-parse',
      subpath: '/api/v1/businesses/document-core/actions/ingest',
      method: 'POST',
      fileInputMode: 'multipart',
      maxFiles: 5,
      executionMode: 'sync',
      protocolMode: 'builtin_du',
      businessId: 'document-core',
      actionName: 'ingest',
      discriminatorField: 'mode',
      discriminatorValue: 'parse',
      enabled: true,
    });

    const webhookEp = await duPlugin.service.createEndpoint({
      name: 'wf-loop-step2-webhook',
      subpath: '/custom/enrich',
      method: 'POST',
      fileInputMode: 'none',
      maxFiles: 0,
      executionMode: 'webhook',
      protocolMode: 'legacy_rest',
      pollTaskIdField: 'task_id',
      enabled: true,
    });

    vi.spyOn(duPlugin.service.apiClient, 'call').mockResolvedValueOnce({
      status: 202,
      data: { task_id: 'ext_wh_777' },
      headers: {},
    });

    const art = await duPlugin.service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
      tenantId: 'tenant-wf',
      fileName: 'contract.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Clause 1: Payment within 30 days.'),
      userId: adminUserId,
    });

    const pipeline = await duPlugin.service.createPipeline({
      name: 'wf-native-multi-step-pipeline',
      enabled: true,
      outputMapping: {
        parsedMarkdown: '$step[parsed].markdown',
        enrichedScore: '$step[enriched].riskScore',
      },
      steps: [
        {
          stepOrder: 1,
          name: 'Parse Document',
          endpointId: parseEp.id,
          outputAlias: 'parsed',
          inputMapping: {},
          onError: 'fail',
          retryCount: 0,
        } as never,
        {
          stepOrder: 2,
          name: 'External Webhook Enrich',
          endpointId: webhookEp.id,
          outputAlias: 'enriched',
          inputMapping: { text: '$step[parsed].markdown' },
          onError: 'fail',
          retryCount: 0,
        } as never,
      ],
    });

    const pipePrincipal: DuPrincipal = {
      kind: 'nocobase_user',
      userId: adminUserId,
      roleName: testRoleName,
      enabled: true,
      tenantId: 'tenant-wf',
      allowedBusinesses: ['*'],
      allowedActions: ['*'],
      allowedPipelineIds: [pipeline.id],
      requestDefaults: {},
      lockedFields: [],
      runtimeActions: [...DU_RUNTIME_ACTIONS],
    };

    const { jobId } = await duPlugin.service.executePipeline(
      pipeline.id,
      {
        artifactIds: [art.artifactId],
      },
      [],
      adminUserId,
      { principal: pipePrincipal },
    );

    // Wait until Step 1 completes and Step 2 enters webhook wait ('polling' with externalTaskIds['2'] = 'ext_wh_777')
    const waitingWebhookJob = await waitForCondition(
      () => duPlugin.service.getJobStatus(jobId),
      (j) => j.status === 'polling' && j.externalTaskIds?.['2'] === 'ext_wh_777',
      'pipeline step 2 waiting on webhook ext_wh_777',
    );
    expect(waitingWebhookJob.executionId).toBeTruthy();

    // Deliver external webhook callback -> resumes pending du_pipe_step job and runs du_pipe_finalize!
    await duPlugin.service.handleWebhook({
      task_id: 'ext_wh_777',
      result: { riskScore: 98, verified: true },
    });

    const completedJob = await waitForCondition(
      () => duPlugin.service.getJobStatus(jobId),
      (j) => j.status === 'completed',
      'multi-step pipeline completed after webhook resume',
    );

    expect(isRecord(completedJob.finalResult)).toBe(true);
    if (isRecord(completedJob.finalResult)) {
      expect(String(completedJob.finalResult.parsedMarkdown)).toContain('Payment within 30 days');
      expect(completedJob.finalResult.enrichedScore).toBe(98);
    }

    const pipeExec = await waitForCondition(
      () => app.db.getRepository('executions').findOne({ filterByTk: completedJob.executionId ?? undefined }),
      (ex) => ex?.status === EXECUTION_STATUS.RESOLVED,
      'pipeline workflow execution RESOLVED',
    );
    expect(pipeExec?.status).toBe(EXECUTION_STATUS.RESOLVED);
  });

  it('aborts in-flight NocoBase Workflow execution immediately when cancelOperation is called', async () => {
    let releaseLlm: (() => void) | undefined;
    mockLlmInvoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseLlm = () => resolve({ content: '{"late":true}' });
        }),
    );

    const art = await duPlugin.service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
      tenantId: 'tenant-wf',
      fileName: 'slow.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Long running document'),
      userId: adminUserId,
    });

    const subRes = await anonAgent
      .post('/api/du/v1/businesses/document-core/actions/extract')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        input: { type: 'invoice' },
        artifacts: [{ artifactId: art.artifactId }],
      });
    expect(subRes.status).toBe(202);
    const operationId = String(subRes.body.operationId);

    const runningOp = await waitForCondition(
      () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', operationId),
      (op) => op.state === 'RUNNING' && Boolean(op.executionId),
      'operation claimed and RUNNING',
    );

    const cancelRes = await anonAgent
      .post(`/api/du/v1/operations/${operationId}/cancel`)
      .set('Authorization', `Bearer ${apiKey}`);
    expect(cancelRes.status).toBe(202);

    const cancelledExec = await waitForCondition(
      () => app.db.getRepository('executions').findOne({ filterByTk: runningOp.executionId ?? undefined }),
      (ex) => ex?.status === EXECUTION_STATUS.ABORTED || ex?.status === EXECUTION_STATUS.CANCELED,
      'workflow execution ABORTED/CANCELED',
    );
    expect([EXECUTION_STATUS.ABORTED, EXECUTION_STATUS.CANCELED]).toContain(cancelledExec?.status);
    expect(cancelledExec?.reason).toBe('manual_cancel');
    releaseLlm?.();
  });
});
