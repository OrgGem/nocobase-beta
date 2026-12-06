// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'crypto';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { EXECUTION_STATUS, JOB_STATUS, type WorkflowModel } from '@nocobase/plugin-workflow';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import PluginDocumentUnderstandingServer from '../../../../plugin-document-understanding/src/server/plugin';
import {
  DocumentUnderstandingWorkflowInstruction,
  reconcileUserWorkflowNodes,
} from '../../../../plugin-document-understanding/src/server/workflow/DocumentUnderstandingInstruction';
import {
  DU_RUNTIME_ACTIONS,
  type DuPrincipal,
} from '../../../../plugin-document-understanding/src/server/services/DuAccessService';
import PluginWorkflowDocumentUnderstandingServer, {
  assertSafeOperationWorkflow,
  assertSafePipelineWorkflow,
  DU_HITL_TASK_TYPE,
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
    expect(status.typeWorkflows).toHaveLength(11);
    expect(status.typeWorkflows?.every((item) => item.enabled && item.safe)).toBe(true);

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

    expect(opView.workflowType).toBe('extract');
    expect(opView.workflowKey).toBe('workflow-du-type-extract');
    expect(opView.pipelineId).toBeGreaterThan(0);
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

  it('exposes HITL approvals in Task Center (du-hitl), updates counters, and resumes via Task Center or Gateway API', async () => {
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

    // Verify NocoBase Task Center (`userWorkflowTasks` & `workflowDocumentUnderstanding:tasks`) shows the pending approval!
    const taskCounterRow = await app.db.getRepository('userWorkflowTasks').findOne({
      filter: { userId: adminUserId, type: DU_HITL_TASK_TYPE },
    });
    expect(taskCounterRow?.get('stats')).toMatchObject({ pending: 1 });

    const pendingListRes = await adminAgent.resource('workflowDocumentUnderstanding').tasks({
      values: {},
    });
    expect(pendingListRes.status).toBe(200);
    const pendingTasks = pendingListRes.body.data as Array<Record<string, unknown>>;
    const myTask = pendingTasks.find((t) => t.operationId === operationId);
    expect(myTask).toBeTruthy();
    expect(myTask?.pending).toBe(true);

    const taskDetailRes = await adminAgent.resource('workflowDocumentUnderstanding').task({
      filterByTk: myTask?.id as number,
    });
    expect(taskDetailRes.status).toBe(200);
    expect(taskDetailRes.body.data.waitId).toBe(waitingOp.waitState?.waitId);
    expect(taskDetailRes.body.data.previewData).toBeTruthy();

    // Explicit unprivileged role selection must be rejected with 403 rather than escalating to another assigned role
    const restrictedAgent = app.agent();
    await restrictedAgent.login((await app.db.getRepository('users').findOne({ filterByTk: adminUserId })) as never);
    restrictedAgent.set('X-DU-Role', 'root');
    const forbiddenRoleRes = await restrictedAgent.resource('workflowDocumentUnderstanding').submitTask({
      filterByTk: myTask?.id as number,
      values: {
        waitId: waitingOp.waitState?.waitId,
        expectedStateVersion: waitingOp.stateVersion,
        input: { approved: true, comment: 'Blocked cross-role fallback' },
      },
    });
    expect(forbiddenRoleRes.status).toBe(403);

    // Submit decision directly from NocoBase Task Center action!
    const submitTaskRes = await adminAgent.resource('workflowDocumentUnderstanding').submitTask({
      filterByTk: myTask?.id as number,
      values: {
        waitId: waitingOp.waitState?.waitId,
        expectedStateVersion: waitingOp.stateVersion,
        input: { approved: true, comment: 'Approved via Task Center' },
      },
    });
    expect(submitTaskRes.status).toBe(202);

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

    // Task Center pending counter drops to 0 and completed list records the decision.
    const updatedCounterRow = await app.db.getRepository('userWorkflowTasks').findOne({
      filter: { userId: adminUserId, type: DU_HITL_TASK_TYPE },
    });
    expect(updatedCounterRow?.get('stats')).toMatchObject({ pending: 0 });

    const completedListRes = await adminAgent.resource('workflowDocumentUnderstanding').tasks({
      status: 'completed',
    });
    expect(completedListRes.status).toBe(200);
    const settledTask = (completedListRes.body.data as Array<Record<string, unknown>>).find(
      (t) => t.operationId === operationId,
    );
    expect(settledTask?.pending).toBe(false);
    expect(settledTask?.decision).toBe('approve');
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

  it('links async user workflow document-understanding nodes durably and resumes via event or reconciler without RAM polling', async () => {
    const sampleDir = resolve(process.cwd(), 'storage', 'uploads', 'du-async-user-wf-test');
    const sampleFile = resolve(sampleDir, 'approval-doc.txt');
    mkdirSync(sampleDir, { recursive: true });
    writeFileSync(sampleFile, 'Board Resolution #88: Approve working capital line of $500,000.');

    try {
      mockLlmInvoke.mockResolvedValue({
        content: JSON.stringify({ status: 'PASS', summary: 'Valid resolution', issues: [] }),
        usage_metadata: { input_tokens: 30, output_tokens: 14 },
      });

      const workflowPlugin = app.pm.get('workflow') as {
        trigger: (wf: WorkflowModel, ctx: Record<string, unknown>) => Promise<unknown>;
      };

      const userFlow = (await app.db.getRepository('workflows').create({
        values: {
          title: 'Async User Document Understanding Flow',
          type: 'collection',
          sync: false,
          enabled: true,
          config: { collection: 'users', mode: 1, condition: { id: { $eq: -999999 } } },
        },
      })) as WorkflowModel;

      const duNode = await userFlow.createNode({
        key: 'user_du_step',
        type: 'document-understanding',
        title: 'Run DU Review with HITL',
        config: {
          mode: 'business_action',
          businessId: 'example-review',
          action: 'review',
          files: 'uploads/du-async-user-wf-test/approval-doc.txt',
          inputJson: { requireApproval: true },
          ignoreFail: false,
        },
      });

      await duPlugin.service.updateConfig({
        workflowActors: [
          {
            workflowKey: String(userFlow.get('key')),
            userId: adminUserId,
            roleName: testRoleName,
          },
        ],
      });

      await workflowPlugin.trigger(userFlow, { data: { id: adminUserId } });

      // Wait until the user workflow creates a durable `user_workflow_node` checkpoint bound to a child operationId
      const waitingNodeCp = await waitForCondition(
        async () => {
          const rows = await app.db.getRepository('doc_understanding_checkpoints').find({
            filter: { scopeType: 'user_workflow_node', status: 'waiting' },
            sort: ['-id'],
          });
          return rows[0]?.toJSON() as
            | {
                id: number;
                jobId: string;
                executionId: string;
                payload?: { operationId?: string };
              }
            | undefined;
        },
        (cp) => Boolean(cp?.payload?.operationId),
        'durable user_workflow_node checkpoint in waiting state',
      );
      const childOpId = String(waitingNodeCp?.payload?.operationId);

      // Verify the user workflow `jobs` row stores the linked `operationId` while staying PENDING
      const pendingUserJob = await app.db.getRepository('jobs').findOne({
        filterByTk: waitingNodeCp?.jobId,
      });
      expect(pendingUserJob?.get('status')).toBe(JOB_STATUS.PENDING);
      expect(pendingUserJob?.get('result')).toMatchObject({
        stage: 'waiting_operation',
        operationId: childOpId,
      });

      // Wait for child operation to reach WAITING_INPUT, then approve it via Task Center
      const childWaitingOp = await waitForCondition(
        () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', childOpId),
        (op) => op.state === 'WAITING_INPUT',
        'child operation WAITING_INPUT',
      );

      const tasksRes = await adminAgent.resource('workflowDocumentUnderstanding').tasks({});
      const childTask = (tasksRes.body.data as Array<Record<string, unknown>>).find((t) => t.operationId === childOpId);
      expect(childTask).toBeTruthy();

      const approveRes = await adminAgent.resource('workflowDocumentUnderstanding').submitTask({
        filterByTk: childTask?.id as number,
        values: {
          waitId: childWaitingOp.waitState?.waitId,
          expectedStateVersion: childWaitingOp.stateVersion,
          input: { approved: true, comment: 'Looks good' },
        },
      });
      expect(approveRes.status).toBe(202);

      // Event hook automatically settles and resumes the outer user workflow execution to RESOLVED!
      const resolvedUserExec = await waitForCondition(
        () => app.db.getRepository('executions').findOne({ filterByTk: waitingNodeCp?.executionId }),
        (ex) => ex?.status === EXECUTION_STATUS.RESOLVED,
        'outer user workflow execution RESOLVED via event completion hook',
      );
      expect(resolvedUserExec?.status).toBe(EXECUTION_STATUS.RESOLVED);

      const settledUserJob = await app.db.getRepository('jobs').findOne({
        filterByTk: waitingNodeCp?.jobId,
      });
      expect(settledUserJob?.get('status')).toBe(JOB_STATUS.RESOLVED);
      expect(settledUserJob?.get('result')).toMatchObject({
        operationId: childOpId,
        state: 'SUCCEEDED',
      });

      // Simulate a server crash where `user_workflow_node` stayed `waiting` with a PENDING job after child SUCCEEDED
      const crashExec = await app.db.getRepository('executions').create({
        values: {
          workflowId: userFlow.id,
          key: userFlow.get('key'),
          status: EXECUTION_STATUS.STARTED,
          context: { data: {} },
        },
      });
      const crashJobId = Date.now() * 10 + 1;
      const crashJob = await app.db.getRepository('jobs').create({
        values: {
          id: crashJobId,
          executionId: crashExec.get('id'),
          nodeId: duNode.id,
          nodeKey: duNode.key,
          status: JOB_STATUS.PENDING,
          result: { stage: 'waiting_operation', operationId: childOpId },
        },
      });
      await app.db.getRepository('doc_understanding_checkpoints').create({
        values: {
          scopeType: 'user_workflow_node',
          scopeId: String(crashJob.get('id')),
          stepKey: 'node',
          executionId: String(crashExec.get('id')),
          jobId: String(crashJob.get('id')),
          status: 'waiting',
          payload: {
            workflowId: userFlow.id,
            nodeId: duNode.id,
            config: duNode.config,
            ignoreFail: false,
            targetKind: 'operation',
            operationId: childOpId,
            tenantId: 'tenant-wf',
          },
        },
      });

      await reconcileUserWorkflowNodes(app, duPlugin.service);

      const recoveredUserExec = await waitForCondition(
        () => app.db.getRepository('executions').findOne({ filterByTk: crashExec.get('id') }),
        (ex) => ex?.status === EXECUTION_STATUS.RESOLVED,
        'crashed user workflow execution recovered by reconciler',
      );
      expect(recoveredUserExec?.status).toBe(EXECUTION_STATUS.RESOLVED);

      // Verify `ignoreFail: true` never overwrites JOB_STATUS.ABORTED in `resume()`
      const instruction = new DocumentUnderstandingWorkflowInstruction({ app } as never);
      const abortedJobMock = {
        status: JOB_STATUS.ABORTED,
        set: vi.fn(),
      };
      await instruction.resume({ config: { ignoreFail: true } } as never, abortedJobMock as never);
      expect(abortedJobMock.set).not.toHaveBeenCalled();
    } finally {
      rmSync(sampleDir, { recursive: true, force: true });
    }
  });

  it('recovers crashed in-flight managed operation steps with expired leases via reconciler', async () => {
    mockLlmInvoke.mockResolvedValue({
      content: JSON.stringify({ invoiceNumber: 'INV-RECOVERED-1', total: 990 }),
      usage_metadata: { input_tokens: 20, output_tokens: 10 },
    });

    const art = await duPlugin.service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
      tenantId: 'tenant-wf',
      fileName: 'crash-recovery.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Invoice INV-RECOVERED-1 Total $990'),
      userId: adminUserId,
    });

    const status = await wfDuPlugin.getStatus();
    const opWfId = String(status.operationWorkflow?.id);
    const opNodes = await app.db.getRepository('flow_nodes').find({
      filter: { workflowId: opWfId },
    });
    const prepareNode = opNodes.find((n) => n.get('key') === 'du_op_prepare');
    const executeNode = opNodes.find((n) => n.get('key') === 'du_op_execute');
    expect(prepareNode && executeNode).toBeTruthy();

    const crashedOpId = `op-crash-${crypto.randomUUID()}`;
    await app.db.getRepository('doc_understanding_checkpoints').create({
      values: {
        scopeType: 'operation',
        scopeId: crashedOpId,
        stepKey: 'input',
        status: 'completed',
        payload: {
          input: { type: 'invoice' },
          artifacts: [{ artifactId: art.artifactId, role: 'input' }],
          _source: 'public_api',
        },
      },
    });

    // Insert already-RUNNING operation with non-null executionId so CollectionTrigger ignores or sees it owned
    const fakeExec = await app.db.getRepository('executions').create({
      values: {
        workflowId: opWfId,
        key: WORKFLOW_OP_KEY,
        status: EXECUTION_STATUS.STARTED,
        context: {
          data: {
            operationId: crashedOpId,
            workflowKey: WORKFLOW_OP_KEY,
            workflowRevisionId: opWfId,
          },
        },
      },
    });
    const execIdStr = String(fakeExec.get('id'));

    await app.db.getRepository('doc_understanding_operations').create({
      values: {
        operationId: crashedOpId,
        tenantId: 'tenant-wf',
        roleName: testRoleName,
        authType: 'nocobase_api_key',
        businessId: 'document-core',
        businessVersion: '2.0.0',
        action: 'extract',
        variant: 'invoice',
        state: 'RUNNING',
        stateVersion: 2,
        workflowKey: WORKFLOW_OP_KEY,
        workflowRevisionId: opWfId,
        executionId: execIdStr,
        documentInputPlan: {
          kind: 'documentInputPlan',
          schemaVersion: 1,
          items: [
            {
              artifactId: art.artifactId,
              fileName: art.fileName,
              mimeType: art.mimeType,
              selection: { kind: 'all' },
            },
          ],
        },
      },
    });

    const prepJobId = Date.now() * 10 + 2;
    const crashedExecJobId = Date.now() * 10 + 3;
    const prepJob = await app.db.getRepository('jobs').create({
      values: {
        id: prepJobId,
        executionId: fakeExec.get('id'),
        nodeId: prepareNode?.get('id'),
        nodeKey: 'du_op_prepare',
        status: JOB_STATUS.RESOLVED,
        result: { operationId: crashedOpId, executionId: execIdStr, stage: 'prepared' },
      },
    });
    const crashedExecJob = await app.db.getRepository('jobs').create({
      values: {
        id: crashedExecJobId,
        executionId: fakeExec.get('id'),
        nodeId: executeNode?.get('id'),
        nodeKey: 'du_op_execute',
        upstreamId: prepJob.get('id'),
        status: JOB_STATUS.PENDING,
        result: { operationId: crashedOpId, stage: 'executing' },
      },
    });

    await app.db.getRepository('doc_understanding_checkpoints').create({
      values: {
        scopeType: 'operation',
        scopeId: crashedOpId,
        stepKey: 'execute',
        executionId: execIdStr,
        jobId: String(crashedExecJob.get('id')),
        status: 'running',
        ownerToken: 'dead-process-token',
        leaseExpiresAt: new Date(Date.now() - 120_000),
      },
    });

    await (wfDuPlugin as unknown as { reconcile(): Promise<void> }).reconcile();

    const recoveredOp = await waitForCondition(
      () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', crashedOpId),
      (op) => op.state === 'SUCCEEDED',
      'crashed RUNNING operation recovered to SUCCEEDED by reconciler',
    );
    expect(recoveredOp.outputPayload?.data).toMatchObject({ invoiceNumber: 'INV-RECOVERED-1' });

    const recoveredWfExec = await waitForCondition(
      () => app.db.getRepository('executions').findOne({ filterByTk: fakeExec.get('id') }),
      (ex) => ex?.status === EXECUTION_STATUS.RESOLVED,
      'crashed managed workflow execution RESOLVED',
    );
    expect(recoveredWfExec?.status).toBe(EXECUTION_STATUS.RESOLVED);
  });

  it('routes Endpoint submissions through configured Pipeline and blocks disabled Pipelines with 503', async () => {
    const pipelines = await duPlugin.service.listPipelines();
    const sentimentPipeline = pipelines.find((p) => p.name === 'Analyze Sentiment');
    expect(sentimentPipeline).toBeTruthy();
    if (!sentimentPipeline) return;

    await duPlugin.service.updatePipeline(sentimentPipeline.id, { enabled: false });
    try {
      const blockedRes = await anonAgent
        .post('/api/du/v1/businesses/document-core/actions/analyze')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ input: { task: 'sentiment', text: 'Great quarterly performance!' } });
      expect(blockedRes.status).toBe(503);
      expect(blockedRes.body.code).toBe('PIPELINE_DISABLED');
    } finally {
      await duPlugin.service.updatePipeline(sentimentPipeline.id, {
        enabled: true,
        outputMapping: {
          ...(sentimentPipeline.outputMapping || {}),
          routedViaPipeline: 'Analyze Sentiment',
        },
      });
    }

    mockLlmInvoke.mockResolvedValue({
      content: JSON.stringify({ sentiment: 'positive', confidence: 0.95, keyPhrases: ['quarterly performance'] }),
      usage_metadata: { input_tokens: 18, output_tokens: 12 },
    });

    const okRes = await anonAgent
      .post('/api/du/v1/businesses/document-core/actions/analyze?sync=true')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ input: { task: 'sentiment', text: 'Great quarterly performance!' } });
    expect([200, 202]).toContain(okRes.status);

    const opRecord = await waitForCondition(
      () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', String(okRes.body.operationId)),
      (op) => op.state === 'SUCCEEDED',
      'analyze sentiment operation SUCCEEDED via pipeline',
    );
    expect(opRecord.pipelineId).toBe(sentimentPipeline.id);
    expect(opRecord.workflowType).toBe('analyze');
    expect(opRecord.workflowKey).toBe('workflow-du-type-analyze');
    expect(opRecord.outputPayload?.routedViaPipeline).toBe('Analyze Sentiment');
  });

  it('enforces per-type maxConcurrency by queueing excess runs in QUEUED and draining automatically on completion', async () => {
    await duPlugin.service.updateConfig({
      workflowTypeLimits: {
        generate: { maxConcurrency: 1, maxWorkflows: 3 },
      },
    });

    let releaseFirstCall!: () => void;
    let markFirstCallStarted!: () => void;
    const firstCallStarted = new Promise<void>((resolve) => {
      markFirstCallStarted = resolve;
    });
    let callCount = 0;
    mockLlmInvoke.mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        markFirstCallStarted();
        await new Promise<void>((resolve) => {
          releaseFirstCall = resolve;
        });
      }
      return {
        content: JSON.stringify({ summary: `Summary #${callCount}`, keyPoints: [] }),
        usage_metadata: { input_tokens: 10, output_tokens: 10 },
      };
    });

    try {
      const sub1 = await anonAgent
        .post('/api/du/v1/businesses/document-core/actions/generate')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ input: { task: 'summary', text: 'Quarterly revenue grew 28% YoY across ASEAN markets.' } });
      expect(sub1.status).toBe(202);
      const op1Id = String(sub1.body.operationId);

      await firstCallStarted;

      const sub2 = await anonAgent
        .post('/api/du/v1/businesses/document-core/actions/generate')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ input: { task: 'summary', text: 'Operating margin improved by 320 bps in Q4.' } });
      expect(sub2.status).toBe(202);
      expect(sub2.body.state).toBe('QUEUED');
      const op2Id = String(sub2.body.operationId);

      const op2WhileBlocked = await duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', op2Id);
      expect(op2WhileBlocked.state).toBe('QUEUED');
      expect(op2WhileBlocked.executionId).toBeFalsy();

      const mirrorJobsBefore = await duPlugin.service.listJobs({ operationId: op2Id });
      expect(mirrorJobsBefore[0]?.status).toBe('queued');

      releaseFirstCall();

      const [settled1, settled2] = await Promise.all([
        waitForCondition(
          () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', op1Id),
          (op) => op.state === 'SUCCEEDED',
          'op1 SUCCEEDED',
        ),
        waitForCondition(
          () => duPlugin.service.orchestrator.getOperationRecordOrThrow('tenant-wf', op2Id),
          (op) => op.state === 'SUCCEEDED',
          'queued op2 drained and SUCCEEDED',
        ),
      ]);

      expect(settled1.workflowKey).toBe('workflow-du-type-generate');
      expect(settled2.workflowKey).toBe('workflow-du-type-generate');
      expect(settled2.executionId).toBeTruthy();
      expect(settled2.executionId).not.toBe(settled1.executionId);
    } finally {
      await duPlugin.service.updateConfig({
        workflowTypeLimits: {},
      });
    }
  });

  it('enforces per-type maxWorkflows limit when provisioning dedicated pipeline workflows', async () => {
    await duPlugin.service.updateConfig({
      workflowTypeLimits: {
        transform: { maxConcurrency: 4, maxWorkflows: 2 },
      },
    });

    try {
      // `workflow-du-type-transform` already counts as 1; creating a 2nd dedicated workflow succeeds.
      const created = await duPlugin.service.provisionPipelineWorkflow({
        workflowType: 'transform',
        title: 'Priority Translate Queue',
      });
      expect(created.workflowKey).toContain('workflow-du-transform-priority-translate-queue');

      // Attempting a 3rd workflow for `transform` exceeds `maxWorkflows: 2` and fails with 409.
      await expect(
        duPlugin.service.provisionPipelineWorkflow({
          workflowType: 'transform',
          title: 'Overflow Translate Queue',
        }),
      ).rejects.toThrow(/Maximum workflows \(2\) reached for type "transform"/);
    } finally {
      await duPlugin.service.updateConfig({
        workflowTypeLimits: {},
      });
    }
  });
});
