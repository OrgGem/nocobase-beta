// SPDX-License-Identifier: Apache-2.0

import * as crypto from 'crypto';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { getApp } from '@nocobase/plugin-workflow-test';
import type { MockServer } from '@nocobase/test';
import { DU_RUNTIME_ACTIONS } from '../services/DuAccessService';
import { JOB_STATUS } from '@nocobase/plugin-workflow';
import PluginDocumentUnderstandingServer from '../plugin';
import PluginWorkflowDocumentUnderstandingServer from '../../../../plugin-workflow-document-understanding/src/server/plugin';
import { DocumentUnderstandingWorkflowInstruction } from '../workflow/DocumentUnderstandingInstruction';

describe('Document Understanding du-rework Public Gateway & Built-in Business Engine', () => {
  let app: MockServer;
  let adminAgent: ReturnType<MockServer['agent']>;
  let anonAgent: ReturnType<MockServer['agent']>;
  let plugin: PluginDocumentUnderstandingServer;
  const mockLlmInvoke = vi.fn();

  async function issueNativeKey({
    values,
  }: {
    values: { name: string; tenantId?: string; allowedBusinesses?: string[]; allowedActions?: string[] };
  }) {
    const user = await app.db.getRepository('users').findOne();
    const roleName = `du_${crypto.randomUUID().replaceAll('-', '')}`;
    await app.db.getRepository('roles').create({
      values: {
        name: roleName,
        snippets: DU_RUNTIME_ACTIONS.map((action) => `pm.document-understanding.runtime.${action}`),
      },
    });
    await app.db.getRepository('rolesUsers').create({ values: { roleName, userId: user.id } });
    await plugin.service.access.savePolicy({
      roleName,
      enabled: true,
      tenantId: values.tenantId || 'default',
      allowedBusinesses: values.allowedBusinesses || ['*'],
      allowedActions: values.allowedActions || ['*'],
      allowedPipelineIds: [],
      requestDefaults: {},
      lockedFields: [],
    });
    const created = await adminAgent
      .resource('apiKeys')
      .create({ values: { name: values.name, role: { name: roleName }, expiresIn: '1d' } });
    expect(created.status).toBe(200);
    const row = await app.db.getRepository('apiKeys').findOne({ filter: { name: values.name } });
    return { status: 200, body: { data: { token: created.body.data.token as string, id: row.id, roleName } } };
  }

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

    // Attach mock @nocobase/plugin-ai aiManager to verify built-in AI & usage tracking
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

    plugin = app.pm.get(PluginDocumentUnderstandingServer) as PluginDocumentUnderstandingServer;

    const adminUser = await app.db.getRepository('users').findOne();
    adminAgent = app.agent();
    anonAgent = app.agent();
    if (adminUser) {
      await adminAgent.login(adminUser);
    }
  }, 120_000);

  afterAll(async () => {
    await app?.destroy();
  });

  beforeEach(() => {
    mockLlmInvoke.mockReset();
  });

  it('exposes /api/du/v1/health and enforces fail-closed authentication on protected gateway routes', async () => {
    const healthRes = await anonAgent.get('/api/du/v1/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe('ok');
    expect(healthRes.body.businesses).toHaveLength(3);

    const unauthRes = await anonAgent.post('/api/du/v1/uploads').send({
      fileName: 'test.txt',
      sizeBytes: 4,
    });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers['content-type']).toContain('application/problem+json');
    expect(unauthRes.body.code).toBe('UNAUTHENTICATED');
  });

  it('uses native role-bound credentials, enforces business ACL (403), and isolates tenants with 404', async () => {
    const keyARes = await issueNativeKey({
      values: {
        name: 'Tenant A Key',
        tenantId: 'tenant-a',
        allowedBusinesses: ['document-core'],
        allowedActions: ['*'],
      },
    });
    expect(keyARes.status).toBe(200);
    const tenantAKey: string = keyARes.body.data.token;
    expect(tenantAKey.split('.')).toHaveLength(3);

    const keyBRes = await issueNativeKey({
      values: {
        name: 'Tenant B Key',
        tenantId: 'tenant-b',
        allowedBusinesses: ['document-core'],
      },
    });
    const tenantBKey: string = keyBRes.body.data.token;

    // Tenant A cannot call lc-checker (403 PERMISSION_DENIED)
    const deniedBiz = await anonAgent
      .post('/api/du/v1/businesses/lc-checker/actions/lc-checker')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .send({ input: {} });
    expect(deniedBiz.status).toBe(403);
    expect(deniedBiz.body.code).toBe('PERMISSION_DENIED');

    // Tenant A creates an upload; Tenant B probing Tenant A's artifactId gets 404 NOT_FOUND
    const uploadInit = await anonAgent
      .post('/api/du/v1/uploads')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .set('Idempotency-Key', 'idem-upload-tenant-a-1')
      .send({
        fileName: 'secret-a.txt',
        mimeType: 'text/plain',
        sizeBytes: 11,
      });
    expect(uploadInit.status).toBe(201);
    const artifactId: string = uploadInit.body.artifactId;

    // Idempotent replay with same metadata returns 200 replayed: true
    const replayInit = await anonAgent
      .post('/api/du/v1/uploads')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .set('Idempotency-Key', 'idem-upload-tenant-a-1')
      .send({
        fileName: 'secret-a.txt',
        mimeType: 'text/plain',
        sizeBytes: 11,
      });
    expect(replayInit.status).toBe(200);
    expect(replayInit.body.replayed).toBe(true);
    expect(replayInit.body.artifactId).toBe(artifactId);

    // Tenant B attempting to upload or download Tenant A's artifact gets 404
    const crossTenantDownload = await anonAgent
      .get(`/api/du/v1/artifacts/${artifactId}/download`)
      .set('Authorization', `Bearer ${tenantBKey}`);
    expect(crossTenantDownload.status).toBe(404);
    expect(crossTenantDownload.body.code).toBe('NOT_FOUND');

    // Revoking Tenant B key immediately blocks access with 401
    await adminAgent.resource('apiKeys').destroy({ filterByTk: keyBRes.body.data.id });
    const afterRevoke = await anonAgent.get('/api/du/v1/operations').set('Authorization', `Bearer ${tenantBKey}`);
    expect(afterRevoke.status).toBe(401);
  });

  it('executes 2-step upload with SHA-256 check, DI-06 page selection, ingest:split, redact, and diff', async () => {
    const keyRes = await issueNativeKey({
      values: { name: 'Core Client', tenantId: 'tenant-core' },
    });
    const apiKey: string = keyRes.body.data.token;

    const multiPageContent = Buffer.from('Page One Header\fPage Two Contract Body\fPage Three Appendix', 'utf8');
    const sha256 = crypto.createHash('sha256').update(multiPageContent).digest('hex');

    const initRes = await anonAgent
      .post('/api/v1/uploads')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ fileName: 'contract.txt', mimeType: 'text/plain', sizeBytes: multiPageContent.length });
    expect(initRes.status).toBe(201);
    const artId: string = initRes.body.artifactId;

    // Bad SHA-256 is rejected with 422 CHECKSUM_MISMATCH
    const badPut = await anonAgent
      .put(`/api/v1/uploads/${artId}/content`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Content-Type', 'text/plain')
      .set('x-content-sha256', '0'.repeat(64))
      .send(multiPageContent);
    expect(badPut.status).toBe(422);
    expect(badPut.body.code).toBe('CHECKSUM_MISMATCH');

    // Valid SHA-256 transitions artifact to READY
    const okPut = await anonAgent
      .put(`/api/v1/uploads/${artId}/content`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Content-Type', 'text/plain')
      .set('x-content-sha256', sha256)
      .send(multiPageContent);
    expect(okPut.status).toBe(201);
    expect(okPut.body.state).toBe('READY');

    // Submit ingest:parse with DI-06 documentSelection for pages 1-2 only
    const submitRes = await anonAgent
      .post('/api/v1/businesses/document-core/actions/ingest')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Idempotency-Key', 'op-ingest-pages-1-2')
      .send({
        _principal: { userId: 999, tenantId: 'injected', roleName: 'root' },
        _parentJobId: 999,
        input: { mode: 'parse', outputFormat: 'md' },
        artifacts: [{ artifactId: artId, role: 'input' }],
        documentSelection: {
          kind: 'requestSelection',
          schemaVersion: 1,
          mode: 'combined',
          artifactIds: [artId],
          pageSelections: [
            {
              artifactId: artId,
              selection: { kind: 'ranges', ranges: [{ from: 1, to: 2 }] },
            },
          ],
        },
      });
    expect(submitRes.status).toBe(202);
    const opId: string = submitRes.body.operationId;
    const snapshot = await plugin.service.orchestrator.getPrivateSubmission(opId);
    expect(snapshot._principal).toMatchObject({ roleName: keyRes.body.data.roleName, tenantId: 'tenant-core' });
    expect(snapshot._principal?.userId).not.toBe(999);
    expect(snapshot._parentJobId).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain(apiKey);

    // Reusing Idempotency-Key with a DIFFERENT body returns 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await anonAgent
      .post('/api/v1/businesses/document-core/actions/ingest')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Idempotency-Key', 'op-ingest-pages-1-2')
      .send({
        input: { mode: 'ocr' },
        artifacts: [{ artifactId: artId, role: 'input' }],
      });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('IDEMPOTENCY_CONFLICT');

    // Wait for completion via ?wait=5
    const opView = await anonAgent.get(`/api/v1/operations/${opId}?wait=5`).set('Authorization', `Bearer ${apiKey}`);
    expect(opView.status).toBe(200);
    expect(opView.body.state).toBe('SUCCEEDED');
    expect(opView.body.documentInputCoverage.status).toBe('complete');

    // Fetch ResultEnvelope & download output JSON artifact
    const resultEnv = await anonAgent.get(`/api/v1/operations/${opId}/result`).set('Authorization', `Bearer ${apiKey}`);
    expect(resultEnv.status).toBe(200);
    expect(resultEnv.body.schemaVersion).toBe('1');
    const resultRef: string = resultEnv.body.data.resultRef;
    expect(resultRef.startsWith('artifact://')).toBe(true);

    const outArtifactId = resultRef.slice('artifact://'.length);
    const downloaded = await anonAgent
      .get(`/api/v1/artifacts/${outArtifactId}/download`)
      .set('Authorization', `Bearer ${apiKey}`);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body.version).toBe('document-core-result-v1');
    expect(downloaded.body.text).toContain('Page One Header');
    expect(downloaded.body.text).toContain('Page Two Contract Body');
    expect(downloaded.body.text).not.toContain('Page Three Appendix');

    // Test ingest:split creating multiple output artifacts
    const splitSubmit = await anonAgent
      .post('/api/v1/businesses/document-core/actions/ingest?sync=true')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        input: { mode: 'split', pages: '1-1,2-3' },
        artifacts: [{ artifactId: artId, role: 'input' }],
      });
    expect(splitSubmit.status).toBe(202);
    const splitEnv = await anonAgent
      .get(`/api/v1/operations/${splitSubmit.body.operationId}/result`)
      .set('Authorization', `Bearer ${apiKey}`);
    expect(splitEnv.body.artifacts.filter((a: { role: string }) => a.role === 'output')).toHaveLength(3);

    // Test transform:redact PII masking
    const redactSubmit = await anonAgent
      .post('/api/v1/businesses/document-core/actions/transform?sync=true')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        input: {
          variant: 'redact',
          text: 'Khách hàng Nguyễn Văn A, CCCD 001090012345, SĐT 0912345678.',
          redactPatterns: ['CCCD', 'PHONE_NUMBER'],
        },
      });
    const redactEnv = await anonAgent
      .get(`/api/v1/operations/${redactSubmit.body.operationId}/result`)
      .set('Authorization', `Bearer ${apiKey}`);
    const redactOutId = String(redactEnv.body.data.resultRef).slice('artifact://'.length);
    const redactPayload = await anonAgent
      .get(`/api/v1/artifacts/${redactOutId}/download`)
      .set('Authorization', `Bearer ${apiKey}`);
    expect(redactPayload.body.data.transformedText).toBe('Khách hàng Nguyễn Văn A, CCCD [REDACTED], SĐT [REDACTED].');
  });

  it('handles disbursement HITL WAITING_INPUT -> CAS resume and lc-checker UCP 600 safety invariants', async () => {
    const keyRes = await issueNativeKey({
      values: { name: 'Bank Trade & Credit', tenantId: 'tenant-bank' },
    });
    const apiKey: string = keyRes.body.data.token;

    // Upload sample document
    const docBuf = Buffer.from('Khế ước nhận nợ số tiền 2.000.000.000 VND, TK thụ hưởng 19034567890012.', 'utf8');
    const init = await anonAgent
      .post('/api/du/v1/uploads')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ fileName: 'khe-uoc.txt', mimeType: 'text/plain', sizeBytes: docBuf.length });
    await anonAgent
      .put(`/api/du/v1/uploads/${init.body.artifactId}/content`)
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Content-Type', 'text/plain')
      .send(docBuf);

    // 1. Disbursement with requireApproval: true -> WAITING_INPUT -> CAS resume -> SUCCEEDED
    mockLlmInvoke
      .mockResolvedValueOnce({
        content: JSON.stringify({
          docType: 'promissory_note',
          extracted: { loanAmount: 2000000000, beneficiaryAccount: '19034567890012' },
        }),
        usage_metadata: { input_tokens: 120, output_tokens: 45 },
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          findings: [{ key: 'loanAmount', status: 'match', detail: 'Khớp 2 tỷ VND' }],
          report: '# BÁO CÁO ĐỐI CHIẾU HỒ SƠ GIẢI NGÂN',
        }),
        usage_metadata: { input_tokens: 200, output_tokens: 80 },
      });

    const disbSubmit = await anonAgent
      .post('/api/du/v1/businesses/document-core/actions/disbursement')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        input: {
          requireApproval: true,
          referenceData: [{ key: 'loanAmount', expected: 2000000000 }],
        },
        artifacts: [{ artifactId: init.body.artifactId, role: 'input' }],
      });
    const disbOpId: string = disbSubmit.body.operationId;

    const pausedView = await anonAgent
      .get(`/api/du/v1/operations/${disbOpId}?wait=5`)
      .set('Authorization', `Bearer ${apiKey}`);
    expect(pausedView.body.state).toBe('WAITING_INPUT');
    expect(pausedView.body.wait.waitId).toBe('approval-wait');

    // Wrong expectedStateVersion is rejected with 409 STATE_CONFLICT
    const badResume = await anonAgent
      .post(`/api/du/v1/operations/${disbOpId}/resume`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        waitId: 'approval-wait',
        expectedStateVersion: 999,
        input: { approved: true },
      });
    expect(badResume.status).toBe(409);

    // Valid CAS resume completes the workflow
    const okResume = await anonAgent
      .post(`/api/du/v1/operations/${disbOpId}/resume`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        waitId: 'approval-wait',
        expectedStateVersion: pausedView.body.stateVersion,
        input: { approved: true, approver: 'checker@bank.vn', note: 'Đồng ý' },
      });
    expect(okResume.status).toBe(202);

    const doneView = await anonAgent
      .get(`/api/du/v1/operations/${disbOpId}?wait=5`)
      .set('Authorization', `Bearer ${apiKey}`);
    expect(doneView.body.state).toBe('SUCCEEDED');

    // 2. lc-checker: refuses COMPLIANT when outstandingVisualChecks remain & normalizes unregistered ruleId
    mockLlmInvoke
      .mockResolvedValueOnce({
        content: JSON.stringify({
          documentsPresent: ['MT700', 'BILL_OF_LADING'],
          documentsMissing: [],
          // Requests visual check on non-signed text -> will produce an outstandingVisualCheck!
          visualRequests: [
            { document: 'khe-uoc.txt', check: 'Verify manual carrier endorsement', ruleId: 'UCP600-ART20-A-I' },
          ],
        }),
        usage_metadata: { input_tokens: 300, output_tokens: 90 },
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          // Model tries to say COMPLIANT and invents a fake rule ID — engine must guard both!
          verdict: 'COMPLIANT',
          discrepancies: [
            {
              id: 'DISC-01',
              severity: 'MINOR',
              document: 'khe-uoc.txt',
              field: 'Endorsement',
              issue: 'Cần kiểm tra ký hậu',
              ruleId: 'FAKE-NONEXISTENT-RULE',
            },
          ],
          summary: 'Kiểm tra sơ bộ.',
          report: '# BÁO CÁO L/C',
        }),
        usage_metadata: { input_tokens: 400, output_tokens: 110 },
      });

    const lcSubmit = await anonAgent
      .post('/api/du/v1/businesses/lc-checker/actions/lc-checker?sync=true')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        input: { ruleSetVersion: 'ucp600-isbp821-v1' },
        artifacts: [{ artifactId: init.body.artifactId, role: 'input' }],
      });
    const lcEnv = await anonAgent
      .get(`/api/du/v1/operations/${lcSubmit.body.operationId}/result`)
      .set('Authorization', `Bearer ${apiKey}`);
    const lcOutId = String(lcEnv.body.data.resultRef).slice('artifact://'.length);
    const lcPayload = await anonAgent
      .get(`/api/du/v1/artifacts/${lcOutId}/download`)
      .set('Authorization', `Bearer ${apiKey}`);

    expect(lcPayload.body.resultVersion).toBe('lc-checker-result-v1');
    expect(lcPayload.body.verdict).toBe('DISCREPANT');
    expect(lcPayload.body.humanSignOffRequired).toBe(true);
    expect(lcPayload.body.outstandingVisualChecks.length).toBeGreaterThan(0);
    expect(lcPayload.body.discrepancies[0].ruleId).toBe('UCP600-ART14-A');

    // Usage summary reflects token consumption
    const now = new Date();
    const from = new Date(now.getTime() - 3600_000).toISOString();
    const to = new Date(now.getTime() + 3600_000).toISOString();
    const usageRes = await anonAgent
      .get(`/api/du/v1/usage/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      .set('Authorization', `Bearer ${apiKey}`);
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.totalOperations).toBeGreaterThanOrEqual(2);
    expect(usageRes.body.inputTokens).toBeGreaterThan(0);
  });

  it('carries role and tenant into a real queued pipeline and its child operation', async () => {
    const issued = await issueNativeKey({ values: { name: 'Pipeline actor', tenantId: 'pipeline-tenant' } });
    const pipelines = await plugin.service.listPipelines();
    const target = pipelines.find(
      (pipeline) =>
        pipeline.steps?.some(
          (step) => step.endpoint?.actionName === 'ingest' && step.endpoint?.discriminatorValue === 'parse',
        ),
    );
    expect(target).toBeTruthy();
    const policy = await plugin.service.access.getPolicy(issued.body.data.roleName);
    const endpoint = '/docUnderstanding:executePipeline';
    expect(
      (
        await anonAgent
          .post(endpoint)
          .set('Authorization', `Bearer ${issued.body.data.token}`)
          .send({ pipelineId: target.id, input: {} })
      ).status,
    ).toBe(403);
    await plugin.service.access.savePolicy({ ...policy, allowedPipelineIds: [target.id] });
    const response = await anonAgent
      .post(endpoint)
      .set('Authorization', `Bearer ${issued.body.data.token}`)
      .field('pipelineId', String(target.id))
      .field('input', '{}')
      .attach('document', Buffer.from('Pipeline scoped document'), 'pipeline.txt');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const jobId = response.body.data.jobId;
    let job = await plugin.service.getJobStatus(jobId);
    const deadline = Date.now() + 15_000;
    while (!['completed', 'failed', 'cancelled'].includes(job.status) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      job = await plugin.service.getJobStatus(jobId);
    }
    expect(job.status, job.error).toBe('completed');
    expect(job.tenantId).toBe('pipeline-tenant');
    expect(job.roleName).toBe(issued.body.data.roleName);
    const operation = await plugin.service.orchestrator.getOperationRecordOrThrow('pipeline-tenant', job.operationId);
    expect(operation.roleName).toBe(issued.body.data.roleName);
    const privateInput = await plugin.service.orchestrator.getPrivateSubmission(job.operationId);
    expect(privateInput._principal?.tenantId).toBe('pipeline-tenant');
    expect(JSON.stringify(privateInput)).not.toContain(issued.body.data.token);
  });

  it('executes the NocoBase workflow instruction node and returns structured variables', async () => {
    const sampleDir = resolve(process.cwd(), 'storage', 'uploads', 'du-wf-test');
    const sampleFile = resolve(sampleDir, 'memo.txt');
    mkdirSync(sampleDir, { recursive: true });
    writeFileSync(sampleFile, 'Hồ sơ của khách hàng SĐT 0987654321 và CCCD 012345678901.');

    try {
      const native = await issueNativeKey({ values: { name: 'Workflow identity' } });
      const workflow = await app.db
        .getRepository('workflows')
        .create({ values: { title: 'DU workflow identity test', type: 'collection' } });
      const user = await app.db.getRepository('users').findOne();
      const instruction = new DocumentUnderstandingWorkflowInstruction({ app } as never);
      const node = {
        id: 101,
        key: 'du_node_1',
        workflowId: workflow.id,
        config: {
          mode: 'business_action',
          businessId: 'document-core',
          action: 'transform',
          variant: 'redact',
          files: 'uploads/du-wf-test/memo.txt',
          inputJson: { redactPatterns: ['CCCD', 'PHONE_NUMBER'] },
        },
      };
      const processor = {
        getParsedValue: (v: unknown) => v,
        isInstructionSync: () => true,
      };

      const unbound = await instruction.run(
        { ...node, config: { ...node.config, userId: user.id, roleName: 'root' } } as never,
        null as never,
        processor as never,
      );
      expect(unbound?.status).toBe(JOB_STATUS.ERROR);
      await plugin.service.updateConfig({
        workflowActors: [{ workflowKey: workflow.get('key'), userId: user.id, roleName: native.body.data.roleName }],
      });
      const jobResult = await instruction.run(node as never, null as never, processor as never);
      expect(jobResult?.status).toBe(JOB_STATUS.RESOLVED);
      const resultObj = jobResult?.result as Record<string, unknown>;
      expect(resultObj.state).toBe('SUCCEEDED');
      expect((resultObj.data as Record<string, unknown>).transformedText).toBe(
        'Hồ sơ của khách hàng SĐT [REDACTED] và CCCD [REDACTED].',
      );
    } finally {
      rmSync(sampleDir, { recursive: true, force: true });
    }
  });

  it('enforces maxFileSizeBytes on /uploads, supports legacy /docs/parse shorthand, and falls back when visionLlmModel fails', async () => {
    const issued = await issueNativeKey({ values: { name: 'Regression Guard Key', tenantId: 'tenant-reg' } });
    const apiKey = issued.body.data.token;

    const aiMgr = (app as unknown as Record<string, unknown>).aiManager as {
      getLLMService: ReturnType<typeof vi.fn>;
    };

    try {
      // 1. maxFileSizeBytes enforced early on POST /uploads (413 PAYLOAD_TOO_LARGE)
      await plugin.service.updateConfig({
        maxFileSizeBytes: 1024,
        llmService: 'mock-openai',
        llmModel: 'gpt-4o-mini',
        visionLlmService: 'mock-openai',
        visionLlmModel: 'broken-vision-model',
      });

      const oversizedInit = await anonAgent
        .post('/api/du/v1/uploads')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ fileName: 'huge.bin', mimeType: 'application/octet-stream', sizeBytes: 5000 });
      expect(oversizedInit.status).toBe(413);
      expect(oversizedInit.body.code).toBe('PAYLOAD_TOO_LARGE');

      // 2. Legacy /docs/parse shorthand maps cleanly to ingest(mode=parse)
      const legacyParseRes = await anonAgent
        .post('/api/du/v1/docs/parse?sync=true')
        .set('Authorization', `Bearer ${apiKey}`)
        .attach('file', Buffer.from('Legacy shorthand content'), 'note.txt');
      expect(legacyParseRes.status).toBe(200);
      expect(legacyParseRes.body.done).toBe(true);
      expect(legacyParseRes.body.result.markdown).toContain('Legacy shorthand content');

      // 3. Vision/OCR includes text+image_url blocks and falls back to llmModel with warning when visionLlmModel fails
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64',
      );
      let capturedUserContent: unknown;
      aiMgr.getLLMService.mockImplementation(async (target: { llmService: string; model: string }) => {
        if (target.model === 'broken-vision-model') {
          return {
            model: target.model,
            provider: {
              invoke: async () => {
                throw new Error('400 expected a supported model and valid chat/tool messages');
              },
            },
          };
        }
        return {
          model: target.model,
          provider: {
            invoke: async (payload: { messages: Array<{ role: string; content: unknown }> }) => {
              capturedUserContent = payload.messages.find((m) => m.role === 'user')?.content;
              return { content: 'OCR fallback text OK', usage_metadata: { input_tokens: 18, output_tokens: 6 } };
            },
          },
        };
      });

      const upInit = await anonAgent
        .post('/api/du/v1/uploads')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ fileName: 'scan.png', mimeType: 'image/png', sizeBytes: tinyPng.length });
      expect(upInit.status).toBe(201);
      const artId = upInit.body.artifactId as string;

      const putRes = await anonAgent
        .put(`/api/du/v1/uploads/${artId}/content`)
        .set('Authorization', `Bearer ${apiKey}`)
        .set('Content-Type', 'application/octet-stream')
        .send(tinyPng);
      expect(putRes.status).toBe(201);

      const ocrSub = await anonAgent
        .post('/api/du/v1/businesses/document-core/actions/ingest?sync=true')
        .set('Authorization', `Bearer ${apiKey}`)
        .send({ input: { mode: 'ocr' }, artifacts: [{ artifactId: artId }] });
      expect([200, 202]).toContain(ocrSub.status);

      const ocrDone = await anonAgent
        .get(`/api/du/v1/operations/${ocrSub.body.operationId}?wait=5`)
        .set('Authorization', `Bearer ${apiKey}`);
      expect(ocrDone.body.state).toBe('SUCCEEDED');
      expect(ocrDone.body.usage.model).toBe('gpt-4o-mini');
      expect(ocrDone.body.warnings.some((w: string) => w.includes('broken-vision-model'))).toBe(true);
      expect(Array.isArray(capturedUserContent)).toBe(true);
      expect((capturedUserContent as Array<Record<string, unknown>>)[0].type).toBe('text');
      expect((capturedUserContent as Array<Record<string, unknown>>)[1].type).toBe('image_url');

      // 4. Unified Jobs history records public_api, legacy_api, workflow, and rejected gateway runs with full timeline
      const allJobs = await plugin.service.listJobs();
      const ocrJob = allJobs.find((j) => j.operationId === ocrSub.body.operationId);
      expect(ocrJob).toBeTruthy();
      expect(ocrJob?.source).toBe('public_api');
      expect(ocrJob?.status).toBe('completed');
      expect(ocrJob?.warnings?.some((w) => w.includes('broken-vision-model'))).toBe(true);
      const ocrStages = (ocrJob?.timeline || []).map((ev) => ev.stage);
      expect(ocrStages).toContain('ingress');
      expect(ocrStages).toContain('input_artifacts');
      expect(ocrStages).toContain('document_parse');
      expect(ocrStages).toContain('ai_or_gateway_execution');
      expect(ocrStages).toContain('output_and_webhook');

      const legacyJob = allJobs.find((j) => j.source === 'legacy_api' && j.tenantId === 'tenant-reg');
      expect(legacyJob).toBeTruthy();
      expect(legacyJob?.status).toBe('completed');

      const rejectedUploadJob = allJobs.find(
        (j) => j.tenantId === 'tenant-reg' && j.currentStep === 0 && j.status === 'failed',
      );
      expect(rejectedUploadJob).toBeTruthy();
      expect(rejectedUploadJob?.timeline?.some((ev) => ev.stage === 'rejected_at_gateway')).toBe(true);

      const wfJob = allJobs.find((j) => j.source === 'workflow');
      expect(wfJob).toBeTruthy();
      expect(wfJob?.status).toBe('completed');
    } finally {
      await plugin.service.updateConfig({
        maxFileSizeBytes: 10485760,
        llmService: null,
        llmModel: null,
        visionLlmService: null,
        visionLlmModel: null,
      });
    }
  });
});
