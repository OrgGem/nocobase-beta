// SPDX-License-Identifier: Apache-2.0
import { rmSync } from 'fs';
import { relative } from 'path';
import { createMockServer, type MockServer } from '@nocobase/test';
import { UniqueConstraintError } from '@nocobase/database';
import PluginDocumentUnderstandingServer from '../plugin';
import { DU_RUNTIME_ACTIONS, type DuPrincipal } from '../services/DuAccessService';
import type { WorkflowQueueAdapter } from '../types';
import OperationIdempotency from '../migrations/20261208000000-operation-idempotency';

describe('DU authorization and operation concurrency regressions', () => {
  let app: MockServer;
  let plugin: PluginDocumentUnderstandingServer;
  let principal: DuPrincipal;
  const files: string[] = [];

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
    await plugin.service.ensureInitialized();
    const user = await app.db.getRepository('users').findOne();
    principal = {
      roleName: 'review',
      enabled: true,
      kind: 'nocobase_user',
      userId: user.id,
      tenantId: 'security-a',
      allowedBusinesses: ['document-core'],
      allowedActions: ['extract'],
      allowedPipelineIds: [1],
      requestDefaults: {},
      lockedFields: [],
      runtimeActions: [...DU_RUNTIME_ACTIONS],
    };
  }, 120_000);

  afterEach(() => {
    vi.restoreAllMocks();
    plugin.service.registerWorkflowAdapter(undefined);
  });

  afterAll(async () => {
    await plugin?.beforeStop();
    await app?.destroy();
    for (const file of files) rmSync(file, { force: true });
  });

  function adapter() {
    let gate = Promise.resolve();
    const value: WorkflowQueueAdapter = {
      getStatus: vi.fn(),
      setup: vi.fn(),
      preparePipelineDispatch: vi.fn(),
      cancelOperationExecution: vi.fn(),
      cancelPipelineExecution: vi.fn(),
      onOperationSettled: vi.fn(),
      resumeExternalWebhook: vi.fn(),
      resumeOperationHitl: vi.fn().mockResolvedValue(undefined),
      prepareOperationDispatch: vi.fn().mockResolvedValue({
        workflowRevisionId: '1',
        workflowKey: 'test',
        workflowType: 'extract',
        queuedForSlot: false,
      }),
      // Model the production admission lock, and avoid concurrent transactions on SQLite's single connection.
      runWithAdmissionLock: (_type, work) => {
        const result = gate.then(work);
        gate = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
    plugin.service.registerWorkflowAdapter(value);
    return value;
  }

  async function upload(tenantId = principal.tenantId, userId = principal.userId) {
    const artifact = await plugin.service.orchestrator.artifactStorage.createReadyArtifactFromBuffer({
      tenantId,
      userId,
      fileName: 'private.txt',
      buffer: Buffer.from('private document'),
    });
    files.push(artifact.storagePath);
    return artifact;
  }

  it('rejects another tenant, another owner, and a forbidden business when resolving upload paths', async () => {
    const foreignTenant = await upload('security-b');
    const foreignOwner = await upload(principal.tenantId, principal.userId + 100);
    const forbidden = await upload();
    await app.db.getRepository('doc_understanding_operations').create({
      values: {
        operationId: 'forbidden-path',
        tenantId: principal.tenantId,
        businessId: 'lc-checker',
        action: 'extract',
      },
    });
    await app.db.getRepository('doc_understanding_artifacts').update({
      filter: { artifactId: forbidden.artifactId },
      values: { operationId: 'forbidden-path' },
    });
    for (const artifact of [foreignTenant, foreignOwner, forbidden]) {
      const url = relative(process.cwd(), artifact.storagePath).replaceAll('\\', '/');
      await expect(plugin.service.pipelineExecutor.resolveFile(url, 'file', principal)).rejects.toMatchObject({
        status: 404,
      });
    }
    const own = await upload();
    const ownUrl = relative(process.cwd(), own.storagePath).replaceAll('\\', '/');
    const result = await plugin.service.pipelineExecutor.resolveFile(ownUrl, 'file', principal);
    expect(result?.buffer?.toString()).toBe('private document');
  });

  it.each(['http://[::1]/callback', 'http://[::ffff:127.0.0.1]/callback', 'http://[fd00::1]/callback'])(
    'rejects internal callback %s at submission',
    async (url) => {
      await expect(
        plugin.service.orchestrator.submitOperation({
          principal,
          businessId: 'document-core',
          action: 'extract',
          submission: { input: {}, callback: { url } },
        }),
      ).rejects.toMatchObject({ status: 422 });
    },
  );

  it('creates one operation and private checkpoint for simultaneous identical keys', async () => {
    adapter();
    const orchestrator = plugin.service.orchestrator;
    let arrivals = 0;
    let release: () => void;
    const bothChecked = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(orchestrator.historyLedger, 'resolveConfiguredPipeline').mockImplementation(async () => {
      if (++arrivals === 2) release();
      await bothChecked;
      return null;
    });
    const request = {
      principal,
      businessId: 'document-core',
      action: 'extract',
      idempotencyKey: 'race-key',
      submission: { input: {} },
    };
    const results = await Promise.all([orchestrator.submitOperation(request), orchestrator.submitOperation(request)]);
    expect(results.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(new Set(results.map((result) => result.operationId)).size).toBe(1);
    const operationId = results[0].operationId;
    expect(
      await app.db.getRepository('doc_understanding_operations').count({ filter: { idempotencyKey: 'race-key' } }),
    ).toBe(1);
    expect(
      await app.db.getRepository('doc_understanding_checkpoints').count({ filter: { scopeId: operationId } }),
    ).toBe(1);
    expect(await app.db.getRepository('doc_understanding_jobs').count({ filter: { operationId } })).toBe(1);
    await expect(
      orchestrator.submitOperation({ ...request, submission: { input: { changed: true } } }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('keeps an upload usable after admission fails or a later database write rolls back', async () => {
    const queue = adapter();
    const artifact = await upload();
    const request = {
      principal,
      businessId: 'document-core',
      action: 'extract',
      idempotencyKey: 'rollback-key',
      submission: { input: {}, artifacts: [{ artifactId: artifact.artifactId }] },
    };
    vi.mocked(queue.prepareOperationDispatch).mockRejectedValueOnce(new Error('Queue unavailable'));
    await expect(plugin.service.orchestrator.submitOperation(request)).rejects.toMatchObject({ status: 503 });
    const ledger = plugin.service.orchestrator.historyLedger;
    const recordStart = ledger.recordOperationStart.bind(ledger);
    const start = vi.spyOn(ledger, 'recordOperationStart').mockImplementationOnce(async (params) => {
      await recordStart(params);
      throw new Error('History write failed');
    });
    const checkpointCount = await app.db.getRepository('doc_understanding_checkpoints').count();
    const jobCount = await app.db.getRepository('doc_understanding_jobs').count();
    await expect(plugin.service.orchestrator.submitOperation(request)).rejects.toThrow('History write failed');
    expect(
      await app.db.getRepository('doc_understanding_operations').count({ filter: { idempotencyKey: 'rollback-key' } }),
    ).toBe(0);
    expect(await app.db.getRepository('doc_understanding_checkpoints').count()).toBe(checkpointCount);
    expect(await app.db.getRepository('doc_understanding_jobs').count()).toBe(jobCount);
    const stored = await plugin.service.orchestrator.artifactStorage.getArtifactOrThrow(
      principal.tenantId,
      artifact.artifactId,
    );
    expect(stored.operationId).toBeNull();
    await plugin.service.access.assertArtifact(principal, artifact.artifactId);
    start.mockRestore();
    await expect(plugin.service.orchestrator.submitOperation(request)).resolves.toMatchObject({ httpStatus: 202 });
  });

  it('accepts only one decision when two reviewers read the same state version', async () => {
    const queue = adapter();
    const operationId = 'resume-race';
    await app.db.getRepository('doc_understanding_operations').create({
      values: {
        operationId,
        tenantId: principal.tenantId,
        businessId: 'document-core',
        action: 'extract',
        state: 'WAITING_INPUT',
        stateVersion: 7,
        waitState: { waitId: 'review' },
      },
    });
    await app.db.getRepository('doc_understanding_checkpoints').create({
      values: {
        scopeType: 'operation',
        scopeId: operationId,
        stepKey: 'input',
        payload: { input: {}, _principal: principal },
      },
    });
    let releaseWinner: () => void;
    let winnerResumed: () => void;
    const bothRead = new Promise<void>((resolve) => {
      releaseWinner = resolve;
    });
    const committed = new Promise<void>((resolve) => {
      winnerResumed = resolve;
    });
    vi.mocked(queue.resumeOperationHitl).mockImplementation(async () => {
      winnerResumed();
    });
    const orchestrator = plugin.service.orchestrator;
    const original = orchestrator.getPrivateSubmission.bind(orchestrator);
    let arrivals = 0;
    vi.spyOn(orchestrator, 'getPrivateSubmission').mockImplementation(async (id) => {
      const snapshot = await original(id);
      if (++arrivals === 1) await bothRead;
      else {
        releaseWinner();
        await committed;
      }
      return snapshot;
    });
    const results = await Promise.allSettled(
      [true, false].map((approved) =>
        orchestrator.resumeOperation({
          principal,
          tenantId: principal.tenantId,
          operationId,
          expectedStateVersion: 7,
          input: { approved },
        }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toMatchObject({ status: 409 });
    expect(queue.resumeOperationHitl).toHaveBeenCalledTimes(1);
    const stored = await orchestrator.getOperationRecordOrThrow(principal.tenantId, operationId);
    expect(stored.stateVersion).toBe(8);
    expect(stored.waitState?.resumedInput).toEqual(vi.mocked(queue.resumeOperationHitl).mock.calls[0][0].resumedInput);
  });

  it('upgrades duplicate keys without deleting historical operations', async () => {
    const collection = app.db.getCollection('doc_understanding_operations');
    const query = app.db.sequelize.getQueryInterface();
    await query.removeIndex(collection.getTableNameWithSchema(), 'du_operations_tenant_idempotency_unique');
    const repo = collection.repository;
    const first = await repo.create({
      values: { operationId: 'legacy-first', tenantId: 'migration', idempotencyKey: 'duplicate' },
    });
    const second = await repo.create({
      values: { operationId: 'legacy-second', tenantId: 'migration', idempotencyKey: 'duplicate' },
    });
    const migration = new OperationIdempotency({ db: app.db, queryInterface: query, sequelize: app.db.sequelize });
    await migration.up();
    await migration.up();
    await first.reload();
    await second.reload();
    expect(first.get('idempotencyKey')).toBe('duplicate');
    expect(second.get('idempotencyKey')).toBeNull();
    expect(second.get('operationId')).toBe('legacy-second');
    await expect(
      repo.create({ values: { operationId: 'legacy-third', tenantId: 'migration', idempotencyKey: 'duplicate' } }),
    ).rejects.toBeInstanceOf(UniqueConstraintError);
    await expect(
      repo.create({
        values: { operationId: 'other-tenant-key', tenantId: 'migration-other', idempotencyKey: 'duplicate' },
      }),
    ).resolves.toBeTruthy();
  });
});
